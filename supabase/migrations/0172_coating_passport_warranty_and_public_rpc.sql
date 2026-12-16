-- =============================================================================
-- 0172_coating_passport_warranty_and_public_rpc.sql
-- Penyelarasan Coating Passport, Garansi 4/5 Tahun, Maintenance 8/10 Siklus,
-- serta RPC Publik Read-Only (get_order_tracking & get_public_warranty).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Tambah kolom Coating Passport pada orders & warranties
-- -----------------------------------------------------------------------------
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS vehicle_year_color text NULL,
  ADD COLUMN IF NOT EXISTS vin text NULL,
  ADD COLUMN IF NOT EXISTS initial_odometer_km integer NULL,
  ADD COLUMN IF NOT EXISTS application_areas text[] NULL;

ALTER TABLE public.warranties
  ADD COLUMN IF NOT EXISTS package_tier text NULL,
  ADD COLUMN IF NOT EXISTS warranty_years smallint NULL,
  ADD COLUMN IF NOT EXISTS vehicle_year_color text NULL,
  ADD COLUMN IF NOT EXISTS vin text NULL,
  ADD COLUMN IF NOT EXISTS initial_odometer_km integer NULL,
  ADD COLUMN IF NOT EXISTS application_areas text[] NULL,
  ADD COLUMN IF NOT EXISTS qc_by_name text NULL;

-- -----------------------------------------------------------------------------
-- 2. Perluas tabel maintenance_schedules untuk 8/10 siklus & Logbook Passport
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_con record;
BEGIN
  FOR v_con IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.maintenance_schedules'::regclass
      AND contype = 'c'
      AND (conname LIKE '%schedule_type%' OR conname LIKE '%status%')
  LOOP
    EXECUTE format('ALTER TABLE public.maintenance_schedules DROP CONSTRAINT IF EXISTS %I', v_con.conname);
  END LOOP;
END $$;

ALTER TABLE public.maintenance_schedules
  ADD COLUMN IF NOT EXISTS cycle_number smallint NULL,
  ADD COLUMN IF NOT EXISTS grace_until date NULL,
  ADD COLUMN IF NOT EXISTS actual_date date NULL,
  ADD COLUMN IF NOT EXISTS odometer_km integer NULL,
  ADD COLUMN IF NOT EXISTS hydrophobic_status text NULL,
  ADD COLUMN IF NOT EXISTS waterspot_status text NULL,
  ADD COLUMN IF NOT EXISTS swirl_status text NULL,
  ADD COLUMN IF NOT EXISTS contaminant_status text NULL,
  ADD COLUMN IF NOT EXISTS checklist jsonb NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS maintenance_cost numeric(12,2) NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS warranty_status_after text NULL,
  ADD COLUMN IF NOT EXISTS qc_by_name text NULL;

ALTER TABLE public.maintenance_schedules
  ADD CONSTRAINT maintenance_schedules_schedule_type_check
  CHECK (schedule_type ~ '^(month_(6|12|18|24|30|36|42|48|54|60)|6_month|12_month)$');

ALTER TABLE public.maintenance_schedules
  ADD CONSTRAINT maintenance_schedules_status_check
  CHECK (status IN ('pending', 'reminded', 'completed', 'overdue', 'missed', 'cancelled'));

CREATE INDEX IF NOT EXISTS idx_warranties_code_upper
  ON public.warranties (upper(warranty_code));

-- -----------------------------------------------------------------------------
-- 3. Deteksi kategori layanan yang akurat (kecualikan Maintenance Coating)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.detect_service_category(p_service_package text)
RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path TO ''
AS $$
  SELECT CASE
    WHEN COALESCE(trim(p_service_package), '') = '' THEN 'wash_basic'

    -- PENTING: Maintenance Coating harus dicek PALING AWAL agar tidak dianggap paket coating baru
    WHEN lower(p_service_package) LIKE '%maintenance coating%'
      OR lower(p_service_package) LIKE '%maintenance%'
      THEN 'maintenance_coating'

    -- COATING UTAMA: Cocokkan prefix/kata kunci termasuk suffix '- DMS' / '- MZR'
    WHEN lower(p_service_package) LIKE '%graphene package%'
      OR lower(p_service_package) LIKE '%graphene%'
      OR lower(p_service_package) LIKE '%5 layer%'
      THEN 'coating_graphene'
    WHEN lower(p_service_package) LIKE '%premium package%'
      OR lower(p_service_package) LIKE '%3 layer%'
      OR lower(p_service_package) LIKE '%nano ceramic%'
      THEN 'coating_premium'
    WHEN lower(p_service_package) LIKE '%light package%'
      OR lower(p_service_package) LIKE '%2 layer%'
      OR lower(p_service_package) LIKE '%coating%'
      OR lower(p_service_package) LIKE '%ceramic%'
      THEN 'coating_light'

    -- WASH
    WHEN lower(p_service_package) LIKE '%premium wash%' THEN 'wash_premium'
    WHEN lower(p_service_package) LIKE '%super wash%' THEN 'wash_super'
    WHEN lower(p_service_package) LIKE '%jamur%' THEN 'wash_jamur'
    WHEN lower(p_service_package) LIKE '%basic wash%'
      OR lower(p_service_package) LIKE '%wash%'
      OR lower(p_service_package) LIKE '%cuci%'
      THEN 'wash_basic'

    -- DETAILING & POLISH
    WHEN lower(p_service_package) LIKE '%full detailing%'
      OR lower(p_service_package) LIKE '%detailing%'
      OR lower(p_service_package) LIKE '%interior%'
      THEN 'detailing_full'
    WHEN lower(p_service_package) LIKE '%polish%'
      OR lower(p_service_package) LIKE '%poles%'
      OR lower(p_service_package) LIKE '%compound%'
      THEN 'detailing_polish'

    ELSE 'wash_basic'
  END;
$$;

GRANT EXECUTE ON FUNCTION public.detect_service_category(text) TO authenticated, service_role;

-- Helper deteksi kategori dari order_items (mendukung paket kombo, mis. Coating + Jamur Kaca)
CREATE OR REPLACE FUNCTION public.detect_order_coating_category(p_order_id uuid)
RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_best_cat text := NULL;
  v_item_cat text;
  v_pkg text;
  v_part text;
BEGIN
  FOR v_item_cat IN
    SELECT public.detect_service_category(COALESCE(s.name, oi.item_name))
    FROM public.order_items oi
    LEFT JOIN public.services s ON s.id = oi.service_id
    WHERE oi.order_id = p_order_id
  LOOP
    IF v_item_cat = 'coating_graphene' THEN
      RETURN 'coating_graphene';
    ELSIF v_item_cat = 'coating_premium' AND v_best_cat IS DISTINCT FROM 'coating_graphene' THEN
      v_best_cat := 'coating_premium';
    ELSIF v_item_cat = 'coating_light' AND v_best_cat IS NULL THEN
      v_best_cat := 'coating_light';
    END IF;
  END LOOP;

  IF v_best_cat IS NOT NULL THEN
    RETURN v_best_cat;
  END IF;

  SELECT o.service_package INTO v_pkg FROM public.orders o WHERE o.id = p_order_id;
  IF v_pkg IS NULL THEN
    RETURN 'wash_basic';
  END IF;

  FOREACH v_part IN ARRAY string_to_array(v_pkg, ',') LOOP
    v_item_cat := public.detect_service_category(v_part);
    IF v_item_cat = 'coating_graphene' THEN
      RETURN 'coating_graphene';
    ELSIF v_item_cat = 'coating_premium' THEN
      v_best_cat := 'coating_premium';
    ELSIF v_item_cat = 'coating_light' AND v_best_cat IS NULL THEN
      v_best_cat := 'coating_light';
    END IF;
  END LOOP;

  RETURN COALESCE(v_best_cat, public.detect_service_category(v_pkg));
