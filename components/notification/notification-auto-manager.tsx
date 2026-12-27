"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { useToast } from "@/components/toast";
import { Icon } from "@/components/ui/icon";
import {
  isCapacitorNative,
  ensureAndroidNotificationChannel,
  checkNativeNotificationPermission,
  requestAndRegisterNativeNotifications,
  showNativeLocalNotification,
  registerNativeNotificationTapListeners,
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

function playAlarmBurst() {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof window.AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => {});
    }
    const now = ctx.currentTime;
    [0, 0.28, 0.56].forEach((offset, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(idx % 2 === 0 ? 880 : 1046.5, now + offset);
      gain.gain.setValueAtTime(0.28, now + offset);
      gain.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.22);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + offset);
      osc.stop(now + offset + 0.22);
    });
    if ("vibrate" in navigator) {
      navigator.vibrate([400, 150, 400, 150, 400]);
    }
  } catch {
    // Abaikan jika browser membatasi audio sebelum interaksi user
  }
}

type ActiveAlarm = {
  key: "ALARM_OPEN" | "ALARM_ABSEN" | "ALARM_CLOSE";
  title: string;
  body: string;
  actionHref?: string;
  actionLabel?: string;
};

function hhmmToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

function getWibClock(): { dateIso: string; minutes: number; hhmm: string } {
  const now = new Date();
  const wib = new Date(now.getTime() + 7 * 60 * 60000);
  const iso = wib.toISOString();
  const hhmm = iso.slice(11, 16);
  return {
    dateIso: iso.slice(0, 10),
    hhmm,
    minutes: hhmmToMinutes(hhmm),
  };
}

function resolveNotificationTargetUrl(row: {
  category?: string | null;
  link?: string | null;
  metadata?: Record<string, unknown> | null;
}): string {
  const explicit =
    (typeof row.link === "string" && row.link.startsWith("/") ? row.link : null) ??
    (typeof row.metadata?.url === "string" && row.metadata.url.startsWith("/")
      ? row.metadata.url
      : null);
  if (explicit) return explicit;

  const orderId = typeof row.metadata?.order_id === "string" ? row.metadata.order_id : null;
  if (orderId) return `/pos/orders/${orderId}`;

  const cat = (row.category ?? "").toLowerCase();
  if (cat.includes("chat")) return "/chat";
  if (cat.includes("absen") || cat.includes("attendance")) return "/absensi";
  if (cat.includes("izin") || cat.includes("leave")) return "/izin";
  if (cat.includes("error") || cat.includes("system") || cat.includes("login")) {
    return "/laporan/aktivitas";
  }
  if (cat.includes("garansi") || cat.includes("warranty") || cat.includes("maint")) {
    return "/garansi";
  }
  if (cat.includes("order") || cat.includes("qc") || cat.includes("pos")) return "/pos/orders";
  if (cat.includes("stok") || cat.includes("stock")) return "/stok";
  return "/notifikasi";
}

