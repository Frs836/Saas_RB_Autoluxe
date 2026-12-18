"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { formatRupiah, formatTimeWib, formatDateWib } from "@/lib/format";
import { PAYMENT_LABELS, whatsappLink } from "@/lib/pos";
import { Icon } from "@/components/ui/icon";
import { Modal } from "@/components/ui/modal";
import {
  categoryNeedsQc,
  detectOrderServiceCategory,
  type WorkflowStep,
} from "@/lib/coating-passport";
import { OrderPaymentModal, type PayableOrder } from "@/components/pos/order-payment-modal";
import { CancelOrderModal, type CancellableOrder } from "@/components/pos/cancel-order-modal";
import { FixPaymentMethodModal, type PaymentFixOrder } from "@/components/pos/fix-payment-method-modal";
import { DeletePermanentOrderModal, type DeletableOrder } from "@/components/pos/delete-permanent-order-modal";
import { useSingleFlight } from "@/lib/use-single-flight";
import { useToast } from "@/components/toast";
import {
  applyOrderStatusAction,
  advanceHandoverAction,
  advanceOrderWorkflowStepAction,
  startOrderWorkAction,
  cancelOrderAction,
} from "@/app/actions/order-status";
import { exportWorkbookXlsx } from "@/lib/export-xlsx";

export type TeamMember = {
  id: string;
  user_id: string;
  full_name: string;
  is_lead: boolean;
};

export type QueueOrder = {
  id: string;
  order_number: string;
  license_plate: string | null;
  vehicle_model: string | null;
  vehicle_size: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  service_package: string | null;
  status: string;
  total_price: number | null;
  paid_amount?: number | null;
  payment_method: string | null;
  payment_state: string | null;
  created_at: string;
  completed_at: string | null;
  assigned_to: string | null;
  cancellation_reason: string | null;
  cancelled_at?: string | null;
  cancel_stage?: string | null;
  branch_id: string | null;
  order_notes?: string | null;
  workflow_steps?: WorkflowStep[] | null;
  current_step_index?: number | null;
  team: TeamMember[];
};

const STATUS_META: Record<string, { label: string; cls: string; icon: string }> = {
  queued:               { label: "Antre",               cls: "bg-warning-surface text-warning-text border border-amber-200",   icon: "hourglass_top"  },
  in_progress:          { label: "Dikerjakan",          cls: "bg-brand-50 text-primary border border-brand-200",             icon: "build"          },
  qc_review:            { label: "Cek QC",              cls: "bg-surface-variant text-text-secondary border border-border-subtle", icon: "fact_check" },
  completed:            { label: "Selesai",             cls: "bg-success-surface text-success-text border border-emerald-200", icon: "task_alt"       },
  menunggu_pembayaran:  { label: "Menunggu Bayar",      cls: "bg-warning-surface text-warning-text border border-amber-200",   icon: "payments"       },
  menunggu_diambil:     { label: "Siap Diambil",        cls: "bg-success-surface text-success-text border border-emerald-200", icon: "local_shipping" },
  diserahkan:           { label: "Diserahkan",          cls: "bg-success-surface text-success-text border border-emerald-200", icon: "verified"       },
  cancelled:            { label: "Dibatalkan",          cls: "bg-danger-surface text-danger-text border border-red-200",       icon: "cancel"         },
};

const TRANSITIONS: Record<string, { status: string; label: string; icon: string; cls?: string }[]> = {
  queued:           [{ status: "in_progress",     label: "Mulai Pengerjaan",       icon: "play_arrow"    }],
  in_progress:      [
    { status: "qc_review",   label: "Ajukan QC",    icon: "fact_check"  },
    { status: "completed",   label: "Selesaikan",   icon: "task_alt"    },
  ],
  qc_review:        [
    { status: "completed",   label: "QC Lulus",   icon: "task_alt",   cls: "bg-success-surface text-success-text border border-emerald-200" },
    { status: "in_progress", label: "Revisi QC",  icon: "undo",       cls: "bg-warning-surface text-warning-text border border-amber-200" },
  ],
  completed:        [{ status: "menunggu_diambil", label: "Siapkan Diambil",        icon: "local_shipping"}],
  menunggu_diambil: [{ status: "diserahkan",       label: "Serahkan ke Pelanggan",  icon: "verified"      }],
};

const STATUS_SERAH_TERIMA = new Set(["menunggu_diambil", "diserahkan"]);

// Deteksi kategori layanan - selaras dengan SQL detect_service_category & Coating Passport
function detectCat(servicePackage: string | null): "wash" | "detailing" | "coating" {
  const cat = detectOrderServiceCategory(servicePackage);
  if (categoryNeedsQc(cat)) return "coating";
  if (cat === "detailing" || cat === "maintenance_coating") return "detailing";
  return "wash";
}

