import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { BottomNav } from "@/components/dashboard/bottom-nav";
import { SubPageHeader } from "@/components/pos/sub-page-header";
import { UnifiedFinanceView } from "@/components/laporan/unified-finance-view";
import { can, canAny } from "@/lib/rbac";
import { getSessionProfile, scopedBranchId } from "@/lib/rbac-guard";
import { wibNow } from "@/lib/attendance";

export const dynamic = "force-dynamic";
export const metadata = { title: "Laporan Keuangan - RB AUTOLUXE" };

export default async function LaporanPage() {
  const session = await getSessionProfile();
  if (!session) redirect("/login");
  if (!canAny(session.role, ["reports.branch", "reports.cashflow", "reports.omset"], session.permissions)) {
    redirect("/dashboard");
  }
  const supabase = await createClient();
  const branchId = scopedBranchId(session);
  const todayIso = wibNow().dateIso;

  const [branchRes, reportRes, tipRes, balanceRes] = await Promise.all([
    branchId
      ? supabase.from("branches").select("branch_name").eq("id", branchId).maybeSingle()
      : Promise.resolve({ data: null }),
    (supabase as any).rpc("get_cash_flow_statement", {
      ...(branchId ? { p_branch_id: branchId } : {}),
      p_from: todayIso,
      p_to: todayIso,
    }),
    (supabase as any).rpc("get_employee_tip_pool_summary", {
      ...(branchId ? { p_branch_id: branchId } : {}),
      p_from: todayIso,
      p_to: todayIso,
    }),
    branchId
      ? (supabase as any).rpc("get_branch_cash_balance", { p_branch_id: branchId })
      : Promise.resolve({ data: null }),
  ]);

  const branchName =
    (branchRes.data as { branch_name?: string } | null)?.branch_name ??
    (session.branchScope === "all" ? "Seluruh Cabang" : "Cabang Utama");

  const canPayoutTip =
    can(session.role, "tip.payout", session.permissions) ||
    session.role === "owner" ||
    session.role === "maintainer" ||
    session.role === "finance";

  const canDeletePermanent =
    can(session.role, "order.delete_permanent", session.permissions) ||
    session.role === "maintainer";

  return (
    <div className="flex flex-col w-full min-h-screen pb-nav-plain lg:pb-8">
      <SubPageHeader
        title="Laporan Keuangan"
        branchName={branchName}
        backHref="/dashboard"
      />
      <UnifiedFinanceView
        initialReport={reportRes.data ?? null}
        initialTips={tipRes.data ?? null}
        branchId={branchId}
        branchName={branchName}
        todayIso={todayIso}
        cashBalance={balanceRes.data ?? null}
        canPayoutTip={canPayoutTip}
        canDeletePermanent={canDeletePermanent}
        initialError={reportRes.error?.message ?? null}
      />
      <BottomNav role={session.role} />
    </div>
  );
}
