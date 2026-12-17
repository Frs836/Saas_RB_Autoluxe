-- =============================================================================
-- 0175_finance_notes_staff_schedule_proxy_attendance_and_rbac.sql
-- 1. Seed 4 RBAC permission keys baru di role_permissions
-- 2. Tambah custom_open_time & custom_close_time pada profiles
-- 3. Tambah proxy_by_profile_id pada attendance_logs
-- 4. Perbarui attendance_check_in (gunakan custom_open_time/close_time)
-- 5. RPC proxy_register_staff_face, proxy_attendance_check_in, proxy_attendance_check_out
-- 6. RPC manual_upsert_attendance_log & update_staff_schedule_times
-- 7. Perbarui get_cash_flow_statement agar menyertakan order_notes & detail order
-- =============================================================================

-- 1. Seed permission keys baru ke role_permissions (non-destruktif)
DO $$
DECLARE
  v_role public.user_role;
BEGIN
  FOREACH v_role IN ARRAY ARRAY[
    'owner','admin_kasir','maintainer','karyawan','manager','finance','kepala_karyawan'
  ]::public.user_role[] LOOP
    INSERT INTO public.role_permissions (role, permission_key, enabled)
    VALUES
      (
        v_role,
        'staff.view_credentials',
        v_role IN ('owner'::public.user_role, 'maintainer'::public.user_role)
      ),
      (
        v_role,
        'attendance.proxy',
        v_role IN ('owner'::public.user_role, 'maintainer'::public.user_role, 'manager'::public.user_role, 'kepala_karyawan'::public.user_role)
      ),
      (
        v_role,
        'attendance.edit_manual',
        v_role IN ('owner'::public.user_role, 'maintainer'::public.user_role)
      ),
      (
        v_role,
        'attendance.manage_schedule',
        v_role IN ('owner'::public.user_role, 'maintainer'::public.user_role, 'manager'::public.user_role)
      )
    ON CONFLICT (role, permission_key) DO NOTHING;
  END LOOP;
END $$;

-- 2. Kolom jam kerja manual per staf & jejak proxy absen
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS custom_open_time time NULL,
  ADD COLUMN IF NOT EXISTS custom_close_time time NULL;

ALTER TABLE public.attendance_logs
  ADD COLUMN IF NOT EXISTS proxy_by_profile_id uuid NULL REFERENCES public.profiles(id) ON DELETE SET NULL;

-- 3. Perbarui attendance_check_in agar menghormati custom_open_time/close_time
CREATE OR REPLACE FUNCTION public.attendance_check_in(
  p_latitude           double precision,
  p_longitude          double precision,
  p_accuracy_meters    double precision DEFAULT NULL::double precision,
  p_photo_url          text DEFAULT NULL::text,
  p_face_descriptor    double precision[] DEFAULT NULL::double precision[],
  p_liveness_trace     jsonb DEFAULT NULL::jsonb,
  p_late_reason        text DEFAULT NULL::text,
  p_device_fingerprint text DEFAULT NULL::text
)
RETURNS public.attendance_logs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_profile        uuid;
  v_branch         uuid;
  v_branch_lat     double precision;
  v_branch_lng     double precision;
  v_radius         double precision;
  v_threshold      double precision;
  v_schedule       public.work_schedule;
  v_custom_open    time;
  v_custom_close   time;
  v_open           time;
  v_close          time;
  v_date           date;
  v_local_time     time;
  v_distance       double precision;
  v_late_minutes   integer := 0;
  v_reason         text;
  v_face_status    public.face_verification_status;
  v_stored         double precision[];
  v_similarity     double precision;
  v_existing       public.attendance_logs;
  v_row            public.attendance_logs;
  v_tahap          jsonb;
  v_kunci          text;
  v_urut           text[] := ARRAY[]::text[];
  v_netral         double precision[];
  v_sekarang       double precision[];
