import { createClient } from "@/lib/supabase/server";
import { BottomNav } from "@/components/dashboard/bottom-nav";
import { SubPageHeader } from "@/components/pos/sub-page-header";
import { AttendanceConsole } from "@/components/attendance/attendance-console";
import { AbsensiModeTabs } from "@/components/attendance/absensi-tabs";
import type { ProxyStaffTarget } from "@/components/attendance/proxy-kiosk-panel";
import { ATTENDANCE_ROLE_LABELS, wibNow } from "@/lib/attendance";
import { can } from "@/lib/rbac";
import { requirePermission, scopedBranchId } from "@/lib/rbac-guard";


export default async function AbsensiPage() {
  const session = await requirePermission("attendance.self");

  const supabase = await createClient();

  // work_schedule ikut diambil karena jam yang berlaku bagi orang ini bisa
  // berbeda dari jam operasional cabang, yaitu jam kantor 10 sampai 18.
  const { data: profile } = await (supabase as any)
    .from("profiles")
    .select("face_descriptor, face_verification, work_schedule, custom_open_time, custom_close_time")
    .eq("id", session.id)
    .maybeSingle();

  // Geofence absensi harus milik cabang penempatan orang itu sendiri. Kalau
  // branch switcher, Owner yang sedang meninjau cabang lain akan
  // ditolak absen karena lokasinya dibandingkan terhadap koordinat yang salah.
  const branchId = session.homeBranchId ?? scopedBranchId(session);
  const today = wibNow().dateIso;

  const [branchRes, todayRes, historyRes, handoffRes] = await Promise.all([
    branchId
      ? supabase
          .from("branches")
          .select(
            "id, branch_name, latitude, longitude, geofence_radius_meters, operating_open_time, operating_close_time, office_open_time, office_close_time",
          )
          .eq("id", branchId)
          .maybeSingle()
      : Promise.resolve({ data: null }),
    supabase
      .from("attendance_logs")
      .select("clock_in, clock_out, status, late_minutes, late_reason")
      .eq("profile_id", session.id)
      .eq("date", today)
      .maybeSingle(),
    supabase
      .from("attendance_logs")
      .select("date, clock_in, clock_out, status, late_minutes")
      .eq("profile_id", session.id)
      .order("date", { ascending: false })
      .limit(6),
    branchId
      ? supabase
          .from("shift_handoffs")
          .select("opening_cash, status")
          .eq("branch_id", branchId)
          .eq("shift_date", today)
          .order("opened_at", { ascending: false })
          .limit(1)
          .maybeSingle()
      : Promise.resolve({ data: null }),
  ]);

  const branch = branchRes.data;
  const role = session.role;
  const canManageLocation = can(role, "attendance.manage_location", session.permissions);
  const canAudit = can(role, "attendance.audit", session.permissions);
  const canProxy = can(role, "attendance.proxy", session.permissions);

  let proxyStaffList: ProxyStaffTarget[] = [];
  if (canProxy && branchId) {
    const [teamRes, teamLogsRes] = await Promise.all([
      (supabase as any)
        .from("profiles")
        .select("id, full_name, role, face_descriptor, work_schedule, custom_open_time, custom_close_time")
        .eq("branch_id", branchId)
        .eq("is_active", true)
        .order("full_name"),
      supabase
        .from("attendance_logs")
        .select("profile_id, clock_in, clock_out, status")
        .eq("date", today),
    ]);
    const logByPid = new Map<string, { clockIn: string | null; clockOut: string | null; status: string | null }>();
    for (const l of teamLogsRes.data ?? []) {
      logByPid.set(l.profile_id as string, {
        clockIn: (l.clock_in as string | null) ?? null,
        clockOut: (l.clock_out as string | null) ?? null,
        status: (l.status as string | null) ?? null,
      });
    }
    proxyStaffList = ((teamRes.data as Array<Record<string, unknown>>) ?? [])
      .filter((p) => p.id !== session.id && p.role !== "owner")
      .map((p) => {
        const ws = (p.work_schedule as string | null) ?? "field";
        const defaultOpen = ws === "office" ? ((branch?.office_open_time as string) ?? "10:00:00") : ((branch?.operating_open_time as string) ?? "07:30:00");
        const defaultClose = ws === "office" ? ((branch?.office_close_time as string) ?? "18:00:00") : ((branch?.operating_close_time as string) ?? "21:00:00");
        const log = logByPid.get(p.id as string);
        return {
          id: p.id as string,
          fullName: (p.full_name as string) ?? "Staf",
          roleLabel: ATTENDANCE_ROLE_LABELS[(p.role as string) ?? ""] ?? (p.role as string) ?? "Staf",
          hasFace: Array.isArray(p.face_descriptor) && p.face_descriptor.length > 0,
          openTime: (p.custom_open_time as string | null) ?? defaultOpen,
          closeTime: (p.custom_close_time as string | null) ?? defaultClose,
          todayClockIn: log?.clockIn ?? null,
          todayClockOut: log?.clockOut ?? null,
          todayStatus: log?.status ?? null,
        };
      });
  }

  const rawDescriptor = profile?.face_descriptor as number[] | null;
  const faceDescriptor =
    Array.isArray(rawDescriptor) && rawDescriptor.length > 0
      ? rawDescriptor.map((v) => Number(v))
      : null;

  // Status verifikasi wajah master. Tanpa ini karyawan hanya melihat tombol
  // check-in yang ditolak server tanpa tahu penyebabnya.
  const faceStatus = (
    faceDescriptor === null
      ? null
      : ((profile?.face_verification as "pending" | "approved" | "rejected" | null) ??
        "pending")
  ) as "pending" | "approved" | "rejected" | null;

  const todayRow = todayRes.data;
  // Include today in history (at top) + previous 5 days
  const historyRows = (historyRes.data ?? []).map((row) => ({
    date: row.date as string,
    clockIn: row.clock_in as string | null,
    clockOut: row.clock_out as string | null,
    status: row.status as string,
    lateMinutes: row.late_minutes === null ? null : Number(row.late_minutes),
  }));
  const todayHistory = todayRow
    ? [{
        date: today,
        clockIn: todayRow.clock_in as string | null,
        clockOut: todayRow.clock_out as string | null,
        status: todayRow.status as string,
        lateMinutes: todayRow.late_minutes === null ? null : Number(todayRow.late_minutes),
      }]
    : [];
  const history = [...todayHistory, ...historyRows.filter((r) => r.date !== today)].slice(0, 6);

  const selfConsole = (
    <AttendanceConsole
      profile={{
        id: session.id,
        fullName: session.fullName,
        role,
        roleLabel: ATTENDANCE_ROLE_LABELS[role] ?? role,
        hasFace: faceDescriptor !== null,
        faceDescriptor,
        faceStatus,
      }}
      branch={{
        id: (branch?.id as string) ?? branchId ?? "",
        name: (branch?.branch_name as string) ?? "Cabang Utama",
        latitude:
          branch?.latitude === null || branch?.latitude === undefined
            ? null
            : Number(branch.latitude),
        longitude:
          branch?.longitude === null || branch?.longitude === undefined
            ? null
            : Number(branch.longitude),
        radius:
          branch?.geofence_radius_meters === null ||
          branch?.geofence_radius_meters === undefined
            ? 30
            : Number(branch.geofence_radius_meters),
        openTime:
          (profile?.custom_open_time as string | null) ??
          ((profile?.work_schedule as string | null) === "office"
            ? ((branch?.office_open_time as string) ?? "10:00:00")
            : ((branch?.operating_open_time as string) ?? "07:30:00")),
        closeTime:
          (profile?.custom_close_time as string | null) ??
          ((profile?.work_schedule as string | null) === "office"
            ? ((branch?.office_close_time as string) ?? "18:00:00")
            : ((branch?.operating_close_time as string) ?? "21:00:00")),
      }}
      today={
        todayRow
          ? {
              clockIn: todayRow.clock_in as string | null,
              clockOut: todayRow.clock_out as string | null,
              status: todayRow.status as string,
              lateMinutes:
                todayRow.late_minutes === null
                  ? null
                  : Number(todayRow.late_minutes),
              lateReason: todayRow.late_reason as string | null,
            }
          : null
      }
      history={history}
      canManageLocation={canManageLocation}
      handoff={
        handoffRes.data
          ? {
              opening: Number(handoffRes.data.opening_cash ?? 0),
              status: handoffRes.data.status as string,
            }
          : null
      }
      canAudit={canAudit}
    />
  );

  return (
    <div className="flex flex-col w-full min-h-screen pb-nav-plain lg:pb-8">
      <SubPageHeader
        title="Absensi Biometrik"
        branchName={branch?.branch_name ?? "Cabang Utama"}
        backHref="/dashboard"
      />
      <AbsensiModeTabs
        selfView={selfConsole}
        canProxy={canProxy}
        branchId={(branch?.id as string) ?? branchId ?? ""}
        branchName={(branch?.branch_name as string) ?? "Cabang Utama"}
        branchLat={branch?.latitude == null ? null : Number(branch.latitude)}
        branchLng={branch?.longitude == null ? null : Number(branch.longitude)}
        staffList={proxyStaffList}
      />
      <BottomNav role={session.role} />
    </div>
  );
}
