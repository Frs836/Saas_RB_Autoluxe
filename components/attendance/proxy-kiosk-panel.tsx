"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { detectFaceInVideo, warmUpFaceEngine } from "@/lib/face";
import { captureSquareCanvas, parseTimeToMinutes, wibNow } from "@/lib/attendance";
import { Icon } from "@/components/ui/icon";

export type ProxyStaffTarget = {
  id: string;
  fullName: string;
  roleLabel: string;
  hasFace: boolean;
  openTime: string;
  closeTime: string;
  todayClockIn: string | null;
  todayClockOut: string | null;
  todayStatus: string | null;
};

export function ProxyKioskPanel({
  branchId,
  branchName,
  branchLat,
  branchLng,
  staffList,
}: {
  branchId: string;
  branchName: string;
  branchLat: number | null;
  branchLng: number | null;
  staffList: ProxyStaffTarget[];
}) {
  const router = useRouter();
  const [engineReady, setEngineReady] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  useEffect(() => {
    void warmUpFaceEngine()
      .then(() => setEngineReady(true))
      .catch(() => setEngineReady(true));
  }, []);

  const [selectedId, setSelectedId] = useState<string>(staffList[0]?.id ?? "");
  const [cameraActive, setCameraActive] = useState(false);
  const [capturedPreview, setCapturedPreview] = useState<string | null>(null);
  const [descriptor, setDescriptor] = useState<number[] | null>(null);
  const [lateReason, setLateReason] = useState("");
  const [gps, setGps] = useState<{ lat: number | null; lng: number | null; acc: number | null }>({
    lat: null,
    lng: null,
    acc: null,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const selected = staffList.find((s) => s.id === selectedId) ?? null;

  useEffect(() => {
    if (!("geolocation" in navigator)) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGps({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          acc: pos.coords.accuracy,
        });
      },
      () => {
        // Fallback ke koordinat cabang hanya jika GPS diblokir? Tidak — biarkan null agar error jelas
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 15000 },
    );
  }, []);

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setCameraActive(false);
  }, []);

  useEffect(() => () => stopCamera(), [stopCamera]);

  async function startCamera() {
    setError(null);
    setCapturedPreview(null);
    setDescriptor(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 640 } },
        audio: false,
      });
      streamRef.current = stream;
      setCameraActive(true);
      setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play().catch(() => {});
        }
      }, 50);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Kamera tidak dapat dibuka.");
    }
  }

  async function captureFace() {
    if (!videoRef.current || !engineReady) return;
    setError(null);
    setBusy(true);
    try {
      const res = await detectFaceInVideo(videoRef.current, performance.now());
      if (!res?.descriptor) {
        setError("Wajah tidak terdeteksi jelas. Posisikan wajah rekan di tengah kamera dengan cahaya cukup.");
        setBusy(false);
        return;
      }
      const canvas = captureSquareCanvas(videoRef.current, 480);
      setDescriptor(Array.from(res.descriptor));
      setCapturedPreview(canvas.toDataURL("image/webp", 0.8));
      stopCamera();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal memindai wajah.");
    } finally {
      setBusy(false);
    }
  }

  async function handleRegisterProxyFace() {
    if (!selected || !descriptor) return;
    setBusy(true);
    setError(null);
    setInfo(null);
    const supabase = createClient();
    const { error: rpcErr } = await (supabase as any).rpc("proxy_register_staff_face", {
      p_target_profile_id: selected.id,
      p_face_descriptor: descriptor,
      p_avatar_path: null,
    });
    setBusy(false);
    if (rpcErr) {
      setError(rpcErr.message);
      return;
    }
    setInfo(`Wajah ${selected.fullName} berhasil didaftarkan & diverifikasi!`);
    setDescriptor(null);
    setCapturedPreview(null);
    router.refresh();
  }

  const [nowMinutes, setNowMinutes] = useState<number | null>(null);
  useEffect(() => {
    setNowMinutes(wibNow().minutesOfDay);
    const t = window.setInterval(() => setNowMinutes(wibNow().minutesOfDay), 30_000);
    return () => window.clearInterval(t);
  }, []);

  const lateMinutes =
    selected && nowMinutes !== null
      ? Math.max(0, nowMinutes - parseTimeToMinutes(selected.openTime))
      : 0;
  const metrics = { lateMinutes, isLate: lateMinutes > 0 };

  async function handleProxyCheckIn() {
    if (!selected || !descriptor) return;
    if (gps.lat === null || gps.lng === null) {
      setError("Lokasi GPS perangkat belum terbaca. Aktifkan izin lokasi di browser/HP.");
      return;
    }
    if (metrics.isLate && lateReason.trim().length < 5) {
      setError("Rekan terlambat masuk. Isi alasan keterlambatan minimal 5 karakter.");
      return;
    }
    setBusy(true);
    setError(null);
    setInfo(null);
    const supabase = createClient();
    const { error: rpcErr } = await (supabase as any).rpc("proxy_attendance_check_in", {
      p_target_profile_id: selected.id,
      p_latitude: gps.lat,
      p_longitude: gps.lng,
      p_accuracy_meters: gps.acc,
      p_face_descriptor: descriptor,
      p_liveness_trace: { selesai: true, mode: "proxy_kiosk" },
      p_late_reason: metrics.isLate ? lateReason.trim() : null,
      p_photo_url: null,
    });
    setBusy(false);
    if (rpcErr) {
      setError(rpcErr.message);
      return;
    }
    setInfo(`Absen masuk ${selected.fullName} berhasil dicatat via Mode Kiosk!`);
    setDescriptor(null);
    setCapturedPreview(null);
    setLateReason("");
    router.refresh();
  }

  async function handleProxyCheckOut() {
    if (!selected) return;
    setBusy(true);
    setError(null);
    setInfo(null);
    const supabase = createClient();
    const { error: rpcErr } = await (supabase as any).rpc("proxy_attendance_check_out", {
      p_target_profile_id: selected.id,
    });
    setBusy(false);
    if (rpcErr) {
      setError(rpcErr.message);
      return;
    }
    setInfo(`Absen pulang ${selected.fullName} berhasil dicatat!`);
    router.refresh();
  }

  return (
    <div className="px-gutter py-4 lg:max-w-3xl lg:mx-auto flex flex-col gap-4 pb-nav-plain lg:pb-8">
      <div className="clay-card rounded-[10px] p-4 border border-brand-200/80 bg-brand-50/40 flex items-start gap-3">
        <Icon name="supervised_user_circle" className="text-[26px] text-primary shrink-0" />
        <div className="min-w-0">
          <h2 className="font-body-bold text-body-bold text-text-primary">
            Mode Kiosk: Absen &amp; Daftar Wajah Rekan Tanpa HP ({branchName})
          </h2>
          <p className="font-caption text-caption text-text-secondary mt-0.5">
            Gunakan kamera HP ini untuk mendaftarkan wajah &amp; mencatat absen rekan yang HP-nya rusak atau tidak punya HP, tanpa perlu keluar dari akun Anda.
          </p>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-[8px] bg-danger-surface border border-red-200 text-danger-text text-caption flex items-center gap-2">
          <Icon name="error" className="text-[18px] shrink-0" />
          {error}
        </div>
      )}
      {info && (
        <div className="p-3 rounded-[8px] bg-success-surface border border-emerald-200 text-success-text text-caption flex items-center gap-2">
          <Icon name="check_circle" className="text-[18px] shrink-0" />
          {info}
        </div>
      )}

      <div className="clay-card rounded-[10px] p-4 flex flex-col gap-3">
        <label className="flex flex-col gap-1">
          <span className="font-body-bold text-[13px] text-text-primary">
            1. Pilih Rekan Staf
          </span>
          <select
            value={selectedId}
            onChange={(e) => {
              setSelectedId(e.target.value);
              setDescriptor(null);
              setCapturedPreview(null);
              setError(null);
              setInfo(null);
            }}
            className="h-11 px-3 rounded-[8px] border border-border-strong bg-surface text-body text-text-primary outline-none"
          >
            {staffList.map((s) => (
              <option key={s.id} value={s.id}>
                {s.fullName} ({s.roleLabel}) —{" "}
                {s.todayClockOut
                  ? "Sudah Pulang"
                  : s.todayClockIn
                    ? "Sudah Masuk"
                    : s.hasFace
                      ? "Belum Absen"
                      : "Wajah Belum Daftar"}
              </option>
            ))}
          </select>
        </label>

        {selected && (
          <div className="p-3 rounded-[8px] bg-surface-container-low border border-border flex flex-wrap items-center justify-between gap-2 text-[12px]">
            <div>
              <p className="font-body-bold text-text-primary">{selected.fullName}</p>
              <p className="text-text-muted">
                Target Masuk: <b>{selected.openTime.slice(0, 5)} WIB</b> • Wajah:{" "}
                <b className={selected.hasFace ? "text-success-text" : "text-warning-text"}>
                  {selected.hasFace ? "Terdaftar" : "Belum Daftar"}
                </b>
              </p>
            </div>
            {selected.todayClockIn && !selected.todayClockOut && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleProxyCheckOut()}
                className="h-10 px-4 rounded-[8px] bg-amber-600 hover:bg-amber-700 text-white font-body-bold text-[12px] disabled:opacity-50"
              >
                Catat Absen Pulang
              </button>
            )}
          </div>
        )}

        {selected && !selected.todayClockIn && (
          <div className="flex flex-col gap-3 pt-2 border-t border-border-subtle">
            <span className="font-body-bold text-[13px] text-text-primary">
              2. {selected.hasFace ? "Pindai Wajah Rekan untuk Absen Masuk" : "Daftarkan Sampel Wajah Rekan"}
            </span>

            {capturedPreview ? (
              <div className="flex flex-col items-center gap-2">
                <img
                  src={capturedPreview}
                  alt="Preview wajah"
                  className="w-56 h-56 rounded-[10px] object-cover border border-border"
                />
                <button
                  type="button"
                  onClick={() => void startCamera()}
                  className="text-xs text-primary font-semibold underline"
                >
                  Ambil Ulang Foto
                </button>
              </div>
            ) : cameraActive ? (
              <div className="flex flex-col items-center gap-3">
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  className="w-full max-w-[320px] aspect-square object-cover rounded-[10px] bg-black"
                />
                <button
                  type="button"
                  disabled={busy || !engineReady}
                  onClick={() => void captureFace()}
                  className="h-11 px-6 rounded-[8px] primary-gradient text-white font-body-bold text-[13px] flex items-center gap-2 disabled:opacity-50"
                >
                  <Icon name="photo_camera" className="text-[18px]" />
                  {busy ? "Memproses..." : engineReady ? "Ambil & Pindai Wajah" : "Menyiapkan Mesin Wajah..."}
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => void startCamera()}
                className="h-11 px-4 rounded-[8px] border border-brand-200 bg-brand-50 text-brand-700 font-body-bold text-[13px] flex items-center justify-center gap-2"
              >
                <Icon name="videocam" className="text-[20px]" />
                Buka Kamera untuk {selected.fullName}
              </button>
            )}

            {selected.hasFace && descriptor && metrics.isLate && (
              <label className="flex flex-col gap-1">
                <span className="font-caption text-caption font-semibold text-warning-text">
                  Alasan Keterlambatan ({metrics.lateMinutes} menit) *
                </span>
                <textarea
                  rows={2}
                  value={lateReason}
                  onChange={(e) => setLateReason(e.target.value)}
                  placeholder="Isi alasan keterlambatan secara lengkap..."
                  className="p-2.5 rounded-[8px] border border-border-strong bg-surface text-[13px] resize-none"
                />
              </label>
            )}

            {descriptor && (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void (selected.hasFace ? handleProxyCheckIn() : handleRegisterProxyFace())
                }
                className="w-full h-11 rounded-[8px] primary-gradient text-white font-body-bold text-body-bold flex items-center justify-center gap-2 disabled:opacity-50"
              >
                <Icon name="check_circle" className="text-[20px]" />
                {busy
                  ? "Menyimpan..."
                  : selected.hasFace
                    ? `Kirim Absen Masuk (${selected.fullName})`
                    : `Simpan & Verifikasi Wajah (${selected.fullName})`}
              </button>
            )}
          </div>
        )}
      </div>

      {(!branchLat || !branchLng) && (
        <p className="text-[11px] text-warning-text text-center">
          Koordinat GPS cabang belum diatur. Pastikan lokasi GPS cabang sudah disimpan di tab Absen Pribadi.
        </p>
      )}
    </div>
  );
}
