import Link from "next/link";
import { redirect } from "next/navigation";
import { LiveClock } from "@/components/dashboard/live-clock";
import { wibNow } from "@/lib/attendance";
import { createClient } from "@/lib/supabase/server";
import { DashboardHeader } from "@/components/dashboard/dashboard-header";
import { DashboardQuickWidgets, type DailyChartPoint } from "@/components/dashboard/commission-line-widget";
import { BottomNav } from "@/components/dashboard/bottom-nav";
import { PendingVerification } from "@/components/auth/pending-verification";
import {
  formatRupiah,
  formatRupiahShort,
  formatTimeWib,
  todayWibIso,
} from "@/lib/format";
import { can, quickActionsFor, roleLabel } from "@/lib/rbac";
import { lookupSession, scopedBranchId } from "@/lib/rbac-guard";
import { scopeBranchQuery } from "@/lib/branch";
import { Icon } from "@/components/ui/icon";

export const dynamic = "force-dynamic";


const ORDER_STAGE: Record<string, { label: string; progress: number }> = {
  queued: { label: "Antre", progress: 10 },
  in_progress: { label: "Dikerjakan", progress: 60 },
  qc_review: { label: "Cek QC", progress: 85 },
  completed: { label: "Selesai", progress: 95 },
  menunggu_diambil: { label: "Siap Diambil", progress: 100 },
};

type MyCashHold = {
  cash_amount: number | null;
  qris_amount: number | null;
  transfer_amount: number | null;
  held_total: number | null;
  held_count: number | null;
  unpaid_total: number | null;
  unpaid_count: number | null;
};

function statusBadge(status: string) {
  switch (status) {
    case "hadir":
      return { text: "Hadir", cls: "bg-success-surface text-success-text" };
    case "izin":
      return { text: "Izin", cls: "bg-warning-surface text-warning-text" };
    case "sakit":
      return { text: "Sakit", cls: "bg-danger-surface text-danger-text" };
    case "libur_shift":
      return { text: "Libur", cls: "bg-surface-container text-text-secondary" };
    default:
      return {
        text: "Belum Absen",
        cls: "bg-surface-container text-text-secondary",
      };
  }
}

