import { BottomNav } from "@/components/dashboard/bottom-nav";
import { SubPageHeader } from "@/components/pos/sub-page-header";
import { CashFlowView } from "@/components/cashflow/cashflow-view";
import { requirePermission, scopedBranchId } from "@/lib/rbac-guard";
import { createClient } from "@/lib/supabase/server";
import { wibNow } from "@/lib/attendance";

export const metadata = { title: "Arus Kas - RB AUTOLUXE" };

export default async function CashFlowPage() {
  const session = await requirePermission("reports.cashflow");
  const supabase = await createClient();
  const branchId = scopedBranchId(session);

  const todayWib = wibNow().dateIso;
  const fromStr = `${todayWib.slice(0, 7)}-01`;
  const toStr   = todayWib;

  const [{ data: branchData }, { data: report, error }, { data: balanceData }] = await Promise.all([
    branchId
      ? supabase.from("branches").select("branch_name").eq("id", branchId).maybeSingle()
      : Promise.resolve({ data: null }),
    (supabase as any).rpc("get_cash_flow_statement", {
      ...(branchId ? { p_branch_id: branchId } : {}),
      p_from: fromStr,
      p_to:   toStr,
    }),
    branchId
      ? (supabase as any).rpc("get_branch_cash_balance", { p_branch_id: branchId })
      : Promise.resolve({ data: null }),
  ]);

  return (
    <div className="flex flex-col w-full min-h-screen pb-nav-plain lg:pb-8">
      <SubPageHeader
        title="Laporan Arus Kas"
        branchName={branchData?.branch_name ?? (session.branchScope === "all" ? "Seluruh Cabang" : "Cabang Utama")}
        backHref="/profil"
      />
      <CashFlowView
        initialReport={report ?? null}
        branchId={branchId}
        defaultFrom={fromStr}
        defaultTo={toStr}
        cashBalance={balanceData ?? null}
        error={error?.message ?? null}
      />
      <BottomNav role={session.role} />
    </div>
  );
}
