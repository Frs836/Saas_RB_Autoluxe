"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { ThermalPrintButton } from "@/components/pos/thermal-print-button";
import { Icon } from "@/components/ui/icon";
import { formatDateWib, formatRupiah, formatTimeWib } from "@/lib/format";
import { sizeLabel, whatsappLink, type VehicleSize } from "@/lib/pos";
import type { ThermalReceipt } from "@/lib/thermal";
import { MaintenanceReminderPanel } from "@/components/invoice/maintenance-reminder-panel";
import type { MaintenanceScheduleItem } from "@/app/actions/maintenance-schedule";

export type InvoiceRow = {
  id: string;
  orderId: string;
  invoiceNumber: string;
  totalPrice: number;
  paymentMethod: string;
  paymentState: string;
  status: string;
  customerName: string;
  customerPhone: string;
  licensePlate: string;
  vehicleModel: string;
  vehicleSize: string;
  servicePackage: string;
  issuedAt: string;
  branchName: string;
  /** Nomor WA saran & keluhan untuk struk thermal, format "628xxx". */
  complaintWa?: string | null;
  trackingToken: string;
  items: { name: string; quantity: number; total: number }[];
};

const STATUS_LABEL: Record<string, string> = {
  queued: "Antre",
  in_progress: "Pengerjaan",
  qc_review: "Quality Control",
  completed: "Selesai",
  menunggu_diambil: "Siap Diambil",
  diserahkan: "Diserahkan",
  cancelled: "Dibatalkan",
};

const PAYMENT_LABEL: Record<string, string> = {
  cash: "Tunai",
  qris: "QRIS",
  bank_transfer: "Transfer Bank",
};

function toReceipt(row: InvoiceRow): ThermalReceipt {
  return {
    branchName: row.branchName,
    orderNumber: row.invoiceNumber,
    vehicleModel: row.vehicleModel,
    licensePlate: row.licensePlate,
    customerName: row.customerName,
    items: row.items,
    total: row.totalPrice,
    paymentMethod: PAYMENT_LABEL[row.paymentMethod] ?? row.paymentMethod,
    paid: row.paymentState === "paid",
    trackingUrl: row.trackingToken
      ? `${typeof window === "undefined" ? "" : window.location.origin}/track/${row.trackingToken}`
      : "",
    complaintWa: row.complaintWa ?? null,
  };
}

/**
 * Daftar invoice dengan pencarian dan cetak ulang.
 *
 * Kolom pencarian menyaring nomor invoice, nomor order, plat, dan nama
 * pelanggan sekaligus, karena kasir hanya mengingat satu dari keempatnya
 * ketika pelanggan datang minta salinan nota.
 */
