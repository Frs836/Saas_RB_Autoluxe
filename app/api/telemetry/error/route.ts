import { NextResponse, type NextRequest } from "next/server";
import { getSessionProfile } from "@/lib/rbac-guard";
import { reportSystemError } from "@/lib/system-alerts";

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json().catch(() => null)) as {
      source?: string;
      message?: string;
      stack?: string;
      path?: string;
      metadata?: Record<string, unknown>;
    } | null;

    const message = (body?.message ?? "").trim();
    if (!message) {
      return NextResponse.json({ ok: false }, { status: 400 });
    }

    const session = await getSessionProfile().catch(() => null);

    await reportSystemError({
      source: body?.source || "client",
      message,
      stack: body?.stack ?? null,
      path: body?.path ?? null,
      actorId: session?.id ?? null,
      actorName: session?.fullName ?? null,
      actorRole: session?.role ?? null,
      metadata: body?.metadata,
    });

    return NextResponse.json({ ok: true }, { status: 200 });
  } catch {
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
