"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { formatRupiah, formatTimeWib } from "@/lib/format";
import { canvasToWebp, captureSquareCanvas } from "@/lib/attendance";
import { createClient } from "@/lib/supabase/client";
import { useSingleFlight } from "@/lib/use-single-flight";
import { Modal } from '@/components/ui/modal';
import { Icon } from "@/components/ui/icon";
import { notifyOrderPaymentAction } from "@/app/actions/order-status";
import { exportWorkbookXlsx } from "@/lib/export-xlsx";
import { can } from "@/lib/rbac";
import { useRolePermissions } from "@/components/rbac/permissions-context";


type PettyCashRow = {
  id: string;
  createdAt: string;
  amount: number;
  category: string;
  description: string | null;
  paymentMethod: string;
  proofPhotoUrl: string | null;
};

type Handoff = {
  id: string;
  opening: number;
  status: string;
  expected: number | null;
  actual: number | null;
};

type UnpaidOrder = {
  id: string;
  orderNumber: string;
  licensePlate: string;
  vehicleModel: string;
  customerName: string;
  totalPrice: number;
  paidAmount: number;
  cashHoldAmount: number;
  cashHoldPaymentMethod: string;
  createdAt: string;
};

type OrderPayment = {
  id: string;
  orderId: string;
  amount: number;
  paymentMethod: string;
  paymentType: string;
  createdAt: string;
  note: string | null;
};

type FormState = {
  type: "in" | "out";
  amount: string;
  category: string;
  description: string;
  paymentMethod: string;
};

type Tab = "kas" | "bayar_nanti" | "setor_owner";

type OwnerDepositRow = {
  id: string;
  amount: number;
  method: string;
  depositDate: string;
  notes: string | null;
  status: "pending" | "confirmed" | "rejected";
  rejectionReason: string | null;
  createdAt: string;
  confirmedAt: string | null;
  depositorName: string;
  receiverName: string | null;
};

type CashBalanceSummary = {
  cash_in: number;
  cash_out: number;
  confirmed_deposits: number;
  pending_deposits: number;
  cash_on_hand: number;
};

const CATEGORIES_OUT = [
  "Perlengkapan Wash",
  "Bahan Detailing",
  "Konsumsi Staf",
  "Operasional Umum",
  "Lainnya",
];

const PAYMENT_OPTIONS = [
  { value: "cash", label: "Tunai" },
  { value: "qris", label: "QRIS" },
  { value: "bank_transfer", label: "Transfer" },
];

