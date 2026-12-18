import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { BottomNav } from "@/components/dashboard/bottom-nav";
import {
  OrderDetailView,
  type InspectionPhoto,
} from "@/components/orders/order-detail-view";
import { can } from "@/lib/rbac";
import { requireSession } from "@/lib/rbac-guard";
import type { PosService } from "@/lib/pos";

type Params = Promise<{ id: string }>;

export async function generateMetadata() {
  return { title: "Detail Order - RB Autoluxe" };
}

export default async function OrderDetailPage({ params }: { params: Params }) {
  const session = await requireSession();
  const { id } = await params;

  const supabase = await createClient();

  // RLS sudah membatasi karyawan pada order miliknya, jadi kueri di bawah
  // otomatis mengembalikan nol baris untuk order di luar wewenang.
  const { data: order, error } = await (supabase as any)
    .from("orders")
    .select(
      "id, order_number, license_plate, vehicle_model, vehicle_size, customer_name, customer_phone, service_package, status, total_price, paid_amount, payment_method, payment_state, tracking_token, created_at, completed_at, cancellation_reason, created_by, branch_id, order_notes, workflow_steps, current_step_index, vehicle_year_color, vin, initial_odometer_km, application_areas",
    )
    .eq("id", id)
    .maybeSingle();

  if (error) {
    throw new Error(`Gagal memuat order: ${error.message}`);
  }

  if (!order) {
    notFound();
  }

  //.scopedBranchId null berarti "Seluruh Cabang" sehingga semua order boleh
  // dibuka. Kalau cabang tertentu dipilih, order di luar itu tidak boleh
  // dimasuki lewat URL langsung.
  const scopedBranchId = session.branchScope === "all" ? null : session.branchId;

  if (scopedBranchId && order.branch_id !== scopedBranchId) {
    redirect("/pos/orders");
  }

  const canEditDetails = can(session.role, "order.edit_details", session.permissions);
  const canEditItems = can(session.role, "order.edit_items", session.permissions);
  const canFixPaymentMethod = can(session.role, "cash.fix_payment_method", session.permissions);
  const canDeletePermanent = can(session.role, "order.delete_permanent", session.permissions);

  const [
    itemsRes,
    teamRes,
    photoRes,
    warrantyRes,
    branchRes,
    creatorRes,
    candidateRes,
    busyRes,
    costRes,
    servicesRes,
    paymentsRes,
  ] = await Promise.all([
      supabase
        .from("order_items")
        .select("id, service_id, item_name, price, quantity, item_type, item_note")
        .eq("order_id", id)
        .order("created_at", { ascending: true }),
      supabase
        .from("order_team_members")
        .select("profile_id, is_lead")
        .eq("order_id", id),
      supabase
        .from("order_inspections")
        .select("id, phase, photo_url, notes, inspector_id, created_at")
        .eq("order_id", id)
        .order("created_at", { ascending: true }),
      (supabase as any)
        .from("warranties")
        .select("warranty_code, start_date, end_date, status, package_tier, warranty_years, application_areas, qc_by_name")
        .eq("order_id", id)
        .maybeSingle(),
      order.branch_id
        ? supabase
            .from("branches")
            .select("branch_name")
            .eq("id", order.branch_id)
            .maybeSingle()
        : Promise.resolve({ data: null }),
      order.created_by
        ? supabase
            .from("profiles")
            .select("full_name")
            .eq("id", order.created_by)
            .maybeSingle()
        : Promise.resolve({ data: null }),
      // Hanya pengelola yang bisa menugaskan tim, jadi daftar kandidat pun
      // tidak perlu diambil untuk karyawan biasa.
      can(session.role, "order.manage_status", session.permissions) && order.branch_id
        ? supabase
            .from("profiles")
            .select("id, full_name")
            .in("role", ["karyawan", "kepala_karyawan"])
            .eq("is_active", true)
            .eq("branch_id", order.branch_id)
            .order("full_name", { ascending: true })
        : Promise.resolve({ data: [] }),
      // Karyawan yang masih memegang unit aktif tidak boleh dipilih lagi.
      can(session.role, "order.manage_status", session.permissions) && order.branch_id
        ? supabase
            .from("order_team_members")
            .select("profile_id, order_id, orders!inner(status, branch_id)")
            .in("orders.status", ["in_progress", "qc_review"])
            .eq("orders.branch_id", order.branch_id)
            .neq("order_id", order.id)
        : Promise.resolve({ data: [] }),
      // Biaya modal bahan & riwayat pemakaian stok order
      supabase.rpc("get_order_production_cost", { p_order_id: id }),
      canEditItems
        ? supabase
            .from("services")
            .select(
              "id, name, category, price_s, price_m, price_l, price_xl, price_motor, price_motor_s, price_motor_m, price_motor_l, price_motor_xl, is_addon",
            )
            .eq("is_active", true)
            .order("name", { ascending: true })
        : Promise.resolve({ data: [] }),
      (supabase as any)
        .from("order_payments")
        .select("id, amount, payment_method, payment_type, note, created_at")
        .eq("order_id", id)
        .order("created_at", { ascending: true }),
    ]);

  const teamRows = teamRes.data ?? [];
  const busyIds = new Set(
    (busyRes.data ?? []).map((row) => row.profile_id as string),
  );
  const profileIds = teamRows
    .map((row) => row.profile_id as string)
    .filter(Boolean);

  let nameById: Record<string, string> = {};
  if (profileIds.length > 0) {
    const { data: teamProfiles } = await supabase
      .from("profiles")
      .select("id, full_name")
      .in("id", profileIds);
    nameById = Object.fromEntries(
      (teamProfiles ?? []).map((p) => [p.id, (p.full_name as string) ?? "Teknisi"]),
    );
  }

  const inspectorIds = Array.from(
    new Set(
      (photoRes.data ?? [])
        .map((row) => row.inspector_id as string | null)
        .filter((v): v is string => Boolean(v)),
    ),
  );

  let inspectorNameById: Record<string, string> = {};
  if (inspectorIds.length > 0) {
    const { data: inspectors } = await supabase
      .from("profiles")
      .select("id, full_name")
      .in("id", inspectorIds);
    inspectorNameById = Object.fromEntries(
      (inspectors ?? []).map((p) => [p.id, (p.full_name as string) ?? "Staf"]),
    );
  }

  const inspections: InspectionPhoto[] = (photoRes.data ?? []).map((row) => ({
    id: row.id as string,
    phase: row.phase as InspectionPhoto["phase"],
    photoPath: row.photo_url as string,
    notes: (row.notes as string) ?? null,
    inspectorId: (row.inspector_id as string) ?? null,
    inspectorName: inspectorNameById[row.inspector_id as string] ?? "Staf",
    createdAt: row.created_at as string,
  }));

  const headerList = await headers();
  const host = headerList.get("x-forwarded-host") ?? headerList.get("host");
  const protocol =
    headerList.get("x-forwarded-proto") ??
    (process.env.NODE_ENV === "production" ? "https" : "http");
  const origin = host ? `${protocol}://${host}` : "";

  return (
    <div className="flex flex-col w-full min-h-screen pb-nav lg:pb-8">
      <OrderDetailView
        order={{
          id: order.id as string,
          orderNumber: order.order_number as string,
          licensePlate: order.license_plate as string,
          vehicleModel: order.vehicle_model as string,
          vehicleSize: order.vehicle_size as string,
          customerName: order.customer_name as string,
          customerPhone: (order.customer_phone as string) ?? null,
          servicePackage: (order.service_package as string) ?? "-",
          status: order.status as string,
          totalPrice: Number(order.total_price),
          paidAmount: Number((order as any).paid_amount ?? 0),
          paymentMethod: (order.payment_method as string) ?? null,
          paymentState: (order.payment_state as string) ?? null,
          trackingToken: order.tracking_token as string,
          createdAt: order.created_at as string,
          completedAt: (order.completed_at as string) ?? null,
          cancellationReason: (order.cancellation_reason as string) ?? null,
          vehicleYearColor: ((order as any).vehicle_year_color as string | null) ?? null,
          vin: ((order as any).vin as string | null) ?? null,
          initialOdometerKm: ((order as any).initial_odometer_km as number | null) ?? null,
          applicationAreas: ((order as any).application_areas as string[] | null) ?? null,
          orderNotes: ((order as any).order_notes as string | null) ?? null,
          workflowSteps: Array.isArray((order as any).workflow_steps) ? ((order as any).workflow_steps as any[]) : null,
          currentStepIndex: typeof (order as any).current_step_index === "number" ? ((order as any).current_step_index as number) : 0,
          payments: ((paymentsRes.data as Array<Record<string, unknown>>) ?? []).map((p) => ({
            id: p.id as string,
            amount: Number(p.amount ?? 0),
            paymentMethod: (p.payment_method as string) ?? "cash",
            paymentType: (p.payment_type as string) ?? "dp",
            note: (p.note as string | null) ?? null,
            createdAt: p.created_at as string,
          })),
          createdByName: (creatorRes.data?.full_name as string) ?? "-",
          items: (itemsRes.data ?? []).map((item: any) => ({
            id: item.id as string,
            serviceId: (item.service_id as string | null) ?? null,
            name: item.item_name as string,
            price: Number(item.price),
            quantity: Number(item.quantity),
            itemType: (item.item_type as "service" | "custom_product") ?? "service",
            itemNote: (item.item_note as string | null) ?? null,
          })),
          team: teamRows.map((row) => ({
            id: row.profile_id as string,
            full_name: nameById[row.profile_id as string] ?? "Teknisi",
            is_lead: Boolean(row.is_lead),
          })),
        }}
        inspections={inspections}
        warranty={
          warrantyRes.data
            ? {
                warrantyCode: (warrantyRes.data as any).warranty_code as string,
                startDate: (warrantyRes.data as any).start_date as string,
                endDate: (warrantyRes.data as any).end_date as string,
                status: (warrantyRes.data as any).status as string,
                packageTier: ((warrantyRes.data as any).package_tier as string | null) ?? null,
                warrantyYears: ((warrantyRes.data as any).warranty_years as number | null) ?? null,
                applicationAreas: ((warrantyRes.data as any).application_areas as string[] | null) ?? null,
                qcByName: ((warrantyRes.data as any).qc_by_name as string | null) ?? null,
              }
            : null
        }
        origin={origin}
        canUpload={can(session.role, "inspection.upload", session.permissions)}
        canDecideQc={can(session.role, "qc.review", session.permissions)}
        canDeleteAny={can(session.role, "inspection.delete_any", session.permissions)}
        canManageTeam={can(session.role, "order.manage_status", session.permissions)}
        canAddToActiveTeam={can(session.role, "order.manage_status", session.permissions)}
        canEditDetails={canEditDetails}
        canEditItems={canEditItems}
        canFixPaymentMethod={canFixPaymentMethod}
        canDeletePermanent={canDeletePermanent}
        catalogServices={(servicesRes.data ?? []) as PosService[]}
        teamCandidates={(candidateRes.data ?? []).map((row) => ({
          id: row.id as string,
          full_name: (row.full_name as string) ?? "Karyawan",
          busy: busyIds.has(row.id as string),
        }))}
        viewerId={session.id}
        branchName={branchRes.data?.branch_name ?? "Cabang Utama"}
        productionCosts={((costRes as any)?.data ?? []).map((c: any) => ({
          itemName: c.item_name,
          quantity: Number(c.quantity),
          unit: c.unit,
          unitCost: Number(c.unit_cost),
          costAmount: Number(c.cost_amount),
        }))}
      />
      <BottomNav role={session.role} />
      </div>
  );
}