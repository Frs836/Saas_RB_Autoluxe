"use server";

/**
 * Server actions untuk transisi status order.
 * Setiap action memanggil RPC lalu mengirim push notification.
 */
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { adminClient } from "@/lib/supabase/admin";
import { sendPushToProfiles, getNotifTargets } from "@/lib/push";

type OrderStatus =
  | "queued"
  | "in_progress"
  | "qc_review"
  | "completed"
  | "cancelled"
  | "menunggu_pembayaran"
  | "menunggu_diambil"
  | "diserahkan";

type ActionResult = { ok: true } | { ok: false; message: string };

/** Ambil info order (order_number, license_plate, branch_id, team) dari DB. */
async function getOrderInfo(orderId: string) {
  const db = adminClient();
  const { data: order } = await db
    .from("orders")
    .select("id, order_number, license_plate, branch_id")
    .eq("id", orderId)
    .maybeSingle();

  const { data: team } = await db
    .from("order_team_members")
    .select("profile_id")
    .eq("order_id", orderId);

  return {
    order_number: (order?.order_number as string) ?? "",
    license_plate: (order?.license_plate as string) ?? "",
    branch_id: (order?.branch_id as string) ?? null,
    teamIds: (team ?? []).map((t) => t.profile_id as string).filter(Boolean),
  };
}

/**
 * Ubah status order (queued → in_progress, in_progress → qc_review, dll).
 * Dipakai oleh order queue dan order detail.
 *
 * Notifikasi dikirim sesuai event:
 * - in_progress : owner, manager, admin_kasir + teknisi yang ditugaskan
 * - qc_review   : tidak ada notifikasi tambahan (sudah dihandle di UI)
 * - completed   : owner, manager, admin_kasir, finance
 * - in_progress dari qc_review (QC ditolak): teknisi yang ditugaskan
 */
export async function applyOrderStatusAction(
  orderId: string,
  status: OrderStatus,
): Promise<ActionResult> {
  const supabase = await createClient();

  // Cek status sebelumnya untuk membedakan QC reject vs mulai baru
  const { data: currentOrder } = await supabase
    .from("orders")
    .select("status, branch_id")
    .eq("id", orderId)
    .maybeSingle();

  const prevStatus = (currentOrder?.status as string) ?? "";

  const { error: rpcErr } = await supabase.rpc("apply_order_status", {
    p_order_id: orderId,
    p_status: status,
  });

  if (rpcErr) return { ok: false, message: rpcErr.message };

  revalidatePath("/pos/orders");
  revalidatePath(`/pos/orders/${orderId}`);

  // Kirim push notification dengan await agar tidak terpotong Vercel Serverless
  try {
    const { order_number, license_plate, branch_id, teamIds } =
      await getOrderInfo(orderId);
    if (branch_id) {
      if (status === "in_progress" && prevStatus === "queued") {
        // A) Order mulai dikerjakan
        const managerIds = await getNotifTargets(branch_id, [
          "owner",
          "maintainer",
          "manager",
          "admin_kasir",
        ]);
        const targets = Array.from(new Set([...managerIds, ...teamIds]));
        if (targets.length > 0) {
          const title = "🔧 Order Mulai Dikerjakan";
          const body = `Order ${order_number} - ${license_plate} mulai dikerjakan.`;
          const db = adminClient();
          await db.from("notifications").insert(
            targets.map((pid) => ({
              recipient_id: pid,
              title,
              body,
              category: "order",
              is_read: false,
              payload: { order_id: orderId, order_number, type: "order_in_progress" },
            })),
          );
          await sendPushToProfiles({
            profileIds: targets,
            title,
            body,
            url: `/pos/orders/${orderId}`,
          });
        }
      } else if (status === "in_progress" && prevStatus === "qc_review") {
        // B) QC ditolak - kembalikan ke teknisi + info ke owner/maintainer
        const qcRejectTargets = Array.from(
          new Set([
            ...teamIds,
            ...(await getNotifTargets(branch_id, ["owner", "maintainer", "kepala_karyawan"])),
          ]),
        );
        if (qcRejectTargets.length > 0) {
          await sendPushToProfiles({
            profileIds: qcRejectTargets,
            title: "⚠️ QC Ditolak - Perlu Perbaikan",
            body: `Order ${order_number} (${license_plate}) dikembalikan untuk perbaikan. Periksa temuan QC.`,
            url: `/pos/orders/${orderId}`,
          });
        }
      } else if (status === "qc_review") {
        // C) Masuk tahap QC Review
        const qcTargets = await getNotifTargets(branch_id, [
          "owner",
          "maintainer",
          "manager",
          "admin_kasir",
          "kepala_karyawan",
        ]);
        if (qcTargets.length > 0) {
          await sendPushToProfiles({
            profileIds: qcTargets,
            title: `🔍 Siap QC: ${order_number}`,
            body: `Unit ${license_plate} selesai dikerjakan dan menunggu pemeriksaan QC.`,
            url: `/pos/orders/${orderId}`,
          });
        }
      } else if (status === "completed") {
        // D) Order selesai (wash langsung selesai atau QC lulus)
        const financeIds = await getNotifTargets(branch_id, [
          "owner",
          "maintainer",
          "manager",
          "admin_kasir",
          "finance",
        ]);
        if (financeIds.length > 0) {
          await sendPushToProfiles({
            profileIds: financeIds,
            title: "✅ Order Selesai",
            body: `Order ${order_number} - ${license_plate} selesai dikerjakan.`,
            url: `/pos/orders/${orderId}`,
          });
        }
      }
    }
  } catch (err) {
    console.error("[push] applyOrderStatusAction notification failed:", err);
  }

  return { ok: true };
}

