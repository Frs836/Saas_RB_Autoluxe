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

export const DEFAULT_PUBLIC_WEB_URL = "https://rb-autoluxe-public.vercel.app";

export function getPublicWebBaseUrl(): string {
  const envUrl = process.env.NEXT_PUBLIC_PUBLIC_WEB_URL?.trim().replace(/\/$/, "");
  return envUrl || DEFAULT_PUBLIC_WEB_URL;
}

export type WorkflowPhase =
  | "queued"
  | "in_progress"
  | "qc_review"
  | "completed"
  | "menunggu_diambil"
  | "diserahkan";

export interface WorkflowStep {
  id: string;
  label: string;
  phase: WorkflowPhase;
}

export const WORKFLOW_PHASE_OPTIONS: ReadonlyArray<{ value: WorkflowPhase; label: string }> = [
  { value: "queued", label: "Antri (Awal)" },
  { value: "in_progress", label: "Proses Pengerjaan" },
  { value: "qc_review", label: "QC Review" },
  { value: "completed", label: "Selesai Pengerjaan" },
  { value: "menunggu_diambil", label: "Siap Diambil" },
  { value: "diserahkan", label: "Diserahkan" },
];

export const DEFAULT_WASH_WORKFLOW_STEPS: WorkflowStep[] = [
  { id: "queued", label: "Antri", phase: "queued" },
  { id: "wash", label: "Pencucian", phase: "in_progress" },
  { id: "dry", label: "Pengeringan", phase: "in_progress" },
  { id: "done", label: "Selesai", phase: "completed" },
  { id: "pickup", label: "Siap Diambil", phase: "menunggu_diambil" },
];

export const DEFAULT_COATING_WORKFLOW_STEPS: WorkflowStep[] = [
  { id: "queued", label: "Antri", phase: "queued" },
  { id: "prep", label: "Persiapan Cat", phase: "in_progress" },
  { id: "coating", label: "Coating", phase: "in_progress" },
  { id: "curing", label: "Curing", phase: "in_progress" },
  { id: "qc", label: "QC Review", phase: "qc_review" },
  { id: "done", label: "Selesai", phase: "completed" },
  { id: "pickup", label: "Siap Diambil", phase: "menunggu_diambil" },
];

export type DetectedServiceCategory =
  | "coating_graphene"
  | "coating_premium"
  | "coating_light"
  | "maintenance_coating"
  | "detailing"
  | "wash_premium"
  | "wash_basic";

/**
 * Selaras 100% dengan SQL detect_service_category(text).
 */
export function detectServiceCategory(name: string | null | undefined): DetectedServiceCategory {
  const pkg = (name ?? "").trim().toLowerCase();
  if (!pkg) return "wash_basic";
  if (pkg.includes("maintenance coating") || pkg.includes("maintenance")) {
    return "maintenance_coating";
  }
  if (pkg.includes("graphene package") || pkg.includes("graphene") || pkg.includes("5 layer")) {
    return "coating_graphene";
  }
  if (pkg.includes("premium package") || pkg.includes("3 layer") || pkg.includes("nano ceramic")) {
    return "coating_premium";
  }
  if (pkg.includes("light package") || pkg.includes("2 layer") || pkg.includes("coating") || pkg.includes("ceramic")) {
    return "coating_light";
  }
  if (pkg.includes("premium wash")) return "wash_premium";
  if (
    pkg.includes("detailing") ||
    pkg.includes("polish") ||
    pkg.includes("poles") ||
    pkg.includes("anti karat") ||
    pkg.includes("jamur") ||
    pkg.includes("interior") ||
    pkg.includes("engine") ||
    pkg.includes("fogging")
  ) {
    return "detailing";
  }
  return "wash_basic";
}

export function categoryNeedsQc(cat: DetectedServiceCategory): boolean {
  return cat === "coating_graphene" || cat === "coating_premium" || cat === "coating_light";
}

/**
 * Deteksi kategori order dari gabungan service_package & seluruh item order.
 * Jika salah satu item adalah paket Coating utama, order tetap masuk kategori Coating (wajib QC & berhak garansi).
 */
export function detectOrderServiceCategory(
  servicePackage: string | null | undefined,
  itemNames?: Array<string | null | undefined>,
): DetectedServiceCategory {
  const candidates = [...(itemNames ?? []), servicePackage];
  let best: DetectedServiceCategory | null = null;
  const prio: Record<DetectedServiceCategory, number> = {
    coating_graphene: 7,
    coating_premium: 6,
    coating_light: 5,
    maintenance_coating: 4,
    detailing: 3,
    wash_premium: 2,
    wash_basic: 1,
  };
  for (const c of candidates) {
    if (!c) continue;
    const cat = detectServiceCategory(c);
    if (!best || prio[cat] > prio[best]) {
      best = cat;
    }
  }
  return best ?? "wash_basic";
}

/**
 * Deteksi di sisi client apakah nama layanan termasuk paket Coating utama
 * (mengecualikan Maintenance Coating).
 */
export function isCoatingServiceName(name: string | null | undefined): boolean {
  return categoryNeedsQc(detectServiceCategory(name));
}

/**
 * Membentuk payload QR Garansi:
 * Selalu memakai URL Web Publik (default: https://rb-autoluxe-public.vercel.app/?garansi=WRT-XXXX#garansi).
 */
export function buildWarrantyQrValue(warrantyCode: string): string {
  const code = warrantyCode.trim().toUpperCase();
  const base = getPublicWebBaseUrl();
  return `${base}/?garansi=${encodeURIComponent(code)}#garansi`;
}

/**
 * Membentuk payload QR Lacak Antrean:
 * Selalu memakai URL Web Publik (default: https://rb-autoluxe-public.vercel.app/?lacak=TOKEN#lacak).
 */
export function buildTrackingQrValue(trackingToken: string): string {
  const token = trackingToken.trim().toUpperCase();
  const base = getPublicWebBaseUrl();
  return `${base}/?lacak=${encodeURIComponent(token)}#lacak`;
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
