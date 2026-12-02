"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { createClient } from "@/lib/supabase/client";
import { useToast } from "@/components/toast";
import { Icon } from "@/components/ui/icon";
import {
  isCapacitorNative,
  ensureAndroidNotificationChannel,
  checkNativeNotificationPermission,
  requestAndRegisterNativeNotifications,
  showNativeLocalNotification,
} from "@/lib/capacitor-notifications";

type PushState = "unsupported" | "loading" | "denied" | "granted" | "prompt";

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

/**
 * Memainkan nada chime mewah menggunakan Web Audio API tanpa perlu file audio eksternal.
 */
function playChime() {
  try {
    const AudioContext = window.AudioContext || (window as unknown as { webkitAudioContext: typeof window.AudioContext }).webkitAudioContext;
    if (!AudioContext) return;
    const ctx = new AudioContext();
    if (ctx.state === "suspended") {
      ctx.resume().catch(() => {});
    }

    const now = ctx.currentTime;
    
    // Tone 1: D5 (587.33 Hz)
    const osc1 = ctx.createOscillator();
    const gain1 = ctx.createGain();
    osc1.type = "sine";
    osc1.frequency.setValueAtTime(587.33, now);
    gain1.gain.setValueAtTime(0.12, now);
    gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
    osc1.connect(gain1);
    gain1.connect(ctx.destination);
    osc1.start(now);
    osc1.stop(now + 0.35);

    // Tone 2: A5 (880 Hz)
    const osc2 = ctx.createOscillator();
    const gain2 = ctx.createGain();
    osc2.type = "sine";
    osc2.frequency.setValueAtTime(880.0, now + 0.1);
    gain2.gain.setValueAtTime(0.14, now + 0.1);
    gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.5);
    osc2.connect(gain2);
    gain2.connect(ctx.destination);
    osc2.start(now + 0.1);
    osc2.stop(now + 0.5);
  } catch {
    // Ignore audio autoplay restrictions
  }
}