/**
 * Proses serah terima (menunggu_diambil atau diserahkan).
 */
export async function advanceHandoverAction(
  orderId: string,
  next: "menunggu_diambil" | "diserahkan",
): Promise<ActionResult> {
  const supabase = await createClient();

  const { error: rpcErr } = await supabase.rpc("advance_handover", {
    p_order_id: orderId,
    p_next: next,
  });

  if (rpcErr) return { ok: false, message: rpcErr.message };

  revalidatePath("/pos/orders");
  revalidatePath(`/pos/orders/${orderId}`);

  try {
    const { order_number, license_plate, branch_id } = await getOrderInfo(orderId);
    if (branch_id) {
      const targets = await getNotifTargets(branch_id, ["owner", "maintainer", "manager", "admin_kasir"]);
      if (targets.length > 0) {
        const isHandedOver = next === "diserahkan";
        const title = isHandedOver ? `🚘 Unit Diserahkan: ${order_number}` : `📦 Siap Diambil: ${order_number}`;
        const body = isHandedOver
          ? `Kendaraan ${license_plate} telah diserahkan kepada pelanggan.`
          : `Kendaraan ${license_plate} siap diambil pelanggan.`;
        const db = adminClient();
        await db.from("notifications").insert(
          targets.map((pid) => ({
            recipient_id: pid,
            title,
            body,
            category: "order",
            is_read: false,
            payload: { order_id: orderId, order_number, type: `order_${next}` },
          })),
        );
        await sendPushToProfiles({
          profileIds: targets,
          title,
          body,
          url: `/pos/orders/${orderId}`,
        });
      }
    }
  } catch (err) {
    console.error("[push] advanceHandoverAction notification failed:", err);
  }

  return { ok: true };
}

/**
 * Mulai pengerjaan order via start_order_work (dari order queue, dengan tim).
 * Mengirim notifikasi A: Order Mulai Dikerjakan ke manager + teknisi.
 */
