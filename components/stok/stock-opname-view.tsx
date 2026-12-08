"use client";

import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { formatAngka } from "@/lib/pos";
import { Icon } from "@/components/ui/icon";
import { exportInventoryOpnameToExcel } from "@/lib/export-opname";

export type OpnameLine = {
  id: string;
  item_id: string;
  item_name: string;
  unit: string;
  unit_cost?: number | null;
  purchase_unit?: string | null;
  purchase_content_qty?: number | null;
  system_qty: number;
  physical_qty: number | null;
  difference: number | null;
  note: string | null;
};

export type OpnameRow = {
  id: string;
  period_month: string;
  status: "draft" | "submitted" | "cancelled";
  notes: string | null;
  submitted_at: string | null;
  created_at: string;
  line_count: number;
  counted_count: number;
};

function periodLabel(period: string): string {
  const [year, month] = period.split("-");
  const names = [
    "Januari", "Februari", "Maret", "April", "Mei", "Juni",
    "Juli", "Agustus", "September", "Oktober", "November", "Desember",
  ];
  const index = Number(month) - 1;
  return `${names[index] ?? month} ${year}`;
}

/**
 * Modul opname fisik bulanan.
 *
 * Alur sengaja dua tahap. Angka fisik yang diketik manusia tidak langsung
 * mengubah saldo sistem. Operator menyimpan hitungan sebagai draf, lalu
 * mengirimnya, dan hanya saat itu saldo ikut dikoreksi dan setiap selisih
 * tercatat di log stok. Salah ketik satu angka tidak menghapus riwayat.
 */
