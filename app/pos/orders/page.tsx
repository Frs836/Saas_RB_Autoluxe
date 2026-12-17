import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { BottomNav } from "@/components/dashboard/bottom-nav";
import { SubPageHeader } from "@/components/pos/sub-page-header";
import {
  OrderQueue,
  type QueueOrder,
  type TeamMember,
} from "@/components/pos/order-queue";
import { can } from "@/lib/rbac";
import { getSessionProfile, scopedBranchId } from "@/lib/rbac-guard";
import { queryError } from "@/lib/branch";


export default async function OrderQueuePage() {
  const session = await getSessionProfile();

  if (!session) {
    redirect("/login");
  }

  const supabase = await createClient();
  const branchId = scopedBranchId(session);

  const [branchRes, queueRes] = await Promise.all([
    branchId
      ? supabase
          .from("branches")
          .select("branch_name")
          .eq("id", branchId)
          .maybeSingle()
      : Promise.resolve({ data: null }),
    supabase.rpc("get_order_queue_with_team", {
      ...(branchId !== null ? { p_branch_id: branchId } : {}),
      p_status_filter: "all",
      p_limit: 300,
    }),
  ]);

  queryError(queueRes, "pos.orders.queue");

  const queueData = queueRes.data ?? [];
  const orderIds = queueData.map((o: typeof queueData[0]) => o.id as string).filter(Boolean);
  let extraByOrder: Record<string, { order_notes?: string | null; workflow_steps?: unknown; current_step_index?: number }> = {};
  if (orderIds.length > 0) {
    const { data: extraRows } = await (supabase as any)
      .from("orders")
      .select("id, order_notes, workflow_steps, current_step_index")
      .in("id", orderIds);
    extraByOrder = Object.fromEntries(
      ((extraRows as Array<Record<string, unknown>>) ?? []).map((r) => [
        r.id as string,
        {
          order_notes: (r.order_notes as string | null) ?? null,
          workflow_steps: r.workflow_steps,
          current_step_index: typeof r.current_step_index === "number" ? r.current_step_index : 0,
        },
      ]),
    );
  }

  const queueOrders: QueueOrder[] = queueData.map((o: typeof queueData[0]) => {
    const ex = extraByOrder[o.id as string];
    return {
      ...o,
      order_notes: ex?.order_notes ?? null,
      workflow_steps: Array.isArray(ex?.workflow_steps) ? ex.workflow_steps : null,
      current_step_index: ex?.current_step_index ?? 0,
      team: (o.team as TeamMember[]) ?? [],
    };
  }) as QueueOrder[];

  const canManage = can(session.role, "order.manage_status", session.permissions);
  const canDeletePermanent = can(session.role, "order.delete_permanent", session.permissions);
  const canFixPaymentMethod = can(session.role, "cash.fix_payment_method", session.permissions);

  return (
    <div className="flex flex-col w-full min-h-screen pb-nav-plain lg:pb-8">
      <SubPageHeader
        title="Antrean Order"
        branchName={
          branchRes.data?.branch_name ??
          (session.branchScope === "all" ? "Seluruh Cabang" : "Cabang Utama")
        }
        backHref="/dashboard"
      />
      <OrderQueue
        orders={queueOrders}
        canManage={canManage}
        canStartWork={can(session.role, "order.start_work", session.permissions)}
        canRecordPayment={can(session.role, "cash.record_payment", session.permissions)}
        canFixPaymentMethod={canFixPaymentMethod}
        canDeletePermanent={canDeletePermanent}
        role={session.role}
      />
      <BottomNav role={session.role} />
    </div>
  );
}
