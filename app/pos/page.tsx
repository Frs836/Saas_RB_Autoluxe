import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { BottomNav } from "@/components/dashboard/bottom-nav";
import { PosConsole } from "@/components/pos/pos-console";
import { can, roleLabel } from "@/lib/rbac";
import { getSessionProfile, scopedBranchId } from "@/lib/rbac-guard";
import { wibNow } from "@/lib/attendance";
import type { PosService } from "@/lib/pos";

export const dynamic = "force-dynamic";


export default async function PosPage() {
  const profile = await getSessionProfile();

  if (!profile) {
    redirect("/login");
  }

  const supabase = await createClient();
  const branchId = scopedBranchId(profile);
  // Baris order selalu mengikuti cabang penempatan teknisi, bukan cabang yang
  // sedang dipilih manajer, supaya kas titipan tidak masuk ke cabang lain.
  const staffBranchId = profile.homeBranchId ?? branchId;

  const [servicesRes, teamRes, busyRes, branchRes, openShiftRes, unpaidRes] = await Promise.all([
    supabase
      .from("services")
      .select(
        "id, name, category, price_s, price_m, price_l, price_xl, price_motor, price_motor_s, price_motor_m, price_motor_l, price_motor_xl, is_addon",
      )
      .eq("is_active", true)
      .order("category", { ascending: true })
      .order("name", { ascending: true }),
    staffBranchId
      ? supabase
          .from("profiles")
          .select("id, full_name")
          .in("role", ["karyawan", "kepala_karyawan"])
          .eq("is_active", true)
          .eq("branch_id", staffBranchId)
          .order("full_name", { ascending: true })
      : Promise.resolve({ data: [] }),
    // Teknisi yang masih memegang unit aktif tidak boleh dipilih untuk unit
    // baru. Pemeriksaan tetap dilakukan server; ini hanya tampilan.
    staffBranchId
      ? supabase
          .from("order_team_members")
          .select("profile_id, order_id, orders!inner(status, branch_id)")
          .in("orders.status", ["in_progress", "qc_review"])
          .eq("orders.branch_id", staffBranchId)
      : Promise.resolve({ data: [] }),
    branchId
      ? supabase
          .from("branches")
          .select("branch_name")
          .eq("id", branchId)
          .maybeSingle()
      : Promise.resolve({ data: null }),
    staffBranchId
      ? supabase
          .from("shift_handoffs")
          .select("id, opening_cash, opened_at, opened_by, opener:profiles!shift_handoffs_opened_by_fkey(full_name)")
          .eq("branch_id", staffBranchId)
          .eq("status", "open")
          .order("opened_at", { ascending: false })
          .limit(1)
          .maybeSingle()
      : supabase
          .from("shift_handoffs")
          .select("id, opening_cash, opened_at, opened_by, opener:profiles!shift_handoffs_opened_by_fkey(full_name)")
          .eq("status", "open")
          .order("opened_at", { ascending: false })
          .limit(1)
          .maybeSingle(),
    (staffBranchId
      ? supabase
          .from("orders")
          .select(
            "id, order_number, license_plate, vehicle_model, service_package, customer_name, total_price, paid_amount, payment_state, status, created_at",
          )
          .eq("branch_id", staffBranchId)
      : supabase
          .from("orders")
          .select(
            "id, order_number, license_plate, vehicle_model, service_package, customer_name, total_price, paid_amount, payment_state, status, created_at",
          )
    )
      .in("payment_state", ["unpaid", "partial"])
      .not("status", "in", '("cancelled","diserahkan")')
      .order("created_at", { ascending: false })
      .limit(100),
  ]);

  const services = (servicesRes.data ?? []) as PosService[];
  const busyIds = new Set(
    (busyRes.data ?? []).map((row) => row.profile_id as string),
  );
  const teamOptions = (teamRes.data ?? []).map((member) => ({
    ...member,
    busy: busyIds.has(member.id),
  }));
  const branchName =
    branchRes.data?.branch_name ??
    (profile.branchScope === "all" ? "Seluruh Cabang" : "Cabang Utama");

  const openShiftRaw = openShiftRes.data as {
    id: string;
    opening_cash?: number | null;
    opened_at?: string | null;
    opened_by?: string | null;
    opener?: { full_name?: string | null } | { full_name?: string | null }[] | null;
  } | null;

  const hasOpenShift = Boolean(openShiftRaw?.id);
  const canOpenShift = can(profile.role, "cash.shift_manage", profile.permissions);
  const canBypassShiftLock = can(profile.role, "pos.bypass_shift_lock", profile.permissions);
  const todayIso = wibNow().dateIso;

  let activeShiftSummary: {
    id: string;
    openedAt: string;
    openerName: string;
    openingCash: number;
    cashIn: number;
    qrisIn: number;
    transferIn: number;
    cashOut: number;
    totalOmset: number;
    orderCount: number;
    tipTotal: number;
  } | null = null;

  if (openShiftRaw?.id) {
    const [{ data: shiftCashRows }, { data: shiftTipRows }] = await Promise.all([
      (supabase as any)
        .from("cash_flow")
        .select("type, amount, payment_method, category")
        .eq("shift_handoff_id", openShiftRaw.id),
      (supabase as any)
        .from("employee_tips")
        .select("amount")
        .eq("shift_handoff_id", openShiftRaw.id),
    ]);

    let cashIn = 0;
    let qrisIn = 0;
    let transferIn = 0;
    let cashOut = 0;
    let orderCount = 0;

    for (const r of (shiftCashRows ?? []) as Array<{
      type: string;
      amount: number;
      payment_method: string | null;
      category: string | null;
    }>) {
      const amt = Number(r.amount ?? 0);
      if (r.type === "in") {
        if (r.payment_method === "qris") qrisIn += amt;
        else if (r.payment_method === "bank_transfer") transferIn += amt;
        else cashIn += amt;
        if (r.category === "pos_order" || r.category === "employee_cash_hold_settlement") {
          orderCount += 1;
        }
      } else if (r.type === "out" && r.payment_method === "cash") {
        cashOut += amt;
      }
    }

    const tipTotal = ((shiftTipRows ?? []) as Array<{ amount: number }>).reduce(
      (s, t) => s + Number(t.amount ?? 0),
      0,
    );
    const openerObj = Array.isArray(openShiftRaw.opener)
      ? openShiftRaw.opener[0]
      : openShiftRaw.opener;

    activeShiftSummary = {
      id: openShiftRaw.id,
      openedAt: openShiftRaw.opened_at ?? new Date().toISOString(),
      openerName: openerObj?.full_name ?? "Petugas Kasir",
      openingCash: Number(openShiftRaw.opening_cash ?? 0),
      cashIn,
      qrisIn,
      transferIn,
      cashOut,
      totalOmset: cashIn + qrisIn + transferIn,
      orderCount,
      tipTotal,
    };
  }

  const unpaidOrders = (unpaidRes.data ?? []).map((o) => ({
    id: o.id as string,
    order_number: o.order_number as string,
    license_plate: o.license_plate as string | null,
    vehicle_model: o.vehicle_model as string | null,
    service_package: o.service_package as string | null,
    customer_name: o.customer_name as string | null,
    total_price: Number(o.total_price ?? 0),
    paid_amount: Number(o.paid_amount ?? 0),
    payment_state: o.payment_state as string,
    status: o.status as string,
    created_at: o.created_at as string,
  }));

  return (
    <div className="flex flex-col w-full min-h-screen pb-nav md:pb-8">
      <PosConsole
        services={services}
        teamOptions={teamOptions}
        unpaidOrders={unpaidOrders}
        branchName={branchName}
        branchId={staffBranchId}
        todayIso={todayIso}
        activeShift={activeShiftSummary}
        canCreate={can(profile.role, "pos.create", profile.permissions)}
        hasOpenShift={hasOpenShift}
        canOpenShift={canOpenShift}
        canBypassShiftLock={canBypassShiftLock}
        role={profile.role}
        roleLabel={roleLabel(profile.role)}
      />
      <BottomNav role={profile.role} />
    </div>
  );
}
