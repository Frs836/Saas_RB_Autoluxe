import { createClient } from "@/lib/supabase/server";
import { BottomNav } from "@/components/dashboard/bottom-nav";
import { SubPageHeader } from "@/components/pos/sub-page-header";
import { KasConsole } from "@/components/kas/kas-console";
import { requirePermission, scopedBranchId } from "@/lib/rbac-guard";
import { scopeBranchQuery } from "@/lib/branch";


export default async function KasPage() {
  const session = await requirePermission("cash.petty_manage");

  const supabase = await createClient();
  const branchId = scopedBranchId(session);

  const { data: branch } = branchId
    ? await supabase
        .from("branches")
        .select("branch_name")
        .eq("id", branchId)
        .maybeSingle()
    : { data: null };

  const { data: pettyCash } = await scopeBranchQuery(
    supabase
      .from("petty_cash")
      .select(
        "id, created_at, amount, category, description, proof_photo_url, payment_method",
      ),
    branchId,
    "petty_cash",
  )
    .order("created_at", { ascending: false })
    .limit(50);

  // Fetch unpaid and partial orders (Bayar Nanti)
  // Filter: payment_state unpaid/partial DAN status order bukan cancelled
  const { data: unpaidOrders } = await scopeBranchQuery(
    supabase
      .from("orders")
      .select(
        "id, order_number, license_plate, vehicle_model, customer_name, total_price, paid_amount, cash_hold_amount, cash_hold_payment_method, created_at",
      )
      .in("payment_state", ["unpaid", "partial"])
      .neq("status", "cancelled"),
    branchId,
    "orders",
  )
    .order("created_at", { ascending: false });

  // Fetch payment history for unpaid/partial orders
  const orderIds = (unpaidOrders ?? []).map((r) => r.id);
  const { data: orderPayments } = orderIds.length > 0
    ? await supabase
        .from("order_payments")
        .select("id, order_id, amount, payment_method, payment_type, created_at, note")
        .in("order_id", orderIds)
        .order("created_at", { ascending: false })
    : { data: [] };

  // Handoff adalah satu catatan aktif per cabang, jadi tidak ada makna saat
  // manajer sedang melihat seluruh cabang sekaligus.
  const { data: handoff } = branchId
    ? await supabase
        .from("shift_handoffs")
        .select("id, status, opening_cash, expected_cash, actual_cash")
        .eq("branch_id", branchId)
        .eq("status", "open")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle()
    : { data: null };

  const [{ data: depositsRaw }, { data: balanceData }] = await Promise.all([
    scopeBranchQuery(
      (supabase as any)
        .from("owner_cash_deposits")
        .select(
          "id, amount, method, deposit_date, notes, status, rejection_reason, created_at, confirmed_at, depositor:profiles!owner_cash_deposits_deposited_by_fkey(full_name), receiver:profiles!owner_cash_deposits_received_by_fkey(full_name)",
        ),
      branchId,
      "owner_cash_deposits",
    )
      .order("created_at", { ascending: false })
      .limit(40),
    branchId
      ? (supabase as any).rpc("get_branch_cash_balance", { p_branch_id: branchId })
      : Promise.resolve({ data: null }),
  ]);

  return (
    <div className="flex flex-col w-full min-h-screen pb-nav lg:pb-8">
      <SubPageHeader
        title="Arus Kas & Petty Cash"
        subtitle={
          branch?.branch_name ??
          (session.branchScope === "all" ? "Seluruh Cabang" : undefined)
        }
        backHref="/dashboard"
      />
      <main className="flex-1">
        <KasConsole
          branchId={branchId}
          branchName={branch?.branch_name ?? "RB AUTOLUXE"}
          userRole={session.role}
          canManage={true}
          cashBalance={balanceData ?? null}
          ownerDeposits={((depositsRaw ?? []) as any[]).map((d) => {
            const dep = Array.isArray(d.depositor) ? d.depositor[0] : d.depositor;
            const rec = Array.isArray(d.receiver) ? d.receiver[0] : d.receiver;
            return {
              id: d.id as string,
              amount: Number(d.amount ?? 0),
              method: d.method as string,
              depositDate: d.deposit_date as string,
              notes: d.notes as string | null,
              status: d.status as "pending" | "confirmed" | "rejected",
              rejectionReason: d.rejection_reason as string | null,
              createdAt: d.created_at as string,
              confirmedAt: d.confirmed_at as string | null,
              depositorName: dep?.full_name ?? "Staf",
              receiverName: rec?.full_name ?? null,
            };
          })}
          pettyCash={(pettyCash ?? []).map((row) => ({
            id: row.id ?? "",
            createdAt: row.created_at ?? "",
            amount: Number(row.amount),
            category: row.category ?? "",
            description: row.description,
            paymentMethod: row.payment_method ?? "",
            proofPhotoUrl: row.proof_photo_url,
          }))}
          unpaidOrders={(unpaidOrders ?? []).map((row) => ({
            id: row.id,
            orderNumber: row.order_number,
            licensePlate: row.license_plate,
            vehicleModel: row.vehicle_model,
            customerName: row.customer_name ?? "",
            totalPrice: Number(row.total_price),
            paidAmount: Number(row.paid_amount ?? 0),
            cashHoldAmount: Number(row.cash_hold_amount),
            cashHoldPaymentMethod: row.cash_hold_payment_method ?? "",
            createdAt: row.created_at,
          }))}
          orderPayments={(orderPayments ?? []).map((row) => ({
            id: row.id,
            orderId: row.order_id,
            amount: Number(row.amount),
            paymentMethod: row.payment_method,
            paymentType: row.payment_type,
            createdAt: row.created_at,
            note: row.note ?? null,
          }))}
          handoff={
            handoff
              ? {
                  id: handoff.id,
                  opening: Number(handoff.opening_cash),
                  status: handoff.status,
                  expected: handoff.expected_cash ? Number(handoff.expected_cash) : null,
                  actual: handoff.actual_cash ? Number(handoff.actual_cash) : null,
                }
              : null
          }
        />
      </main>
      <BottomNav role={session.role} />
      </div>
  );
}