BEGIN
  v_profile := public.current_profile_id();
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'Profil tidak ditemukan atau tidak aktif.' USING errcode = '42501';
  END IF;

  SELECT p.branch_id,
         COALESCE(p.work_schedule, 'field'::public.work_schedule),
         p.custom_open_time,
         p.custom_close_time
    INTO v_branch, v_schedule, v_custom_open, v_custom_close
    FROM public.profiles p WHERE p.id = v_profile;

  IF v_branch IS NULL THEN
    RAISE EXCEPTION 'Profil Anda belum terhubung ke cabang.';
  END IF;

  SELECT s.schedule, s.open_time, s.close_time
    INTO v_schedule, v_open, v_close
    FROM public.resolve_schedule(v_branch, v_schedule) s;

  v_open  := COALESCE(v_custom_open, v_open);
  v_close := COALESCE(v_custom_close, v_close);

  v_face_status := public.face_status(v_profile);
  IF v_face_status IS NULL THEN
    RAISE EXCEPTION 'Sampel wajah belum terdaftar.' USING errcode = '42501';
  END IF;
  IF v_face_status = 'rejected'::public.face_verification_status THEN
    RAISE EXCEPTION 'Sampel wajah Anda ditolak maintainer. Silakan mendaftarkan ulang.' USING errcode = '42501';
  END IF;
  IF v_face_status <> 'approved'::public.face_verification_status THEN
    RAISE EXCEPTION 'Sampel wajah Anda belum diverifikasi maintainer.' USING errcode = '42501';
  END IF;

  SELECT p.face_descriptor INTO v_stored FROM public.profiles p WHERE p.id = v_profile;
  IF v_stored IS NULL OR array_length(v_stored, 1) IS DISTINCT FROM public.face_descriptor_length() THEN
    RAISE EXCEPTION 'Sampel wajah terdaftar dengan format lama. Silakan daftar ulang.' USING errcode = '42501';
  END IF;

  IF p_face_descriptor IS NULL OR array_length(p_face_descriptor, 1) IS NULL THEN
    RAISE EXCEPTION 'Wajah belum dipindai.' USING errcode = '42501';
  END IF;
  IF array_length(p_face_descriptor, 1) <> public.face_descriptor_length() THEN
    RAISE EXCEPTION 'Hasil pindai wajah tidak sesuai format.' USING errcode = '22023';
  END IF;

  IF p_liveness_trace IS NULL OR jsonb_typeof(p_liveness_trace) <> 'object' THEN
    RAISE EXCEPTION 'Bukti kehadiran tidak dikirim. Ulangi dari awal.' USING errcode = '42501';
  END IF;
  IF NOT COALESCE((p_liveness_trace->>'selesai')::boolean, false) THEN
    RAISE EXCEPTION 'Tantangan kehadiran belum selesai.' USING errcode = '42501';
  END IF;

  FOR v_tahap IN SELECT value FROM jsonb_array_elements(p_liveness_trace->'tahap') LOOP
    v_kunci := v_tahap->>'tahap';
    IF v_kunci IS NULL THEN
      RAISE EXCEPTION 'Bukti kehadiran tidak lengkap.' USING errcode = '42501';
    END IF;
    IF v_kunci = ANY(v_urut) THEN
      RAISE EXCEPTION 'Tahap % berulang dalam bukti kehadiran.', v_kunci USING errcode = '42501';
    END IF;
    v_urut := v_urut || v_kunci;

    IF jsonb_typeof(v_tahap->'descriptor') <> 'array' THEN
      RAISE EXCEPTION 'Tahap % tidak memuat data wajah.', v_kunci USING errcode = '42501';
    END IF;

    SELECT array_agg((e #>> '{}')::double precision ORDER BY ord)
      INTO v_sekarang
      FROM jsonb_array_elements(v_tahap->'descriptor') WITH ORDINALITY AS t(e, ord);

    IF array_length(v_sekarang, 1) IS DISTINCT FROM public.face_descriptor_length() THEN
      RAISE EXCEPTION 'Data wajah tahap % tidak lengkap.', v_kunci USING errcode = '22023';
    END IF;

    v_similarity := public.face_similarity(v_sekarang, v_stored);
    IF v_similarity IS NULL OR v_similarity < 0.5 THEN
      RAISE EXCEPTION 'Wajah tidak cocok pada tahap %. Ulangi dari awal.', v_kunci USING errcode = '42501';
    END IF;

    IF v_kunci = 'center' THEN
      v_netral := v_sekarang;
    END IF;
  END LOOP;

  IF NOT (
    array_length(v_urut, 1) = 3
    AND v_urut[1] = 'center'
    AND v_urut[2] = 'blink'
    AND v_urut[3] = 'mouth'
  ) THEN
    RAISE EXCEPTION 'Tantangan kehadiran belum lengkap. Urutan: hadap lurus, kedipkan mata, buka mulut.'
      USING errcode = '42501';
  END IF;

  IF v_netral IS NULL THEN
    RAISE EXCEPTION 'Posisi awal tidak tercatat.' USING errcode = '42501';
  END IF;

  SELECT b.latitude, b.longitude, b.geofence_radius_meters, b.face_match_threshold
    INTO v_branch_lat, v_branch_lng, v_radius, v_threshold
    FROM public.branches b WHERE b.id = v_branch;

  v_threshold := COALESCE(v_threshold, public.face_liveness_threshold());

  IF v_branch_lat IS NULL OR v_branch_lng IS NULL THEN
    RAISE EXCEPTION 'Koordinat cabang belum dikonfigurasi.';
  END IF;
  IF p_latitude IS NULL OR p_longitude IS NULL THEN
    RAISE EXCEPTION 'Koordinat GPS perangkat tidak tersedia.';
  END IF;

  v_distance := public.haversine_meters(v_branch_lat, v_branch_lng, p_latitude, p_longitude);
  v_radius := COALESCE(v_radius, 30.0);
  IF v_distance > v_radius THEN
    RAISE EXCEPTION 'Anda berada % meter dari cabang, di luar radius toleransi % meter.',
      pg_catalog.round(v_distance)::int, pg_catalog.round(v_radius)::int
      USING errcode = '22023';
  END IF;

  v_similarity := public.face_similarity(p_face_descriptor, v_stored);
  IF v_similarity IS NULL OR v_similarity < v_threshold THEN
    RAISE EXCEPTION 'Wajah tidak cocok. Kemiripan % persen, ambang % persen.',
      pg_catalog.round(v_similarity * 100)::int, pg_catalog.round(v_threshold * 100)::int
      USING errcode = '42501';
  END IF;

  v_date       := (now() at time zone 'Asia/Jakarta')::date;
  v_local_time := (now() at time zone 'Asia/Jakarta')::time;

  IF v_open IS NOT NULL AND v_local_time > v_open THEN
    v_late_minutes := greatest(0,
      pg_catalog.floor(pg_catalog.date_part('epoch', v_local_time - v_open) / 60)::int);
  END IF;

  v_reason := NULLIF(btrim(coalesce(p_late_reason, '')), '');
  IF v_late_minutes > 0 AND length(coalesce(v_reason, '')) < 5 THEN
    RAISE EXCEPTION 'Alasan keterlambatan wajib diisi (minimal 5 karakter).';
  END IF;

  SELECT * INTO v_existing FROM public.attendance_logs a
   WHERE a.profile_id = v_profile AND a.date = v_date;
  IF found THEN
    IF v_existing.clock_in IS NOT NULL THEN
      RAISE EXCEPTION 'Anda sudah melakukan check-in hari ini.';
    ELSIF v_existing.status = 'libur_shift'::public.attendance_status THEN
      UPDATE public.attendance_logs
         SET clock_in              = now(),
             gps_lat               = p_latitude,
             gps_lng               = p_longitude,
             gps_accuracy_meters   = p_accuracy_meters,
             face_photo_url        = p_photo_url,
             face_similarity_score = v_similarity,
             face_liveness_passed  = true,
             liveness_trace        = p_liveness_trace,
             status                = 'hadir',
             notes                 = CASE WHEN v_late_minutes > 0 THEN v_reason ELSE NULL END,
             late_minutes          = v_late_minutes,
             late_reason           = v_reason,
             schedule_kind         = v_schedule,
             expected_open_time    = v_open,
             expected_close_time   = v_close,
             device_fingerprint    = p_device_fingerprint
       WHERE id = v_existing.id
       RETURNING * INTO v_row;

      PERFORM public.flag_attendance_anomaly(v_row.id);
    ELSE
      RAISE EXCEPTION 'Hari ini sudah tercatat kehadiran dengan status %.', v_existing.status;
    END IF;
  ELSE
    INSERT INTO public.attendance_logs (
      profile_id, date, clock_in, gps_lat, gps_lng, gps_accuracy_meters,
      face_photo_url, face_similarity_score, face_liveness_passed,
      liveness_trace, status, notes, late_minutes, late_reason,
      schedule_kind, expected_open_time, expected_close_time,
      device_fingerprint
    ) VALUES (
      v_profile, v_date, now(), p_latitude, p_longitude, p_accuracy_meters,
      p_photo_url, v_similarity, true,
      p_liveness_trace, 'hadir',
      CASE WHEN v_late_minutes > 0 THEN v_reason ELSE NULL END,
      v_late_minutes, v_reason,
      v_schedule, v_open, v_close,
      p_device_fingerprint
    ) RETURNING * INTO v_row;
  END IF;

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    v_profile, 'attendance.check_in', 'attendance_logs', v_row.id,
    jsonb_build_object(
      'late_minutes', v_late_minutes,
      'distance_m', pg_catalog.round(v_distance)::int,
      'face_similarity', pg_catalog.round(v_similarity * 1000) / 1000,
      'face_threshold', v_threshold,
      'schedule', v_schedule::text,
      'expected_open', v_open::text,
      'expected_close', v_close::text,
      'liveness_tahapan', v_urut,
      'face_matched_server_side', true,
      'from_libur_shift', (v_existing.id IS NOT NULL AND v_existing.status = 'libur_shift'::public.attendance_status)
    )
  );

  RETURN v_row;
END;
$function$;

-- 4. RPC Daftar Wajah & Absen Proxy untuk Teknisi Tanpa HP (Mode Kiosk)
CREATE OR REPLACE FUNCTION public.proxy_register_staff_face(
  p_target_profile_id uuid,
  p_face_descriptor   double precision[],
  p_avatar_path       text DEFAULT NULL
)
RETURNS public.profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_actor  uuid;
  v_target public.profiles%rowtype;
BEGIN
  v_actor := public.current_profile_id();
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'Sesi tidak valid.' USING errcode = '42501';
  END IF;

  IF NOT COALESCE(public.has_permission('attendance.proxy'), false) THEN
    RAISE EXCEPTION 'Peran Anda tidak memiliki izin mendaftarkan wajah rekan tanpa HP.';
  END IF;

  IF p_face_descriptor IS NULL OR array_length(p_face_descriptor, 1) IS DISTINCT FROM public.face_descriptor_length() THEN
    RAISE EXCEPTION 'Data vektor wajah tidak valid.' USING errcode = '22023';
  END IF;

  SELECT * INTO v_target FROM public.profiles WHERE id = p_target_profile_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profil staf target tidak ditemukan.';
  END IF;

  IF NOT COALESCE(public.can_access_branch(v_target.branch_id), false) THEN
    RAISE EXCEPTION 'Staf target berada di luar cabang Anda.';
  END IF;

  UPDATE public.profiles
     SET face_descriptor   = p_face_descriptor,
         face_verification = 'approved'::public.face_verification_status,
         avatar_path       = COALESCE(NULLIF(btrim(p_avatar_path), ''), avatar_path),
         updated_at        = now()
   WHERE id = p_target_profile_id
   RETURNING * INTO v_target;

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    v_actor,
    'staff.proxy_face_registered',
    'profiles',
    p_target_profile_id,
    jsonb_build_object(
      'target_name', v_target.full_name,
      'registered_by', v_actor
    )
  );

  RETURN v_target;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.proxy_register_staff_face(uuid, double precision[], text) TO authenticated;

