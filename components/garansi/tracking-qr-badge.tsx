"use client";

import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { Icon } from "@/components/ui/icon";
import { buildTrackingQrValue } from "@/lib/coating-passport";

type Props = {
  trackingToken: string;
  compact?: boolean;
};

export function TrackingQrBadge({ trackingToken, compact = false }: Props) {
  const [qrDataUrl, setQrDataUrl] = useState<string>("");
  const [copied, setCopied] = useState(false);

  const qrValue = buildTrackingQrValue(trackingToken);

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(qrValue, {
      width: compact ? 112 : 144,
      margin: 1,
      color: { dark: "#0f172a", light: "#ffffff" },
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl("");
      });
    return () => {
      active = false;
    };
  }, [qrValue, compact]);

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(qrValue);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  }

  return (
    <div className="rounded-xl border border-brand-200/80 bg-brand-50/50 px-3 py-2.5 flex items-center gap-3">
      {qrDataUrl ? (
        <div className="bg-white p-1 rounded-lg border border-brand-200 shrink-0">
          <img
            src={qrDataUrl}
            alt={`QR Lacak ${trackingToken}`}
            width={compact ? 72 : 88}
            height={compact ? 72 : 88}
            className="block rounded"
          />
        </div>
      ) : null}
      <div className="flex-1 min-w-0 flex flex-col gap-0.5 text-left">
        <span className="font-micro-badge text-micro-badge uppercase text-brand-700 font-semibold flex items-center gap-1">
          <Icon name="qr_code_2" className="text-[14px]" />
          QR Lacak Antrean
        </span>
        <span className="font-mono font-bold text-[13px] text-text-primary truncate">
          {trackingToken}
        </span>
        <button
          type="button"
          onClick={copyCode}
          className="mt-1 self-start inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white border border-brand-200 text-[11px] font-semibold text-brand-800 hover:bg-brand-50 print:hidden"
        >
          <Icon name={copied ? "check" : "content_copy"} className="text-[13px]" />
          {copied ? "Disalin" : qrValue.startsWith("http") ? "Salin Link Lacak" : "Salin Kode"}
        </button>
      </div>
    </div>
  );
}
