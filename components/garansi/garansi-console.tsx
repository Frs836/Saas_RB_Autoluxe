"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { formatDateWib, todayWibIso } from "@/lib/format";
import { createClient } from "@/lib/supabase/client";
import { Icon } from "@/components/ui/icon";
import { Modal } from "@/components/ui/modal";
import { WarrantyQrCard } from "@/components/garansi/warranty-qr-card";
import { QrScannerModal } from "@/components/garansi/qr-scanner-modal";
import {
  CONTAMINANT_OPTIONS,
  HYDROPHOBIC_OPTIONS,
  MAINTENANCE_CHECKLIST_ITEMS,
  SWIRL_OPTIONS,
  WARRANTY_AFTER_OPTIONS,
  WATERSPOT_OPTIONS,
} from "@/lib/coating-passport";

type Order = {
  id: string;
  orderNumber: string;
  customerName: string;
  vehiclePlate: string | null;
  vehicleModel?: string | null;
  vehicleYearColor?: string | null;
  vin?: string | null;
  initialOdometerKm?: number | null;
  applicationAreas?: string[] | null;
  servicePackage?: string | null;
  totalPrice: number;
  completedAt: string | null;
};

type Warranty = {
  id: string;
  orderId: string | null;
  warrantyCode: string;
  startDate: string;
  endDate: string;
  status: string;
  packageTier?: string | null;
  warrantyYears?: number | null;
  applicationAreas?: string[] | null;
  qcByName?: string | null;
};

type MaintenanceScheduleRow = {
  id: string;
  orderId: string;
  warrantyId: string | null;
  cycleNumber: number | null;
  scheduleType: string;
  dueDate: string;
  graceUntil: string | null;
  actualDate: string | null;
  odometerKm: number | null;
  status: string;
  hydrophobicStatus: string | null;
  waterspotStatus: string | null;
  swirlStatus: string | null;
  contaminantStatus: string | null;
  checklist: Record<string, boolean>;
  maintenanceCost: number;
  warrantyStatusAfter: string | null;
  notes: string | null;
  qcByName: string | null;
};

type ExistingClaim = {
  id: string;
  orderId: string;
  claimDate: string;
  status: string;
  problemDescription: string;
  resolutionNote?: string | null;
};

const CLAIM_STATUS_STYLE: Record<string, string> = {
  pending: "bg-warning-surface text-warning-text",
  approved: "bg-success-surface text-success-text",
  rejected: "bg-danger-surface text-danger-text",
};

const CLAIM_STATUS_LABEL: Record<string, string> = {
  pending: "Diproses",
  approved: "Disetujui",
  rejected: "Ditolak",
};

