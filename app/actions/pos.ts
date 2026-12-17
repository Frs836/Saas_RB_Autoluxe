"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { adminClient } from "@/lib/supabase/admin";
import type { Database } from "@/lib/supabase/database.types";
import { sendPushToProfiles, getNotifTargets } from "@/lib/push";

type VehicleSize = Database["public"]["Enums"]["vehicle_size"];
type PaymentMethod = Database["public"]["Enums"]["payment_method"];

export type CreateOrderParams = {
  p_license_plate: string;
  p_vehicle_model: string;
  p_vehicle_size: VehicleSize;
  p_customer_name: string;
  p_customer_phone: string;
  p_service_package: string;
  p_items: Array<{
    service_id?: string | null;
    is_custom?: boolean;
    name: string;
    price: number;
    qty: number;
    vehicle_size?: VehicleSize;
    note?: string;
    custom_price?: number;
    discount_note?: string;
  }>;
  p_payment_method: PaymentMethod | null;
  p_payment_state: string;
  p_start_work: boolean;
  p_team_ids: string[];
  p_work_mode?: "queued" | "in_progress" | "completed";
  p_tip_amount?: number;
  p_tip_payment_method?: PaymentMethod | null;
  p_vehicle_year_color?: string | null;
  p_vin?: string | null;
  p_initial_odometer_km?: number | null;
  p_application_areas?: string[] | null;
  p_order_notes?: string | null;
};

export type CreateOrderResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; message: string };

/**
 * Membuat order baru melalui RPC `create_pos_order_with_hold` dari sisi server.
 *
 * Pemanggilan dilakukan dari server action agar cache Next.js App Router pada
 * halaman `/pos/orders` dapat diinvalidasi via `revalidatePath` setelah order
 * berhasil dibuat. `revalidatePath` hanya dipanggil jika RPC berhasil dan
 * menghasilkan `order_number` yang valid - cache tidak disentuh jika order
 * gagal tersimpan.
 */
export async function createPosOrder(
  params: CreateOrderParams,
): Promise<CreateOrderResult> {
  const supabase = await createClient();

  const { data: orderRow, error: createError } = await (supabase.rpc as any)(
    "create_pos_order_with_hold",
    {
      ...params,
      p_payment_method: params.p_payment_method ?? undefined,
      p_tip_payment_method: params.p_tip_payment_method ?? undefined,
    },
  );

  if (createError) {
    return { ok: false, message: createError.message };
  }

  const order = Array.isArray(orderRow) ? orderRow[0] : orderRow;
  if (!order || !order.order_number) {
    return { ok: false, message: "Order tidak dapat dibuat." };
  }

  // Invalidasi cache halaman terkait hanya setelah order berhasil disimpan.
  revalidatePath("/pos");
  revalidatePath("/pos/orders");
  revalidatePath("/dashboard");
  revalidatePath("/laporan");
  revalidatePath("/komisi");

  // Kirim push notification ke semua staff aktif setelah order berhasil dibuat.
  // Kegagalan push tidak boleh membatalkan response sukses ke client.
  try {
    const { data: { user } } = await supabase.auth.getUser();
    if (user) {
      const { data: actorProfile } = await supabase
        .from("profiles")
        .select("branch_id")
        .eq("auth_id", user.id)
        .maybeSingle();

      const branchId =
        (order.branch_id as string | null) ??
        (actorProfile?.branch_id as string | null) ??
        null;
      if (branchId) {
        const adminIds = await getNotifTargets(branchId, ["owner", "maintainer", "admin_kasir", "manager", "finance"]);
        const staffIds = await getNotifTargets(branchId, ["karyawan", "kepala_karyawan"]);
        const allTargets = Array.from(new Set([...adminIds, ...staffIds]));
        if (allTargets.length > 0) {
          const title = "🚗 Order Baru Masuk";
          const body = `Order ${order.order_number} - ${params.p_license_plate} (${params.p_service_package}) menunggu pengerjaan.`;
          const db = adminClient();
          await db.from("notifications").insert(
            allTargets.map((pid) => ({
              recipient_id: pid,
              title,
              body,
              category: "order",
              is_read: false,
              payload: { order_id: order.id, order_number: order.order_number, type: "order_created" },
            })),
          );
          await sendPushToProfiles({
            profileIds: allTargets,
            title,
            body,
            url: `/pos/orders/${order.id}`,
          });
        }
      }
    }
  } catch (err) {
    console.error("[push] createPosOrder notification failed:", err);
  }

  return { ok: true, data: order as Record<string, unknown> };
}

export async function openPosShiftAction(params: {
  date: string;
  openingCash: number;
  notes?: string;
  openedAtIso?: string | null;
}): Promise<{ ok: true; shiftId: string } | { ok: false; message: string }> {
  const supabase = await createClient();
  const { data, error } = await (supabase.rpc as any)("open_shift_handoff", {
    p_date: params.date,
    p_opening_cash: params.openingCash,
    p_notes: params.notes ?? "",
    p_opened_at: params.openedAtIso ?? null,
  });

  if (error) return { ok: false, message: error.message };

  revalidatePath("/pos");
  revalidatePath("/dashboard");
  revalidatePath("/shift");
  revalidatePath("/laporan");
  return { ok: true, shiftId: String(data) };
}

export async function closePosShiftAction(params: {
  handoffId: string;
  actualCash: number;
  notes?: string;
}): Promise<{ ok: true; difference: number } | { ok: false; message: string }> {
  const supabase = await createClient();
  const { data, error } = await (supabase.rpc as any)("close_shift_handoff", {
    p_handoff_id: params.handoffId,
    p_actual_cash: params.actualCash,
    p_notes: params.notes ?? "",
  });

  if (error) return { ok: false, message: error.message };

  revalidatePath("/pos");
  revalidatePath("/dashboard");
  revalidatePath("/shift");
  revalidatePath("/laporan");
  return { ok: true, difference: Number(data ?? 0) };
}

export async function recordStandaloneTipAction(params: {
  branchId: string | null;
  amount: number;
  paymentMethod: PaymentMethod;
  notes?: string;
}): Promise<{ ok: true } | { ok: false; message: string }> {
  const supabase = await createClient();
  const { error } = await (supabase.rpc as any)("record_standalone_tip", {
    p_branch_id: params.branchId,
    p_amount: params.amount,
    p_payment_method: params.paymentMethod,
    p_notes: params.notes ?? null,
  });

  if (error) return { ok: false, message: error.message };

  revalidatePath("/pos");
  revalidatePath("/laporan");
  return { ok: true };
}
