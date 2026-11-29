/**
 * Urgent Alert Engine - RB AUTOLUXE
 * 
 * Bertanggung jawab mengevaluasi dan mengirimkan notifikasi otomatis berbasis waktu:
 * 1. Peringatan Menjelang Jam Tutup Workshop (Closing Alert)
 * 2. Peringatan Deadline Order Menipis (Sisa 1 Hari / Tertunda)
 * 3. Pengingat Jadwal Perawatan Berkala Coating (6 & 12 Bulan)
 * 
 * Menjamin dual-delivery:
 * - Insert ke tabel `public.notifications` (Lonceng & In-app list)
 * - Push via Web Push API ke perangkat staf (`sendPushToProfiles`)
 */

import { adminClient } from "@/lib/supabase/admin";
import { sendPushToProfiles, getNotifTargets } from "@/lib/push";
import { formatDateWib } from "@/lib/format";

export type UrgentAlertResult = {
  ok: boolean;
  closingAlertsSent: number;
  orderDeadlineAlertsSent: number;
  maintenanceRemindersSent: number;
  totalNotifs: number;
  timestamp: string;
};

export async function runUrgentAlertEngine(): Promise<UrgentAlertResult> {
  const db = adminClient();
  const now = new Date();
  
  // Waktu WIB (UTC+7)
  const wibOffset = 7 * 60; // minutes
  const wibNow = new Date(now.getTime() + wibOffset * 60000);
  const todayStr = wibNow.toISOString().slice(0, 10); // "YYYY-MM-DD"
  const currentHHMM = wibNow.toISOString().slice(11, 16); // "HH:MM"
  const [currH, currM] = currentHHMM.split(":").map(Number);
  const currMinutes = currH * 60 + currM;

  let closingAlertsSent = 0;
  let orderDeadlineAlertsSent = 0;
  let maintenanceRemindersSent = 0;

  // =========================================================================
  // 1. EVALUASI JAM TUTUP OPERASIONAL WORKSHOP
  // =========================================================================
  try {
    const { data: branches } = await db
      .from("branches")
      .select("id, branch_name, operating_open_time, operating_close_time")
      .eq("is_active", true);

    if (branches && branches.length > 0) {
      for (const branch of branches) {
        const closeTime = (branch.operating_close_time as string)?.slice(0, 5) ?? "21:00";
        const [closeH, closeM] = closeTime.split(":").map(Number);
        const closeMinutes = closeH * 60 + closeM;
        const diffMinutes = closeMinutes - currMinutes;

        // Picu jika waktu sekarang berada di rentang 60 menit hingga 5 menit sebelum tutup
        if (diffMinutes > 0 && diffMinutes <= 60) {
          // Cek apakah notifikasi jam tutup cabang ini sudah pernah dikirim hari ini
          const { data: existing } = await db
            .from("notifications")
            .select("id")
            .eq("category", "closing")
            .gte("created_at", `${todayStr}T00:00:00+07:00`)
            .filter("payload->>branch_id", "eq", branch.id)
            .limit(1);

          if (!existing || existing.length === 0) {
            // Ambil seluruh staf cabang & owner
            const targetIds = await getNotifTargets(branch.id, [
              "admin_kasir",
              "kepala_karyawan",
              "karyawan",
              "manager",
              "owner",
              "finance",
              "maintainer",
            ]);

            if (targetIds.length > 0) {
              const title = `⚠️ Workshop Tutup dalam ${diffMinutes} Menit (${closeTime} WIB)`;
              const body = `Cabang ${branch.branch_name} akan segera tutup operasional pukul ${closeTime} WIB. Harap periksa mobil aktif & siapkan setoran kasir.`;

              // Simpan ke database untuk setiap recipient
              const notifRows = targetIds.map((pid) => ({
                recipient_id: pid,
                title,
                body,
                category: "closing",
                is_read: false,
                payload: {
                  branch_id: branch.id,
                  branch_name: branch.branch_name,
                  close_time: closeTime,
                  type: "closing_alert",
                },
              }));

              await db.from("notifications").insert(notifRows);

              // Push ke perangkat
              await sendPushToProfiles({
                profileIds: targetIds,
                title,
                body,
                url: "/dashboard",
              });

              closingAlertsSent += targetIds.length;
            }
          }
        }
      }
    }
  } catch (err) {
    console.error("[urgent-alert-engine] Closing alerts failed:", err);
  }

  // =========================================================================
  // 2. EVALUASI DEADLINE ORDER MENIPIS (SISA 1 HARI / LEBIH DARI 24 JAM)
  // =========================================================================
  try {
    // Ambil order yang masih aktif di antrean
    const { data: activeOrders } = await db
      .from("orders")
      .select("id, order_number, branch_id, customer_name, vehicle_model, license_plate, service_package, status, created_at")
      .in("status", ["queued", "in_progress", "qc_review", "menunggu_pembayaran", "menunggu_diambil"])
      .order("created_at", { ascending: true })
      .limit(30);

    if (activeOrders && activeOrders.length > 0) {
      for (const order of activeOrders) {
        const orderCreated = new Date(order.created_at);
        const ageHours = (now.getTime() - orderCreated.getTime()) / (1000 * 60 * 60);

        // Jika pengerjaan order sudah berlangsung > 20 jam (mendekati 24 jam / sisa 1 hari dari target)
        if (ageHours >= 20) {
          // Cek apakah sudah pernah diperingatkan dalam 24 jam terakhir
          const yesterdayIso = new Date(now.getTime() - 24 * 60 * 60000).toISOString();
          const { data: existing } = await db
            .from("notifications")
            .select("id")
            .eq("category", "urgent")
            .gte("created_at", yesterdayIso)
            .filter("payload->>order_id", "eq", order.id)
            .limit(1);

          if (!existing || existing.length === 0) {
            // Target: Kasir, Kepala Karyawan, Owner, Maintainer
            const targetIds = await getNotifTargets(order.branch_id, [
              "admin_kasir",
              "kepala_karyawan",
              "owner",
              "maintainer",
            ]);

            if (targetIds.length > 0) {
              const durasiHari = Math.floor(ageHours / 24);
              const title = `🚨 Deadline Order: ${order.order_number}`;
              const body = `Unit ${order.vehicle_model} (${order.license_plate}) - Paket ${order.service_package} sudah ${durasiHari >= 1 ? `${durasiHari} hari ` : ""}${Math.floor(ageHours % 24)} jam di antrean. Segera selesaikan pengerjaan & QC!`;

              const notifRows = targetIds.map((pid) => ({
                recipient_id: pid,
                title,
                body,
                category: "urgent",
                is_read: false,
                payload: {
                  order_id: order.id,
                  order_number: order.order_number,
                  branch_id: order.branch_id,
                  type: "order_deadline_approaching",
                },
              }));

              await db.from("notifications").insert(notifRows);

              await sendPushToProfiles({
                profileIds: targetIds,
                title,
                body,
                url: `/orders/${order.id}`,
              });

              orderDeadlineAlertsSent += targetIds.length;
            }
          }
        }
      }
    }
  } catch (err) {
    console.error("[urgent-alert-engine] Order deadline alerts failed:", err);
  }

  // =========================================================================
  // 3. EVALUASI JADWAL PERAWATAN BERKALA COATING (6 BULAN & 12 BULAN)
  // =========================================================================
  try {
    // 7 hari ke depan
    const sevenDaysLater = new Date(now.getTime() + 7 * 24 * 60 * 60000).toISOString().slice(0, 10);

    const { data: dueSchedules } = await (db as any)
      .from("maintenance_schedules")
      .select(`
        id,
        order_id,
        schedule_type,
        due_date,
        status,
        orders (
          id,
          order_number,
          branch_id,
          customer_name,
          customer_phone,
          vehicle_model,
          license_plate
        )
      `)
      .eq("status", "pending")
      .lte("due_date", sevenDaysLater)
      .limit(20);

    if (dueSchedules && dueSchedules.length > 0) {
      for (const schedule of (dueSchedules as any[])) {
        const orderData = Array.isArray(schedule.orders) ? schedule.orders[0] : schedule.orders;
        if (!orderData) continue;

        // Cek apakah sudah pernah diperingatkan dalam 5 hari terakhir
        const fiveDaysAgoIso = new Date(now.getTime() - 5 * 24 * 60 * 60000).toISOString();
        const { data: existing } = await db
          .from("notifications")
          .select("id")
          .eq("category", "maintenance")
          .gte("created_at", fiveDaysAgoIso)
          .filter("payload->>schedule_id", "eq", schedule.id)
          .limit(1);

        if (!existing || existing.length === 0) {
          const targetIds = await getNotifTargets(orderData.branch_id, [
            "admin_kasir",
            "owner",
            "maintainer",
          ]);

          if (targetIds.length > 0) {
            const tipeLabel = schedule.schedule_type === "6_month" ? "Bulan ke-6" : "Bulan ke-12 (1 Thn)";
            const title = `🗓️ Perawatan Berkala: ${orderData.license_plate}`;
            const body = `Kendaraan ${orderData.vehicle_model} milik ${orderData.customer_name || "Pelanggan"} jatuh tempo perawatan ${tipeLabel} pada ${formatDateWib(schedule.due_date)}. Segera follow-up WhatsApp.`;

            const notifRows = targetIds.map((pid) => ({
              recipient_id: pid,
              title,
              body,
              category: "maintenance",
              is_read: false,
              payload: {
                schedule_id: schedule.id,
                order_id: orderData.id,
                order_number: orderData.order_number,
                branch_id: orderData.branch_id,
                customer_phone: orderData.customer_phone,
                type: "maintenance_due_reminder",
              },
            }));

            await db.from("notifications").insert(notifRows);

            await sendPushToProfiles({
              profileIds: targetIds,
              title,
              body,
              url: `/invoice/${orderData.id}`,
            });

            maintenanceRemindersSent += targetIds.length;
          }
        }
      }
    }
  } catch (err) {
    console.error("[urgent-alert-engine] Maintenance reminders failed:", err);
  }

  const totalNotifs = closingAlertsSent + orderDeadlineAlertsSent + maintenanceRemindersSent;

  return {
    ok: true,
    closingAlertsSent,
    orderDeadlineAlertsSent,
    maintenanceRemindersSent,
    totalNotifs,
    timestamp: now.toISOString(),
  };
}
