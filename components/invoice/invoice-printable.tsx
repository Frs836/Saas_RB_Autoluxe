"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { Icon } from "@/components/ui/icon";
import { Modal } from "@/components/ui/modal";
import { formatDateWib, formatRupiah, formatTimeWib } from "@/lib/format";
import { sizeLabel, whatsappLink, type VehicleSize } from "@/lib/pos";
import { isCapacitorNative } from "@/lib/capacitor-notifications";
import { Filesystem, Directory, Encoding } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { TrackingQrBadge } from "@/components/garansi/tracking-qr-badge";
import { WarrantyQrCard } from "@/components/garansi/warranty-qr-card";
import { categoryNeedsQc, detectOrderServiceCategory } from "@/lib/coating-passport";

export type InvoicePaymentItem = {
  id: string;
  amount: number;
  paymentMethod: string;
  paymentType: "dp" | "pelunasan" | "full" | string;
  createdAt: string;
  note?: string | null;
};

export type PrintableInvoiceData = {
  orderId: string;
  orderNumber: string;
  invoiceNumber: string;
  createdAt: string;
  completedAt?: string | null;
  paidAt?: string | null;
  status: string;
  paymentState: string;
  paymentMethod: string;
  totalPrice: number;
  paidAmount: number;
  payments: InvoicePaymentItem[];
  initialStage?: "dp" | "pelunasan";
  customerName: string;
  customerPhone?: string | null;
  licensePlate: string;
  vehicleModel: string;
  vehicleSize?: string | null;
  servicePackage: string;
  trackingToken?: string | null;
  branchName: string;
  branchAddress?: string | null;
  items: {
    name: string;
    quantity: number;
    price: number;
    total: number;
  }[];
  warranty?: {
    warrantyCode: string;
    startDate: string;
    endDate: string;
    status: string;
  } | null;
  maintenanceSchedules: {
    id: string;
    scheduleType: "6_month" | "12_month" | string;
    dueDate: string;
    status: "pending" | "reminded" | "completed" | "cancelled" | string;
    notes?: string | null;
  }[];
};

const PAYMENT_LABELS: Record<string, string> = {
  cash: "Tunai (Cash)",
  qris: "QRIS Payment",
  bank_transfer: "Transfer Bank",
};

