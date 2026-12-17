"use client";

import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { Icon } from "@/components/ui/icon";
import { formatDateWib } from "@/lib/format";
import { buildWarrantyQrValue } from "@/lib/coating-passport";

type Props = {
  warrantyCode: string;
  startDate: string;
  endDate: string;
  status: string;
  packageTier?: string | null;
  warrantyYears?: number | null;
  applicationAreas?: string[] | null;
  qcByName?: string | null;
  compact?: boolean;
};

export function WarrantyQrCard({
  warrantyCode,
  startDate,
  endDate,
  status,
  packageTier,
  warrantyYears,
  applicationAreas,
  qcByName,
  compact = false,
}: Props) {
  const [qrDataUrl, setQrDataUrl] = useState<string>("");
  const [copied, setCopied] = useState<"code" | "link" | null>(null);

  const qrValue = buildWarrantyQrValue(warrantyCode);
  const hasPublicUrl = qrValue.startsWith("http");

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(qrValue, {
      width: compact ? 136 : 168,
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

  async function copyText(type: "code" | "link") {
    try {
      await navigator.clipboard.writeText(type === "code" ? warrantyCode : qrValue);
      setCopied(type);
      window.setTimeout(() => setCopied(null), 1800);
    } catch {
      // ignore clipboard error
    }
  }

  const tierLabel =
    packageTier === "graphene"
      ? "Graphene Package"
      : packageTier === "premium"
        ? "Premium Package"
        : packageTier === "light"
          ? "Light Package"
          : null;

  return (
    <div className="rounded-xl bg-success-surface/80 border border-emerald-200 px-3.5 py-3 flex flex-col sm:flex-row items-start sm:items-center gap-3.5">
      {qrDataUrl ? (
        <div className="bg-white p-1.5 rounded-lg border border-emerald-200 shrink-0 shadow-xs">
          <img
            src={qrDataUrl}
            alt={`QR Garansi ${warrantyCode}`}
            width={compact ? 96 : 116}
            height={compact ? 96 : 116}
            className="block rounded"
          />
        </div>
      ) : null}

      <div className="flex-1 min-w-0 flex flex-col gap-1 text-success-text">
        <div className="flex flex-wrap items-center gap-1.5">
          <Icon name="verified" className="text-[18px]" />
          <span className="font-body-bold text-body-bold font-mono tracking-wide">
            {warrantyCode}
          </span>
          {tierLabel ? (
            <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
              {tierLabel}
              {warrantyYears ? ` • ${warrantyYears} Thn` : ""}
            </span>
          ) : null}
          <span className="text-[11px] uppercase font-semibold px-1.5 py-0.5 rounded bg-white/80 text-emerald-800">
            {status}
          </span>
        </div>

        <span className="font-caption text-caption">
          Berlaku {formatDateWib(startDate)} s/d {formatDateWib(endDate)}
        </span>

        {applicationAreas && applicationAreas.length > 0 ? (
          <span className="font-micro-badge text-micro-badge text-emerald-900/80">
            Area: {applicationAreas.join(", ")}
          </span>
        ) : null}

        {qcByName ? (
          <span className="font-micro-badge text-micro-badge text-emerald-900/75">
            QC Pengesahan: {qcByName}
          </span>
        ) : null}

        <div className="flex flex-wrap items-center gap-1.5 mt-1 print:hidden">
          <button
            type="button"
            onClick={() => copyText("code")}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-white text-emerald-900 border border-emerald-200 text-[11px] font-semibold hover:bg-emerald-50 transition-colors"
          >
            <Icon name={copied === "code" ? "check" : "content_copy"} className="text-[14px]" />
            {copied === "code" ? "Kode Disalin" : "Salin Kode"}
          </button>
          {hasPublicUrl ? (
            <button
              type="button"
              onClick={() => copyText("link")}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-white text-emerald-900 border border-emerald-200 text-[11px] font-semibold hover:bg-emerald-50 transition-colors"
            >
              <Icon name={copied === "link" ? "check" : "link"} className="text-[14px]" />
              {copied === "link" ? "Link Disalin" : "Salin Link Web"}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