export function NotificationAutoManager() {
  const router = useRouter();
  const toast = useToast();
  const [pushState, setPushState] = useState<PushState>("loading");
  const [bannerDismissed, setBannerDismissed] = useState(false);
  const [isSubscribing, setIsSubscribing] = useState(false);
  const [activeAlarm, setActiveAlarm] = useState<ActiveAlarm | null>(null);
  const profileIdRef = useRef<string | null>(null);
  const alarmAudioRef = useRef<HTMLAudioElement | null>(null);
  const alarmContextRef = useRef<{
    branchName: string;
    operatingOpenTime: string;
    operatingCloseTime: string;
    personalOpenTime: string;
    todayCheckedIn: boolean;
    alarmConfig: {
      openEnabled: boolean;
      openOffsetMinutes: number;
      closeEnabled: boolean;
      closeOffsetMinutes: number;
      absenEnabled: boolean;
      absenOffsetMinutes: number;
      durationSeconds: number;
      soundUrl: string | null;
      openSoundUrl: string | null;
      closeSoundUrl: string | null;
      absenSoundUrl: string | null;
    };
  } | null>(null);

  // 2B. Alarm real-time (sesuai pengaturan offset menit, durasi & MP3 di /pengaturan/alarm)
  useEffect(() => {
    let active = true;
    async function loadAlarmContext() {
      try {
        const res = await fetch("/api/alarm-context", { cache: "no-store" });
        const json = await res.json();
        if (active && json?.authenticated) {
          alarmContextRef.current = {
            branchName: json.branchName,
            operatingOpenTime: json.operatingOpenTime,
            operatingCloseTime: json.operatingCloseTime,
            personalOpenTime: json.personalOpenTime,
            todayCheckedIn: Boolean(json.todayCheckedIn),
            alarmConfig: {
              openEnabled: json.alarmConfig?.openEnabled !== false,
              openOffsetMinutes: Number(json.alarmConfig?.openOffsetMinutes ?? 10),
              closeEnabled: json.alarmConfig?.closeEnabled !== false,
              closeOffsetMinutes: Number(json.alarmConfig?.closeOffsetMinutes ?? 10),
              absenEnabled: json.alarmConfig?.absenEnabled !== false,
              absenOffsetMinutes: Number(json.alarmConfig?.absenOffsetMinutes ?? 10),
              durationSeconds: Number(json.alarmConfig?.durationSeconds ?? 60),
              soundUrl: (json.alarmConfig?.soundUrl as string | null) ?? null,
              openSoundUrl:
                (json.alarmConfig?.openSoundUrl as string | null) ??
                (json.alarmConfig?.soundUrl as string | null) ??
                null,
              closeSoundUrl:
                (json.alarmConfig?.closeSoundUrl as string | null) ??
                (json.alarmConfig?.soundUrl as string | null) ??
                null,
              absenSoundUrl:
                (json.alarmConfig?.absenSoundUrl as string | null) ??
                (json.alarmConfig?.soundUrl as string | null) ??
                null,
            },
          };

          // Jadwalkan alarm native Android (AlarmManager) agar tetap berbunyi meski APK ditutup
          const bridge = (
            window as unknown as {
              AndroidAlarmBridge?: {
                syncAlarms?: (json: string) => void;
                stopAlarm?: () => void;
              };
            }
          ).AndroidAlarmBridge;

          if (bridge?.syncAlarms && alarmContextRef.current) {
            const c = alarmContextRef.current;
            const cfg = c.alarmConfig;
            const splitTrigger = (baseHhmm: string, offsetMin: number) => {
              const total = (hhmmToMinutes(baseHhmm) - offsetMin + 1440) % 1440;
              return { hour: Math.floor(total / 60), minute: total % 60 };
            };
            const openTrig = splitTrigger(c.operatingOpenTime, cfg.openOffsetMinutes);
            const closeTrig = splitTrigger(c.operatingCloseTime, cfg.closeOffsetMinutes);
            const absenTrig = splitTrigger(c.personalOpenTime, cfg.absenOffsetMinutes);

            bridge.syncAlarms(
              JSON.stringify([
                {
                  enabled: cfg.absenEnabled && !c.todayCheckedIn,
                  hour: absenTrig.hour,
                  minute: absenTrig.minute,
                  title: `ALARM ABSENSI: ${cfg.absenOffsetMinutes} Menit Lagi (${c.personalOpenTime} WIB)`,
                  body: `Segera lakukan absen masuk di ${c.branchName} sebelum ${c.personalOpenTime} WIB.`,
                  route: "/absensi",
                  soundUrl: cfg.absenSoundUrl ?? cfg.soundUrl ?? "",
                  durationSec: cfg.durationSeconds,
                },
                {
                  enabled: cfg.openEnabled,
                  hour: openTrig.hour,
                  minute: openTrig.minute,
                  title: `ALARM BUKA CARWASH: ${cfg.openOffsetMinutes} Menit Menuju ${c.operatingOpenTime} WIB`,
                  body: `Workshop ${c.branchName} akan buka pukul ${c.operatingOpenTime} WIB.`,
                  route: "/pos",
                  soundUrl: cfg.openSoundUrl ?? cfg.soundUrl ?? "",
                  durationSec: cfg.durationSeconds,
                },
                {
                  enabled: cfg.closeEnabled,
                  hour: closeTrig.hour,
                  minute: closeTrig.minute,
                  title: `ALARM TUTUP CARWASH: ${cfg.closeOffsetMinutes} Menit Menuju ${c.operatingCloseTime} WIB`,
                  body: `Workshop ${c.branchName} akan tutup pukul ${c.operatingCloseTime} WIB.`,
                  route: "/pos",
                  soundUrl: cfg.closeSoundUrl ?? cfg.soundUrl ?? "",
                  durationSec: cfg.durationSeconds,
                },
              ]),
            );
          }
        }
      } catch {
        // non-critical
      }
    }

    function evaluateAlarms() {
      const ctx = alarmContextRef.current;
      if (!ctx) return;
      const cfg = ctx.alarmConfig;
      const { dateIso, minutes } = getWibClock();
      const isDismissed = (key: string) => {
        try {
          return localStorage.getItem(`rba_alarm_ack_${dateIso}_${key}`) === "1";
        } catch {
          return false;
        }
      };

      const openMin = hhmmToMinutes(ctx.operatingOpenTime);
      const closeMin = hhmmToMinutes(ctx.operatingCloseTime);
      const personalMin = hhmmToMinutes(ctx.personalOpenTime);

      // Prioritas 1: Alarm sebelum jam absen pribadi (non-owner & belum absen)
      if (
        cfg.absenEnabled &&
        !ctx.todayCheckedIn &&
        minutes >= personalMin - cfg.absenOffsetMinutes &&
        minutes < personalMin &&
        !isDismissed("ALARM_ABSEN")
      ) {
        setActiveAlarm({
          key: "ALARM_ABSEN",
          title: `ALARM ABSENSI: ${cfg.absenOffsetMinutes} Menit Lagi (${ctx.personalOpenTime} WIB)`,
          body: `Segera lakukan absen masuk di ${ctx.branchName} sebelum melewati jam masuk ${ctx.personalOpenTime} WIB agar tidak tercatat terlambat.`,
          actionHref: "/absensi",
          actionLabel: "Buka Halaman Absen",
        });
        return;
      }

      // Prioritas 2: Alarm menuju jam buka carwash
      if (
        cfg.openEnabled &&
        minutes >= openMin - cfg.openOffsetMinutes &&
        minutes < openMin &&
        !isDismissed("ALARM_OPEN")
      ) {
        setActiveAlarm({
          key: "ALARM_OPEN",
          title: `ALARM BUKA CARWASH: ${cfg.openOffsetMinutes} Menit Menuju ${ctx.operatingOpenTime} WIB`,
          body: `Workshop ${ctx.branchName} akan buka pukul ${ctx.operatingOpenTime} WIB. Pastikan area siap melayani pelanggan.`,
          actionHref: "/pos",
          actionLabel: "Buka POS",
        });
        return;
      }

      // Prioritas 3: Alarm menuju jam tutup carwash
      if (
        cfg.closeEnabled &&
        minutes >= closeMin - cfg.closeOffsetMinutes &&
        minutes < closeMin &&
        !isDismissed("ALARM_CLOSE")
      ) {
        setActiveAlarm({
          key: "ALARM_CLOSE",
          title: `ALARM TUTUP CARWASH: ${cfg.closeOffsetMinutes} Menit Menuju ${ctx.operatingCloseTime} WIB`,
          body: `Workshop ${ctx.branchName} akan tutup pukul ${ctx.operatingCloseTime} WIB. Segera selesaikan unit, rapikan alat, dan siapkan tutup kasir.`,
          actionHref: "/pos",
          actionLabel: "Cek Kasir & Order",
        });
      }
    }

    void loadAlarmContext().then(() => evaluateAlarms());
    const refreshCtxTimer = setInterval(() => void loadAlarmContext(), 180_000);
    const checkTimer = setInterval(evaluateAlarms, 15_000);

    return () => {
      active = false;
      clearInterval(refreshCtxTimer);
      clearInterval(checkTimer);
    };
  }, []);

  // Bunyikan MP3 custom (atau sirine bawaan) sesuai durasi pada /pengaturan/alarm
  useEffect(() => {
    if (!activeAlarm) return;
    const cfg = alarmContextRef.current?.alarmConfig;
    const soundUrl =
      activeAlarm.key === "ALARM_OPEN"
        ? (cfg?.openSoundUrl ?? cfg?.soundUrl)
        : activeAlarm.key === "ALARM_CLOSE"
          ? (cfg?.closeSoundUrl ?? cfg?.soundUrl)
          : (cfg?.absenSoundUrl ?? cfg?.soundUrl);
    const durationMs = (cfg?.durationSeconds ?? 60) * 1000;

    if (isCapacitorNative()) {
      void showNativeLocalNotification(
        activeAlarm.title,
        activeAlarm.body,
        activeAlarm.actionHref || "/dashboard",
      );
    }

    let sirenInterval: ReturnType<typeof setInterval> | null = null;
    if (soundUrl) {
      const audio = new Audio(soundUrl);
      audio.loop = true;
      alarmAudioRef.current = audio;
      audio.play().catch(() => {
        playAlarmBurst();
        sirenInterval = setInterval(playAlarmBurst, 2500);
      });
    } else {
      playAlarmBurst();
      sirenInterval = setInterval(playAlarmBurst, 2500);
    }

    let stopTimer: ReturnType<typeof setTimeout> | null = null;
    if (durationMs > 0) {
      stopTimer = setTimeout(() => {
        if (sirenInterval) clearInterval(sirenInterval);
        if (alarmAudioRef.current) {
          alarmAudioRef.current.pause();
          alarmAudioRef.current.currentTime = 0;
        }
      }, durationMs);
    }

    return () => {
      if (sirenInterval) clearInterval(sirenInterval);
      if (stopTimer) clearTimeout(stopTimer);
      if (alarmAudioRef.current) {
        alarmAudioRef.current.pause();
        alarmAudioRef.current.currentTime = 0;
        alarmAudioRef.current = null;
      }
    };
  }, [activeAlarm]);

  const dismissAlarm = () => {
    try {
      (
        window as unknown as { AndroidAlarmBridge?: { stopAlarm?: () => void } }
      ).AndroidAlarmBridge?.stopAlarm?.();
    } catch {
      // ignore
    }
    if (alarmAudioRef.current) {
      alarmAudioRef.current.pause();
      alarmAudioRef.current.currentTime = 0;
      alarmAudioRef.current = null;
    }
    if (activeAlarm) {
      const { dateIso } = getWibClock();
      try {
        localStorage.setItem(`rba_alarm_ack_${dateIso}_${activeAlarm.key}`, "1");
      } catch {
        // ignore
      }
    }
    setActiveAlarm(null);
  };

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
              link?: string | null;
              metadata?: Record<string, unknown> | null;
            };

            if (row && row.title) {
              const targetUrl = resolveNotificationTargetUrl(row);
              playChime();
              toast.ingat(row.title, row.body);

              if (isCapacitorNative()) {
                void showNativeLocalNotification(row.title, row.body, targetUrl);
              } else if (
                typeof window !== "undefined" &&
                "Notification" in window &&
                Notification.permission === "granted" &&
                document.visibilityState !== "visible"
              ) {
                try {
                  const notif = new Notification(row.title, {
                    body: row.body,
                    icon: "/rb-logo-new.png",
                    tag: `notif-${row.id}`,
                    data: { url: targetUrl },
                  });
                  notif.onclick = () => {
                    window.focus();
                    router.push(targetUrl);
                    notif.close();
                  };
                } catch {
                  // Ignore background notification restrictions
                }
              }
            }
          }
        )
        .subscribe();
    };

    const cleanupNativeTap = registerNativeNotificationTapListeners((url) => {
      router.push(url);
    });

    void setupRealtime();

    return () => {
      cleanupNativeTap();
      if (channel) {
        channel.unsubscribe();
      }
    };
  }, [router, syncPushSubscription, toast]);

  const alarmOverlay = activeAlarm ? (
    <div className="fixed inset-0 z-[100] bg-red-950/90 backdrop-blur-md flex items-center justify-center p-5">
      <div className="w-full max-w-md rounded-2xl bg-white border-4 border-red-500 shadow-2xl p-6 flex flex-col items-center text-center gap-4">
        <div className="w-16 h-16 rounded-full bg-red-100 text-red-600 flex items-center justify-center animate-bounce">
          <Icon name="alarm_on" className="text-[38px]" />
        </div>
        <span className="px-3 py-1 rounded-full bg-red-600 text-white text-[11px] font-black uppercase tracking-wider">
          ALARM OPERASIONAL
        </span>
        <h2 className="font-headline-2 text-headline-2 text-slate-900">
          {activeAlarm.title}
        </h2>
        <p className="font-body text-body text-slate-600 leading-relaxed">
          {activeAlarm.body}
        </p>
        <div className="w-full flex flex-col gap-2 pt-2">
          {activeAlarm.actionHref ? (
            <Link
              href={activeAlarm.actionHref}
              onClick={dismissAlarm}
              className="w-full h-12 rounded-[10px] primary-gradient text-white font-body-bold text-body-bold flex items-center justify-center gap-2 shadow-md"
            >
              <Icon name="open_in_new" className="text-[18px]" />
              {activeAlarm.actionLabel || "Buka Sekarang"}
            </Link>
          ) : null}
          <button
            type="button"
            onClick={dismissAlarm}
            className="w-full h-11 rounded-[10px] bg-red-50 border border-red-200 text-red-700 font-body-bold text-body-bold hover:bg-red-100 transition-colors"
          >
            Matikan Alarm
          </button>
        </div>
      </div>
    </div>
  ) : null;

  // Jika permission masih default (prompt), tampilkan banner ajakan aktivasi
  if (pushState === "prompt" && !bannerDismissed) {
    return (
      <>
        {alarmOverlay}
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
      </>
    );
  }

  return alarmOverlay;
}
