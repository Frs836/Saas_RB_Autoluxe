"use client";

import { useEffect, useRef, useState } from "react";
import jsQR from "jsqr";
import { Modal } from "@/components/ui/modal";
import { Icon } from "@/components/ui/icon";
import { parseWarrantyQrPayload } from "@/lib/coating-passport";

type Props = {
  open: boolean;
  onClose: () => void;
  onDetected: (query: string) => void;
};

export function QrScannerModal({ open, onClose, onDetected }: Props) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [camError, setCamError] = useState<string | null>(null);
  const [manualText, setManualText] = useState("");

  useEffect(() => {
    if (!open) return;

    let cancelled = false;
    let rafId = 0;

    async function startCamera() {
      setCamError(null);
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" } },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }

        const BarcodeDet = (window as any).BarcodeDetector;
        const detector = BarcodeDet ? new BarcodeDet({ formats: ["qr_code"] }) : null;

        const scanFrame = async () => {
          if (cancelled) return;
          const video = videoRef.current;
          const canvas = canvasRef.current;
          if (video && video.readyState >= 2 && video.videoWidth > 0) {
            if (detector) {
              try {
                const codes = await detector.detect(video);
                if (codes?.length > 0 && codes[0].rawValue) {
                  const parsed = parseWarrantyQrPayload(String(codes[0].rawValue));
                  if (parsed) {
                    onDetected(parsed);
                    onClose();
                    return;
                  }
                }
              } catch {
                // fallback to jsQR below
              }
            }

            if (canvas) {
              canvas.width = video.videoWidth;
              canvas.height = video.videoHeight;
              const ctx = canvas.getContext("2d", { willReadFrequently: true });
              if (ctx) {
                ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
                const code = jsQR(img.data, img.width, img.height, {
                  inversionAttempts: "dontInvert",
                });
                if (code?.data) {
                  const parsed = parseWarrantyQrPayload(code.data);
                  if (parsed) {
                    onDetected(parsed);
                    onClose();
                    return;
                  }
                }
              }
            }
          }
          rafId = window.requestAnimationFrame(scanFrame);
        };

        rafId = window.requestAnimationFrame(scanFrame);
      } catch (err: any) {
        if (!cancelled) {
          setCamError(
            err?.message || "Kamera tidak dapat diakses. Gunakan input manual di bawah.",
          );
        }
      }
    }

    startCamera();

    return () => {
      cancelled = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
    };
  }, [open, onClose, onDetected]);

  function handleManualSubmit(e: React.FormEvent) {
    e.preventDefault();
    const parsed = parseWarrantyQrPayload(manualText);
    if (!parsed) return;
    onDetected(parsed);
    onClose();
  }

  return (
    <Modal open={open} onClose={onClose} title="Scan QR Garansi / Tracking">
      <div className="flex flex-col gap-3">
        {camError ? (
          <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-[13px]">
            {camError}
          </div>
        ) : (
          <div className="relative rounded-xl overflow-hidden bg-slate-950 aspect-[4/3] flex items-center justify-center">
            <video
              ref={videoRef}
              playsInline
              muted
              className="w-full h-full object-cover"
            />
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div className="w-48 h-48 rounded-2xl border-2 border-emerald-400/90 shadow-[0_0_0_9999px_rgba(15,23,42,0.35)]" />
            </div>
            <canvas ref={canvasRef} className="hidden" />
          </div>
        )}

        <form onSubmit={handleManualSubmit} className="flex gap-2">
          <input
            value={manualText}
            onChange={(e) => setManualText(e.target.value)}
            placeholder="Atau tempel URL / kode WRT-..."
            className="flex-1 h-10 px-3 rounded-[8px] border border-border-strong bg-surface font-body text-body text-text-primary"
          />
          <button
            type="submit"
            className="px-4 h-10 rounded-[8px] primary-gradient text-white text-[13px] font-semibold inline-flex items-center gap-1"
          >
            <Icon name="search" className="text-[16px]" />
            Cari
          </button>
        </form>
      </div>
    </Modal>
  );
}
