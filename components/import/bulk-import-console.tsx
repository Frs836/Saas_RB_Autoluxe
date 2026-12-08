"use client";

import { useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { Icon } from "@/components/ui/icon";
import { useRouter } from "next/navigation";
import { exportWorkbookXlsx } from "@/lib/export-xlsx";
import { bulkCreateStaffProfiles, type CreateStaffData } from "@/app/actions/staff";

type ImportType = "inventory" | "cash_flow" | "staff";

type ImportResult = {
  imported: number;
  skipped: number;
  errors: { item?: string; row?: unknown; error: string }[];
};

const TEMPLATES: Record<ImportType, {
  label: string; icon: string; color: string;
  headers: string[]; example: (string | number)[][];
  description: string;
}> = {
  staff: {
    label: "Data Karyawan / Staf",
    icon: "badge",
    color: "bg-blue-50 text-blue-700",
    description: "Import akun dan profil karyawan baru dari file Excel. Password default jika kosong: 'RBAutoluxe123!'. Role: karyawan, kepala_karyawan, admin_kasir, manager, finance.",
    headers: ["full_name", "email", "password", "phone_number", "date_of_birth", "role", "work_schedule"],
    example: [
      ["Budi Santoso", "budi@rbautoluxe.com", "RBAutoluxe123!", "081234567890", "1998-05-15", "karyawan", "field"],
      ["Siti Rahma", "siti@rbautoluxe.com", "RBAutoluxe123!", "081298765432", "1995-10-20", "admin_kasir", "office"],
      ["Ahmad Fauzi", "ahmad@rbautoluxe.com", "RBAutoluxe123!", "081311223344", "1992-03-12", "kepala_karyawan", "field"],
    ],
  },
  inventory: {
    label: "Stok & Inventaris",
    icon: "inventory_2",
    color: "bg-orange-50 text-orange-700",
    description: "Import stok dengan matematika kemasan belanja (purchase_unit, purchase_price, purchase_content_qty) dan satuan pakai workshop (unit). HPP modal (unit_cost) otomatis dihitung oleh sistem.",
    headers: ["item_name", "purchase_unit", "purchase_price", "purchase_content_qty", "unit", "current_stock", "min_stock_alert"],
    example: [
      ["Nano Ceramic 10H", "botol", 500000, 50, "ml", 150, 20],
      ["Microfiber Towel", "pack", 120000, 10, "pcs", 50, 10],
      ["Shampoo Carwash",  "jerigen", 250000, 5000, "ml", 10000, 2000],
    ],
  },
  cash_flow: {
    label: "Kas Historis",
    icon: "payments",
    color: "bg-success-surface text-success-text",
    description: "Import data kas masuk/keluar historis. Kolom type: 'in' atau 'out'. payment_method: cash/qris/bank_transfer.",
    headers: ["type", "amount", "category", "description", "payment_method", "created_at"],
    example: [
      ["in",  500000, "pos_order",         "Order RBA-001 lunas",    "cash",          "2026-10-01"],
      ["out", 150000, "Perlengkapan Wash",  "Beli shampoo carwash",  "bank_transfer", "2026-10-02"],
      ["in",  250000, "pos_order",         "Order RBA-002 lunas",    "qris",          "2026-10-03"],
    ],
  },
};

function findVal(row: Record<string, unknown>, patterns: string[]): string {
  const rowKeys = Object.keys(row);
  for (const p of patterns) {
    const cleanP = p.toLowerCase().replace(/[^a-z0-9]/g, "");
    for (const rk of rowKeys) {
      const cleanRk = rk.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (cleanRk === cleanP) {
        const val = row[rk];
        if (val instanceof Date) {
          return val.toISOString().split("T")[0];
        }
        return val !== null && val !== undefined ? String(val).trim() : "";
      }
    }
  }
  return "";
}

export function BulkImportConsole({
  branchId,
  branches,
  initialType,
}: {
  branchId: string | null;
  branches: { id: string; name: string }[];
  initialType?: string;
}) {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);

  const [activeType, setActiveType] = useState<ImportType>(
    initialType === "staff" || initialType === "cash_flow" || initialType === "inventory"
      ? (initialType as ImportType)
      : "inventory"
  );
  const [selectedBranch, setSelectedBranch] = useState(branchId ?? branches[0]?.id ?? "");
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const [fileName, setFileName] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const tmpl = TEMPLATES[activeType];

  async function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    setResult(null);
    setError(null);
    setRows([]);

    const XLSX = await import("xlsx");
    const buf  = await file.arrayBuffer();
    const wb   = XLSX.read(buf, { type: "array", cellDates: true });
    const ws   = wb.Sheets[wb.SheetNames[0]];
    const raw  = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: "" });

    if (!raw.length) { setError("File kosong atau format tidak dikenali."); return; }
    setRows(raw.slice(0, 500)); // max 500 baris
  }

  async function downloadTemplate() {
    const XLSX = await import("xlsx");
    const wb   = XLSX.utils.book_new();
    const data = [tmpl.headers, ...tmpl.example];
    const ws   = XLSX.utils.aoa_to_sheet(data);
    ws["!cols"] = tmpl.headers.map(() => ({ wch: 20 }));
    XLSX.utils.book_append_sheet(wb, ws, "Data");

    // Sheet petunjuk
    const guide = [
      [`Template ${tmpl.label}`],
      [tmpl.description],
      [],
      ...tmpl.headers.map((h) => [h, ""]),
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(guide), "Petunjuk");
    await exportWorkbookXlsx(XLSX, wb, `template_${activeType}.xlsx`);
  }

  async function handleImport() {
    if (!rows.length) { setError("Belum ada data. Upload file Excel terlebih dahulu."); return; }
    if (!selectedBranch) { setError("Pilih cabang tujuan."); return; }
    setLoading(true);
    setError(null);
    setResult(null);

    const supabase = createClient();
    let imported = 0;
    let skipped = 0;
    const errors: { item?: string; row?: unknown; error: string }[] = [];

    try {
      if (activeType === "staff") {
        const staffPayload: CreateStaffData[] = rows.map((row) => {
          const fullName = findVal(row, ["full_name", "nama_lengkap", "nama", "fullname", "name"]);
          const email = findVal(row, ["email", "surel", "mail"]);
          const password = findVal(row, ["password", "kata_sandi", "pass", "sandi"]) || "RBAutoluxe123!";
          const phoneNumber = findVal(row, ["phone_number", "no_wa", "whatsapp", "no_hp", "telepon", "phone", "nohp", "nowa"]);
          const dateOfBirth = findVal(row, ["date_of_birth", "tanggal_lahir", "tgl_lahir", "dob", "birth_date"]);

          const rawRole = findVal(row, ["role", "jabatan", "posisi", "role_staf", "bagian"]).toLowerCase();
          let role: "karyawan" | "kepala_karyawan" | "admin_kasir" | "maintainer" | "owner" | "manager" | "finance" = "karyawan";
          if (rawRole.includes("kasir") || rawRole.includes("cashier") || rawRole === "admin") role = "admin_kasir";
          else if (rawRole.includes("kepala") || rawRole.includes("leader") || rawRole.includes("mandor") || rawRole.includes("spv")) role = "kepala_karyawan";
          else if (rawRole.includes("manag") || rawRole.includes("manajer")) role = "manager";
          else if (rawRole.includes("finan") || rawRole.includes("uang")) role = "finance";
          else if (rawRole === "owner" || rawRole.includes("pemilik")) role = "owner";
          else if (rawRole === "maintainer") role = "maintainer";

          const rawSchedule = findVal(row, ["work_schedule", "jadwal_kerja", "jadwal", "schedule"]).toLowerCase();
          const workSchedule: "field" | "office" = rawSchedule.includes("office") || rawSchedule.includes("kantor") ? "office" : "field";

          return {
            fullName,
            email,
            password,
            phoneNumber,
            dateOfBirth,
            role,
            workSchedule,
            branchId: selectedBranch,
            isActive: true,
          };
        });

        const res = await bulkCreateStaffProfiles(staffPayload, selectedBranch);
        setResult(res);
        setRows([]);
        setFileName(null);
        if (fileRef.current) fileRef.current.value = "";
        router.refresh();
        return;
      }

      if (activeType === "inventory") {
        for (const row of rows) {
          const itemName = String(row["item_name"] ?? "").trim();
          if (!itemName) { skipped++; continue; }
          const unit = String(row["unit"] ?? "pcs").trim();
          const purchaseUnit = String(row["purchase_unit"] ?? "Pcs").trim() || "Pcs";
          const purchasePrice = Number(row["purchase_price"] ?? 0);
          const purchaseContentQty = Number(row["purchase_content_qty"] ?? 1) || 1;
          const currentStock = Number(row["current_stock"] ?? 0);
          const minStockAlert = Number(row["min_stock_alert"] ?? 0);
          
          let unitCost: number | null = null;
          if (purchasePrice > 0 && purchaseContentQty > 0) {
            unitCost = Math.round((purchasePrice / purchaseContentQty) * 100) / 100;
          } else if (row["unit_cost"] !== undefined && row["unit_cost"] !== "") {
            unitCost = Number(row["unit_cost"]);
          }

          // Check if item exists
          const { data: existing, error: selErr } = await supabase
            .from("inventory_items")
            .select("id")
            .eq("item_name", itemName)
            .eq("branch_id", selectedBranch)
            .maybeSingle();

          if (selErr) { errors.push({ item: itemName, error: selErr.message }); continue; }

          if (existing) {
            // UPDATE
            const { error: updErr } = await supabase
              .from("inventory_items")
              .update({
                current_stock: currentStock,
                min_stock_alert: minStockAlert,
                purchase_unit: purchaseUnit,
                purchase_price: purchasePrice,
                purchase_content_qty: purchaseContentQty,
                unit_cost: unitCost,
                unit,
              })
              .eq("id", existing.id);
            if (updErr) { errors.push({ item: itemName, error: updErr.message }); }
            else { imported++; }
          } else {
            // INSERT
            const { error: insErr } = await supabase
              .from("inventory_items")
              .insert({
                item_name: itemName,
                unit,
                purchase_unit: purchaseUnit,
                purchase_price: purchasePrice,
                purchase_content_qty: purchaseContentQty,
                unit_cost: unitCost,
                current_stock: currentStock,
                min_stock_alert: minStockAlert,
                branch_id: selectedBranch,
              });
            if (insErr) { errors.push({ item: itemName, error: insErr.message }); }
            else { imported++; }
          }
        }
      } else {
        // cash_flow
        for (const row of rows) {
          const type = String(row["type"] ?? "").trim().toLowerCase();
          if (type !== "in" && type !== "out") { errors.push({ item: String(row["description"] ?? "Baris"), error: `Tipe '${type}' tidak valid. Gunakan 'in' atau 'out'.` }); continue; }
          const amount = Number(row["amount"] ?? 0);
          if (!amount || amount <= 0) { errors.push({ item: String(row["description"] ?? "Baris"), error: "Jumlah harus lebih dari 0." }); continue; }
          const category = String(row["category"] ?? "Lainnya").trim();
          const description = String(row["description"] ?? "").trim();
          const paymentMethod = String(row["payment_method"] ?? "cash").trim();
          const createdAt = row["created_at"] ? new Date(String(row["created_at"])).toISOString() : new Date().toISOString();

          const { error: insErr } = await supabase
            .from("petty_cash")
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            .insert({ branch_id: selectedBranch, type, amount, category, description, payment_method: paymentMethod, created_at: createdAt } as any);
          if (insErr) { errors.push({ item: description || "Baris", error: insErr.message }); }
          else { imported++; }
        }
      }

      setResult({ imported, skipped: skipped + errors.length, errors });
      setRows([]);
      setFileName(null);
      if (fileRef.current) fileRef.current.value = "";
      router.refresh();
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="px-gutter py-4 flex flex-col gap-4 lg:max-w-xl lg:mx-auto lg:px-6 lg:py-6">
      {/* Jenis import */}
      <div className="clay-card p-4 flex flex-col gap-3 rounded-[10px]">
        <h2 className="font-headline-2 text-headline-2 text-text-primary">Jenis Data</h2>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          {(Object.keys(TEMPLATES) as ImportType[]).map((t) => {
            const tmplItem = TEMPLATES[t];
            return (
              <button key={t} type="button" onClick={() => { setActiveType(t); setRows([]); setFileName(null); setResult(null); setError(null); }}
                className={`p-3 rounded-[8px] flex flex-col items-center gap-2 hover:bg-surface-container-high transition-colors border-2 ${
                  activeType === t ? "border-brand-500 bg-brand-50/60" : "border-transparent bg-surface-container-low"
                }`}>
                <div className={`w-10 h-10 rounded-[8px] flex items-center justify-center ${tmplItem.color}`}>
                  <Icon name={tmplItem.icon} className="text-[20px]" />
                </div>
                <span className="font-caption text-caption text-text-primary text-center leading-tight">{tmplItem.label}</span>
              </button>
            );
          })}
        </div>
        <p className="font-caption text-caption text-text-muted leading-relaxed">{tmpl.description}</p>
      </div>

      {/* Pilih cabang */}
      {branches.length > 1 && (
        <div className="clay-card p-4 flex flex-col gap-2 rounded-[10px]">
          <label className="font-caption text-caption text-text-secondary">Cabang Tujuan</label>
          <select value={selectedBranch} onChange={(e) => setSelectedBranch(e.target.value)}
            className="h-11 px-3 rounded-[8px] bg-surface-container-low border border-border font-body text-body text-text-primary outline-none focus:ring-2 focus:ring-brand-400">
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </div>
      )}

      {/* Download template */}
      <button type="button" onClick={downloadTemplate}
        className="flex items-center justify-center gap-2 py-3 rounded-[8px] bg-surface-container-low hover:bg-surface-container text-text-secondary font-caption text-caption transition-colors border border-border">
        <Icon name="download" className="text-[18px]" />
        Download Template Excel ({activeType === "inventory" ? "Stok" : activeType === "cash_flow" ? "Kas" : "Karyawan"})
      </button>

      {/* Upload file */}
      <div className="clay-card p-4 flex flex-col gap-3 rounded-[10px]">
        <h3 className="font-body-bold text-body-bold text-text-primary">Upload File Excel</h3>
        <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv"
          onChange={handleFile}
          className="block w-full text-sm text-text-secondary file:mr-3 file:py-2 file:px-4 file:rounded-[8px] file:border-0 file:bg-brand-50 file:text-brand-700 file:font-caption file:cursor-pointer" />
        {fileName && (
          <div className="flex items-center gap-2 p-3 rounded-[8px] bg-success-surface text-success-text border border-success-base/30">
            <Icon name="check_circle" className="text-[18px] shrink-0" />
            <div className="min-w-0">
              <p className="font-caption text-caption font-semibold truncate">{fileName}</p>
              <p className="font-micro-badge text-micro-badge">{rows.length} baris siap diimport</p>
            </div>
          </div>
        )}
      </div>

      {/* Preview */}
      {rows.length > 0 && (
        <div className="clay-card p-4 flex flex-col gap-2 rounded-[10px]">
          <p className="font-body-bold text-body-bold text-text-primary">Preview (5 baris pertama)</p>
          <div className="overflow-x-auto -mx-1">
            <table className="w-full text-left">
              <thead>
                <tr>
                  {Object.keys(rows[0]).slice(0, 6).map((k) => (
                    <th key={k} className="px-2 py-1.5 font-micro-badge text-micro-badge text-text-muted whitespace-nowrap">{k}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, 5).map((row, i) => (
                  <tr key={i} className="border-t border-border">
                    {Object.values(row).slice(0, 6).map((v, j) => (
                      <td key={j} className="px-2 py-1.5 font-caption text-caption text-text-primary whitespace-nowrap max-w-[120px] truncate">
                        {String(v)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {error && (
        <div className="p-3 rounded-[8px] bg-danger-surface text-danger-text font-caption text-caption flex items-center gap-2 border border-danger-base/30">
          <Icon name="error" className="text-[18px] shrink-0" />{error}
        </div>
      )}

      {/* Result */}
      {result && (
        <div className={`p-4 rounded-[8px] border ${result.errors.length > 0 ? "bg-warning-surface border-warning-base/30" : "bg-success-surface border-success-base/30"}`}>
          <p className={`font-body-bold text-body-bold ${result.errors.length > 0 ? "text-warning-text" : "text-success-text"}`}>
            ✓ {result.imported} baris berhasil diimport
            {result.skipped > 0 ? `, ${result.skipped} dilewati` : ""}
          </p>
          {result.errors.slice(0, 3).map((e, i) => (
            <p key={i} className="font-caption text-caption text-warning-text mt-1">
              • {e.item ?? "Baris"}: {e.error}
            </p>
          ))}
        </div>
      )}

      {/* Import button */}
      <button type="button" onClick={handleImport} disabled={loading || !rows.length}
        className="w-full py-3.5 rounded-[8px] primary-gradient clay-glow text-white font-body-bold text-body-bold flex items-center justify-center gap-2 hover:opacity-90 transition-opacity disabled:opacity-60 shadow-sm">
        {loading ? <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" /> : <Icon name="upload" className="text-[22px]" />}
        {loading ? "Mengimport..." : `Import ${tmpl.label}`}
      </button>
    </div>
  );
}