export function KasConsole({
  branchId = null,
  pettyCash,
  handoff,
  canManage,
  branchName,
  userRole = "",
  cashBalance = null,
  ownerDeposits = [],
  unpaidOrders,
  orderPayments = [],
}: {
  branchId?: string | null;
  pettyCash: PettyCashRow[];
  handoff: Handoff | null;
  canManage: boolean;
  branchName: string;
  userRole?: string;
  cashBalance?: CashBalanceSummary | null;
  ownerDeposits?: OwnerDepositRow[];
  unpaidOrders?: UnpaidOrder[];
  orderPayments?: OrderPayment[];
}) {
  const router = useRouter();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [activeTab, setActiveTab] = useState<Tab>("kas");
  const [form, setForm] = useState<FormState>({
    type: "out",
    amount: "",
    category: "Perlengkapan Wash",
    description: "",
    paymentMethod: "cash",
  });
  const [loading, setLoading] = useState(false);
  const kirimSekali = useSingleFlight();
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [proofPath, setProofPath] = useState<string | null>(null);
  const [expandedPettyId, setExpandedPettyId] = useState<string | null>(null);

  // Payment modal state
  const [paymentModal, setPaymentModal] = useState<UnpaidOrder | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState<'cash' | 'qris' | 'bank_transfer'>('cash');
  const [payType, setPayType] = useState<'pelunasan' | 'full'>('full');
  const [payLoading, setPayLoading] = useState(false);
  const [payError, setPayError] = useState<string | null>(null);

  // Setoran Owner state
  const [depositAmount, setDepositAmount] = useState("");
  const [depositMethod, setDepositMethod] = useState<"cash" | "bank_transfer">("cash");
  const [depositNotes, setDepositNotes] = useState("");
  const [depositFromShift, setDepositFromShift] = useState(true);
  const [depositBusy, setDepositBusy] = useState(false);
  const rolePermissions = useRolePermissions();
  const canConfirmDeposit = can(userRole, "cash.deposit_decide", rolePermissions);

  async function handleSubmitDeposit() {
    if (!branchId) {
      setError("Pilih satu cabang terlebih dahulu untuk mengajukan setoran.");
      return;
    }
    const amt = Number(depositAmount.replace(/[^\d]/g, ""));
    if (!amt || amt <= 0) {
      setError("Masukkan nominal setoran yang valid.");
      return;
    }
    setDepositBusy(true);
    setError(null);
    setSuccess(null);
    const supabase = createClient();
    const { error: rpcErr } = await (supabase as any).rpc("submit_owner_cash_deposit", {
      p_branch_id: branchId,
      p_amount: amt,
      p_method: depositMethod,
      p_notes: depositNotes.trim() || null,
      p_proof_photo_url: null,
      p_shift_handoff_id: depositFromShift && handoff?.id ? handoff.id : null,
    });
    setDepositBusy(false);
    if (rpcErr) {
      setError(rpcErr.message);
      return;
    }
    setDepositAmount("");
    setDepositNotes("");
    setSuccess(
      canConfirmDeposit
        ? "Setoran ke Owner langsung dicatat & terkonfirmasi."
        : "Setoran ke Owner berhasil diajukan. Menunggu konfirmasi Owner.",
    );
    router.refresh();
  }

  async function handleDecideDeposit(depositId: string, decision: "confirmed" | "rejected") {
    let reason: string | null = null;
    if (decision === "rejected") {
      reason = window.prompt("Alasan penolakan setoran:", "Nominal tidak sesuai") ?? null;
      if (reason === null) return;
    }
    setDepositBusy(true);
    setError(null);
    const supabase = createClient();
    const { error: rpcErr } = await (supabase as any).rpc("decide_owner_cash_deposit", {
      p_deposit_id: depositId,
      p_decision: decision,
      p_reason: reason,
    });
    setDepositBusy(false);
    if (rpcErr) {
      setError(rpcErr.message);
      return;
    }
    setSuccess(decision === "confirmed" ? "Setoran kas dikonfirmasi diterima." : "Setoran kas ditolak.");
    router.refresh();
  }

  const totalOut = useMemo(
    () => pettyCash.reduce((sum, row) => sum + Number(row.amount || 0), 0),
    [pettyCash],
  );

  const needsProof = form.type === "out";
  const disabled = !canManage || loading;
  const handoffId = handoff?.id ?? null;

  // Auto-suggest payType berdasarkan jumlah
  useEffect(() => {
    if (!paymentModal) return;
    const amount = parseFloat(payAmount.replace(/[^0-9.]/g, ''));
    if (!amount || amount <= 0) return;
    if (amount >= paymentModal.totalPrice - paymentModal.paidAmount) {
      setPayType('full');
    } else {
      setPayType('pelunasan');
    }
  }, [payAmount, paymentModal]);

  useEffect(() => {
    return () => {
      streamRef.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  const openCamera = useCallback(async () => {
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
        audio: false,
      });
      streamRef.current = stream;
      setCameraOpen(true);
      requestAnimationFrame(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play();
        }
      });
    } catch {
      setError("Kamera tidak dapat dibuka. Pastikan izin kamera diberikan.");
    }
  }, []);

  const closeCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    setCameraOpen(false);
  }, []);

  const captureProof = useCallback(async () => {
    setError(null);
    setLoading(true);
    try {
      if (!videoRef.current) throw new Error("Kamera belum siap.");
      const canvas = captureSquareCanvas(videoRef.current, 1024);
      const blob = await canvasToWebp(canvas, 0.8);

      const supabase = createClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) throw new Error("Sesi berakhir. Silakan masuk kembali.");

      const path = `${user.id}/${Date.now()}.webp`;
      const { error: upErr } = await supabase.storage
        .from("cash-proofs")
        .upload(path, blob, { contentType: "image/webp", upsert: true });
      if (upErr) throw new Error(`Gagal mengunggah bukti: ${upErr.message}`);

      setProofPath(path);
      closeCamera();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal mengambil foto.");
    } finally {
      setLoading(false);
    }
  }, [closeCamera]);

  const onSubmit = useCallback(
    async (event: React.FormEvent) => {
      event.preventDefault();
      setError(null);
      setSuccess(null);

      const amount = Number(form.amount.replace(/\D/g, ""));
      if (!amount || amount <= 0) {
        setError("Nominal harus lebih dari 0");
        return;
      }
      if (needsProof && !proofPath) {
        setError("Foto nota wajib dilampirkan untuk pengeluaran kas.");
        return;
      }

      if (!kirimSekali.mulai()) return;

      setLoading(true);
      try {
        const supabase = createClient();
        const { error: rpcError } = await supabase.rpc("create_cash_transaction", {
          p_type: form.type,
          p_amount: amount,
          p_category: form.category,
          p_description: form.description.trim() || undefined,
          p_payment_method: form.paymentMethod as "cash" | "qris" | "bank_transfer",
          p_proof_photo_url: proofPath ?? undefined,
          p_shift_handoff_id: handoffId ?? undefined,
        });

        if (rpcError) {
          setError(rpcError.message);
          return;
        }

        setForm((prev) => ({
          ...prev,
          amount: "",
          description: "",
          category: prev.type === "out" ? "Perlengkapan Wash" : "Lainnya",
        }));
        setProofPath(null);
        setSuccess(
          form.type === "out"
            ? "Pengeluaran kas tercatat beserta bukti nota."
            : "Pemasukan kas tercatat.",
        );
        router.refresh();
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "Terjadi kesalahan, coba lagi.",
        );
      } finally {
        kirimSekali.selesai();
        setLoading(false);
      }
    },
    [form, handoffId, needsProof, proofPath, kirimSekali, router],
  );

  async function handleRecordPayment() {
    if (!paymentModal) return;
    const amount = parseFloat(payAmount.replace(/[^0-9.]/g, ''));
    if (!amount || amount <= 0) { setPayError('Jumlah tidak valid'); return; }
    setPayLoading(true);
    setPayError(null);
    const supabase = createClient();
    const { error } = await supabase.rpc('record_order_payment', {
      p_order_id: paymentModal.id,
      p_amount: amount,
      p_payment_method: payMethod,
      p_payment_type: payType as 'dp' | 'pelunasan' | 'full',
      p_note: null,
    });
    setPayLoading(false);
    if (error) { setPayError(error.message); return; }
    void notifyOrderPaymentAction(
      paymentModal.id,
      payType as 'dp' | 'pelunasan' | 'full',
      amount,
      payMethod,
    );
    setPaymentModal(null);
    setPayAmount('');
    router.refresh();
  }

  const unpaidCount = unpaidOrders?.length ?? 0;

  return (
    <div className="min-h-screen bg-canvas">
      <div className="pb-nav px-gutter pt-4 space-y-space-lg lg:space-y-0">
        {/* Desktop 2-panel layout wrapper */}
        <div className="lg:grid lg:grid-cols-2 lg:gap-6 lg:items-start">

        {/* Left panel: tab nav + list content */}
        <div className="lg:col-span-1 space-y-space-lg">

        {/* Tab Navigation */}
        <div className="flex gap-2 bg-surface rounded-xl p-1 clay-card border border-white/80">
          <button
            type="button"
            onClick={() => setActiveTab("kas")}
            className={`flex-1 h-10 rounded-lg font-caption text-caption transition-colors ${
              activeTab === "kas"
                ? "bg-white text-text-primary shadow-sm"
                : "text-text-secondary hover:bg-surface-container-low"
            }`}
          >
            <Icon name="payments" className="text-[16px] mx-auto" />
            Kas
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("bayar_nanti")}
            className={`flex-1 h-10 rounded-lg font-caption text-caption transition-colors ${
              activeTab === "bayar_nanti"
                ? "bg-white text-text-primary shadow-sm"
                : "text-text-secondary hover:bg-surface-container-low"
            }`}
          >
            <Icon name="schedule" className="text-[16px] mx-auto" />
            Bayar Nanti ({unpaidCount})
            {unpaidCount > 0 && (
              <span className="ml-1.5 px-1.5 py-0.5 text-[10px] rounded-[6px] bg-brand-500 text-white">
                {unpaidCount}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("setor_owner")}
            className={`flex-1 h-10 rounded-lg font-caption text-caption transition-colors ${
              activeTab === "setor_owner"
                ? "bg-white text-text-primary shadow-sm"
                : "text-text-secondary hover:bg-surface-container-low"
            }`}
          >
            <Icon name="account_balance" className="text-[16px] mx-auto" />
            Setor Owner
          </button>
        </div>

        {activeTab === "setor_owner" && (
          <div className="flex flex-col gap-4">
            {cashBalance ? (
              <div className="grid grid-cols-3 gap-2">
                <div className="clay-card p-3">
                  <p className="font-micro-badge text-micro-badge text-text-muted">Kas Tunai Tersedia</p>
                  <p className="font-body-bold text-body-bold text-primary tabular-nums mt-0.5">
                    {formatRupiah(cashBalance.cash_on_hand)}
                  </p>
                </div>
                <div className="clay-card p-3">
                  <p className="font-micro-badge text-micro-badge text-success-text">Sudah Disetor</p>
                  <p className="font-body-bold text-body-bold text-success-text tabular-nums mt-0.5">
                    {formatRupiah(cashBalance.confirmed_deposits)}
                  </p>
                </div>
                <div className="clay-card p-3">
                  <p className="font-micro-badge text-micro-badge text-warning-text">Menunggu ACC</p>
                  <p className="font-body-bold text-body-bold text-warning-text tabular-nums mt-0.5">
                    {formatRupiah(cashBalance.pending_deposits)}
                  </p>
                </div>
              </div>
            ) : null}

            <section className="clay-card p-4 flex flex-col gap-3">
              <h3 className="font-headline-2 text-headline-2 text-text-primary">
                Ajukan Setoran Kas ke Owner
              </h3>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setDepositMethod("cash")}
                  className={`h-10 rounded-[8px] border font-caption text-caption font-semibold ${
                    depositMethod === "cash"
                      ? "bg-primary text-white border-primary"
                      : "bg-surface text-text-secondary border-border-strong"
                  }`}
                >
                  Setor Tunai Langsung
                </button>
                <button
                  type="button"
                  onClick={() => setDepositMethod("bank_transfer")}
                  className={`h-10 rounded-[8px] border font-caption text-caption font-semibold ${
                    depositMethod === "bank_transfer"
                      ? "bg-primary text-white border-primary"
                      : "bg-surface text-text-secondary border-border-strong"
                  }`}
                >
                  Transfer Rekening Owner
                </button>
              </div>
              <div className="flex items-center h-11 rounded-[8px] border border-border-strong bg-surface px-3">
                <span className="font-body-bold text-primary pr-2">Rp</span>
                <input
                  type="text"
                  inputMode="numeric"
                  value={depositAmount}
                  onChange={(e) => setDepositAmount(e.target.value.replace(/\D/g, ""))}
                  placeholder="Nominal setoran"
                  className="w-full h-full bg-transparent font-body-bold text-text-primary tabular-nums focus:outline-none"
                />
              </div>
              <input
                type="text"
                value={depositNotes}
                onChange={(e) => setDepositNotes(e.target.value)}
                placeholder="Catatan setoran (contoh: Setoran kas harian 8 Des)"
                className="h-10 px-3 rounded-[8px] border border-border-strong bg-surface font-body text-body text-text-primary outline-none"
              />
              {handoff?.status === "open" && depositMethod === "cash" ? (
                <label className="flex items-center gap-2 font-caption text-caption text-text-secondary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={depositFromShift}
                    onChange={(e) => setDepositFromShift(e.target.checked)}
                    className="w-4 h-4"
                  />
                  Ambil dari laci shift aktif (otomatis kurangi ekspektasi kas tutup shift)
                </label>
              ) : null}
              <button
                type="button"
                disabled={depositBusy || !branchId}
                onClick={handleSubmitDeposit}
                className="h-11 rounded-[8px] primary-gradient text-white font-body-bold text-body-bold flex items-center justify-center gap-2 disabled:opacity-50"
              >
                <Icon name="send" className="text-[18px]" />
                {depositBusy ? "Mengirim..." : "Catat Setoran ke Owner"}
              </button>
            </section>

            <section className="clay-card p-4 flex flex-col gap-2.5">
              <h3 className="font-headline-2 text-headline-2 text-text-primary">
                Riwayat Setoran ke Owner
              </h3>
              {ownerDeposits.length === 0 ? (
                <p className="font-caption text-caption text-text-muted py-2">
                  Belum ada riwayat setoran kas ke Owner.
                </p>
              ) : (
                ownerDeposits.map((dep) => (
                  <div key={dep.id} className="rounded-xl border border-border-subtle bg-surface-container-low/70 p-3 flex flex-col gap-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <span className="font-body-bold text-body-bold text-text-primary tabular-nums">
                          {formatRupiah(dep.amount)}
                        </span>
                        <span className="font-caption text-caption text-text-muted block">
                          {dep.method === "cash" ? "Tunai Langsung" : "Transfer Rekening"} • Oleh {dep.depositorName} • {formatTimeWib(dep.createdAt)} WIB
                        </span>
                        {dep.notes ? (
                          <span className="font-caption text-caption text-text-secondary block mt-0.5">
                            {dep.notes}
                          </span>
                        ) : null}
                        {dep.status === "confirmed" && dep.receiverName ? (
                          <span className="font-micro-badge text-micro-badge text-success-text block mt-0.5">
                            Diterima oleh {dep.receiverName}
                          </span>
                        ) : null}
                        {dep.status === "rejected" && dep.rejectionReason ? (
                          <span className="font-micro-badge text-micro-badge text-danger-text block mt-0.5">
                            Ditolak: {dep.rejectionReason}
                          </span>
                        ) : null}
                      </div>
                      <span className={`px-2 py-0.5 rounded-[6px] font-micro-badge text-micro-badge shrink-0 ${
                        dep.status === "confirmed"
                          ? "bg-success-surface text-success-text"
                          : dep.status === "rejected"
                            ? "bg-danger-surface text-danger-text"
                            : "bg-warning-surface text-warning-text"
                      }`}>
                        {dep.status === "confirmed" ? "Diterima" : dep.status === "rejected" ? "Ditolak" : "Menunggu ACC"}
                      </span>
                    </div>
                    {canConfirmDeposit && dep.status === "pending" ? (
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={depositBusy}
                          onClick={() => handleDecideDeposit(dep.id, "confirmed")}
                          className="flex-1 h-9 rounded-[8px] bg-success-base text-white font-caption text-caption font-semibold"
                        >
                          Konfirmasi Terima
                        </button>
                        <button
                          type="button"
                          disabled={depositBusy}
                          onClick={() => handleDecideDeposit(dep.id, "rejected")}
                          className="h-9 px-3 rounded-[8px] bg-danger-surface text-danger-text font-caption text-caption font-semibold"
                        >
                          Tolak
                        </button>
                      </div>
                    ) : null}
                  </div>
                ))
              )}
            </section>
          </div>
        )}

        {activeTab === "kas" && (
          <>
        <section className="clay-card flex flex-col gap-space-md p-space-lg">
          <div className="flex items-center justify-between">
            <h2 className="font-headline-2 text-headline-2 text-text-primary">Ringkasan Kas</h2>
            <span className="font-caption text-caption text-text-muted">{branchName}</span>
          </div>
          <div className="grid grid-cols-2 gap-space-md">
            <div className="clay-card p-space-md flex flex-col gap-space-xs">
              <p className="font-caption text-caption text-text-muted">Saldo Awal Shift</p>
              <p className="font-metric text-metric-display text-text-primary">{formatRupiah(handoff?.opening ?? 0)}</p>
            </div>
            <div className="clay-card p-space-md flex flex-col gap-space-xs">
              <p className="font-caption text-caption text-text-muted">Total Pengeluaran Petty Cash</p>
              <p className="font-metric text-metric-display text-danger-text">{formatRupiah(totalOut)}</p>
            </div>
          </div>
          {handoff && (
            <div className="flex flex-wrap gap-space-sm font-caption text-caption text-text-secondary">
              <span>Status Shift: {handoff.status}</span>
              <span>Ekspektasi: {formatRupiah(handoff.expected ?? 0)}</span>
              <span>Fisik: {formatRupiah(handoff.actual ?? 0)}</span>
            </div>
          )}
        </section>

        {/* Form on mobile (inside left panel flow) - hidden on desktop since right panel has it */}
        {canManage && (
          <section className="clay-card flex flex-col gap-space-md p-space-lg lg:hidden">
            <div className="flex items-center justify-between">
              <h2 className="font-headline-2 text-headline-2 text-text-primary">Catat Transaksi Kas</h2>
              <span className="px-2 py-0.5 rounded-full bg-brand-50 text-brand-600 font-micro-badge text-micro-badge">Petty Cash</span>
            </div>
            <form onSubmit={onSubmit} className="flex flex-col gap-space-md">
              <div className="flex flex-col gap-space-xs">
                <label className="font-caption text-caption text-text-secondary">Jenis</label>
                <div className="grid grid-cols-2 gap-space-xs">
                  <button
                    type="button"
                    onClick={() => {
                      setForm((f) => ({ ...f, type: "out", category: "Perlengkapan Wash" }));
                      setProofPath(null);
                    }}
                    className={`h-11 rounded-xl font-body-bold text-body-bold transition-colors ${
                      form.type === "out"
                        ? "bg-brand-500 text-on-primary shadow-[0px_8px_16px_rgba(37,99,235,0.25)]"
                        : "bg-surface-container-low text-text-secondary shadow-[inset_0px_2px_4px_rgba(255,255,255,0.95)]"
                    }`}
                  >
                    Pengeluaran
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setForm((f) => ({ ...f, type: "in", category: "Lainnya" }));
                      setProofPath(null);
                    }}
                    className={`h-11 rounded-xl font-body-bold text-body-bold transition-colors ${
                      form.type === "in"
                        ? "bg-success-base text-white shadow-[0px_8px_16px_rgba(16,185,129,0.25)]"
                        : "bg-surface-container-low text-text-secondary shadow-[inset_0px_2px_4px_rgba(255,255,255,0.95)]"
                    }`}
                  >
                    Pemasukan
                  </button>
                </div>
              </div>

              <div className="flex flex-col gap-space-xs">
                <label className="font-caption text-caption text-text-secondary">Kategori</label>
                <select
                  value={form.category}
                  onChange={(e) => setForm((f) => ({ ...f, category: e.target.value }))}
                  className="h-12 rounded-xl bg-surface px-3 font-body-regular text-body-regular text-text-primary shadow-[inset_0px_2px_4px_rgba(15,23,42,0.06)]"
                >
                  {CATEGORIES_OUT.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-col gap-space-xs">
                <label className="font-caption text-caption text-text-secondary">
                  Metode Pembayaran
                </label>
                <div className="grid grid-cols-3 gap-space-xs">
                  {PAYMENT_OPTIONS.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      onClick={() =>
                        setForm((f) => ({ ...f, paymentMethod: option.value }))
                      }
                      className={`h-11 rounded-[8px] font-caption text-caption transition-colors ${
                        form.paymentMethod === option.value
                          ? "bg-primary text-white shadow-[0px_8px_16px_rgba(37,99,235,0.25)]"
                          : "bg-surface-container-low text-text-secondary shadow-[inset_0px_2px_4px_rgba(255,255,255,0.95)]"
                      }`}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-col gap-space-xs">
                <label className="font-caption text-caption text-text-secondary">Nominal</label>
                <div className="relative flex items-center h-12 rounded-[8px] bg-surface shadow-[inset_0px_2px_4px_rgba(15,23,42,0.06)] px-3">
                  <span className="font-body-bold text-headline-2 text-primary-container pr-2">Rp</span>
                  <input
                    value={form.amount}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, amount: e.target.value.replace(/\D/g, "") }))
                    }
                    placeholder="120000"
                    inputMode="numeric"
                    className="w-full h-full bg-transparent font-headline-2 text-headline-2 font-semibold text-text-primary focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex flex-col gap-space-xs">
                <label className="font-caption text-caption text-text-secondary">Keterangan</label>
                <input
                  value={form.description}
                  onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                  placeholder="Keterangan transaksi"
                  className="h-12 rounded-xl bg-surface px-3 font-body-regular text-body-regular text-text-primary shadow-[inset_0px_2px_4px_rgba(15,23,42,0.06)]"
                />
              </div>

              {needsProof ? (
                <div className="flex flex-col gap-space-xs">
                  <label className="font-caption text-caption text-text-secondary">
                    Bukti Nota (wajib)
                  </label>
                  {proofPath ? (
                    <div className="flex items-center justify-between gap-2 rounded-xl bg-success-surface text-success-text px-3 py-2.5">
                      <span className="flex items-center gap-2 font-caption text-caption">
                        <Icon name="check_circle" className="text-[18px]" />
                        Foto nota terlampir
                      </span>
                      <button
                        type="button"
                        onClick={() => setProofPath(null)}
                        className="font-micro-badge text-micro-badge font-semibold uppercase"
                      >
                        Ganti
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={openCamera}
                      className="h-12 rounded-xl bg-surface-container-low text-text-secondary font-caption text-caption flex items-center justify-center gap-2 shadow-[inset_0px_2px_4px_rgba(255,255,255,0.95)]"
                    >
                      <Icon name="photo_camera" className="text-[18px]" />
                      Ambil foto nota
                    </button>
                  )}
                </div>
              ) : null}

              {error && <p className="font-caption text-caption text-danger-text">{error}</p>}
              {success && (
                <p className="font-caption text-caption text-success-text">{success}</p>
              )}

              <button
                type="submit"
                disabled={disabled}
                className="min-h-[48px] rounded-[8px] primary-gradient clay-glow text-white font-body-bold text-body-bold hover:opacity-95 transition-opacity disabled:opacity-60"
              >
                {loading ? "Menyimpan..." : "Simpan Transaksi"}
              </button>
            </form>
          </section>
        )}

        <section className="clay-card flex flex-col gap-space-md p-space-lg">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-headline-2 text-headline-2 text-text-primary">Riwayat Petty Cash</h2>
            <div className="flex items-center gap-2">
              <span className="font-caption text-caption text-text-muted">{pettyCash.length} transaksi</span>
              <button
                type="button"
                onClick={async () => {
                  const XLSX = await import("xlsx");
                  const wb = XLSX.utils.book_new();
                  const pettySheet = [
                    ["Tanggal", "Kategori", "Keterangan", "Metode", "Nominal"],
                    ...pettyCash.map((r) => [
                      new Date(r.createdAt).toLocaleString("id-ID", { timeZone: "Asia/Jakarta" }),
                      r.category,
                      r.description ?? "",
                      r.paymentMethod,
                      r.amount,
                    ]),
                  ];
                  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(pettySheet), "Petty Cash");
                  const depositSheet = [
                    ["Tanggal", "Metode", "Status", "Penyetor", "Penerima", "Nominal", "Catatan"],
                    ...ownerDeposits.map((d) => [
                      d.depositDate,
                      d.method,
                      d.status,
                      d.depositorName ?? "-",
                      d.receiverName ?? "-",
                      d.amount,
                      d.notes ?? "",
                    ]),
                  ];
                  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(depositSheet), "Setoran Owner");
                  await exportWorkbookXlsx(XLSX, wb, `Kas-Cabang-${new Date().toISOString().slice(0, 10)}.xlsx`);
                }}
                className="h-8 px-2.5 rounded-[8px] bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 text-emerald-700 font-caption text-caption font-semibold flex items-center gap-1"
              >
                <Icon name="download" className="text-[15px]" />
                Excel
              </button>
            </div>
          </div>
          <div className="flex flex-col gap-space-sm">
            {pettyCash.length === 0 ? (
              <div className="py-8 text-center font-caption text-caption text-text-muted">
                Belum ada transaksi
              </div>
            ) : (
              pettyCash.slice(0, 30).map((row) => {
                const isExpanded = expandedPettyId === row.id;
                const methodLabel =
                  row.paymentMethod === "cash"
                    ? "Tunai (Kas Laci)"
                    : row.paymentMethod === "qris"
                      ? "QRIS"
                      : row.paymentMethod === "bank_transfer"
                        ? "Transfer Bank"
                        : row.paymentMethod.toUpperCase();

                const formattedDate = new Date(row.createdAt).toLocaleDateString("id-ID", {
                  weekday: "short",
                  day: "numeric",
                  month: "short",
                  year: "numeric",
                });

                return (
                  <div
                    key={row.id}
                    className="rounded-[10px] border border-border-subtle bg-surface-variant/60 hover:bg-surface-variant transition-colors overflow-hidden"
                  >
                    {/* Ringkasan Baris */}
                    <button
                      type="button"
                      onClick={() => setExpandedPettyId(isExpanded ? null : row.id)}
                      className="w-full p-3.5 flex items-start justify-between gap-3 text-left"
                    >
                      <div className="flex items-start gap-3 min-w-0">
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-danger-surface text-danger-text mt-0.5">
                          <Icon name="receipt_long" className="text-[18px]" />
                        </span>
                        <div className="flex flex-col min-w-0">
                          <span className="font-body-bold text-body-bold text-text-primary truncate">
                            {row.category}
                          </span>
                          <span className="font-caption text-caption text-text-muted truncate">
                            {row.description || "Pengeluaran operasional"}
                          </span>
                          <span className="font-caption text-caption text-text-secondary mt-0.5">
                            {methodLabel} • {formattedDate}, {formatTimeWib(row.createdAt)} WIB
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0 text-right">
                        <div>
                          <p className="font-body-bold text-body-bold text-danger-text">
                            -{formatRupiah(row.amount)}
                          </p>
                        </div>
                        <Icon
                          name={isExpanded ? "expand_less" : "expand_more"}
                          className="text-text-muted text-[20px]"
                        />
                      </div>
                    </button>

                    {/* Dropdown Rincian Lengkap */}
                    {isExpanded && (
                      <div className="px-3.5 pb-3.5 pt-1 border-t border-border-subtle/80 bg-surface/80 flex flex-col gap-2.5">
                        <div className="grid grid-cols-2 gap-2 pt-1 text-xs">
                          <div className="p-2.5 rounded-xl bg-surface-container-low border border-border-subtle/50 flex flex-col">
                            <span className="text-[11px] text-text-muted">Kategori Biaya</span>
                            <span className="font-bold text-text-primary mt-0.5">{row.category}</span>
                          </div>
                          <div className="p-2.5 rounded-xl bg-surface-container-low border border-border-subtle/50 flex flex-col">
                            <span className="text-[11px] text-text-muted">Metode Pembayaran</span>
                            <span className="font-bold text-text-primary mt-0.5">{methodLabel}</span>
                          </div>
                          <div className="p-2.5 rounded-xl bg-surface-container-low border border-border-subtle/50 flex flex-col">
                            <span className="text-[11px] text-text-muted">Total Pengeluaran</span>
                            <span className="font-bold text-danger-text mt-0.5">
                              {formatRupiah(row.amount)}
                            </span>
                          </div>
                          <div className="p-2.5 rounded-xl bg-surface-container-low border border-border-subtle/50 flex flex-col">
                            <span className="text-[11px] text-text-muted">Waktu Pencatatan</span>
                            <span className="font-bold text-text-primary mt-0.5">
                              {formatTimeWib(row.createdAt)} WIB
                            </span>
                          </div>
                        </div>

                        <div className="p-2.5 rounded-xl bg-surface-container-low/70 flex flex-col gap-1 text-[11px]">
                          <span className="text-text-muted">Keterangan / Keperluan:</span>
                          <span className="text-text-primary font-medium">
                            {row.description || "Tidak ada catatan keterangan."}
                          </span>
                        </div>

                        {row.proofPhotoUrl && (
                          <div className="p-2.5 rounded-xl bg-surface-container-low/70 flex flex-col gap-2 text-[11px]">
                            <span className="text-text-muted font-medium">Foto Bukti / Struk:</span>
                            <div className="flex items-center gap-3">
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img
                                src={row.proofPhotoUrl}
                                alt="Bukti pengeluaran"
                                className="h-16 w-16 object-cover rounded-xl border border-border-subtle shadow-sm"
                              />
                              <a
                                href={row.proofPhotoUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="px-3 py-1.5 rounded-xl bg-brand-50 text-brand-600 font-bold hover:bg-brand-100 transition-colors inline-flex items-center gap-1.5"
                              >
                                <Icon name="open_in_new" className="text-[16px]" />
                                Buka Foto Penuh
                              </a>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </section>
        </>)}
        
        {activeTab === "bayar_nanti" && (
          <BayarNantiTab
            unpaidOrders={unpaidOrders ?? []}
            orderPayments={orderPayments}
            canManage={canManage}
            branchName={branchName}
            onOpenPaymentModal={(order) => {
              setPaymentModal(order);
              setPayAmount('');
              setPayMethod('cash');
              setPayType('full');
              setPayError(null);
            }}
          />
        )}

        </div>{/* end left panel */}

        {/* Right panel: form (desktop only) */}
        {activeTab === "kas" && canManage && (
          <div className="hidden lg:block lg:col-span-1 lg:sticky lg:top-20">
            <section className="clay-card flex flex-col gap-space-md p-space-lg">
              <div className="flex items-center justify-between">
                <h2 className="font-headline-2 text-headline-2 text-text-primary">Catat Transaksi Kas</h2>
                <span className="px-2 py-0.5 rounded-[6px] bg-brand-50 border border-brand-200 text-brand-600 font-micro-badge text-micro-badge">Petty Cash</span>
              </div>
              <form onSubmit={onSubmit} className="flex flex-col gap-space-md">
                <div className="flex flex-col gap-space-xs">
                  <label className="font-caption text-caption text-text-secondary">Jenis</label>
                  <div className="grid grid-cols-2 gap-space-xs">
                    <button
                      type="button"
                      onClick={() => {
                        setForm((f) => ({ ...f, type: "out", category: "Perlengkapan Wash" }));
                        setProofPath(null);
                      }}
                      className={`h-11 rounded-[8px] font-body-bold text-body-bold transition-colors ${
                        form.type === "out"
                          ? "bg-brand-500 text-on-primary shadow-[0px_8px_16px_rgba(37,99,235,0.25)]"
                          : "bg-surface-container-low text-text-secondary shadow-[inset_0px_2px_4px_rgba(255,255,255,0.95)]"
                      }`}
                    >
                      Pengeluaran
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setForm((f) => ({ ...f, type: "in", category: "Lainnya" }));
                        setProofPath(null);
                      }}
                      className={`h-11 rounded-[8px] font-body-bold text-body-bold transition-colors ${
                        form.type === "in"
                          ? "bg-success-base text-white shadow-[0px_8px_16px_rgba(16,185,129,0.25)]"
                          : "bg-surface-container-low text-text-secondary shadow-[inset_0px_2px_4px_rgba(255,255,255,0.95)]"
                      }`}
                    >
                      Pemasukan
                    </button>
                  </div>
                </div>

                <div className="flex flex-col gap-space-xs">
                  <label className="font-caption text-caption text-text-secondary">Kategori</label>
                  <select
                    value={form.category}
                    onChange={(e) => setForm((f) => ({ ...f, category: e.target.value }))}
                    className="h-12 rounded-[8px] bg-surface px-3 font-body-regular text-body-regular text-text-primary shadow-[inset_0px_2px_4px_rgba(15,23,42,0.06)]"
                  >
                    {CATEGORIES_OUT.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex flex-col gap-space-xs">
                  <label className="font-caption text-caption text-text-secondary">
                    Metode Pembayaran
                  </label>
                  <div className="grid grid-cols-3 gap-space-xs">
                    {PAYMENT_OPTIONS.map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        onClick={() =>
                          setForm((f) => ({ ...f, paymentMethod: option.value }))
                        }
                        className={`h-11 rounded-xl font-caption text-caption transition-colors ${
                          form.paymentMethod === option.value
                            ? "bg-primary text-white shadow-[0px_8px_16px_rgba(37,99,235,0.25)]"
                            : "bg-surface-container-low text-text-secondary shadow-[inset_0px_2px_4px_rgba(255,255,255,0.95)]"
                        }`}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex flex-col gap-space-xs">
                  <label className="font-caption text-caption text-text-secondary">Nominal</label>
                  <div className="relative flex items-center h-12 rounded-xl bg-surface shadow-[inset_0px_2px_4px_rgba(15,23,42,0.06)] px-3">
                    <span className="font-body-bold text-headline-2 text-primary-container pr-2">Rp</span>
                    <input
                      value={form.amount}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, amount: e.target.value.replace(/\D/g, "") }))
                      }
                      placeholder="120000"
                      inputMode="numeric"
                      className="w-full h-full bg-transparent font-headline-2 text-headline-2 font-semibold text-text-primary focus:outline-none"
                    />
                  </div>
                </div>

                <div className="flex flex-col gap-space-xs">
                  <label className="font-caption text-caption text-text-secondary">Keterangan</label>
                  <input
                    value={form.description}
                    onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                    placeholder="Keterangan transaksi"
                    className="h-12 rounded-[8px] bg-surface px-3 font-body-regular text-body-regular text-text-primary shadow-[inset_0px_2px_4px_rgba(15,23,42,0.06)]"
                  />
                </div>

                {needsProof ? (
                  <div className="flex flex-col gap-space-xs">
                    <label className="font-caption text-caption text-text-secondary">
                      Bukti Nota (wajib)
                    </label>
                    {proofPath ? (
                      <div className="flex items-center justify-between gap-2 rounded-xl bg-success-surface text-success-text px-3 py-2.5">
                        <span className="flex items-center gap-2 font-caption text-caption">
                          <Icon name="check_circle" className="text-[18px]" />
                          Foto nota terlampir
                        </span>
                        <button
                          type="button"
                          onClick={() => setProofPath(null)}
                          className="font-micro-badge text-micro-badge font-semibold uppercase"
                        >
                          Ganti
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={openCamera}
                        className="h-12 rounded-xl bg-surface-container-low text-text-secondary font-caption text-caption flex items-center justify-center gap-2 shadow-[inset_0px_2px_4px_rgba(255,255,255,0.95)]"
                      >
                        <Icon name="photo_camera" className="text-[18px]" />
                        Ambil foto nota
                      </button>
                    )}
                  </div>
                ) : null}

                {error && <p className="font-caption text-caption text-danger-text">{error}</p>}
                {success && (
                  <p className="font-caption text-caption text-success-text">{success}</p>
                )}

                <button
                  type="submit"
                  disabled={disabled}
                  className="h-[50px] rounded-[8px] primary-gradient clay-glow text-on-primary font-body-bold text-body-bold shadow-[0px_10px_22px_rgba(37,99,235,0.24)] disabled:opacity-60"
                >
                  {loading ? "Menyimpan..." : "Simpan Transaksi"}
                </button>
              </form>
            </section>
          </div>
        )}

        </div>{/* end 2-panel grid */}
      </div>{/* end pb-nav */}

      {cameraOpen ? (
        <Modal open={cameraOpen} onClose={closeCamera} title="Foto Bukti">
          <div className="relative w-full">
          <video
            ref={videoRef}
            playsInline
            muted
            className="w-full max-w-[420px] aspect-square object-cover rounded-[10px]"
          />
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={closeCamera}
              className="h-12 px-5 rounded-[8px] bg-white/15 text-white font-body-bold text-body-bold"
            >
              Batal
            </button>
            <button
              type="button"
              onClick={captureProof}
              disabled={loading}
              className="h-14 w-14 rounded-[8px] primary-gradient text-on-primary flex items-center justify-center clay-glow disabled:opacity-60"
              aria-label="Ambil foto"
            >
              <Icon name="photo_camera" className="text-[28px]" />
            </button>
          </div>
          </div>
        </Modal>
      ) : null}

      {/* Payment Modal */}
      {paymentModal ? (
        <>
          <div
            className="fixed inset-0 z-[70] bg-black/50"
            onClick={() => setPaymentModal(null)}
          />
          <div
            className="fixed inset-x-0 bottom-0 z-[71] max-h-[92dvh] bg-surface rounded-t-[10px] flex flex-col shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-center justify-between px-5 pt-5 pb-3">
              <h3 className="font-headline-2 text-headline-2 text-text-primary">Catat Pembayaran</h3>
              <button
                type="button"
                onClick={() => setPaymentModal(null)}
                className="w-10 h-10 rounded-xl bg-surface-container-low flex items-center justify-center text-text-secondary "
                aria-label="Tutup"
              >
                <Icon name="close" className="text-[22px]" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-5 pb-6 flex flex-col gap-4">
              {/* Order summary */}
              <div className="rounded-[8px] bg-surface-container/60 p-4 flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <span className="font-caption text-caption text-text-muted">No. Order</span>
                  <span className="font-body-bold text-body-bold text-text-primary">{paymentModal.orderNumber}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="font-caption text-caption text-text-muted">Kendaraan</span>
                  <span className="font-body-bold text-body-bold text-text-primary">
                    {paymentModal.licensePlate} {paymentModal.vehicleModel}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="font-caption text-caption text-text-muted">Total</span>
                  <span className="font-body-bold text-body-bold text-text-primary">{formatRupiah(paymentModal.totalPrice)}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="font-caption text-caption text-text-muted">Sudah Dibayar</span>
                  <span className="font-body-bold text-body-bold text-success-text">{formatRupiah(paymentModal.paidAmount)}</span>
                </div>
                <div className="flex items-center justify-between border-t border-border-subtle pt-2">
                  <span className="font-caption text-caption text-warning-text">Sisa Pembayaran</span>
                  <span className="font-body-bold text-body-bold text-warning-text">
                    {formatRupiah(paymentModal.totalPrice - paymentModal.paidAmount)}
                  </span>
                </div>
              </div>

              {/* Payment history for this order */}
              {orderPayments.filter((p) => p.orderId === paymentModal.id).length > 0 ? (
                <div className="flex flex-col gap-2">
                  <p className="font-body-bold text-body-bold text-text-secondary">Riwayat Pembayaran</p>
                  {orderPayments
                    .filter((p) => p.orderId === paymentModal.id)
                    .map((p) => (
                      <div key={p.id} className="flex items-center justify-between rounded-xl bg-surface-container/60 px-3 py-2.5">
                        <div>
                          <p className="font-caption text-caption text-text-primary">
                            {p.paymentType === 'dp' ? 'DP' : p.paymentType === 'pelunasan' ? 'Pelunasan' : 'Lunas'} &bull; {
                              p.paymentMethod === 'cash' ? 'Tunai' : p.paymentMethod === 'qris' ? 'QRIS' : 'Transfer'
                            }
                          </p>
                          <p className="font-caption text-caption text-text-muted">{formatTimeWib(p.createdAt)} WIB</p>
                        </div>
                        <span className="font-body-bold text-body-bold text-success-text">{formatRupiah(p.amount)}</span>
                      </div>
                    ))}
                </div>
              ) : null}

              {/* Input fields */}
              <div className="flex flex-col gap-3">
                <div className="flex flex-col gap-1">
                  <label className="font-caption text-caption text-text-secondary">Jumlah Bayar</label>
                  <div className="relative flex items-center h-12 rounded-xl bg-surface shadow-[inset_0px_2px_4px_rgba(15,23,42,0.06)] px-3">
                    <span className="font-body-bold text-headline-2 text-primary-container pr-2">Rp</span>
                    <input
                      value={payAmount}
                      onChange={(e) => setPayAmount(e.target.value.replace(/[^0-9]/g, ''))}
                      placeholder="0"
                      inputMode="numeric"
                      className="w-full h-full bg-transparent font-headline-2 text-headline-2 font-semibold text-text-primary focus:outline-none"
                    />
                  </div>
                </div>

                <div className="flex flex-col gap-1">
                  <label className="font-caption text-caption text-text-secondary">Metode Pembayaran</label>
                  <div className="grid grid-cols-3 gap-2">
                    {PAYMENT_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setPayMethod(opt.value as 'cash' | 'qris' | 'bank_transfer')}
                        className={`h-11 rounded-xl font-caption text-caption transition-colors ${
                          payMethod === opt.value
                            ? "bg-primary text-white shadow-[0px_8px_16px_rgba(37,99,235,0.25)]"
                            : "bg-surface-container-low text-text-secondary"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex flex-col gap-1">
                  <label className="font-caption text-caption text-text-secondary">Tipe Pembayaran</label>
                  <div className="grid grid-cols-2 gap-2">
                    {([
                      { value: 'pelunasan', label: 'Pelunasan Sebagian' },
                      { value: 'full', label: 'Lunas' },
                    ] as const).map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setPayType(opt.value)}
                        className={`h-11 rounded-xl font-caption text-caption transition-colors ${
                          payType === opt.value
                            ? "bg-primary text-white shadow-[0px_8px_16px_rgba(37,99,235,0.25)]"
                            : "bg-surface-container-low text-text-secondary"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {payError && (
                <p className="font-caption text-caption text-danger-text">{payError}</p>
              )}

              <div className="flex flex-col gap-2 pt-1">
                <a
                  href={`/invoice/${paymentModal.id}`}
                  className="w-full h-11 rounded-xl bg-brand-50 border border-brand-200 text-brand-700 font-caption text-caption font-bold flex items-center justify-center gap-1.5 hover:bg-brand-100 transition-colors"
                >
                  <Icon name="description" className="text-[18px]" />
                  <span>{paymentModal.paidAmount > 0 ? "Cetak Invoice DP / Pelunasan A4" : "Lihat / Cetak Invoice A4"}</span>
                </a>
              </div>

              <div className="flex gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => setPaymentModal(null)}
                  className="flex-1 py-3 rounded-[8px] bg-surface-container-low text-text-secondary font-body-bold text-body-bold"
                >
                  Batal
                </button>
                <button
                  type="button"
                  disabled={payLoading}
                  onClick={handleRecordPayment}
                  className="flex-1 py-3 rounded-[8px] primary-gradient clay-glow text-white font-body-bold text-body-bold disabled:opacity-60 flex items-center justify-center gap-2"
                >
                  {payLoading ? (
                    <>
                      <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                      Menyimpan...
                    </>
                  ) : (
                    <>
                      <Icon name="payments" className="text-[20px]" />
                      Catat Pembayaran
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}

function BayarNantiTab({
  unpaidOrders,
  orderPayments,
  canManage,
  branchName,
  onOpenPaymentModal,
}: {
  unpaidOrders: UnpaidOrder[];
  orderPayments: OrderPayment[];
  canManage: boolean;
  branchName: string;
  onOpenPaymentModal: (order: UnpaidOrder) => void;
}) {
  if (unpaidOrders.length === 0) {
    return (
      <div className="py-12 text-center">
        <Icon name="check_circle" className="text-[48px] text-success-text mx-auto mb-3" />
        <p className="font-body-bold text-body-bold text-text-primary">Semua Order Lunas</p>
        <p className="font-caption text-caption text-text-secondary mt-1">
          Tidak ada order &quot;Bayar Nanti&quot; yang perlu diselesaikan.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-space-md">
      <section className="clay-card flex flex-col gap-space-md p-space-lg">
        <div className="flex items-center justify-between">
          <h2 className="font-headline-2 text-headline-2 text-text-primary">Order Bayar Nanti</h2>
          <span className="font-caption text-caption text-text-muted">
            {unpaidOrders.length} order menunggu pembayaran
          </span>
        </div>
        <div className="flex flex-col gap-space-sm">
          {unpaidOrders.map((order) => {
            const isPartial = order.paidAmount > 0;
            const sisa = order.totalPrice - order.paidAmount;
            return (
              <div
                key={order.id}
                className="flex flex-col gap-3 p-4 bg-surface rounded-[10px] border border-border-subtle shadow-subtle"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-body-bold text-body-bold text-text-primary">
                        {order.orderNumber}
                      </span>
                      {isPartial ? (
                        <span className="px-2 py-0.5 rounded-[6px] bg-warning-surface border border-amber-200 text-warning-text font-micro-badge text-micro-badge">
                          DP / Sebagian
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded-[6px] bg-danger-surface border border-red-200 text-danger-text font-micro-badge text-micro-badge">
                          Belum Bayar
                        </span>
                      )}
                    </div>
                    <p className="font-caption text-caption text-text-muted mt-1">
                      {order.customerName} &bull; {order.licensePlate} &bull; {order.vehicleModel}
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  <div className="rounded-[8px] bg-surface-variant border border-border-subtle p-2.5">
                    <p className="font-caption text-caption text-text-muted">Total</p>
                    <p className="font-body-bold text-body-bold text-text-primary mt-0.5 text-sm tabular-nums">{formatRupiah(order.totalPrice)}</p>
                  </div>
                  <div className="rounded-[8px] bg-surface-variant border border-border-subtle p-2.5">
                    <p className="font-caption text-caption text-text-muted">Dibayar</p>
                    <p className="font-body-bold text-body-bold text-success-text mt-0.5 text-sm tabular-nums">{formatRupiah(order.paidAmount)}</p>
                  </div>
                  <div className="rounded-[8px] bg-warning-surface border border-amber-200 p-2.5">
                    <p className="font-caption text-caption text-warning-text">Sisa</p>
                    <p className="font-body-bold text-body-bold text-warning-text mt-0.5 text-sm tabular-nums">{formatRupiah(sisa)}</p>
                  </div>
                </div>

                {canManage && (
                  <button
                    type="button"
                    onClick={() => onOpenPaymentModal(order)}
                    className="w-full min-h-[44px] rounded-[8px] primary-gradient clay-glow text-white font-body-bold text-body-bold flex items-center justify-center gap-2 hover:opacity-95 transition-opacity"
                  >
                    <Icon name="payments" className="text-[18px]" />
                    Catat Pembayaran
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
