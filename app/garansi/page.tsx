import { createClient } from "@/lib/supabase/server";
import { BottomNav } from "@/components/dashboard/bottom-nav";
import { SubPageHeader } from "@/components/pos/sub-page-header";
import { GaransiConsole } from "@/components/garansi/garansi-console";
import { requirePermission, scopedBranchId } from "@/lib/rbac-guard";
import { scopeBranchQuery } from "@/lib/branch";


export default async function GaransiPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; garansi?: string }>;
}) {
  const session = await requirePermission("warranty.manage");

  const supabase = await createClient();
  const branchId = scopedBranchId(session);
  const { q, garansi } = await searchParams;
  const search = (q ?? garansi ?? "").trim();

  const { data: branch } = branchId
    ? await supabase
        .from("branches")
        .select("branch_name")
        .eq("id", branchId)
        .maybeSingle()
    : { data: null };

  // PRD menetapkan klaim garansi dicari lewat plat nomor. Karena itu daftar
  // order tidak lagi dipotong 30 baris yang membuat order lama tidak bisa
  // diklaim, melainkan difilter di server sesuai pencarian. Tanpa pencarian,
  // 200 order terbaru dipakai sebagai daftar awal.
  const ORDER_FIELDS =
    "id, order_number, customer_name, license_plate, vehicle_model, vehicle_year_color, vin, initial_odometer_km, application_areas, service_package, total_price, completed_at";
  const BASE_LIMIT = 200;

  // Garansi diterbitkan saat QC disetujui (status "completed"), lalu order
  // berpindah ke "menunggu_diambil" dan "diserahkan". Daftar klaim harus
  // mencakup ketiganya; kalau hanya "completed" yang diambil, modul klaim
  // tampak kosong padahal order sudah diserahkan dan garansinya aktif.
  const SERVED_STATUSES = ["completed", "menunggu_diambil", "diserahkan"] as const;

  type CompletedOrder = {
    id: string;
    order_number: string;
    customer_name: string;
    license_plate: string | null;
    vehicle_model?: string | null;
    vehicle_year_color?: string | null;
    vin?: string | null;
    initial_odometer_km?: number | null;
    application_areas?: string[] | null;
    service_package?: string | null;
    total_price: number;
    completed_at: string | null;
  };

  let orderRows: CompletedOrder[] = [];

  if (search.length > 0) {
    const [byPlate, byNumber, byWarranty] = await Promise.all([
      scopeBranchQuery(
        (supabase as any).from("orders").select(ORDER_FIELDS),
        branchId,
        "orders",
      )
        .in("status", SERVED_STATUSES)
        .ilike("license_plate", `%${search}%`)
        .order("completed_at", { ascending: false })
        .limit(BASE_LIMIT),
      scopeBranchQuery(
        (supabase as any).from("orders").select(ORDER_FIELDS),
        branchId,
        "orders",
      )
        .in("status", SERVED_STATUSES)
        .ilike("order_number", `%${search}%`)
        .order("completed_at", { ascending: false })
        .limit(BASE_LIMIT),
      (supabase as any)
        .from("warranties")
        .select("order_id")
        .ilike("warranty_code", `%${search}%`)
        .limit(50),
    ]);

    const warrantyOrderIds = ((byWarranty.data ?? []) as Array<{ order_id: string | null }>)
      .map((w) => w.order_id)
      .filter((id): id is string => Boolean(id));

    const byWarrantyOrders = warrantyOrderIds.length
      ? await scopeBranchQuery(
          (supabase as any).from("orders").select(ORDER_FIELDS),
          branchId,
          "orders",
        )
          .in("id", warrantyOrderIds)
          .in("status", SERVED_STATUSES)
      : { data: [] };

    const merged = new Map<string, CompletedOrder>();
    for (const row of [
      ...((byPlate.data ?? []) as unknown as CompletedOrder[]),
      ...((byNumber.data ?? []) as unknown as CompletedOrder[]),
      ...((byWarrantyOrders.data ?? []) as unknown as CompletedOrder[]),
    ]) {
      merged.set(row.id, row);
    }

    orderRows = Array.from(merged.values()).sort((a, b) =>
      String(b.completed_at ?? "").localeCompare(String(a.completed_at ?? "")),
    );
  } else {
    const recent = await scopeBranchQuery(
      (supabase as any).from("orders").select(ORDER_FIELDS),
      branchId,
      "orders",
    )
      .in("status", SERVED_STATUSES)
      .order("completed_at", { ascending: false })
      .limit(BASE_LIMIT);
    orderRows = (recent.data ?? []) as unknown as CompletedOrder[];
  }
  const orderIds = orderRows.map((o) => o.id as string);

  // warranties tidak punya branch_id sendiri, jadi cakupan cabang diambil dari
  // order induknya. Query langsung ke warranties dengan filter branch_id akan
  // gagal dan membocorkan garansi cabang lain.
  const { data: warranties } = orderIds.length
    ? await (supabase as any)
        .from("warranties")
        .select("id, order_id, warranty_code, start_date, end_date, status, package_tier, warranty_years, application_areas, qc_by_name")
        .in("order_id", orderIds)
        .order("start_date", { ascending: false })
    : { data: [] as any[] };

  const { data: schedules } = orderIds.length
    ? await (supabase as any)
        .from("maintenance_schedules")
        .select("id, order_id, warranty_id, cycle_number, schedule_type, due_date, grace_until, actual_date, odometer_km, status, hydrophobic_status, waterspot_status, swirl_status, contaminant_status, checklist, maintenance_cost, warranty_status_after, notes, qc_by_name")
        .in("order_id", orderIds)
        .order("cycle_number", { ascending: true })
        .order("due_date", { ascending: true })
    : { data: [] as any[] };

  const { data: claims } = orderIds.length
    ? await supabase
        .from("warranty_claims")
        .select("id, order_id, claim_date, status, problem_description, resolution_note")
        .in("order_id", orderIds)
        .order("claim_date", { ascending: false })
    : { data: [] as { id: string; order_id: string; claim_date: string; status: string; problem_description: string; resolution_note: string | null }[] };

  return (
    <div className="flex flex-col w-full min-h-screen pb-nav-plain lg:pb-8">
      <SubPageHeader
        title="Klaim Garansi"
        subtitle={
          branch?.branch_name ??
          (session.branchScope === "all" ? "Seluruh Cabang" : undefined)
        }
        backHref="/dashboard"
      />
      <main className="flex-1">
        <GaransiConsole
          canManage={true}
          search={search || null}
          qcDefaultName={session.fullName}
          orders={orderRows.map((o) => ({
            id: o.id as string,
            orderNumber: o.order_number as string,
            customerName: o.customer_name as string,
            vehiclePlate: (o.license_plate as string) ?? null,
            vehicleModel: (o.vehicle_model as string) ?? null,
            vehicleYearColor: (o.vehicle_year_color as string) ?? null,
            vin: (o.vin as string) ?? null,
            initialOdometerKm: (o.initial_odometer_km as number | null) ?? null,
            applicationAreas: (o.application_areas as string[] | null) ?? null,
            servicePackage: (o.service_package as string) ?? null,
            totalPrice: Number(o.total_price),
            completedAt: (o.completed_at as string) ?? null,
          }))}
          warranties={(warranties ?? []).map((w: any) => ({
            id: w.id as string,
            orderId: (w.order_id as string) ?? null,
            warrantyCode: w.warranty_code as string,
            startDate: w.start_date as string,
            endDate: w.end_date as string,
            status: w.status as string,
            packageTier: (w.package_tier as string | null) ?? null,
            warrantyYears: (w.warranty_years as number | null) ?? null,
            applicationAreas: (w.application_areas as string[] | null) ?? null,
            qcByName: (w.qc_by_name as string | null) ?? null,
          }))}
          schedules={(schedules ?? []).map((s: any) => ({
            id: s.id as string,
            orderId: s.order_id as string,
            warrantyId: (s.warranty_id as string | null) ?? null,
            cycleNumber: (s.cycle_number as number | null) ?? null,
            scheduleType: s.schedule_type as string,
            dueDate: s.due_date as string,
            graceUntil: (s.grace_until as string | null) ?? null,
            actualDate: (s.actual_date as string | null) ?? null,
            odometerKm: (s.odometer_km as number | null) ?? null,
            status: s.status as string,
            hydrophobicStatus: (s.hydrophobic_status as string | null) ?? null,
            waterspotStatus: (s.waterspot_status as string | null) ?? null,
            swirlStatus: (s.swirl_status as string | null) ?? null,
            contaminantStatus: (s.contaminant_status as string | null) ?? null,
            checklist: (s.checklist as Record<string, boolean> | null) ?? {},
            maintenanceCost: Number(s.maintenance_cost ?? 0),
            warrantyStatusAfter: (s.warranty_status_after as string | null) ?? null,
            notes: (s.notes as string | null) ?? null,
            qcByName: (s.qc_by_name as string | null) ?? null,
          }))}
          claims={(claims ?? []).map((c) => ({
            id: c.id as string,
            orderId: c.order_id as string,
            claimDate: c.claim_date as string,
            status: c.status as string,
            problemDescription: c.problem_description as string,
            resolutionNote: (c.resolution_note as string | null) ?? null,
          }))}
        />
      </main>
      <BottomNav role={session.role} />
    </div>
  );
}
