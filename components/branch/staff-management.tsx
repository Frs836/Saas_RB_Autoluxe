"use client";

import { useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { initials } from "@/lib/format";
import { Icon } from "@/components/ui/icon";
import { adjustOffInLieuAction } from "@/app/actions/izin";
import { resetStaffPasswordAction } from "@/app/actions/staff";

export type ManagedStaff = {
  id: string;
  fullName: string;
  role: string;
  roleLabel: string;
  branchId: string | null;
  branchName: string;
  workSchedule: "field" | "office";
  isActive: boolean;
  defaultOffDay: number | null;
  offInLieuBalance?: number;
  facePhotoUrl: string | null;
  faceStatus: string;
  email?: string;
  phoneNumber?: string | null;
  dateOfBirth?: string | null;
  customOpenTime?: string | null;
  customCloseTime?: string | null;
};

const JABATAN: { value: string; label: string }[] = [
  { value: "karyawan",        label: "Karyawan"         },
  { value: "kepala_karyawan", label: "Kepala Karyawan"  },
  { value: "admin_kasir",     label: "Admin Kasir"      },
  { value: "finance",         label: "Finance"          },
  { value: "manager",         label: "Manager Cabang"   },
  { value: "maintainer",      label: "Maintainer"       },
];

const HARI: { value: number; label: string }[] = [
  { value: 0, label: "Minggu" },
  { value: 1, label: "Senin" },
  { value: 2, label: "Selasa" },
  { value: 3, label: "Rabu" },
  { value: 4, label: "Kamis" },
  { value: 5, label: "Jumat" },
  { value: 6, label: "Sabtu" },
];

function hariLabel(nilai: number): string {
  return HARI.find((h) => h.value === nilai)?.label ?? "Tidak diketahui";
}

/* Nilai select harus berupa string; hari yang belum ada disiarkan kosong. */
function hariLiburAktif(s: ManagedStaff): string {
  return s.defaultOffDay === null ? "" : String(s.defaultOffDay);
}

/**
 * Daftar staf yang bisa ditata: status aktif, jabatan, jadwal kerja, dan
 * cabang.
 *
 * Foto yang dipakai adalah sampel wajah hasil pendaftaran Face ID, karena itu
 * satu-satunya foto staf yang sudah pasti milik orang yang dimaksud. Tanpa
 * foto, kartu memakai inisial supaya tetap terbaca.
 */
export function StaffManagement({
  staff,
  branches,
  bisaUbahJabatan,
  bisaHapus = false,
  bisaLihatKredensial = false,
  bisaAturJamKerja = false,
}: {
  staff: ManagedStaff[];
  branches: { id: string; name: string }[];
  bisaUbahJabatan: boolean;
  bisaHapus?: boolean;
  bisaLihatKredensial?: boolean;
  bisaAturJamKerja?: boolean;
}) {
  const router = useRouter();
  const [terbuka, setTerbuka] = useState<string | null>(null);
  const [sibuk, setSibuk] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sukses, setSukses] = useState<string | null>(null);
  const [adjustState, setAdjustState] = useState<{
    profileId: string;
    amount: number;
    reason: string;
  } | null>(null);
  const [scheduleDraft, setScheduleDraft] = useState<
    Record<string, { open: string; close: string }>
  >({});
  const [resetPwDraft, setResetPwDraft] = useState<Record<string, string>>({});

  async function saveCustomSchedule(s: ManagedStaff) {
    const draft = scheduleDraft[s.id] ?? {
      open: s.customOpenTime ?? "",
      close: s.customCloseTime ?? "",
    };
    setSibuk(s.id);
    setError(null);
    setSukses(null);
    const supabase = createClient();
    const { error: rpcErr } = await (supabase as any).rpc("update_staff_schedule_times", {
      p_profile_id: s.id,
      p_work_schedule: s.workSchedule,
      p_custom_open_time: draft.open.trim() || null,
      p_custom_close_time: draft.close.trim() || null,
    });
    setSibuk(null);
    if (rpcErr) {
      setError(`Gagal menyimpan jam kerja: ${rpcErr.message}`);
      return;
    }
    setSukses(`Jam kerja manual ${s.fullName} tersimpan.`);
    router.refresh();
  }

  async function handleManualPasswordReset(s: ManagedStaff) {
    const pw = (resetPwDraft[s.id] ?? "").trim();
    if (pw.length < 8) {
      setError("Password baru minimal 8 karakter.");
      return;
    }
    setSibuk(s.id);
    setError(null);
    setSukses(null);
    const res = await resetStaffPasswordAction(s.id, pw);
    setSibuk(null);
    if (!res.ok) {
      setError(`Gagal reset password: ${res.message}`);
      return;
    }
    setResetPwDraft((prev) => ({ ...prev, [s.id]: "" }));
    setSukses(`Password baru untuk ${s.fullName} berhasil ditetapkan.`);
  }
  // Track IDs whose photo failed to load so we fall back to initials
  const [photoError, setPhotoError] = useState<Set<string>>(new Set());
  const handlePhotoError = useCallback((id: string) => {
    setPhotoError((prev) => new Set(prev).add(id));
  }, []);

  async function handleAdjustOffInLieu(
    profileId: string,
    amount: number,
    reason: string,
  ) {
    if (!amount || isNaN(amount)) {
      setError("Jumlah hari harus diisi dan tidak boleh 0");
      return;
    }
    if (!reason.trim()) {
      setError("Keterangan penyesuaian harus diisi");
      return;
    }
    setSibuk(profileId);
    setError(null);
    setSukses(null);
    const res = await adjustOffInLieuAction(profileId, amount, reason.trim());
    setSibuk(null);
    if (!res.ok) {
      setError(`Gagal menyesuaikan saldo: ${res.message}`);
      return;
    }
    setSukses("Saldo tabungan libur berhasil disesuaikan.");
    setAdjustState(null);
    router.refresh();
  }

  /**
   * Menyimpan perubahan staf.
   *
   * Setiap perubahan selalu menghasilkan umpan balik. Sebelumnya select hari
   * libur memanggil fungsi ini tanpa pesan apa pun, sehingga ketika gagal
   * tidak ada yang bergerak dan tidak ada yang tahu alasannya. Sekarang nama
   * field diterjemahkan jadi kalimat, dan hasilnya ditulis baik saat berhasil
   * maupun saat gagal.
   */
  async function simpan(
    profileId: string,
    perubahan: Record<string, unknown>,
    keterangan: string,
  ) {
    setSibuk(profileId);
    setError(null);
    setSukses(null);
    const supabase = createClient();
    const { error: rpcError } = await supabase.rpc("update_staff_profile", {
      p_profile_id: profileId,
      ...perubahan,
    });
    setSibuk(null);
    if (rpcError) {
      // Tangani error khusus "User not allowed" / hak akses
      if (rpcError.message.includes("tidak bisa") || rpcError.message.includes("hanya bisa") || rpcError.message.includes("User not allowed") || rpcError.message.includes("hanya owner")) {
        setError(`${keterangan} gagal: Anda tidak memiliki hak akses untuk melakukan perubahan ini.`);
      } else {
        setError(`${keterangan} gagal: ${rpcError.message}`);
      }
      return;
    }
    setSukses(`${keterangan} tersimpan.`);
    router.refresh();
  }

  async function hapus(profileId: string, namaStaf: string) {
    const konfirmasi = typeof window !== "undefined"
      ? window.confirm(
          `Hapus permanen akun "${namaStaf}"?\n\n` +
          `Tindakan ini TIDAK BISA dibatalkan.\n` +
          `Semua data absensi, order, dan tim yang terkait akan terputus dari akun ini.\n\n` +
          `Ketik OK untuk lanjutkan.`
        )
      : false;
    if (!konfirmasi) return;

    setSibuk(profileId);
    setError(null);
    setSukses(null);
    const supabase = createClient();
    const { error: rpcError } = await supabase.rpc("delete_staff_profile" as any, {
      p_profile_id: profileId,
    });
    setSibuk(null);
    if (rpcError) {
      setError(`Gagal menghapus: ${rpcError.message}`);
      return;
    }
    setSukses(`Akun "${namaStaf}" berhasil dihapus.`);
    router.refresh();
  }

  return (
    <section className="flex flex-col gap-2">
      {error ? (
        <div className="p-3 rounded-xl bg-danger-surface text-danger-text font-caption text-caption flex items-center gap-2">
          <Icon name="error" className="text-[18px] shrink-0" />
          <span className="flex-1">{error}</span>
        </div>
      ) : null}

      {sukses ? (
        <div className="p-3 rounded-xl bg-success-surface text-success-text font-caption text-caption flex items-center gap-2">
          <Icon name="check_circle" className="text-[18px] shrink-0" />
          <span className="flex-1">{sukses}</span>
        </div>
      ) : null}

      {staff.map((s) => {
        const buka = terbuka === s.id;
        const sibukBaris = sibuk === s.id;
        return (
          <article key={s.id} className="clay-card rounded-[10px] p-4 flex flex-col gap-2.5">
            <div className="flex items-start gap-3">
              {s.facePhotoUrl && !photoError.has(s.id) ? (
                <img
                  src={s.facePhotoUrl}
                  alt={s.fullName}
                  loading="lazy"
                  onError={() => handlePhotoError(s.id)}
                  className="w-12 h-12 lg:w-16 lg:h-16 rounded-full object-cover shrink-0 border border-border"
                />
              ) : (
                <span className="w-12 h-12 lg:w-16 lg:h-16 rounded-full border border-brand-200 bg-brand-50 text-brand-700 font-headline-2 text-headline-2 flex items-center justify-center shrink-0 select-none">
                  {initials(s.fullName)}
                </span>
              )}
              <div className="min-w-0 flex-1">
                <p className="font-body-bold text-body-bold lg:font-headline-3 lg:text-headline-3 text-text-primary truncate">
                  {s.fullName}
                </p>
                <p className="font-caption text-caption lg:font-body lg:text-body text-text-muted truncate">
                  {s.roleLabel} · {s.branchName}
                </p>
                <div className="flex flex-wrap gap-1.5 mt-1">
                  <span
                    className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-[6px] border font-micro-badge text-micro-badge ${
                      s.isActive
                        ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                        : "bg-surface-container text-text-muted border-border"
                    }`}
                  >
                    <Icon
                      name={s.isActive ? "task_alt" : "block"}
                      className="text-[13px]"
                    />
                    {s.isActive ? "Aktif" : "Nonaktif"}
                  </span>
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[6px] border border-border bg-surface-container font-micro-badge text-micro-badge text-text-secondary">
                    {s.workSchedule === "office" ? "Kantor" : "Lapangan"}
                  </span>
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[6px] border border-border bg-surface-container font-micro-badge text-micro-badge text-text-secondary">
                    <Icon name="face_retouching_natural" className="text-[13px]" />
                    {s.faceStatus}
                  </span>
                  {(s.offInLieuBalance ?? 0) > 0 ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[6px] border border-brand-200 bg-brand-50 text-brand-700 font-micro-badge text-micro-badge font-semibold">
                      <Icon name="event_repeat" className="text-[13px]" />
                      Libur: {s.offInLieuBalance} hr
                    </span>
                  ) : null}
                </div>
              </div>
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setTerbuka(buka ? null : s.id)}
                className="flex-1 min-h-11 rounded-[8px] border border-border bg-surface text-text-secondary font-caption text-caption flex items-center justify-center gap-1.5 hover:bg-surface-container transition-colors"
              >
                <Icon name="tune" className="text-[18px]" />
                {buka ? "Tutup" : "Atur"}
              </button>
              <button
                type="button"
                disabled={sibukBaris}
                onClick={() =>
                  simpan(
                    s.id,
                    { p_is_active: !s.isActive },
                    s.isActive ? "Penonaktifan staf" : "Pengaktifan staf",
                  )
                }
                className={`flex-1 min-h-11 rounded-[8px] border font-caption text-caption flex items-center justify-center gap-1.5 transition-colors disabled:opacity-60 ${
                  s.isActive
                    ? "bg-amber-50 text-amber-700 border-amber-200 hover:bg-amber-100"
                    : "bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100"
                }`}
              >
                <Icon
                  name={sibukBaris ? "hourglass_top" : s.isActive ? "block" : "restart_alt"}
                  className="text-[18px]"
                />
                {s.isActive ? "Nonaktifkan" : "Aktifkan"}
              </button>
              {bisaHapus && (
                <button
                  type="button"
                  disabled={sibukBaris}
                  onClick={() => hapus(s.id, s.fullName)}
                  title="Hapus permanen akun staf ini"
                  className="w-11 min-h-11 rounded-[8px] border border-red-200 bg-red-50 text-red-700 flex items-center justify-center shrink-0 hover:bg-red-100 transition-colors disabled:opacity-60"
                  aria-label="Hapus akun staf"
                >
                  <Icon name="delete" className="text-[18px]" />
                </button>
              )}
            </div>

            {buka ? (
              <div className="pt-3 mt-1 border-t border-border flex flex-col gap-3">
                <label className="flex flex-col gap-1">
                  <span className="font-micro-badge text-micro-badge text-text-muted">
                    Jabatan
                  </span>
                  <select
                    defaultValue={s.role}
                    disabled={!bisaUbahJabatan || sibukBaris}
                    onChange={(e) =>
                      simpan(
                        s.id,
                        { p_role: e.target.value },
                        "Perubahan jabatan",
                      )
                    }
                    className="h-11 px-3.5 rounded-[8px] border border-border bg-surface font-body text-body text-text-primary outline-none focus:border-brand-500 focus:ring-1 focus:ring-brand-500 disabled:opacity-60"
                  >
                    {JABATAN.map((j) => (
                      <option key={j.value} value={j.value}>
                        {j.label}
                      </option>
                    ))}
                  </select>
                  {!bisaUbahJabatan ? (
                    <span className="font-micro-badge text-micro-badge text-text-muted">
                      Hanya owner yang bisa mengubah jabatan.
                    </span>
                  ) : null}
                </label>

                <label className="flex flex-col gap-1">
                  <span className="font-micro-badge text-micro-badge text-text-muted">
                    Jadwal Kerja
                  </span>
                  <select
                    defaultValue={s.workSchedule}
                    disabled={sibukBaris}
                    onChange={(e) =>
                      simpan(
                        s.id,
                        { p_work_schedule: e.target.value },
                        "Perubahan jadwal kerja",
                      )
                    }
                    className="h-11 px-3.5 rounded-[8px] border border-border bg-surface font-body text-body text-text-primary outline-none focus:border-brand-500 focus:ring-1 focus:ring-brand-500 disabled:opacity-60"
                  >
                    <option value="field">Lapangan</option>
                    <option value="office">Kantor</option>
                  </select>
                </label>

                <label className="flex flex-col gap-1">
                  <span className="font-micro-badge text-micro-badge text-text-muted">
                    Cabang
                  </span>
                  <select
                    defaultValue={s.branchId ?? ""}
                    disabled={sibukBaris}
                    onChange={(e) =>
                      simpan(
                        s.id,
                        { p_branch_id: e.target.value },
                        "Pemindahan cabang",
                      )
                    }
                    className="h-11 px-3.5 rounded-[8px] border border-border bg-surface font-body text-body text-text-primary outline-none focus:border-brand-500 focus:ring-1 focus:ring-brand-500 disabled:opacity-60"
                  >
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="flex flex-col gap-1">
                  <span className="font-micro-badge text-micro-badge text-text-muted">
                    Hari Libur Rutin
                  </span>
                  <select
                    value={hariLiburAktif(s)}
                    disabled={sibukBaris}
                    onChange={(e) => {
                      if (e.target.value === "") return;
                      const terpilih = HARI.find(
                        (h) => h.value === Number(e.target.value),
                      );
                      simpan(
                        s.id,
                        { p_default_off_day: Number(e.target.value) },
                        `Setelan hari libur ${terpilih?.label ?? ""}`.trim(),
                      );
                    }}
                    className="h-11 px-3.5 rounded-[8px] border border-border bg-surface font-body text-body text-text-primary outline-none focus:border-brand-500 focus:ring-1 focus:ring-brand-500 disabled:opacity-60"
                  >
                    <option value="">Pilih hari...</option>
                    {HARI.map((h) => (
                      <option key={h.value} value={h.value}>
                        {h.label}
                      </option>
                    ))}
                  </select>
                  <span className="font-micro-badge text-micro-badge text-text-muted">
                    {s.defaultOffDay === null
                      ? "Belum ada hari libur rutin."
                      : `Setiap ${hariLabel(s.defaultOffDay)}, sistem menandai kehadiran sebagai libur shift.`}
                  </span>
                </label>

                {/* Tabungan Libur Pengganti */}
                <div className="p-3 rounded-[8px] bg-surface-container-low border border-border flex flex-col gap-2">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1.5">
                      <Icon name="event_repeat" className="text-[18px] text-brand-600" />
                      <span className="font-caption text-caption font-semibold text-text-primary">
                        Tabungan Libur Pengganti
                      </span>
                    </div>
                    <span className="px-2 py-0.5 rounded-[6px] border border-brand-200 bg-brand-50 text-brand-700 font-micro-badge text-micro-badge font-bold">
                      {s.offInLieuBalance ?? 0} hari
                    </span>
                  </div>
                  <p className="font-micro-badge text-micro-badge text-text-muted leading-relaxed">
                    Staf mendapat +1 hari otomatis jika hadir bekerja di hari libur rutinnya. Saldo dapat dipakai untuk pengajuan izin libur pengganti.
                  </p>

                  {bisaUbahJabatan ? (
                    adjustState?.profileId === s.id ? (
                      <div className="pt-2 border-t border-border flex flex-col gap-2">
                        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                          <label className="flex flex-col gap-0.5">
                            <span className="font-micro-badge text-micro-badge text-text-muted">Perubahan (hari)</span>
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => setAdjustState((prev) => (prev ? { ...prev, amount: prev.amount - 1 } : null))}
                                className="w-8 h-8 rounded-[6px] border border-border bg-surface text-text-primary flex items-center justify-center font-bold text-sm hover:bg-surface-container"
                              >
                                -
                              </button>
                              <input
                                type="number"
                                value={adjustState.amount}
                                onChange={(e) => {
                                  const val = parseInt(e.target.value, 10);
                                  setAdjustState((prev) => (prev ? { ...prev, amount: isNaN(val) ? 0 : val } : null));
                                }}
                                className="w-16 h-8 text-center rounded-[6px] border border-border bg-surface font-body text-body text-text-primary outline-none focus:border-brand-500"
                              />
                              <button
                                type="button"
                                onClick={() => setAdjustState((prev) => (prev ? { ...prev, amount: prev.amount + 1 } : null))}
                                className="w-8 h-8 rounded-[6px] border border-border bg-surface text-text-primary flex items-center justify-center font-bold text-sm hover:bg-surface-container"
                              >
                                +
                              </button>
                            </div>
                          </label>
                          <label className="flex-1 flex flex-col gap-0.5">
                            <span className="font-micro-badge text-micro-badge text-text-muted">Keterangan / Alasan</span>
                            <input
                              type="text"
                              placeholder="Misal: Lembur kejar deadline"
                              value={adjustState.reason}
                              onChange={(e) => setAdjustState((prev) => (prev ? { ...prev, reason: e.target.value } : null))}
                              className="h-8 px-2.5 rounded-[6px] border border-border bg-surface font-body text-caption text-text-primary outline-none focus:border-brand-500"
                            />
                          </label>
                        </div>
                        <div className="flex justify-end gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => setAdjustState(null)}
                            className="px-2.5 py-1 text-xs rounded-[6px] border border-border bg-surface text-text-muted hover:bg-surface-container"
                          >
                            Batal
                          </button>
                          <button
                            type="button"
                            disabled={sibukBaris || adjustState.amount === 0 || !adjustState.reason.trim()}
                            onClick={() => handleAdjustOffInLieu(s.id, adjustState.amount, adjustState.reason)}
                            className="px-3 py-1 text-xs font-semibold rounded-[6px] bg-brand-600 text-white hover:bg-brand-700 transition-colors disabled:opacity-50"
                          >
                            Simpan Saldo
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="pt-1 flex items-center justify-end">
                        <button
                          type="button"
                          onClick={() => setAdjustState({ profileId: s.id, amount: 1, reason: "" })}
                          className="text-xs font-semibold text-brand-600 hover:text-brand-700 flex items-center gap-1"
                        >
                          <Icon name="tune" className="text-[14px]" />
                          Sesuaikan Saldo Manual
                        </button>
                      </div>
                    )
                  ) : null}
                </div>

                {bisaAturJamKerja && (
                  <div className="p-3 rounded-[8px] bg-surface-container-low border border-border flex flex-col gap-2">
                    <span className="font-caption text-caption font-semibold text-text-primary flex items-center gap-1.5">
                      <Icon name="schedule" className="text-[17px] text-primary" />
                      Jam Masuk &amp; Pulang Manual (Opsional)
                    </span>
                    <p className="font-micro-badge text-micro-badge text-text-muted">
                      Kosongkan untuk mengikuti jadwal default cabang (Lapangan 07:30 / Kantor 10:00).
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="flex flex-col gap-0.5">
                        <span className="text-[10px] text-text-muted">Jam Masuk</span>
                        <input
                          type="time"
                          value={scheduleDraft[s.id]?.open ?? s.customOpenTime ?? ""}
                          onChange={(e) =>
                            setScheduleDraft((prev) => ({
                              ...prev,
                              [s.id]: {
                                open: e.target.value,
                                close: prev[s.id]?.close ?? s.customCloseTime ?? "",
                              },
                            }))
                          }
                          className="h-9 px-2 rounded-[6px] border border-border bg-surface text-[12px]"
                        />
                      </label>
                      <label className="flex flex-col gap-0.5">
                        <span className="text-[10px] text-text-muted">Jam Pulang</span>
                        <input
                          type="time"
                          value={scheduleDraft[s.id]?.close ?? s.customCloseTime ?? ""}
                          onChange={(e) =>
                            setScheduleDraft((prev) => ({
                              ...prev,
                              [s.id]: {
                                open: prev[s.id]?.open ?? s.customOpenTime ?? "",
                                close: e.target.value,
                              },
                            }))
                          }
                          className="h-9 px-2 rounded-[6px] border border-border bg-surface text-[12px]"
                        />
                      </label>
                    </div>
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        disabled={sibukBaris}
                        onClick={() => void saveCustomSchedule(s)}
                        className="px-3 h-8 rounded-[6px] bg-primary text-white font-caption text-[11px] font-semibold disabled:opacity-50"
                      >
                        Simpan Jam Kerja
                      </button>
                    </div>
                  </div>
                )}

                {bisaLihatKredensial && (
                  <div className="p-3 rounded-[8px] bg-indigo-50/60 border border-indigo-200 flex flex-col gap-2">
                    <span className="font-caption text-caption font-semibold text-indigo-900 flex items-center gap-1.5">
                      <Icon name="badge" className="text-[17px] text-indigo-600" />
                      Data Akun &amp; Reset Password (Maintainer)
                    </span>
                    <div className="grid grid-cols-1 gap-1 text-[12px] text-slate-700">
                      <p>
                        Email: <strong className="font-mono">{s.email ?? "-"}</strong>
                      </p>
                      <p>
                        No. HP / WA: <strong>{s.phoneNumber || "-"}</strong>
                      </p>
                      <p>
                        Tanggal Lahir: <strong>{s.dateOfBirth || "-"}</strong>
                      </p>
                    </div>
                    <div className="flex gap-2 pt-1 border-t border-indigo-200/80">
                      <input
                        type="text"
                        value={resetPwDraft[s.id] ?? ""}
                        onChange={(e) =>
                          setResetPwDraft((prev) => ({ ...prev, [s.id]: e.target.value }))
                        }
                        placeholder="Set password baru (min 8 karakter)"
                        className="flex-1 h-9 px-2.5 rounded-[6px] border border-indigo-200 bg-white text-[12px]"
                      />
                      <button
                        type="button"
                        disabled={sibukBaris}
                        onClick={() => void handleManualPasswordReset(s)}
                        className="h-9 px-3 rounded-[6px] bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-body-bold disabled:opacity-50"
                      >
                        Set Password
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : null}
          </article>
        );
      })}
    </section>
  );
}