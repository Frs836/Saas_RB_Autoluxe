/**
 * Server-side helper untuk kirim push notification ke profil tertentu.
 * Direct webpush — no HTTP self-call.
 */
import crypto from "crypto";
import * as webpush from "web-push";
import { adminClient } from "@/lib/supabase/admin";
import type { Role } from "@/lib/rbac";

type PushPayload = {
  profileIds: string[];
  title: string;
  body: string;
  url?: string;
  icon?: string;
};

/** Inisialisasi VAPID hanya saat dipanggil (runtime, bukan build time). */
function getWebpush() {
  const email = process.env.VAPID_EMAIL!;
  const subject = email.startsWith("mailto:") ? email : `mailto:${email}`;
  webpush.setVapidDetails(
    subject,
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY!,
    process.env.VAPID_PRIVATE_KEY!,
  );
  return webpush;
}

type ServiceAccount = {
  project_id: string;
  client_email: string;
  private_key: string;
};

async function getFirebaseAccessToken(sa: ServiceAccount): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const claim = Buffer.from(
    JSON.stringify({
      iss: sa.client_email,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    }),
  ).toString("base64url");

  const signInput = `${header}.${claim}`;
  const signature = crypto
    .createSign("RSA-SHA256")
    .update(signInput)
    .sign(sa.private_key, "base64url");

  const jwt = `${signInput}.${signature}`;
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt,
    }),
  });

  if (!res.ok) {
    throw new Error(`OAuth2 token error: ${res.status} ${await res.text()}`);
  }
  const data = (await res.json()) as { access_token: string };
  return data.access_token;
}

async function sendFcmBatch(
  fcmSubs: { id: string; endpoint: string }[],
  title: string,
  body: string,
  url: string,
): Promise<string[]> {
  const rawJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!rawJson) {
    console.warn("[push] FIREBASE_SERVICE_ACCOUNT_JSON belum diset — FCM APK push dilewati.");
    return [];
  }

  let sa: ServiceAccount;
  try {
    sa = JSON.parse(rawJson) as ServiceAccount;
  } catch {
    console.error("[push] Format FIREBASE_SERVICE_ACCOUNT_JSON tidak valid.");
    return [];
  }

  const accessToken = await getFirebaseAccessToken(sa);
  const expiredIds: string[] = [];

  await Promise.allSettled(
    fcmSubs.map(async (sub) => {
      const token = sub.endpoint.replace(/^fcm:\/\//, "");
      const res = await fetch(
        `https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            message: {
              token,
              notification: { title, body },
              data: { url },
              android: {
                priority: "HIGH",
                notification: {
                  channel_id: "rba_urgent_alerts",
                  sound: "default",
                },
              },
            },
          }),
        },
      );

      if (!res.ok) {
        const errText = await res.text();
        if (res.status === 404 || errText.includes("UNREGISTERED")) {
          expiredIds.push(sub.id);
        } else {
          console.error("[push] FCM send failed:", res.status, errText);
        }
      }
    }),
  );

  return expiredIds;
}

export async function sendPushToProfiles({
  profileIds,
  title,
  body,
  url,
  icon,
}: PushPayload): Promise<void> {
  if (!profileIds.length) return;

  const db = adminClient();
  const { data: subs } = await db
    .from("push_subscriptions")
    .select("id, endpoint, p256dh, auth")
    .in("profile_id", profileIds);

  if (!subs || subs.length === 0) return;

  const webSubs = subs.filter((s) => !s.endpoint.startsWith("fcm://"));
  const fcmSubs = subs.filter((s) => s.endpoint.startsWith("fcm://"));

  const expiredIds: string[] = [];

  if (webSubs.length > 0 && process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY && process.env.VAPID_EMAIL) {
    const wp = getWebpush();
    const payload = JSON.stringify({
      title,
      body,
      url: url ?? "/dashboard",
      icon: icon ?? "/rb-logo-new.png",
      badge: "/rb-logo-new.png",
      timestamp: Date.now(),
    });

    await Promise.allSettled(
      webSubs.map(async (sub) => {
        try {
          await wp.sendNotification(
            { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
            payload,
            { TTL: 86400 },
          );
        } catch (err: unknown) {
          const status = (err as { statusCode?: number }).statusCode;
          if (status === 410) {
            expiredIds.push(sub.id);
          } else {
            console.error("[push] sendNotification failed for", sub.endpoint, err);
          }
        }
      }),
    );
  }

  if (fcmSubs.length > 0) {
    try {
      const fcmExpired = await sendFcmBatch(fcmSubs, title, body, url ?? "/dashboard");
      expiredIds.push(...fcmExpired);
    } catch (err) {
      console.error("[push] FCM batch failed:", err);
    }
  }

  // Auto-cleanup expired subscriptions
  if (expiredIds.length > 0) {
    const { error } = await db
      .from("push_subscriptions")
      .delete()
      .in("id", expiredIds);
    if (error) {
      console.error("[push] Failed to delete expired subscriptions:", error);
    }
  }
}

/**
 * Ambil profile_id semua staf yang perlu dapat notifikasi per cabang.
 * Menyertakan owner/maintainer lintas cabang (branch_id IS NULL) jika role diminta.
 */
export async function getNotifTargets(branchId: string, roles: Role[]): Promise<string[]> {
  const effectiveRoles: Role[] = roles.includes("owner") && !roles.includes("maintainer")
    ? [...roles, "maintainer"]
    : roles;

  const db = adminClient();
  const { data: branchStaff } = await db
    .from("profiles")
    .select("id")
    .eq("branch_id", branchId)
    .eq("is_active", true)
    .in("role", effectiveRoles);

  const globalRoles = effectiveRoles.filter(
    (r) => r === "owner" || r === "maintainer" || r === "manager" || r === "finance",
  );
  let globalIds: string[] = [];
  if (globalRoles.length > 0) {
    const { data: globalStaff } = await db
      .from("profiles")
      .select("id")
      .is("branch_id", null)
      .eq("is_active", true)
      .in("role", globalRoles);
    globalIds = (globalStaff ?? []).map((p) => p.id);
  }

  return Array.from(new Set([...(branchStaff ?? []).map((p) => p.id), ...globalIds]));
}
