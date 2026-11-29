"use server";

import { runUrgentAlertEngine } from "@/lib/notifications/urgent-alert-engine";
import { getSessionProfile } from "@/lib/rbac-guard";

let lastRunTimestamp = 0;
const THROTTLE_MS = 5 * 60 * 1000; // Minimal interval 5 menit agar tidak berlebihan

export async function triggerUrgentAlertsAction() {
  const profile = await getSessionProfile();
  if (!profile) return { ok: false, error: "Unauthorized" };

  const now = Date.now();
  if (now - lastRunTimestamp < THROTTLE_MS) {
    return { ok: true, throttled: true };
  }

  try {
    lastRunTimestamp = now;
    const res = await runUrgentAlertEngine();
    return res;
  } catch (err: any) {
    console.error("[triggerUrgentAlertsAction] Error:", err);
    return { ok: false, error: err?.message || "Failed to trigger alerts" };
  }
}
