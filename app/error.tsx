"use client";

import { useEffect } from "react";
import { Icon } from "@/components/ui/icon";

export default function GlobalAppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    void fetch("/api/telemetry/error", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source: "next.error_boundary",
        message: error.message || "Terjadi kesalahan halaman",
        stack: error.stack ?? null,
        path: typeof window !== "undefined" ? window.location.pathname : null,
        metadata: { digest: error.digest ?? null },
      }),
    }).catch(() => {});
  }, [error]);

  return (
    <div className="min-h-screen flex items-center justify-center p-6 bg-background">
      <div className="clay-card rounded-[12px] p-6 max-w-md w-full flex flex-col items-center text-center gap-3">
        <div className="w-12 h-12 rounded-full bg-danger-surface text-danger-text flex items-center justify-center">
          <Icon name="error" className="text-[26px]" />
        </div>
        <h2 className="font-headline-2 text-headline-2 text-text-primary">
          Terjadi Kesalahan Sistem
        </h2>
        <p className="font-caption text-caption text-text-secondary">
          Laporan error otomatis sudah dikirim ke Maintainer. Ketuk tombol di bawah untuk memuat ulang halaman.
        </p>
        <button
          type="button"
          onClick={() => reset()}
          className="h-11 px-5 rounded-[8px] primary-gradient text-white font-body-bold text-body-bold"
        >
          Muat Ulang Halaman
        </button>
      </div>
    </div>
  );
}
