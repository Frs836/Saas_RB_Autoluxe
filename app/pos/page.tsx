import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { BottomNav } from "@/components/dashboard/bottom-nav";
import { PosConsole } from "@/components/pos/pos-console";
import { can, roleLabel } from "@/lib/rbac";
import { getSessionProfile, scopedBranchId } from "@/lib/rbac-guard";
import type { PosService } from "@/lib/pos";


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
          .select("id")
          .eq("branch_id", staffBranchId)
          .eq("status", "open")
          .limit(1)
          .maybeSingle()
      : supabase
          .from("shift_handoffs")
          .select("id")
          .eq("status", "open")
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

  const hasOpenShift = Boolean(openShiftRes.data?.id);
  const canOpenShift = can(profile.role, "cash.shift_manage", profile.permissions);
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
        canCreate={can(profile.role, "pos.create", profile.permissions)}
        hasOpenShift={hasOpenShift}
        canOpenShift={canOpenShift}
        role={profile.role}
        roleLabel={roleLabel(profile.role)}
      />
      <BottomNav role={profile.role} />
    </div>
  );
}