export function GaransiConsole({
  orders,
  warranties,
  schedules = [],
  claims,
  canManage,
  search,
  qcDefaultName = "",
}: {
  orders: Order[];
  warranties: Warranty[];
  schedules?: MaintenanceScheduleRow[];
  claims: ExistingClaim[];
  canManage: boolean;
  search: string | null;
  qcDefaultName?: string;
}) {
  const router = useRouter();
  const [selectedOrderId, setSelectedOrderId] = useState<string>("");
  const [problem, setProblem] = useState("");
  const [loading, setLoading] = useState(false);
  const [decidingId, setDecidingId] = useState<string | null>(null);
<<<<<<< HEAD
  const [scannerOpen, setScannerOpen] = useState(false);
=======
>>>>>>> 8fefa9646c9104e05ab2df7174a24d82955b6f00
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // State modal konfirmasi maintenance berkala
  const [activeSchedule, setActiveSchedule] = useState<MaintenanceScheduleRow | null>(null);
  const [mActualDate, setMActualDate] = useState(() => todayWibIso());
  const [mOdo, setMOdo] = useState("");
  const [mHydrophobic, setMHydrophobic] = useState<string>("Optimal");
  const [mWaterspot, setMWaterspot] = useState<string>("Bersih");
  const [mSwirl, setMSwirl] = useState<string>("Ringan");
  const [mContaminant, setMContaminant] = useState<string>("Bersih");
  const [mChecklist, setMChecklist] = useState<Record<string, boolean>>({});
  const [mWarrantyAfter, setMWarrantyAfter] = useState<string>("Aktif");
  const [mNotes, setMNotes] = useState("");
  const [mQcName, setMQcName] = useState(qcDefaultName);
  const [mBusy, setMBusy] = useState(false);

  const today = todayWibIso();

  const warrantyByOrderId = useMemo(() => {
    const map = new Map<string, Warranty>();
    for (const warranty of warranties) {
      if (warranty.orderId) map.set(warranty.orderId, warranty);
    }
    return map;
  }, [warranties]);

  const schedulesByOrderId = useMemo(() => {
    const map = new Map<string, MaintenanceScheduleRow[]>();
    for (const row of schedules) {
      const list = map.get(row.orderId) ?? [];
      list.push(row);
      map.set(row.orderId, list);
    }
    return map;
  }, [schedules]);

  const claimByOrderId = useMemo(() => {
    const map = new Map<string, ExistingClaim>();
    for (const claim of claims) map.set(claim.orderId, claim);
    return map;
  }, [claims]);

  // Auto-select jika pencarian (mis. dari Scan QR WRT-...) mengarah ke 1 order spesifik
  useEffect(() => {
    if (!search || selectedOrderId) return;
    const upper = search.trim().toUpperCase();
    const byWarranty = warranties.find((w) => w.warrantyCode.toUpperCase() === upper);
    if (byWarranty?.orderId) {
      setSelectedOrderId(byWarranty.orderId);
      return;
    }
    if (orders.length === 1) {
      setSelectedOrderId(orders[0].id);
    }
  }, [search, orders, warranties, selectedOrderId]);

  const selectedOrder = useMemo(
    () => orders.find((o) => o.id === selectedOrderId) ?? null,
    [orders, selectedOrderId],
  );

  const selectedWarranty = selectedOrder
    ? (warrantyByOrderId.get(selectedOrder.id) ?? null)
    : null;

  const selectedSchedules = useMemo(
    () => (selectedOrder ? (schedulesByOrderId.get(selectedOrder.id) ?? []) : []),
    [selectedOrder, schedulesByOrderId],
  );

  const eligibility = useMemo(() => {
    if (!selectedOrder) return null;
    const existing = claimByOrderId.get(selectedOrder.id);
    if (existing?.status === "pending") {
      return { ok: false, reason: "Sudah ada klaim yang sedang diproses." };
    }
    if (!selectedWarranty) {
      return { ok: false, reason: "Order ini tidak memiliki sertifikat garansi." };
    }
    if (selectedWarranty.endDate < today) {
      return {
        ok: false,
        reason: `Masa garansi berakhir pada ${formatDateWib(selectedWarranty.endDate)}.`,
      };
    }
    if (selectedWarranty.status !== "active") {
      return {
        ok: false,
        reason: `Sertifikat garansi berstatus ${selectedWarranty.status}.`,
      };
    }
    return { ok: true, reason: null };
  }, [claimByOrderId, selectedOrder, selectedWarranty, today]);

  const canSubmit =
    canManage && Boolean(selectedOrder) && problem.trim().length >= 10 && !loading;

  const openConfirmMaintenance = useCallback(
    (row: MaintenanceScheduleRow) => {
      setActiveSchedule(row);
      setMActualDate(row.actualDate ?? today);
      setMOdo(row.odometerKm ? String(row.odometerKm) : "");
      setMHydrophobic(row.hydrophobicStatus ?? "Optimal");
      setMWaterspot(row.waterspotStatus ?? "Bersih");
      setMSwirl(row.swirlStatus ?? "Ringan");
      setMContaminant(row.contaminantStatus ?? "Bersih");
      setMChecklist(row.checklist ?? {});
      setMWarrantyAfter(row.warrantyStatusAfter ?? "Aktif");
      setMNotes(row.notes ?? "");
      setMQcName(row.qcByName ?? qcDefaultName);
      setError(null);
      setSuccess(null);
    },
    [today, qcDefaultName],
  );

  const isGraceExceeded = useMemo(() => {
    if (!activeSchedule) return false;
    const limit = activeSchedule.graceUntil ?? activeSchedule.dueDate;
    return mActualDate > limit;
  }, [activeSchedule, mActualDate]);

  async function handleConfirmMaintenance(e: React.FormEvent) {
    e.preventDefault();
    if (!activeSchedule) return;
    setMBusy(true);
    setError(null);
    setSuccess(null);

    try {
      const supabase = createClient();
      const { error: rpcErr } = await (supabase as any).rpc("confirm_maintenance_schedule", {
        p_schedule_id: activeSchedule.id,
        p_actual_date: mActualDate,
        p_odometer_km: mOdo.trim() ? Number(mOdo.replace(/\D/g, "")) : null,
        p_hydrophobic_status: mHydrophobic,
        p_waterspot_status: mWaterspot,
        p_swirl_status: mSwirl,
        p_contaminant_status: mContaminant,
        p_checklist: mChecklist,
        p_maintenance_cost: 0,
        p_warranty_status_after: mWarrantyAfter,
        p_notes: mNotes.trim() || null,
        p_qc_by_name: mQcName.trim() || null,
      });

      if (rpcErr) {
        setError(rpcErr.message);
        return;
      }

      setSuccess(
        `Logbook maintenance ke-${activeSchedule.cycleNumber ?? ""} berhasil dikonfirmasi.`,
      );
      setActiveSchedule(null);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal menyimpan konfirmasi maintenance.");
    } finally {
      setMBusy(false);
    }
  }

  const onSubmit = useCallback(
    async (event: React.FormEvent) => {
      event.preventDefault();
      if (!selectedOrderId) return;

      setError(null);
      setSuccess(null);
      setLoading(true);

      try {
        const supabase = createClient();
        const { error: rpcError } = await supabase.rpc("create_warranty_claim", {
          p_order_id: selectedOrderId,
          p_problem_description: problem.trim(),
          p_proof_photo_url: undefined,
        });

        if (rpcError) {
          setError(rpcError.message);
          return;
        }

        setProblem("");
        setSuccess("Klaim garansi diajukan dan menunggu peninjauan.");
        router.refresh();
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "Terjadi kesalahan, coba lagi.",
        );
      } finally {
        setLoading(false);
      }
    },
    [problem, router, selectedOrderId],
  );

  const handleDecideClaim = useCallback(
    async (claimId: string, decision: "approved" | "rejected") => {
      const promptMsg =
        decision === "approved"
          ? "Catatan penanganan / jadwal pengerjaan ulang (opsional):"
          : "Alasan penolakan klaim garansi (wajib min. 5 karakter):";
      const note = window.prompt(
        promptMsg,
        decision === "approved" ? "Disetujui untuk perbaikan/recoat sesuai garansi" : "",
      );
      if (note === null) return;
      if (decision === "rejected" && note.trim().length < 5) {
        setError("Alasan penolakan wajib diisi minimal 5 karakter.");
        return;
      }

      setDecidingId(claimId);
      setError(null);
      setSuccess(null);
      try {
        const supabase = createClient();
        const { error: rpcError } = await (supabase as any).rpc("decide_warranty_claim", {
          p_claim_id: claimId,
          p_decision: decision,
          p_resolution_note: note.trim() || null,
        });
        if (rpcError) {
          setError(rpcError.message);
          return;
        }
        setSuccess(
          decision === "approved"
            ? "Klaim garansi disetujui."
            : "Klaim garansi ditolak.",
        );
        router.refresh();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Gagal memproses klaim.");
      } finally {
        setDecidingId(null);
      }
    },
    [router],
  );