CREATE OR REPLACE FUNCTION public.proxy_attendance_check_in(
  p_target_profile_id uuid,
  p_latitude          double precision,
  p_longitude         double precision,
  p_accuracy_meters   double precision DEFAULT NULL,
  p_face_descriptor   double precision[] DEFAULT NULL,
  p_liveness_trace    jsonb DEFAULT NULL,
  p_late_reason       text DEFAULT NULL,
  p_photo_url         text DEFAULT NULL
)
RETURNS public.attendance_logs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_actor        uuid;
  v_target       public.profiles%rowtype;
  v_branch_lat   double precision;
  v_branch_lng   double precision;
  v_radius       double precision;
  v_threshold    double precision;
  v_schedule     public.work_schedule;
  v_open         time;
  v_close        time;
  v_date         date;
  v_local_time   time;
  v_distance     double precision;
  v_late_minutes integer := 0;
  v_reason       text;
  v_similarity   double precision;
  v_existing     public.attendance_logs;
  v_row          public.attendance_logs;
BEGIN
  v_actor := public.current_profile_id();
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'Sesi tidak valid.' USING errcode = '42501';
  END IF;

  IF NOT COALESCE(public.has_permission('attendance.proxy'), false) THEN
    RAISE EXCEPTION 'Peran Anda tidak memiliki izin melakukan absen perwakilan (Mode Kiosk).';
  END IF;

  SELECT * INTO v_target FROM public.profiles WHERE id = p_target_profile_id;
  IF NOT FOUND OR NOT COALESCE(v_target.is_active, false) THEN
    RAISE EXCEPTION 'Akun staf target tidak ditemukan atau tidak aktif.';
  END IF;

  IF NOT COALESCE(public.can_access_branch(v_target.branch_id), false) THEN
    RAISE EXCEPTION 'Staf target berada di luar cabang Anda.';
  END IF;

  IF v_target.face_descriptor IS NULL OR array_length(v_target.face_descriptor, 1) IS DISTINCT FROM public.face_descriptor_length() THEN
    RAISE EXCEPTION 'Wajah % belum terdaftar. Daftarkan wajah terlebih dahulu di Mode Kiosk.', v_target.full_name;
  END IF;

  IF p_face_descriptor IS NULL OR array_length(p_face_descriptor, 1) IS DISTINCT FROM public.face_descriptor_length() THEN
    RAISE EXCEPTION 'Hasil pindai wajah tidak lengkap.';
  END IF;

  SELECT b.latitude, b.longitude, b.geofence_radius_meters, b.face_match_threshold
    INTO v_branch_lat, v_branch_lng, v_radius, v_threshold
    FROM public.branches b WHERE b.id = v_target.branch_id;

  v_threshold := COALESCE(v_threshold, public.face_liveness_threshold());
  IF v_branch_lat IS NULL OR v_branch_lng IS NULL THEN
    RAISE EXCEPTION 'Koordinat cabang belum dikonfigurasi.';
  END IF;
  IF p_latitude IS NULL OR p_longitude IS NULL THEN
    RAISE EXCEPTION 'Koordinat GPS perangkat tidak tersedia.';
  END IF;

  v_distance := public.haversine_meters(v_branch_lat, v_branch_lng, p_latitude, p_longitude);
  v_radius := COALESCE(v_radius, 30.0);
  IF v_distance > v_radius THEN
    RAISE EXCEPTION 'Perangkat berada % meter dari cabang (batas % meter).',
      pg_catalog.round(v_distance)::int, pg_catalog.round(v_radius)::int;
  END IF;

  v_similarity := public.face_similarity(p_face_descriptor, v_target.face_descriptor);
  IF v_similarity IS NULL OR v_similarity < v_threshold THEN
    RAISE EXCEPTION 'Wajah tidak cocok dengan data biometrik % (% persen).',
      v_target.full_name, pg_catalog.round(COALESCE(v_similarity, 0) * 100)::int;
  END IF;

  SELECT s.schedule, s.open_time, s.close_time
    INTO v_schedule, v_open, v_close
    FROM public.resolve_schedule(v_target.branch_id, COALESCE(v_target.work_schedule, 'field'::public.work_schedule)) s;

  v_open  := COALESCE(v_target.custom_open_time, v_open);
  v_close := COALESCE(v_target.custom_close_time, v_close);

  v_date       := (now() at time zone 'Asia/Jakarta')::date;
  v_local_time := (now() at time zone 'Asia/Jakarta')::time;

  IF v_open IS NOT NULL AND v_local_time > v_open THEN
    v_late_minutes := greatest(0,
      pg_catalog.floor(pg_catalog.date_part('epoch', v_local_time - v_open) / 60)::int);
  END IF;

  v_reason := NULLIF(btrim(coalesce(p_late_reason, '')), '');
  IF v_late_minutes > 0 AND length(coalesce(v_reason, '')) < 5 THEN
    RAISE EXCEPTION 'Alasan keterlambatan wajib diisi (minimal 5 karakter).';
  END IF;

  SELECT * INTO v_existing FROM public.attendance_logs a
   WHERE a.profile_id = p_target_profile_id AND a.date = v_date;
  IF FOUND THEN
    IF v_existing.clock_in IS NOT NULL THEN
      RAISE EXCEPTION '% sudah melakukan absen masuk hari ini.', v_target.full_name;
    ELSIF v_existing.status = 'libur_shift'::public.attendance_status THEN
      UPDATE public.attendance_logs
         SET clock_in              = now(),
             gps_lat               = p_latitude,
             gps_lng               = p_longitude,
             gps_accuracy_meters   = p_accuracy_meters,
             face_photo_url        = p_photo_url,
             face_similarity_score = v_similarity,
             face_liveness_passed  = true,
             liveness_trace        = p_liveness_trace,
             status                = 'hadir',
             notes                 = COALESCE(v_reason, 'Absen Kiosk via perangkat rekan'),
             late_minutes          = v_late_minutes,
             late_reason           = v_reason,
             schedule_kind         = v_schedule,
             expected_open_time    = v_open,
             expected_close_time   = v_close,
             proxy_by_profile_id   = v_actor
       WHERE id = v_existing.id
       RETURNING * INTO v_row;
    ELSE
      RAISE EXCEPTION 'Hari ini % sudah tercatat dengan status %.', v_target.full_name, v_existing.status;
    END IF;
  ELSE
    INSERT INTO public.attendance_logs (
      profile_id, date, clock_in, gps_lat, gps_lng, gps_accuracy_meters,
      face_photo_url, face_similarity_score, face_liveness_passed,
      liveness_trace, status, notes, late_minutes, late_reason,
      schedule_kind, expected_open_time, expected_close_time,
      proxy_by_profile_id
    ) VALUES (
      p_target_profile_id, v_date, now(), p_latitude, p_longitude, p_accuracy_meters,
      p_photo_url, v_similarity, true,
      p_liveness_trace, 'hadir',
      COALESCE(v_reason, 'Absen Kiosk via perangkat rekan'),
      v_late_minutes, v_reason,
      v_schedule, v_open, v_close,
      v_actor
    ) RETURNING * INTO v_row;
  END IF;

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    v_actor, 'attendance.proxy_check_in', 'attendance_logs', v_row.id,
    jsonb_build_object(
      'target_profile_id', p_target_profile_id,
      'target_name', v_target.full_name,
      'late_minutes', v_late_minutes,
      'face_similarity', pg_catalog.round(v_similarity * 1000) / 1000
    )
  );

  RETURN v_row;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.proxy_attendance_check_in(uuid, double precision, double precision, double precision, double precision[], jsonb, text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.proxy_attendance_check_out(
  p_target_profile_id uuid
)
RETURNS public.attendance_logs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_actor  uuid;
  v_target public.profiles%rowtype;
  v_date   date := (now() at time zone 'Asia/Jakarta')::date;
  v_row    public.attendance_logs;
BEGIN
  v_actor := public.current_profile_id();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Sesi tidak valid.'; END IF;

  IF NOT COALESCE(public.has_permission('attendance.proxy'), false) THEN
    RAISE EXCEPTION 'Peran Anda tidak memiliki izin melakukan absen perwakilan.';
  END IF;

  SELECT * INTO v_target FROM public.profiles WHERE id = p_target_profile_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Profil target tidak ditemukan.'; END IF;
  IF NOT COALESCE(public.can_access_branch(v_target.branch_id), false) THEN
    RAISE EXCEPTION 'Staf target berada di luar cabang Anda.';
  END IF;

  SELECT * INTO v_row FROM public.attendance_logs
   WHERE profile_id = p_target_profile_id AND date = v_date
   FOR UPDATE;

  IF NOT FOUND OR v_row.clock_in IS NULL THEN
    RAISE EXCEPTION '% belum melakukan check-in hari ini.', v_target.full_name;
  END IF;
  IF v_row.clock_out IS NOT NULL THEN
    RAISE EXCEPTION '% sudah melakukan check-out hari ini.', v_target.full_name;
  END IF;

  UPDATE public.attendance_logs
     SET clock_out = now(),
         proxy_by_profile_id = COALESCE(proxy_by_profile_id, v_actor)
   WHERE id = v_row.id
   RETURNING * INTO v_row;

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    v_actor, 'attendance.proxy_check_out', 'attendance_logs', v_row.id,
    jsonb_build_object('target_profile_id', p_target_profile_id, 'target_name', v_target.full_name)
  );

  RETURN v_row;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.proxy_attendance_check_out(uuid) TO authenticated;