// Filter tombol aksi berdasarkan kategori layanan
function actionsFor(status: string, servicePackage: string | null) {
  const allActions = TRANSITIONS[status] ?? [];
  const cat = detectCat(servicePackage);
  if (status === "in_progress") {
    // ATURAN RESMI: Hanya COATING yang wajib QC!
    // Wash dan Detailing langsung Selesaikan (skip QC).
    return cat === "coating"
      ? allActions.filter((a) => a.status === "qc_review")
      : allActions.filter((a) => a.status === "completed");
  }
  if (status === "qc_review") {
    // Jika order non-coating terlanjur berada di qc_review, beri tombol Selesaikan langsung
    if (cat !== "coating") {
      return [
        { status: "completed", label: "Selesaikan", icon: "task_alt", cls: "bg-success-surface text-success-text" },
        ...allActions,
      ];
    }
  }
  return allActions;
}

const FILTERS = [
  { key: "all",                 label: "Semua"       },
  { key: "queued",              label: "Antre"       },
  { key: "in_progress",         label: "Dikerjakan"  },
  { key: "qc_review",           label: "Cek QC"      },
  { key: "menunggu_pembayaran", label: "Bayar"       },
  { key: "selesai",             label: "Selesai"     },
  { key: "cancelled",           label: "Batal"       },
];

const STATUS_SELESAI = new Set(["completed", "menunggu_diambil", "diserahkan"]);

const STATUS_PRIORITY: Record<string, number> = {
  queued: 1, in_progress: 2, qc_review: 3,
  completed: 4, menunggu_pembayaran: 5, menunggu_diambil: 6, diserahkan: 7, cancelled: 99,
};

function initials(name: string | null) {
  if (!name) return "RB";
  return name.split(/\s+/).slice(0, 2).map((p) => p[0]).join("").toUpperCase();
}

