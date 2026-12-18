"use client";

import { useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { detectFaceInVideo, loadFaceLandmarker } from "@/lib/face";
import { maintainerDeleteSingleOrderAction } from "@/app/actions/maintenance";
import { Icon } from "@/components/ui/icon";
import { Modal } from "@/components/ui/modal";

export type DeletableOrder = {
  id: string;
  order_number: string;
  license_plate?: string | null;
  vehicle_model?: string | null;
  service_package?: string | null;
  status?: string | null;
};

type ConsumedMaterial = {
  log_id: string;
  material_name: string;
  unit: string;
  quantity: number;
  is_bundle: boolean;
};

const REASON_PRESETS = ["Double Input", "Salah Input", "Lainnya"] as const;

export function DeletePermanentOrderModal({
  order,
  onClose,
  onSuccess,
}: {
  order: DeletableOrder | null;
  onClose: () => void;
  onSuccess: (result?: { restoredMaterials?: number }) => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [reasonPreset, setReasonPreset] = useState<(typeof REASON_PRESETS)[number]>("Double Input");
  const [reasonDetail, setReasonDetail] = useState("");
  const [confirmRestore, setConfirmRestore] = useState(true);
  const [materials, setMaterials] = useState<ConsumedMaterial[]>([]);
  const [loadingMaterials, setLoadingMaterials] = useState(false);

  const [cameraOpen, setCameraOpen] = useState(false);
  const [faceDescriptor, setFaceDescriptor] = useState<number[] | null>(null);
  const [facePreview, setFacePreview] = useState<string | null>(null);
  const [scanningFace, setScanningFace] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const stopCamera = () => {
    if (streamRef.current) {
      for (const t of streamRef.current.getTracks()) t.stop();
      streamRef.current = null;
    }
    setCameraOpen(false);
  };

  useEffect(() => {
    if (!order) return;
    setReasonPreset("Double Input");
    setReasonDetail("");
    setConfirmRestore(true);
    setFaceDescriptor(null);
    setFacePreview(null);
    setError(null);
    void loadFaceLandmarker();

    let cancelled = false;
    setLoadingMaterials(true);
    const supabase = createClient();
    (supabase as any)
      .rpc("get_order_consumed_materials", { p_order_id: order.id })
      .then(({ data }: { data: ConsumedMaterial[] | null }) => {
        if (cancelled) return;
        setMaterials(
          (data ?? []).map((m) => ({
            ...m,
            quantity: Number(m.quantity ?? 0),
          })),
        );
        setLoadingMaterials(false);
      });

    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [order]);

  if (!order) return null;

  async function openCamera() {
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 480 }, height: { ideal: 480 } },
        audio: false,
      });
      streamRef.current = stream;
      setCameraOpen(true);
      setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play().catch(() => {});
        }
      }, 60);
    } catch {
      setError("Kamera gagal dibuka. Izinkan akses kamera untuk verifikasi wajah.");
    }
  }

  async function captureFace() {
    if (!videoRef.current) return;
    setScanningFace(true);
    setError(null);
    try {
      const detection = await detectFaceInVideo(videoRef.current, performance.now());
      if (!detection?.descriptor) {
        setError("Wajah tidak terdeteksi jelas. Posisikan wajah di tengah frame dengan cahaya cukup.");
        setScanningFace(false);
        return;
      }
      const canvas = document.createElement("canvas");
      canvas.width = 240;
      canvas.height = 240;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        const vw = videoRef.current.videoWidth || 240;
        const vh = videoRef.current.videoHeight || 240;
        const s = Math.min(vw, vh);
        ctx.drawImage(videoRef.current, (vw - s) / 2, (vh - s) / 2, s, s, 0, 0, 240, 240);
        setFacePreview(canvas.toDataURL("image/jpeg", 0.75));
      }
      setFaceDescriptor(Array.from(detection.descriptor));
      stopCamera();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal memindai wajah.");
    } finally {
      setScanningFace(false);
    }
  }

  async function handleSubmit() {
    if (!order) return;
    if (!confirmRestore) {
      setError("Centang konfirmasi pengembalian stok terlebih dahulu.");
      return;
    }
    if (reasonPreset === "Lainnya" && reasonDetail.trim().length < 3) {
      setError("Isi keterangan alasan hapus permanen (minimal 3 karakter).");
      return;
    }
    if (!faceDescriptor) {
      setError("Verifikasi wajah (Face ID) wajib dilakukan sebelum hapus permanen.");
      return;
    }

    const finalReason =
      reasonDetail.trim().length > 0
        ? `${reasonPreset}: ${reasonDetail.trim()}`
        : reasonPreset;

    setSubmitting(true);
    setError(null);
    const res = await maintainerDeleteSingleOrderAction({
      orderId: order.id,
      reason: finalReason,
      faceDescriptor,
    });
    setSubmitting(false);

    if (!res.ok) {
      setError(res.message);
      return;
    }

    const restored = Number((res.data as { restored_materials?: number } | undefined)?.restored_materials ?? 0);
    onSuccess({ restoredMaterials: restored });
    onClose();
  }

  return (
    <Modal
      open={true}
      onClose={() => {
        if (!submitting) {
          stopCamera();
          onClose();
        }
      }}
      title={`Hapus Permanen ${order.order_number}`}
    >
      <div className="p-1 flex flex-col gap-3.5 max-h-[82vh] overflow-y-auto">
        <div className="p-3 rounded-[10px] bg-danger-surface/60 border border-red-200 text-xs flex flex-col gap-1">
          <div className="flex items-center gap-1.5 font-body-bold text-danger-text">
            <Icon name="delete_forever" className="text-[18px]" />
            <span>Konfirmasi Hapus Permanen &amp; Kembalikan Stok</span>
          </div>
          <p className="text-text-secondary">
            <b>{order.vehicle_model || "-"}</b>{" "}
            {order.license_plate ? `(${order.license_plate})` : ""} — {order.service_package || "-"}
          </p>
          <p className="text-[11px] text-danger-text/90">
            Data order, invoice, dan arus kas terkait akan dihapus permanen, dan seluruh stok bahan yang terpotong dikembalikan ke gudang.
          </p>
        </div>

        {/* 1. Daftar stok yang akan dikembalikan */}
        <div className="p-3 rounded-[10px] bg-surface-container-low border border-border flex flex-col gap-2">
          <span className="font-caption text-caption font-bold text-text-primary flex items-center gap-1.5">
            <Icon name="inventory_2" className="text-[16px] text-primary" />
            Stok Bahan / Racikan yang Akan Dikembalikan ke Gudang
          </span>
          {loadingMaterials ? (
            <p className="text-[11px] text-text-muted">Memuat rincian stok order...</p>
          ) : materials.length === 0 ? (
            <p className="text-[11px] text-text-muted">
              Tidak ada potongan stok aktif pada order ini (atau sudah dikembalikan sebelumnya).
            </p>
          ) : (
            <ul className="space-y-1">
              {materials.map((m) => (
                <li
                  key={m.log_id}
                  className="text-[12px] flex items-center justify-between px-2.5 py-1.5 rounded-[6px] bg-surface border border-border-subtle"
                >
                  <span className="font-medium text-text-primary truncate">{m.material_name}</span>
                  <span className="font-mono font-bold text-emerald-700 shrink-0">
                    +{m.quantity} {m.unit}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <label className="flex items-start gap-2 pt-1 text-[12px] text-text-primary cursor-pointer">
            <input
              type="checkbox"
              checked={confirmRestore}
              onChange={(e) => setConfirmRestore(e.target.checked)}
              className="mt-0.5 w-4 h-4 rounded text-primary"
            />
            <span>Konfirmasi kembalikan seluruh stok di atas ke gudang / stok cabang</span>
          </label>
        </div>

        {/* 2. Alasan Hapus Permanen */}
        <div className="flex flex-col gap-2">
          <span className="font-caption text-caption font-bold text-text-primary">
            Alasan Hapus Permanen *
          </span>
          <div className="grid grid-cols-3 gap-2">
            {REASON_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => setReasonPreset(preset)}
                className={`h-9 rounded-[8px] border text-[12px] font-body-bold transition-colors ${
                  reasonPreset === preset
                    ? "bg-primary text-white border-primary"
                    : "bg-surface text-text-secondary border-border-strong hover:bg-surface-variant"
                }`}
              >
                {preset}
              </button>
            ))}
          </div>
          <input
            type="text"
            value={reasonDetail}
            onChange={(e) => setReasonDetail(e.target.value)}
            placeholder={
              reasonPreset === "Lainnya"
                ? "Tuliskan alasan hapus permanen..."
                : `Catatan tambahan untuk ${reasonPreset} (opsional)...`
            }
            className="h-10 px-3 rounded-[8px] border border-border-strong bg-surface text-[13px]"
          />
        </div>

        {/* 3. Verifikasi Wajah (Face ID) */}
        <div className="flex flex-col gap-2 p-3 rounded-[10px] border border-border bg-surface-container-low">
          <div className="flex items-center justify-between">
            <span className="font-caption text-caption font-bold text-text-primary flex items-center gap-1.5">
              <Icon name="face" className="text-[17px] text-primary" />
              Verifikasi Wajah (Wajib)
            </span>
            {faceDescriptor ? (
              <span className="text-[11px] font-bold text-success-text flex items-center gap-1">
                <Icon name="verified" className="text-[14px]" />
                Terpindai
              </span>
            ) : null}
          </div>

          {facePreview ? (
            <div className="flex items-center gap-3">
              <img
                src={facePreview}
                alt="Wajah terverifikasi"
                className="w-16 h-16 rounded-[8px] object-cover border border-emerald-300"
              />
              <button
                type="button"
                onClick={() => {
                  setFaceDescriptor(null);
                  setFacePreview(null);
                  void openCamera();
                }}
                className="text-xs font-semibold text-primary underline"
              >
                Pindai Ulang Wajah
              </button>
            </div>
          ) : cameraOpen ? (
            <div className="flex flex-col items-center gap-2">
              <video
                ref={videoRef}
                playsInline
                muted
                className="w-52 h-52 rounded-[10px] object-cover bg-black"
              />
              <button
                type="button"
                disabled={scanningFace}
                onClick={() => void captureFace()}
                className="h-10 px-4 rounded-[8px] primary-gradient text-white font-body-bold text-[12px] flex items-center gap-1.5 disabled:opacity-50"
              >
                <Icon name="photo_camera" className="text-[16px]" />
                {scanningFace ? "Memindai..." : "Ambil & Verifikasi Wajah"}
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => void openCamera()}
              className="h-10 px-3 rounded-[8px] bg-brand-50 border border-brand-200 text-brand-700 font-body-bold text-[12px] flex items-center justify-center gap-1.5 hover:bg-brand-100"
            >
              <Icon name="videocam" className="text-[18px]" />
              Buka Kamera Verifikasi Wajah
            </button>
          )}
        </div>

        {error ? (
          <div className="p-2.5 rounded-[8px] bg-danger-surface border border-red-200 text-danger-text text-[12px]">
            {error}
          </div>
        ) : null}

        <div className="flex gap-2 pt-1">
          <button
            type="button"
            disabled={submitting}
            onClick={() => {
              stopCamera();
              onClose();
            }}
            className="flex-1 h-11 rounded-[8px] border border-border-strong text-text-secondary font-body-bold text-[13px]"
          >
            Batal
          </button>
          <button
            type="button"
            disabled={submitting || !faceDescriptor || !confirmRestore}
            onClick={() => void handleSubmit()}
            className="flex-1 h-11 rounded-[8px] bg-red-600 hover:bg-red-700 text-white font-body-bold text-[13px] disabled:opacity-50 flex items-center justify-center gap-1.5"
          >
            <Icon name="delete_forever" className="text-[18px]" />
            {submitting ? "Menghapus..." : "Hapus Permanen"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