-- 5. RPC Atur Jam Masuk / Pulang Manual per Staf
CREATE OR REPLACE FUNCTION public.update_staff_schedule_times(
  p_profile_id        uuid,
  p_work_schedule     public.work_schedule,
  p_custom_open_time  text DEFAULT NULL,
  p_custom_close_time text DEFAULT NULL
)
RETURNS public.profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_actor      uuid;
  v_profile    public.profiles%rowtype;
  v_open_time  time := NULLIF(btrim(COALESCE(p_custom_open_time, '')), '')::time;
  v_close_time time := NULLIF(btrim(COALESCE(p_custom_close_time, '')), '')::time;
BEGIN
  v_actor := public.current_profile_id();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Sesi tidak valid.'; END IF;

  IF NOT COALESCE(public.has_permission('attendance.manage_schedule'), false)
     AND NOT COALESCE(public.has_permission('staff.manage'), false) THEN
    RAISE EXCEPTION 'Peran Anda tidak berwenang mengatur jam kerja staf.';
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = p_profile_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Profil staf tidak ditemukan.'; END IF;
  IF NOT COALESCE(public.can_access_branch(v_profile.branch_id), false) THEN
    RAISE EXCEPTION 'Staf ini berada di luar cabang Anda.';
  END IF;

  UPDATE public.profiles
     SET work_schedule     = COALESCE(p_work_schedule, work_schedule),
         custom_open_time  = v_open_time,
         custom_close_time = v_close_time,
         updated_at        = now()
   WHERE id = p_profile_id
   RETURNING * INTO v_profile;

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    v_actor, 'staff.schedule_updated', 'profiles', p_profile_id,
    jsonb_build_object(
      'full_name', v_profile.full_name,
      'work_schedule', v_profile.work_schedule::text,
      'custom_open_time', v_open_time::text,
      'custom_close_time', v_close_time::text
    )
  );

  RETURN v_profile;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.update_staff_schedule_times(uuid, public.work_schedule, text, text) TO authenticated;