<<<<<<< HEAD
  function scheduleBadge(row: MaintenanceScheduleRow) {
    if (row.status === "completed") {
      return { text: "Selesai", cls: "bg-emerald-50 text-emerald-700 border-emerald-200" };
    }
    if (row.status === "missed") {
      return { text: "Terlewat", cls: "bg-red-50 text-red-700 border-red-200" };
    }
    const grace = row.graceUntil ?? row.dueDate;
    if (today > grace) {
      return { text: "Lewat Toleransi", cls: "bg-red-50 text-red-700 border-red-200" };
    }
    if (today >= row.dueDate) {
      return { text: "Toleransi 14 Hari", cls: "bg-amber-50 text-amber-700 border-amber-200" };
    }
    return { text: "Terjadwal", cls: "bg-slate-50 text-slate-700 border-slate-200" };
  }

=======
>>>>>>> 8fefa9646c9104e05ab2df7174a24d82955b6f00
  return (
    <div className="min-h-screen bg-canvas">
      <div className="pb-nav-plain lg:pb-8 px-gutter pt-4 space-y-space-lg lg:grid lg:grid-cols-3 lg:gap-6 lg:px-6 lg:py-6 lg:items-start">
        <section className="clay-card rounded-[10px] flex flex-col gap-space-md p-space-lg lg:col-span-1 lg:sticky lg:top-20">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-headline-2 text-headline-2 text-text-primary">
              Garansi &amp; Scan QR
            </h2>
            <button
              type="button"
              onClick={() => setScannerOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[8px] primary-gradient text-white text-[12px] font-semibold shadow-xs hover:opacity-90"
            >
              <Icon name="qr_code_scanner" className="text-[16px]" />
              Scan QR
            </button>
          </div>

          <div className="flex flex-col gap-space-xs">
            <label className="font-caption text-caption text-text-secondary">
              Cari kode garansi (`WRT-...`), plat, atau nomor order
            </label>
            <form action="/garansi" method="get" className="flex gap-2">
              <input
                type="search"
                name="q"
                defaultValue={search ?? ""}
                placeholder="WRT-..., B 1234 XYZ, ORD-..."
                className="flex-1 h-11 px-3.5 rounded-[8px] border border-border bg-surface font-body text-body text-text-primary outline-none focus:border-brand-500 focus:ring-1 focus:ring-brand-500"
              />
              <button
                type="submit"
                className="h-11 px-4 rounded-[8px] border border-brand-200 bg-brand-50 text-brand-700 font-caption text-caption flex items-center gap-1 hover:bg-brand-100 transition-colors"
              >
                <Icon name="search" className="text-[16px]" />
                Cari
              </button>
            </form>
            {search ? (
              <button
                type="button"
                onClick={() => {
                  setSelectedOrderId("");
                  router.push("/garansi");
                }}
                className="self-start font-micro-badge text-micro-badge text-brand-700 hover:underline"
              >
                Bersihkan pencarian
              </button>
            ) : null}
          </div>

          <form onSubmit={onSubmit} className="flex flex-col gap-space-md">
            <div className="flex flex-col gap-space-xs">
              <label className="font-caption text-caption text-text-secondary">
                Pilih Unit / Order
              </label>
              <select
                value={selectedOrderId}
                onChange={(e) => {
                  setSelectedOrderId(e.target.value);
                  setError(null);
                  setSuccess(null);
                }}
                className="h-11 rounded-[8px] border border-border bg-surface px-3 font-body text-body text-text-primary outline-none focus:border-brand-500 focus:ring-1 focus:ring-brand-500"
              >
                <option value="">Pilih order...</option>
                {orders.map((order) => {
                  const wrt = warrantyByOrderId.get(order.id);
                  return (
                    <option key={order.id} value={order.id}>
                      {wrt ? `${wrt.warrantyCode} • ` : ""}
                      {order.orderNumber} - {order.vehiclePlate ?? "-"} - {order.customerName}
                    </option>
                  );
                })}
              </select>
              {orders.length === 0 ? (
                <span className="font-micro-badge text-micro-badge text-text-muted">
                  {search
                    ? "Tidak ada order yang cocok dengan pencarian."
                    : "Belum ada order selesai."}
                </span>
              ) : null}
            </div>

            <div className="flex flex-col gap-space-xs">
              <label className="font-caption text-caption text-text-secondary">
                Ajukan Klaim Garansi (Opsional)
              </label>
              <textarea
                value={problem}
                onChange={(e) => setProblem(e.target.value)}
                placeholder="Deskripsikan kerusakan/keluhan pelanggan (minimal 10 karakter)"
                rows={3}
                className="rounded-[8px] border border-border bg-surface px-3.5 py-2.5 font-body text-body text-text-primary outline-none focus:border-brand-500 focus:ring-1 focus:ring-brand-500"
              />
              {problem.length > 0 && problem.trim().length < 10 ? (
                <p className="font-caption text-caption text-warning-text">
                  Detail keluhan masih terlalu pendek ({problem.trim().length}/10).
                </p>
              ) : null}
            </div>

            {eligibility && !eligibility.ok ? (
              <p className="font-caption text-caption text-danger-text">
                {eligibility.reason}
              </p>
            ) : null}
            {error && (
              <p className="font-caption text-caption text-danger-text">{error}</p>
            )}
            {success && (
              <p className="font-caption text-caption text-success-text">{success}</p>
            )}

            <button
              type="submit"
              disabled={!canSubmit || (eligibility ? !eligibility.ok : true)}
              className="h-11 rounded-[8px] primary-gradient clay-glow text-white font-body-bold text-body-bold hover:opacity-90 transition-opacity disabled:opacity-60"
            >
              {loading ? "Mengirim..." : "Ajukan Klaim Garansi"}
            </button>
          </form>
        </section>

        <div className="lg:col-span-2 flex flex-col gap-space-lg">
<<<<<<< HEAD
          {selectedOrder ? (
            <section className="clay-card rounded-[10px] flex flex-col gap-space-md p-space-lg">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="font-headline-2 text-headline-2 text-text-primary">
                    Coating Passport &amp; Logbook Maintenance
                  </h2>
                  <p className="font-caption text-caption text-text-secondary">
                    {selectedOrder.orderNumber} • {selectedOrder.vehiclePlate ?? "-"} •{" "}
                    {selectedOrder.vehicleModel ?? "-"}
                    {selectedOrder.vehicleYearColor ? ` (${selectedOrder.vehicleYearColor})` : ""}
                  </p>
=======
        <section className="clay-card rounded-[10px] flex flex-col gap-space-md p-space-lg">
          <div className="flex items-center justify-between">
            <h2 className="font-headline-2 text-headline-2 text-text-primary">
              Riwayat Klaim
            </h2>
            <span className="font-caption text-caption text-text-muted">
              {claims.length} klaim
            </span>
          </div>
          <div className="flex flex-col gap-space-sm">
            {claims.length === 0 ? (
              <div className="py-8 text-center font-caption text-caption text-text-muted">
                Belum ada klaim
              </div>
            ) : (
              claims.map((claim) => (
                <div
                  key={claim.id}
                  className="flex flex-col gap-space-xs py-3 border-b border-border last:border-b-0"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-body-bold text-body-bold text-text-primary">
                      {orders.find((o) => o.id === claim.orderId)?.orderNumber ??
                        claim.orderId.slice(0, 8)}
                    </span>
                    <span
                      className={`self-start px-2 py-0.5 rounded-[6px] border font-micro-badge text-micro-badge uppercase ${CLAIM_STATUS_STYLE[claim.status] ?? "bg-surface-container text-text-secondary border-border"}`}
                    >
                      {CLAIM_STATUS_LABEL[claim.status] ?? claim.status}
                    </span>
                  </div>
                  <p className="font-caption text-caption text-text-secondary">
                    {claim.problemDescription}
                  </p>
                  {claim.resolutionNote ? (
                    <p className="font-caption text-caption text-text-primary bg-surface-container-low rounded-[6px] px-2.5 py-1.5">
                      Catatan: {claim.resolutionNote}
                    </p>
                  ) : null}
                  <div className="flex items-center justify-between gap-2 flex-wrap pt-1">
                    <p className="font-caption text-caption text-text-muted">
                      Diajukan {formatDateWib(claim.claimDate)}
                    </p>
                    {canManage && claim.status === "pending" && (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={decidingId === claim.id}
                          onClick={() => handleDecideClaim(claim.id, "approved")}
                          className="h-8 px-3 rounded-[6px] bg-emerald-600 hover:bg-emerald-700 text-white font-caption text-caption font-semibold disabled:opacity-50"
                        >
                          Setujui
                        </button>
                        <button
                          type="button"
                          disabled={decidingId === claim.id}
                          onClick={() => handleDecideClaim(claim.id, "rejected")}
                          className="h-8 px-3 rounded-[6px] bg-danger-surface border border-red-200 text-danger-text font-caption text-caption font-semibold disabled:opacity-50"
                        >
                          Tolak
                        </button>
                      </div>
                    )}
                  </div>
>>>>>>> 8fefa9646c9104e05ab2df7174a24d82955b6f00
                </div>
                <span className="font-micro-badge text-micro-badge px-2.5 py-1 rounded-full bg-surface-container-low text-text-secondary">
                  {selectedOrder.servicePackage ?? "-"}
                </span>
              </div>

              {selectedWarranty ? (
                <WarrantyQrCard
                  warrantyCode={selectedWarranty.warrantyCode}
                  startDate={selectedWarranty.startDate}
                  endDate={selectedWarranty.endDate}
                  status={selectedWarranty.status}
                  packageTier={selectedWarranty.packageTier}
                  warrantyYears={selectedWarranty.warrantyYears}
                  applicationAreas={selectedWarranty.applicationAreas ?? selectedOrder.applicationAreas}
                  qcByName={selectedWarranty.qcByName}
                />
              ) : (
                <div className="rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-[13px] text-amber-800">
                  Order ini belum memiliki sertifikat garansi (`WRT-...`). Garansi terbit otomatis setelah QC Review Coating disetujui.
                </div>
              )}

              {selectedSchedules.length > 0 ? (
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between">
                    <h3 className="font-body-bold text-body-bold text-text-primary">
                      Jadwal Maintenance Berkala (Per 6 Bulan)
                    </h3>
                    <span className="font-caption text-caption text-text-muted">
                      {selectedSchedules.filter((s) => s.status === "completed").length} /{" "}
                      {selectedSchedules.length} selesai
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {selectedSchedules.map((row) => {
                      const badge = scheduleBadge(row);
                      return (
                        <div
                          key={row.id}
                          className="rounded-xl border border-border bg-surface p-3 flex flex-col gap-1.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-body-bold text-body-bold text-text-primary">
                              Siklus #{row.cycleNumber ?? row.scheduleType}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded-[6px] border font-micro-badge text-micro-badge ${badge.cls}`}
                            >
                              {badge.text}
                            </span>
                          </div>
                          <p className="font-caption text-caption text-text-secondary">
                            Jatuh tempo: {formatDateWib(row.dueDate)}
                            {row.graceUntil ? ` (Toleransi s/d ${formatDateWib(row.graceUntil)})` : ""}
                          </p>
                          {row.status === "completed" ? (
                            <div className="text-[12px] text-emerald-800 bg-emerald-50/70 rounded-lg p-2 space-y-0.5">
                              <p>
                                Dikerjakan: {row.actualDate ? formatDateWib(row.actualDate) : "-"}
                                {row.odometerKm ? ` • ${row.odometerKm.toLocaleString("id-ID")} km` : ""}
                              </p>
                              <p>
                                Kondisi: Hydro {row.hydrophobicStatus ?? "-"} • WS {row.waterspotStatus ?? "-"} • Swirl {row.swirlStatus ?? "-"}
                              </p>
                              {row.qcByName ? <p>QC: {row.qcByName}</p> : null}
                            </div>
                          ) : canManage ? (
                            <button
                              type="button"
                              onClick={() => openConfirmMaintenance(row)}
                              className="mt-1 h-8 px-3 rounded-[8px] bg-brand-50 border border-brand-200 text-brand-700 text-[12px] font-semibold hover:bg-brand-100 self-start"
                            >
                              Konfirmasi Maintenance
                            </button>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : selectedWarranty ? (
                <p className="font-caption text-caption text-text-muted">
                  Belum ada jadwal maintenance tercatat untuk garansi ini.
                </p>
              ) : null}
            </section>
          ) : null}

          <section className="clay-card rounded-[10px] flex flex-col gap-space-md p-space-lg">
            <div className="flex items-center justify-between">
              <h2 className="font-headline-2 text-headline-2 text-text-primary">
                Riwayat Klaim
              </h2>
              <span className="font-caption text-caption text-text-muted">
                {claims.length} klaim
              </span>
            </div>
            <div className="flex flex-col gap-space-sm">
              {claims.length === 0 ? (
                <div className="py-8 text-center font-caption text-caption text-text-muted">
                  Belum ada klaim
                </div>
              ) : (
                claims.map((claim) => (
                  <div
                    key={claim.id}
                    className="flex flex-col gap-space-xs py-3 border-b border-border last:border-b-0"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-body-bold text-body-bold text-text-primary">
                        {orders.find((o) => o.id === claim.orderId)?.orderNumber ??
                          claim.orderId.slice(0, 8)}
                      </span>
                      <span
                        className={`self-start px-2 py-0.5 rounded-[6px] border font-micro-badge text-micro-badge uppercase ${CLAIM_STATUS_STYLE[claim.status] ?? "bg-surface-container text-text-secondary border-border"}`}
                      >
                        {CLAIM_STATUS_LABEL[claim.status] ?? claim.status}
                      </span>
                    </div>
                    <p className="font-caption text-caption text-text-secondary">
                      {claim.problemDescription}
                    </p>
                    {claim.resolutionNote ? (
                      <p className="font-caption text-caption text-text-primary bg-surface-container-low rounded-[6px] px-2.5 py-1.5">
                        Catatan: {claim.resolutionNote}
                      </p>
                    ) : null}
                    <div className="flex items-center justify-between gap-2 flex-wrap pt-1">
                      <p className="font-caption text-caption text-text-muted">
                        Diajukan {formatDateWib(claim.claimDate)}
                      </p>
                      {canManage && claim.status === "pending" && (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={decidingId === claim.id}
                            onClick={() => handleDecideClaim(claim.id, "approved")}
                            className="h-8 px-3 rounded-[6px] bg-emerald-600 hover:bg-emerald-700 text-white font-caption text-caption font-semibold disabled:opacity-50"
                          >
                            Setujui
                          </button>
                          <button
                            type="button"
                            disabled={decidingId === claim.id}
                            onClick={() => handleDecideClaim(claim.id, "rejected")}
                            className="h-8 px-3 rounded-[6px] bg-danger-surface border border-red-200 text-danger-text font-caption text-caption font-semibold disabled:opacity-50"
                          >
                            Tolak
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>

          <section className="clay-card rounded-[10px] flex flex-col gap-space-md p-space-lg">
            <div className="flex items-center justify-between">
              <h2 className="font-headline-2 text-headline-2 text-text-primary">
                Sertifikat Garansi Aktif
              </h2>
              <span className="font-caption text-caption text-text-muted">
                {warranties.length} item
              </span>
            </div>
            <div className="flex flex-col gap-space-sm">
              {warranties.length === 0 ? (
                <div className="py-8 text-center font-caption text-caption text-text-muted">
                  Belum ada garansi terbit
                </div>
              ) : (
                warranties.map((w) => {
                  const expired = w.endDate < today;
                  return (
                    <button
                      key={w.id}
                      type="button"
                      onClick={() => {
                        if (w.orderId) setSelectedOrderId(w.orderId);
                      }}
                      className="text-left flex flex-col gap-space-xs py-3 border-b border-border last:border-b-0 hover:bg-surface-container-low/60 px-2 rounded-lg transition-colors"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <p className="font-body-bold text-body-bold text-text-primary font-mono">
                          {w.warrantyCode}
                        </p>
                        <span
                          className={`px-2 py-0.5 rounded-[6px] border font-micro-badge text-micro-badge uppercase ${
                            expired
                              ? "bg-red-50 text-red-700 border-red-200"
                              : "bg-emerald-50 text-emerald-700 border-emerald-200"
                          }`}
                        >
                          {expired ? "expired" : w.status}
                        </span>
                      </div>
                      <div className="flex items-center justify-between font-caption text-caption text-text-muted">
                        <span>Mulai: {formatDateWib(w.startDate)}</span>
                        <span>Berakhir: {formatDateWib(w.endDate)}</span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </section>
        </div>
      </div>

      <QrScannerModal
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onDetected={(query) => {
          setSelectedOrderId("");
          router.push(`/garansi?q=${encodeURIComponent(query)}`);
        }}
      />

      <Modal
        open={Boolean(activeSchedule)}
        onClose={() => setActiveSchedule(null)}
        title={`Konfirmasi Maintenance Siklus #${activeSchedule?.cycleNumber ?? ""}`}
      >
        <form onSubmit={handleConfirmMaintenance} className="flex flex-col gap-3">
          {isGraceExceeded ? (
            <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-[12px]">
              Perhatian: Tanggal aktual melewati batas toleransi 14 hari dari jatuh tempo. Pastikan status garansi setelah maintenance dikonfirmasi dengan benar.
            </div>
          ) : null}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <label className="flex flex-col gap-1">
              <span className="font-caption text-caption text-text-secondary">Tanggal Aktual</span>
              <input
                type="date"
                value={mActualDate}
                onChange={(e) => setMActualDate(e.target.value)}
                required
                className="h-10 px-3 rounded-[8px] border border-border-strong bg-surface font-body text-body text-text-primary"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-caption text-caption text-text-secondary">Odometer (KM)</span>
              <input
                value={mOdo}
                onChange={(e) => setMOdo(e.target.value.replace(/\D/g, ""))}
                inputMode="numeric"
                placeholder="cth. 20400"
                className="h-10 px-3 rounded-[8px] border border-border-strong bg-surface font-body text-body text-text-primary"
              />
            </label>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <label className="flex flex-col gap-1">
              <span className="font-caption text-caption text-text-secondary">Hydrophobic</span>
              <select
                value={mHydrophobic}
                onChange={(e) => setMHydrophobic(e.target.value)}
                className="h-10 px-2.5 rounded-[8px] border border-border-strong bg-surface text-[13px]"
              >
                {HYDROPHOBIC_OPTIONS.map((o) => (
                  <option key={o} value={o}>{o}</option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-caption text-caption text-text-secondary">WaterSpot</span>
              <select
                value={mWaterspot}
                onChange={(e) => setMWaterspot(e.target.value)}
                className="h-10 px-2.5 rounded-[8px] border border-border-strong bg-surface text-[13px]"
              >
                {WATERSPOT_OPTIONS.map((o) => (
                  <option key={o} value={o}>{o}</option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-caption text-caption text-text-secondary">Baret Halus (Swirl)</span>
              <select
                value={mSwirl}
                onChange={(e) => setMSwirl(e.target.value)}
                className="h-10 px-2.5 rounded-[8px] border border-border-strong bg-surface text-[13px]"
              >
                {SWIRL_OPTIONS.map((o) => (
                  <option key={o} value={o}>{o}</option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-caption text-caption text-text-secondary">Kontaminan</span>
              <select
                value={mContaminant}
                onChange={(e) => setMContaminant(e.target.value)}
                className="h-10 px-2.5 rounded-[8px] border border-border-strong bg-surface text-[13px]"
              >
                {CONTAMINANT_OPTIONS.map((o) => (
                  <option key={o} value={o}>{o}</option>
                ))}
              </select>
            </label>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="font-caption text-caption text-text-secondary">Checklist Pengerjaan</span>
            <div className="grid grid-cols-1 gap-1.5">
              {MAINTENANCE_CHECKLIST_ITEMS.map((item) => (
                <label
                  key={item.key}
                  className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg border border-border bg-surface-container-low text-[12px] cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={Boolean(mChecklist[item.key])}
                    onChange={(e) =>
                      setMChecklist((prev) => ({ ...prev, [item.key]: e.target.checked }))
                    }
                    className="rounded"
                  />
                  <span>{item.label}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <label className="flex flex-col gap-1">
              <span className="font-caption text-caption text-text-secondary">Status Garansi Setelahnya</span>
              <select
                value={mWarrantyAfter}
                onChange={(e) => setMWarrantyAfter(e.target.value)}
                className="h-10 px-2.5 rounded-[8px] border border-border-strong bg-surface text-[13px]"
              >
                {WARRANTY_AFTER_OPTIONS.map((o) => (
                  <option key={o} value={o}>{o}</option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-caption text-caption text-text-secondary">Nama QC / Pengesahan</span>
              <input
                value={mQcName}
                onChange={(e) => setMQcName(e.target.value)}
                placeholder="Nama staff QC"
                className="h-10 px-3 rounded-[8px] border border-border-strong bg-surface text-[13px]"
              />
            </label>
          </div>

          <label className="flex flex-col gap-1">
            <span className="font-caption text-caption text-text-secondary">Catatan Teknisi</span>
            <textarea
              value={mNotes}
              onChange={(e) => setMNotes(e.target.value)}
              rows={2}
              placeholder="Catatan hasil inspeksi atau perlakuan khusus..."
              className="p-2.5 rounded-[8px] border border-border-strong bg-surface text-[13px]"
            />
          </label>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setActiveSchedule(null)}
              className="px-4 py-2 rounded-[8px] border border-border-strong text-text-secondary text-[13px]"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={mBusy}
              className="px-4 py-2 rounded-[8px] primary-gradient text-white text-[13px] font-semibold disabled:opacity-50"
            >
              {mBusy ? "Menyimpan..." : "Simpan Logbook"}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
