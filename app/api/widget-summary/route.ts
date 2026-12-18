import { NextResponse } from "next/server";
import { adminClient } from "@/lib/supabase/admin";
import { wibNow } from "@/lib/attendance";

export const dynamic = "force-dynamic";

function wibDateIsoOffset(daysOffset: number): string {
  const dt = new Date(Date.now() + daysOffset * 86_400_000);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(dt);
}

const STATUS_LABELS: Record<string, string> = {
  queued: "Antre",
  in_progress: "Dikerjakan",
  qc_review: "QC",
  completed: "Selesai",
  menunggu_pembayaran: "Bayar",
  menunggu_diambil: "Siap Diambil",
};

export async function GET() {
  try {
    const admin = adminClient();
    const todayIso = wibNow().dateIso;
    const start7dIso = wibDateIsoOffset(-6);

    const [branchRes, shiftRes, orders7dRes, activeOrdersRes] = await Promise.all([
      admin
        .from("branches")
        .select("id, branch_name")
        .eq("is_active", true)
        .order("created_at", { ascending: true })
        .limit(1)
        .maybeSingle(),
      admin
        .from("shift_handoffs")
        .select("id")
        .eq("status", "open")
        .limit(1)
        .maybeSingle(),
      admin
        .from("orders")
        .select("created_at, total_price")
        .gte("created_at", `${start7dIso}T00:00:00+07:00`)
        .neq("status", "cancelled"),
      admin
        .from("orders")
        .select("order_number, license_plate, vehicle_model, status, created_at")
        .in("status", [
          "queued",
          "in_progress",
          "qc_review",
          "completed",
          "menunggu_pembayaran",
          "menunggu_diambil",
        ])
        .order("created_at", { ascending: false })
        .limit(50),
    ]);

    const dayTotals = new Map<string, number>();
    for (let i = -6; i <= 0; i++) {
      dayTotals.set(wibDateIsoOffset(i), 0);
    }

    let todayOmset = 0;
    let todayOrders = 0;
    for (const o of orders7dRes.data ?? []) {
      const key = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Jakarta",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date(o.created_at as string));
      const price = Number(o.total_price ?? 0);
      if (dayTotals.has(key)) {
        dayTotals.set(key, (dayTotals.get(key) ?? 0) + price);
      }
      if (key === todayIso) {
        todayOmset += price;
        todayOrders += 1;
      }
    }

    const active = activeOrdersRes.data ?? [];
    const queuedCount = active.filter((o) => o.status === "queued").length;
    const workingCount = active.filter(
      (o) => o.status === "in_progress" || o.status === "qc_review",
    ).length;
    const readyCount = active.filter((o) =>
      ["completed", "menunggu_pembayaran", "menunggu_diambil"].includes(
        String(o.status),
      ),
    ).length;

    const topOrders = active.slice(0, 3).map((o) => ({
      orderNumber: String(o.order_number ?? ""),
      plate: String(o.license_plate || o.order_number || "-"),
      model: String(o.vehicle_model || "Kendaraan"),
      statusLabel: STATUS_LABELS[String(o.status)] ?? String(o.status),
    }));

    return NextResponse.json(
      {
        branchName: branchRes.data?.branch_name ?? "RB AUTOLUXE",
        shiftOpen: Boolean(shiftRes.data?.id),
        todayOmset,
        todayOrders,
        chart7d: Array.from(dayTotals.values()),
        queuedCount,
        workingCount,
        readyCount,
        topOrders,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed" },
      { status: 500 },
    );
  }
}