END;
$$;

GRANT EXECUTE ON FUNCTION public.detect_order_coating_category(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.category_needs_qc(p_category text)
RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path TO ''
AS $$
  SELECT p_category IN ('coating_light', 'coating_premium', 'coating_graphene');
$$;

CREATE OR REPLACE FUNCTION public.category_has_warranty(p_category text)
RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path TO ''
AS $$
  SELECT p_category IN ('coating_light', 'coating_premium', 'coating_graphene');
$$;

GRANT EXECUTE ON FUNCTION public.category_needs_qc(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.category_has_warranty(text) TO authenticated, service_role;

-- Helper masking nama pemilik & normalisasi plat untuk RPC publik
CREATE OR REPLACE FUNCTION public.mask_public_name(p_name text)
RETURNS text
LANGUAGE plpgsql IMMUTABLE
SET search_path TO ''
AS $$
DECLARE
  v_clean text := btrim(COALESCE(p_name, ''));
  v_words text[];
  v_w text;
  v_res text[] := ARRAY[]::text[];
BEGIN
  IF v_clean = '' THEN
    RETURN 'Pelanggan';
  END IF;
  v_words := regexp_split_to_array(v_clean, '\s+');
  FOREACH v_w IN ARRAY v_words LOOP
    IF length(v_w) <= 1 THEN
      v_res := v_res || v_w;
    ELSIF length(v_w) = 2 THEN
      v_res := v_res || (left(v_w, 1) || '*');
    ELSE
      v_res := v_res || (left(v_w, 2) || repeat('*', LEAST(length(v_w) - 2, 4)));
    END IF;
  END LOOP;
  RETURN array_to_string(v_res, ' ');
END;
$$;

-- -----------------------------------------------------------------------------
-- 4. Generator Jadwal Maintenance 8 atau 10 Siklus (per 6 bulan, grace +14 hari)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.generate_maintenance_schedules(p_order_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_order        public.orders%rowtype;
  v_warranty     public.warranties%rowtype;
  v_cat          text;
  v_base_date    date;
  v_years        smallint;
  v_total_cycles smallint;
  v_cycle        smallint;
  v_months       integer;
  v_due          date;
  v_grace        date;
  v_sched_type   text;
  v_note         text;
BEGIN
  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id;
  IF NOT FOUND THEN RETURN; END IF;

  v_cat := public.detect_order_coating_category(p_order_id);
  IF NOT public.category_has_warranty(v_cat) THEN
    RETURN;
  END IF;

  SELECT * INTO v_warranty FROM public.warranties WHERE order_id = p_order_id LIMIT 1;
  IF NOT FOUND THEN
    -- Garansi belum diterbitkan (belum QC ACC), jangan buat jadwal dulu
    RETURN;
  END IF;

  v_base_date := COALESCE(v_warranty.start_date, (v_order.completed_at AT TIME ZONE 'Asia/Jakarta')::date, CURRENT_DATE);
  v_years := COALESCE(
    v_warranty.warranty_years,
    CASE WHEN v_cat = 'coating_graphene' THEN 5 ELSE 4 END
  );
  v_total_cycles := CASE WHEN v_years >= 5 THEN 10 ELSE 8 END;

  -- Bersihkan legacy placeholder jika ada agar tidak duplikat dengan month_6 / month_12
  DELETE FROM public.maintenance_schedules
  WHERE order_id = p_order_id
    AND schedule_type IN ('6_month', '12_month');

  FOR v_cycle IN 1..v_total_cycles LOOP
    v_months := v_cycle * 6;
    v_sched_type := 'month_' || v_months::text;
    v_due := (v_base_date + make_interval(months => v_months))::date;
    v_grace := (v_due + interval '14 days')::date;
    v_note := format('Maintenance berkala Coating Passport ke-%s (Bulan ke-%s).', v_cycle, v_months);

    INSERT INTO public.maintenance_schedules (
      order_id, branch_id, warranty_id,
      customer_name, customer_phone, license_plate, vehicle_model, service_package,
      schedule_type, cycle_number, due_date, grace_until, status, notes
    ) VALUES (
      v_order.id, v_order.branch_id, v_warranty.id,
      COALESCE(v_order.customer_name, 'Pelanggan'),
      v_order.customer_phone,
      COALESCE(v_order.license_plate, '-'),
      COALESCE(v_order.vehicle_model, '-'),
      COALESCE(v_order.service_package, 'Coating Package'),
      v_sched_type, v_cycle, v_due, v_grace, 'pending', v_note
    )
    ON CONFLICT (order_id, schedule_type) DO UPDATE SET
      warranty_id     = EXCLUDED.warranty_id,
      cycle_number    = EXCLUDED.cycle_number,
      due_date        = EXCLUDED.due_date,
      grace_until     = EXCLUDED.grace_until,
      customer_name   = EXCLUDED.customer_name,
      customer_phone  = EXCLUDED.customer_phone,
      license_plate   = EXCLUDED.license_plate,
      vehicle_model   = EXCLUDED.vehicle_model,
      service_package = EXCLUDED.service_package,
      updated_at      = now();
  END LOOP;
END;
$$;

GRANT EXECUTE ON FUNCTION public.generate_maintenance_schedules(uuid) TO authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 5. Perbarui apply_order_status(): terbit garansi 4 atau 5 tahun saat QC ACC
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.apply_order_status(p_order_id uuid, p_status public.order_status)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_profile      uuid;
  v_qc_name      text;
  v_order        public.orders%rowtype;
  v_warranty     text;
  v_started      timestamptz;
  v_start_date   date;
  v_end_date     date;
  v_reviewer     uuid;
  v_next_status  public.order_status;
  v_category     text;
  v_needs_qc     boolean;
  v_has_warranty boolean;
  v_years        smallint;
  v_tier         text;
  v_is_manager   boolean;
  v_in_team      boolean;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Perubahan status hanya bisa dilakukan oleh pengguna yang sudah masuk.';
  END IF;

  v_profile := (SELECT public.current_profile_id());
  IF v_profile IS NULL THEN RAISE EXCEPTION 'Sesi tidak valid.'; END IF;

  SELECT full_name INTO v_qc_name FROM public.profiles WHERE id = v_profile;

  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Order tidak ditemukan.'; END IF;

  IF NOT COALESCE(public.can_access_branch(v_order.branch_id), false) THEN
    RAISE EXCEPTION 'Order ini berada di luar cabang Anda.';
  END IF;

  v_category     := public.detect_order_coating_category(p_order_id);
  v_needs_qc     := public.category_needs_qc(v_category);
  v_has_warranty := public.category_has_warranty(v_category);

  v_is_manager := COALESCE(public.has_permission('qc.review'), false)
               OR COALESCE(public.has_permission('order.manage_status'), false);

  IF p_status = 'in_progress'::public.order_status THEN
    IF v_order.status NOT IN ('queued','qc_review') THEN
      RAISE EXCEPTION 'Order hanya bisa dimulai dari status antre atau dikembalikan dari QC.';
    END IF;
    IF v_order.assigned_to IS NULL THEN
      RAISE EXCEPTION 'Order belum memiliki teknisi. Tetapkan tim terlebih dahulu.';
    END IF;

    PERFORM pg_catalog.set_config('app.trusted_order_write', 'on', true);
    UPDATE public.orders SET
      status     = 'in_progress',
      started_by = CASE WHEN v_order.status = 'queued' THEN v_profile ELSE started_by END,
      started_at = CASE WHEN v_order.status = 'queued' THEN now()     ELSE started_at END
    WHERE id = p_order_id;
    PERFORM pg_catalog.set_config('app.trusted_order_write', 'off', true);

    IF v_order.status = 'queued' THEN
      PERFORM public.consume_order_materials(p_order_id);
    ELSE
      INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
      VALUES (v_profile, 'order.qc_revision', 'order', p_order_id,
        jsonb_build_object('order_number', v_order.order_number,
                           'category', v_category, 'reason', 'QC gagal — revisi'));
    END IF;
    RETURN null;
  END IF;

  IF p_status = 'qc_review'::public.order_status THEN
    IF v_order.status <> 'in_progress' THEN
      RAISE EXCEPTION 'Hanya order yang sedang dikerjakan yang bisa masuk QC.';
    END IF;
    IF NOT v_needs_qc THEN
      RAISE EXCEPTION 'Paket "%" tidak memerlukan QC. Gunakan tombol Selesaikan.', v_order.service_package;
    END IF;

    PERFORM pg_catalog.set_config('app.trusted_order_write', 'on', true);
    UPDATE public.orders SET status = 'qc_review' WHERE id = p_order_id;
    PERFORM pg_catalog.set_config('app.trusted_order_write', 'off', true);

    INSERT INTO public.notifications (recipient_id, title, body, category, payload)
    SELECT p.id,
           'QC Review: ' || v_order.order_number,
           'Unit ' || COALESCE(v_order.license_plate, '-') || ' siap QC.',
           'order',
           jsonb_build_object('order_id', p_order_id, 'action', 'qc_review')
    FROM public.profiles p
    JOIN public.role_permissions rp
      ON rp.role = p.role AND rp.permission_key = 'qc.review' AND rp.enabled = true
    WHERE p.branch_id = v_order.branch_id
      AND p.is_active;
    RETURN null;
  END IF;

  IF p_status = 'completed'::public.order_status THEN
    IF v_needs_qc THEN
      IF v_order.status <> 'qc_review' THEN
        RAISE EXCEPTION 'Paket Coating "%" harus melewati QC sebelum bisa diselesaikan.', v_order.service_package;
      END IF;
      IF NOT COALESCE(public.has_permission('qc.review'), false) THEN
        RAISE EXCEPTION 'Peran Anda tidak berwenang menyetujui QC.';
      END IF;
    ELSE
      IF v_order.status NOT IN ('in_progress', 'qc_review') THEN
        RAISE EXCEPTION 'Paket "%" hanya bisa diselesaikan saat sedang dikerjakan.', v_order.service_package;
      END IF;

      v_in_team := EXISTS (
        SELECT 1 FROM public.order_team_members t
         WHERE t.order_id = p_order_id AND t.profile_id = v_profile
      );

      IF NOT v_in_team AND NOT v_is_manager THEN
        RAISE EXCEPTION 'Hanya anggota tim order atau pengelola order yang bisa menyelesaikan order ini.';
      END IF;
    END IF;

    v_started := now();
    v_start_date := (v_started AT TIME ZONE 'Asia/Jakarta')::date;

    IF v_order.payment_state = 'paid' THEN
      v_next_status := 'menunggu_diambil';
    ELSE
      v_next_status := 'menunggu_pembayaran';
    END IF;

    IF v_has_warranty THEN
      v_years := CASE WHEN v_category = 'coating_graphene' THEN 5 ELSE 4 END;
      v_tier := CASE
        WHEN v_category = 'coating_graphene' THEN 'graphene'
        WHEN v_category = 'coating_premium' THEN 'premium'
        ELSE 'light'
      END;
      v_end_date := (v_start_date + make_interval(years => v_years))::date;

      INSERT INTO public.warranties (
        order_id, warranty_code, start_date, end_date,
        package_tier, warranty_years,
        vehicle_year_color, vin, initial_odometer_km, application_areas, qc_by_name
      )
      VALUES (
        p_order_id, 'WRT-' || v_order.order_number, v_start_date, v_end_date,
        v_tier, v_years,
        v_order.vehicle_year_color, v_order.vin, v_order.initial_odometer_km, v_order.application_areas, v_qc_name
      )
      ON CONFLICT (order_id) DO UPDATE SET
        end_date = EXCLUDED.end_date,
        package_tier = EXCLUDED.package_tier,
        warranty_years = EXCLUDED.warranty_years,
        vehicle_year_color = COALESCE(EXCLUDED.vehicle_year_color, public.warranties.vehicle_year_color),
        vin = COALESCE(EXCLUDED.vin, public.warranties.vin),
        initial_odometer_km = COALESCE(EXCLUDED.initial_odometer_km, public.warranties.initial_odometer_km),
        application_areas = COALESCE(EXCLUDED.application_areas, public.warranties.application_areas),
        qc_by_name = COALESCE(EXCLUDED.qc_by_name, public.warranties.qc_by_name),
        updated_at = now()
      RETURNING warranty_code INTO v_warranty;

      IF v_warranty IS NULL THEN
        SELECT w.warranty_code INTO v_warranty FROM public.warranties w WHERE w.order_id = p_order_id;
      END IF;

      -- Trigger trg_warranties_maintenance_schedules akan memanggil generate_maintenance_schedules(p_order_id)
      PERFORM public.generate_maintenance_schedules(p_order_id);

      SELECT o.assigned_to INTO v_reviewer FROM public.orders o WHERE o.id = p_order_id;
      IF v_reviewer IS NOT NULL THEN
        INSERT INTO public.notifications (recipient_id, title, body, category, payload)
        VALUES (v_reviewer, 'QC selesai: ' || v_order.order_number,
          'Garansi diterbitkan: ' || COALESCE(v_warranty, '-'), 'order',
          jsonb_build_object('order_id', p_order_id, 'warranty_code', v_warranty));
      END IF;
    END IF;

    PERFORM pg_catalog.set_config('app.trusted_order_write', 'on', true);
    UPDATE public.orders SET
      status = v_next_status, completed_at = v_started, updated_at = now()
    WHERE id = p_order_id;
    PERFORM pg_catalog.set_config('app.trusted_order_write', 'off', true);

    INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
    VALUES (v_profile, 'order.completed', 'order', p_order_id,
      jsonb_build_object('order_number', v_order.order_number, 'category', v_category,
        'warranty', v_has_warranty, 'warranty_code', v_warranty, 'routed_to', v_next_status::text));

    RETURN v_warranty;
  END IF;

  RAISE EXCEPTION 'Transisi status % tidak didukung.', p_status;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.apply_order_status(uuid, public.order_status) TO authenticated;

-- -----------------------------------------------------------------------------
-- 6. Perbarui create_pos_order_with_hold: simpan Coating Passport & blokir
--    mode 'completed' (Sudah Selesai) khusus jika keranjang berisi Coating
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_pos_order_with_hold(
  p_license_plate       text,
  p_vehicle_model       text,
  p_vehicle_size        public.vehicle_size,
  p_customer_name       text,
  p_customer_phone      text,
  p_service_package     text,
  p_items               jsonb,
  p_payment_method      public.payment_method DEFAULT 'cash'::public.payment_method,
  p_payment_state       text DEFAULT 'paid'::text,
  p_start_work          boolean DEFAULT false,
  p_team_ids            uuid[] DEFAULT NULL::uuid[],
  p_work_mode           text DEFAULT NULL::text,
  p_tip_amount          numeric DEFAULT 0,
  p_tip_payment_method  public.payment_method DEFAULT NULL::public.payment_method,
  p_vehicle_year_color  text DEFAULT NULL::text,
  p_vin                 text DEFAULT NULL::text,
  p_initial_odometer_km integer DEFAULT NULL::integer,
  p_application_areas   text[] DEFAULT NULL::text[]
)
RETURNS public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_profile_id       uuid;
  v_role             public.user_role;
  v_branch_id        uuid;
  v_open_shift_id    uuid;
  v_is_cash_holder   boolean;
  v_order            public.orders%rowtype;
  v_total            numeric(12,2) := 0;
  v_qty              numeric(12,2);
  v_price            numeric(12,2);
  v_custom_price     numeric(12,2);
  v_final_price      numeric(12,2);
  v_service          public.services%rowtype;
  v_service_id       uuid;
  v_item_size_raw    text;
  v_item_size        public.vehicle_size;
  v_display_name     text;
  v_is_custom        boolean;
  v_custom_name      text;
  v_item_note        text;
  v_service_names    text[] := ARRAY[]::text[];
  v_all_names        text[] := ARRAY[]::text[];
  v_item             jsonb;
  v_state            public.order_payment_state;
  v_category         text;
  v_holds_cash       boolean;
  v_service_pkg      text;
  v_team             uuid[] := COALESCE(p_team_ids, ARRAY[]::uuid[]);
  v_discount_note    text;
  v_effective_method public.payment_method;
  v_work_mode        text;
  v_tip_amt          numeric(12,2);
  v_tip_method       public.payment_method;
  v_tip_bucket       text;
  v_has_coating      boolean := false;
  v_item_cat         text;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Order hanya bisa dibuat oleh pengguna yang sudah masuk.';
  END IF;

  v_profile_id := (SELECT public.current_profile_id());
  IF v_profile_id IS NULL THEN RAISE EXCEPTION 'Sesi tidak valid.'; END IF;

  SELECT p.role, p.branch_id INTO v_role, v_branch_id
  FROM public.profiles p WHERE p.id = v_profile_id;

  IF v_role IS NULL THEN RAISE EXCEPTION 'Peran akun tidak dikenali.'; END IF;
  IF NOT COALESCE(public.has_permission('pos.create'), false) THEN
    RAISE EXCEPTION 'Peran Anda tidak berwenang membuat order POS.';
  END IF;

  IF v_branch_id IS NULL THEN
    SELECT b.id INTO v_branch_id
      FROM public.branches b
     WHERE b.is_active = true
     ORDER BY b.created_at
     LIMIT 1;
  END IF;

  SELECT sh.id INTO v_open_shift_id
    FROM public.shift_handoffs sh
   WHERE sh.branch_id = v_branch_id
     AND sh.status = 'open'::public.shift_handoff_status
   ORDER BY sh.opened_at DESC
   LIMIT 1;

  IF v_open_shift_id IS NULL THEN
    IF NOT COALESCE(public.has_permission('pos.bypass_shift_lock'), false) THEN
      RAISE EXCEPTION 'Shift kasir belum dibuka di cabang ini. Buka kasir shift terlebih dahulu sebelum membuat order POS.';
    END IF;
  END IF;

  IF jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Rincian layanan POS tidak boleh kosong.';
  END IF;
  IF jsonb_array_length(p_items) > 40 THEN
    RAISE EXCEPTION 'Rincian layanan melebihi batas 40 baris.';
  END IF;
  IF lower(COALESCE(p_payment_state, 'paid')) NOT IN ('paid', 'unpaid', 'partial') THEN
    RAISE EXCEPTION 'Status pembayaran harus paid, unpaid, atau partial.';
  END IF;

  v_work_mode := lower(COALESCE(
    NULLIF(btrim(p_work_mode), ''),
    CASE WHEN COALESCE(p_start_work, false) THEN 'in_progress' ELSE 'queued' END
  ));
  IF v_work_mode NOT IN ('queued', 'in_progress', 'completed') THEN
    RAISE EXCEPTION 'Mode pengerjaan harus queued, in_progress, atau completed.';
  END IF;

  IF v_work_mode IN ('in_progress', 'completed') AND array_length(v_team, 1) IS NULL THEN
    RAISE EXCEPTION 'Pilih minimal satu teknisi untuk mencatat pengerjaan & statistik unit.';
  END IF;

  v_tip_amt := COALESCE(p_tip_amount, 0);
  IF v_tip_amt < 0 THEN
    RAISE EXCEPTION 'Nominal tip tidak boleh negatif.';
  END IF;

  v_state := lower(COALESCE(p_payment_state, 'paid'))::public.order_payment_state;

  IF v_state = 'unpaid'::public.order_payment_state THEN
    v_effective_method := NULL;
  ELSE
    v_effective_method := COALESCE(p_payment_method, 'cash'::public.payment_method);
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_service_id := NULLIF(v_item->>'service_id', '')::uuid;
    v_is_custom  := COALESCE((v_item->>'is_custom')::boolean, false) OR (v_service_id IS NULL);
    v_qty        := COALESCE((v_item->>'qty')::numeric, 1);

    IF v_qty <= 0 OR v_qty > 999 THEN
      RAISE EXCEPTION 'Jumlah tiap item harus di antara 1 dan 999.';
    END IF;

    IF v_is_custom THEN
      v_custom_name := NULLIF(btrim(COALESCE(v_item->>'name', '')), '');
      IF v_custom_name IS NULL THEN
        RAISE EXCEPTION 'Nama produk/add-on tambahan wajib diisi.';
      END IF;
      v_final_price := COALESCE((v_item->>'price')::numeric, -1);
      IF v_final_price < 0 THEN
        RAISE EXCEPTION 'Harga produk/add-on "%" tidak valid.', v_custom_name;
      END IF;
      v_total := v_total + round(v_final_price * v_qty, 2);
      v_all_names := v_all_names || left(v_custom_name, 120);
    ELSE
      SELECT s.* INTO v_service FROM public.services s WHERE s.id = v_service_id;
      IF NOT FOUND THEN RAISE EXCEPTION 'Layanan pada katalog tidak ditemukan.'; END IF;
      IF NOT COALESCE(v_service.is_active, false) THEN
        RAISE EXCEPTION 'Layanan % sedang tidak aktif.', v_service.name;
      END IF;

      v_item_cat := public.detect_service_category(v_service.name);
      IF public.category_needs_qc(v_item_cat) THEN
        v_has_coating := true;
      END IF;

      v_item_size_raw := NULLIF(btrim(COALESCE(v_item->>'vehicle_size', '')), '');
      v_item_size := COALESCE(v_item_size_raw::public.vehicle_size, p_vehicle_size);

      v_price := public.service_price_for_size(v_service, v_item_size);
      IF (v_price IS NULL OR v_price <= 0) AND v_item_size::text LIKE 'Motor %' THEN
        v_price := v_service.price_motor;
      END IF;
      IF v_price IS NULL OR v_price <= 0 THEN
        RAISE EXCEPTION 'Layanan % tidak tersedia untuk ukuran kendaraan %.', v_service.name, v_item_size::text;
      END IF;

      v_custom_price := NULLIF((v_item->>'custom_price')::numeric, 0);
      IF v_custom_price IS NOT NULL AND v_custom_price < 0 THEN
        RAISE EXCEPTION 'Harga custom tidak boleh negatif untuk layanan %.', v_service.name;
      END IF;

      v_final_price := COALESCE(v_custom_price, v_price);
      v_total := v_total + round(v_final_price * v_qty, 2);
      v_service_names := v_service_names || v_service.name;
      v_all_names := v_all_names || v_service.name;
    END IF;
  END LOOP;

  -- ATURAN RESMI: Order Coating wajib melewati QC sebelum selesai/garansi terbit
  IF v_has_coating AND v_work_mode = 'completed' THEN
    RAISE EXCEPTION 'Paket Coating wajib melewati tahapan QC Review sebelum selesai agar garansi resmi dapat diterbitkan. Pilih "Masuk Antrean" atau "Kerjakan Sekarang".';
  END IF;

  IF v_total < 0 THEN RAISE EXCEPTION 'Total transaksi tidak boleh negatif.'; END IF;

  v_is_cash_holder := (v_open_shift_id IS NOT NULL)
    AND (
      COALESCE(public.has_permission('cash.view_branch'), false)
      OR EXISTS (
        SELECT 1 FROM public.shift_handoffs sh
        WHERE sh.id = v_open_shift_id
          AND sh.opened_by = v_profile_id
      )
    );

  v_service_pkg := COALESCE(
    NULLIF(array_to_string(v_service_names, ', '), ''),
    NULLIF(array_to_string(v_all_names, ', '), ''),
    'Layanan POS'
  );
  v_category := CASE WHEN v_is_cash_holder THEN 'pos_order' ELSE 'employee_cash_hold' END;
  v_holds_cash := (NOT v_is_cash_holder) AND v_state = 'paid'::public.order_payment_state;

  INSERT INTO public.orders (
    license_plate, vehicle_model, vehicle_size,
    vehicle_year_color, vin, initial_odometer_km, application_areas,
    customer_name, customer_phone, service_package,
    total_price, payment_method, status, payment_state,
    paid_amount, paid_by, paid_at,
    cash_hold_profile_id, cash_hold_amount, cash_hold_payment_method,
    branch_id, shift_handoff_id
  ) VALUES (
    upper(nullif(btrim(coalesce(p_license_plate, '')), '')),
    nullif(btrim(coalesce(p_vehicle_model, '')), ''),
    p_vehicle_size,
    nullif(btrim(coalesce(p_vehicle_year_color, '')), ''),
    upper(nullif(btrim(coalesce(p_vin, '')), '')),
    p_initial_odometer_km,
    p_application_areas,
    nullif(btrim(coalesce(p_customer_name, '')), ''),
    nullif(btrim(coalesce(p_customer_phone, '')), ''),
    v_service_pkg,
    v_total,
    v_effective_method,
    'queued'::public.order_status,
    v_state,
    CASE WHEN v_state = 'paid'::public.order_payment_state THEN v_total ELSE 0 END,
    CASE WHEN v_state = 'paid'::public.order_payment_state THEN v_profile_id ELSE NULL END,
    CASE WHEN v_state = 'paid'::public.order_payment_state THEN now() ELSE NULL END,
    CASE WHEN v_holds_cash THEN v_profile_id END,
    CASE WHEN v_holds_cash THEN v_total END,
    CASE WHEN v_holds_cash THEN v_effective_method END,
    v_branch_id,
    v_open_shift_id
  ) RETURNING * INTO v_order;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_service_id    := NULLIF(v_item->>'service_id', '')::uuid;
    v_is_custom     := COALESCE((v_item->>'is_custom')::boolean, false) OR (v_service_id IS NULL);
    v_qty           := COALESCE((v_item->>'qty')::numeric, 1);
    v_discount_note := NULLIF(btrim(COALESCE(v_item->>'discount_note', '')), '');
    v_item_note     := NULLIF(btrim(COALESCE(v_item->>'note', '')), '');

    IF v_is_custom THEN
      v_custom_name := left(btrim(COALESCE(v_item->>'name', 'Add-on Produk')), 120);
      v_final_price := COALESCE((v_item->>'price')::numeric, 0);

      INSERT INTO public.order_items (
        order_id, service_id, item_name, price, quantity,
        custom_price, discount_note, item_type, item_note, vehicle_size
      ) VALUES (
        v_order.id, NULL, v_custom_name, v_final_price, v_qty,
        v_final_price, v_discount_note, 'custom_product', v_item_note, NULL
      );
    ELSE
      v_custom_price  := NULLIF((v_item->>'custom_price')::numeric, 0);
      v_item_size_raw := NULLIF(btrim(COALESCE(v_item->>'vehicle_size', '')), '');
      v_item_size     := COALESCE(v_item_size_raw::public.vehicle_size, p_vehicle_size);

      SELECT s.* INTO v_service FROM public.services s WHERE s.id = v_service_id;
      v_price := public.service_price_for_size(v_service, v_item_size);
      IF (v_price IS NULL OR v_price <= 0) AND v_item_size::text LIKE 'Motor %' THEN
        v_price := v_service.price_motor;
      END IF;
      v_final_price := COALESCE(v_custom_price, v_price);
      v_display_name := CASE
        WHEN v_item_size_raw IS NOT NULL THEN v_service.name || ' (' || v_item_size::text || ')'
        ELSE v_service.name
      END;

      INSERT INTO public.order_items (
        order_id, service_id, item_name, price, quantity,
        custom_price, discount_note, item_type, item_note, vehicle_size
      ) VALUES (
        v_order.id, v_service_id, v_display_name, v_final_price, v_qty,
        v_custom_price, v_discount_note, 'service', v_item_note, v_item_size
      );
    END IF;
  END LOOP;

  IF v_state = 'paid'::public.order_payment_state THEN
    INSERT INTO public.cash_flow (
      type, amount, category, description, payment_method, order_id, branch_id, created_by, shift_handoff_id
    ) VALUES (
      'in'::public.cash_flow_type,
      v_total,
      v_category,
      v_order.order_number || ' - ' || v_service_pkg || CASE WHEN v_is_cash_holder THEN '' ELSE ' (kas titipan karyawan)' END,
      v_effective_method,
      v_order.id,
      v_order.branch_id,
      v_profile_id,
      CASE WHEN v_is_cash_holder THEN v_open_shift_id ELSE NULL END
    );
  END IF;

  IF v_tip_amt > 0 THEN
    v_tip_method := COALESCE(p_tip_payment_method, v_effective_method, 'cash'::public.payment_method);
    v_tip_bucket := CASE
      WHEN v_tip_method IN ('qris'::public.payment_method, 'bank_transfer'::public.payment_method) THEN 'owner_wallet'
      WHEN v_is_cash_holder THEN 'branch_cash'
      ELSE 'employee_hold'
    END;

    INSERT INTO public.employee_tips (
      branch_id, order_id, shift_handoff_id, amount, payment_method, holder_bucket, notes, created_by
    ) VALUES (
      v_branch_id,
      v_order.id,
      CASE WHEN v_is_cash_holder THEN v_open_shift_id ELSE NULL END,
      v_tip_amt,
      v_tip_method,
      v_tip_bucket,
      'Tip order #' || v_order.order_number,
      v_profile_id
    );
  END IF;

  IF v_work_mode = 'in_progress' THEN
    PERFORM public.assert_order_team(v_order.branch_id, v_team);
    PERFORM public.assert_staff_available(v_order.id, v_team);
    INSERT INTO public.order_team_members (order_id, profile_id, is_lead)
    SELECT v_order.id, member, member = v_team[1] FROM unnest(v_team) AS member;
    PERFORM pg_catalog.set_config('app.trusted_order_write', 'on', true);
    UPDATE public.orders SET
      status = 'in_progress', assigned_to = v_team[1],
      started_by = v_profile_id, started_at = now()
    WHERE id = v_order.id RETURNING * INTO v_order;
    PERFORM pg_catalog.set_config('app.trusted_order_write', 'off', true);

  ELSIF v_work_mode = 'completed' THEN
    PERFORM public.assert_order_team(v_order.branch_id, v_team);
    INSERT INTO public.order_team_members (order_id, profile_id, is_lead)
    SELECT v_order.id, member, member = v_team[1] FROM unnest(v_team) AS member;
    PERFORM pg_catalog.set_config('app.trusted_order_write', 'on', true);
    UPDATE public.orders SET
      status = CASE
        WHEN v_state = 'paid'::public.order_payment_state THEN 'diserahkan'::public.order_status
        ELSE 'completed'::public.order_status
      END,
      assigned_to = v_team[1],
      started_by = v_profile_id,
      started_at = now(),
      completed_at = now()
    WHERE id = v_order.id RETURNING * INTO v_order;
    PERFORM pg_catalog.set_config('app.trusted_order_write', 'off', true);

  ELSIF array_length(v_team, 1) IS NOT NULL THEN
    PERFORM public.assert_order_team(v_order.branch_id, v_team);
    PERFORM public.assert_staff_available(v_order.id, v_team);
    INSERT INTO public.order_team_members (order_id, profile_id, is_lead)
    SELECT v_order.id, member, member = v_team[1] FROM unnest(v_team) AS member;
    PERFORM pg_catalog.set_config('app.trusted_order_write', 'on', true);
    UPDATE public.orders SET assigned_to = v_team[1] WHERE id = v_order.id RETURNING * INTO v_order;
    PERFORM pg_catalog.set_config('app.trusted_order_write', 'off', true);
  END IF;

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (v_profile_id, 'order.create', 'order', v_order.id,
    jsonb_build_object(
      'order_number', v_order.order_number,
      'tracking_token', v_order.tracking_token,
      'branch_id', v_order.branch_id,
      'shift_handoff_id', v_open_shift_id,
      'work_mode', v_work_mode,
      'total_price', v_total,
      'tip_amount', v_tip_amt,
      'payment_method', v_effective_method::text,
      'payment_state', v_state::text,
      'cash_hold', v_holds_cash,
      'items', p_items,
      'team', to_jsonb(v_team)
    )
  );

  RETURN v_order;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.create_pos_order_with_hold(
  text, text, public.vehicle_size, text, text, text, jsonb,
  public.payment_method, text, boolean, uuid[], text, numeric, public.payment_method,
  text, text, integer, text[]
) TO authenticated;

-- -----------------------------------------------------------------------------
-- 7. RPC Staff: update_order_coating_passport & confirm_maintenance_schedule
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_order_coating_passport(
  p_order_id            uuid,
  p_vehicle_year_color  text DEFAULT NULL,
  p_vin                 text DEFAULT NULL,
  p_initial_odometer_km integer DEFAULT NULL,
  p_application_areas   text[] DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_profile uuid;
  v_order   public.orders%rowtype;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Sesi tidak valid.';
  END IF;
  v_profile := public.current_profile_id();
  IF v_profile IS NULL THEN RAISE EXCEPTION 'Sesi tidak valid.'; END IF;

  IF NOT (
    COALESCE(public.has_permission('pos.create'), false)
    OR COALESCE(public.has_permission('order.manage_status'), false)
    OR COALESCE(public.has_permission('qc.review'), false)
    OR COALESCE(public.has_permission('warranty.manage'), false)
  ) THEN
    RAISE EXCEPTION 'Peran Anda tidak berwenang memperbarui data Coating Passport.';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Order tidak ditemukan.'; END IF;
  IF NOT public.can_access_branch(v_order.branch_id) THEN
    RAISE EXCEPTION 'Order berada di luar cabang Anda.';
  END IF;

  PERFORM pg_catalog.set_config('app.trusted_order_write', 'on', true);
  UPDATE public.orders SET
    vehicle_year_color  = NULLIF(btrim(coalesce(p_vehicle_year_color, '')), ''),
    vin                 = upper(NULLIF(btrim(coalesce(p_vin, '')), '')),
    initial_odometer_km = p_initial_odometer_km,
    application_areas   = p_application_areas,
    updated_at          = now()
  WHERE id = p_order_id;
  PERFORM pg_catalog.set_config('app.trusted_order_write', 'off', true);

  UPDATE public.warranties SET
    vehicle_year_color  = NULLIF(btrim(coalesce(p_vehicle_year_color, '')), ''),
    vin                 = upper(NULLIF(btrim(coalesce(p_vin, '')), '')),
    initial_odometer_km = p_initial_odometer_km,
    application_areas   = p_application_areas,
    updated_at          = now()
  WHERE order_id = p_order_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.update_order_coating_passport(uuid, text, text, integer, text[]) TO authenticated;

CREATE OR REPLACE FUNCTION public.confirm_maintenance_schedule(
  p_schedule_id           uuid,
  p_actual_date           date DEFAULT NULL,
  p_odometer_km           integer DEFAULT NULL,
  p_hydrophobic_status    text DEFAULT NULL,
  p_waterspot_status      text DEFAULT NULL,
  p_swirl_status          text DEFAULT NULL,
  p_contaminant_status    text DEFAULT NULL,
  p_checklist             jsonb DEFAULT '{}'::jsonb,
  p_maintenance_cost      numeric DEFAULT 0,
  p_warranty_status_after text DEFAULT 'Aktif',
  p_notes                 text DEFAULT NULL,
  p_qc_by_name            text DEFAULT NULL
)
RETURNS public.maintenance_schedules
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_profile uuid;
  v_qc_def  text;
  v_sched   public.maintenance_schedules%rowtype;
  v_status  text;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Sesi tidak valid.';
  END IF;
  v_profile := public.current_profile_id();
  IF v_profile IS NULL THEN RAISE EXCEPTION 'Sesi tidak valid.'; END IF;

  IF NOT (
    COALESCE(public.has_permission('warranty.manage'), false)
    OR COALESCE(public.has_permission('qc.review'), false)
    OR COALESCE(public.has_permission('order.manage_status'), false)
  ) THEN
    RAISE EXCEPTION 'Peran Anda tidak berwenang mengonfirmasi maintenance garansi.';
  END IF;

  SELECT full_name INTO v_qc_def FROM public.profiles WHERE id = v_profile;

  SELECT * INTO v_sched FROM public.maintenance_schedules WHERE id = p_schedule_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Jadwal maintenance tidak ditemukan.'; END IF;

  IF NOT public.can_access_branch(v_sched.branch_id) THEN
    RAISE EXCEPTION 'Jadwal maintenance berada di luar cabang Anda.';
  END IF;

  v_status := 'completed';

  UPDATE public.maintenance_schedules SET
    status                = v_status,
    actual_date           = COALESCE(p_actual_date, (now() AT TIME ZONE 'Asia/Jakarta')::date),
    odometer_km           = p_odometer_km,
    hydrophobic_status    = NULLIF(btrim(coalesce(p_hydrophobic_status, '')), ''),
    waterspot_status      = NULLIF(btrim(coalesce(p_waterspot_status, '')), ''),
    swirl_status          = NULLIF(btrim(coalesce(p_swirl_status, '')), ''),
    contaminant_status    = NULLIF(btrim(coalesce(p_contaminant_status, '')), ''),
    checklist             = COALESCE(p_checklist, '{}'::jsonb),
    maintenance_cost      = GREATEST(0, COALESCE(p_maintenance_cost, 0)),
    warranty_status_after = COALESCE(NULLIF(btrim(p_warranty_status_after), ''), 'Aktif'),
    notes                 = COALESCE(NULLIF(btrim(coalesce(p_notes, '')), ''), notes),
    qc_by_name            = COALESCE(NULLIF(btrim(coalesce(p_qc_by_name, '')), ''), v_qc_def),
    updated_at            = now()
  WHERE id = p_schedule_id
  RETURNING * INTO v_sched;

  IF v_sched.warranty_id IS NOT NULL AND lower(COALESCE(p_warranty_status_after, '')) IN ('selesai', 'hangus', 'expired') THEN
    UPDATE public.warranties
    SET status = 'expired'::public.warranty_status,
        updated_at = now()
    WHERE id = v_sched.warranty_id;
  END IF;

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    v_profile, 'maintenance.confirmed', 'maintenance_schedules', p_schedule_id,
    jsonb_build_object(
      'cycle_number', v_sched.cycle_number,
      'schedule_type', v_sched.schedule_type,
      'actual_date', v_sched.actual_date,
      'warranty_status_after', v_sched.warranty_status_after
    )
  );

  RETURN v_sched;
END;
$$;

GRANT EXECUTE ON FUNCTION public.confirm_maintenance_schedule(
  uuid, date, integer, text, text, text, text, jsonb, numeric, text, text, text
) TO authenticated;

-- -----------------------------------------------------------------------------
-- 8. RPC Publik Read-Only #1: get_order_tracking(p_token text)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_order_tracking(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_q          text := upper(btrim(coalesce(p_token, '')));
  v_order      public.orders%rowtype;
  v_branch     text;
  v_cat        text;
  v_is_coating boolean;
  v_has_proc   boolean;
  v_stage      integer;
  v_stage_lbl  text;
  v_veh_type   text;
  v_result     jsonb;
BEGIN
  IF v_q = '' THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_order
    FROM public.orders o
   WHERE upper(btrim(o.tracking_token)) = v_q
      OR upper(btrim(o.order_number)) = v_q
   ORDER BY o.created_at DESC
   LIMIT 1;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT b.branch_name INTO v_branch FROM public.branches b WHERE b.id = v_order.branch_id;
  v_cat := public.detect_order_coating_category(v_order.id);
  v_is_coating := public.category_needs_qc(v_cat);

  SELECT EXISTS (
    SELECT 1 FROM public.order_inspections i
    WHERE i.order_id = v_order.id AND i.phase = 'process'
  ) INTO v_has_proc;

  IF v_order.status = 'cancelled'::public.order_status THEN
    v_stage := 0;
    v_stage_lbl := 'Dibatalkan';
  ELSIF v_order.status = 'queued'::public.order_status THEN
    v_stage := 1;
    v_stage_lbl := 'Antrean';
  ELSIF v_order.status = 'in_progress'::public.order_status AND NOT v_has_proc THEN
    v_stage := 2;
    v_stage_lbl := 'Persiapan Cat';
  ELSIF v_order.status = 'in_progress'::public.order_status AND v_has_proc THEN
    v_stage := 3;
    v_stage_lbl := 'Proses Coating';
  ELSIF v_order.status = 'qc_review'::public.order_status THEN
    v_stage := 4;
    v_stage_lbl := 'Curing & QC';
  ELSE
    v_stage := 5;
    v_stage_lbl := 'Selesai / Siap Diambil';
  END IF;

  v_veh_type := CASE
    WHEN COALESCE(v_order.vehicle_type, '') <> '' THEN lower(v_order.vehicle_type)
    WHEN v_order.vehicle_size::text LIKE 'Motor %' THEN 'motor'
    ELSE 'mobil'
  END;

  v_result := jsonb_build_object(
    'order', jsonb_build_object(
      'order_number',         v_order.order_number,
      'tracking_token',       v_order.tracking_token,
      'status',               v_order.status,
      'payment_state',        v_order.payment_state,
      'customer_name_masked', public.mask_public_name(v_order.customer_name),
      'license_plate',        v_order.license_plate,
      'vehicle_model',        v_order.vehicle_model,
      'vehicle_size',         v_order.vehicle_size,
      'vehicle_type',         v_veh_type,
      'vehicle_year_color',   v_order.vehicle_year_color,
      'service_package',      v_order.service_package,
      'is_coating',           v_is_coating,
      'tracking_stage',       v_stage,
      'tracking_stage_label', v_stage_lbl,
      'branch_name',          COALESCE(v_branch, 'RB AUTOLUXE'),
      'created_at',           v_order.created_at,
      'started_at',           v_order.started_at,
      'updated_at',           v_order.updated_at,
      'completed_at',         v_order.completed_at,
      'cancellation_reason',  v_order.cancellation_reason
    ),
    'inspections', COALESCE((
      SELECT jsonb_agg(
               jsonb_build_object(
                 'phase',      i.phase,
                 'photo_url',  CASE
                                 WHEN i.photo_url LIKE 'http%' THEN i.photo_url
                                 ELSE 'https://qidtfssldidzvehssevk.supabase.co/storage/v1/object/public/order-inspections/' || ltrim(i.photo_url, '/')
                               END,
                 'notes',      i.notes,
                 'created_at', i.created_at
               )
               ORDER BY i.created_at
             )
        FROM public.order_inspections i
       WHERE i.order_id = v_order.id
    ), '[]'::jsonb),
    'warranty', (
      SELECT jsonb_build_object(
               'warranty_code',     w.warranty_code,
               'package_tier',      w.package_tier,
               'warranty_years',    w.warranty_years,
               'start_date',        w.start_date,
               'end_date',          w.end_date,
               'status',            w.status,
               'application_areas', COALESCE(w.application_areas, ARRAY[]::text[]),
               'qc_by_name',        w.qc_by_name
             )
        FROM public.warranties w
       WHERE w.order_id = v_order.id
       ORDER BY w.created_at DESC
       LIMIT 1
    ),
    'claims', COALESCE((
      SELECT jsonb_agg(
               jsonb_build_object(
                 'claim_date',          c.claim_date,
                 'problem_description', c.problem_description,
                 'status',              c.status,
                 'resolution_note',     c.resolution_note,
                 'proof_photo_url',     c.proof_photo_url
               )
               ORDER BY c.claim_date
             )
        FROM public.warranty_claims c
       WHERE c.order_id = v_order.id
    ), '[]'::jsonb)
  );

  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_order_tracking(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_order_tracking(text) TO anon, authenticated;

-- -----------------------------------------------------------------------------
-- 9. RPC Publik Read-Only #2: get_public_warranty(p_query text)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_public_warranty(p_query text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_q        text := upper(btrim(coalesce(p_query, '')));
  v_q_plate  text := regexp_replace(upper(btrim(coalesce(p_query, ''))), '[^A-Z0-9]', '', 'g');
  v_w        public.warranties%rowtype;
  v_o        public.orders%rowtype;
  v_branch   text;
  v_veh_type text;
  v_today    date := (now() AT TIME ZONE 'Asia/Jakarta')::date;
  v_cat      text;
  v_years    smallint;
  v_tier     text;
BEGIN
  IF v_q = '' THEN
    RETURN NULL;
  END IF;

  SELECT w.*
    INTO v_w
    FROM public.warranties w
    JOIN public.orders o ON o.id = w.order_id
   WHERE upper(btrim(w.warranty_code)) = v_q
      OR upper(btrim(o.tracking_token)) = v_q
      OR upper(btrim(o.order_number)) = v_q
      OR (v_q_plate <> '' AND regexp_replace(upper(coalesce(o.license_plate, '')), '[^A-Z0-9]', '', 'g') = v_q_plate)
   ORDER BY (w.status = 'active'::public.warranty_status) DESC, w.created_at DESC
   LIMIT 1;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_o FROM public.orders WHERE id = v_w.order_id;
  SELECT b.branch_name INTO v_branch FROM public.branches b WHERE b.id = v_o.branch_id;

  v_cat := public.detect_order_coating_category(v_o.id);
  v_years := COALESCE(v_w.warranty_years, CASE WHEN v_cat = 'coating_graphene' THEN 5 ELSE 4 END);
  v_tier := COALESCE(v_w.package_tier, CASE
    WHEN v_cat = 'coating_graphene' THEN 'graphene'
    WHEN v_cat = 'coating_premium' THEN 'premium'
    ELSE 'light'
  END);

  v_veh_type := CASE
    WHEN COALESCE(v_o.vehicle_type, '') <> '' THEN lower(v_o.vehicle_type)
    WHEN v_o.vehicle_size::text LIKE 'Motor %' THEN 'motor'
    ELSE 'mobil'
  END;

  RETURN jsonb_build_object(
    'warranty', jsonb_build_object(
      'warranty_code',        v_w.warranty_code,
      'order_number',         v_o.order_number,
      'tracking_token',       v_o.tracking_token,
      'package_tier',         v_tier,
      'service_package',      v_o.service_package,
      'warranty_years',       v_years,
      'start_date',           v_w.start_date,
      'end_date',             v_w.end_date,
      'status',               v_w.status,
      'customer_name_masked', public.mask_public_name(v_o.customer_name),
      'license_plate',        v_o.license_plate,
      'vehicle_model',        v_o.vehicle_model,
      'vehicle_size',         v_o.vehicle_size,
      'vehicle_type',         v_veh_type,
      'vehicle_year_color',   COALESCE(v_w.vehicle_year_color, v_o.vehicle_year_color),
      'vin',                  COALESCE(v_w.vin, v_o.vin),
      'initial_odometer_km',  COALESCE(v_w.initial_odometer_km, v_o.initial_odometer_km),
      'application_areas',    COALESCE(v_w.application_areas, v_o.application_areas, ARRAY[]::text[]),
      'qc_by_name',           v_w.qc_by_name,
      'branch_name',          COALESCE(v_branch, 'RB AUTOLUXE')
    ),
    'inspections', COALESCE((
      SELECT jsonb_agg(
               jsonb_build_object(
                 'phase',      i.phase,
                 'photo_url',  CASE
                                 WHEN i.photo_url LIKE 'http%' THEN i.photo_url
                                 ELSE 'https://qidtfssldidzvehssevk.supabase.co/storage/v1/object/public/order-inspections/' || ltrim(i.photo_url, '/')
                               END,
                 'notes',      i.notes,
                 'created_at', i.created_at
               )
               ORDER BY i.created_at
             )
        FROM public.order_inspections i
       WHERE i.order_id = v_o.id
    ), '[]'::jsonb),
    'schedules', COALESCE((
      SELECT jsonb_agg(
               jsonb_build_object(
                 'id',                    ms.id,
                 'cycle_number',          ms.cycle_number,
                 'schedule_type',         ms.schedule_type,
                 'due_date',              ms.due_date,
                 'grace_until',           COALESCE(ms.grace_until, (ms.due_date + interval '14 days')::date),
                 'actual_date',           ms.actual_date,
                 'odometer_km',           ms.odometer_km,
                 'status',                ms.status,
                 'computed_status',       CASE
                                            WHEN ms.status = 'completed' THEN 'completed'
                                            WHEN ms.status = 'missed' THEN 'missed'
                                            WHEN v_today > COALESCE(ms.grace_until, (ms.due_date + interval '14 days')::date) THEN 'overdue'
                                            WHEN v_today >= ms.due_date THEN 'grace_period'
                                            WHEN v_today >= (ms.due_date - interval '14 days')::date THEN 'due_soon'
                                            ELSE 'scheduled'
                                          END,
                 'hydrophobic_status',    ms.hydrophobic_status,
                 'waterspot_status',      ms.waterspot_status,
                 'swirl_status',          ms.swirl_status,
                 'contaminant_status',    ms.contaminant_status,
                 'checklist',             COALESCE(ms.checklist, '{}'::jsonb),
                 'notes',                 ms.notes,
                 'warranty_status_after', ms.warranty_status_after,
                 'qc_by_name',            ms.qc_by_name
               )
               ORDER BY COALESCE(ms.cycle_number, 99), ms.due_date
             )
        FROM public.maintenance_schedules ms
       WHERE ms.order_id = v_o.id
    ), '[]'::jsonb),
    'claims', COALESCE((
      SELECT jsonb_agg(
               jsonb_build_object(
                 'claim_date',          c.claim_date,
                 'problem_description', c.problem_description,
                 'status',              c.status,
                 'resolution_note',     c.resolution_note,
                 'proof_photo_url',     c.proof_photo_url
               )
               ORDER BY c.claim_date
             )
        FROM public.warranty_claims c
       WHERE c.order_id = v_o.id
    ), '[]'::jsonb)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.get_public_warranty(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_warranty(text) TO anon, authenticated;
