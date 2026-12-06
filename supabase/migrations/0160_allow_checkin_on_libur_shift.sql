-- 0160_allow_checkin_on_libur_shift.sql
--
-- Mengizinkan karyawan tetap melakukan check-in saat hari ini sudah memiliki
-- baris attendance_logs berstatus 'libur_shift' (dengan clock_in IS NULL).
-- Baris tersebut diperbarui menjadi 'hadir' dan trigger trg_credit_off_in_lieu
-- otomatis mengkreditkan +1 hari ke tabungan libur (off_in_lieu_balance).

CREATE OR REPLACE FUNCTION public.trg_credit_off_in_lieu()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_staff record;
  v_dow int;
  v_already_credited boolean;
BEGIN
  -- Hanya periksa jika status kehadiran adalah hadir atau ada jam masuk
  IF NEW.status <> 'hadir'::public.attendance_status AND NEW.clock_in IS NULL THEN
    RETURN NEW;
  END IF;

  -- Ambil profil staf
  SELECT id, default_off_day, off_in_lieu_balance, role, full_name
    INTO v_staff
    FROM public.profiles
   WHERE id = NEW.profile_id;

  -- Hari dalam seminggu (0=Minggu, 1=Senin, ..., 6=Sabtu)
  v_dow := EXTRACT(DOW FROM NEW.date)::int;

  -- Kreditkan tabungan libur jika masuk pada hari libur rutin ATAU menggantikan status libur_shift
  IF (v_staff.default_off_day IS NOT NULL AND v_dow = v_staff.default_off_day)
     OR (TG_OP = 'UPDATE' AND OLD.status = 'libur_shift'::public.attendance_status) THEN
    -- Pastikan belum pernah diberi kredit untuk tanggal yang sama
    SELECT EXISTS (
      SELECT 1 FROM public.off_in_lieu_logs
       WHERE profile_id = NEW.profile_id
         AND reference_date = NEW.date
         AND change_amount > 0
    ) INTO v_already_credited;

    IF NOT v_already_credited THEN
      UPDATE public.profiles
         SET off_in_lieu_balance = off_in_lieu_balance + 1
       WHERE id = NEW.profile_id;

      INSERT INTO public.off_in_lieu_logs (
        profile_id,
        change_amount,
        previous_balance,
        new_balance,
        reason,
        reference_date,
        created_by
      ) VALUES (
        NEW.profile_id,
        1,
        v_staff.off_in_lieu_balance,
        v_staff.off_in_lieu_balance + 1,
        'Kehadiran kerja di hari libur shift (tabungan libur)',
        NEW.date,
        NEW.profile_id
      );

      INSERT INTO public.notifications (
        recipient_id, title, body, category, payload
      ) VALUES (
        NEW.profile_id,
        'Tabungan Libur Bertambah (+1)',
        'Terima kasih atas dedikasi Anda masuk bekerja di hari libur. Anda mendapatkan +1 hari Tabungan Libur Pengganti.',
        'attendance',
        jsonb_build_object('reference_date', NEW.date, 'new_balance', v_staff.off_in_lieu_balance + 1)
      );
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.attendance_check_in(
  p_latitude            double precision,
  p_longitude           double precision,
  p_accuracy_meters     double precision   DEFAULT NULL::double precision,
  p_photo_url           text               DEFAULT NULL::text,
  p_face_descriptor     double precision[] DEFAULT NULL::double precision[],
  p_liveness_trace      jsonb              DEFAULT NULL::jsonb,
  p_late_reason         text               DEFAULT NULL::text,
  p_device_fingerprint  text               DEFAULT NULL::text
)
 RETURNS attendance_logs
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

  SELECT p.branch_id, COALESCE(p.work_schedule, 'field'::public.work_schedule)
    INTO v_branch, v_schedule
    FROM public.profiles p WHERE p.id = v_profile;

  IF v_branch IS NULL THEN
    RAISE EXCEPTION 'Profil Anda belum terhubung ke cabang.';
  END IF;

  SELECT s.schedule, s.open_time, s.close_time
    INTO v_schedule, v_open, v_close
    FROM public.resolve_schedule(v_branch, v_schedule) s;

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

  -- Liveness: validasi trace
  IF p_liveness_trace IS NULL OR jsonb_typeof(p_liveness_trace) <> 'object' THEN
    RAISE EXCEPTION 'Bukti kehadiran tidak dikirim. Ulangi dari awal.' USING errcode = '42501';
  END IF;
  IF NOT COALESCE((p_liveness_trace->>'selesai')::boolean, false) THEN
    RAISE EXCEPTION 'Tantangan kehadiran belum selesai.' USING errcode = '42501';
  END IF;

  -- Kumpulkan tahap dan validasi descriptor per tahap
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

  -- Validasi urutan 3 tahap: center, blink, mouth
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

  -- Geofence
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

  -- Face match final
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