export function InvoicePrintable({ data }: { data: PrintableInvoiceData }) {
  const [waModalOpen, setWaModalOpen] = useState(false);
  const [phoneInput, setPhoneInput] = useState(data.customerPhone ?? "");
  const [viewMode, setViewMode] = useState<"standard" | "svg">("svg");
  const [downloading, setDownloading] = useState(false);
  const svgIframeRef = useRef<HTMLIFrameElement | null>(null);

  const dpPayment = data.payments.find((p) => p.paymentType === "dp");
  const pelunasanPayments = data.payments.filter((p) => p.paymentType !== "dp");
  const dpAmount = dpPayment
    ? dpPayment.amount
    : data.paymentState === "partial"
      ? data.paidAmount
      : 0;
  const hasDpHistory = dpAmount > 0;

  const defaultStage: "dp" | "pelunasan" =
    data.initialStage ?? (data.paymentState === "partial" ? "dp" : "pelunasan");
  const [stage, setStage] = useState<"dp" | "pelunasan">(defaultStage);

  const isDpView = stage === "dp" || data.paymentState === "partial";
  const isPaid = !isDpView && data.paymentState === "paid";
  const pelunasanAmount = isPaid
    ? Math.max(0, data.totalPrice - dpAmount)
    : pelunasanPayments.reduce((s, p) => s + p.amount, 0);
  const balanceDue = isDpView
    ? Math.max(0, data.totalPrice - dpAmount)
    : isPaid
      ? 0
      : Math.max(0, data.totalPrice - data.paidAmount);

  const activePaymentMethod = isDpView
    ? dpPayment?.paymentMethod || data.paymentMethod
    : pelunasanPayments[pelunasanPayments.length - 1]?.paymentMethod || data.paymentMethod;

  const handlePrint = async () => {
    const stageQuery = isDpView ? "dp" : "pelunasan";
    const jobName = `Invoice-${data.orderNumber}-${isDpView ? "DP" : "Final"}`;

    if (isCapacitorNative()) {
      const bridge = (window as unknown as {
        AndroidPrintBridge?: {
          printHtml: (html: string, jobName: string) => void;
          printCurrentPage: (jobName: string) => void;
        };
      }).AndroidPrintBridge;

      if (bridge) {
        if (viewMode === "svg") {
          try {
            const res = await fetch(`/api/invoice/${data.orderId}/svg?stage=${stageQuery}`);
            const svgText = await res.text();
            const html = `<!DOCTYPE html><html><head><meta charset="utf-8"/><style>@page{size:A4;margin:0}html,body{margin:0;padding:0;width:100%;background:#fff}svg{display:block;width:100%;height:auto}</style></head><body>${svgText}</body></html>`;
            bridge.printHtml(html, jobName);
            return;
          } catch (err) {
            console.error("[Invoice] native SVG print error:", err);
          }
        }
        bridge.printCurrentPage(jobName);
        return;
      }
    }

    if (viewMode === "svg" && svgIframeRef.current?.contentWindow) {
      try {
        svgIframeRef.current.contentWindow.focus();
        svgIframeRef.current.contentWindow.print();
        return;
      } catch {
        // fallback ke window.print()
      }
    }
    window.print();
  };

  const handleDownloadSvg = async () => {
    const stageQuery = isDpView ? "dp" : "pelunasan";
    const fileName = `Invoice-${data.orderNumber}-${isDpView ? "DP" : "Final"}.svg`;
    const svgUrl = `/api/invoice/${data.orderId}/svg?stage=${stageQuery}`;

    if (isCapacitorNative()) {
      setDownloading(true);
      try {
        const res = await fetch(svgUrl);
        const svgText = await res.text();
        const saved = await Filesystem.writeFile({
          path: fileName,
          data: svgText,
          directory: Directory.Cache,
          encoding: Encoding.UTF8,
        });
        await Share.share({
          title: fileName,
          text: `Invoice ${data.invoiceNumber} - RB AUTOLUXE`,
          url: saved.uri,
          dialogTitle: "Simpan atau Bagikan Invoice SVG",
        });
      } catch (err) {
        console.error("[Invoice] native download/share error:", err);
        alert("Gagal menyimpan file di perangkat. Silakan coba Cetak / Simpan PDF.");
      } finally {
        setDownloading(false);
      }
      return;
    }

    const a = document.createElement("a");
    a.href = `${svgUrl}&download=1`;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const invoiceDate = isDpView
    ? dpPayment?.createdAt || data.createdAt
    : data.paidAt || data.completedAt || data.createdAt;
  const pkgLower = (data.servicePackage || "").toLowerCase();

  // Khusus Coating saja yang mendapatkan Garansi Resmi dan Jadwal Maintenance Berkala
  const detectedCat = detectOrderServiceCategory(
    data.servicePackage,
    data.items.map((it) => it.name),
  );
  const isCoatingOnly = categoryNeedsQc(detectedCat) || Boolean(data.warranty);

  const m6 = isCoatingOnly
    ? data.maintenanceSchedules.find((s) => s.scheduleType === "6_month")
    : undefined;
  const m12 = isCoatingOnly
    ? data.maintenanceSchedules.find((s) => s.scheduleType === "12_month")
    : undefined;

  // Format link WhatsApp draft invoice
  const shareUrl = typeof window !== "undefined" ? window.location.href : "";
  const waHeader = isDpView
    ? "INVOICE UANG MUKA (DP) RB AUTOLUXE"
    : isCoatingOnly && isPaid
      ? "INVOICE PELUNASAN & KARTU GARANSI RB AUTOLUXE"
      : isPaid
        ? "INVOICE PELUNASAN RB AUTOLUXE"
        : "TAGIHAN PEMBAYARAN RB AUTOLUXE";

  const waDraftMessage =
    `*${waHeader}*\n\n` +
    `Halo Kak *${data.customerName || "Pelanggan"}*,\n` +
    `Terima kasih telah mempercayakan perawatan kendaraan Anda di RB AUTOLUXE.\n\n` +
    `📄 *No. Invoice:* ${data.invoiceNumber}\n` +
    `🚗 *Kendaraan:* ${data.vehicleModel} (${data.licensePlate})\n` +
    `💎 *Paket Layanan:* ${data.servicePackage}\n` +
    `💵 *Total Harga:* ${formatRupiah(data.totalPrice)}\n` +
    (isDpView
      ? `✅ *DP Dibayar:* ${formatRupiah(dpAmount)}\n` +
        `⏳ *Sisa Pelunasan:* ${formatRupiah(balanceDue)}\n`
      : isPaid
        ? (dpAmount > 0
            ? `✅ *DP Awal:* ${formatRupiah(dpAmount)}\n✅ *Pelunasan:* ${formatRupiah(pelunasanAmount)}\n`
            : "") +
          `💰 *Status:* *LUNAS*\n`
        : `⏳ *Sisa Tagihan:* ${formatRupiah(balanceDue)}\n`) +
    (!isDpView && isPaid && data.warranty
      ? `🛡️ *Kode Garansi:* ${data.warranty.warrantyCode}\n` +
        `📅 *Masa Garansi:* ${formatDateWib(data.warranty.startDate)} s/d ${formatDateWib(data.warranty.endDate)}\n`
      : "") +
    (!isDpView && isPaid && m6
      ? `\n⏰ *Jadwal Perawatan Berkala:*\n` +
        `• *Bulan ke-6:* ${formatDateWib(m6.dueDate)}\n` +
        (m12 ? `• *Bulan ke-12 (1 Thn):* ${formatDateWib(m12.dueDate)}\n` : "")
      : "") +
    `\nBuka invoice resmi: ${shareUrl}\n\n` +
    `RB AUTOLUXE - Premium Automotive Care`;

  return (
    <div className="min-h-screen bg-surface-container-low pb-12 print:bg-white print:p-0 print:pb-0">
      {/* Top Action Bar - hidden when printing */}
      <header className="sticky top-0 z-40 clay-nav px-4 py-3 flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div className="flex items-center gap-2">
          <Link
            href="/invoice"
            className="w-10 h-10 rounded-[8px] border border-border bg-surface flex items-center justify-center text-text-secondary hover:bg-surface-container transition-colors"
            aria-label="Kembali ke riwayat invoice"
          >
            <Icon name="arrow_back" className="text-[20px]" />
          </Link>
          <div>
            <h1 className="font-headline-3 text-headline-3 text-text-primary">
              {data.invoiceNumber}
            </h1>
            <p className="font-caption text-caption text-text-muted">
              {data.licensePlate} · {data.customerName}
            </p>
          </div>
        </div>

        {/* Tab Toggle: Tahap Invoice (DP vs Pelunasan) jika punya riwayat DP & sudah lunas */}
        <div className="flex items-center gap-2 flex-wrap">
          {data.paymentState === "paid" && hasDpHistory && (
            <div className="flex items-center bg-amber-50 p-1 rounded-xl border border-amber-200 text-xs font-semibold">
              <button
                type="button"
                onClick={() => setStage("dp")}
                className={`px-2.5 py-1.5 rounded-lg transition-all ${
                  stage === "dp"
                    ? "bg-amber-600 text-white shadow-sm font-bold"
                    : "text-amber-800 hover:bg-amber-100"
                }`}
              >
                Nota DP (Masuk)
              </button>
              <button
                type="button"
                onClick={() => setStage("pelunasan")}
                className={`px-2.5 py-1.5 rounded-lg transition-all ${
                  stage === "pelunasan"
                    ? "bg-emerald-600 text-white shadow-sm font-bold"
                    : "text-emerald-800 hover:bg-emerald-100"
                }`}
              >
                Invoice Pelunasan
              </button>
            </div>
          )}

          {/* Tab Toggle: Standar HTML vs Canvas SVG A4 */}
          <div className="flex items-center bg-surface-container p-1 rounded-xl border border-border text-xs font-semibold">
            <button
              type="button"
              onClick={() => setViewMode("standard")}
              className={`px-3 py-1.5 rounded-lg transition-all flex items-center gap-1.5 ${
                viewMode === "standard"
                  ? "bg-brand-600 text-white shadow-sm font-bold"
                  : "text-text-secondary hover:text-text-primary"
              }`}
            >
              <Icon name="article" className="text-[16px]" />
              <span>Kop Surat A4</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode("svg")}
              className={`px-3 py-1.5 rounded-lg transition-all flex items-center gap-1.5 ${
                viewMode === "svg"
                  ? "bg-brand-600 text-white shadow-sm font-bold"
                  : "text-text-secondary hover:text-text-primary"
              }`}
            >
              <Icon name="palette" className="text-[16px]" />
              <span>Canvas SVG</span>
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={handleDownloadSvg}
            disabled={downloading}
            className="h-10 px-3.5 rounded-[8px] border border-border bg-surface hover:bg-surface-container text-text-primary font-body-bold text-caption flex items-center gap-1.5 transition-colors shadow-sm disabled:opacity-50"
            title="Unduh / Bagikan Vector SVG A4"
          >
            <Icon name="download" className="text-[18px] text-brand-600" />
            <span className="hidden md:inline">{downloading ? "Menyiapkan..." : "Unduh SVG A4"}</span>
          </button>
          <button
            type="button"
            onClick={() => setWaModalOpen(true)}
            className="h-10 px-3.5 rounded-[8px] bg-whatsapp text-white font-body-bold text-caption flex items-center gap-1.5 hover:opacity-90 transition-opacity shadow-sm"
          >
            <Icon name="chat" className="text-[18px]" />
            <span className="hidden sm:inline">Kirim ke WA</span>
          </button>
          <button
            type="button"
            onClick={handlePrint}
            className="h-10 px-4 rounded-[8px] primary-gradient clay-glow text-white font-body-bold text-caption flex items-center gap-1.5 hover:opacity-90 transition-opacity shadow-sm"
          >
            <Icon name="print" className="text-[18px]" />
            <span>Cetak / Simpan PDF</span>
          </button>
        </div>
      </header>

      {/* Tampilan Canvas SVG A4 Resmi (Figma Template) */}
      {viewMode === "svg" ? (
        <main className="max-w-4xl mx-auto my-6 px-4 print:max-w-none print:m-0 print:p-0">
          <div className="bg-white rounded-2xl shadow-xl border border-slate-200/80 p-4 sm:p-8 flex flex-col items-center gap-4 print:p-0 print:shadow-none print:border-none print:rounded-none">
            <div className="w-full flex items-center justify-between pb-3 border-b border-slate-100 text-xs text-slate-500 print:hidden">
              <span className="flex items-center gap-1.5 font-medium">
                <Icon name="verified" className="text-[16px] text-emerald-600" />
                Format Resmi Canvas A4 (Presisi Vector Figma 297x420)
              </span>
              <a
                href={`/api/invoice/${data.orderId}/svg?stage=${isDpView ? "dp" : "pelunasan"}`}
                target="_blank"
                rel="noreferrer"
                className="text-brand-600 hover:underline flex items-center gap-1 font-semibold"
              >
                Buka Tab Penuh
                <Icon name="open_in_new" className="text-[14px]" />
              </a>
            </div>

            {/* SVG Canvas Frame */}
            <div className="w-full max-w-[210mm] aspect-[297/420] shadow-md border border-slate-200 rounded-[8px] overflow-hidden bg-white print:border-none print:shadow-none print:max-w-none print:aspect-auto">
              <iframe
                ref={svgIframeRef}
                src={`/api/invoice/${data.orderId}/svg?stage=${isDpView ? "dp" : "pelunasan"}`}
                title={`Invoice ${data.invoiceNumber}`}
                className="w-full h-full border-0 print:w-[210mm] print:h-[297mm]"
              />
            </div>
          </div>
        </main>
      ) : (
        /* Main Printable A4 Document Sheet (Kop Surat Resmi RB Autoluxe) */
        <main className="max-w-4xl mx-auto my-6 px-4 print:max-w-none print:m-0 print:p-0">
        <div className="bg-white rounded-[10px] shadow-lg border border-border p-6 sm:p-10 flex flex-col gap-6 print:rounded-none print:shadow-none print:border-none print:p-3 print:gap-3 text-slate-800 [print-color-adjust:exact]">
          {/* Header Kop Surat Resmi RB Autoluxe */}
          <div className="flex flex-col gap-4">
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
              {/* Kiri: Logo RB Resmi + Alamat + Hotline + Instagram */}
              <div className="flex flex-col gap-1.5">
                <img
                  src="/templates/rba-logo.svg"
                  alt="RB Auto Luxe"
                  className="h-11 sm:h-12 w-auto object-contain object-left"
                />
                <div className="flex flex-col gap-0.5 text-[11px] text-slate-600 mt-1">
                  <p className="font-bold text-slate-800 uppercase tracking-wide">
                    {data.branchName}
                    {data.branchAddress ? ` — ${data.branchAddress}` : " — Jl. Palangkaraya, Tugu, Kec. Cimanggis, Depok"}
                  </p>
                  <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-medium text-slate-600">
                    <span>
                      <strong className="text-slate-800">Hotline:</strong> 0813 2150 0974
                    </span>
                    <span className="text-slate-300">|</span>
                    <span>
                      <strong className="text-slate-800">Instagram:</strong> @rbautoluxe
                    </span>
                  </p>
                </div>
              </div>

              {/* Kanan: Judul Jenis Invoice + Status + Nomor + Tanggal */}
              <div className="text-left sm:text-right flex flex-col sm:items-end gap-1">
                <span
                  className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-[11px] font-extrabold uppercase tracking-wider [print-color-adjust:exact] ${
                    isDpView
                      ? "bg-amber-50 text-amber-800 border-amber-300"
                      : isPaid
                        ? "bg-emerald-50 text-emerald-700 border-emerald-300"
                        : "bg-rose-50 text-rose-700 border-rose-300"
                  }`}
                >
                  <Icon
                    name={isDpView ? "payments" : isPaid ? "task_alt" : "pending"}
                    className="text-[14px]"
                  />
                  {isDpView ? "UANG MUKA (DP)" : isPaid ? "LUNAS / PAID" : "BELUM LUNAS"}
                </span>
                <p className="text-[11px] font-extrabold uppercase tracking-[0.14em] text-brand-700 mt-0.5">
                  {isDpView
                    ? "INVOICE DP / TANDA MASUK"
                    : isPaid && hasDpHistory
                      ? "INVOICE PELUNASAN"
                      : isPaid
                        ? "INVOICE PEMBAYARAN"
                        : "TAGIHAN PEMBAYARAN"}
                </p>
                <p className="text-lg font-black tracking-tight text-slate-900">
                  {data.invoiceNumber}
                </p>
                <p className="text-xs text-slate-500">
                  Tanggal: {formatDateWib(invoiceDate)} · {formatTimeWib(invoiceDate)} WIB
                </p>
              </div>
            </div>

            {/* Garis Kop Surat Luxury Double-Tone */}
            <div className="flex flex-col gap-[3px]">
              <div className="h-[3px] w-full bg-slate-900 rounded-full [print-color-adjust:exact]" />
              <div className="h-[1.5px] w-full bg-brand-600 rounded-full [print-color-adjust:exact]" />
            </div>
          </div>

          {/* Customer & Vehicle Info Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* Customer Box */}
            <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200/80 flex flex-col gap-1">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                Data Pelanggan
              </span>
              <p className="text-base font-bold text-slate-900">
                {data.customerName || "Pelanggan Terhormat"}
              </p>
              <p className="text-xs text-slate-600 flex items-center gap-1 mt-0.5">
                <Icon name="phone" className="text-[14px] text-slate-400" />
                {data.customerPhone || "-"}
              </p>
            </div>

            {/* Vehicle Box */}
            <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200/80 flex flex-col gap-1">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                Kendaraan &amp; Ukuran
              </span>
              <div className="flex items-center justify-between gap-2">
                <p className="text-base font-bold text-slate-900">
                  {data.vehicleModel || "-"}
                </p>
                <span className="px-2.5 py-0.5 rounded-lg bg-brand-50 border border-brand-200 font-bold text-xs text-brand-800 shrink-0">
                  {data.licensePlate}
                </span>
              </div>
              <p className="text-xs text-slate-600 mt-0.5">
                Kategori Size:{" "}
                <span className="font-semibold text-slate-800">
                  {data.vehicleSize ? sizeLabel(data.vehicleSize as VehicleSize) : "Standar"}
                </span>
              </p>
            </div>
          </div>

          {/* Services & Payments Table */}
          <div className="flex flex-col gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Rincian Layanan &amp; Pengerjaan
            </span>
            <div className="rounded-2xl border border-slate-200 overflow-hidden">
              <table className="w-full text-left text-sm">
                <thead className="bg-slate-100/80 text-slate-600 text-xs uppercase font-bold border-b border-slate-200">
                  <tr>
                    <th className="py-3 px-4">Deskripsi Layanan</th>
                    <th className="py-3 px-3 text-center w-20">Qty</th>
                    <th className="py-3 px-4 text-right w-36">Harga</th>
                    <th className="py-3 px-4 text-right w-36">Subtotal</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.items.length > 0 ? (
                    data.items.map((item, idx) => (
                      <tr key={idx} className="hover:bg-slate-50/50">
                        <td className="py-3 px-4 font-semibold text-slate-900">
                          {item.name}
                        </td>
                        <td className="py-3 px-3 text-center text-slate-600 font-medium">
                          {item.quantity}
                        </td>
                        <td className="py-3 px-4 text-right text-slate-600">
                          {formatRupiah(item.price)}
                        </td>
                        <td className="py-3 px-4 text-right font-bold text-slate-900">
                          {formatRupiah(item.total)}
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td className="py-3 px-4 font-semibold text-slate-900">
                        {data.servicePackage}
                      </td>
                      <td className="py-3 px-3 text-center text-slate-600 font-medium">1</td>
                      <td className="py-3 px-4 text-right text-slate-600">
                        {formatRupiah(data.totalPrice)}
                      </td>
                      <td className="py-3 px-4 text-right font-bold text-slate-900">
                        {formatRupiah(data.totalPrice)}
                      </td>
                    </tr>
                  )}
                </tbody>
                <tfoot className="bg-slate-50/80 border-t border-slate-200 text-sm">
                  <tr>
                    <td colSpan={2} rowSpan={isDpView || hasDpHistory ? 3 : 1} className="py-3 px-4 text-xs text-slate-500 align-top">
                      <div>
                        Metode Pembayaran:{" "}
                        <span className="font-semibold text-slate-800">
                          {PAYMENT_LABELS[activePaymentMethod] ?? activePaymentMethod}
                        </span>
                      </div>
                      {hasDpHistory && (
                        <div className="mt-1.5 text-[11px] text-slate-500 space-y-0.5">
                          {dpPayment && (
                            <p>
                              • DP ({PAYMENT_LABELS[dpPayment.paymentMethod] ?? dpPayment.paymentMethod}):{" "}
                              <span className="font-semibold text-slate-700">{formatRupiah(dpPayment.amount)}</span>{" "}
                              ({formatDateWib(dpPayment.createdAt)})
                            </p>
                          )}
                          {!isDpView && pelunasanPayments.map((p) => (
                            <p key={p.id}>
                              • Pelunasan ({PAYMENT_LABELS[p.paymentMethod] ?? p.paymentMethod}):{" "}
                              <span className="font-semibold text-slate-700">{formatRupiah(p.amount)}</span>{" "}
                              ({formatDateWib(p.createdAt)})
                            </p>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-right font-semibold text-slate-600">
                      Total Harga Paket
                    </td>
                    <td className="py-2.5 px-4 text-right font-bold text-slate-900 tabular-nums">
                      {formatRupiah(data.totalPrice)}
                    </td>
                  </tr>

                  {(isDpView || hasDpHistory) && (
                    <tr>
                      <td className="py-2 px-4 text-right font-semibold text-emerald-700">
                        {isDpView ? "Uang Muka (DP) Dibayar" : "DP Awal Masuk"}
                      </td>
                      <td className="py-2 px-4 text-right font-bold text-emerald-700 tabular-nums">
                        {isDpView ? `- ${formatRupiah(dpAmount)}` : formatRupiah(dpAmount)}
                      </td>
                    </tr>
                  )}

                  {isDpView ? (
                    <tr className="border-t border-slate-200 bg-amber-50/70 [print-color-adjust:exact]">
                      <td className="py-3 px-4 text-right font-black text-amber-900">
                        Sisa Tagihan (Pelunasan)
                      </td>
                      <td className="py-3 px-4 text-right text-base font-black text-amber-700 tabular-nums">
                        {formatRupiah(balanceDue)}
                      </td>
                    </tr>
                  ) : hasDpHistory ? (
                    <tr className="border-t border-slate-200 bg-emerald-50/60 [print-color-adjust:exact]">
                      <td className="py-3 px-4 text-right font-black text-emerald-900">
                        {isPaid ? "Pelunasan Dibayar (LUNAS)" : "Sisa Tagihan"}
                      </td>
                      <td className="py-3 px-4 text-right text-base font-black text-emerald-700 tabular-nums">
                        {isPaid ? formatRupiah(pelunasanAmount) : formatRupiah(balanceDue)}
                      </td>
                    </tr>
                  ) : null}
                </tfoot>
              </table>
            </div>
          </div>

          {/* Info Garansi saat masih DP */}
          {isCoatingOnly && (isDpView || !isPaid) ? (
            <div className="rounded-2xl border border-amber-200 bg-amber-50/70 p-4 flex items-start gap-3">
              <Icon name="verified_user" className="text-[20px] text-amber-600 shrink-0 mt-0.5" />
              <p className="text-xs text-amber-900 leading-relaxed">
                <strong>Catatan Garansi Coating:</strong> Sertifikat Garansi Resmi &amp; Jadwal Perawatan Berkala (6 &amp; 12 Bulan) akan diterbitkan otomatis pada <strong>Invoice Pelunasan</strong> setelah pengerjaan selesai dan pembayaran lunas 100%.
              </p>
            </div>
          ) : null}

          {data.trackingToken ? (
            <div className="max-w-sm print:max-w-xs print:break-inside-avoid">
              <TrackingQrBadge trackingToken={data.trackingToken} compact />
            </div>
          ) : null}

          {/* Footer Ketentuan Invoice & Tanda Tangan (Halaman 1) */}
          <div className="border-t border-slate-200 pt-5 mt-2 print:pt-3 print:mt-1 flex flex-col sm:flex-row items-end justify-between gap-6 print:gap-4 text-xs text-slate-500 print:break-inside-avoid">
            <div className="max-w-md flex flex-col gap-1">
              <span className="font-bold text-slate-700 uppercase tracking-wider text-[10px]">
                Ketentuan Layanan &amp; Pembayaran
              </span>
              <p className="text-[11px] leading-relaxed text-slate-500">
                1. Harap periksa kondisi kendaraan bersama petugas sebelum meninggalkan area workshop.
                <br />
                2. Barang berharga di dalam kendaraan menjadi tanggung jawab pemilik kendaraan.
                <br />
                3. Invoice digital ini merupakan bukti pembayaran sah workshop resmi RB Autoluxe.
              </p>
            </div>

            <div className="flex items-center gap-8 text-center shrink-0">
              <div className="flex flex-col items-center gap-10 print:gap-8">
                <span className="text-[10px] uppercase font-bold text-slate-400">
                  Pelanggan
                </span>
                <span className="font-semibold text-slate-800 border-t border-slate-300 pt-1 px-4">
                  {data.customerName || "Pelanggan"}
                </span>
              </div>
              <div className="flex flex-col items-center gap-10 print:gap-8">
                <span className="text-[10px] uppercase font-bold text-slate-400">
                  Workshop Manager
                </span>
                <span className="font-semibold text-slate-800 border-t border-slate-300 pt-1 px-4">
                  RB Autoluxe
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* HALAMAN 2: Khusus Coating Lunas — Sertifikat Garansi Resmi & Jadwal Maintenance */}
        {!isDpView && isPaid && isCoatingOnly && data.warranty ? (
          <div className="bg-white rounded-[10px] shadow-lg border border-border p-6 sm:p-10 flex flex-col gap-5 mt-6 print:mt-0 print:rounded-none print:shadow-none print:border-none print:p-3 print:gap-4 print:break-before-page text-slate-800 [print-color-adjust:exact]">
            <div className="flex items-center justify-between gap-4 border-b border-slate-200 pb-3">
              <div className="flex items-center gap-3">
                <img
                  src="/templates/rba-logo.svg"
                  alt="RB Auto Luxe"
                  className="h-9 w-auto object-contain object-left"
                />
                <div>
                  <p className="text-xs font-black uppercase tracking-wider text-slate-900">
                    Sertifikat Garansi &amp; Kartu Perawatan Coating
                  </p>
                  <p className="text-[11px] text-slate-500">
                    {data.branchName} • Ref Invoice {data.invoiceNumber}
                  </p>
                </div>
              </div>
              <span className="px-3 py-1 rounded-full bg-emerald-600 text-white font-mono font-bold text-xs">
                {data.warranty.warrantyCode}
              </span>
            </div>

            <div className="rounded-2xl border-2 border-emerald-300 bg-gradient-to-r from-emerald-50/90 via-teal-50/60 to-emerald-50/90 p-4 flex flex-col gap-3">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div className="flex items-center gap-2 text-emerald-800">
                  <Icon name="verified" className="text-[22px] text-emerald-600" />
                  <span className="font-black text-sm uppercase tracking-wider">
                    Sertifikat Garansi Resmi (Warranty Certificate)
                  </span>
                </div>
                <span className="text-xs font-bold text-emerald-800">
                  {data.vehicleModel || "-"} ({data.licensePlate})
                </span>
              </div>
              <p className="text-xs text-emerald-900/90 leading-relaxed">
                Kendaraan ini dilindungi garansi resmi kilau cat &amp; hydrophobic layer dari{" "}
                <span className="font-bold">{formatDateWib(data.warranty.startDate)}</span> sampai{" "}
                <span className="font-bold">{formatDateWib(data.warranty.endDate)}</span>.
                Klaim garansi berlaku di seluruh workshop resmi RB Autoluxe dengan menunjukkan kartu ini atau scan QR garansi.
              </p>
              <WarrantyQrCard
                warrantyCode={data.warranty.warrantyCode}
                startDate={data.warranty.startDate}
                endDate={data.warranty.endDate}
                status={data.warranty.status}
                compact
              />
            </div>

            <div className="rounded-2xl border border-indigo-200 bg-indigo-50/50 p-4 flex flex-col gap-3">
              <div className="flex items-center gap-2 text-indigo-900">
                <Icon name="event_repeat" className="text-[20px] text-indigo-600" />
                <span className="font-black text-sm uppercase tracking-wider">
                  Jadwal Perawatan Berkala (Periodic Maintenance)
                </span>
              </div>
              <p className="text-xs text-indigo-950/80">
                Untuk mempertahankan ketahanan coating, efek hidrofobik maksimal, dan keabsahan garansi, lakukan perawatan berkala tiap 6 bulan (toleransi keterlambatan maksimal 14 hari):
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="p-3 rounded-xl bg-white border border-indigo-100 flex flex-col gap-1">
                  <span className="self-start px-2 py-0.5 rounded-md bg-indigo-100 text-indigo-800 text-[10px] font-bold uppercase tracking-wider">
                    Perawatan I (Bulan ke-6)
                  </span>
                  <p className="text-sm font-black text-indigo-950">
                    {m6 ? formatDateWib(m6.dueDate) : "6 Bulan setelah pengerjaan"}
                  </p>
                  <p className="text-[11px] text-slate-500 leading-snug">
                    Pembersihan kerak air/jamur, deep decontamination wash, serta peremajaan layer hidrofobik.
                  </p>
                </div>

                <div className="p-3 rounded-xl bg-white border border-indigo-100 flex flex-col gap-1">
                  <span className="self-start px-2 py-0.5 rounded-md bg-purple-100 text-purple-800 text-[10px] font-bold uppercase tracking-wider">
                    Perawatan II (Bulan ke-12 / 1 Thn)
                  </span>
                  <p className="text-sm font-black text-purple-950">
                    {m12 ? formatDateWib(m12.dueDate) : "12 Bulan setelah pengerjaan"}
                  </p>
                  <p className="text-[11px] text-slate-500 leading-snug">
                    Inspeksi tahunan ketebalan coating, evaluasi garansi, &amp; re-coating top protection layer.
                  </p>
                </div>
              </div>
            </div>

            <div className="border-t border-slate-200 pt-4 flex flex-col sm:flex-row items-end justify-between gap-4 text-xs text-slate-500">
              <div className="max-w-md flex flex-col gap-1">
                <span className="font-bold text-slate-700 uppercase tracking-wider text-[10px]">
                  Ketentuan Garansi Coating
                </span>
                <p className="text-[11px] leading-relaxed text-slate-500">
                  1. Garansi mencakup pengelupasan lapisan coating dan penurunan signifikan efek tolak air (hydrophobic).
                  <br />
                  2. Hindari mencuci kendaraan dengan sampo cuci piring/deterjen keras atau spons kasar.
                  <br />
                  3. Scan QR Garansi di atas kapan saja untuk melihat logbook siklus perawatan 6 bulanan lengkap.
                </p>
              </div>
              <div className="flex flex-col items-center gap-8 text-center shrink-0">
                <span className="text-[10px] uppercase font-bold text-slate-400">
                  Pengesahan QC / Workshop Manager
                </span>
                <span className="font-semibold text-slate-800 border-t border-slate-300 pt-1 px-5">
                  RB Autoluxe Official
                </span>
              </div>
            </div>
          </div>
        ) : null}
      </main>
      )}

      {/* Modal Kirim WhatsApp Draft */}
      {waModalOpen && (
        <Modal
          open={waModalOpen}
          onClose={() => setWaModalOpen(false)}
          title="Kirim Draft Invoice & Garansi"
        >
          <label className="flex flex-col gap-1.5">
            <span className="font-caption text-caption text-text-secondary">
              Nomor WhatsApp Tujuan
            </span>
            <input
              type="tel"
              value={phoneInput}
              onChange={(e) => setPhoneInput(e.target.value)}
              placeholder="08123456789"
              className="h-11 px-3.5 rounded-[8px] border border-border bg-surface font-body text-body text-text-primary outline-none focus:border-brand-500 focus:ring-1 focus:ring-brand-500"
            />
            <span className="text-[11px] text-text-muted">
              Dapat berupa nomor pelanggan atau nomor kasir/admin.
            </span>
          </label>

          <div className="p-3 rounded-[8px] bg-surface-container-low text-xs text-text-secondary whitespace-pre-wrap max-h-48 overflow-y-auto border border-border">
            {waDraftMessage}
          </div>

          <div className="flex gap-2 justify-end pt-2">
            <button
              type="button"
              onClick={() => setWaModalOpen(false)}
              className="h-11 px-4 rounded-[8px] border border-border bg-surface text-text-secondary font-body-bold text-caption hover:bg-surface-container transition-colors"
            >
              Batal
            </button>
            <a
              href={whatsappLink(phoneInput.trim(), waDraftMessage)}
              target="_blank"
              rel="noreferrer"
              onClick={() => setWaModalOpen(false)}
              className={`h-11 px-5 rounded-[8px] font-body-bold text-caption text-white flex items-center gap-2 hover:opacity-90 transition-opacity shadow-sm ${
                phoneInput.trim() ? "bg-whatsapp" : "bg-surface-container text-text-muted pointer-events-none opacity-50"
              }`}
            >
              <Icon name="send" className="text-[18px]" />
              Kirim via WhatsApp
            </a>
          </div>
        </Modal>
      )}
    </div>
  );
}
