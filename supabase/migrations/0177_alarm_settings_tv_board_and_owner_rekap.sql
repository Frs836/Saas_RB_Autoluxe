-- =============================================================================
-- 0177_alarm_settings_tv_board_and_owner_rekap.sql
-- 1. Pengaturan Alarm per Cabang (offset menit, durasi bunyi, MP3 custom)
-- 2. Token & RPC Read-Only Layar TV Ruang Tunggu (/tv)
-- 3. Bucket storage alarm-sounds untuk file MP3 alarm custom
-- 4. Seed RBAC system.alarm_settings & keluarkan role owner dari get_attendance_audit
-- =============================================================================

-- 1. Tambah kolom pengaturan alarm & token TV board pada branches
ALTER TABLE public.branches
  ADD COLUMN IF NOT EXISTS alarm_open_enabled         boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS alarm_open_offset_minutes  integer NOT NULL DEFAULT 10,
  ADD COLUMN IF NOT EXISTS alarm_close_enabled        boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS alarm_close_offset_minutes integer NOT NULL DEFAULT 10,
  ADD COLUMN IF NOT EXISTS alarm_absen_enabled        boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS alarm_absen_offset_minutes integer NOT NULL DEFAULT 10,
  ADD COLUMN IF NOT EXISTS alarm_duration_seconds     integer NOT NULL DEFAULT 60,
  ADD COLUMN IF NOT EXISTS alarm_sound_url            text NULL,
  ADD COLUMN IF NOT EXISTS tv_display_token           text NULL;

UPDATE public.branches
   SET tv_display_token = replace(gen_random_uuid()::text, '-', '')
 WHERE tv_display_token IS NULL;

-- 2. Seed RBAC system.alarm_settings
DO $$
DECLARE
  v_role public.user_role;
BEGIN
  FOREACH v_role IN ARRAY ARRAY[
    'owner','admin_kasir','maintainer','karyawan','manager','finance','kepala_karyawan'
  ]::public.user_role[] LOOP
    INSERT INTO public.role_permissions (role, permission_key, enabled)
    VALUES (
      v_role,
      'system.alarm_settings',
      v_role IN ('owner'::public.user_role, 'maintainer'::public.user_role, 'manager'::public.user_role)
    )
    ON CONFLICT (role, permission_key) DO NOTHING;
  END LOOP;
END $$;

-- 3. Storage bucket alarm-sounds (public read untuk pemutaran audio)
INSERT INTO storage.buckets (id, name, public)
VALUES ('alarm-sounds', 'alarm-sounds', true)
ON CONFLICT (id) DO UPDATE SET public = true;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'alarm_sounds_public_read'
  ) THEN
    CREATE POLICY alarm_sounds_public_read
      ON storage.objects FOR SELECT
      TO public
      USING (bucket_id = 'alarm-sounds');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'alarm_sounds_auth_write'
  ) THEN
    CREATE POLICY alarm_sounds_auth_write
      ON storage.objects FOR ALL
      TO authenticated
      USING (bucket_id = 'alarm-sounds')
      WITH CHECK (bucket_id = 'alarm-sounds');
  END IF;
END $$;

-- 4. RPC Simpan Pengaturan Alarm Cabang
CREATE OR REPLACE FUNCTION public.update_branch_alarm_settings(
  p_branch_id                  uuid,
  p_alarm_open_enabled         boolean,
  p_alarm_open_offset_minutes  integer,
  p_alarm_close_enabled        boolean,
  p_alarm_close_offset_minutes integer,
  p_alarm_absen_enabled        boolean,
  p_alarm_absen_offset_minutes integer,
  p_alarm_duration_seconds     integer,
  p_alarm_sound_url            text DEFAULT NULL
)
RETURNS public.branches
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_actor  uuid;
  v_branch public.branches%rowtype;