export async function startOrderWorkAction(
  orderId: string,
  teamIds: string[],
): Promise<ActionResult> {
  const supabase = await createClient();

  const { error: rpcErr } = await supabase.rpc("start_order_work", {
    p_order_id: orderId,
    p_team_ids: teamIds,
  });

  if (rpcErr) return { ok: false, message: rpcErr.message };

  revalidatePath("/pos/orders");

  try {
    const { order_number, license_plate, branch_id } = await getOrderInfo(orderId);
    if (branch_id) {
      const targets = await getNotifTargets(branch_id, [
        "owner",
        "maintainer",
        "manager",
        "admin_kasir",
        "finance",
      ]);
      if (targets.length > 0) {
        const title = "🔧 Order Mulai Dikerjakan";
        const body = `Order ${order_number} - ${license_plate} mulai dikerjakan.`;
        const db = adminClient();
        await db.from("notifications").insert(
          targets.map((pid) => ({
            recipient_id: pid,
            title,
            body,
            category: "order",
            is_read: false,
            payload: { order_id: orderId, order_number, type: "order_in_progress" },
          })),
        );
        await sendPushToProfiles({
          profileIds: targets,
          title,
          body,
          url: `/pos/orders/${orderId}`,
        });
      }
    }
  } catch (err) {
    console.error("[push] startOrderWorkAction notification failed:", err);
  }

  return { ok: true };
}

/**
 * Settle payment untuk order (mengubah payment_state ke paid + status ke selesai).
 * Mengirim notifikasi C: Order Selesai & Dibayar.
 */
export async function settleOrderPaymentAction(
  orderId: string,
  paymentMethod: "cash" | "qris" | "bank_transfer",
  paidAmount: number,
): Promise<ActionResult> {
  const supabase = await createClient();

  const { error: rpcErr } = await supabase.rpc("settle_order_payment", {
    p_order_id: orderId,
    p_paid_amount: paidAmount,
    p_payment_method: paymentMethod,
  });

  if (rpcErr) return { ok: false, message: rpcErr.message };

  revalidatePath("/pos/orders");
  revalidatePath(`/pos/orders/${orderId}`);

  try {
    const { order_number, license_plate, branch_id } = await getOrderInfo(orderId);
    if (branch_id) {
      const targets = await getNotifTargets(branch_id, [
        "owner",
        "manager",
        "admin_kasir",
        "finance",
      ]);
      if (targets.length > 0) {
        await sendPushToProfiles({
          profileIds: targets,
          title: "💰 Order Selesai & Dibayar",
          body: `Order ${order_number} - ${license_plate} selesai. Pembayaran berhasil.`,
          url: `/pos/orders/${orderId}`,
        });
      }
    }
  } catch (err) {
    console.error("[push] settleOrderPaymentAction notification failed:", err);
  }

  return { ok: true };
}

/**
 * Kirim push saat pembayaran DP / Pelunasan dicatat di Kas.
 */
export async function notifyOrderPaymentAction(
  orderId: string,
  paymentType: "dp" | "pelunasan" | "full",
  amount: number,
  paymentMethod: string,
): Promise<void> {
  try {
    const { order_number, license_plate, branch_id } = await getOrderInfo(orderId);
    if (!branch_id) return;

    const targets = await getNotifTargets(branch_id, [
      "owner",
      "maintainer",
      "manager",
      "admin_kasir",
      "finance",
    ]);
    if (targets.length === 0) return;

    const label = paymentType === "dp" ? "DP" : paymentType === "pelunasan" ? "Pelunasan" : "Pembayaran Lunas";
    const nominal = new Intl.NumberFormat("id-ID").format(amount);
    const title = `💰 ${label} Diterima`;
    const body = `Order ${order_number} (${license_plate}) menerima ${label} Rp ${nominal} via ${paymentMethod.toUpperCase()}.`;
    const db = adminClient();
    await db.from("notifications").insert(
      targets.map((pid) => ({
        recipient_id: pid,
        title,
        body,
        category: "cash",
        is_read: false,
        payload: { order_id: orderId, order_number, type: `payment_${paymentType}` },
      })),
    );
    await sendPushToProfiles({
      profileIds: targets,
      title,
      body,
      url: `/invoice/${orderId}`,
    });
  } catch (err) {
    console.error("[push] notifyOrderPaymentAction failed:", err);
  }
}

