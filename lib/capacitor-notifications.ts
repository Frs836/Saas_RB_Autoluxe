"use client";

import { Capacitor } from "@capacitor/core";
import { LocalNotifications } from "@capacitor/local-notifications";
import { PushNotifications } from "@capacitor/push-notifications";

export const ANDROID_CHANNEL_ID = "rba_urgent_alerts";

export function isCapacitorNative(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export async function ensureAndroidNotificationChannel(): Promise<void> {
  if (!isCapacitorNative()) return;
  try {
    await LocalNotifications.createChannel({
      id: ANDROID_CHANNEL_ID,
      name: "Peringatan Urgent RB Autoluxe",
      description: "Notifikasi jam tutup, deadline order, perawatan & operasional",
      importance: 5,
      visibility: 1,
      sound: "default",
      vibration: true,
    });
  } catch {
    // Channel sudah ada atau tidak didukung
  }
}

export async function checkNativeNotificationPermission(): Promise<"granted" | "denied" | "prompt"> {
  if (!isCapacitorNative()) return "prompt";
  try {
    const res = await LocalNotifications.checkPermissions();
    if (res.display === "granted") return "granted";
    if (res.display === "denied") return "denied";
    return "prompt";
  } catch {
    return "prompt";
  }
}

export async function requestAndRegisterNativeNotifications(): Promise<{
  granted: boolean;
  fcmToken?: string;
}> {
  if (!isCapacitorNative()) return { granted: false };

  await ensureAndroidNotificationChannel();

  const localPerm = await LocalNotifications.requestPermissions();
  const granted = localPerm.display === "granted";
  if (!granted) {
    return { granted: false };
  }

  // Coba registrasi FCM jika google-services.json tersedia di APK
  let fcmToken: string | undefined;
  try {
    const pushPerm = await PushNotifications.requestPermissions();
    if (pushPerm.receive === "granted") {
      fcmToken = await new Promise<string | undefined>((resolve) => {
        const timeout = setTimeout(() => resolve(undefined), 3500);
        void PushNotifications.addListener("registration", (token) => {
          clearTimeout(timeout);
          resolve(token.value);
        });
        void PushNotifications.addListener("registrationError", () => {
          clearTimeout(timeout);
          resolve(undefined);
        });
        void PushNotifications.register();
      });
    }
  } catch {
    // google-services.json belum terpasang — fallback ke LocalNotifications + Realtime
  }

  return { granted: true, fcmToken };
}

export async function showNativeLocalNotification(
  title: string,
  body: string,
  url = "/notifikasi",
): Promise<void> {
  if (!isCapacitorNative()) return;
  try {
    await ensureAndroidNotificationChannel();
    await LocalNotifications.schedule({
      notifications: [
        {
          id: Math.floor(Date.now() % 2147483000),
          title,
          body,
          channelId: ANDROID_CHANNEL_ID,
          extra: { url },
          smallIcon: "ic_stat_icon_config_sample",
        },
      ],
    });
  } catch (err) {
    console.error("[CapacitorLocalNotif] schedule failed:", err);
  }
}

export function registerNativeNotificationTapListeners(
  onNavigate: (url: string) => void,
): () => void {
  if (!isCapacitorNative()) return () => {};

  const handles: Array<{ remove: () => Promise<void> }> = [];
  let active = true;

  void LocalNotifications.addListener("localNotificationActionPerformed", (action) => {
    const url = action.notification?.extra?.url;
    if (typeof url === "string" && url.startsWith("/")) {
      onNavigate(url);
    }
  })
    .then((h) => {
      if (active) handles.push(h);
      else void h.remove();
    })
    .catch(() => {});

  void PushNotifications.addListener("pushNotificationActionPerformed", (action) => {
    const url = action.notification?.data?.url;
    if (typeof url === "string" && url.startsWith("/")) {
      onNavigate(url);
    }
  })
    .then((h) => {
      if (active) handles.push(h);
      else void h.remove();
    })
    .catch(() => {});

  return () => {
    active = false;
    for (const h of handles) {
      void h.remove().catch(() => {});
    }
  };
}
