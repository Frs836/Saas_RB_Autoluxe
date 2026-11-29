import { NextRequest, NextResponse } from "next/server";
import { runUrgentAlertEngine } from "@/lib/notifications/urgent-alert-engine";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  // Verifikasi otorisasi: cron secret atau dipanggil dari server internal
  const auth = req.headers.get("authorization");
  const urlSecret = req.nextUrl.searchParams.get("secret");

  const validSecret = process.env.CRON_SECRET;
  const isAuthorized =
    !validSecret ||
    auth === `Bearer ${validSecret}` ||
    urlSecret === validSecret;

  if (!isAuthorized) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const result = await runUrgentAlertEngine();
    return NextResponse.json(result);
  } catch (err: any) {
    console.error("[api/cron/urgent-alerts] Execution failed:", err);
    return NextResponse.json({ error: err?.message || "Server error" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  return GET(req);
}
