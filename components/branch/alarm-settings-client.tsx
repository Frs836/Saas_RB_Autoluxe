"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { Icon } from "@/components/ui/icon";

export type BranchAlarmConfig = {
  id: string;
  branchName: string;
  operatingOpenTime: string;
  operatingCloseTime: string;
  alarmOpenEnabled: boolean;
  alarmOpenOffsetMinutes: number;
  alarmCloseEnabled: boolean;
  alarmCloseOffsetMinutes: number;
  alarmAbsenEnabled: boolean;
  alarmAbsenOffsetMinutes: number;
  alarmDurationSeconds: number;
  alarmSoundUrl: string | null;
  alarmOpenSoundUrl: string | null;
  alarmCloseSoundUrl: string | null;
  alarmAbsenSoundUrl: string | null;
  tvDisplayToken: string | null;
};

type AlarmSoundKey = "open" | "close" | "absen";

export function AlarmSettingsClient({
  branches,
}: {
  branches: BranchAlarmConfig[];
}) {
  const router = useRouter();
  const [selectedBranchId, setSelectedBranchId] = useState(branches[0]?.id ?? "");
  const selected = branches.find((b) => b.id === selectedBranchId) ?? branches[0];

  const [openEnabled, setOpenEnabled] = useState(selected?.alarmOpenEnabled ?? true);
  const [openOffset, setOpenOffset] = useState(selected?.alarmOpenOffsetMinutes ?? 10);
  const [closeEnabled, setCloseEnabled] = useState(selected?.alarmCloseEnabled ?? true);
  const [closeOffset, setCloseOffset] = useState(selected?.alarmCloseOffsetMinutes ?? 10);
  const [absenEnabled, setAbsenEnabled] = useState(selected?.alarmAbsenEnabled ?? true);
  const [absenOffset, setAbsenOffset] = useState(selected?.alarmAbsenOffsetMinutes ?? 10);
  const [durationSec, setDurationSec] = useState(selected?.alarmDurationSeconds ?? 60);
  const [openSoundUrl, setOpenSoundUrl] = useState(
    selected?.alarmOpenSoundUrl ?? selected?.alarmSoundUrl ?? "",
  );
  const [closeSoundUrl, setCloseSoundUrl] = useState(
    selected?.alarmCloseSoundUrl ?? selected?.alarmSoundUrl ?? "",
  );
  const [absenSoundUrl, setAbsenSoundUrl] = useState(
    selected?.alarmAbsenSoundUrl ?? selected?.alarmSoundUrl ?? "",
  );

  const [uploadingKey, setUploadingKey] = useState<AlarmSoundKey | null>(null);
  const [saving, setSaving] = useState(false);
  const [testingKey, setTestingKey] = useState<AlarmSoundKey | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [copiedTv, setCopiedTv] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  function setSoundByKey(key: AlarmSoundKey, url: string) {
    if (key === "open") setOpenSoundUrl(url);
    else if (key === "close") setCloseSoundUrl(url);
    else setAbsenSoundUrl(url);
  }

  function selectBranch(id: string) {
    setSelectedBranchId(id);
    const b = branches.find((x) => x.id === id);
    if (!b) return;
    setOpenEnabled(b.alarmOpenEnabled);
    setOpenOffset(b.alarmOpenOffsetMinutes);
    setCloseEnabled(b.alarmCloseEnabled);
    setCloseOffset(b.alarmCloseOffsetMinutes);
    setAbsenEnabled(b.alarmAbsenEnabled);
    setAbsenOffset(b.alarmAbsenOffsetMinutes);
    setDurationSec(b.alarmDurationSeconds);
    setOpenSoundUrl(b.alarmOpenSoundUrl ?? b.alarmSoundUrl ?? "");
    setCloseSoundUrl(b.alarmCloseSoundUrl ?? b.alarmSoundUrl ?? "");
    setAbsenSoundUrl(b.alarmAbsenSoundUrl ?? b.alarmSoundUrl ?? "");
    setError(null);
    setInfo(null);
  }

  async function handleUploadMp3(key: AlarmSoundKey, file: File) {
    if (!selected) return;
    setUploadingKey(key);
    setError(null);
    setInfo(null);
    try {
      const ext = file.name.split(".").pop()?.toLowerCase() || "mp3";
      const path = `${selected.id}/alarm_${key}_${Date.now()}.${ext}`;
      const supabase = createClient();
      const { error: upErr } = await supabase.storage
        .from("alarm-sounds")
        .upload(path, file, { upsert: true, contentType: file.type || "audio/mpeg" });
      if (upErr) throw new Error(upErr.message);

      const { data: pub } = supabase.storage.from("alarm-sounds").getPublicUrl(path);
      setSoundByKey(key, pub.publicUrl);
      setInfo("File audio berhasil diunggah. Klik 'Simpan Pengaturan Alarm' untuk menerapkan.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Gagal mengunggah audio alarm.");
    } finally {
      setUploadingKey(null);
    }
  }

  function handlePreviewAudio(key: AlarmSoundKey, url: string) {
    if (testingKey === key) {
      audioRef.current?.pause();
      if (audioRef.current) audioRef.current.currentTime = 0;
      setTestingKey(null);
      return;
    }
    audioRef.current?.pause();
    if (audioRef.current) audioRef.current.currentTime = 0;

    if (url.trim()) {
      const audio = new Audio(url.trim());
      audioRef.current = audio;
      setTestingKey(key);
      audio.onended = () => setTestingKey(null);
      audio.onerror = () => {
        setTestingKey(null);
        setError("Gagal memutar file audio MP3. Pastikan URL valid.");
      };
      void audio.play().catch(() => {
        setTestingKey(null);
      });
    } else {
      setTestingKey(null);
      setInfo("Belum ada MP3 custom — sistem akan memakai nada sirine bawaan.");
    }
  }

  async function handleSave() {
    if (!selected) return;
    setSaving(true);
    setError(null);
    setInfo(null);
    const supabase = createClient();
    const { error: rpcErr } = await (supabase as any).rpc("update_branch_alarm_settings", {
      p_branch_id: selected.id,
      p_alarm_open_enabled: openEnabled,
      p_alarm_open_offset_minutes: Math.max(1, Number(openOffset) || 10),
      p_alarm_close_enabled: closeEnabled,
      p_alarm_close_offset_minutes: Math.max(1, Number(closeOffset) || 10),
      p_alarm_absen_enabled: absenEnabled,
      p_alarm_absen_offset_minutes: Math.max(1, Number(absenOffset) || 10),
      p_alarm_duration_seconds: Math.max(0, Number(durationSec) || 0),
      p_alarm_sound_url:
        openSoundUrl.trim() || closeSoundUrl.trim() || absenSoundUrl.trim() || null,
      p_alarm_open_sound_url: openSoundUrl.trim() || null,
      p_alarm_close_sound_url: closeSoundUrl.trim() || null,
      p_alarm_absen_sound_url: absenSoundUrl.trim() || null,
    });
    setSaving(false);
    if (rpcErr) {
      setError(rpcErr.message);
      return;
    }
    setInfo("Pengaturan alarm operasional cabang berhasil disimpan.");
    router.refresh();
  }

  const tvUrl =
    typeof window !== "undefined" && selected?.tvDisplayToken
      ? `${window.location.origin}/tv?branch=${encodeURIComponent(selected.id)}&token=${encodeURIComponent(selected.tvDisplayToken)}`
      : selected?.tvDisplayToken
        ? `/tv?branch=${encodeURIComponent(selected.id)}&token=${encodeURIComponent(selected.tvDisplayToken)}`
        : "";

  return (
    <div className="px-gutter py-4 lg:max-w-3xl lg:mx-auto flex flex-col gap-4 pb-nav-plain lg:pb-8">
      {branches.length > 1 && (
        <div className="clay-card rounded-[10px] p-4 flex flex-col gap-1.5">
          <span className="font-caption text-caption font-semibold text-text-secondary">
            Pilih Cabang
          </span>
          <select
            value={selectedBranchId}
            onChange={(e) => selectBranch(e.target.value)}
            className="h-10 px-3 rounded-[8px] border border-border-strong bg-surface text-body"
          >
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.branchName} ({b.operatingOpenTime.slice(0, 5)} - {b.operatingCloseTime.slice(0, 5)} WIB)
              </option>
            ))}
          </select>
        </div>
      )}

      {error && (
        <div className="p-3 rounded-[8px] bg-danger-surface border border-red-200 text-danger-text text-caption flex items-center gap-2">
          <Icon name="error" className="text-[18px] shrink-0" />
          {error}
        </div>
      )}
      {info && (
        <div className="p-3 rounded-[8px] bg-success-surface border border-emerald-200 text-success-text text-caption flex items-center gap-2">
          <Icon name="check_circle" className="text-[18px] shrink-0" />
          {info}
        </div>
      )}

      {/* 1. Waktu Alarm (In Time, Out Time, Absen) */}
      <section className="clay-card rounded-[10px] p-4 flex flex-col gap-3">
        <h2 className="font-headline-3 text-headline-3 text-text-primary flex items-center gap-2">
          <Icon name="alarm" className="text-[20px] text-primary" />
          Spesifikasi Waktu Alarm
        </h2>

        <div className="grid grid-cols-1 gap-3">
          <div className="p-3 rounded-[8px] border border-border bg-surface-container-low flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={openEnabled}
                onChange={(e) => setOpenEnabled(e.target.checked)}
                className="w-4 h-4 rounded text-primary"
              />
              <div>
                <p className="font-body-bold text-[13px] text-text-primary">Alarm Buka Carwash (In Time)</p>
                <p className="text-[11px] text-text-muted">Jam buka cabang: {selected?.operatingOpenTime.slice(0, 5)} WIB</p>
              </div>
            </label>
            <label className="flex items-center gap-1.5 text-[12px]">
              <span>Bunyi</span>
              <input
                type="number"
                min={1}
                max={120}
                value={openOffset}
                onChange={(e) => setOpenOffset(Number(e.target.value))}
                className="w-16 h-9 px-2 rounded-[6px] border border-border-strong bg-surface text-center font-bold tabular-nums"
              />
              <span>menit sebelum buka</span>
            </label>
          </div>

          <div className="p-3 rounded-[8px] border border-border bg-surface-container-low flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={closeEnabled}
                onChange={(e) => setCloseEnabled(e.target.checked)}
                className="w-4 h-4 rounded text-primary"
              />
              <div>
                <p className="font-body-bold text-[13px] text-text-primary">Alarm Tutup Carwash (Out Time)</p>
                <p className="text-[11px] text-text-muted">Jam tutup cabang: {selected?.operatingCloseTime.slice(0, 5)} WIB</p>
              </div>
            </label>
            <label className="flex items-center gap-1.5 text-[12px]">
              <span>Bunyi</span>
              <input
                type="number"
                min={1}
                max={120}
                value={closeOffset}
                onChange={(e) => setCloseOffset(Number(e.target.value))}
                className="w-16 h-9 px-2 rounded-[6px] border border-border-strong bg-surface text-center font-bold tabular-nums"
              />
              <span>menit sebelum tutup</span>
            </label>
          </div>

          <div className="p-3 rounded-[8px] border border-border bg-surface-container-low flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={absenEnabled}
                onChange={(e) => setAbsenEnabled(e.target.checked)}
                className="w-4 h-4 rounded text-primary"
              />
              <div>
                <p className="font-body-bold text-[13px] text-text-primary">Alarm Disiplin Absen Masuk</p>
                <p className="text-[11px] text-text-muted">Mengikuti jam masuk pribadi tiap staf (Owner otomatis dikecualikan)</p>
              </div>
            </label>
            <label className="flex items-center gap-1.5 text-[12px]">
              <span>Bunyi</span>
              <input
                type="number"
                min={1}
                max={120}
                value={absenOffset}
                onChange={(e) => setAbsenOffset(Number(e.target.value))}
                className="w-16 h-9 px-2 rounded-[6px] border border-border-strong bg-surface text-center font-bold tabular-nums"
              />
              <span>menit sebelum jam absen</span>
            </label>
          </div>
        </div>
      </section>

      {/* 2. Durasi Bunyi & MP3 Custom */}
      <section className="clay-card rounded-[10px] p-4 flex flex-col gap-3">
        <h2 className="font-headline-3 text-headline-3 text-text-primary flex items-center gap-2">
          <Icon name="music_note" className="text-[20px] text-primary" />
          Durasi Bunyi &amp; Suara Alarm (MP3)
        </h2>

        <label className="flex flex-col gap-1">
          <span className="font-caption text-caption text-text-secondary font-semibold">
            Durasi Maksimal Bunyi Alarm
          </span>
          <select
            value={durationSec}
            onChange={(e) => setDurationSec(Number(e.target.value))}
            className="h-10 px-3 rounded-[8px] border border-border-strong bg-surface text-body"
          >
            <option value={30}>30 Detik</option>
            <option value={60}>1 Menit</option>
            <option value={120}>2 Menit</option>
            <option value={180}>3 Menit</option>
            <option value={300}>5 Menit</option>
            <option value={0}>Terus berbunyi sampai dimatikan manual</option>
          </select>
        </label>

        <div className="flex flex-col gap-3 pt-1">
          <span className="font-caption text-caption text-text-secondary font-semibold">
            File Audio Sirine MP3 per Kategori Alarm (Opsional)
          </span>
          {(
            [
              {
                key: "open" as const,
                label: "1. Sirine Alarm Buka Carwash (In Time)",
                url: openSoundUrl,
              },
              {
                key: "close" as const,
                label: "2. Sirine Alarm Tutup Carwash (Out Time)",
                url: closeSoundUrl,
              },
              {
                key: "absen" as const,
                label: "3. Sirine Alarm Disiplin Absen Masuk",
                url: absenSoundUrl,
              },
            ] as const
          ).map((item) => {
            const isUploading = uploadingKey === item.key;
            const isTesting = testingKey === item.key;
            return (
              <div
                key={item.key}
                className="p-3 rounded-[8px] border border-border bg-surface-container-low flex flex-col gap-2"
              >
                <span className="font-body-bold text-[13px] text-text-primary">
                  {item.label}
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="h-9 px-3 rounded-[8px] bg-brand-50 border border-brand-200 text-brand-700 font-body-bold text-[12px] flex items-center gap-1.5 cursor-pointer hover:bg-brand-100">
                    <Icon name="upload_file" className="text-[16px]" />
                    {isUploading ? "Mengunggah..." : "Unggah MP3 / WAV"}
                    <input
                      type="file"
                      accept="audio/mpeg,audio/mp3,audio/wav,audio/ogg,.mp3,.wav,.ogg"
                      className="sr-only"
                      disabled={isUploading}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        e.target.value = "";
                        if (f) void handleUploadMp3(item.key, f);
                      }}
                    />
                  </label>

                  <button
                    type="button"
                    onClick={() => handlePreviewAudio(item.key, item.url)}
                    className="h-9 px-3 rounded-[8px] border border-border-strong bg-surface text-text-primary font-body-bold text-[12px] flex items-center gap-1.5"
                  >
                    <Icon name={isTesting ? "stop" : "play_arrow"} className="text-[16px]" />
                    {isTesting ? "Hentikan" : "Tes Bunyi"}
                  </button>

                  {item.url && (
                    <button
                      type="button"
                      onClick={() => setSoundByKey(item.key, "")}
                      className="h-9 px-3 rounded-[8px] border border-red-200 bg-red-50 text-red-700 text-[12px] font-semibold"
                    >
                      Pakai Nada Bawaan
                    </button>
                  )}
                </div>
                <p className="text-[11px] text-text-muted break-all">
                  Audio aktif:{" "}
                  <b>{item.url ? item.url : "Sirine Bawaan Sistem (Web Audio)"}</b>
                </p>
              </div>
            );
          })}
        </div>

        <button
          type="button"
          disabled={saving}
          onClick={() => void handleSave()}
          className="w-full h-11 rounded-[8px] primary-gradient text-white font-body-bold text-body-bold flex items-center justify-center gap-2 disabled:opacity-50 mt-1"
        >
          <Icon name="save" className="text-[18px]" />
          {saving ? "Menyimpan..." : "Simpan Pengaturan Alarm"}
        </button>
      </section>

      {/* 3. Link Wireless TV Ruang Tunggu */}
      {tvUrl && (
        <section className="clay-card rounded-[10px] p-4 flex flex-col gap-2 border border-indigo-200 bg-indigo-50/40">
          <h2 className="font-headline-3 text-headline-3 text-text-primary flex items-center gap-2">
            <Icon name="tv" className="text-[20px] text-indigo-600" />
            Link Layar TV Ruang Tunggu (Wireless)
          </h2>
          <p className="text-[12px] text-text-secondary">
            Buka URL di bawah pada browser Smart TV / Android TV / Chromecast ruang tunggu (cukup tersambung Wi-Fi, real-time otomatis):
          </p>
          <div className="p-2.5 rounded-[8px] bg-white border border-indigo-200 font-mono text-[11px] break-all text-slate-800">
            {tvUrl}
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(tvUrl);
                setCopiedTv(true);
                setTimeout(() => setCopiedTv(false), 2000);
              }}
              className="h-10 px-4 rounded-[8px] bg-indigo-600 text-white font-body-bold text-[12px] flex items-center gap-1.5"
            >
              <Icon name={copiedTv ? "check" : "content_copy"} className="text-[16px]" />
              {copiedTv ? "Link Disalin" : "Salin Link TV"}
            </button>
            <a
              href={tvUrl}
              target="_blank"
              rel="noreferrer"
              className="h-10 px-4 rounded-[8px] border border-indigo-200 bg-white text-indigo-700 font-body-bold text-[12px] flex items-center gap-1.5"
            >
              <Icon name="open_in_new" className="text-[16px]" />
              Buka Preview TV
            </a>
          </div>
        </section>
      )}
    </div>
  );
}
