import { adminClient } from "@/lib/supabase/admin";
import { sendPushToProfiles } from "@/lib/push";

export async function getMaintainerProfileIds(): Promise<string[]> {
  const db = adminClient();
  const { data } = await db
    .from("profiles")
    .select("id")
    .eq("role", "maintainer")
    .eq("is_active", true);
  return (data ?? []).map((p) => p.id as string).filter(Boolean);
}

export async function notifyMaintainers(params: {
  title: string;
  body: string;
  category?: string;
  url?: string;
  payload?: Record<string, unknown>;
}) {
  try {
    const ids = await getMaintainerProfileIds();
    if (ids.length === 0) return;

    const db = adminClient();
    await db.from("notifications").insert(
      ids.map((recipientId) => ({
        recipient_id: recipientId,
        title: params.title,
        body: params.body,
        category: params.category ?? "system",
        payload: {
          url: params.url ?? "/laporan/aktivitas",
          ...(params.payload ?? {}),
        },
      })),
    );

    await sendPushToProfiles({
      profileIds: ids,
      title: params.title,
      body: params.body,
      url: params.url ?? "/laporan/aktivitas",
    }).catch((err) => {
      console.error("[notifyMaintainers] push failed:", err);
    });
  } catch (err) {
    console.error("[notifyMaintainers] failed:", err);
  }
}

export async function logAuthAttempt(params: {
  success: boolean;
  email: string;
  profileId?: string | null;
  reason?: string | null;
  ip?: string | null;
  userAgent?: string | null;
}) {
  const db = adminClient();
  const cleanEmail = params.email.trim().toLowerCase() || "-";
  const ipStr = params.ip || "unknown";
  const uaStr = (params.userAgent || "").slice(0, 180);

  try {
    await db.from("activity_logs").insert({
      actor_id: params.profileId ?? null,
      action: params.success ? "auth.login_success" : "auth.login_failed",
      entity: "auth",
      entity_id: params.profileId ?? null,
      metadata: {
        email: cleanEmail,
        success: params.success,
        reason: params.reason ?? null,
        ip: ipStr,
        user_agent: uaStr,
      },
    } as any);
  } catch (err) {
    console.error("[logAuthAttempt] insert failed:", err);
  }

  await notifyMaintainers({
    title: params.success ? `Login Berhasil: ${cleanEmail}` : `Login Gagal: ${cleanEmail}`,
    body: params.success
      ? `Akun ${cleanEmail} berhasil login • IP ${ipStr}`
      : `Percobaan login gagal (${params.reason || "Kredensial salah"}) • IP ${ipStr}`,
    category: "auth",
    url: "/laporan/aktivitas",
    payload: {
      email: cleanEmail,
      success: params.success,
      reason: params.reason ?? null,
      ip: ipStr,
    },
  });
}

export async function reportSystemError(params: {
  source: string;
  message: string;
  stack?: string | null;
  path?: string | null;
  actorId?: string | null;
  actorName?: string | null;
  actorRole?: string | null;
  metadata?: Record<string, unknown>;
}) {
  const db = adminClient();
  const shortMsg = params.message.slice(0, 300);

  try {
    await db.from("activity_logs").insert({
      actor_id: params.actorId ?? null,
      action: "system.error",
      entity: "system",
      entity_id: null,
      metadata: {
        source: params.source,
        message: shortMsg,
        path: params.path ?? null,
        actor_name: params.actorName ?? null,
        actor_role: params.actorRole ?? null,
        stack: params.stack ? params.stack.slice(0, 800) : null,
        ...(params.metadata ?? {}),
      },
    } as any);
  } catch (err) {
    console.error("[reportSystemError] insert failed:", err);
  }

  const who = params.actorName ? `${params.actorName} (${params.actorRole ?? "-"})` : "Sistem / Pengunjung";
  await notifyMaintainers({
    title: `Error Sistem [${params.source}]`,
    body: `${who} di ${params.path || "-"}: ${shortMsg}`,
    category: "system_error",
    url: "/laporan/aktivitas",
    payload: {
      source: params.source,
      path: params.path ?? null,
      message: shortMsg,
    },
  });
}