export default async function DashboardPage() {
  const session = await lookupSession();

  if (session.kind === "anonymous") {
    redirect("/login");
  }

  if (session.kind === "no-profile") {
    return (
      <PendingVerification
        action={
          <form action="/auth/signout" method="post">
            <button
              type="submit"
              className="h-11 px-5 rounded-xl bg-brand-50 text-brand-600 font-body-bold text-body-bold"
            >
              Keluar
            </button>
          </form>
        }
      />
    );
  }

  const profile = session.profile;

  const role = profile.role;
  // null berarti pengguna memilih "Seluruh Cabang" lewat branch switcher.
  const branchId = scopedBranchId(profile);
  const today = todayWibIso();

  const supabase = await createClient();

  const chatBranchId =
    branchId ?? profile.homeBranchId ?? profile.branches[0]?.id ?? null;

  if (profile.homeBranchId) {
    void (supabase as any).rpc("mark_branch_chat_delivered", {
      p_branch_id: profile.homeBranchId,
    });
  }

  let unreadChatCount = 0;
  if (chatBranchId) {
    const { data: recentChatMsgs } = await (supabase as any)
      .from("branch_chat_messages")
      .select("id")
      .eq("branch_id", chatBranchId)
      .neq("sender_id", profile.id)
      .order("created_at", { ascending: false })
      .limit(100);

    const recentIds = (recentChatMsgs ?? []).map((m: { id: string }) => m.id);
    if (recentIds.length > 0) {
      const { data: readRows } = await (supabase as any)
        .from("branch_chat_receipts")
        .select("message_id")
        .eq("profile_id", profile.id)
        .in("message_id", recentIds)
        .not("read_at", "is", null);

      const readSet = new Set((readRows ?? []).map((r: { message_id: string }) => r.message_id));
      unreadChatCount = recentIds.filter((id: string) => !readSet.has(id)).length;
    }
  }

  const canSeeBranchCash = can(role, "cash.view_branch", profile.permissions);
  const canSeeOwnHold = can(role, "cash.view_own_hold", profile.permissions);

  const [branchRes, shiftRes, attendanceRes, openHandoffRes, todayHandoffRes, ordersRes, notifRes, holdRes] =
    await Promise.all([
      branchId
        ? supabase
            .from("branches")
            .select("branch_name, operating_open_time")
            .eq("id", branchId)
            .maybeSingle()
        : Promise.resolve({ data: null }),
      profile.shiftId
        ? supabase
            .from("shifts")
            .select("name, start_time")
            .eq("id", profile.shiftId)
            .maybeSingle()
        : Promise.resolve({ data: null }),
      supabase
        .from("attendance_logs")
        .select("clock_in, clock_out, status")
        .eq("profile_id", profile.id)
        .eq("date", today)
        .maybeSingle(),
      // Prioritaskan shift yang sedang 'open' (lintas hari tetap terdeteksi sebagai Kasir Sedang Buka)
      branchId
        ? scopeBranchQuery(
            supabase
              .from("shift_handoffs")
              .select(
                canSeeBranchCash
                  ? "opening_cash, expected_cash, actual_cash, status, opened_at, opened_by, closed_at"
                  : "status, opened_at, opened_by, closed_at"
              ),
            branchId,
            "shift_handoffs",
          )
            .eq("status", "open")
            .order("opened_at", { ascending: false })
            .limit(1)
            .maybeSingle()
        : Promise.resolve({ data: null }),
      // Fallback: shift terakhir hari ini jika tidak ada yang open
      branchId
        ? scopeBranchQuery(
            supabase
              .from("shift_handoffs")
              .select(
                canSeeBranchCash
                  ? "opening_cash, expected_cash, actual_cash, status, opened_at, opened_by, closed_at"
                  : "status, opened_at, opened_by, closed_at"
              ),
            branchId,
            "shift_handoffs",
          )
            .eq("shift_date", today)
            .order("opened_at", { ascending: false })
            .limit(1)
            .maybeSingle()
        : Promise.resolve({ data: null }),
      scopeBranchQuery(
        supabase
          .from("orders")
          .select(
            "id, order_number, license_plate, vehicle_model, service_package, status, total_price, created_at, assigned_to, petugas:profiles!orders_assigned_to_fkey(full_name)",
          ),
        branchId,
        "orders",
      )
        .in("status", ["queued", "in_progress", "qc_review"])
        .order("created_at", { ascending: false })
        .limit(25),
      supabase
        .from("notifications")
        .select("title, body")
        .eq("recipient_id", profile.id)
        .eq("is_read", false)
        .is("deleted_at", null)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
      canSeeOwnHold
        ? supabase.rpc("my_cash_hold_today")
        : Promise.resolve({ data: null }),
    ]);

  const branch = branchRes.data;
  const shift = shiftRes.data;
  const attendance = attendanceRes.data;

  // Untuk badge: semua role yang punya branchId bisa lihat status
  const handoffRaw = (openHandoffRes.data ?? todayHandoffRes.data) as {
    status?: string | null;
    opened_at?: string | null;
    opened_by?: string | null;
    closed_at?: string | null;
    opening_cash?: number | null;
    expected_cash?: number | null;
    actual_cash?: number | null;
  } | null;

  // Untuk kartu kas shift (hanya canSeeBranchCash):
  const handoff = canSeeBranchCash ? handoffRaw : null;

  let handoffOpenerName: string | null = null;
  if (handoffRaw?.opened_by && branchId) {
    const { data: openerData } = await supabase
      .from("profiles")
      .select("full_name")
      .eq("id", handoffRaw.opened_by)
      .maybeSingle();
    handoffOpenerName = (openerData as { full_name?: string | null } | null)?.full_name ?? null;
  }
  const activeOrders = ordersRes.data ?? [];
  const note = notifRes.data;
  const myHold = (Array.isArray(holdRes.data) ? holdRes.data[0] : holdRes.data) as
    | MyCashHold
    | null;

    const inProgress = activeOrders.filter((o) => o.status === "in_progress");
  const queued = activeOrders.filter((o) => o.status === "queued");
  const qcReview = activeOrders.filter((o) => o.status === "qc_review");

  /*
   * Kartu order aktif memakai urutan stages: sedang dikerjakan lebih dulu,
   * lalu antrean, lalu QC.
   *
   * Sebelumnya QC tidak pernah dipakai sebagai calon kartu. Padahal kartu
   * penghitung menampilkan "1 QC", jadi order itu ada di daftar tetapi tidak
   * pernah muncul sebagai kartu, dan tidak ada satupun tautan untuk
   * membukanya. Urutan sekarang mencakup ketiganya sehingga kartu selalu
   * muncul selama masih ada order yang belum selesai.
   */
  const liveOrder = inProgress[0] ?? queued[0] ?? qcReview[0] ?? null;

  let liveAssignee: string | null = null;
  if (liveOrder) {
    /*
     * Nama petugas ikut terambil bersama order, jadi tidak perlu kueri kedua
     * yang harus menunggu daftar order selesai lebih dulu.
     *
     * Bentuk balasannya bisa objek (relasi banyak-ke-satu) atau array berisi
     * satu baris, tergantung bagaimana PostgREST menyimpulkan relasinya, jadi
     * keduanya ditangani.
     */
    const mentah = (liveOrder as unknown as {
      petugas?: { full_name: string | null }[] | { full_name: string | null } | null;
    }).petugas;
    const petugas = Array.isArray(mentah) ? (mentah[0] ?? null) : (mentah ?? null);
    liveAssignee = petugas?.full_name ?? null;
  }

  const badge = statusBadge(attendance?.status ?? "");
  const clockInTime = attendance?.clock_in
    ? formatTimeWib(attendance.clock_in)
    : null;

  const openedTime = (branch?.operating_open_time ?? "07:30:00").slice(0, 5);

// Jam dikirim dari server supaya render pertama sama persis dengan HTML hasil
// render server. Setelah itu LiveClock yang memperbaruinya setiap detik.
const jamSekarang = wibNow();
  const quickActions = quickActionsFor(role, profile.permissions);

  const heldTotal = Number(myHold?.held_total ?? 0);
  const heldCount = Number(myHold?.held_count ?? 0);
  const heldCash = Number(myHold?.cash_amount ?? 0);
  const heldDigital = Number(myHold?.qris_amount ?? 0) + Number(myHold?.transfer_amount ?? 0);
  const unpaidCount = Number(myHold?.unpaid_count ?? 0);
  const unpaidTotal = Number(myHold?.unpaid_total ?? 0);

  // Data grafik garis komisi 7 hari terakhir
  const chartPoints: DailyChartPoint[] = [];
  let chartTotal7d = 0;
  const canCommission = can(role, "reports.komisi", profile.permissions);
  const canCommissionSelf = can(role, "reports.self", profile.permissions);
  if (canCommission || canCommissionSelf) {
    const startDt = new Date();
    startDt.setDate(startDt.getDate() - 6);
    const startIso = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Jakarta",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(startDt);

    const { data: komRes } = await (supabase as any).rpc("get_staff_commission_report", {
      ...(branchId ? { p_branch_id: branchId } : {}),
      p_from: startIso,
      p_to: today,
    });
    const rows = Array.isArray(komRes) ? (komRes as Array<Record<string, unknown>>) : [];
    const targetRows = canCommission
      ? rows
      : rows.filter((r) => r.profile_id === profile.id);

    const totalKomisi = targetRows.reduce(
      (sum, r) => sum + Number(r.commission_earned ?? r.total_commission ?? 0),
      0,
    );
    chartTotal7d = totalKomisi;

    // Ambil omzet/order 7 hari untuk membentuk kurva tren harian
    let orderTrendQ = supabase
      .from("orders")
      .select("created_at, total_price")
      .gte("created_at", `${startIso}T00:00:00+07:00`)
      .neq("status", "cancelled");
    if (branchId) orderTrendQ = orderTrendQ.eq("branch_id", branchId);
    const { data: trendOrders } = await orderTrendQ;

    const bucketMap = new Map<string, number>();
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const key = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Jakarta",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(d);
      bucketMap.set(key, 0);
    }
    const orderTotal7d = (trendOrders ?? []).reduce((s, o) => s + Number(o.total_price ?? 0), 0);
    for (const o of trendOrders ?? []) {
      const key = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Jakarta",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date(o.created_at as string));
      if (bucketMap.has(key)) {
        bucketMap.set(key, (bucketMap.get(key) ?? 0) + Number(o.total_price ?? 0));
      }
    }
    const ratio = orderTotal7d > 0 && totalKomisi > 0 ? totalKomisi / orderTotal7d : 1;
    for (const [key, val] of bucketMap.entries()) {
      chartPoints.push({
        label: key.slice(8, 10) + "/" + key.slice(5, 7),
        value: Math.round(val * ratio),
      });
    }
    if (totalKomisi === 0 && orderTotal7d > 0) {
      chartTotal7d = orderTotal7d;
    }
  }

  // Padding bawah memperhitungkan bilah navigasi dan safe area iPhone,
  // supaya kartu terakhir tidak tertutup menu.
  return (
      <div className="flex flex-col w-full pb-nav-plain lg:pb-8 min-h-screen">
      <DashboardHeader
        branchName={branch?.branch_name ?? "Cabang Utama"}
        fullName={profile.fullName}
        hasUnread={Boolean(note)}
        profileId={profile.id}
        canSwitchBranch={profile.canSwitchBranch}
        branches={profile.branches}
        activeBranchId={profile.branchId}
        branchScope={profile.branchScope}
        unreadChatCount={unreadChatCount}
        chatBranchId={chatBranchId}
      />

      <div className="px-gutter lg:px-6 pt-space-md lg:pt-6 grid grid-cols-2 lg:grid-cols-4 gap-space-md">
        <DashboardQuickWidgets
          canPos={can(role, "pos.create", profile.permissions)}
          canQueue={true}
          canCommission={canCommission}
          canCommissionSelf={canCommissionSelf}
          canAuditLog={can(role, "reports.audit", profile.permissions)}
          isMaintainer={role === "maintainer"}
          chartTitle={canCommission ? "Grafik Tren Komisi Cabang" : "Grafik Tren Komisi Saya"}
          chartPoints={chartPoints}
          totalValue={chartTotal7d}
        />
        <section className="col-span-2 relative overflow-hidden rounded-[10px] p-4 sm:p-5 primary-gradient text-white clay-glow">
          <div className="absolute -right-8 -top-8 w-36 h-36 rounded-full bg-sky-400/20 blur-2xl pointer-events-none" />
          <div className="relative z-10 flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <span className="font-caption text-caption text-white/80 flex items-center gap-1.5 tabular-nums">
                <Icon name="schedule" className="text-[16px]" />
                Jam Buka: {openedTime} WIB
              </span>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[6px] bg-white/15">
                <Icon name={attendance?.status === "hadir" ? "verified" : "info"} className="text-[14px] text-white" />
                <span className="font-micro-badge text-micro-badge text-white tracking-wider uppercase">
                  {badge.text}
                </span>
              </span>
            </div>
            <div className="flex flex-col">
              <h2 className="font-metric-display text-metric-display text-white tracking-tight leading-none tabular-nums">
                <LiveClock jamAwal={jamSekarang.timeLabel} />{" "}
                <span className="font-headline-2 text-headline-2 text-white/80 font-normal">
                  WIB
                </span>
              </h2>
              <p className="font-caption text-caption text-white/80 mt-1 tabular-nums">
                {clockInTime
                  ? `Absen masuk tercatat ${clockInTime}`
                  : "Belum absen hari ini"}
              </p>
            </div>
            <div className="pt-1">
              <Link
                href="/absensi"
                className="w-full min-h-[44px] px-4 rounded-[8px] bg-white/15 hover:bg-white/25 border border-white/20 flex items-center justify-center gap-2 transition-colors duration-150"
              >
                <Icon name={clockInTime ? "how_to_reg" : "face_retouching_natural"} className="text-[20px] text-white" />
                <span className="font-body-bold text-body-bold text-white">
                  {clockInTime ? "Lihat Riwayat Absensi" : "Absen Masuk Sekarang"}
                </span>
              </Link>
            </div>
          </div>
        </section>

        {canSeeBranchCash ? (
          <Link
            href="/shift"
            aria-label="Buka Kas Shift"
            className="col-span-1 rounded-[10px] p-4 bg-surface border border-border-subtle hover:border-border-strong shadow-subtle flex flex-col justify-between transition-colors duration-150"
          >
            <div className="flex flex-col gap-2">
              <div className="w-10 h-10 rounded-[8px] bg-brand-50 border border-brand-200 flex items-center justify-center text-primary">
                <Icon name="payments" className="text-[22px]" />
              </div>
              <div>
                <span className="font-caption text-caption text-text-secondary line-clamp-1">
                  Kas Shift
                </span>
                <div className="font-headline-1 text-headline-1 text-text-primary mt-0.5 tracking-tight tabular-nums">
                  {handoff?.opening_cash != null
                    ? formatRupiahShort(handoff.opening_cash)
                    : "Belum ada"}
                </div>
              </div>
            </div>
            <div className="mt-3 pt-2">
              <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[6px] bg-warning-surface text-warning-text w-full">
                <Icon name={handoff?.status === "closed" ? "task_alt" : "pending"} className="text-[13px] shrink-0" />
                <span className="font-micro-badge text-micro-badge truncate">
                  {handoff?.status === "closed"
                    ? "Shift Ditutup"
                    : "Shift Berjalan"}
                </span>
              </div>
            </div>
          </Link>
        ) : (
          <section className="col-span-1 rounded-[10px] p-4 bg-surface border border-border-subtle shadow-subtle flex flex-col justify-between">
            <div className="flex flex-col gap-2">
              <div className="w-10 h-10 rounded-[8px] bg-brand-50 border border-brand-200 flex items-center justify-center text-primary">
                <Icon name="savings" className="text-[22px]" />
              </div>
              <div>
                <span className="font-caption text-caption text-text-secondary line-clamp-1">
                  Kas di Tangan
                </span>
                <div className="font-headline-1 text-headline-1 text-text-primary mt-0.5 tracking-tight tabular-nums">
                  {heldTotal > 0 ? formatRupiahShort(heldTotal) : "Rp 0"}
                </div>
              </div>
            </div>
            <div className="mt-3 pt-2 flex flex-col gap-1">
              <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[6px] bg-brand-50 text-brand-700 w-full">
                <Icon name="account_balance_wallet" className="text-[13px] shrink-0" />
                <span className="font-micro-badge text-micro-badge truncate tabular-nums">
                  Tunai {formatRupiahShort(heldCash)}
                </span>
              </div>
              <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[6px] bg-surface-variant text-text-secondary w-full">
                <Icon name="qr_code_scanner" className="text-[13px] shrink-0" />
                <span className="font-micro-badge text-micro-badge truncate tabular-nums">
                  QRIS/Transfer {formatRupiahShort(heldDigital)}
                </span>
              </div>
            </div>
          </section>
        )}

        <section className="col-span-1 rounded-[10px] p-4 bg-surface border border-border-subtle shadow-subtle flex flex-col justify-between">
          <div className="flex flex-col gap-2">
            <div className="w-10 h-10 rounded-[8px] bg-brand-50 border border-brand-200 flex items-center justify-center text-primary">
              <Icon name="garage" className="text-[22px]" />
            </div>
            <div>
              <span className="font-caption text-caption text-text-secondary line-clamp-1">
                Order Dikerjakan
              </span>
              <div className="font-headline-1 text-headline-1 text-text-primary mt-0.5 tracking-tight flex items-baseline gap-1 tabular-nums">
                {inProgress.length}
                <span className="font-caption text-caption text-text-muted">
                  Unit
                </span>
              </div>
            </div>
          </div>
          <div className="mt-3 pt-2">
            <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-[6px] bg-brand-50 text-brand-700 w-full">
              <span className="h-1.5 w-1.5 rounded-full bg-primary shrink-0" />
              <span className="font-micro-badge text-micro-badge truncate tabular-nums">
                {queued.length} Antre • {qcReview.length} QC
              </span>
            </div>
          </div>
        </section>

        {/* Status Kasir */}
        {branchId && (
          <section className="col-span-2 lg:col-span-4 rounded-[10px] p-4 bg-surface border border-border-subtle shadow-subtle flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div
                className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                  handoffRaw?.status === "open"
                    ? "bg-success-base"
                    : "bg-border-strong"
                }`}
              />
              <div className="flex flex-col gap-0.5">
                <span className="font-body-bold text-body-bold text-text-primary">
                  {handoffRaw?.status === "open"
                    ? "Kasir Sedang Buka"
                    : handoffRaw?.status === "closed"
                    ? "Kasir Sudah Tutup"
                    : "Kasir Belum Buka Hari Ini"}
                </span>
                <span className="font-caption text-caption text-text-muted tabular-nums">
                  {handoffRaw?.status === "open" && handoffOpenerName
                    ? `Dibuka oleh ${handoffOpenerName} (${formatTimeWib(handoffRaw.opened_at)} WIB)`
                    : handoffRaw?.status === "closed"
                    ? `Ditutup pukul ${formatTimeWib(handoffRaw.closed_at)} WIB`
                    : "Hubungi admin kasir atau kepala karyawan"}
                </span>
              </div>
            </div>
            {can(role, "cash.shift_manage", profile.permissions) && (
              <Link
                href="/pos"
                className="shrink-0 min-h-[44px] px-4 rounded-[8px] bg-brand-50 border border-brand-200 hover:bg-brand-100 text-primary font-caption text-caption flex items-center gap-1.5 transition-colors duration-150"
              >
                <Icon name="point_of_sale" className="text-[16px]" />
                {handoffRaw?.status === "open" ? "POS / Tutup Kasir" : "Buka Kasir"}
              </Link>
            )}
          </section>
        )}

        {!canSeeBranchCash && unpaidCount > 0 ? (
          <Link
            href="/pos/orders"
            className="col-span-2 lg:col-span-4 rounded-[10px] p-3.5 bg-warning-surface border border-amber-200 flex items-center gap-3 transition-colors duration-150"
          >
            <Icon name="hourglass_top" className="text-[22px] text-warning-text shrink-0" />
            <div className="min-w-0">
              <p className="font-caption text-caption text-warning-text font-semibold">
                {unpaidCount} order menunggu pembayaran kasir
              </p>
              <p className="font-micro-badge text-micro-badge text-warning-text tabular-nums">
                Total tagihan {formatRupiah(unpaidTotal)}
              </p>
            </div>
          </Link>
        ) : null}

        <section className="col-span-2 rounded-[10px] p-4 bg-surface border border-border-subtle shadow-subtle">
          <div className="flex items-center justify-between mb-3">
            <div>
              <h3 className="font-headline-2 text-headline-2 text-text-primary leading-tight">
                Aksi Cepat
              </h3>
              <p className="font-caption text-caption text-text-muted">
                Menu utama untuk {roleLabel(role)}
              </p>
            </div>
          </div>
          <div className="grid grid-cols-4 gap-2">
            {quickActions.map((action) =>
              action.disabled ? (
                <button
                  key={action.label}
                  type="button"
                  aria-disabled="true"
                  title={action.disabledTitle ?? "Segera hadir"}
                  className="flex flex-col items-center gap-1.5 p-2 rounded-[8px] bg-surface-variant text-center cursor-not-allowed opacity-60 min-h-[44px]"
                >
                  <div className="w-10 h-10 rounded-[8px] flex items-center justify-center bg-brand-50 text-primary">
                    <Icon name={action.icon} className="text-[20px]" />
                  </div>
                  <span className="font-micro-badge text-micro-badge text-text-primary leading-tight line-clamp-1">
                    {action.label}
                  </span>
                </button>
              ) : (
                <Link
                  key={action.label}
                  href={action.href}
                  className="flex flex-col items-center gap-1.5 p-2 rounded-[8px] bg-surface-variant hover:bg-border-subtle text-center transition-colors duration-150 min-h-[44px]"
                >
                  <div
                    className={`w-10 h-10 rounded-[8px] flex items-center justify-center ${
                      action.primary
                        ? "bg-primary text-white"
                        : "bg-brand-50 text-primary border border-brand-200"
                    }`}
                  >
                    <Icon name={action.icon} className="text-[20px]" />
                  </div>
                  <span className="font-micro-badge text-micro-badge text-text-primary leading-tight line-clamp-1">
                    {action.label}
                  </span>
                </Link>
              ),
            )}
          </div>
          {heldCount > 0 ? (
            <p className="mt-3 font-caption text-caption text-text-muted">
              Anda memegang {heldCount} pembayaran hari ini. Serahkan ke Admin
              Kasir saat shift dibuka.
            </p>
          ) : null}
        </section>

        {liveOrder && (
          <Link
            href={`/pos/orders/${liveOrder.id}`}
            aria-label={`Buka detail order ${liveOrder.order_number}`}
            className="col-span-2 rounded-[10px] p-4 bg-surface border border-border-subtle hover:border-border-strong shadow-subtle transition-colors duration-150"
          >
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <span className="inline-flex rounded-full h-2 w-2 bg-success-base" />
                <span className="font-caption text-caption text-text-primary font-semibold">
                  {ORDER_STAGE[liveOrder.status]?.label ?? "Order Aktif"}
                </span>
              </div>
              <span className="font-caption text-caption text-primary font-medium font-mono">
                {liveOrder.order_number}
              </span>
            </div>
            <div className="flex gap-3 items-center">
              <div className="w-14 h-14 rounded-[8px] bg-surface-variant flex items-center justify-center shrink-0 text-primary">
                <Icon name="directions_car" className="text-[28px]" />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-1">
                  <h4 className="font-body-bold text-body-bold text-text-primary truncate">
                    {liveOrder.vehicle_model ?? "Kendaraan"}
                  </h4>
                  <span className="font-micro-badge text-micro-badge px-2 py-0.5 rounded-[6px] bg-surface-variant border border-border-subtle text-text-secondary font-mono shrink-0">
                    {liveOrder.license_plate}
                  </span>
                </div>
                <p className="font-caption text-caption text-primary mt-0.5 truncate">
                  {liveOrder.service_package ?? "Paket layanan"}
                </p>
                <div className="mt-2 flex items-center gap-2">
                  <div className="w-full bg-surface-variant rounded-[4px] h-2 overflow-hidden">
                    <div
                      className="bg-primary h-2 rounded-[4px]"
                      style={{
                        width: `${ORDER_STAGE[liveOrder.status]?.progress ?? 0}%`,
                      }}
                    />
                  </div>
                  <span className="font-micro-badge text-micro-badge text-text-muted shrink-0 tabular-nums">
                    {ORDER_STAGE[liveOrder.status]?.progress ?? 0}%
                  </span>
                </div>
              </div>
            </div>
            <div className="mt-3 pt-2.5 flex items-center justify-between bg-surface-variant px-3 py-2 rounded-[8px]">
              <div className="flex items-center gap-2">
                <div className="w-5 h-5 rounded-full bg-brand-100 text-primary flex items-center justify-center font-micro-badge text-micro-badge">
                  {liveAssignee
                    ? liveAssignee
                        .split(/\s+/)
                        .slice(0, 2)
                        .map((p) => p[0])
                        .join("")
                        .toUpperCase()
                    : "RB"}
                </div>
                <span className="font-caption text-caption text-text-secondary">
                  {liveAssignee ? `Teknisi: ${liveAssignee}` : "Belum ada teknisi"}
                </span>
              </div>
              <span className="font-caption text-caption text-success-text font-semibold tabular-nums">
                {formatRupiah(liveOrder.total_price)}
              </span>
            </div>
          </Link>
        )}

        {note && (
          <section className="col-span-2 rounded-[10px] p-3.5 bg-brand-50 border border-brand-200 flex items-start gap-3">
            <div className="w-8 h-8 rounded-[8px] bg-surface border border-brand-200 flex items-center justify-center text-primary shrink-0">
              <Icon name="campaign" className="text-[18px]" />
            </div>
            <div className="flex-1 min-w-0">
              <span className="font-caption text-caption text-text-primary font-semibold block">
                {note.title}
              </span>
              <p className="font-caption text-caption text-text-secondary mt-0.5 line-clamp-2">
                {note.body}
              </p>
            </div>
          </section>
        )}
      </div>

      <BottomNav role={role} />
    </div>
  );
}