-- 6. RPC Koreksi Absensi Manual (untuk Maintainer / pemegang attendance.edit_manual)
CREATE OR REPLACE FUNCTION public.manual_upsert_attendance_log(
  p_profile_id    uuid,
  p_date          date,
  p_status        public.attendance_status,
  p_clock_in_wib  text DEFAULT NULL,
  p_clock_out_wib text DEFAULT NULL,
  p_late_reason   text DEFAULT NULL,
  p_notes         text DEFAULT NULL
)
RETURNS public.attendance_logs
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_actor        uuid;
  v_target       public.profiles%rowtype;
  v_schedule     public.work_schedule;
  v_open         time;
  v_close        time;
  v_clock_in     timestamptz := NULL;
  v_clock_out    timestamptz := NULL;
  v_in_time      time := NULL;
  v_late_minutes integer := 0;
  v_row          public.attendance_logs;
BEGIN
  v_actor := public.current_profile_id();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Sesi tidak valid.'; END IF;

  IF NOT COALESCE(public.has_permission('attendance.edit_manual'), false) THEN
    RAISE EXCEPTION 'Peran Anda tidak memiliki izin "Koreksi / Edit Manual Data Absensi Staf".';
  END IF;

  SELECT * INTO v_target FROM public.profiles WHERE id = p_profile_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Staf tidak ditemukan.'; END IF;
  IF NOT COALESCE(public.can_access_branch(v_target.branch_id), false) THEN
    RAISE EXCEPTION 'Staf ini berada di luar cabang Anda.';
  END IF;

  SELECT s.schedule, s.open_time, s.close_time
    INTO v_schedule, v_open, v_close
    FROM public.resolve_schedule(v_target.branch_id, COALESCE(v_target.work_schedule, 'field'::public.work_schedule)) s;
  v_open  := COALESCE(v_target.custom_open_time, v_open);
  v_close := COALESCE(v_target.custom_close_time, v_close);

  IF NULLIF(btrim(COALESCE(p_clock_in_wib, '')), '') IS NOT NULL THEN
    v_in_time  := btrim(p_clock_in_wib)::time;
    v_clock_in := ((p_date::text || ' ' || v_in_time::text)::timestamp AT TIME ZONE 'Asia/Jakarta');
    IF v_open IS NOT NULL AND v_in_time > v_open AND p_status = 'hadir'::public.attendance_status THEN
      v_late_minutes := greatest(0, pg_catalog.floor(pg_catalog.date_part('epoch', v_in_time - v_open) / 60)::int);
    END IF;
  END IF;

  IF NULLIF(btrim(COALESCE(p_clock_out_wib, '')), '') IS NOT NULL THEN
    v_clock_out := ((p_date::text || ' ' || btrim(p_clock_out_wib)::time::text)::timestamp AT TIME ZONE 'Asia/Jakarta');
  END IF;

  INSERT INTO public.attendance_logs (
    profile_id, date, clock_in, clock_out, status,
    late_minutes, late_reason, notes,
    schedule_kind, expected_open_time, expected_close_time
  ) VALUES (
    p_profile_id, p_date, v_clock_in, v_clock_out, p_status,
    v_late_minutes,
    NULLIF(btrim(COALESCE(p_late_reason, '')), ''),
    NULLIF(btrim(COALESCE(p_notes, '')), ''),
    v_schedule, v_open, v_close
  )
  ON CONFLICT (profile_id, date) DO UPDATE SET
    status              = EXCLUDED.status,
    clock_in            = EXCLUDED.clock_in,
    clock_out           = EXCLUDED.clock_out,
    late_minutes        = EXCLUDED.late_minutes,
    late_reason         = EXCLUDED.late_reason,
    notes               = COALESCE(EXCLUDED.notes, public.attendance_logs.notes),
    expected_open_time  = EXCLUDED.expected_open_time,
    expected_close_time = EXCLUDED.expected_close_time
  RETURNING * INTO v_row;

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    v_actor, 'attendance.manual_corrected', 'attendance_logs', v_row.id,
    jsonb_build_object(
      'target_profile_id', p_profile_id,
      'target_name', v_target.full_name,
      'date', p_date,
      'status', p_status::text,
      'clock_in_wib', p_clock_in_wib,
      'clock_out_wib', p_clock_out_wib,
      'notes', p_notes
    )
  );

  RETURN v_row;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.manual_upsert_attendance_log(uuid, date, public.attendance_status, text, text, text, text) TO authenticated;