export function InvoiceHistory({
  invoices,
  schedules = [],
}: {
  invoices: InvoiceRow[];
  schedules?: MaintenanceScheduleItem[];
}) {
  const [activeTab, setActiveTab] = useState<"invoice" | "maintenance">("invoice");
  const [cari, setCari] = useState("");
  const [terbuka, setTerbuka] = useState<string | null>(null);

  const tersaring = useMemo(() => {
    const q = cari.trim().toLowerCase();
    if (!q) return invoices;
    return invoices.filter((row) =>
      [
        row.invoiceNumber,
        row.licensePlate,
        row.customerName,
        row.servicePackage,
      ]
        .join(" ")
        .toLowerCase()
        .includes(q),
    );
  }, [invoices, cari]);

  const totalNilai = tersaring.reduce((sum, row) => sum + row.totalPrice, 0);
  const belumLunas = tersaring.filter((r) => r.paymentState === "unpaid").length;

  return (
    <main className="flex-1 px-gutter pt-4 pb-nav-plain lg:pb-8 flex flex-col gap-3 lg:max-w-4xl lg:mx-auto lg:px-6">
      {/* Tab Switcher */}
      <div className="flex bg-surface p-1 rounded-[10px] clay-card gap-1">
        <button
          type="button"
          onClick={() => setActiveTab("invoice")}
          className={`flex-1 py-2.5 rounded-[8px] font-body-bold text-caption flex items-center justify-center gap-2 transition-all ${
            activeTab === "invoice"
              ? "primary-gradient clay-glow text-white"
              : "text-text-secondary hover:bg-surface-container"
          }`}
        >
          <Icon name="receipt_long" className="text-[18px]" />
          <span>Riwayat Invoice ({invoices.length})</span>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("maintenance")}
          className={`flex-1 py-2.5 rounded-[8px] font-body-bold text-caption flex items-center justify-center gap-2 transition-all ${
            activeTab === "maintenance"
              ? "primary-gradient clay-glow text-white"
              : "text-text-secondary hover:bg-surface-container"
          }`}
        >
          <Icon name="event_repeat" className="text-[18px]" />
          <span>Pengingat Perawatan ({schedules.length})</span>
        </button>
      </div>

      {activeTab === "maintenance" ? (
        <MaintenanceReminderPanel schedules={schedules} />
      ) : (
        <>
          {invoices.length === 0 ? (
            <div className="clay-card rounded-[10px] p-8 flex flex-col items-center text-center gap-2">
              <Icon name="receipt_long" className="text-[40px] text-text-muted" />
              <p className="font-body text-body text-text-secondary">
                Belum ada invoice yang tercatat.
              </p>
            </div>
          ) : (
            <>
      <div className="grid grid-cols-3 gap-2">
        <div className="clay-card rounded-[10px] p-3 flex flex-col items-center gap-0.5">
          <span className="font-headline-2 text-headline-2 text-text-primary tabular-nums">
            {tersaring.length}
          </span>
          <span className="font-caption text-caption text-text-muted">Invoice</span>
        </div>
        <div className="clay-card rounded-[10px] p-3 flex flex-col items-center gap-0.5">
          <span className="font-headline-2 text-headline-2 text-brand-600 tabular-nums">
            {formatRupiah(totalNilai)}
          </span>
          <span className="font-caption text-caption text-text-muted">Total</span>
        </div>
        <div className="clay-card rounded-[10px] p-3 flex flex-col items-center gap-0.5">
          <span className="font-headline-2 text-headline-2 text-warning-text tabular-nums">
            {belumLunas}
          </span>
          <span className="font-caption text-caption text-text-muted">Belum Lunas</span>
        </div>
      </div>

      <div className="relative">
        <Icon
          name="search"
          className="absolute left-3.5 top-1/2 -translate-y-1/2 text-text-muted text-[20px]"
        />
        <input
          value={cari}
          onChange={(e) => setCari(e.target.value)}
          type="search"
          placeholder="Cari nomor invoice, plat, atau nama..."
          className="w-full h-11 pl-11 pr-4 rounded-[8px] border border-border bg-surface text-body text-text-primary outline-none focus:border-brand-500 focus:ring-1 focus:ring-brand-500"
        />
      </div>

      {tersaring.length === 0 ? (
        <div className="clay-card rounded-[10px] p-6 flex flex-col items-center text-center gap-2">
          <Icon name="inventory_2" className="text-[32px] text-text-muted" />
          <p className="font-body text-body text-text-secondary">
            Tidak ada invoice yang cocok dengan pencarian ini.
          </p>
        </div>
      ) : null}

      {tersaring.map((row) => {
        const terbukaBaris = terbuka === row.id;
        return (
          <article key={row.id} className="clay-card rounded-[10px] p-4 flex flex-col gap-2.5">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="font-body-bold text-body-bold text-text-primary">
                  {row.invoiceNumber}
                </p>
                <p className="font-caption text-caption text-text-muted">
                  {row.issuedAt
                    ? `${formatDateWib(row.issuedAt)} • ${formatTimeWib(row.issuedAt)} WIB`
                    : "-"}
                </p>
              </div>
              <span
                className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-[6px] border font-caption text-caption shrink-0 ${
                  row.paymentState === "paid"
                    ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                    : row.paymentState === "partial"
                      ? "bg-sky-50 text-sky-700 border-sky-200"
                      : "bg-amber-50 text-amber-700 border-amber-200"
                }`}
              >
                <Icon
                  name={row.paymentState === "paid" ? "task_alt" : row.paymentState === "partial" ? "payments" : "pending"}
                  className="text-[14px]"
                />
                {row.paymentState === "paid" ? "Lunas" : row.paymentState === "partial" ? "DP / Sebagian" : "Belum Lunas"}
              </span>
            </div>

            <div className="flex items-baseline justify-between gap-2">
              <span className="font-caption text-caption text-text-secondary truncate">
                {row.licensePlate} · {row.customerName}
              </span>
              <span className="font-body-bold text-body-bold text-text-primary tabular-nums shrink-0">
                {formatRupiah(row.totalPrice)}
              </span>
            </div>

            <div className="flex flex-wrap gap-1.5">
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[6px] border border-border bg-surface-container font-micro-badge text-micro-badge text-text-secondary">
                {STATUS_LABEL[row.status] ?? row.status}
              </span>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[6px] border border-border bg-surface-container font-micro-badge text-micro-badge text-text-secondary">
                {PAYMENT_LABEL[row.paymentMethod] ?? row.paymentMethod}
              </span>
              {row.vehicleSize ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[6px] border border-border bg-surface-container font-micro-badge text-micro-badge text-text-secondary">
                  {sizeLabel(row.vehicleSize as VehicleSize)}
                </span>
              ) : null}
            </div>

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => setTerbuka(terbukaBaris ? null : row.id)}
                className="flex-1 min-h-11 rounded-[8px] border border-border bg-surface text-text-secondary font-caption text-caption flex items-center justify-center gap-1.5 hover:bg-surface-container transition-colors"
              >
                <Icon name="expand_more" className={`text-[18px] ${terbukaBaris ? "rotate-180" : ""}`} />
                {terbukaBaris ? "Tutup" : "Rincian"}
              </button>
              <Link
                href={`/invoice/${row.orderId}`}
                className="flex-1 min-h-11 rounded-[8px] primary-gradient clay-glow text-white font-caption text-caption flex items-center justify-center gap-1.5 hover:opacity-90 transition-opacity"
              >
                <Icon name="description" className="text-[18px]" />
                PDF &amp; Garansi
              </Link>
              <a
                href={`/pos/orders/${row.orderId}`}
                className="flex-1 min-h-11 rounded-[8px] border border-brand-200 bg-brand-50 text-brand-700 font-caption text-caption flex items-center justify-center gap-1.5 hover:bg-brand-100 transition-colors"
              >
                <Icon name="receipt_long" className="text-[18px]" />
                Order
              </a>
              {row.customerPhone ? (
                <a
                  href={whatsappLink(
                    row.customerPhone,
                    `Halo ${row.customerName}, berikut salinan invoice ${row.invoiceNumber} dari RB Autoluxe. Nominal ${formatRupiah(row.totalPrice)}${
                      row.trackingToken
                        ? `. Lacak status: ${typeof window !== "undefined" ? window.location.origin : ""}/track/${row.trackingToken}`
                        : ""
                    }`,
                  )}
                  target="_blank"
                  rel="noreferrer"
                  className="min-h-11 w-11 rounded-[8px] border border-emerald-200 bg-emerald-50 text-emerald-700 font-caption text-caption flex items-center justify-center hover:bg-emerald-100 transition-colors shrink-0"
                  aria-label="Kirim ke WhatsApp"
                >
                  <Icon name="chat" className="text-[18px]" />
                </a>
              ) : null}
            </div>

            {terbukaBaris ? (
              <div className="pt-3 mt-1 border-t border-border flex flex-col gap-3">
                <div className="grid grid-cols-2 gap-2">
                  <div className="rounded-[8px] bg-surface-container-low border border-border p-2.5">
                    <p className="font-micro-badge text-micro-badge text-text-muted">
                      Kendaraan
                    </p>
                    <p className="font-body-bold text-caption text-text-primary">
                      {row.vehicleModel}
                    </p>
                  </div>
                  <div className="rounded-[8px] bg-surface-container-low border border-border p-2.5">
                    <p className="font-micro-badge text-micro-badge text-text-muted">
                      Paket Layanan
                    </p>
                    <p className="font-body-bold text-caption text-text-primary">
                      {row.servicePackage}
                    </p>
                  </div>
                </div>

                {row.items.length > 0 ? (
                  <div className="flex flex-col gap-1.5">
                    <p className="font-body-bold text-caption text-text-secondary">
                      Rincian
                    </p>
                    {row.items.map((item, idx) => (
                      <div
                        key={`${row.id}-item-${idx}`}
                        className="flex items-center justify-between gap-2"
                      >
                        <span className="font-caption text-caption text-text-secondary truncate">
                          {item.quantity}x {item.name}
                        </span>
                        <span className="font-caption text-caption text-text-primary tabular-nums shrink-0">
                          {formatRupiah(item.total)}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="font-caption text-caption text-text-muted">
                    Rincian item tidak tersedia untuk invoice ini.
                  </p>
                )}

                <div className="flex flex-col gap-2">
                  <p className="font-body-bold text-caption text-text-secondary">
                    Cetak &amp; Bagikan
                  </p>
                  <Link
                    href={`/invoice/${row.orderId}`}
                    className="min-h-11 rounded-[8px] primary-gradient clay-glow text-white font-body-bold text-caption flex items-center justify-center gap-2 hover:opacity-90 transition-opacity"
                  >
                    <Icon name="description" className="text-[18px]" />
                    Buka &amp; Cetak Invoice PDF A4 (Garansi + Jadwal Perawatan)
                  </Link>
                  <ThermalPrintButton
                    receipt={toReceipt(row)}
                    label="Cetak struk kasir"
                  />
                  {row.customerPhone ? (
                    <a
                      href={whatsappLink(
                        row.customerPhone,
                        `Halo ${row.customerName}, berikut salinan invoice ${row.invoiceNumber} dari RB Autoluxe. Nominal ${formatRupiah(row.totalPrice)}${
                          row.trackingToken
                            ? `. Lacak status: ${typeof window !== "undefined" ? window.location.origin : ""}/track/${row.trackingToken}`
                            : ""
                        }`,
                      )}
                      target="_blank"
                      rel="noreferrer"
                      className="min-h-11 rounded-[8px] border border-emerald-200 bg-emerald-50 text-emerald-700 font-caption text-caption flex items-center justify-center gap-1.5 hover:bg-emerald-100 transition-colors"
                    >
                      <Icon name="chat" className="text-[18px]" />
                      Kirim ulang ke WhatsApp
                    </a>
                  ) : null}
                </div>
              </div>
            ) : null}
          </article>
        );
      })}
            </>
          )}
        </>
      )}
    </main>
  );
}