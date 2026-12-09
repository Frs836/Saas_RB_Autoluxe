"use client";

import { useEffect, useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { formatAngka, PAYMENT_LABELS } from "@/lib/pos";
import { formatRupiah } from "@/lib/format";
import { loadFaceLandmarker, detectFaceInVideo } from "@/lib/face";
import { Icon } from "@/components/ui/icon";
import { Modal } from "@/components/ui/modal";

export type CancellableOrder = {
  id: string;
  order_number: string;
  license_plate?: string | null;
  vehicle_model?: string | null;
  service_package?: string | null;
  status: string;
  paid_amount?: number | null;
  total_price?: number | null;
  payment_method?: string | null;
  payment_state?: string | null;
};

type ConsumedMaterial = {
  log_id: string;
  material_name: string;
  unit: string;
  quantity: number;
  is_bundle: boolean;
};

const STAGE_OPTIONS = [
  "Belum dikerjakan (masih antre)",
  "Baru mulai cuci / persiapan awal",
  "Sedang proses pengerjaan tengah",
  "Sudah hampir selesai / tahap akhir",
];

export function CancelOrderModal({
  order,
  onClose,
  onSuccess,
}: {
  order: CancellableOrder | null;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [inProgress, setInProgress] = useState(false);
  const [stage, setStage] = useState(STAGE_OPTIONS[0]);
  const [reason, setReason] = useState("");
  const [materials, setMaterials] = useState<ConsumedMaterial[]>([]);
  const [loadingMaterials, setLoadingMaterials] = useState(false);
  const [consumedIds, setConsumedIds] = useState<Set<string>>(new Set());
  const [refundCash, setRefundCash] = useState(true);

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
    const alreadyWorking = order.status === "in_progress" || order.status === "qc_review";
    setInProgress(alreadyWorking);
    setStage(alreadyWorking ? STAGE_OPTIONS[1] : STAGE_OPTIONS[0]);
    setReason("");
    setConsumedIds(new Set());
    setRefundCash(true);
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

  const paidAmt =
    Number(order.paid_amount ?? 0) > 0
      ? Number(order.paid_amount ?? 0)
      : order.payment_state === "paid"
        ? Number(order.total_price ?? 0)
        : 0;

  async function openCamera() {
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
      streamRef.current = stream;
      setCameraOpen(true);
      requestAnimationFrame(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play();
        }
      });
    } catch {
      setError("Kamera tidak dapat diakses. Izinkan kamera untuk verifikasi wajah penerima cancel.");
    }
  }

  async function captureFace() {
    if (!videoRef.current) return;
    setScanningFace(true);
    setError(null);
    try {
      const canvas = document.createElement("canvas");
      const vw = videoRef.current.videoWidth || 640;
      const vh = videoRef.current.videoHeight || 480;
      canvas.width = vw;
      canvas.height = vh;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas tidak tersedia.");
      ctx.drawImage(videoRef.current, 0, 0, vw, vh);

      const detection = await detectFaceInVideo(videoRef.current, performance.now());
      if (!detection) {
        setError("Wajah tidak terdeteksi jelas atau terlalu jauh. Hadapkan wajah ke kamera dengan cahaya cukup.");
        setScanningFace(false);
        return;
      }
      setFaceDescriptor(detection.descriptor);
      setFacePreview(canvas.toDataURL("image/jpeg", 0.7));
      stopCamera();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal memindai wajah.");
    } finally {
      setScanningFace(false);
    }
  }

  function toggleConsumed(logId: string) {
    setConsumedIds((prev) => {
      const next = new Set(prev);
      if (next.has(logId)) next.delete(logId);
      else next.add(logId);
      return next;
    });
  }

  async function handleConfirmCancel() {
    if (!order) return;
    if (reason.trim().length < 5) {
      setError("Alasan pembatalan wajib diisi minimal 5 karakter.");
      return;
    }
    if (!faceDescriptor) {
      setError("Verifikasi wajah penerima cancel wajib dilakukan terlebih dahulu.");
      return;
    }

    setSubmitting(true);
    setError(null);
    const supabase = createClient();
    const { error: rpcErr } = await (supabase as any).rpc("cancel_order_validated", {
      p_order_id: order.id,
      p_reason: reason.trim(),
      p_stage: inProgress ? stage : "Belum dikerjakan",
      p_consumed_log_ids: Array.from(consumedIds),
      p_face_descriptor: faceDescriptor,
      p_refund_cash: refundCash,
    });
    setSubmitting(false);

    if (rpcErr) {
      setError(rpcErr.message);
      return;
    }

    onSuccess();
    onClose();
  }

  return (
    <Modal open={true} onClose={() => { stopCamera(); onClose(); }} title={`Batalkan Order ${order.order_number}`}>
      <div className="p-4 flex flex-col gap-3.5 max-h-[82vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <span className="font-caption text-caption font-mono text-danger-text font-semibold block">
              Validasi Pembatalan • {order.order_number}
            </span>
            <h3 className="font-body-bold text-body-bold text-text-primary truncate">
              {order.vehicle_model || order.service_package || "Order POS"}
              {order.license_plate ? ` • ${order.license_plate}` : ""}
            </h3>
          </div>
          <button
            type="button"
            onClick={() => { stopCamera(); onClose(); }}
            aria-label="Tutup"
            className="w-9 h-9 rounded-xl bg-surface-container-low text-text-secondary flex items-center justify-center shrink-0"
          >
            <Icon name="close" className="text-[18px]" />
          </button>
        </div>

        {/* 1. Apakah sudah dalam proses pengerjaan? */}
        <div className="flex flex-col gap-1.5">
          <span className="font-caption text-caption font-semibold text-text-primary">
            1. Apakah sudah dalam proses pengerjaan?
          </span>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => {
                setInProgress(false);
                setStage(STAGE_OPTIONS[0]);
              }}
              className={`h-10 rounded-[8px] border font-caption text-caption font-semibold ${
                !inProgress
                  ? "bg-primary text-white border-primary"
                  : "bg-surface text-text-secondary border-border-strong"
              }`}
            >
              Belum Dikerjakan
            </button>
            <button
              type="button"
              onClick={() => {
                setInProgress(true);
                if (stage === STAGE_OPTIONS[0]) setStage(STAGE_OPTIONS[1]);
              }}
              className={`h-10 rounded-[8px] border font-caption text-caption font-semibold ${
                inProgress
                  ? "bg-primary text-white border-primary"
                  : "bg-surface text-text-secondary border-border-strong"
              }`}
            >
              Sudah Dikerjakan
            </button>
          </div>
          {inProgress ? (
            <select
              value={stage}
              onChange={(e) => setStage(e.target.value)}
              className="h-10 px-3 rounded-[8px] border border-border-strong bg-surface font-caption text-caption text-text-primary outline-none"
            >
              {STAGE_OPTIONS.slice(1).map((opt) => (
                <option key={opt} value={opt}>
                  Sampai tahap: {opt}
                </option>
              ))}
            </select>
          ) : null}
        </div>

        {/* 2. Checklist bahan yang terpakai */}
        <div className="flex flex-col gap-1.5">
          <span className="font-caption text-caption font-semibold text-text-primary">
            2. Checklist Stok Bahan yang Sudah Digunakan
          </span>
          <p className="font-micro-badge text-micro-badge text-text-muted">
            Centang hanya bahan yang benar-benar sudah dipakai. Bahan yang tidak dicentang akan dikembalikan ke stok.
          </p>
          {loadingMaterials ? (
            <p className="font-caption text-caption text-text-muted py-2">Memuat daftar bahan...</p>
          ) : materials.length === 0 ? (
            <p className="font-caption text-caption text-text-muted rounded-lg bg-surface-variant p-2.5">
              Belum ada bahan baku yang terpotong untuk order ini.
            </p>
          ) : (
            <div className="flex flex-col gap-1.5 max-h-40 overflow-y-auto rounded-xl border border-border-subtle p-2 bg-surface-container-low/50">
              {materials.map((m) => {
                const checked = consumedIds.has(m.log_id);
                return (
                  <label
                    key={m.log_id}
                    className={`flex items-center justify-between gap-2 p-2 rounded-lg border cursor-pointer transition-colors ${
                      checked
                        ? "bg-warning-surface/70 border-amber-300"
                        : "bg-surface border-border-subtle"
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleConsumed(m.log_id)}
                        className="w-4 h-4 shrink-0"
                      />
                      <span className="font-caption text-caption text-text-primary truncate">
                        {m.material_name} {m.is_bundle ? "(Racikan)" : ""}
                      </span>
                    </div>
                    <span className="font-micro-badge text-micro-badge text-text-secondary shrink-0 tabular-nums">
                      {formatAngka(m.quantity)} {m.unit}
                    </span>
                  </label>
                );
              })}
            </div>
          )}
        </div>

        {/* 3. Alasan & Refund kas */}
        <label className="flex flex-col gap-1">
          <span className="font-caption text-caption font-semibold text-text-primary">
            3. Alasan Pembatalan <span className="text-danger-text">*</span>
          </span>
          <input
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Contoh: Pelanggan batal karena buru-buru"
            className="h-10 px-3 rounded-[8px] border border-border-strong bg-surface font-body text-body text-text-primary outline-none"
          />
        </label>

        {paidAmt > 0 ? (
          <label className="flex items-start gap-2 rounded-xl bg-warning-surface border border-amber-200 p-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={refundCash}
              onChange={(e) => setRefundCash(e.target.checked)}
              className="w-4 h-4 mt-0.5 shrink-0"
            />
            <span className="font-caption text-caption text-warning-text">
              Kembalikan dana ke pelanggan (Refund) <b>{formatRupiah(paidAmt)}</b> ({PAYMENT_LABELS[order.payment_method ?? "cash"] ?? "Tunai"}). <i>Matikan jika batal karena salah input dan uang belum/tidak dikembalikan.</i>
            </span>
          </label>
        ) : null}

        {/* 4. Verifikasi Wajah Penerima Cancel */}
        <div className="flex flex-col gap-2">
          <span className="font-caption text-caption font-semibold text-text-primary">
            4. Verifikasi Wajah Penerima Cancel <span className="text-danger-text">*</span>
          </span>
          {facePreview ? (
            <div className="flex items-center gap-3 p-2.5 rounded-xl bg-success-surface border border-emerald-200">
              <img
                src={facePreview}
                alt="Wajah penerima cancel"
                className="w-12 h-12 rounded-lg object-cover border border-emerald-300"
              />
              <div className="flex-1 min-w-0">
                <p className="font-caption text-caption font-semibold text-success-text">
                  Wajah Terpindai Siap Verifikasi
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setFaceDescriptor(null);
                    setFacePreview(null);
                    void openCamera();
                  }}
                  className="font-micro-badge text-micro-badge text-primary underline mt-0.5"
                >
                  Pindai Ulang
                </button>
              </div>
            </div>
          ) : cameraOpen ? (
            <div className="flex flex-col gap-2">
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                className="w-full h-44 object-cover rounded-xl bg-black"
              />
              <button
                type="button"
                disabled={scanningFace}
                onClick={captureFace}
                className="h-10 rounded-[8px] primary-gradient text-white font-caption text-caption font-semibold flex items-center justify-center gap-1.5 disabled:opacity-60"
              >
                <Icon name="photo_camera" className="text-[18px]" />
                {scanningFace ? "Memindai wajah..." : "Ambil Foto & Cocokkan Wajah"}
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={openCamera}
              className="h-11 rounded-[8px] border border-brand-300 bg-brand-50 text-primary font-caption text-caption font-semibold flex items-center justify-center gap-2"
            >
              <Icon name="face" className="text-[18px]" />
              Buka Kamera Verifikasi Wajah
            </button>
          )}
        </div>

        {error ? (
          <p className="rounded-[8px] bg-danger-surface border border-red-200 p-2.5 font-caption text-caption text-danger-text">
            {error}
          </p>
        ) : null}

        <button
          type="button"
          disabled={submitting || !faceDescriptor}
          onClick={handleConfirmCancel}
          className="h-11 rounded-[8px] bg-danger-base text-white font-body-bold text-body-bold flex items-center justify-center gap-2 disabled:opacity-50"
        >
          <Icon name={submitting ? "hourglass_top" : "cancel"} className="text-[18px]" />
          {submitting ? "Memproses Pembatalan..." : "Konfirmasi Batalkan Order"}
        </button>
      </div>
    </Modal>
  );
}