-- 7. Perbarui get_cash_flow_statement agar menyertakan order_notes & detail order
CREATE OR REPLACE FUNCTION public.get_cash_flow_statement(
  p_branch_id uuid DEFAULT NULL,
  p_from      date DEFAULT NULL,
  p_to        date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT COALESCE(public.has_permission('reports.cashflow'), false)
     AND NOT COALESCE(public.has_permission('reports.branch'), false)
     AND NOT COALESCE(public.has_permission('reports.omset'), false) THEN
    RAISE EXCEPTION 'Akses ditolak. Peran Anda tidak berwenang melihat laporan keuangan.';
  END IF;

  RETURN (
    WITH
    txn_raw AS (
      SELECT
        cf.id,
        cf.branch_id,
        cf.type,
        cf.amount,
        cf.category,
        (cf.category IN ('Refund Pembatalan Order', 'Koreksi Pembatalan Order')) AS is_refund,
        COALESCE(
          cf.description,
          CASE
            WHEN o.order_number IS NOT NULL THEN 'Order #' || o.order_number || COALESCE(' (' || o.license_plate || ')', '') || COALESCE(' - ' || o.service_package, '')
            ELSE NULL
          END,
          cf.category
        ) AS description,
        o.order_notes,
        o.license_plate,
        o.vehicle_model,
        o.service_package,
        (
          SELECT string_agg(oi.item_note, '; ')
          FROM public.order_items oi
          WHERE oi.order_id = cf.order_id AND NULLIF(btrim(oi.item_note), '') IS NOT NULL
        ) AS item_notes,
        COALESCE(cf.payment_method::text, 'cash') AS payment_method,
        (cf.created_at AT TIME ZONE 'Asia/Jakarta')::date AS txn_date,
        to_char(cf.created_at AT TIME ZONE 'Asia/Jakarta', 'HH24:MI') AS time_wib,
        cf.created_at,
        cf.order_id,
        COALESCE(actor.full_name, 'Sistem') AS actor_name,
        cf.shift_handoff_id AS resolved_handoff_id
      FROM public.cash_flow cf
      LEFT JOIN public.orders o ON o.id = cf.order_id
      LEFT JOIN public.profiles actor ON actor.id = cf.created_by
      WHERE (p_branch_id IS NULL OR cf.branch_id = p_branch_id)
        AND (p_from IS NULL OR (cf.created_at AT TIME ZONE 'Asia/Jakarta')::date >= p_from)
        AND (p_to   IS NULL OR (cf.created_at AT TIME ZONE 'Asia/Jakarta')::date <= p_to)
    ),
    inflow AS (
      SELECT
        COALESCE(SUM(CASE WHEN category IN ('pos_order','employee_cash_hold_settlement') THEN amount ELSE 0 END), 0) AS from_orders,
        COALESCE(SUM(CASE WHEN category NOT IN ('pos_order','employee_cash_hold_settlement') AND type='in' THEN amount ELSE 0 END), 0) AS other_in,
        COALESCE(SUM(CASE WHEN type='in' THEN amount ELSE 0 END), 0) AS total_in
      FROM txn_raw WHERE type = 'in'
    ),
    outflow AS (
      SELECT
        COALESCE(SUM(CASE WHEN NOT is_refund AND category IN ('Perlengkapan Wash','Bahan Detailing') THEN amount ELSE 0 END), 0) AS bahan,
        COALESCE(SUM(CASE WHEN NOT is_refund AND category IN ('Konsumsi Staf') THEN amount ELSE 0 END), 0) AS konsumsi,
        COALESCE(SUM(CASE WHEN NOT is_refund AND category IN ('Operasional Umum') THEN amount ELSE 0 END), 0) AS operasional,
        COALESCE(SUM(CASE WHEN NOT is_refund AND category NOT IN ('Perlengkapan Wash','Bahan Detailing','Konsumsi Staf','Operasional Umum') AND type='out' THEN amount ELSE 0 END), 0) AS lainnya,
        COALESCE(SUM(CASE WHEN NOT is_refund AND type='out' THEN amount ELSE 0 END), 0) AS total_out,
        COALESCE(SUM(CASE WHEN is_refund AND type='out' THEN amount ELSE 0 END), 0) AS total_refunds
      FROM txn_raw WHERE type = 'out'
    ),
    methods_list AS (
      SELECT 'cash' AS method UNION ALL SELECT 'qris' UNION ALL SELECT 'bank_transfer'
    ),
    by_method AS (
      SELECT
        m.method,
        COALESCE(SUM(CASE WHEN t.type='in' THEN t.amount ELSE 0 END), 0) AS masuk,
        COALESCE(SUM(CASE WHEN t.type='out' AND NOT t.is_refund THEN t.amount ELSE 0 END), 0) AS keluar,
        COALESCE(SUM(CASE WHEN t.type='out' AND t.is_refund THEN t.amount ELSE 0 END), 0) AS refund_keluar,
        COALESCE(COUNT(CASE WHEN t.type='in' THEN 1 END), 0) AS count_in,
        COALESCE(COUNT(CASE WHEN t.type='out' AND NOT t.is_refund THEN 1 END), 0) AS count_out
      FROM methods_list m
      LEFT JOIN txn_raw t ON t.payment_method = m.method
      GROUP BY m.method
    ),
    daily AS (
      SELECT
        txn_date,
        SUM(CASE WHEN type='in' THEN amount ELSE 0 END) AS masuk,
        SUM(CASE WHEN type='out' AND NOT is_refund THEN amount ELSE 0 END) AS keluar,
        SUM(CASE WHEN type='out' AND is_refund THEN amount ELSE 0 END) AS refund_keluar,
        SUM(CASE WHEN type='in' THEN amount ELSE -amount END) AS net
      FROM txn_raw
      GROUP BY txn_date
      ORDER BY txn_date DESC
    ),
    shift_tx_groups AS (
      SELECT
        t.txn_date,
        COALESCE(t.resolved_handoff_id::text, 'outside') AS group_key,
        t.resolved_handoff_id AS handoff_id,
        COALESCE(s.name, CASE WHEN t.resolved_handoff_id IS NULL THEN 'Luar Shift / Kas Titipan' ELSE 'Shift Kasir' END) AS shift_name,
        COALESCE(opener.full_name, CASE WHEN t.resolved_handoff_id IS NULL THEN 'Non-Shift' ELSE 'Petugas' END) AS cashier_name,
        COALESCE(opener.role::text, '-') AS cashier_role,
        closer.full_name AS closed_by_name,
        sh.opened_at,
        sh.closed_at,
        COALESCE(sh.status::text, 'outside') AS shift_status,
        COALESCE(sh.opening_cash, 0) AS opening_cash,
        sh.actual_cash,
        sh.expected_cash,
        sh.difference,
        SUM(CASE WHEN t.type='in' THEN t.amount ELSE 0 END) AS masuk,
        SUM(CASE WHEN t.type='out' AND NOT t.is_refund THEN t.amount ELSE 0 END) AS keluar,
        SUM(CASE WHEN t.type='out' AND t.is_refund THEN t.amount ELSE 0 END) AS refund_keluar,
        SUM(CASE WHEN t.type='in' THEN t.amount ELSE -t.amount END) AS net,
        SUM(CASE WHEN t.type='in'  AND t.payment_method='cash' THEN t.amount ELSE 0 END) AS cash_in,
        SUM(CASE WHEN t.type='out' AND t.payment_method='cash' THEN t.amount ELSE 0 END) AS cash_out,
        SUM(CASE WHEN t.type='in'  AND t.payment_method='qris' THEN t.amount ELSE 0 END) AS qris_in,
        SUM(CASE WHEN t.type='out' AND t.payment_method='qris' THEN t.amount ELSE 0 END) AS qris_out,
        SUM(CASE WHEN t.type='in'  AND t.payment_method='bank_transfer' THEN t.amount ELSE 0 END) AS transfer_in,
        SUM(CASE WHEN t.type='out' AND t.payment_method='bank_transfer' THEN t.amount ELSE 0 END) AS transfer_out,
        jsonb_agg(
          jsonb_build_object(
            'id', t.id,
            'date', t.txn_date,
            'time_wib', t.time_wib,
            'created_at', t.created_at,
            'type', t.type,
            'amount', t.amount,
            'category', t.category,
            'is_refund', t.is_refund,
            'description', t.description,
            'order_notes', t.order_notes,
            'item_notes', t.item_notes,
            'license_plate', t.license_plate,
            'vehicle_model', t.vehicle_model,
            'payment_method', t.payment_method,
            'order_id', t.order_id,
            'actor_name', t.actor_name
          ) ORDER BY t.created_at DESC, t.id
        ) AS transactions
      FROM txn_raw t
      LEFT JOIN public.shift_handoffs sh ON sh.id = t.resolved_handoff_id
      LEFT JOIN public.shifts s ON s.id = sh.shift_id
      LEFT JOIN public.profiles opener ON opener.id = sh.opened_by
      LEFT JOIN public.profiles closer ON closer.id = sh.closed_by
      GROUP BY
        t.txn_date, t.resolved_handoff_id, s.name, opener.full_name, opener.role,
        closer.full_name, sh.opened_at, sh.closed_at, sh.status,
        sh.opening_cash, sh.actual_cash, sh.expected_cash, sh.difference
    ),
    empty_shifts AS (
      SELECT
        COALESCE((sh.opened_at AT TIME ZONE 'Asia/Jakarta')::date, sh.shift_date) AS txn_date,
        sh.id::text AS group_key,
        sh.id AS handoff_id,
        COALESCE(s.name, 'Shift Kasir') AS shift_name,
        COALESCE(opener.full_name, 'Petugas') AS cashier_name,
        COALESCE(opener.role::text, '-') AS cashier_role,
        closer.full_name AS closed_by_name,
        sh.opened_at,
        sh.closed_at,
        sh.status::text AS shift_status,
        COALESCE(sh.opening_cash, 0) AS opening_cash,
        sh.actual_cash,
        sh.expected_cash,
        sh.difference,
        0::numeric AS masuk,
        0::numeric AS keluar,
        0::numeric AS refund_keluar,
        0::numeric AS net,
        0::numeric AS cash_in,
        0::numeric AS cash_out,
        0::numeric AS qris_in,
        0::numeric AS qris_out,
        0::numeric AS transfer_in,
        0::numeric AS transfer_out,
        '[]'::jsonb AS transactions
      FROM public.shift_handoffs sh
      LEFT JOIN public.shifts s ON s.id = sh.shift_id
      LEFT JOIN public.profiles opener ON opener.id = sh.opened_by
      LEFT JOIN public.profiles closer ON closer.id = sh.closed_by
      WHERE (p_branch_id IS NULL OR sh.branch_id = p_branch_id)
        AND (p_from IS NULL OR COALESCE((sh.opened_at AT TIME ZONE 'Asia/Jakarta')::date, sh.shift_date) >= p_from)
        AND (p_to   IS NULL OR COALESCE((sh.opened_at AT TIME ZONE 'Asia/Jakarta')::date, sh.shift_date) <= p_to)
        AND NOT EXISTS (
          SELECT 1 FROM shift_tx_groups st WHERE st.handoff_id = sh.id
        )
    ),
    shift_groups AS (
      SELECT * FROM shift_tx_groups
      UNION ALL
      SELECT * FROM empty_shifts
    ),
    all_dates AS (
      SELECT txn_date FROM daily
      UNION
      SELECT txn_date FROM shift_groups
    ),
    daily_breakdown AS (
      SELECT
        ad.txn_date AS date,
        COALESCE(d.masuk, 0) AS masuk,
        COALESCE(d.keluar, 0) AS keluar,
        COALESCE(d.refund_keluar, 0) AS refund_keluar,
        COALESCE(d.net, 0) AS net,
        COALESCE(SUM(sg.cash_in), 0) AS cash_in,
        COALESCE(SUM(sg.qris_in), 0) AS qris_in,
        COALESCE(SUM(sg.transfer_in), 0) AS transfer_in,
        COALESCE(jsonb_agg(
          jsonb_build_object(
            'group_key', sg.group_key,
            'handoff_id', sg.handoff_id,
            'shift_name', sg.shift_name,
            'cashier_name', sg.cashier_name,
            'cashier_role', sg.cashier_role,
            'closed_by_name', sg.closed_by_name,
            'opened_at', sg.opened_at,
            'closed_at', sg.closed_at,
            'status', sg.shift_status,
            'opening_cash', sg.opening_cash,
            'actual_cash', sg.actual_cash,
            'expected_cash', sg.expected_cash,
            'difference', sg.difference,
            'masuk', sg.masuk,
            'keluar', sg.keluar,
            'refund_keluar', sg.refund_keluar,
            'net', sg.net,
            'cash_in', sg.cash_in,
            'cash_out', sg.cash_out,
            'qris_in', sg.qris_in,
            'qris_out', sg.qris_out,
            'transfer_in', sg.transfer_in,
            'transfer_out', sg.transfer_out,
            'transactions', sg.transactions
          ) ORDER BY sg.opened_at ASC NULLS LAST
        ), '[]'::jsonb) AS shifts
      FROM all_dates ad
      LEFT JOIN daily d ON d.txn_date = ad.txn_date
      LEFT JOIN shift_groups sg ON sg.txn_date = ad.txn_date
      GROUP BY ad.txn_date, d.masuk, d.keluar, d.refund_keluar, d.net
      ORDER BY ad.txn_date DESC
    ),
    detail AS (
      SELECT jsonb_agg(
        jsonb_build_object(
          'id', t.id,
          'date', t.txn_date,
          'time_wib', t.time_wib,
          'created_at', t.created_at,
          'type', t.type,
          'amount', t.amount,
          'category', t.category,
          'is_refund', t.is_refund,
          'description', t.description,
          'order_notes', t.order_notes,
          'item_notes', t.item_notes,
          'license_plate', t.license_plate,
          'vehicle_model', t.vehicle_model,
          'payment_method', t.payment_method,
          'order_id', t.order_id,
          'actor_name', t.actor_name
        ) ORDER BY t.created_at DESC, t.id
      ) AS rows FROM txn_raw t
    )
    SELECT jsonb_build_object(
      'period',      jsonb_build_object('from', p_from, 'to', p_to),
      'inflow',      jsonb_build_object(
                       'from_orders', i.from_orders,
                       'other',       i.other_in,
                       'total',       i.total_in
                     ),
      'outflow',     jsonb_build_object(
                       'bahan',        o.bahan,
                       'konsumsi',     o.konsumsi,
                       'operasional',  o.operasional,
                       'lainnya',      o.lainnya,
                       'total',        o.total_out,
                       'refunds',      o.total_refunds
                     ),
      'net_cash',    i.total_in - o.total_out - o.total_refunds,
      'by_method',   COALESCE((SELECT jsonb_agg(jsonb_build_object(
                       'method', m.method,
                       'masuk',  m.masuk,
                       'keluar', m.keluar,
                       'refund_keluar', m.refund_keluar,
                       'count_in', m.count_in,
                       'count_out', m.count_out
                     )) FROM by_method m), '[]'),
      'daily',       COALESCE((SELECT jsonb_agg(jsonb_build_object(
                       'date', d.txn_date, 'masuk', d.masuk,
                       'keluar', d.keluar, 'refund_keluar', d.refund_keluar, 'net', d.net
                     )) FROM daily d), '[]'),
      'daily_breakdown', COALESCE((SELECT jsonb_agg(row_to_json(db)) FROM daily_breakdown db), '[]'),
      'transactions', COALESCE((SELECT d.rows FROM detail d), '[]'),
      'generated_at', now()
    )
    FROM inflow i, outflow o
  );
END;
$$;
