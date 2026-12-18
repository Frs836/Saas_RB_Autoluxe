"use client";

import Link from "next/link";
import { Icon } from "@/components/ui/icon";
import { formatRupiahShort } from "@/lib/format";

export type DailyChartPoint = {
  label: string;
  value: number;
};

export function DashboardQuickWidgets({
  canPos,
  canQueue,
  canCommission,
  canCommissionSelf,
  canAuditLog,
  isMaintainer,
  chartTitle,
  chartPoints,
  totalValue,
}: {
  canPos: boolean;
  canQueue: boolean;
  canCommission: boolean;
  canCommissionSelf: boolean;
  canAuditLog: boolean;
  isMaintainer: boolean;
  chartTitle: string;
  chartPoints: DailyChartPoint[];
  totalValue: number;
}) {
  const showChart = (canCommission || canCommissionSelf) && chartPoints.length > 0;
  const maxVal = Math.max(1, ...chartPoints.map((p) => p.value));
  const width = 320;
  const height = 84;
  const padX = 12;
  const padY = 10;
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;

  const coords = chartPoints.map((pt, idx) => {
    const x =
      chartPoints.length <= 1
        ? width / 2
        : padX + (idx / (chartPoints.length - 1)) * innerW;
    const y = padY + innerH - (pt.value / maxVal) * innerH;
    return { x, y, ...pt };
  });

  const polylinePoints = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ");
  const areaPoints =
    coords.length > 0
      ? `${coords[0].x.toFixed(1)},${height - padY} ${polylinePoints} ${coords[coords.length - 1].x.toFixed(1)},${height - padY}`
      : "";

  const komisiHref = canCommission ? "/komisi" : "/komisi/saya";

  return (
    <section className="col-span-2 lg:col-span-4 flex flex-col gap-3">
      {/* Widget Shortcut Bar (Mobile / Tablet / Desktop) */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        {canPos && (
          <Link
            href="/pos"
            className="clay-card rounded-[10px] p-3 flex items-center gap-2.5 border border-brand-200/70 hover:bg-brand-50/60 transition-colors"
          >
            <div className="w-10 h-10 rounded-[8px] primary-gradient text-white flex items-center justify-center shrink-0">
              <Icon name="point_of_sale" className="text-[20px]" />
            </div>
            <div className="min-w-0">
              <p className="font-body-bold text-[13px] text-text-primary truncate">POS Kasir</p>
              <p className="font-caption text-[11px] text-text-muted truncate">Input order cepat</p>
            </div>
          </Link>
        )}

        {canQueue && (
          <Link
            href="/pos/orders"
            className="clay-card rounded-[10px] p-3 flex items-center gap-2.5 border border-sky-200/70 hover:bg-sky-50/60 transition-colors"
          >
            <div className="w-10 h-10 rounded-[8px] bg-sky-600 text-white flex items-center justify-center shrink-0">
              <Icon name="format_list_bulleted" className="text-[20px]" />
            </div>
            <div className="min-w-0">
              <p className="font-body-bold text-[13px] text-text-primary truncate">Detail Antrean</p>
              <p className="font-caption text-[11px] text-text-muted truncate">Pantau unit aktif</p>
            </div>
          </Link>
        )}

        {(canCommission || canCommissionSelf) && (
          <Link
            href={komisiHref}
            className="clay-card rounded-[10px] p-3 flex items-center gap-2.5 border border-emerald-200/70 hover:bg-emerald-50/60 transition-colors"
          >
            <div className="w-10 h-10 rounded-[8px] bg-emerald-600 text-white flex items-center justify-center shrink-0">
              <Icon name="show_chart" className="text-[20px]" />
            </div>
            <div className="min-w-0">
              <p className="font-body-bold text-[13px] text-text-primary truncate">Statistik Komisi</p>
              <p className="font-caption text-[11px] text-text-muted truncate">Tren &amp; grafik</p>
            </div>
          </Link>
        )}

        {(isMaintainer || canAuditLog) && (
          <Link
            href="/laporan/aktivitas"
            className="clay-card rounded-[10px] p-3 flex items-center gap-2.5 border border-indigo-200/70 hover:bg-indigo-50/60 transition-colors"
          >
            <div className="w-10 h-10 rounded-[8px] bg-indigo-600 text-white flex items-center justify-center shrink-0">
              <Icon name="terminal" className="text-[20px]" />
            </div>
            <div className="min-w-0">
              <p className="font-body-bold text-[13px] text-text-primary truncate">Detail Log</p>
              <p className="font-caption text-[11px] text-text-muted truncate">Audit &amp; Error Log</p>
            </div>
          </Link>
        )}
      </div>

      {/* Widget Grafik Garis Komisi 7 Hari */}
      {showChart && (
        <Link
          href={komisiHref}
          className="clay-card rounded-[10px] p-4 flex flex-col gap-2 hover:border-brand-300 transition-colors"
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <span className="font-caption text-[11px] font-bold uppercase tracking-wider text-text-muted">
                {chartTitle}
              </span>
              <p className="font-headline-2 text-headline-2 text-primary tabular-nums">
                {formatRupiahShort(totalValue)}
              </p>
            </div>
            <span className="px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-bold flex items-center gap-1">
              <Icon name="trending_up" className="text-[14px]" />
              7 Hari Terakhir
            </span>
          </div>

          <div className="w-full overflow-hidden">
            <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-24 overflow-visible">
              <defs>
                <linearGradient id="rbaChartArea" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#2563eb" stopOpacity="0.28" />
                  <stop offset="100%" stopColor="#2563eb" stopOpacity="0.02" />
                </linearGradient>
              </defs>
              {areaPoints && <polygon points={areaPoints} fill="url(#rbaChartArea)" />}
              {polylinePoints && (
                <polyline
                  fill="none"
                  stroke="#1d4ed8"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  points={polylinePoints}
                />
              )}
              {coords.map((c, idx) => (
                <g key={idx}>
                  <circle cx={c.x} cy={c.y} r="3.5" fill="#ffffff" stroke="#1d4ed8" strokeWidth="2" />
                  <text
                    x={c.x}
                    y={height + 2}
                    textAnchor="middle"
                    fontSize="8.5"
                    fill="#64748b"
                  >
                    {c.label}
                  </text>
                </g>
              ))}
            </svg>
          </div>
        </Link>
      )}
    </section>
  );
}
