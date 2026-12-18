import { createClient } from "@/lib/supabase/server";
import { BottomNav } from "@/components/dashboard/bottom-nav";
import { SubPageHeader } from "@/components/pos/sub-page-header";
import { requirePermission, scopedBranchId } from "@/lib/rbac-guard";
import {
  AlarmSettingsClient,
  type BranchAlarmConfig,
} from "@/components/branch/alarm-settings-client";

export const dynamic = "force-dynamic";
export const metadata = { title: "Pengaturan Alarm & TV - RB AUTOLUXE" };

export default async function AlarmSettingsPage() {
  const session = await requirePermission("system.alarm_settings");
  const supabase = await createClient();
  const branchId = scopedBranchId(session);

  let q = (supabase as any)
    .from("branches")
    .select(
      "id, branch_name, operating_open_time, operating_close_time, alarm_open_enabled, alarm_open_offset_minutes, alarm_close_enabled, alarm_close_offset_minutes, alarm_absen_enabled, alarm_absen_offset_minutes, alarm_duration_seconds, alarm_sound_url, alarm_open_sound_url, alarm_close_sound_url, alarm_absen_sound_url, tv_display_token",
    )
    .eq("is_active", true)
    .order("branch_name");

  if (branchId) {
    q = q.eq("id", branchId);
  }

  const { data } = await q;

  const branches: BranchAlarmConfig[] = ((data as Array<Record<string, unknown>>) ?? []).map((b) => ({
    id: b.id as string,
    branchName: (b.branch_name as string) ?? "Cabang Utama",
    operatingOpenTime: (b.operating_open_time as string) ?? "07:30:00",
    operatingCloseTime: (b.operating_close_time as string) ?? "21:00:00",
    alarmOpenEnabled: b.alarm_open_enabled !== false,
    alarmOpenOffsetMinutes: Number(b.alarm_open_offset_minutes ?? 10),
    alarmCloseEnabled: b.alarm_close_enabled !== false,
    alarmCloseOffsetMinutes: Number(b.alarm_close_offset_minutes ?? 10),
    alarmAbsenEnabled: b.alarm_absen_enabled !== false,
    alarmAbsenOffsetMinutes: Number(b.alarm_absen_offset_minutes ?? 10),
    alarmDurationSeconds: Number(b.alarm_duration_seconds ?? 60),
    alarmSoundUrl: (b.alarm_sound_url as string | null) ?? null,
    alarmOpenSoundUrl: (b.alarm_open_sound_url as string | null) ?? (b.alarm_sound_url as string | null) ?? null,
    alarmCloseSoundUrl: (b.alarm_close_sound_url as string | null) ?? (b.alarm_sound_url as string | null) ?? null,
    alarmAbsenSoundUrl: (b.alarm_absen_sound_url as string | null) ?? (b.alarm_sound_url as string | null) ?? null,
    tvDisplayToken: (b.tv_display_token as string | null) ?? null,
  }));

  return (
    <div className="flex flex-col w-full min-h-screen pb-nav-plain lg:pb-8">
      <SubPageHeader
        title="Pengaturan Alarm & TV Board"
        branchName={branches[0]?.branchName ?? "Cabang Utama"}
        backHref="/profil"
      />
      <AlarmSettingsClient branches={branches} />
      <BottomNav role={session.role} />
    </div>
  );
}
