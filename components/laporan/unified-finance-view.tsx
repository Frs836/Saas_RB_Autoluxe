"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { Icon } from "@/components/ui/icon";
import { formatRupiah, formatTimeWib } from "@/lib/format";
import { exportWorkbookXlsx } from "@/lib/export-xlsx";
import { roleLabel } from "@/lib/rbac";
import { maintainerDeleteSingleCashFlowAction } from "@/app/actions/maintenance";

export type CashFlowTx = {
  id: string;
  date: string;
  time_wib?: string;
  created_at?: string;
  type: string;
  amount: number;
  category: string;
  is_refund?: boolean;
  description: string | null;
  order_notes?: string | null;
  item_notes?: string | null;
  license_plate?: string | null;
  vehicle_model?: string | null;
  payment_method: string;
  order_id: string | null;
  actor_name?: string;
};

export type ShiftBreakdown = {
  group_key: string;
  handoff_id: string | null;
  shift_name: string;
  cashier_name: string;
  cashier_role: string;
  closed_by_name: string | null;
  opened_at: string | null;
  closed_at: string | null;
  status: string;
  opening_cash: number;
  actual_cash: number | null;
  expected_cash: number | null;
  difference: number | null;
  masuk: number;
  keluar: number;
  refund_keluar?: number;
  net: number;
  cash_in: number;
  cash_out: number;
  qris_in: number;
  qris_out: number;
  transfer_in: number;
  transfer_out: number;
  transactions: CashFlowTx[];
};

export type DailyBreakdown = {
  date: string;
  masuk: number;
  keluar: number;
  refund_keluar?: number;
  net: number;
  cash_in: number;
  qris_in: number;
  transfer_in: number;
  shifts: ShiftBreakdown[];
};

export type CashFlowReport = {
  period: { from: string; to: string };
  inflow: { from_orders: number; other: number; total: number };
  outflow: {
    bahan: number;
    konsumsi: number;
    operasional: number;
    lainnya: number;
    total: number;
    refunds?: number;
  };
  net_cash: number;
  by_method: {
    method: string;
    masuk: number;
    keluar: number;
    refund_keluar?: number;
    count_in?: number;
    count_out?: number;
  }[];
  daily: {
    date: string;
    masuk: number;
    keluar: number;
    refund_keluar?: number;
    net: number;
  }[];
  daily_breakdown?: DailyBreakdown[];
  transactions: CashFlowTx[];
  generated_at: string;
};

export type TipEntry = {
  id: string;
  created_at: string;
  date: string;
  time_wib: string;
  amount: number;
  payment_method: string;
  holder_bucket: string;
  payout_status: "unpaid" | "paid_out";
  paid_out_at?: string | null;
  paid_out_by_name?: string | null;
  payout_note?: string | null;
  order_id?: string | null;
  order_number?: string | null;
  license_plate?: string | null;
  notes?: string | null;
  created_by_name?: string;
};

export type TipPoolSummary = {
  total_amount: number;
  owner_wallet_total: number;
  qris_total: number;
  transfer_total: number;
  cash_total: number;
  unpaid_total: number;
  owner_wallet_unpaid: number;
  paid_out_total: number;
  count: number;
  active_staff_count: number;
  equal_share_estimate: number;
  entries: TipEntry[];
};

export type CashBalanceSummary = {
  cash_in: number;
  cash_out: number;
  confirmed_deposits: number;
  pending_deposits: number;
  cash_on_hand: number;
};

type PeriodMode = "daily" | "weekly" | "monthly" | "quarterly" | "custom";

function cutoff28Range(refIso: string): { from: string; to: string } {
  const [y, m, d] = refIso.split("-").map(Number);
  if ((d || 1) >= 29) {
    const start = `${y}-${String(m).padStart(2, "0")}-29`;
    const next = new Date(Date.UTC(y, m, 28));
    return { from: start, to: next.toISOString().slice(0, 10) };
  }
  const prev = new Date(Date.UTC(y, (m || 1) - 2, 29));
  const end = `${y}-${String(m).padStart(2, "0")}-28`;
  return { from: prev.toISOString().slice(0, 10), to: end };
}

const METHOD_LABEL: Record<string, string> = {
  cash: "Tunai",
  qris: "QRIS",
  bank_transfer: "Transfer Bank",
};