export function NotificationAutoManager() {
  const toast = useToast();
  const [pushState, setPushState] = useState<PushState>("loading");
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [isSubscribing, setIsSubscribing] = useState(false);
  const profileIdRef = useRef<string | null>(null);

  // 1. Sinkronisasi Push Subscription (APK Native + Web PWA)
  const syncPushSubscription = useCallback(async () => {
    if (typeof window === "undefined") return;

    if (isCapacitorNative()) {
      await ensureAndroidNotificationChannel();
      const perm = await checkNativeNotificationPermission();
      if (perm === "denied") {
        setPushState("denied");
        return;
      }
      if (perm === "prompt") {
        setPushState("prompt");
        return;
      }

      setPushState("granted");
      const { fcmToken } = await requestAndRegisterNativeNotifications();
      if (fcmToken) {
        localStorage.setItem("rba_apk_fcm_token", fcmToken);
        await fetch("/api/push/subscribe", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fcmToken }),
        }).catch(() => {});
      }
      return;
    }

    if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
      setPushState("unsupported");
      return;
    }

    try {
      const perm = Notification.permission;
      if (perm === "denied") {
        setPushState("denied");
        return;
      }

      if (perm === "default") {
        setPushState("prompt");
        return;
      }

      // Permission granted: Pastikan terdaftar di database
      setPushState("granted");
      const reg = await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();

      if (!sub && VAPID_PUBLIC_KEY) {
        // Auto subscribe jika izin sudah granted tapi belum terdaftar di pushManager
        const key = urlBase64ToUint8Array(VAPID_PUBLIC_KEY);
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: key.buffer as ArrayBuffer,
        });
      }

      if (sub) {
        const subJson = sub.toJSON();
        await fetch("/api/push/subscribe", {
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
      }
    } catch (err) {
      console.error("[NotificationAutoManager] sync error:", err);
    }
  }, []);

  // 2. Handler klik aktivasi notifikasi oleh user
  const handleEnableNotification = async () => {
    setIsSubscribing(true);
    try {
      if (isCapacitorNative()) {
        const { granted, fcmToken } = await requestAndRegisterNativeNotifications();
        if (!granted) {
          setPushState("denied");
          toast.gagal("Izin Notifikasi Ditolak", "Aktifkan izin notifikasi di Pengaturan HP > Aplikasi > RB AUTOLUXE.");
          setIsSubscribing(false);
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
        setPushState("granted");
        toast.sukses("Notifikasi APK Aktif!", "Anda akan menerima pengingat jam tutup, deadline order, dan jadwal perawatan.");
        playChime();
        setIsSubscribing(false);
        return;
      }

      if (typeof window === "undefined" || !("Notification" in window)) {
        toast.gagal("Perangkat Tidak Mendukung", "Browser atau APK ini tidak mendukung notifikasi push.");
        setIsSubscribing(false);
        return;
      }

      const perm = await Notification.requestPermission();
      if (perm !== "granted") {
        setPushState("denied");
        toast.gagal("Izin Notifikasi Ditolak", "Buka pengaturan aplikasi/browser untuk mengaktifkan izin notifikasi.");
        setIsSubscribing(false);
        return;
      }

      let reg = await navigator.serviceWorker.getRegistration("/sw.js");
      if (!reg) {
        reg = await navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" });
      }
      await navigator.serviceWorker.ready;

      if (!VAPID_PUBLIC_KEY) {
        toast.gagal("Konfigurasi Belum Lengkap", "VAPID key belum disetel.");
        setIsSubscribing(false);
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

      if (res.ok) {
        setPushState("granted");
        toast.sukses("Notifikasi Aktif!", "Anda akan menerima pengingat jam tutup, deadline order, dan jadwal perawatan.");
        playChime();
      } else {
        toast.gagal("Gagal Sinkronisasi", "Gagal menyimpan pendaftaran ke server.");
      }
    } catch (e: any) {
      console.error("[NotificationAutoManager] subscribe failed:", e);
      toast.gagal("Gagal Mengaktifkan", e?.message || "Terjadi kesalahan sistem.");
    } finally {
      setIsSubscribing(false);
    }
  };

  // 3. Realtime Listener untuk Notifikasi Masuk
  useEffect(() => {
    void syncPushSubscription();

    const supabase = createClient();
    let channel: any = null;

    const setupRealtime = async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;

      const { data: profile } = await supabase
        .from("profiles")
        .select("id")
        .eq("auth_id", user.id)
        .maybeSingle();

      if (!profile?.id) return;
      profileIdRef.current = profile.id;

      channel = supabase
        .channel(`notif-user-${profile.id}`)
        .on(
          "postgres_changes",
          {
            event: "INSERT",
            schema: "public",
            table: "notifications",
            filter: `recipient_id=eq.${profile.id}`,
          },
          (payload) => {
            const row = payload.new as {
              id: string;
              title: string;
              body: string;
              category?: string;
            };

            if (row && row.title) {
              playChime();
              toast.ingat(row.title, row.body);

              if (isCapacitorNative()) {
                void showNativeLocalNotification(row.title, row.body, "/notifikasi");
              } else if (
                typeof window !== "undefined" &&
                "Notification" in window &&
                Notification.permission === "granted" &&
                document.visibilityState !== "visible"
              ) {
                try {
                  new Notification(row.title, {
                    body: row.body,
                    icon: "/rb-logo-new.png",
                    tag: `notif-${row.id}`,
                  });
                } catch {
                  // Ignore background notification restrictions
                }
              }
            }
          }
        )
        .subscribe();
    };

    void setupRealtime();

    return () => {
      if (channel) {
        channel.unsubscribe();
      }
    };
  }, [syncPushSubscription, toast]);

  // Jika permission masih default (prompt), tampilkan banner ajakan aktivasi
  if (pushState === "prompt" && !bannerDismissed) {
    return (
      <div className="w-full bg-gradient-to-r from-brand-900/90 via-slate-900 to-indigo-950 border-b border-brand-500/30 text-white px-4 py-3 shadow-md transition-all">
        <div className="max-w-6xl mx-auto flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-full bg-brand-500/20 border border-brand-400/40 flex items-center justify-center shrink-0">
              <Icon name="notifications_active" className="text-[20px] text-brand-400 animate-pulse" />
            </div>
            <div>
              <p className="font-body-bold text-caption sm:text-body text-white font-semibold">
                Aktifkan Notifikasi PWA &amp; APK
              </p>
              <p className="font-caption text-[11px] sm:text-caption text-slate-300">
                Dapatkan notifikasi instan jam tutup workshop, deadline order (sisa 1 hari), dan jadwal perawatan.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 self-end sm:self-center shrink-0">
            <button
              type="button"
              onClick={() => setBannerDismissed(true)}
              className="px-3 py-1.5 rounded-[6px] text-xs font-medium text-slate-400 hover:text-white transition-colors"
            >
              Nanti
            </button>
            <button
              type="button"
              disabled={isSubscribing}
              onClick={handleEnableNotification}
              className="px-3.5 py-1.5 rounded-[8px] bg-gradient-to-r from-brand-500 to-indigo-600 hover:from-brand-600 hover:to-indigo-700 text-white text-xs font-bold shadow-sm transition-all flex items-center gap-1.5 disabled:opacity-50"
            >
              <Icon name="check_circle" className="text-[16px]" />
              <span>{isSubscribing ? "Mengaktifkan..." : "Aktifkan Sekarang"}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  return null;
}
