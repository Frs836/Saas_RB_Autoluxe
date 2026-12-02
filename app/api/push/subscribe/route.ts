import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { adminClient } from "@/lib/supabase/admin";

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      subscription?: { endpoint: string; keys: { p256dh: string; auth: string } };
      fcmToken?: string;
    };

    const endpoint = body.fcmToken
      ? `fcm://${body.fcmToken.trim()}`
      : body.subscription?.endpoint;
    const p256dh = body.fcmToken ? "fcm" : body.subscription?.keys?.p256dh ?? "";
    const auth = body.fcmToken ? "fcm" : body.subscription?.keys?.auth ?? "";

    if (!endpoint) {
      return NextResponse.json({ error: "Invalid subscription" }, { status: 400 });
    }

    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const db = adminClient();
    const { data: profile } = await db
      .from("profiles")
      .select("id")
      .eq("auth_id", user.id)
      .maybeSingle();

    if (!profile) return NextResponse.json({ error: "Profile not found" }, { status: 404 });

    // Upsert subscription via adminClient untuk menjamin idempotensi di semua browser & APK
    const { error } = await db
      .from("push_subscriptions")
      .upsert({
        profile_id: profile.id,
        endpoint,
        p256dh,
        auth,
        user_agent: req.headers.get("user-agent") ?? undefined,
        last_used_at: new Date().toISOString(),
      }, { onConflict: "profile_id,endpoint" });

    if (error) {
      console.error("[push/subscribe] Upsert failed:", error);
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ ok: true, profile_id: profile.id });
  } catch (e: any) {
    console.error("[push/subscribe] Error:", e);
    return NextResponse.json({ error: e?.message || "Server error" }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const body = (await req.json()) as { endpoint?: string; fcmToken?: string };
    const endpoint = body.fcmToken ? `fcm://${body.fcmToken.trim()}` : body.endpoint;
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const db = adminClient();
    const { data: profile } = await db
      .from("profiles")
      .select("id")
      .eq("auth_id", user.id)
      .maybeSingle();

    if (profile && endpoint) {
      await db
        .from("push_subscriptions")
        .delete()
        .eq("profile_id", profile.id)
        .eq("endpoint", endpoint);
    }

    return NextResponse.json({ ok: true });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "Server error" }, { status: 500 });
  }
}