function wibTodayIso(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function addDaysIso(dateIso: string, delta: number): string {
  const [y, m, d] = dateIso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  dt.setUTCDate(dt.getUTCDate() + delta);
  return dt.toISOString().slice(0, 10);
}

function monthRange(ym: string): { from: string; to: string } {
  const [y, m] = ym.split("-").map(Number);
  const first = `${y}-${String(m).padStart(2, "0")}-01`;
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const last = `${y}-${String(m).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
  return { from: first, to: last };
}

function fmtDateId(iso: string): string {
  if (!iso) return "-";
  return new Intl.DateTimeFormat("id-ID", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Jakarta",
  }).format(new Date(`${iso}T12:00:00+07:00`));
}

export function UnifiedFinanceView({
  initialReport,
  initialTips,
  branchId,
  branchName,
  todayIso,
  cashBalance,
  canPayoutTip,
  canDeletePermanent,
  initialError,
}: {
  initialReport: CashFlowReport | null;
  initialTips: TipPoolSummary | null;
  branchId: string | null;
  branchName: string;
  todayIso: string;
  cashBalance: CashBalanceSummary | null;
  canPayoutTip: boolean;
  canDeletePermanent: boolean;
  initialError: string | null;
}) {
  const router = useRouter();
  const [mode, setMode] = useState<PeriodMode>("daily");
  const [selectedDay, setSelectedDay] = useState(todayIso);
  const [selectedMonth, setSelectedMonth] = useState(todayIso.slice(0, 7));
  const [selectedShiftKey, setSelectedShiftKey] = useState<string>("all");
  const [methodFilter, setMethodFilter] = useState<"all" | "cash" | "qris" | "bank_transfer">("all");
  const [report, setReport] = useState<CashFlowReport | null>(initialReport);
  const [tips, setTips] = useState<TipPoolSummary | null>(initialTips);
  const [from, setFrom] = useState(todayIso);
  const [to, setTo] = useState(todayIso);
  const [error, setError] = useState<string | null>(initialError);
  const [info, setInfo] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [payoutNote, setPayoutNote] = useState("");
  const [pending, startTransition] = useTransition();

  function loadPeriod(f: string, t: string) {
    setFrom(f);
    setTo(t);
    setSelectedShiftKey("all");
    startTransition(async () => {
      setError(null);
      const supabase = createClient();
      const [cfRes, tipRes] = await Promise.all([
        (supabase as any).rpc("get_cash_flow_statement", {
          ...(branchId ? { p_branch_id: branchId } : {}),
          p_from: f,
          p_to: t,
        }),
        (supabase as any).rpc("get_employee_tip_pool_summary", {
          ...(branchId ? { p_branch_id: branchId } : {}),
          p_from: f,
          p_to: t,
        }),
      ]);
      if (cfRes.error) {
        setError(cfRes.error.message);
        return;
      }
      setReport(cfRes.data ?? null);
      if (!tipRes.error) setTips(tipRes.data ?? null);
    });
  }

  function switchMode(nextMode: PeriodMode) {
    setMode(nextMode);
    setInfo(null);
    if (nextMode === "daily") {
      loadPeriod(selectedDay, selectedDay);
    } else if (nextMode === "weekly") {
      const f = addDaysIso(todayIso, -6);
      loadPeriod(f, todayIso);
    } else if (nextMode === "monthly") {
      const { from: f, to: t } = monthRange(selectedMonth);
      loadPeriod(f, t);
    } else if (nextMode === "custom") {
      const { from: f, to: t } = cutoff28Range(todayIso);
      loadPeriod(f, t);
    } else {
      const [y, m] = todayIso.slice(0, 7).split("-").map(Number);
      const startDt = new Date(Date.UTC(y, m - 3, 1));
      const f = startDt.toISOString().slice(0, 10);
      loadPeriod(f, todayIso);
    }
  }

  const availableShifts = useMemo(() => {
    const map = new Map<string, ShiftBreakdown & { date: string }>();
    const days =
      mode === "daily"
        ? (report?.daily_breakdown ?? []).filter((d) => d.date === selectedDay)
        : (report?.daily_breakdown ?? []);
    const sourceDays =
      mode === "daily" && days.length === 0 && (report?.daily_breakdown?.length ?? 0) > 0
        ? [report!.daily_breakdown![0]]
        : days;

    for (const day of sourceDays) {
      for (const sh of day.shifts ?? []) {
        const existing = map.get(sh.group_key);
        if (!existing) {
          map.set(sh.group_key, {
            ...sh,
            date: day.date,
            transactions: [...(sh.transactions ?? [])],
          });
        } else {
          existing.masuk += sh.masuk;
          existing.keluar += sh.keluar;
          existing.refund_keluar = (existing.refund_keluar ?? 0) + (sh.refund_keluar ?? 0);
          existing.net += sh.net;
          existing.cash_in += sh.cash_in;
          existing.cash_out += sh.cash_out;
          existing.qris_in += sh.qris_in;
          existing.qris_out += sh.qris_out;
          existing.transfer_in += sh.transfer_in;
          existing.transfer_out += sh.transfer_out;
          existing.transactions = [...(existing.transactions ?? []), ...(sh.transactions ?? [])].sort(
            (a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")),
          );
        }
      }
    }

    return Array.from(map.values()).sort((a, b) => {
      if (a.status === "outside" && b.status !== "outside") return 1;
      if (b.status === "outside" && a.status !== "outside") return -1;
      const ta = a.opened_at ? new Date(a.opened_at).getTime() : 0;
      const tb = b.opened_at ? new Date(b.opened_at).getTime() : 0;
      return tb - ta;
    });
  }, [mode, report, selectedDay]);

  const supportsShiftAudit = mode === "daily" || mode === "weekly" || mode === "monthly" || mode === "custom";

  const activeShiftObj = useMemo(() => {
    if (!supportsShiftAudit || selectedShiftKey === "all") return null;
    return availableShifts.find((s) => s.group_key === selectedShiftKey) ?? null;
  }, [supportsShiftAudit, availableShifts, selectedShiftKey]);

  const displayedDailyMetrics = useMemo(() => {
    if (supportsShiftAudit && activeShiftObj) {
      return {
        masuk: activeShiftObj.masuk,
        keluar: activeShiftObj.keluar,
        refunds: activeShiftObj.refund_keluar ?? 0,
        net: activeShiftObj.net,
        cashIn: activeShiftObj.cash_in,
        qrisIn: activeShiftObj.qris_in,
        transferIn: activeShiftObj.transfer_in,
        transactions: activeShiftObj.transactions ?? [],
      };
    }
    const methods = report?.by_method ?? [];
    const getM = (m: string) => methods.find((x) => x.method === m)?.masuk ?? 0;
    return {
      masuk: report?.inflow?.total ?? 0,
      keluar: report?.outflow?.total ?? 0,
      refunds: report?.outflow?.refunds ?? 0,
      net: report?.net_cash ?? 0,
      cashIn: getM("cash"),
      qrisIn: getM("qris"),
      transferIn: getM("bank_transfer"),
      transactions: report?.transactions ?? [],
    };
  }, [supportsShiftAudit, activeShiftObj, report]);

  const filteredTransactions = useMemo(() => {
    const txs = displayedDailyMetrics.transactions ?? [];
    if (methodFilter === "all") return txs;
    return txs.filter((tx) => tx.payment_method === methodFilter);
  }, [displayedDailyMetrics.transactions, methodFilter]);

  const monthlyRollup = useMemo(() => {
    const map = new Map<string, { month: string; masuk: number; keluar: number; refunds: number; net: number }>();
    for (const d of report?.daily ?? []) {
      const ym = d.date.slice(0, 7);
      const cur = map.get(ym) ?? { month: ym, masuk: 0, keluar: 0, refunds: 0, net: 0 };
      cur.masuk += d.masuk;
      cur.keluar += d.keluar;
      cur.refunds += d.refund_keluar ?? 0;
      cur.net += d.net;
      map.set(ym, cur);
    }
    return Array.from(map.values()).sort((a, b) => a.month.localeCompare(b.month));
  }, [report?.daily]);

  async function handlePayoutTips() {
    if (!tips || tips.unpaid_total <= 0) return;
    const ok = window.confirm(
      `Tandai pool tip sebesar ${formatRupiah(tips.unpaid_total)} (${tips.owner_wallet_unpaid > 0 ? `termasuk ${formatRupiah(tips.owner_wallet_unpaid)} di Dompet Owner` : "tunai"}) sudah dibagikan ke karyawan?`,
    );
    if (!ok) return;
    setError(null);
    setInfo(null);
    setBusyId("payout");
    const supabase = createClient();
    const { data, error: rpcErr } = await (supabase as any).rpc("mark_employee_tips_paid_out", {
      p_branch_id: branchId,
      p_from: from,
      p_to: to,
      p_note: payoutNote.trim() || `Pembagian rata pool tip (${from} s/d ${to})`,
    });
    setBusyId(null);
    if (rpcErr) {
      setError(rpcErr.message);
      return;
    }
    setPayoutNote("");
    setInfo(`${data ?? 0} entri tip berhasil ditandai Sudah Dibagikan.`);
    loadPeriod(from, to);
    router.refresh();
  }

  async function handleDeleteCashFlow(txId: string) {
    const ok = window.confirm(
      "Hapus permanen baris transaksi kas ini? Data akan langsung hilang dari laporan arus kas & shift.",
    );
    if (!ok) return;
    setBusyId(txId);
    const res = await maintainerDeleteSingleCashFlowAction({
      cashFlowId: txId,
      reason: "Hapus transaksi error dari Laporan Keuangan",
    });
    setBusyId(null);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    setInfo("Transaksi berhasil dihapus permanen.");
    loadPeriod(from, to);
    router.refresh();
  }

  async function handleExportExcel() {
    if (!report) return;
    const XLSX = await import("xlsx");
    const wb = XLSX.utils.book_new();

    const summarySheet = [
      ["LAPORAN KEUANGAN TERPADU - RB AUTOLUXE"],
      ["Cabang", branchName],
      ["Mode", mode === "daily" ? "Harian (Detail Shift)" : mode === "weekly" ? "Mingguan (7 Hari)" : mode === "monthly" ? "Bulanan" : "3 Bulan"],
      ["Periode", `${fmtDateId(from)} s/d ${fmtDateId(to)}`],
      [],
      ["PENDAPATAN / ARUS MASUK"],
      ["Dari Order POS & Pelunasan", report.inflow.from_orders],
      ["Pemasukan Lainnya", report.inflow.other],
      ["TOTAL MASUK", report.inflow.total],
      [],
      ["PENGELUARAN OPERASIONAL"],
      ["Bahan & Perlengkapan", report.outflow.bahan],
      ["Konsumsi Staf", report.outflow.konsumsi],
      ["Operasional Umum", report.outflow.operasional],
      ["Lainnya", report.outflow.lainnya],
      ["TOTAL PENGELUARAN OPERASIONAL", report.outflow.total],
      [],
      ["KOREKSI / REFUND PEMBATALAN ORDER", report.outflow.refunds ?? 0],
      ["NET KAS BERSIH", report.net_cash],
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(summarySheet), "Ringkasan");

    const methodSheet = [
      ["Metode", "Masuk", "Keluar Operasional", "Refund Batal", "Net"],
      ...(report.by_method ?? []).map((m) => [
        METHOD_LABEL[m.method] ?? m.method,
        m.masuk,
        m.keluar,
        m.refund_keluar ?? 0,
        m.masuk - m.keluar - (m.refund_keluar ?? 0),
      ]),
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(methodSheet), "Per Metode");

    const dailySheet = [
      ["Tanggal", "Masuk", "Keluar Operasional", "Refund Batal", "Net"],
      ...(report.daily ?? []).map((d) => [d.date, d.masuk, d.keluar, d.refund_keluar ?? 0, d.net]),
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(dailySheet), "Rekap Harian");

    const shiftRows: (string | number)[][] = [
      ["Tanggal", "Shift", "Kasir", "Jam Buka", "Jam Tutup", "Kas Awal", "Tunai Masuk", "QRIS Masuk", "Transfer Masuk", "Total Masuk", "Keluar Ops", "Refund", "Net", "Ekspektasi Tunai", "Kas Fisik", "Selisih"],
    ];
    for (const day of report.daily_breakdown ?? []) {
      for (const sh of day.shifts ?? []) {
        shiftRows.push([
          day.date,
          sh.shift_name,
          sh.cashier_name,
          sh.opened_at ? formatTimeWib(sh.opened_at) : "-",
          sh.closed_at ? formatTimeWib(sh.closed_at) : (sh.status === "open" ? "Aktif" : "-"),
          sh.opening_cash,
          sh.cash_in,
          sh.qris_in,
          sh.transfer_in,
          sh.masuk,
          sh.keluar,
          sh.refund_keluar ?? 0,
          sh.net,
          sh.expected_cash ?? "",
          sh.actual_cash ?? "",
          sh.difference ?? "",
        ]);
      }
    }
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(shiftRows), "Rekap Per Shift");

    if (tips) {
      const tipRows: (string | number)[][] = [
        ["RINGKASAN 1 POOL KANTONG TIP KARYAWAN"],
        ["Total Pool Tip", tips.total_amount],
        ["Di Dompet Owner (QRIS + Transfer)", tips.owner_wallet_total],
        ["Tip Tunai", tips.cash_total],
        ["Belum Dibagikan (Unpaid)", tips.unpaid_total],
        ["Sudah Dibagikan (Paid Out)", tips.paid_out_total],
        ["Karyawan Aktif", tips.active_staff_count],
        ["Estimasi Bagi Rata", tips.equal_share_estimate],
        [],
        ["Tanggal", "Jam WIB", "Order", "Metode", "Dompet", "Status", "Nominal", "Catatan"],
        ...(tips.entries ?? []).map((t) => [
          t.date,
          t.time_wib,
          t.order_number ?? "Langsung",
          METHOD_LABEL[t.payment_method] ?? t.payment_method,
          t.holder_bucket === "owner_wallet" ? "Dompet Owner" : t.holder_bucket === "branch_cash" ? "Kas Cabang" : "Kas Titipan",
          t.payout_status === "paid_out" ? "Sudah Dibagikan" : "Belum Dibagikan",
          t.amount,
          t.notes ?? "",
        ]),
      ];
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(tipRows), "Kantong Tip Pool");
    }

    const txRows = [
      ["Tanggal", "Jam WIB", "Jenis", "Kategori", "Keterangan", "Catatan Order / Item", "Metode", "Petugas", "Nominal"],
      ...(report.transactions ?? []).map((tx) => [
        tx.date,
        tx.time_wib ?? "",
        tx.type === "in" ? "Masuk" : tx.is_refund ? "Refund Batal" : "Keluar",
        tx.category,
        tx.description ?? "",
        [tx.order_notes, tx.item_notes].filter(Boolean).join(" | "),
        METHOD_LABEL[tx.payment_method] ?? tx.payment_method,
        tx.actor_name ?? "",
        tx.type === "in" ? tx.amount : -tx.amount,
      ]),
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(txRows), "Detail Transaksi");

    await exportWorkbookXlsx(XLSX, wb, `Keuangan_${mode}_${from}_${to}.xlsx`);
  }

  return (
    <div className="px-gutter py-4 flex flex-col gap-4 lg:max-w-6xl lg:mx-auto lg:px-6 lg:py-6">
      {/* 4 Tab Periode Utama */}
      <div className="clay-card rounded-[10px] p-3 flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 flex-1">
            {([
              { key: "daily", label: "Harian (Shift)" },
              { key: "weekly", label: "Mingguan (7 Hari)" },
              { key: "monthly", label: "Bulanan" },
              { key: "quarterly", label: "3 Bulan" },
              { key: "custom", label: "Tutup Buku / Range" },
            ] as const).map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => switchMode(tab.key)}
                className={`h-11 px-3 rounded-[8px] border font-caption text-caption font-semibold transition-colors ${
                  mode === tab.key
                    ? "bg-primary text-white border-primary"
                    : "bg-surface text-text-secondary border-border-subtle hover:bg-surface-variant"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={handleExportExcel}
            disabled={!report}
            className="h-11 px-4 rounded-[8px] bg-emerald-600 hover:bg-emerald-700 text-white font-caption text-caption font-semibold flex items-center gap-1.5 shrink-0 disabled:opacity-50"
          >
            <Icon name="download" className="text-[18px]" />
            Export Excel
          </button>
        </div>

        {/* Kontrol filter sesuai mode */}
        <div className="flex flex-wrap items-center gap-3 pt-1 border-t border-border-subtle">
          {mode === "daily" && (
            <label className="flex items-center gap-2">
              <span className="font-caption text-caption text-text-muted">Tanggal:</span>
              <input
                type="date"
                value={selectedDay}
                onChange={(e) => {
                  const val = e.target.value;
                  if (!val) return;
                  setSelectedDay(val);
                  loadPeriod(val, val);
                }}
                className="h-10 px-3 rounded-[8px] border border-border-strong bg-surface font-body text-body text-text-primary outline-none"
              />
            </label>
          )}
          {mode === "monthly" && (
            <label className="flex items-center gap-2">
              <span className="font-caption text-caption text-text-muted">Bulan:</span>
              <input
                type="month"
                value={selectedMonth}
                onChange={(e) => {
                  const val = e.target.value;
                  if (!val) return;
                  setSelectedMonth(val);
                  const { from: f, to: t } = monthRange(val);
                  loadPeriod(f, t);
                }}
                className="h-10 px-3 rounded-[8px] border border-border-strong bg-surface font-body text-body text-text-primary outline-none"
              />
            </label>
          )}
          {(mode === "weekly" || mode === "quarterly") && (
            <span className="font-caption text-caption text-text-secondary">
              Periode: <b>{fmtDateId(from)}</b> s/d <b>{fmtDateId(to)}</b>
            </span>
          )}
          {mode === "custom" && (
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-1.5">
                <span className="font-caption text-caption text-text-muted">Dari:</span>
                <input
                  type="date"
                  value={from}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (!val) return;
                    loadPeriod(val, to < val ? val : to);
                  }}
                  className="h-10 px-2.5 rounded-[8px] border border-border-strong bg-surface font-body text-[13px] text-text-primary outline-none"
                />
              </label>
              <label className="flex items-center gap-1.5">
                <span className="font-caption text-caption text-text-muted">Sampai:</span>
                <input
                  type="date"
                  value={to}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (!val) return;
                    loadPeriod(from > val ? val : from, val);
                  }}
                  className="h-10 px-2.5 rounded-[8px] border border-border-strong bg-surface font-body text-[13px] text-text-primary outline-none"
                />
              </label>
              <button
                type="button"
                onClick={() => {
                  const r = cutoff28Range(todayIso);
                  loadPeriod(r.from, r.to);
                }}
                className="h-10 px-3 rounded-[8px] bg-indigo-50 border border-indigo-200 text-indigo-700 font-caption text-caption font-semibold hover:bg-indigo-100"
              >
                Siklus Tgl 29 → 28
              </button>
            </div>
          )}
          {supportsShiftAudit && (
            <label className="flex items-center gap-2 flex-1 min-w-[230px]">
              <span className="font-caption text-caption text-text-muted shrink-0">Audit Shift:</span>
              <select
                value={selectedShiftKey}
                onChange={(e) => setSelectedShiftKey(e.target.value)}
                className="h-10 px-3 rounded-[8px] border border-border-strong bg-surface font-body text-[13px] text-text-primary outline-none flex-1"
              >
                <option value="all">Semua Shift — Global Time ({availableShifts.length})</option>
                {availableShifts.map((sh) => {
                  const openStr = sh.opened_at ? `${formatTimeWib(sh.opened_at)}` : "-";
                  const closeStr = sh.closed_at ? `${formatTimeWib(sh.closed_at)}` : sh.status === "open" ? "Aktif" : "-";
                  const prefix = mode === "daily" ? "" : `${fmtDateId(sh.date)} • `;
                  return (
                    <option key={sh.group_key} value={sh.group_key}>
                      {prefix}{sh.shift_name} — {sh.cashier_name} ({sh.status === "outside" ? "Kas Titipan" : `${openStr} - ${closeStr} WIB`})
                    </option>
                  );
                })}
              </select>
            </label>
          )}
          {pending && (
            <div className="w-4 h-4 border-2 border-primary border-t-transparent rounded-full animate-spin ml-auto" />
          )}
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-[10px] bg-danger-surface border border-red-200 text-danger-text font-caption text-caption flex items-center gap-2">
          <Icon name="error" className="text-[18px] shrink-0" />
          {error}
        </div>
      )}
      {info && (
        <div className="p-3 rounded-[10px] bg-success-surface border border-emerald-200 text-success-text font-caption text-caption flex items-center gap-2">
          <Icon name="check_circle" className="text-[18px] shrink-0" />
          {info}
        </div>
      )}

      {/* Hero + Summary Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-4 gap-3">
        <div className="lg:col-span-2 rounded-[10px] p-5 primary-gradient text-white clay-glow flex flex-col justify-between">
          <div>
            <p className="font-caption text-caption text-white/80">
              {supportsShiftAudit && activeShiftObj
                ? `Net Shift (${fmtDateId(activeShiftObj.date)}): ${activeShiftObj.cashier_name}`
                : "Net Kas Bersih (Global Time)"}
            </p>
            <p className="font-metric-display text-metric-display text-white tracking-tight leading-none mt-1 tabular-nums">
              {formatRupiah(displayedDailyMetrics.net)}
            </p>
            <p className="font-caption text-caption text-white/80 mt-1.5 tabular-nums">
              Masuk {formatRupiah(displayedDailyMetrics.masuk)} • Ops -{formatRupiah(displayedDailyMetrics.keluar)}
              {displayedDailyMetrics.refunds > 0 ? ` • Refund Batal -${formatRupiah(displayedDailyMetrics.refunds)}` : ""}
            </p>
          </div>
          <div className="grid grid-cols-3 gap-2 mt-4 pt-3 border-t border-white/15 tabular-nums">
            <div>
              <span className="text-[11px] text-white/75 block">Tunai</span>
              <span className="font-body-bold text-[13px]">{formatRupiah(displayedDailyMetrics.cashIn)}</span>
            </div>
            <div>
              <span className="text-[11px] text-white/75 block">QRIS</span>
              <span className="font-body-bold text-[13px]">{formatRupiah(displayedDailyMetrics.qrisIn)}</span>
            </div>
            <div>
              <span className="text-[11px] text-white/75 block">Transfer</span>
              <span className="font-body-bold text-[13px]">{formatRupiah(displayedDailyMetrics.transferIn)}</span>
            </div>
          </div>
        </div>

        <div className="clay-card rounded-[10px] p-4 flex flex-col justify-between">
          <div>
            <span className="font-caption text-caption text-text-muted">Pengeluaran Operasional</span>
            <p className="font-headline-1 text-headline-1 text-danger-text tabular-nums mt-1">
              {formatRupiah(displayedDailyMetrics.keluar)}
            </p>
          </div>
          <div className="text-[11px] text-text-muted flex flex-col gap-0.5 mt-2 tabular-nums">
            <div className="flex justify-between"><span>Bahan:</span><b>{formatRupiah(report?.outflow.bahan ?? 0)}</b></div>
            <div className="flex justify-between"><span>Konsumsi:</span><b>{formatRupiah(report?.outflow.konsumsi ?? 0)}</b></div>
            <div className="flex justify-between"><span>Operasional:</span><b>{formatRupiah((report?.outflow.operasional ?? 0) + (report?.outflow.lainnya ?? 0))}</b></div>
          </div>
        </div>

        <div className="clay-card rounded-[10px] p-4 flex flex-col justify-between border border-amber-200 bg-amber-50/30">
          <div>
            <span className="font-caption text-caption text-amber-800 font-semibold flex items-center gap-1">
              <Icon name="volunteer_activism" className="text-[16px]" />
              1 Pool Kantong Tip
            </span>
            <p className="font-headline-1 text-headline-1 text-amber-700 tabular-nums mt-1">
              {formatRupiah(tips?.total_amount ?? 0)}
            </p>
          </div>
          <div className="text-[11px] text-text-secondary flex flex-col gap-0.5 mt-2 tabular-nums">
            <div className="flex justify-between">
              <span>Dompet Owner (QRIS/TF):</span>
              <b className="text-sky-700">{formatRupiah(tips?.owner_wallet_total ?? 0)}</b>
            </div>
            <div className="flex justify-between">
              <span>Tip Tunai:</span>
              <b>{formatRupiah(tips?.cash_total ?? 0)}</b>
            </div>
            <div className="flex justify-between">
              <span>Belum Dibagikan:</span>
              <b className="text-amber-700">{formatRupiah(tips?.unpaid_total ?? 0)}</b>
            </div>
          </div>
        </div>
      </div>

      {/* Rekap Shift aktif saat audit shift terpilih (Harian / Mingguan / Bulanan) */}
      {supportsShiftAudit && activeShiftObj && activeShiftObj.status !== "outside" && (
        <div className="clay-card rounded-[10px] p-4 flex flex-wrap items-center justify-between gap-3 bg-surface-container-low/60">
          <div className="text-caption">
            <p className="font-body-bold text-text-primary">
              Audit Shift: {activeShiftObj.shift_name} — {activeShiftObj.cashier_name} ({fmtDateId(activeShiftObj.date)})
            </p>
            <p className="text-text-muted tabular-nums">
              Jam: {activeShiftObj.opened_at ? formatTimeWib(activeShiftObj.opened_at) : "-"} s/d{" "}
              {activeShiftObj.closed_at ? formatTimeWib(activeShiftObj.closed_at) : "Masih Buka"} WIB
              {" • "}Kas Awal: {formatRupiah(activeShiftObj.opening_cash)}
            </p>
          </div>
          {activeShiftObj.status === "closed" && activeShiftObj.actual_cash !== null && (
            <div className="flex flex-wrap gap-3 text-caption tabular-nums">
              <span>Diharapkan: <b>{formatRupiah(activeShiftObj.expected_cash ?? 0)}</b></span>
              <span>Fisik: <b>{formatRupiah(activeShiftObj.actual_cash)}</b></span>
              <span>
                Selisih:{" "}
                <b className={(activeShiftObj.difference ?? 0) === 0 ? "text-success-text" : "text-warning-text"}>
                  {formatRupiah(activeShiftObj.difference ?? 0)}
                </b>
              </span>
            </div>
          )}
        </div>
      )}

      {/* Daftar Shift untuk Audit Cepat di mode Harian / Mingguan / Bulanan (Global Time) */}
      {supportsShiftAudit && !activeShiftObj && availableShifts.length > 0 && (
        <div className="clay-card rounded-[10px] p-4 flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-headline-2 text-headline-2 text-text-primary">
                Rekap &amp; Audit Shift ({availableShifts.length})
              </h3>
              <p className="font-caption text-caption text-text-muted">
                Klik tombol Audit pada salah satu shift untuk memeriksa transaksi &amp; rekonsiliasi shift tersebut.
              </p>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-caption tabular-nums">
              <thead>
                <tr className="border-b border-border-subtle text-text-muted">
                  <th className="py-2 pr-3">Tanggal / Jam</th>
                  <th className="py-2 px-2">Kasir</th>
                  <th className="py-2 px-2 text-right">Masuk</th>
                  <th className="py-2 px-2 text-right">Keluar Ops</th>
                  <th className="py-2 px-2 text-right">Selisih Kas</th>
                  <th className="py-2 pl-2 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle">
                {availableShifts.map((sh) => {
                  const openStr = sh.opened_at ? formatTimeWib(sh.opened_at) : "-";
                  const closeStr = sh.closed_at ? formatTimeWib(sh.closed_at) : sh.status === "open" ? "Aktif" : "-";
                  return (
                    <tr key={sh.group_key}>
                      <td className="py-2 pr-3">
                        <span className="font-semibold text-text-primary block">{fmtDateId(sh.date)}</span>
                        <span className="text-[11px] text-text-muted">
                          {sh.status === "outside" ? "Luar Shift / Kas Titipan" : `${openStr} - ${closeStr} WIB`}
                        </span>
                      </td>
                      <td className="py-2 px-2">
                        <span className="font-medium text-text-primary block">{sh.cashier_name}</span>
                        <span className="text-[11px] text-text-muted">{sh.shift_name}</span>
                      </td>
                      <td className="py-2 px-2 text-right text-success-text font-semibold">+{formatRupiah(sh.masuk)}</td>
                      <td className="py-2 px-2 text-right text-danger-text">-{formatRupiah(sh.keluar)}</td>
                      <td className="py-2 px-2 text-right">
                        {sh.status === "closed" && sh.difference !== null ? (
                          <span className={sh.difference === 0 ? "text-success-text font-semibold" : "text-warning-text font-bold"}>
                            {formatRupiah(sh.difference)}
                          </span>
                        ) : (
                          <span className="text-text-muted">-</span>
                        )}
                      </td>
                      <td className="py-2 pl-2 text-right">
                        <button
                          type="button"
                          onClick={() => setSelectedShiftKey(sh.group_key)}
                          className="px-2.5 h-8 rounded-[6px] bg-brand-50 border border-brand-200 hover:bg-brand-100 text-primary font-caption text-[11px] font-semibold"
                        >
                          Audit
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Saldo Kas Tunai & Setoran ke Owner */}
      {cashBalance && (
        <div className="clay-card rounded-[10px] p-4 flex flex-wrap items-center justify-between gap-3 border border-brand-200/70">
          <div>
            <p className="font-body-bold text-body-bold text-text-primary">Saldo Kas Tunai Cabang &amp; Setoran Owner</p>
            <p className="font-caption text-caption text-text-muted">Posisi kas tunai fisik saat ini di cabang</p>
          </div>
          <div className="grid grid-cols-3 gap-4 text-center tabular-nums">
            <div>
              <span className="text-[11px] text-text-muted block">Kas di Tangan</span>
              <span className="font-body-bold text-primary">{formatRupiah(cashBalance.cash_on_hand)}</span>
            </div>
            <div>
              <span className="text-[11px] text-success-text block">Sudah Disetor</span>
              <span className="font-body-bold text-success-text">{formatRupiah(cashBalance.confirmed_deposits)}</span>
            </div>
            <div>
              <span className="text-[11px] text-warning-text block">Menunggu ACC</span>
              <span className="font-body-bold text-warning-text">{formatRupiah(cashBalance.pending_deposits)}</span>
            </div>
          </div>
        </div>
      )}

      {/* Mode Mingguan: Tabel 7 Hari Tanpa Detail Shift */}
      {mode === "weekly" && (
        <div className="clay-card rounded-[10px] p-4 flex flex-col gap-3">
          <h3 className="font-headline-2 text-headline-2 text-text-primary">
            Ringkasan 7 Hari Terakhir (Tanpa Detail Shift)
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-caption tabular-nums">
              <thead>
                <tr className="border-b border-border-subtle text-text-muted">
                  <th className="py-2 pr-3">Tanggal</th>
                  <th className="py-2 px-3 text-right">Masuk</th>
                  <th className="py-2 px-3 text-right">Keluar Ops</th>
                  <th className="py-2 px-3 text-right">Refund Batal</th>
                  <th className="py-2 pl-3 text-right">Net</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle">
                {(report?.daily ?? []).length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-4 text-center text-text-muted">
                      Belum ada transaksi pada 7 hari terakhir.
                    </td>
                  </tr>
                ) : (
                  (report?.daily ?? []).map((d) => (
                    <tr key={d.date}>
                      <td className="py-2.5 pr-3 font-semibold text-text-primary">{fmtDateId(d.date)}</td>
                      <td className="py-2.5 px-3 text-right text-success-text">+{formatRupiah(d.masuk)}</td>
                      <td className="py-2.5 px-3 text-right text-danger-text">-{formatRupiah(d.keluar)}</td>
                      <td className="py-2.5 px-3 text-right text-warning-text">-{formatRupiah(d.refund_keluar ?? 0)}</td>
                      <td className="py-2.5 pl-3 text-right font-body-bold text-text-primary">{formatRupiah(d.net)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Mode 3 Bulan: Perbandingan Bulanan */}
      {mode === "quarterly" && (
        <div className="clay-card rounded-[10px] p-4 flex flex-col gap-3">
          <h3 className="font-headline-2 text-headline-2 text-text-primary">
            Ringkasan Per Bulan (3 Bulan Terakhir)
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-caption tabular-nums">
              <thead>
                <tr className="border-b border-border-subtle text-text-muted">
                  <th className="py-2 pr-3">Bulan</th>
                  <th className="py-2 px-3 text-right">Masuk</th>
                  <th className="py-2 px-3 text-right">Keluar Ops</th>
                  <th className="py-2 px-3 text-right">Refund Batal</th>
                  <th className="py-2 pl-3 text-right">Net</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle">
                {monthlyRollup.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-4 text-center text-text-muted">
                      Belum ada transaksi pada periode 3 bulan ini.
                    </td>
                  </tr>
                ) : (
                  monthlyRollup.map((m) => (
                    <tr key={m.month}>
                      <td className="py-2.5 pr-3 font-semibold text-text-primary">{m.month}</td>
                      <td className="py-2.5 px-3 text-right text-success-text">+{formatRupiah(m.masuk)}</td>
                      <td className="py-2.5 px-3 text-right text-danger-text">-{formatRupiah(m.keluar)}</td>
                      <td className="py-2.5 px-3 text-right text-warning-text">-{formatRupiah(m.refunds)}</td>
                      <td className="py-2.5 pl-3 text-right font-body-bold text-text-primary">{formatRupiah(m.net)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Panel Rekap 1 Pool Kantong Tip Karyawan (utama di Bulanan & tersedia di semua periode) */}
      {tips && (mode === "monthly" || tips.count > 0) && (
        <div className="clay-card rounded-[10px] p-4 flex flex-col gap-3 border border-amber-200">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-headline-2 text-headline-2 text-text-primary flex items-center gap-2">
                <Icon name="volunteer_activism" className="text-[20px] text-amber-600" />
                Rekap 1 Pool Kantong Tip Karyawan
              </h3>
              <p className="font-caption text-caption text-text-muted">
                Tip QRIS/Transfer masuk ke Dompet Owner &amp; dikumpulkan menjadi 1 pool untuk dibagi rata saat gajian ({tips.active_staff_count} karyawan aktif).
              </p>
            </div>
            {canPayoutTip && tips.unpaid_total > 0 && (
              <div className="flex items-center gap-2 flex-wrap">
                <input
                  type="text"
                  value={payoutNote}
                  onChange={(e) => setPayoutNote(e.target.value)}
                  placeholder="Catatan gajian (opsional)"
                  className="h-9 px-2.5 rounded-[8px] border border-border-strong bg-surface text-caption text-text-primary outline-none"
                />
                <button
                  type="button"
                  disabled={busyId === "payout"}
                  onClick={handlePayoutTips}
                  className="h-9 px-3 rounded-[8px] bg-amber-600 hover:bg-amber-700 text-white font-caption text-caption font-semibold disabled:opacity-50"
                >
                  {busyId === "payout" ? "Memproses..." : `Tandai Dibagikan (${formatRupiah(tips.unpaid_total)})`}
                </button>
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 tabular-nums">
            <div className="rounded-[8px] bg-sky-50 border border-sky-200 p-2.5">
              <span className="text-[11px] text-sky-700 block">Hak Tip di Dompet Owner</span>
              <span className="font-body-bold text-[14px] text-sky-800">{formatRupiah(tips.owner_wallet_total)}</span>
              <span className="text-[10px] text-sky-700 block">
                QRIS {formatRupiah(tips.qris_total)} • TF {formatRupiah(tips.transfer_total)}
              </span>
            </div>
            <div className="rounded-[8px] bg-emerald-50 border border-emerald-200 p-2.5">
              <span className="text-[11px] text-emerald-700 block">Tip Tunai</span>
              <span className="font-body-bold text-[14px] text-emerald-800">{formatRupiah(tips.cash_total)}</span>
            </div>
            <div className="rounded-[8px] bg-amber-50 border border-amber-200 p-2.5">
              <span className="text-[11px] text-amber-800 block">Belum Dibagikan</span>
              <span className="font-body-bold text-[14px] text-amber-800">{formatRupiah(tips.unpaid_total)}</span>
              <span className="text-[10px] text-amber-700 block">
                Estimasi /orang: {formatRupiah(tips.equal_share_estimate)}
              </span>
            </div>
            <div className="rounded-[8px] bg-surface-variant border border-border-subtle p-2.5">
              <span className="text-[11px] text-text-muted block">Sudah Dibagikan</span>
              <span className="font-body-bold text-[14px] text-text-primary">{formatRupiah(tips.paid_out_total)}</span>
            </div>
          </div>

          {(tips.entries ?? []).length > 0 && (
            <div className="divide-y divide-border-subtle max-h-60 overflow-y-auto">
              {tips.entries.slice(0, 30).map((t) => (
                <div key={t.id} className="py-2 flex items-center justify-between gap-2 text-caption">
                  <div className="min-w-0">
                    <p className="font-semibold text-text-primary truncate">
                      {t.order_number ? `Order ${t.order_number}` : "Tip Langsung"}{t.notes ? ` • ${t.notes}` : ""}
                    </p>
                    <p className="text-[11px] text-text-muted tabular-nums">
                      {t.date} {t.time_wib} WIB • {METHOD_LABEL[t.payment_method] ?? t.payment_method} •{" "}
                      {t.holder_bucket === "owner_wallet" ? "Dompet Owner" : "Tunai Cabang"}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                      t.payout_status === "paid_out"
                        ? "bg-success-surface text-success-text"
                        : "bg-warning-surface text-warning-text"
                    }`}>
                      {t.payout_status === "paid_out" ? "Sudah Dibagikan" : "Belum Dibagikan"}
                    </span>
                    <span className="font-body-bold text-amber-700 tabular-nums">
                      +{formatRupiah(t.amount)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Daftar Transaksi Rinci (Harian/Bulanan/dll) */}
      <div className="clay-card rounded-[10px] p-4 flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-headline-2 text-headline-2 text-text-primary">
            Detail Transaksi ({filteredTransactions.length})
          </h3>
          <div className="flex gap-1.5 overflow-x-auto no-scrollbar">
            {([
              { key: "all", label: "Semua" },
              { key: "cash", label: "Tunai" },
              { key: "qris", label: "QRIS" },
              { key: "bank_transfer", label: "Transfer" },
            ] as const).map((f) => (
              <button
                key={f.key}
                type="button"
                onClick={() => setMethodFilter(f.key)}
                className={`px-3 py-1 text-xs rounded-full border transition-all ${
                  methodFilter === f.key
                    ? "bg-primary text-white border-primary"
                    : "bg-surface-variant text-text-secondary border-border-subtle"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        {filteredTransactions.length === 0 ? (
          <p className="py-6 text-center text-caption text-text-muted">
            Tidak ada transaksi pada filter ini.
          </p>
        ) : (
          <div className="divide-y divide-border-subtle">
            {filteredTransactions.slice(0, 100).map((tx) => (
              <div key={tx.id} className="py-2.5 flex items-center justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <p className="font-caption text-caption text-text-primary truncate">
                    {tx.description || tx.category}
                  </p>
                  {(tx.order_notes || tx.item_notes) && (
                    <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200/70 rounded px-2 py-0.5 mt-0.5 inline-block max-w-full truncate">
                      Catatan: {[tx.order_notes, tx.item_notes].filter(Boolean).join(" • ")}
                    </p>
                  )}
                  <p className="text-[11px] text-text-muted tabular-nums">
                    {tx.date} {tx.time_wib ? `${tx.time_wib} WIB` : ""} • {tx.category}
                    {tx.actor_name ? ` • ${tx.actor_name}` : ""}
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className={`text-[10px] px-2 py-0.5 rounded-full border font-semibold ${
                    tx.is_refund
                      ? "bg-amber-50 text-amber-700 border-amber-200"
                      : tx.payment_method === "cash"
                        ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                        : tx.payment_method === "qris"
                          ? "bg-sky-50 text-sky-700 border-sky-200"
                          : "bg-purple-50 text-purple-700 border-purple-200"
                  }`}>
                    {tx.is_refund ? "Refund Batal" : (METHOD_LABEL[tx.payment_method] ?? tx.payment_method)}
                  </span>
                  <span className={`font-body-bold text-caption tabular-nums ${
                    tx.type === "in" ? "text-success-text" : tx.is_refund ? "text-warning-text" : "text-danger-text"
                  }`}>
                    {tx.type === "in" ? "+" : "-"}{formatRupiah(tx.amount)}
                  </span>
                  {canDeletePermanent && (
                    <button
                      type="button"
                      disabled={busyId === tx.id}
                      onClick={() => handleDeleteCashFlow(tx.id)}
                      title="Hapus permanen transaksi (Maintainer)"
                      className="w-8 h-8 rounded-[6px] bg-danger-surface border border-red-200 text-danger-text flex items-center justify-center hover:opacity-90 disabled:opacity-50"
                    >
                      <Icon name="delete_forever" className="text-[16px]" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
