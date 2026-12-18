import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getSessionProfile } from "@/lib/rbac-guard";
import { wibNow } from "@/lib/attendance";

export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getSessionProfile().catch(() => null);
  if (!session) {
    return NextResponse.json({ authenticated: false }, { status: 200 });
  }

  const supabase = await createClient();
  const branchId = session.homeBranchId ?? session.branchId;
  const today = wibNow().dateIso;

  const [profileRes, branchRes, logRes] = await Promise.all([
    (supabase as any)
      .from("profiles")
      .select("work_schedule, custom_open_time, custom_close_time")
      .eq("id", session.id)
      .maybeSingle(),
    branchId
      ? (supabase as any)
          .from("branches")
          .select(
            "branch_name, operating_open_time, operating_close_time, office_open_time, office_close_time, alarm_open_enabled, alarm_open_offset_minutes, alarm_close_enabled, alarm_close_offset_minutes, alarm_absen_enabled, alarm_absen_offset_minutes, alarm_duration_seconds, alarm_sound_url, alarm_open_sound_url, alarm_close_sound_url, alarm_absen_sound_url",
          )
          .eq("id", branchId)
          .maybeSingle()
      : Promise.resolve({ data: null }),
    supabase
      .from("attendance_logs")
      .select("clock_in, status")
      .eq("profile_id", session.id)
      .eq("date", today)
      .maybeSingle(),
  ]);

  const prof = profileRes.data as {
    work_schedule?: string | null;
    custom_open_time?: string | null;
  } | null;

  const branch = branchRes.data as Record<string, unknown> | null;

  const operatingOpen = ((branch?.operating_open_time as string) ?? "07:30:00").slice(0, 5);
  const operatingClose = ((branch?.operating_close_time as string) ?? "21:00:00").slice(0, 5);
  const defaultPersonalOpen =
    prof?.work_schedule === "office"
      ? ((branch?.office_open_time as string) ?? "10:00:00").slice(0, 5)
      : operatingOpen;
  const personalOpen = prof?.custom_open_time
    ? String(prof.custom_open_time).slice(0, 5)
    : defaultPersonalOpen;

  const log = logRes.data as { clock_in?: string | null; status?: string | null } | null;
  // Owner tidak wajib absen sehingga todayCheckedIn dianggap true untuk menonaktifkan alarm absen
  const todayCheckedIn =
    session.role === "owner" ||
    Boolean(
      log?.clock_in ||
        (log?.status && ["izin", "sakit", "cuti"].includes(log.status)),
    );

  return NextResponse.json(
    {
      authenticated: true,
      branchName: (branch?.branch_name as string) ?? "RB AUTOLUXE",
      operatingOpenTime: operatingOpen,
      operatingCloseTime: operatingClose,
      personalOpenTime: personalOpen,
      todayCheckedIn,
      role: session.role,
      alarmConfig: {
        openEnabled: branch?.alarm_open_enabled !== false,
        openOffsetMinutes: Number(branch?.alarm_open_offset_minutes ?? 10),
        closeEnabled: branch?.alarm_close_enabled !== false,
        closeOffsetMinutes: Number(branch?.alarm_close_offset_minutes ?? 10),
        absenEnabled: session.role !== "owner" && branch?.alarm_absen_enabled !== false,
        absenOffsetMinutes: Number(branch?.alarm_absen_offset_minutes ?? 10),
        durationSeconds: Number(branch?.alarm_duration_seconds ?? 60),
        soundUrl: (branch?.alarm_sound_url as string | null) ?? null,
        openSoundUrl:
          (branch?.alarm_open_sound_url as string | null) ??
          (branch?.alarm_sound_url as string | null) ??
          null,
        closeSoundUrl:
          (branch?.alarm_close_sound_url as string | null) ??
          (branch?.alarm_sound_url as string | null) ??
          null,
        absenSoundUrl:
          (branch?.alarm_absen_sound_url as string | null) ??
          (branch?.alarm_sound_url as string | null) ??
          null,
      },
    },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}
