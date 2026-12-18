import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import type { Database } from "@/lib/supabase/database.types";
import { adminClient } from "@/lib/supabase/admin";
import { logAuthAttempt, reportSystemError } from "@/lib/system-alerts";

export async function POST(request: NextRequest) {
  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip") ||
    "unknown";
  const userAgent = request.headers.get("user-agent") || "";

  try {
    const body = (await request.json().catch(() => null)) as {
      email?: string;
      password?: string;
    } | null;

    const email = (body?.email ?? "").trim();
    const password = body?.password ?? "";

    if (!email || !password) {
      await logAuthAttempt({
        success: false,
        email: email || "(kosong)",
        reason: "Email atau password kosong",
        ip,
        userAgent,
      });
      return NextResponse.json(
        { error: "Email dan password wajib diisi." },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const pendingCookies: {
      name: string;
      value: string;
      options?: Record<string, unknown>;
    }[] = [];

    const supabase = createServerClient<Database>(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        cookies: {
          getAll() {
            return request.cookies.getAll();
          },
          setAll(cookiesToSet) {
            pendingCookies.push(...cookiesToSet);
          },
        },
      },
    );

    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });

    if (error || !data.session) {
      const rawReason = error?.message || "Gagal masuk ke akun";
      const msg = rawReason.toLowerCase().includes("invalid login")
        ? "Email atau kata sandi salah."
        : rawReason;

      await logAuthAttempt({
        success: false,
        email,
        reason: rawReason,
        ip,
        userAgent,
      });

      return NextResponse.json(
        { error: msg },
        { status: 401, headers: { "Cache-Control": "no-store" } },
      );
    }

    const admin = adminClient();
    const { data: prof } = await admin
      .from("profiles")
      .select("id")
      .eq("auth_id", data.user.id)
      .maybeSingle();

    await logAuthAttempt({
      success: true,
      email,
      profileId: prof?.id ?? null,
      ip,
      userAgent,
    });

    const response = NextResponse.json(
      { ok: true },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );

    for (const cookie of pendingCookies) {
      response.cookies.set(
        cookie.name,
        cookie.value,
        cookie.options as Parameters<typeof response.cookies.set>[2],
      );
    }

    return response;
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : "Terjadi kesalahan server.";
    await reportSystemError({
      source: "api/auth/login",
      message: errMsg,
      stack: err instanceof Error ? err.stack : null,
      path: "/api/auth/login",
    });
    return NextResponse.json(
      { error: errMsg },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
