"use client";

import { useEffect, useState } from "react";
import { Icon } from "@/components/ui/icon";
import {
  isCapacitorNative,
  checkNativeNotificationPermission,
  requestAndRegisterNativeNotifications,
  showNativeLocalNotification,
} from "@/lib/capacitor-notifications";

type PushState = "unsupported" | "loading" | "denied" | "subscribed" | "unsubscribed";

const VAPID_PUBLIC_KEY = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || "";

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const output = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    output[i] = rawData.charCodeAt(i);
  }
  return output;
}

export function PushToggleSwitch() {
  const [state, setState] = useState<PushState>("loading");
  const [isNative, setIsNative] = useState(false);

  useEffect(() => {
    const native = isCapacitorNative();
    setIsNative(native);

    if (native) {
      void checkNativeStatus();
      return;
    }

    if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
      setState("unsupported");
      return;
    }
    void checkWebSubscription();
  }, []);

  async function checkNativeStatus() {
    const perm = await checkNativeNotificationPermission();
    if (perm === "denied") {
      setState("denied");
      return;
    }
    const optedIn = localStorage.getItem("rba_apk_notif_enabled") !== "0";
    if (perm === "granted" && optedIn) {
      setState("subscribed");
    } else {
      setState("unsubscribed");
    }
  }

  async function checkWebSubscription() {
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      const perm = Notification.permission;
      if (perm === "denied") {
        setState("denied");
        return;
      }
      setState(sub ? "subscribed" : "unsubscribed");
    } catch {
      setState("unsupported");
    }
  }

  async function subscribeNative() {
    setState("loading");
    try {
      const { granted, fcmToken } = await requestAndRegisterNativeNotifications();
      if (!granted) {
        setState("denied");
        return;
      }

      localStorage.setItem("rba_apk_notif_enabled", "1");

      if (fcmToken) {
        localStorage.setItem("rba_apk_fcm_token", fcmToken);
        await fetch("/api/push/subscribe", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fcmToken }),
        });
      }

      setState("subscribed");
    } catch (err) {
      console.error("[PushToggleSwitch] native subscribe error:", err);
      setState("unsubscribed");
    }
  }

  async function unsubscribeNative() {
    setState("loading");
    try {
      localStorage.setItem("rba_apk_notif_enabled", "0");
      const token = localStorage.getItem("rba_apk_fcm_token");
      if (token) {
        await fetch("/api/push/subscribe", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fcmToken: token }),
        });
      }
      setState("unsubscribed");
    } catch {
      setState("unsubscribed");
    }
  }

  async function subscribeWeb() {
    setState("loading");
    try {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") {
        setState("denied");
        return;
      }

      let reg = await navigator.serviceWorker.getRegistration("/sw.js");
      if (!reg) {
        reg = await navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" });
      }
      await navigator.serviceWorker.ready;

      if (!VAPID_PUBLIC_KEY) {
        console.error("[Push] NEXT_PUBLIC_VAPID_PUBLIC_KEY tidak tersedia");
        setState("unsubscribed");
        return;
      }

      const key = urlBase64ToUint8Array(VAPID_PUBLIC_KEY);
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: key.buffer as ArrayBuffer,
      });

      const subJson = sub.toJSON();
      const res = await fetch("/api/push/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subscription: {
            endpoint: subJson.endpoint,
            keys: {
              p256dh: subJson.keys?.p256dh ?? "",
              auth: subJson.keys?.auth ?? "",
            },
          },
        }),
      });

      setState(res.ok ? "subscribed" : "unsubscribed");
    } catch (e) {
      console.error("[Push] subscribe error:", e);
      setState("unsubscribed");
    }
  }

  async function unsubscribeWeb() {
    setState("loading");
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        await fetch("/api/push/subscribe", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ endpoint: sub.endpoint }),
        });
        await sub.unsubscribe();
      }
      setState("unsubscribed");
    } catch {
      setState("unsubscribed");
    }
  }

  const handleToggle = () => {
    if (isNative) {
      if (state === "subscribed") void unsubscribeNative();
      else if (state === "unsubscribed") void subscribeNative();
      return;
    }
    if (state === "subscribed") void unsubscribeWeb();
    else if (state === "unsubscribed") void subscribeWeb();
  };

  const handleTestNotification = async () => {
    try {
      if (isNative) {
        await showNativeLocalNotification(
          "🔔 Uji Coba Notifikasi RB AUTOLUXE",
          "Notifikasi Android APK aktif dan siap menerima peringatan urgent.",
          "/notifikasi",
        );
      }
      const res = await fetch("/api/push/test", { method: "POST" });
      if (res.ok) {
        alert("Notifikasi uji coba berhasil dikirim! Periksa panel notifikasi HP Anda.");
      } else {
        alert("Gagal mengirim uji coba ke server. Pastikan koneksi aktif.");
      }
    } catch {
      alert("Terjadi kesalahan koneksi.");
    }
  };

  if (state === "unsupported") {
    return (
      <div className="flex flex-col gap-2">
        <div className="bg-surface rounded-[20px] p-4 clay-card border border-white/80 flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-brand-50 text-brand-600 flex items-center justify-center shrink-0">
            <Icon name="notifications_active" className="text-[22px]" />
          </div>
          <div className="flex-1 min-w-0">
            <span className="font-body-bold text-body-bold text-text-primary block">
              Notifikasi Aplikasi (Realtime)
            </span>
            <span className="font-caption text-caption text-text-muted block">
              Browser ini tidak mendukung Web Push latar belakang. Install ke Home Screen (PWA) atau gunakan APK terbaru.
            </span>
          </div>
        </div>
        <button
          type="button"
          onClick={handleTestNotification}
          className="h-10 px-4 rounded-[12px] bg-brand-50 hover:bg-brand-100 text-brand-700 text-xs font-bold border border-brand-200 flex items-center justify-center gap-2 transition-colors"
        >
          <Icon name="send" className="text-[16px]" />
          <span>Kirim Notifikasi Uji Coba</span>
        </button>
      </div>
    );
  }

  const iconName =
    state === "loading" ? "notifications" :
    state === "denied" ? "notifications_off" :
    state === "subscribed" ? "notifications_active" :
    "notifications";

  const subLabel =
    state === "loading" ? "Memeriksa izin perangkat..." :
    state === "denied" ? (isNative ? "Diblokir — aktifkan di Pengaturan HP > Aplikasi > RB AUTOLUXE > Notifikasi" : "Diblok di pengaturan peramban") :
    state === "subscribed" ? (isNative ? "Notifikasi APK Android aktif" : "Notifikasi PWA aktif di perangkat ini") :
    "Ketuk tombol untuk mengaktifkan notifikasi";

  const isDisabled = state === "loading" || state === "denied";

  return (
    <div className="flex flex-col gap-2">
      <div className="bg-surface rounded-[20px] p-4 clay-card border border-white/80 flex items-center gap-3">
        <div className="w-11 h-11 rounded-2xl bg-brand-50 text-brand-600 flex items-center justify-center shrink-0">
          <Icon name={iconName} className="text-[22px]" />
        </div>
        <div className="flex-1 min-w-0">
          <span className="font-body-bold text-body-bold text-text-primary block">
            {isNative ? "Notifikasi Aplikasi (APK Android)" : "Notifikasi Perangkat (PWA)"}
          </span>
          <span className="font-caption text-caption text-text-muted block">
            {subLabel}
          </span>
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={state === "subscribed"}
          aria-label="Toggle notifikasi push"
          onClick={handleToggle}
          disabled={isDisabled}
          className="shrink-0"
        >
          <div
            className={`w-12 h-6 rounded-full transition-colors duration-200 flex items-center px-1 ${
              state === "subscribed" ? "bg-brand-500" : "bg-surface-container-high"
            } ${isDisabled ? "opacity-50 cursor-not-allowed" : ""}`}
          >
            {state === "loading" ? (
              <div className="w-4 h-4 rounded-full border-2 border-white border-t-transparent animate-spin" />
            ) : (
              <div
                className={`w-4 h-4 rounded-full bg-white shadow transition-transform duration-200 ${
                  state === "subscribed" ? "translate-x-6" : "translate-x-0"
                }`}
              />
            )}
          </div>
        </button>
      </div>

      {state === "subscribed" && (
        <button
          type="button"
          onClick={handleTestNotification}
          className="h-10 px-4 rounded-[12px] bg-brand-50 hover:bg-brand-100 text-brand-700 text-xs font-bold border border-brand-200 flex items-center justify-center gap-2 transition-colors"
        >
          <Icon name="send" className="text-[16px]" />
          <span>Kirim Notifikasi Uji Coba ke Perangkat Ini</span>
        </button>
      )}
    </div>
  );
}
