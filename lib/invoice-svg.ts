import fs from "fs";
import path from "path";
import { formatRupiah, formatDateWib } from "@/lib/format";

export type SvgInvoiceItem = {
  name: string;
  size?: string | null;
  quantity: number;
  price: number;
  total: number;
};

export type SvgInvoiceData = {
  orderId: string;
  orderNumber: string;
  invoiceNumber: string;
  invoiceStageLabel?: string;
  createdAt: string;
  paidAt?: string | null;
  completedAt?: string | null;
  customerName: string;
  customerPhone?: string | null;
  customerAddress?: string | null;
  vehicleModel: string;
  licensePlate: string;
  vehicleSize?: string | null;
  servicePackage: string;
  totalPrice: number;
  downPayment?: number | null;
  balanceDue?: number | null;
  paymentMethod?: string | null;
  paymentState?: string | null;
  branchName?: string | null;
  branchAddress?: string | null;
  hotline?: string | null;
  trackingToken?: string | null;
  trackingQrDataUrl?: string | null;
  warrantyCode?: string | null;
  warrantyQrDataUrl?: string | null;
  items?: SvgInvoiceItem[];
};

function escapeXml(str: string | null | undefined): string {
  if (!str) return "-";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function replacePathById(svgText: string, pathId: string, replacement: string): string {
  const escapedId = pathId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`<path\\s+[^>]*id=["\']${escapedId}["\'][^>]*\\/?>`, "g");
  return svgText.replace(pattern, replacement);
}

/**
 * Membaca template Invoice.svg A4 resmi dan menginjeksi data order dinamis.
 * Menghasilkan dokumen SVG utuh siap diexport (PDF / SVG / Cetak Langsung).
 */