BEGIN
  v_actor := public.current_profile_id();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Sesi tidak valid.'; END IF;

  IF NOT COALESCE(public.has_permission('system.alarm_settings'), false)
     AND NOT COALESCE(public.has_permission('branch.manage'), false) THEN
    RAISE EXCEPTION 'Peran Anda tidak memiliki izin mengatur Alarm Operasional.';
  END IF;

  IF NOT COALESCE(public.can_access_branch(p_branch_id), false) THEN
    RAISE EXCEPTION 'Cabang berada di luar wewenang Anda.';
  END IF;

  UPDATE public.branches
     SET alarm_open_enabled         = COALESCE(p_alarm_open_enabled, true),
         alarm_open_offset_minutes  = GREATEST(1, LEAST(120, COALESCE(p_alarm_open_offset_minutes, 10))),
         alarm_close_enabled        = COALESCE(p_alarm_close_enabled, true),
         alarm_close_offset_minutes = GREATEST(1, LEAST(120, COALESCE(p_alarm_close_offset_minutes, 10))),
         alarm_absen_enabled        = COALESCE(p_alarm_absen_enabled, true),
         alarm_absen_offset_minutes = GREATEST(1, LEAST(120, COALESCE(p_alarm_absen_offset_minutes, 10))),
         alarm_duration_seconds     = GREATEST(0, LEAST(600, COALESCE(p_alarm_duration_seconds, 60))),
         alarm_sound_url            = NULLIF(btrim(COALESCE(p_alarm_sound_url, '')), ''),
         updated_at                 = now()
   WHERE id = p_branch_id
   RETURNING * INTO v_branch;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cabang tidak ditemukan.';
  END IF;

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    v_actor, 'branch.alarm_settings_updated', 'branches', p_branch_id,
    jsonb_build_object(
      'open_offset', v_branch.alarm_open_offset_minutes,
      'close_offset', v_branch.alarm_close_offset_minutes,
      'absen_offset', v_branch.alarm_absen_offset_minutes,
      'duration_sec', v_branch.alarm_duration_seconds,
      'sound_url', v_branch.alarm_sound_url
    )
  );

  RETURN v_branch;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.update_branch_alarm_settings(uuid, boolean, integer, boolean, integer, boolean, integer, integer, text) TO authenticated;

-- 5. RPC Read-Only TV Ruang Tunggu (menjaga privasi: TANPA nama pelanggan, HP, atau nominal uang)
CREATE OR REPLACE FUNCTION public.get_tv_board_orders(
  p_branch_id uuid,
  p_token     text
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_branch public.branches%rowtype;
  v_orders jsonb;
BEGIN
  SELECT * INTO v_branch
    FROM public.branches b
   WHERE b.id = p_branch_id
     AND b.is_active = true;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF COALESCE(btrim(p_token), '') = '' OR btrim(p_token) <> COALESCE(v_branch.tv_display_token, '') THEN
    RETURN jsonb_build_object('authorized', false);
  END IF;

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id', o.id,
      'order_number', o.order_number,
      'license_plate', o.license_plate,
      'vehicle_model', o.vehicle_model,
      'vehicle_size', o.vehicle_size,
      'service_package', o.service_package,
      'status', o.status,
      'workflow_steps', o.workflow_steps,
      'current_step_index', o.current_step_index,
      'tracking_token', o.tracking_token,
      'created_at', o.created_at
    ) ORDER BY o.created_at ASC
  ), '[]'::jsonb)
  INTO v_orders
  FROM public.orders o
  WHERE o.branch_id = p_branch_id
    AND o.status IN (
      'queued'::public.order_status,
      'in_progress'::public.order_status,
      'qc_review'::public.order_status,
      'completed'::public.order_status,
      'menunggu_pembayaran'::public.order_status,
      'menunggu_diambil'::public.order_status
    );

  RETURN jsonb_build_object(
    'authorized', true,
    'branch_name', v_branch.branch_name,
    'orders', v_orders
  );
END;
$function$;

GRANT EXECUTE ON FUNCTION public.get_tv_board_orders(uuid, text) TO anon, authenticated;

-- 6. Keluarkan role owner dari get_attendance_audit
CREATE OR REPLACE FUNCTION public.get_attendance_audit(p_from date, p_to date)
 RETURNS TABLE(profile_id uuid, full_name text, role public.user_role, branch_name text, work_schedule public.work_schedule, date date, clock_in timestamp with time zone, clock_out timestamp with time zone, status text, late_minutes integer, late_reason text, face_score numeric, liveness boolean, expected_open time without time zone, expected_close time without time zone, notes text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Audit kehadiran hanya bisa dibaca pengguna yang sudah masuk.';
  END IF;

  IF NOT COALESCE((
    SELECT public.has_permission('attendance.audit')
  ), false) THEN
    RAISE EXCEPTION 'Audit kehadiran hanya bisa dibaca oleh owner atau maintainer.';
  END IF;

  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from THEN
    RAISE EXCEPTION 'Rentang tanggal tidak valid.';
  END IF;

  IF (p_to - p_from) > 120 THEN
    RAISE EXCEPTION 'Rentang maksimal 120 hari per permintaan.';
  END IF;

  RETURN QUERY
  SELECT a.profile_id,
         p.full_name::text,
         p.role,
         b.branch_name::text,
         p.work_schedule,
         a.date,
         a.clock_in,
         a.clock_out,
         a.status::text,
         a.late_minutes,
         a.late_reason::text,
         a.face_similarity_score,
         a.face_liveness_passed,
         a.expected_open_time,
         a.expected_close_time,
         a.notes::text
    FROM public.attendance_logs a
    JOIN public.profiles p ON p.id = a.profile_id
    LEFT JOIN public.branches b ON b.id = p.branch_id
   WHERE a.date BETWEEN p_from AND p_to
     AND p.role <> 'owner'::public.user_role
   ORDER BY a.date DESC, p.full_name;
END;
$function$;
