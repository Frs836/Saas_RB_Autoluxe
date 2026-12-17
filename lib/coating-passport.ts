/**
 * Konstanta dan helper bersama untuk Coating Passport, QR Garansi, dan Logbook Maintenance.
 */

export const COATING_APPLICATION_AREAS = [
  "Exterior Body",
  "Glass Treatment",
  "Velg & Trim",
  "Engine / Undercarriage",
] as const;

export const MAINTENANCE_CHECKLIST_ITEMS = [
  { key: "ph_wash_decon", label: "pH-Neutral Wash & Decontamination" },
  { key: "waterspot_treatment", label: "Water Spot Treatment" },
  { key: "booster_topup", label: "Ceramic / Graphene Booster Top-Up" },
  { key: "spot_polish", label: "Spot Polish" },
  { key: "re_topcoat", label: "Re-Topcoat" },
  { key: "trim_wheel_interior", label: "Trim / Wheel / Tire / Interior Vacuum" },
] as const;

export const HYDROPHOBIC_OPTIONS = ["Optimal", "Menurun", "Hilang"] as const;
export const WATERSPOT_OPTIONS = ["Bersih", "Ringan", "Berat"] as const;
export const SWIRL_OPTIONS = ["Ringan", "Sedang", "Berat"] as const;
export const CONTAMINANT_OPTIONS = ["Bersih", "Aspal", "Iron"] as const;
export const WARRANTY_AFTER_OPTIONS = ["Aktif", "Bersyarat", "Selesai"] as const;

/**
 * Deteksi di sisi client apakah nama layanan termasuk paket Coating utama
 * (mengecualikan Maintenance Coating).
 */
export function isCoatingServiceName(name: string | null | undefined): boolean {
  const lower = (name ?? "").toLowerCase();
  if (!lower) return false;
  if (lower.includes("maintenance")) return false;
  return (
    lower.includes("graphene package") ||
    lower.includes("premium package") ||
    lower.includes("light package") ||
    lower.includes("graphene") ||
    lower.includes("ceramic") ||
    lower.includes("coating")
  );
}

/**
 * Membentuk payload QR Garansi:
 * - Jika NEXT_PUBLIC_PUBLIC_WEB_URL sudah diset, hasilkan URL lengkap Web Publik:
 *   https://<domain>/?garansi=WRT-XXXX#garansi
 * - Jika belum diset (sebelum hosting), gunakan kode WRT-XXXX langsung (tetap terbaca scanner OS).
 */
export function buildWarrantyQrValue(warrantyCode: string): string {
  const code = warrantyCode.trim().toUpperCase();
  const base = process.env.NEXT_PUBLIC_PUBLIC_WEB_URL?.trim().replace(/\/$/, "");
  if (base) {
    return `${base}/?garansi=${encodeURIComponent(code)}#garansi`;
  }
  return code;
}

/**
 * Membentuk payload QR Lacak Antrean:
 * - Jika NEXT_PUBLIC_PUBLIC_WEB_URL sudah diset, hasilkan URL lengkap Web Publik:
 *   https://<domain>/?lacak=RBA-XXXX#lacak
 * - Jika belum diset (sebelum hosting), gunakan kode RBA-XXXX langsung.
 */
export function buildTrackingQrValue(trackingToken: string): string {
  const token = trackingToken.trim().toUpperCase();
  const base = process.env.NEXT_PUBLIC_PUBLIC_WEB_URL?.trim().replace(/\/$/, "");
  if (base) {
    return `${base}/?lacak=${encodeURIComponent(token)}#lacak`;
  }
  return token;
}

/**
 * Mengekstrak kode garansi (WRT-...), token tracking (RBA-...), atau query plat dari hasil scan QR.
 * Mendukung baik QR berisi URL penuh maupun teks polos.
 */
export function parseWarrantyQrPayload(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";

  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    try {
      const u = new URL(trimmed);
      const fromParam = u.searchParams.get("garansi") || u.searchParams.get("q") || u.searchParams.get("code");
      if (fromParam) return fromParam.trim().toUpperCase();
      const match = trimmed.match(/(WRT-[A-Z0-9-]+|RBA-[A-Z0-9-]+)/i);
      if (match) return match[1].toUpperCase();
    } catch {
      // fallback regex di bawah
    }
  }

  const directMatch = trimmed.match(/(WRT-[A-Z0-9-]+|RBA-[A-Z0-9-]+|ORD-[A-Z0-9-]+)/i);
  if (directMatch) return directMatch[1].toUpperCase();
  return trimmed.toUpperCase();
}