/**
 * Batalkan order.
 */
export async function cancelOrderAction(
  orderId: string,
  reason: string,
): Promise<ActionResult> {
  const supabase = await createClient();

  const { error: rpcErr } = await supabase.rpc("cancel_order", {
    p_order_id: orderId,
    p_reason: reason,
  });

  if (rpcErr) return { ok: false, message: rpcErr.message };

  revalidatePath("/pos/orders");

  try {
    const { order_number, license_plate, branch_id } = await getOrderInfo(orderId);
    if (branch_id) {
      const targets = await getNotifTargets(branch_id, ["owner", "manager", "admin_kasir"]);
      if (targets.length > 0) {
        await sendPushToProfiles({
          profileIds: targets,
          title: `❌ Order Dibatalkan: ${order_number}`,
          body: `Order ${order_number} (${license_plate}) dibatalkan. Alasan: ${reason || "-"}.`,
          url: "/pos/orders",
        });
      }
    }
  } catch (err) {
    console.error("[push] cancelOrderAction failed:", err);
  }

  return { ok: true };
}

export type EditableOrderItemInput = {
  service_id?: string | null;
  is_custom?: boolean;
  name: string;
  price: number;
  custom_price?: number;
  qty: number;
  note?: string;
};

export async function updateOrderItemsAction(
  orderId: string,
  items: EditableOrderItemInput[],
): Promise<ActionResult> {
  const supabase = await createClient();

  const { error: rpcErr } = await (supabase as any).rpc("update_order_items", {
    p_order_id: orderId,
    p_items: items,
  });

  if (rpcErr) return { ok: false, message: rpcErr.message };

  revalidatePath("/pos/orders");
  revalidatePath(`/pos/orders/${orderId}`);
  revalidatePath("/invoice");
  revalidatePath(`/invoice/${orderId}`);
  revalidatePath("/kas");

  return { ok: true };
}

export async function advanceOrderWorkflowStepAction(
  orderId: string,
  targetIndex?: number,
): Promise<{ ok: true; status?: string; stepLabel?: string; warrantyCode?: string | null } | { ok: false; message: string }> {
  const supabase = await createClient();
  const { data, error: rpcErr } = await (supabase as any).rpc("advance_order_workflow_step", {
    p_order_id: orderId,
    p_target_index: typeof targetIndex === "number" ? targetIndex : null,
  });

  if (rpcErr) return { ok: false, message: rpcErr.message };

  revalidatePath("/pos/orders");
  revalidatePath(`/pos/orders/${orderId}`);
  revalidatePath("/garansi");
  revalidatePath("/dashboard");

  const payload = (data && typeof data === "object" ? data : {}) as {
    status?: string;
    step_label?: string;
    warranty_code?: string | null;
  };
  return {
    ok: true,
    status: payload.status,
    stepLabel: payload.step_label,
    warrantyCode: payload.warranty_code ?? null,
  };
}

export async function updateOrderDetailsAction(input: {
  orderId: string;
  customerName: string;
  customerPhone: string;
  vehicleModel: string;
  licensePlate: string;
  vehicleSize: string;
  orderNotes: string;
  repriceItems?: boolean;
}): Promise<ActionResult> {
  const supabase = await createClient();
  const { error: rpcErr } = await (supabase as any).rpc("update_order_details", {
    p_order_id: input.orderId,
    p_customer_name: input.customerName,
    p_customer_phone: input.customerPhone,
    p_vehicle_model: input.vehicleModel,
    p_license_plate: input.licensePlate,
    p_vehicle_size: input.vehicleSize,
    p_order_notes: input.orderNotes,
    p_reprice_items: Boolean(input.repriceItems),
  });

  if (rpcErr) return { ok: false, message: rpcErr.message };

  revalidatePath("/pos/orders");
  revalidatePath(`/pos/orders/${input.orderId}`);
  revalidatePath(`/invoice/${input.orderId}`);
  revalidatePath("/garansi");
  revalidatePath("/laporan");

  return { ok: true };
}
