/**
 * Test endpoint: kirim push & in-app notification ke user yang sedang login.
 * Membantu verifikasi apakah notifikasi PWA/APK dan lonceng in-app sudah aktif di perangkat.
 */
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { adminClient } from "@/lib/supabase/admin";
import { sendPushToProfiles } from "@/lib/push";

export async function POST(req: NextRequest) {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const db = adminClient();
    const { data: profile } = await db
      .from("profiles")
      .select("id, full_name")
      .eq("auth_id", user.id)
      .maybeSingle();

    if (!profile) return NextResponse.json({ error: "Profile not found" }, { status: 404 });

    const waktuStr = new Date().toLocaleTimeString("id-ID", { timeZone: "Asia/Jakarta" }) + " WIB";
    const title = "🔔 Uji Coba Notifikasi RB AUTOLUXE";
    const body = `Halo ${profile.full_name}, notifikasi perangkat & sistem internal Anda berfungsi normal (${waktuStr}).`;

    // 1. Masukkan ke tabel notifications (in-app notification)
    await db.from("notifications").insert({
      recipient_id: profile.id,
      title,
      body,
      category: "urgent",
      is_read: false,
      payload: { type: "test_notification", timestamp: new Date().toISOString() },
    });

    // 2. Kirim Web Push ke perangkat
    await sendPushToProfiles({
      profileIds: [profile.id],
      title,
      body,
      url: "/notifikasi",
    });

    return NextResponse.json({ ok: true, message: "Notifikasi uji coba berhasil dikirim" });
  } catch (err: any) {
    console.error("[push/test] Error:", err);
    return NextResponse.json({ error: err?.message || "Server error" }, { status: 500 });
  }
}

export async function GET(req: NextRequest) {
  return POST(req);
}