export function generateInvoiceSvg(data: SvgInvoiceData): string {
  // Cek lokasi template
  const primaryTemplatePath = path.join(process.cwd(), "public", "templates", "invoice-template.svg");
  const fallbackTemplatePath = path.join(process.cwd(), "Invoice.svg");

  let svgTemplate = "";
  if (fs.existsSync(primaryTemplatePath)) {
    svgTemplate = fs.readFileSync(primaryTemplatePath, "utf-8");
  } else if (fs.existsSync(fallbackTemplatePath)) {
    svgTemplate = fs.readFileSync(fallbackTemplatePath, "utf-8");
  } else {
    throw new Error("Template Invoice.svg tidak ditemukan di server");
  }

  let svg = svgTemplate;

  // 0. Sisipkan Logo RB Resmi di Header (x:13, y:10, w:107.25, h:39)
  try {
    const logoB64File = path.join(process.cwd(), "public", "templates", "rba-logo-b64.txt");
    const logoPngFile = path.join(process.cwd(), "logo rb", "logo rb invoce.png");
    let logoB64 = "";
    if (fs.existsSync(logoB64File)) {
      logoB64 = fs.readFileSync(logoB64File, "utf-8").trim();
    } else if (fs.existsSync(logoPngFile)) {
      logoB64 = fs.readFileSync(logoPngFile).toString("base64");
    }

    if (logoB64) {
      const dynamicLogoSvg = `<g id="logo-rb-header">
    <image x="13" y="10" width="107.25" height="39" href="data:image/png;base64,${logoB64}" preserveAspectRatio="xMidYMid meet"/>
  </g>`;
      // Ganti grup logo rb lama dengan logo rb resmi
      svg = svg.replace(/<g id="logo rb"[\s\S]*?<\/g>\s*<\/g>\s*<\/g>/, dynamicLogoSvg);
    }
  } catch (err) {
    console.error("[generateInvoiceSvg] Gagal memuat logo RB:", err);
  }

  // Tanggal Invoice
  const rawDate = data.paidAt || data.completedAt || data.createdAt || new Date().toISOString();
  let dateFormatted = "";
  try {
    dateFormatted = formatDateWib(rawDate);
  } catch {
    dateFormatted = new Date().toLocaleDateString("id-ID", { day: "2-digit", month: "short", year: "numeric" });
  }

  // 1. Ganti Header "Nama Pemilik" dengan Nomor Invoice Resmi & Stage Label
  const invoiceNoText = `<g id="dynamic-invoice-no">
    <text x="36.5" y="40.5" font-family="'Montserrat', sans-serif" font-size="4.2" font-weight="800" fill="#0284C7">${escapeXml(data.invoiceNumber || data.orderNumber)}</text>
    ${data.invoiceStageLabel ? `<text x="146.5" y="46.5" font-family="'Montserrat', sans-serif" font-size="3.6" font-weight="800" fill="${data.balanceDue === 0 ? "#059669" : "#D97706"}">${escapeXml(data.invoiceStageLabel)}</text>` : ""}
  </g>`;
  svg = replacePathById(svg, "Nama Pemilik", invoiceNoText);

  // 2. Data Pelanggan (Nama, No HP, Alamat)
  const clientDetailsSvg = `<g id="dynamic-client-details">
    <text x="104.5" y="78.2" font-family="'Montserrat', sans-serif" font-size="4.2" font-weight="700" fill="#111827">${escapeXml(data.customerName || "Pelanggan Terhormat")}</text>
    <text x="104.5" y="87.0" font-family="'Montserrat', sans-serif" font-size="4.0" font-weight="600" fill="#374151">${escapeXml(data.customerPhone || "-")}</text>
    <text x="104.5" y="95.5" font-family="'Montserrat', sans-serif" font-size="3.8" font-weight="500" fill="#4B5563">${escapeXml(data.customerAddress || "-")}</text>
  </g>`;
  svg = replacePathById(svg, "Rony Santoso 0817 9879 191 -", clientDetailsSvg);

  // 3. Info Invoice (Tanggal, Model Mobil, Plat Nomor)
  const invoiceInfoSvg = `<g id="dynamic-invoice-info">
    <text x="223.5" y="78.2" font-family="'Montserrat', sans-serif" font-size="4.0" font-weight="600" fill="#111827">${escapeXml(dateFormatted)}</text>
    <text x="223.5" y="87.0" font-family="'Montserrat', sans-serif" font-size="4.0" font-weight="600" fill="#111827">${escapeXml(data.vehicleModel || "-")}</text>
    <text x="223.5" y="95.5" font-family="'Montserrat', sans-serif" font-size="4.2" font-weight="700" fill="#0284C7">${escapeXml(data.licensePlate || "-")}</text>
  </g>`;
  svg = replacePathById(svg, "28 Nov 2026 Mercy C200 -", invoiceInfoSvg);

  // 4. Hapus path dummy baris 1 di template
  svg = replacePathById(svg, "1.", "");
  svg = replacePathById(svg, "Graphene Package", "");
  svg = replacePathById(svg, "L", "");
  svg = replacePathById(svg, "1", "");
  svg = replacePathById(svg, "Rp 3.000.000", "");

  // Siapkan baris item dinamis
  const itemsToRender: SvgInvoiceItem[] =
    data.items && data.items.length > 0
      ? data.items
      : [
          {
            name: data.servicePackage || "Layanan Detailing & Perawatan",
            size: data.vehicleSize || "Standar",
            quantity: 1,
            price: data.totalPrice,
            total: data.totalPrice,
          },
        ];

  const rowsSvg: string[] = ['<g id="dynamic-table-rows">'];
  const yStart = 138.0;
  const rowHeight = 13.0;

  itemsToRender.slice(0, 10).forEach((item, idx) => {
    const y = yStart + idx * rowHeight;
    rowsSvg.push(`
      <text x="38.5" y="${y}" text-anchor="middle" font-family="'Montserrat', sans-serif" font-size="4.0" font-weight="600" fill="#1F2937">${idx + 1}.</text>
      <text x="50.5" y="${y}" font-family="'Montserrat', sans-serif" font-size="4.0" font-weight="700" fill="#111827">${escapeXml(item.name)}</text>
      <text x="133.0" y="${y}" text-anchor="middle" font-family="'Montserrat', sans-serif" font-size="4.0" font-weight="600" fill="#374151">${escapeXml(item.size || data.vehicleSize || "L")}</text>
      <text x="159.5" y="${y}" text-anchor="middle" font-family="'Montserrat', sans-serif" font-size="4.0" font-weight="600" fill="#374151">${item.quantity || 1}</text>
      <text x="238.0" y="${y}" text-anchor="end" font-family="'Montserrat', sans-serif" font-size="4.0" font-weight="700" fill="#111827">${formatRupiah(item.price || item.total)}</text>
    `);
  });
  rowsSvg.push("</g>");

  // Sisipkan baris dinamis tepat sebelum elemen Rectangle 54 (header tabel)
  svg = svg.replace('<path id="Rectangle 54"', rowsSvg.join("\n") + '\n<path id="Rectangle 54"');

  // 5. Kotak Total Due, DP, dan Balance Due
  const totalDueVal = data.totalPrice || 0;
  const dpVal = data.downPayment || 0;
  const balanceDueVal = data.balanceDue !== undefined && data.balanceDue !== null ? data.balanceDue : Math.max(0, totalDueVal - dpVal);

  const totalDueSvg = `<text x="240" y="337.5" text-anchor="end" font-family="'Montserrat', sans-serif" font-size="4.5" font-weight="700" fill="#111827">${formatRupiah(totalDueVal)}</text>`;
  const dpSvg = `<text x="240" y="347.5" text-anchor="end" font-family="'Montserrat', sans-serif" font-size="4.5" font-weight="600" fill="#059669">${formatRupiah(dpVal)}</text>`;
  const balanceText = balanceDueVal === 0 ? "Rp 0 (LUNAS)" : formatRupiah(balanceDueVal);
  const balanceColor = balanceDueVal === 0 ? "#059669" : "#D97706";
  const balanceDueSvg = `<text x="240" y="363.5" text-anchor="end" font-family="'Montserrat', sans-serif" font-size="4.6" font-weight="800" fill="${balanceColor}">${balanceText}</text>`;

  svg = replacePathById(svg, "Rp 3.000.000_2", totalDueSvg);
  svg = replacePathById(svg, "Rp 500.000", dpSvg);
  svg = replacePathById(svg, "Rp 2.500.000", balanceDueSvg);

  // 6. Metode Pembayaran & Detail Rekening
  const methodRaw = (data.paymentMethod || "bank_transfer").toLowerCase();
  let methodTitle = "Bank Central Asia (BCA)";
  let methodSubtitle = "Fenni Sofiani - 628 187 1461";

  if (methodRaw.includes("qris")) {
    methodTitle = "QRIS Payment System (Statik / Dinamis)";
    methodSubtitle = "NMID: ID102003928190 - RB AUTOLUXE";
  } else if (methodRaw.includes("cash") || methodRaw.includes("tunai")) {
    methodTitle = "Pembayaran Tunai (Cash)";
    methodSubtitle = "Diterima Langsung di Kasir RB Autoluxe";
  }

  const paymentSvg = `<g id="dynamic-payment">
    <text x="30.5" y="350.5" font-family="'Montserrat', sans-serif" font-size="3.8" font-weight="600" fill="#1F2937">${escapeXml(methodTitle)}</text>
    <text x="30.5" y="356.5" font-family="'Montserrat', sans-serif" font-size="4.0" font-weight="700" fill="#0284C7">${escapeXml(methodSubtitle)}</text>
  </g>`;
  svg = replacePathById(svg, "Bank Central Asia (BCA) Fenni Sofiani 628 187 1461", paymentSvg);

  // 7. Footer: Alamat Cabang & Hotline
  const branchAddr = data.branchAddress || "JL. PALANGKARAYA, TUGU, KEC. CIMANGGIS, DEPOK";
  const hotlineNo = data.hotline || "0813 2150 0974";

  const footerSvg = `<g id="dynamic-footer">
    <text x="148.5" y="391.5" text-anchor="middle" font-family="'Montserrat', sans-serif" font-size="3.5" font-weight="600" fill="#4B5563">${escapeXml(branchAddr)}</text>
    <text x="148.5" y="396.0" text-anchor="middle" font-family="'Montserrat', sans-serif" font-size="3.6" font-weight="700" fill="#0284C7">HOTLINE : ${escapeXml(hotlineNo)}</text>
  </g>`;
  svg = replacePathById(svg, "JL. PALANGKARAYA, TUGU, KEC. CIMANGGIS, DEPOK HOTLINE : 0813N2150N974", footerSvg);

  // 8. QR Code Lacak Antrean & Garansi (ditempatkan rapi di zona kosong kiri bawah di bawah Metode Pembayaran, x=29..85 agar tidak menabrak Total/Balance Due di x=126+)
  const qrBlocks: string[] = [];
  if (data.trackingQrDataUrl && data.trackingToken) {
    qrBlocks.push(`
      <g id="qr-tracking-block">
        <rect x="29" y="361" width="21" height="21" rx="1.5" fill="#FFFFFF" stroke="#CBD5E1" stroke-width="0.4"/>
        <image x="30" y="362" width="19" height="19" href="${data.trackingQrDataUrl}"/>
        <text x="39.5" y="384.6" text-anchor="middle" font-family="'Montserrat', sans-serif" font-size="2.3" font-weight="700" fill="#0284C7">LACAK ANTREAN</text>
        <text x="39.5" y="387.4" text-anchor="middle" font-family="'Montserrat', sans-serif" font-size="2.2" font-weight="600" fill="#334155">${escapeXml(data.trackingToken)}</text>
      </g>
    `);
  }
  if (data.warrantyQrDataUrl && data.warrantyCode) {
    const wx = data.trackingQrDataUrl && data.trackingToken ? 56 : 29;
    qrBlocks.push(`
      <g id="qr-warranty-block">
        <rect x="${wx}" y="361" width="21" height="21" rx="1.5" fill="#FFFFFF" stroke="#6EE7B7" stroke-width="0.5"/>
        <image x="${wx + 1}" y="362" width="19" height="19" href="${data.warrantyQrDataUrl}"/>
        <text x="${wx + 10.5}" y="384.6" text-anchor="middle" font-family="'Montserrat', sans-serif" font-size="2.3" font-weight="700" fill="#059669">GARANSI RESMI</text>
        <text x="${wx + 10.5}" y="387.4" text-anchor="middle" font-family="'Montserrat', sans-serif" font-size="2.2" font-weight="600" fill="#065F46">${escapeXml(data.warrantyCode)}</text>
      </g>
    `);
  }
  if (qrBlocks.length > 0) {
    svg = svg.replace("</svg>", `${qrBlocks.join("\n")}\n</svg>`);
  }

  return svg;
}