function wibDateKey(iso: string | Date): string {
  const d = typeof iso === "string" ? new Date(iso) : iso;
  if (Number.isNaN(d.getTime())) return "0000-00-00";
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

function addDaysToKey(dateKey: string, delta: number): string {
  const [y, m, d] = dateKey.split("-").map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  dt.setUTCDate(dt.getUTCDate() + delta);
  return dt.toISOString().slice(0, 10);
}

function formatDayHeaderWib(dateKey: string): string {
  const [y, m, d] = dateKey.split("-").map(Number);
  if (!y || !m || !d) return dateKey;
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  const weekday = new Intl.DateTimeFormat("id-ID", {
    weekday: "short",
    timeZone: "Asia/Jakarta",
  })
    .format(dt)
    .toUpperCase();
  const month = new Intl.DateTimeFormat("id-ID", {
    month: "short",
    timeZone: "Asia/Jakarta",
  })
    .format(dt)
    .toUpperCase();
  return `${weekday}, ${d} ${month} ${y}`;
}

export function OrderQueue({
  orders: initialOrders,
  canManage,
  canStartWork,
  canRecordPayment = false,
  canFixPaymentMethod = false,
  canDeletePermanent = false,
  role,
}: {
  orders: QueueOrder[];
  canManage: boolean;
  canStartWork?: boolean;
  canRecordPayment?: boolean;
  canFixPaymentMethod?: boolean;
  canDeletePermanent?: boolean;
  role: string;
}) {
  const router = useRouter();
  const kirimSekali = useSingleFlight();
  const { sukses, gagal } = useToast();

  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [datePreset, setDatePreset] = useState<"all" | "today" | "yesterday" | "custom">("all");
  const [customDate, setCustomDate] = useState(() => wibDateKey(new Date()));
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [payingOrder, setPayingOrder] = useState<PayableOrder | null>(null);
  const [cancellingOrder, setCancellingOrder] = useState<CancellableOrder | null>(null);
  const [fixingPaymentOrder, setFixingPaymentOrder] = useState<PaymentFixOrder | null>(null);

  // Modal state
  const [showTeamModal, setShowTeamModal] = useState(false);
  const [claimOrder, setClaimOrder] = useState<QueueOrder | null>(null);
  const [deletingOrder, setDeletingOrder] = useState<DeletableOrder | null>(null);
  const [availableStaff, setAvailableStaff] = useState<{ id: string; full_name: string; busy: boolean }[]>([]);
  const [selectedStaff, setSelectedStaff] = useState<string[]>([]);
  const [teamModalLoading, setTeamModalLoading] = useState(false);

  // Realtime: auto-refresh queue on INSERT/UPDATE of orders table
  useEffect(() => {
    const supabase = createClient();
    const channel = supabase
      .channel("order-queue-changes")
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "orders" }, () => router.refresh())
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "orders" }, () => router.refresh())
      .subscribe();
    return () => { channel.unsubscribe(); };
  }, [router]);

  const query = search.trim().toLowerCase();
  const isStaff = role === "karyawan";
  const todayKey = wibDateKey(new Date());
  const yesterdayKey = addDaysToKey(todayKey, -1);

  const dateScopedOrders = useMemo(() => {
    if (datePreset === "all") return initialOrders;
    const targetKey =
      datePreset === "today"
        ? todayKey
        : datePreset === "yesterday"
          ? yesterdayKey
          : customDate;
    if (!targetKey) return initialOrders;
    return initialOrders.filter((order) => wibDateKey(order.created_at) === targetKey);
  }, [initialOrders, datePreset, todayKey, yesterdayKey, customDate]);

  const filtered = useMemo(
    () =>
      dateScopedOrders
        .filter((order) => {
          const matchFilter =
            filter === "all"                  ? order.status !== "cancelled"
            : filter === "selesai"            ? STATUS_SELESAI.has(order.status)
            : order.status === filter;
          const matchQuery =
            query === "" ||
            (order.order_number ?? "").toLowerCase().includes(query) ||
            (order.license_plate ?? "").toLowerCase().includes(query) ||
            (!isStaff && (order.customer_name ?? "").toLowerCase().includes(query)) ||
            (order.vehicle_model ?? "").toLowerCase().includes(query);
          return matchFilter && matchQuery;
        })
        .sort((a, b) => {
          const da = wibDateKey(a.created_at);
          const db = wibDateKey(b.created_at);
          if (da !== db) return db.localeCompare(da);
          const pa = STATUS_PRIORITY[a.status] ?? 99;
          const pb = STATUS_PRIORITY[b.status] ?? 99;
          if (pa !== pb) return pa - pb;
          return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
        }),
    [dateScopedOrders, filter, query, isStaff],
  );

  const groupedByDay = useMemo(() => {
    const groups: { dateKey: string; label: string; badge: string | null; orders: QueueOrder[] }[] = [];
    const byKey = new Map<string, QueueOrder[]>();
    for (const order of filtered) {
      const k = wibDateKey(order.created_at);
      const arr = byKey.get(k);
      if (arr) arr.push(order);
      else byKey.set(k, [order]);
    }
    for (const [dateKey, orders] of byKey.entries()) {
      const badge =
        dateKey === todayKey ? "Hari Ini" : dateKey === yesterdayKey ? "Kemarin" : null;
      groups.push({
        dateKey,
        label: formatDayHeaderWib(dateKey),
        badge,
        orders,
      });
    }
    return groups;
  }, [filtered, todayKey, yesterdayKey]);

  const counts = useMemo(() => ({
    queued:               dateScopedOrders.filter((o) => o.status === "queued").length,
    in_progress:          dateScopedOrders.filter((o) => o.status === "in_progress").length,
    qc_review:            dateScopedOrders.filter((o) => o.status === "qc_review").length,
    menunggu_pembayaran:  dateScopedOrders.filter((o) => o.status === "menunggu_pembayaran").length,
    selesai:              dateScopedOrders.filter((o) => STATUS_SELESAI.has(o.status)).length,
    cancelled:            dateScopedOrders.filter((o) => o.status === "cancelled").length,
  }), [dateScopedOrders]);

  async function handleExportExcel() {
    const XLSX = await import("xlsx");
    const rows = [
      ["No Order", "Tanggal", "Jam WIB", "Plat Nomor", "Model", "Layanan", "Status", "Pembayaran", "Metode", "Total", "Dibayar", "Pelanggan", "Keterangan", "Alasan Batal"],
      ...filtered.map((o) => [
        o.order_number,
        formatDateWib(o.created_at),
        formatTimeWib(o.created_at),
        o.license_plate ?? "-",
        o.vehicle_model ?? "-",
        o.service_package ?? "-",
        STATUS_META[o.status]?.label ?? o.status,
        o.payment_state ?? "-",
        o.payment_method ?? "-",
        Number(o.total_price ?? 0),
        Number(o.paid_amount ?? 0),
        isStaff ? "Disembunyikan" : (o.customer_name ?? "-"),
        o.order_notes ?? "",
        o.cancellation_reason ?? "",
      ]),
    ];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), "Antrean Order");
    await exportWorkbookXlsx(XLSX, wb, `Antrean-Order-${todayKey}.xlsx`);
  }

  function handleDeletePermanent(order: QueueOrder) {
    setDeletingOrder({
      id: order.id,
      order_number: order.order_number,
      license_plate: order.license_plate,
      vehicle_model: order.vehicle_model,
      service_package: order.service_package,
      status: order.status,
    });
  }

  async function transition(order: QueueOrder, status: string, targetStepIndex?: number) {
    setBusyId(order.id);
    setError(null);
    type OrderStatus = "queued" | "in_progress" | "qc_review" | "completed" | "cancelled" | "menunggu_pembayaran" | "menunggu_diambil" | "diserahkan";
    let result;
    if (typeof targetStepIndex === "number") {
      result = await advanceOrderWorkflowStepAction(order.id, targetStepIndex);
    } else if (STATUS_SERAH_TERIMA.has(status)) {
      result = await advanceHandoverAction(order.id, status as "menunggu_diambil" | "diserahkan");
    } else {
      result = await applyOrderStatusAction(order.id, status as OrderStatus);
    }
    setBusyId(null);
    if (!result.ok) { setError(result.message); return; }
    router.refresh();
  }

  function cancel(order: QueueOrder) {
    setCancellingOrder({
      id: order.id,
      order_number: order.order_number,
      license_plate: order.license_plate,
      vehicle_model: order.vehicle_model,
      service_package: order.service_package,
      status: order.status,
      paid_amount: order.paid_amount,
      total_price: order.total_price,
      payment_method: order.payment_method,
      payment_state: order.payment_state,
    });
  }

  async function openTeamModal(order: QueueOrder) {
    if (teamModalLoading) return;
    setClaimOrder(order);
    setSelectedStaff([]);
    setTeamModalLoading(true);
    setError(null);
    try {
      const supabase = createClient();
      const { data: staffData } = await supabase
        .from("profiles")
        .select("id, full_name")
        .eq("role", "karyawan")
        .eq("is_active", true)
        .eq("branch_id", order.branch_id ?? "");

      const { data: busyData } = await supabase
        .from("order_team_members")
        .select("profile_id, orders!inner(status, branch_id)")
        .in("orders.status", ["in_progress", "qc_review"])
        .eq("orders.branch_id", order.branch_id ?? "");

      const busyIds = new Set((busyData ?? []).map((r) => r.profile_id as string));
      setAvailableStaff(
        (staffData ?? []).map((s) => ({
          id: s.id,
          full_name: s.full_name ?? "",
          busy: busyIds.has(s.id),
        })),
      );
    } catch {
      setAvailableStaff([]);
    } finally {
      setTeamModalLoading(false);
      setShowTeamModal(true);
    }
  }

  function toggleStaff(id: string) {
    const staff = availableStaff.find((s) => s.id === id);
    if (staff?.busy) return;
    setSelectedStaff((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  }

  async function submitClaimWithTeam() {
    if (!claimOrder) return;
    if (!kirimSekali.mulai()) return;
    if (selectedStaff.length === 0) {
      setError("Pilih minimal satu rekan kerja sebelum memulai.");
      return;
    }
    setTeamModalLoading(true);
    setError(null);
    try {
      const result = await startOrderWorkAction(claimOrder.id, selectedStaff);
      if (!result.ok) throw new Error(result.message);
      sukses("Berhasil", "Order berhasil diklaim dan pengerjaan dimulai.");
      setShowTeamModal(false);
      setClaimOrder(null);
      router.refresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Gagal claim order, coba lagi.";
      gagal("Gagal", msg);
      setError(msg);
    } finally {
      kirimSekali.selesai();
      setTeamModalLoading(false);
    }
  }

  const maxTeam = claimOrder?.vehicle_size?.startsWith("Motor") ? 3 : 4;
  const canSelectMore = selectedStaff.length < maxTeam - 1;

  return (
    <>
      <OrderPaymentModal
        order={payingOrder}
        onClose={() => setPayingOrder(null)}
        onSuccess={() => router.refresh()}
      />
      <CancelOrderModal
        order={cancellingOrder}
        onClose={() => setCancellingOrder(null)}
        onSuccess={() => router.refresh()}
      />
      <FixPaymentMethodModal
        order={fixingPaymentOrder}
        onClose={() => setFixingPaymentOrder(null)}
        onSuccess={() => router.refresh()}
      />
      <DeletePermanentOrderModal
        order={deletingOrder}
        onClose={() => setDeletingOrder(null)}
        onSuccess={(info) => {
          const restored = info?.restoredMaterials ?? 0;
          sukses(
            "Berhasil",
            restored > 0
              ? `Order dihapus permanen & ${restored} item stok dikembalikan ke gudang.`
              : "Order berhasil dihapus permanen.",
          );
          router.refresh();
        }}
      />
      {/* ── Modal Pilih Tim ── */}
      {claimOrder && (
        <Modal open={showTeamModal} onClose={() => setShowTeamModal(false)} title="Pilih Rekan Kerja">
          <div className="flex flex-col gap-4">

            <p className="font-caption text-caption text-text-secondary">
              Order <b>{claimOrder.order_number}</b> ({claimOrder.vehicle_model ?? "Kendaraan"})<br />
              Maks <b>{maxTeam}</b> orang termasuk Anda (lead). Dipilih: <b>{selectedStaff.length}</b>
            </p>

            {/* staff list */}
            {teamModalLoading ? (
              <div className="h-40 flex items-center justify-center">
                <div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin" />
              </div>
            ) : (
              <div className="flex-1 overflow-y-auto space-y-2 max-h-64">
                {availableStaff.length === 0 ? (
                  <p className="font-body text-body text-text-secondary text-center py-8">
                    Tidak ada karyawan aktif di cabang ini.
                  </p>
                ) : (
                  availableStaff.map((staff) => (
                    <button
                      key={staff.id}
                      type="button"
                      disabled={staff.busy || (!canSelectMore && !selectedStaff.includes(staff.id))}
                      onClick={() => toggleStaff(staff.id)}
                      className={`w-full px-4 py-3 rounded-xl flex items-center justify-between gap-2 text-left transition-colors ${
                        selectedStaff.includes(staff.id)
                          ? "bg-primary text-white"
                          : staff.busy
                          ? "bg-surface-container-low text-text-muted opacity-60"
                          : "bg-surface-container-low text-text-secondary"
                      }`}
                    >
                      <span className="font-body text-body truncate">{staff.full_name}</span>
                      {staff.busy && (
                        <span className="font-micro-badge text-micro-badge bg-warning-surface text-warning-text px-2 py-0.5 rounded-full shrink-0">
                          Sibuk
                        </span>
                      )}
                      {selectedStaff.includes(staff.id) && (
                        <Icon name="check_circle" className="text-[20px] text-white shrink-0" />
                      )}
                    </button>
                  ))
                )}
              </div>
            )}

            {/* actions */}
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => setShowTeamModal(false)}
                className="flex-1 py-3 rounded-xl bg-surface-container-low text-text-secondary font-body-bold text-body-bold "
              >
                Batal
              </button>
              <button
                type="button"
                disabled={teamModalLoading || selectedStaff.length === 0}
                onClick={submitClaimWithTeam}
                className="flex-1 py-3 rounded-xl primary-gradient text-white font-body-bold text-body-bold disabled:opacity-60 flex items-center justify-center gap-2"
              >
                {teamModalLoading ? (
                  <>
                    <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                    Memproses...
                  </>
                ) : (
                  <>
                    <Icon name="play_arrow" className="text-[20px]" />
                    Mulai Pengerjaan
                  </>
                )}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* ── Main queue list ── */}
      <div className="px-gutter lg:px-6 py-4 lg:py-6 pb-nav-plain lg:pb-8 flex flex-col gap-4 lg:max-w-4xl lg:mx-auto lg:w-full">
        {/* stat cards */}
        <div className="grid grid-cols-4 lg:grid-cols-5 gap-2">
          {[
            { key: "queued",              label: "Antre",   value: counts.queued,              warn: false },
            { key: "in_progress",         label: "Kerja",   value: counts.in_progress,          warn: false },
            { key: "qc_review",           label: "QC",      value: counts.qc_review,            warn: false },
            { key: "menunggu_pembayaran", label: "Bayar",   value: counts.menunggu_pembayaran,  warn: counts.menunggu_pembayaran > 0 },
          ].map((stat) => (
            <button
              key={stat.key}
              type="button"
              onClick={() => setFilter(stat.key)}
              className={`clay-card rounded-[10px] p-3 flex flex-col items-center gap-0.5 transition-colors duration-150 ${
                filter === stat.key ? "border-primary bg-brand-50/60" : "hover:border-border-strong"
              }`}
            >
              <span className={`font-headline-2 text-headline-2 tabular-nums ${stat.warn ? "text-warning-text" : "text-text-primary"}`}>
                {stat.value}
              </span>
              <span className={`font-caption text-caption ${stat.warn ? "text-warning-text" : "text-text-muted"}`}>
                {stat.label}
              </span>
            </button>
          ))}
          <button
            type="button"
            onClick={() => setFilter("selesai")}
            className={`hidden lg:flex clay-card rounded-[10px] p-3 flex-col items-center gap-0.5 transition-colors duration-150 ${
              filter === "selesai" ? "border-primary bg-brand-50/60" : "hover:border-border-strong"
            }`}
          >
            <span className="font-headline-2 text-headline-2 text-text-primary tabular-nums">
              {counts.selesai}
            </span>
            <span className="font-caption text-caption text-text-muted">
              Selesai
            </span>
          </button>
        </div>

        {/* search */}
        <div className="relative">
          <Icon name="search" className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted text-[20px]" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari plat nomor, nama pelanggan, atau no. order..."
            className="w-full h-11 pl-10 pr-3 rounded-[8px] border border-border-strong bg-surface font-body text-body text-text-primary placeholder:text-text-muted outline-none focus-visible:ring-2 focus-visible:ring-accent"
          />
        </div>

        {/* filter tanggal (per hari) */}
        <div className="flex items-center gap-2 flex-wrap">
          {[
            { key: "all" as const, label: "Semua Tanggal" },
            { key: "today" as const, label: "Hari Ini" },
            { key: "yesterday" as const, label: "Kemarin" },
          ].map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={() => setDatePreset(opt.key)}
              className={`px-3 h-9 rounded-[8px] border font-caption text-caption transition-colors duration-150 ${
                datePreset === opt.key
                  ? "bg-brand-50 text-primary border-brand-300 font-semibold"
                  : "bg-surface text-text-secondary border-border-subtle hover:bg-surface-variant"
              }`}
            >
              {opt.label}
            </button>
          ))}
          <div className="flex items-center gap-1.5 ml-auto">
            <Icon name="calendar_today" className="text-[16px] text-text-muted" />
            <input
              type="date"
              value={datePreset === "custom" ? customDate : ""}
              onChange={(e) => {
                if (e.target.value) {
                  setCustomDate(e.target.value);
                  setDatePreset("custom");
                } else {
                  setDatePreset("all");
                }
              }}
              aria-label="Filter tanggal order"
              className="h-9 px-2.5 rounded-[8px] border border-border-subtle bg-surface font-caption text-caption text-text-primary outline-none focus-visible:ring-2 focus-visible:ring-accent"
            />
            {!isStaff && (
              <button
                type="button"
                onClick={handleExportExcel}
                className="h-9 px-3 rounded-[8px] bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 text-emerald-700 font-caption text-caption font-semibold flex items-center gap-1"
              >
                <Icon name="download" className="text-[16px]" />
                Excel
              </button>
            )}
          </div>
        </div>

        {/* filter tabs */}
        <div className="flex gap-2 overflow-x-auto no-scrollbar -mx-gutter px-gutter">
              {FILTERS.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setFilter(item.key)}
              className={`shrink-0 px-4 min-h-[44px] rounded-[8px] border font-caption text-caption flex items-center gap-1.5 transition-colors duration-150 ${
                filter === item.key
                  ? "bg-primary text-white border-primary"
                  : "bg-surface text-text-secondary border-border-subtle hover:bg-surface-variant"
              }`}
            >
              {item.label}
              {item.key === "cancelled" && counts.cancelled > 0 && (
                <span className={`px-1.5 py-0.5 rounded-full text-[10px] tabular-nums ${
                  filter === "cancelled" ? "bg-white/20 text-white" : "bg-danger-surface text-danger-text"
                }`}>
                  {counts.cancelled}
                </span>
              )}
            </button>
          ))}
        </div>

        {/* error banner */}
        {error && (
          <div className="p-3 rounded-[8px] bg-danger-surface border border-red-200 text-danger-text font-body text-body flex items-center gap-2">
            <Icon name="error" className="text-[20px]" />
            {error}
          </div>
        )}

        {/* order cards */}
        {filtered.length === 0 ? (
          <div className="clay-card rounded-[10px] p-8 flex flex-col items-center text-center gap-3">
            <Icon name="inbox" className="text-[40px] text-text-muted" />
            <p className="font-body text-body text-text-secondary">
              Tidak ada order pada filter ini.
            </p>
            {(filter !== "all" || datePreset !== "all" || query !== "") && (
              <button
                type="button"
                onClick={() => {
                  setFilter("all");
                  setDatePreset("all");
                  setSearch("");
                }}
                className="min-h-[44px] px-4 rounded-[8px] border border-border-strong bg-surface hover:bg-surface-variant font-caption text-caption text-text-primary transition-colors duration-150"
              >
                Reset Filter &amp; Lihat Semua
              </button>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-4 lg:gap-5">
            {groupedByDay.map((group) => (
              <div key={group.dateKey} className="flex flex-col gap-3 lg:gap-4">
                {/* Pembatas tanggal ala Moka POS */}
                <div className="sticky top-0 z-10 flex items-center justify-between gap-2 px-3 py-2 rounded-[8px] bg-surface-container border border-border-subtle">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-caption text-caption font-bold tracking-wide text-text-secondary uppercase">
                      {group.label}
                    </span>
                    {group.badge ? (
                      <span className="px-2 py-0.5 rounded-full bg-brand-50 text-primary border border-brand-200 font-micro-badge text-micro-badge">
                        {group.badge}
                      </span>
                    ) : null}
                  </div>
                  <span className="font-micro-badge text-micro-badge text-text-muted shrink-0">
                    {group.orders.length} order
                  </span>
                </div>

                {group.orders.map((order) => {
              const meta     = STATUS_META[order.status] ?? STATUS_META.queued;
              const actions  = actionsFor(order.status, order.service_package);
              const busy     = busyId === order.id;
              const canCancel = canManage && (order.status === "queued" || order.status === "in_progress");
              const perluTeknisi = order.status === "queued" && order.team.length === 0;
              const canClaimOrder = order.status === "queued" && order.team.length === 0 && !busy;
              const waHref = !isStaff && order.customer_phone
                ? whatsappLink(
                    order.customer_phone,
                    `Halo ${order.customer_name ?? ""}, ini RB AUTOLUXE. Terkait order ${order.order_number} (${order.license_plate ?? ""}), `,
                  )
                : null;

              return (
                <div key={order.id} className="clay-card rounded-[10px] p-4 lg:p-5 flex flex-col gap-3">
                  {/* header: order number + jam masuk + status badge */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Link
                        href={`/pos/orders/${order.id}`}
                        className="font-caption text-caption font-mono text-primary font-semibold inline-flex items-center min-h-[44px] self-start -my-2.5 hover:underline"
                      >
                        {order.order_number}
                      </Link>
                      <span className="font-micro-badge text-micro-badge text-text-muted tabular-nums shrink-0">
                        • {formatTimeWib(order.created_at)} WIB
                      </span>
                    </div>
                    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-[6px] font-caption text-caption ${meta.cls}`}>
                      <Icon name={meta.icon} className="text-[14px]" />
                      {meta.label}
                    </span>
                  </div>

                  {/* vehicle info */}
                  <div className="flex items-start gap-3">
                    <div className="w-12 h-12 rounded-[8px] bg-surface-variant flex items-center justify-center shrink-0 text-primary">
                      <Icon
                        name={(order.vehicle_size ?? "").startsWith("Motor") ? "two_wheeler" : "directions_car"}
                        className="text-[24px]"
                      />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <h3 className="font-body-bold text-body-bold text-text-primary truncate lg:whitespace-normal">
                          {order.vehicle_model || order.service_package || "Order Multi-Unit"}
                        </h3>
                        {order.license_plate && (
                          <span className="font-micro-badge text-micro-badge px-1.5 py-0.5 rounded-[6px] bg-surface-variant border border-border-subtle text-text-secondary font-mono shrink-0">
                            {order.license_plate}
                          </span>
                        )}
                      </div>
                      <p className="font-caption text-caption text-primary mt-0.5 truncate lg:whitespace-normal">
                        {order.service_package ?? "Paket layanan"}
                      </p>
                      {order.order_notes && (
                        <p className="font-caption text-[11px] text-amber-800 bg-amber-50 border border-amber-200/80 rounded-[6px] px-2 py-1 mt-1 line-clamp-2">
                          Catatan: {order.order_notes}
                        </p>
                      )}
                      {Array.isArray(order.workflow_steps) && order.workflow_steps.length > 0 && order.status !== "cancelled" && (
                        <p className="font-micro-badge text-[10px] text-indigo-700 mt-1 flex items-center gap-1">
                          <Icon name="alt_route" className="text-[12px]" />
                          Tahap: {order.workflow_steps[Math.min(Math.max(0, order.current_step_index ?? 0), order.workflow_steps.length - 1)]?.label ?? "-"}
                        </p>
                      )}
                      <p className="font-caption text-caption text-text-muted mt-0.5 truncate lg:whitespace-normal">
                        {!isStaff
                          ? order.customer_name
                            ? `${order.customer_name}${order.customer_phone ? ` • ${order.customer_phone}` : ""}`
                            : "Data pelanggan belum diisi"
                          : "Data pelanggan disembunyikan"}
                      </p>
                      {isStaff && (
                        <p className="hidden lg:block font-caption text-caption text-text-muted mt-0.5">
                          {order.customer_name ?? "-"}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* team + price row */}
                  <div className="flex items-center justify-between gap-2 bg-surface-variant rounded-[8px] px-3 py-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {order.team.length === 0 ? (
                        perluTeknisi ? (
                          <Link
                            href={`/pos/orders/${order.id}`}
                            className="font-caption text-caption text-primary flex items-center gap-1 min-h-9 hover:underline"
                          >
                            <Icon name="group_add" className="text-[16px]" />
                            Belum ada teknisi. Atur sekarang
                          </Link>
                        ) : (
                          <span className="font-caption text-caption text-text-muted">Belum ada teknisi</span>
                        )
                      ) : (
                        <>
                          <div className="flex -space-x-1.5">
                            {order.team.slice(0, 4).map((member, idx) => (
                              <div
                                key={member.user_id ?? idx}
                                title={member.full_name}
                                className={`w-6 h-6 rounded-full flex items-center justify-center font-micro-badge text-micro-badge border-2 border-surface ${
                                  member.is_lead ? "bg-primary text-white" : "bg-brand-100 text-primary"
                                }`}
                              >
                                {initials(member.full_name)}
                              </div>
                            ))}
                          </div>
                          <span className="font-caption text-caption text-text-secondary truncate">
                            {order.team.length} teknisi
                          </span>
                        </>
                      )}
                    </div>
                    <span className="font-body-bold text-body-bold text-text-primary shrink-0 tabular-nums">
                      {formatRupiah(order.total_price ?? 0)}
                    </span>
                  </div>

                  {/* time + payment */}
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="font-caption text-caption text-text-muted tabular-nums">
                      {formatDateWib(order.created_at)} • {formatTimeWib(order.created_at)} WIB
                    </span>
                    <div className="flex items-center gap-1.5">
                      {order.payment_method && (
                        <div className="inline-flex items-center gap-1.5">
                          <span className="font-caption text-caption text-text-secondary">
                            {PAYMENT_LABELS[order.payment_method] ?? order.payment_method}
                          </span>
                          {canFixPaymentMethod && order.status !== "cancelled" && (
                            <button
                              type="button"
                              onClick={() =>
                                setFixingPaymentOrder({
                                  id: order.id,
                                  order_number: order.order_number,
                                  payment_method: order.payment_method,
                                })
                              }
                              className="px-1.5 py-0.5 rounded bg-surface-variant hover:bg-border-subtle text-primary font-micro-badge text-micro-badge"
                            >
                              Ubah
                            </button>
                          )}
                        </div>
                      )}
                      {(order.payment_state === "unpaid" || order.payment_state === "partial") && (
                        <span className="px-2 py-0.5 rounded-[6px] bg-warning-surface border border-amber-200 text-warning-text font-micro-badge text-micro-badge">
                          {order.payment_state === "partial" ? "DP / Belum Lunas" : "Bayar Nanti"}
                        </span>
                      )}
                    </div>
                  </div>

                  {order.status === "cancelled" && (
                    <div className="rounded-[8px] bg-danger-surface/60 border border-red-200 px-3 py-2 flex flex-col gap-0.5">
                      <p className="font-caption text-caption text-danger-text font-semibold">
                        Alasan Batal: {order.cancellation_reason || "-"}
                      </p>
                      {order.cancel_stage && (
                        <p className="font-micro-badge text-micro-badge text-text-muted">
                          Tahap saat batal: {order.cancel_stage}
                        </p>
                      )}
                    </div>
                  )}

                  {/* action buttons */}
                  <div className="flex items-center gap-2 pt-1 flex-wrap">
                    {(canRecordPayment || canManage) &&
                      (order.payment_state === "unpaid" || order.payment_state === "partial") &&
                      order.status !== "cancelled" &&
                      order.status !== "diserahkan" && (
                        <button
                          type="button"
                          onClick={() =>
                            setPayingOrder({
                              id: order.id,
                              order_number: order.order_number,
                              license_plate: order.license_plate,
                              vehicle_model: order.vehicle_model,
                              service_package: order.service_package,
                              customer_name: order.customer_name,
                              total_price: Number(order.total_price ?? 0),
                              paid_amount: Number(order.paid_amount ?? 0),
                              payment_state: order.payment_state,
                            })
                          }
                          className="min-h-[44px] px-3 rounded-[8px] bg-amber-600 hover:bg-amber-700 text-white font-caption text-caption font-semibold flex items-center gap-1.5 shrink-0 transition-colors"
                        >
                          <Icon name="payments" className="text-[18px]" />
                          Terima Bayar
                        </button>
                      )}
                    {waHref && (
                      <a
                        href={waHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label="Hubungi pelanggan via WhatsApp"
                        className="w-11 h-11 rounded-[8px] bg-success-surface border border-emerald-200 text-success-text flex items-center justify-center shrink-0 hover:opacity-90 transition-opacity"
                      >
                        <Icon name="chat" className="text-[20px]" />
                      </a>
                    )}

                    {/* manager: status transition buttons */}
                    {canManage && actions.length > 0 && (
                      <div className="flex flex-1 gap-2">
                        {(() => {
                          const steps = Array.isArray(order.workflow_steps) ? order.workflow_steps : [];
                          const curIdx = Math.min(Math.max(0, order.current_step_index ?? 0), Math.max(0, steps.length - 1));
                          const nextStep = steps.length > 0 && curIdx + 1 < steps.length ? steps[curIdx + 1] : null;
                          // Jika sedang dalam fase in_progress dan punya sub-step berikutnya, tawarkan tombol "Lanjut: <Step>"
                          if (order.status === "in_progress" && nextStep && (nextStep.phase === "in_progress" || nextStep.phase === "qc_review" || nextStep.phase === "completed")) {
                            return (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => transition(order, nextStep.phase, curIdx + 1)}
                                className="flex-1 min-h-[44px] px-3 rounded-[8px] font-caption text-caption font-semibold flex items-center justify-center gap-1 transition-colors duration-150 disabled:opacity-50 bg-primary hover:bg-primary-hover text-white"
                              >
                                <Icon name={nextStep.phase === "qc_review" ? "fact_check" : "arrow_forward"} className="text-[18px]" />
                                Lanjut: {nextStep.label}
                              </button>
                            );
                          }
                          return actions.map((action) => (
                            <button
                              key={action.status}
                              type="button"
                              disabled={busy || (perluTeknisi && action.status === "in_progress")}
                              title={
                                perluTeknisi && action.status === "in_progress"
                                  ? "Pilih teknisi dulu sebelum memulai pengerjaan."
                                  : undefined
                              }
                              onClick={() => transition(order, action.status)}
                              className={`flex-1 min-h-[44px] px-3 rounded-[8px] font-caption text-caption font-semibold flex items-center justify-center gap-1 transition-colors duration-150 disabled:opacity-50 ${
                                action.cls ?? (action.status === "completed"
                                  ? "bg-success-surface text-success-text border border-emerald-200"
                                  : "bg-primary hover:bg-primary-hover text-white")
                              }`}
                            >
                              <Icon name={action.icon} className="text-[18px]" />
                              {action.label}
                            </button>
                          ));
                        })()}
                      </div>
                    )}

                    {/* manager: cancel button */}
                    {canCancel && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => cancel(order)}
                        aria-label="Batalkan order"
                        className="w-11 h-11 rounded-[8px] bg-danger-surface border border-red-200 text-danger-text flex items-center justify-center shrink-0 hover:opacity-90 transition-opacity disabled:opacity-50"
                      >
                        <Icon name="cancel" className="text-[20px]" />
                      </button>
                    )}

                    {/* karyawan: claim / start work */}
                    {canStartWork && order.status === "queued" && !canManage && (
                      <button
                        type="button"
                        disabled={busy || (perluTeknisi && !canClaimOrder)}
                        title={perluTeknisi && !canClaimOrder ? "Anda sedang mengerjakan order lain. Selesaikan dulu." : undefined}
                        onClick={() => openTeamModal(order)}
                        className="flex-1 min-h-[44px] px-3 rounded-[8px] bg-primary hover:bg-primary-hover text-white font-caption text-caption font-semibold flex items-center justify-center gap-1 transition-colors duration-150 disabled:opacity-50"
                      >
                        <Icon name="engineering" className="text-[18px]" />
                        {perluTeknisi ? "Kerjakan Antrean Ini" : "Kerjakan Sekarang"}
                      </button>
                    )}

                    <Link
                      href={`/pos/orders/${order.id}`}
                      className="min-h-[44px] px-3 rounded-[8px] bg-surface-variant border border-border-subtle hover:bg-border-subtle text-text-secondary flex items-center gap-1 font-caption text-caption shrink-0 transition-colors duration-150"
                    >
                      <Icon name="photo_camera" className="text-[18px]" />
                      Detail
                    </Link>

                    {canDeletePermanent && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleDeletePermanent(order)}
                        title="Hapus permanen order (Maintainer)"
                        className="min-h-[44px] px-3 rounded-[8px] bg-red-600 hover:bg-red-700 text-white flex items-center gap-1 font-caption text-caption font-semibold shrink-0 disabled:opacity-50"
                      >
                        <Icon name="delete_forever" className="text-[18px]" />
                        Hapus
                      </button>
                    )}

                    {!canManage && !canStartWork && (
                      <span className="font-caption text-caption text-text-muted flex-1 text-right">
                        Hanya lihat
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}