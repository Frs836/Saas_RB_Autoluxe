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
      ? supabase
          .from("branches")
          .select("branch_name, operating_open_time, operating_close_time, office_open_time, office_close_time")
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
    custom_close_time?: string | null;
  } | null;

  const branch = branchRes.data as {
    branch_name?: string | null;
    operating_open_time?: string | null;
    operating_close_time?: string | null;
    office_open_time?: string | null;
    office_close_time?: string | null;
  } | null;

  const operatingOpen = (branch?.operating_open_time ?? "07:30:00").slice(0, 5);
  const operatingClose = (branch?.operating_close_time ?? "21:00:00").slice(0, 5);
  const defaultPersonalOpen =
    prof?.work_schedule === "office"
      ? (branch?.office_open_time ?? "10:00:00").slice(0, 5)
      : operatingOpen;
  const personalOpen = prof?.custom_open_time
    ? String(prof.custom_open_time).slice(0, 5)
    : defaultPersonalOpen;

  const log = logRes.data as { clock_in?: string | null; status?: string | null } | null;
  const todayCheckedIn = Boolean(
    log?.clock_in ||
      (log?.status && ["izin", "sakit", "cuti"].includes(log.status)),
  );

  return NextResponse.json(
    {
      authenticated: true,
      branchName: branch?.branch_name ?? "RB AUTOLUXE",
      operatingOpenTime: operatingOpen,
      operatingCloseTime: operatingClose,
      personalOpenTime: personalOpen,
      todayCheckedIn,
      role: session.role,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}