export function StockOpnameView({
  opnames,
  linesByOpname,
  branchId,
  branchName,
  defaultPeriod,
}: {
  opnames: OpnameRow[];
  /** Baris hitungan dikelompokkan per id opname, bukan digabung datar. */
  linesByOpname: Record<string, OpnameLine[]>;
  branchId: string | null;
  branchName?: string;
  defaultPeriod: string;
}) {
  const router = useRouter();
  const [period, setPeriod] = useState(defaultPeriod);
  const [selectedId, setSelectedId] = useState<string>(opnames[0]?.id ?? "");
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [search, setSearch] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const selected = opnames.find((row) => row.id === selectedId) ?? null;
  const selectedLines = selected ? (linesByOpname[selected.id] ?? []) : [];
  const filteredLines = search.trim()
    ? selectedLines.filter((line) =>
        line.item_name.toLowerCase().includes(search.trim().toLowerCase()),
      )
    : selectedLines;
  const readOnly = selected ? selected.status !== "draft" : true;

  const handleExportExcel = useCallback(async () => {
    if (!selected || exporting) return;
    setError(null);
    setExporting(true);
    try {
      const exportItems = selectedLines.map((line) => {
        const draftVal = counts[line.item_id];
        const physical =
          draftVal !== undefined && draftVal !== ""
            ? Number(draftVal)
            : line.physical_qty;
        const note = notes[line.item_id] !== undefined ? notes[line.item_id] : line.note;
        const diff =
          physical !== null ? physical - line.system_qty : line.difference;
        return {
          item_name: line.item_name,
          unit: line.unit,
          purchase_unit: line.purchase_unit,
          purchase_content_qty: line.purchase_content_qty,
          system_qty: line.system_qty,
          physical_qty: physical,
          difference: diff,
          unit_cost: line.unit_cost,
          note: note,
        };
      });

      await exportInventoryOpnameToExcel({
        branchName: branchName || "Cabang",
        periodMonth: selected.period_month,
        status: selected.status,
        items: exportItems,
      });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Gagal mengekspor file Excel.",
      );
    } finally {
      setExporting(false);
    }
  }, [selected, selectedLines, counts, notes, branchName, exporting]);

  const openOpname = useCallback(async () => {
    if (!branchId) return;
    setError(null);
    setSuccess(null);
    setBusy(true);

    const supabase = createClient();
    /*
     * Kolom periode memakai input type="month", jadi nilainya "2026-10"
     * (tahun-bulan tanpa tanggal). open_stock_opname menerima date, bukan
     * text, jadi hari pertama bulan harus ditambahkan sendiri. Tanpa ini
     * Postgres menolak dengan "invalid input syntax for type date".
     */
    const periodeTanggal = /^\d{4}-\d{2}$/.test(period.trim())
      ? `${period.trim()}-01`
      : null;
    if (!periodeTanggal) {
      setBusy(false);
      setError("Pilih periode opname terlebih dahulu.");
      return;
    }

    const { data, error: rpcError } = await supabase.rpc("open_stock_opname", {
      p_branch_id: branchId,
      p_period_month: periodeTanggal,
      p_notes: undefined,
    });
    setBusy(false);

    if (rpcError) {
      setError(rpcError.message);
      return;
    }

    setSelectedId((data as { id: string }).id);
    setSuccess("Periode opname dibuka.");
    router.refresh();
  }, [branchId, period, router]);

  const saveCounts = useCallback(async () => {
    if (!selected) return;
    setError(null);
    setSuccess(null);
    setBusy(true);

    const payload = selectedLines.map((line) => ({
      item_id: line.item_id,
      physical_qty:
        counts[line.item_id] === undefined || counts[line.item_id] === ""
          ? null
          : Number(counts[line.item_id]),
      note: notes[line.item_id]?.trim() ? notes[line.item_id].trim() : null,
    }));

    const supabase = createClient();
    const { error: rpcError } = await supabase.rpc("save_stock_opname_lines", {
      p_opname_id: selected.id,
      p_lines: payload,
    });
    setBusy(false);

    if (rpcError) {
      setError(rpcError.message);
      return;
    }
    setSuccess("Hitungan fisik disimpan sebagai draf.");
    router.refresh();
  }, [counts, notes, router, selected, selectedLines]);

  const submit = useCallback(async () => {
    if (!selected) return;
    setError(null);
    setSuccess(null);

    // Draf yang belum tersimpan akan hilang kalau dikirim langsung, jadi
    // hitungan fisik disimpan lebih dulu.
    if (selectedLines.some((line) => counts[line.item_id] !== undefined)) {
      const payload = selectedLines.map((line) => ({
        item_id: line.item_id,
        physical_qty:
          counts[line.item_id] === undefined || counts[line.item_id] === ""
            ? line.physical_qty
            : Number(counts[line.item_id]),
        note: notes[line.item_id]?.trim() ? notes[line.item_id].trim() : null,
      }));

      const supabase = createClient();
      const { error: saveError } = await supabase.rpc("save_stock_opname_lines", {
        p_opname_id: selected.id,
        p_lines: payload,
      });
      if (saveError) {
        setBusy(false);
        setError(saveError.message);
        return;
      }
    }

    setBusy(true);
    const supabase = createClient();
    const { error: rpcError } = await supabase.rpc("submit_stock_opname", {
      p_opname_id: selected.id,
      p_apply_adjustment: true,
    });
    setBusy(false);

    if (rpcError) {
      setError(rpcError.message);
      return;
    }
    setSuccess("Opname dikirim. Selisih telah dikoreksi ke saldo sistem.");
    router.refresh();
  }, [counts, notes, router, selected, selectedLines]);

  const refreshDraftStock = useCallback(async () => {
    if (!selected || selected.status !== "draft") return;
    setError(null);
    setSuccess(null);
    setBusy(true);

    const supabase = createClient();
    const { error: rpcError } = await (supabase as any).rpc(
      "refresh_stock_opname_draft",
      { p_opname_id: selected.id },
    );
    setBusy(false);

    if (rpcError) {
      setError(rpcError.message);
      return;
    }

    setSuccess("Stok sistem pada draf berhasil diperbarui dari data terkini.");
    router.refresh();
  }, [router, selected]);

  const deleteDraft = useCallback(async () => {
    if (!selected || selected.status !== "draft") return;
    if (
      !window.confirm(
        `Hapus draf opname ${periodLabel(selected.period_month)}? Data hitungan draf yang belum dikirim akan dihapus permanen.`,
      )
    ) {
      return;
    }

    setError(null);
    setSuccess(null);
    setBusy(true);

    const supabase = createClient();
    const { error: rpcError } = await (supabase as any).rpc(
      "delete_stock_opname_draft",
      { p_opname_id: selected.id },
    );
    setBusy(false);

    if (rpcError) {
      setError(rpcError.message);
      return;
    }

    const next = opnames.find((row) => row.id !== selected.id);
    setSelectedId(next?.id ?? "");
    setCounts({});
    setNotes({});
    setSuccess("Sesi draf opname berhasil dihapus.");
    router.refresh();
  }, [opnames, router, selected]);

  if (!branchId) {
    return (
      <div className="px-gutter py-6">
        <div className="clay-card p-6 flex flex-col items-center gap-3 text-center">
          <Icon name="domain_disabled" className="text-[40px] text-warning-base" />
          <h2 className="font-headline-2 text-headline-2 text-text-primary">
            Pilih Satu Cabang
          </h2>
          <p className="font-caption text-caption text-text-secondary">
            Opname terikat pada satu cabang. Pilih cabang pada switcher di bagian
            atas untuk membuka periode opname.
          </p>
        </div>
      </div>
    );
  }

  return (
    /*
   * Ruang bawah memakai pb-nav karena halaman ini punya bilah aksi tetap
   * berisi Simpan Draf dan Kirim serta Koreksi. Nilai sebelumnya pb-28 hanya
   * memperhitungkan navigasi bawah, sehingga baris input terakhir tertutup
   * bilah aksi itu dan tidak bisa diketuk.
   */
  <div className="px-gutter py-4 pb-48 lg:pb-36 flex flex-col gap-4 lg:grid lg:grid-cols-3 lg:gap-6 lg:items-start lg:px-6 lg:py-6">
      <div className="lg:col-span-1 flex flex-col gap-4">
      <section className="clay-card p-4 flex items-center justify-between">
        <div>
          <h1 className="font-headline-2 text-headline-2 text-text-primary">
            Opname Fisik Bulanan
          </h1>
          <p className="font-caption text-caption text-text-muted">
            Bandingkan stok gudang dengan saldo sistem.
          </p>
        </div>
        <Icon name="fact_check" className="text-[28px] text-brand-600" />
      </section>

      <section className="clay-card p-4 flex flex-col gap-2">
        <label className="flex flex-col gap-1">
          <span className="font-caption text-caption text-text-muted">
            Periode opname
          </span>
          <input
            type="month"
            value={period}
            onChange={(e) => setPeriod(e.target.value)}
            className="h-12 px-3 rounded-xl bg-surface-container-low font-body-mono text-body text-text-primary outline-none focus:ring-2 focus:ring-brand-400"
          />
        </label>
        <button
          type="button"
          disabled={busy}
          onClick={openOpname}
          className="h-11 rounded-xl primary-gradient text-on-primary font-body-bold text-body-bold flex items-center justify-center gap-2 transition-transform disabled:opacity-60"
        >
          <Icon name="add" className="text-[20px]" />
          {busy ? "Membuka..." : "Buka atau Lanjutkan Opname"}
        </button>
      </section>

      {opnames.length > 0 ? (
        <section className="clay-card p-4 flex flex-col gap-2">
          <span className="font-body-bold text-body-bold text-text-primary">
            Riwayat opname
          </span>
          <div className="flex gap-2 overflow-x-auto pb-1">
            {opnames.map((row) => (
              <button
                key={row.id}
                type="button"
                onClick={() => setSelectedId(row.id)}
                className={`px-3 py-2 rounded-xl font-caption text-caption whitespace-nowrap flex items-center gap-1.5 ${
                  row.id === selectedId
                    ? "bg-brand-50 text-brand-700"
                    : "bg-surface-container-low text-text-secondary"
                }`}
              >
                <Icon name={row.status === "submitted"
                    ? "task_alt"
                    : row.status === "cancelled"
                      ? "cancel"
                      : "pending"} className="text-[15px]" />
                {periodLabel(row.period_month)}
                <span className="opacity-70">
                  ({row.counted_count}/{row.line_count})
                </span>
              </button>
            ))}
          </div>
        </section>
      ) : null}

      {error ? (
        <p className="rounded-xl bg-danger-surface text-danger-text p-3 font-caption text-caption">
          {error}
        </p>
      ) : null}
      {success ? (
        <p className="rounded-xl bg-success-surface text-success-text p-3 font-caption text-caption">
          {success}
        </p>
      ) : null}

      </div>{/* end left column */}

      {/* Right column: detail opname table */}
      <div className="lg:col-span-2 flex flex-col gap-4">
      {selected ? (
        <section className="clay-card p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <span className="font-body-bold text-body-bold text-text-primary">
              Hitung fisik {periodLabel(selected.period_month)}
            </span>
            <div className="flex items-center gap-2 flex-wrap">
              {!readOnly ? (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={refreshDraftStock}
                    className="h-8 px-2.5 rounded-xl bg-surface-container-low hover:bg-surface-container text-text-primary font-caption text-caption font-semibold flex items-center gap-1.5 transition-colors border border-border-subtle disabled:opacity-60"
                    title="Ambil ulang stok sistem terbaru ke draf ini"
                  >
                    <Icon name="refresh" className="text-[16px]" />
                    Perbarui Stok
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={deleteDraft}
                    className="h-8 px-2.5 rounded-xl bg-danger-surface hover:opacity-90 text-danger-text font-caption text-caption font-semibold flex items-center gap-1.5 transition-opacity border border-danger-base/20 disabled:opacity-60"
                    title="Hapus sesi draf ini agar bisa buka ulang"
                  >
                    <Icon name="delete" className="text-[16px]" />
                    Hapus Draf
                  </button>
                </>
              ) : null}
              <button
                type="button"
                disabled={exporting}
                onClick={handleExportExcel}
                className="h-8 px-2.5 rounded-xl bg-brand-50 hover:bg-brand-100 text-brand-700 font-caption text-caption font-semibold flex items-center gap-1.5 transition-colors border border-brand-200/60 shadow-sm disabled:opacity-60"
                title="Download Laporan Stok Opname (.xlsx)"
              >
                <Icon name="download" className="text-[16px]" />
                {exporting ? "Mengekspor..." : "Export Excel"}
              </button>
              <span className="px-2.5 py-0.5 rounded-full bg-surface-container text-text-secondary font-micro-badge text-micro-badge">
                {readOnly ? "Sudah dikirim" : "Draf"}
              </span>
            </div>
          </div>

          {selectedLines.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <div className="relative flex items-center">
                <Icon
                  name="search"
                  className="text-[18px] text-text-muted absolute left-3 pointer-events-none"
                />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Cari nama produk atau bahan..."
                  className="w-full h-10 pl-9 pr-9 rounded-xl bg-surface-container-low border border-border-subtle font-body text-body text-text-primary outline-none focus:ring-2 focus:ring-brand-400"
                />
                {search ? (
                  <button
                    type="button"
                    onClick={() => setSearch("")}
                    aria-label="Hapus pencarian"
                    className="absolute right-2.5 text-text-muted hover:text-text-primary"
                  >
                    <Icon name="close" className="text-[18px]" />
                  </button>
                ) : null}
              </div>
              {search.trim() ? (
                <span className="font-micro-badge text-micro-badge text-text-muted px-1">
                  Menampilkan {filteredLines.length} dari {selectedLines.length} item
                </span>
              ) : null}
            </div>
          ) : null}

          {selectedLines.length === 0 ? (
            <p className="font-caption text-caption text-text-muted">
              Belum ada item stok pada cabang ini.
            </p>
          ) : filteredLines.length === 0 ? (
            <p className="font-caption text-caption text-text-muted py-4 text-center">
              Tidak ada produk yang cocok dengan pencarian &ldquo;{search.trim()}&rdquo;.
            </p>
          ) : (
            filteredLines.map((line) => {
              const draftValue = counts[line.item_id];
              const shown =
                draftValue !== undefined
                  ? draftValue
                  : line.physical_qty === null
                    ? ""
                    : String(line.physical_qty);
              const physical = shown === "" ? null : Number(shown);
              const delta =
                physical === null || !Number.isFinite(physical)
                  ? null
                  : Math.round((physical - line.system_qty) * 100) / 100;

              const cost = Number(line.unit_cost || 0);
              const costDiff = delta !== null && cost > 0 ? Math.round(delta * cost) : null;

              return (
                <div
                  key={line.id}
                  className="rounded-2xl border border-border-subtle bg-surface-container-low/70 p-3.5 flex flex-col gap-2.5 shadow-sm"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex flex-col min-w-0">
                      <span className="font-body-bold text-body-bold text-text-primary truncate">
                        {line.item_name}
                      </span>
                      {line.purchase_unit && line.purchase_content_qty ? (
                        <span className="text-[11px] text-text-muted">
                          Kemasan: 1 {line.purchase_unit} = {formatAngka(line.purchase_content_qty)} {line.unit}
                          {cost > 0 ? ` (Rp ${formatAngka(cost)}/${line.unit})` : ""}
                        </span>
                      ) : cost > 0 ? (
                        <span className="text-[11px] text-text-muted">
                          Harga Modal: Rp {formatAngka(cost)} / {line.unit}
                        </span>
                      ) : null}
                    </div>

                    <div className="flex flex-col items-end shrink-0">
                      <span className="font-caption text-caption text-text-muted">Stok Sistem</span>
                      <span className="font-body-bold text-body-bold text-text-primary">
                        {formatAngka(line.system_qty)} {line.unit}
                      </span>
                    </div>
                  </div>

                  <div className="flex gap-2 items-center">
                    <div className="flex-1 relative">
                      <input
                        value={shown}
                        onChange={(e) =>
                          setCounts((prev) => ({ ...prev, [line.item_id]: e.target.value }))
                        }
                        disabled={readOnly}
                        inputMode="decimal"
                        placeholder={`Fisik riil (${line.unit})`}
                        className="w-full h-11 px-3 rounded-xl bg-surface font-body-mono text-body text-text-primary outline-none focus:ring-2 focus:ring-brand-400 disabled:opacity-60 border border-border-subtle"
                      />
                    </div>
                    {delta !== null ? (
                      <div className="flex flex-col items-end shrink-0">
                        <span
                          className={`px-2.5 py-1 rounded-xl font-caption text-caption font-semibold flex items-center gap-1 ${
                            delta === 0
                              ? "bg-success-surface text-success-text"
                              : delta < 0
                                ? "bg-danger-surface text-danger-text"
                                : "bg-warning-surface text-warning-text"
                          }`}
                        >
                          <Icon
                            name={delta === 0 ? "check" : delta < 0 ? "trending_down" : "trending_up"}
                            className="text-[14px]"
                          />
                          {delta > 0 ? "+" : ""}
                          {formatAngka(delta)} {line.unit}
                        </span>
                        {costDiff !== null && costDiff !== 0 ? (
                          <span className={`text-[10px] font-bold mt-0.5 ${costDiff < 0 ? "text-danger-text" : "text-warning-text"}`}>
                            {costDiff > 0 ? "+" : ""}Rp {Math.abs(costDiff).toLocaleString("id-ID")}
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                  </div>

                  {!readOnly ? (
                    <input
                      value={notes[line.item_id] ?? line.note ?? ""}
                      onChange={(e) =>
                        setNotes((prev) => ({ ...prev, [line.item_id]: e.target.value }))
                      }
                      placeholder="Alasan selisih (contoh: tumpah, botol bocor, salah hitung...)"
                      className="h-10 px-3 rounded-xl bg-surface font-caption text-caption text-text-primary outline-none focus:ring-2 focus:ring-brand-400 border border-border-subtle/80 placeholder:text-text-muted"
                    />
                  ) : line.note ? (
                    <div className="p-2 rounded-xl bg-surface/80 text-[11px] text-text-secondary italic border border-border-subtle/50">
                      Catatan: {line.note}
                    </div>
                  ) : null}
                </div>
              );
            })
          )}

          {readOnly ? (
            <div className="flex flex-col gap-1">
              <span className="font-caption text-caption text-text-secondary">
                dikirim {new Date(selected.submitted_at ?? selected.created_at).toLocaleString("id-ID")}
              </span>
              {selected.notes ? (
                <span className="font-caption text-caption text-text-muted">
                  {selected.notes}
                </span>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}

      {selected && !readOnly ? (
        <div className="fixed bottom-nav-offset left-0 right-0 z-action-bar px-gutter pb-3 pt-3 bg-surface/95 backdrop-blur-md border-t border-outline-variant flex gap-2 lg:left-[72px] lg:px-6">
          <button
            type="button"
            disabled={busy}
            onClick={saveCounts}
            className="flex-1 py-3.5 lg:py-2.5 rounded-2xl lg:rounded-xl bg-surface-container text-text-secondary font-body-bold text-body-bold flex items-center justify-center gap-1.5 transition-transform disabled:opacity-60"
          >
            <Icon name="save" className="text-[20px]" />
            Simpan Draf
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={submit}
            className="flex-1 py-3.5 lg:py-2.5 rounded-2xl lg:rounded-xl primary-gradient text-on-primary font-body-bold text-body-bold flex items-center justify-center gap-1.5 transition-transform disabled:opacity-60"
          >
            <Icon name={busy ? "hourglass_top" : "task_alt"} className="text-[20px]" />
            Kirim dan Koreksi
          </button>
        </div>
      ) : null}
      </div>{/* end right column */}
    </div>
  );
}