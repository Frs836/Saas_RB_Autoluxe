-- =============================================================================
-- 0173_custom_workflow_order_edit_and_payment_fix.sql
-- 1. Custom Step-by-Step Workflow per Jasa + Penanda Add-on (addon_no_step)
-- 2. Keterangan / Catatan Order (order_notes)
-- 3. Edit Data Order (update_order_details) & Penyempurnaan update_order_items
-- 4. Koreksi Metode Pembayaran per Transaksi (p_order_payment_id)
-- 5. Sinkronisasi get_order_tracking dengan langkah kerja dinamis
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Tambah kolom workflow pada services & orders (AMAN / ADDITIVE)
-- -----------------------------------------------------------------------------
ALTER TABLE public.services
  ADD COLUMN IF NOT EXISTS workflow_role text NOT NULL DEFAULT 'main_workflow',
  ADD COLUMN IF NOT EXISTS workflow_steps jsonb NOT NULL DEFAULT '[]'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.services'::regclass
      AND conname = 'services_workflow_role_check'
  ) THEN
    ALTER TABLE public.services
      ADD CONSTRAINT services_workflow_role_check
      CHECK (workflow_role IN ('main_workflow', 'addon_no_step'));
  END IF;
END $$;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS order_notes text NULL,
  ADD COLUMN IF NOT EXISTS workflow_steps jsonb NULL,
  ADD COLUMN IF NOT EXISTS current_step_index integer NOT NULL DEFAULT 0;

-- Backfill preset workflow_steps hanya pada services yang belum punya workflow_steps
UPDATE public.services s
SET
  workflow_role = CASE
    WHEN COALESCE(s.is_addon, false) = true
      OR lower(s.name) LIKE '%fogging%'
      THEN 'addon_no_step'
    ELSE 'main_workflow'
  END,
  workflow_steps = CASE
    WHEN COALESCE(s.is_addon, false) = true
      OR lower(s.name) LIKE '%fogging%'
      THEN '[]'::jsonb
    WHEN public.category_needs_qc(public.detect_service_category(s.name))
      THEN '[
        {"id":"queued","label":"Antri","phase":"queued"},
        {"id":"prep","label":"Persiapan Cat","phase":"in_progress"},
        {"id":"coating","label":"Coating","phase":"in_progress"},
        {"id":"curing","label":"Curing","phase":"in_progress"},
        {"id":"qc","label":"QC Review","phase":"qc_review"},
        {"id":"done","label":"Selesai","phase":"completed"},
        {"id":"pickup","label":"Siap Diambil","phase":"menunggu_diambil"}
      ]'::jsonb
    ELSE '[
      {"id":"queued","label":"Antri","phase":"queued"},
      {"id":"wash","label":"Pencucian","phase":"in_progress"},
      {"id":"dry","label":"Pengeringan","phase":"in_progress"},
      {"id":"done","label":"Selesai","phase":"completed"},
      {"id":"pickup","label":"Siap Diambil","phase":"menunggu_diambil"}
    ]'::jsonb
  END
WHERE s.workflow_steps = '[]'::jsonb;

-- -----------------------------------------------------------------------------
-- 2. Helper resolusi workflow_steps dari items order
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.resolve_order_workflow_steps(p_items jsonb)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path TO ''
AS $function$
DECLARE
  v_item         jsonb;
  v_service_id   uuid;
  v_svc          public.services%rowtype;
  v_best_steps   jsonb := NULL;
  v_best_prio    integer := 0;
  v_prio         integer;
  v_has_coating  boolean := false;
BEGIN
  IF jsonb_typeof(p_items) = 'array' THEN
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
      v_service_id := NULLIF(v_item->>'service_id', '')::uuid;
      IF v_service_id IS NULL THEN
        CONTINUE;
      END IF;

      SELECT * INTO v_svc FROM public.services WHERE id = v_service_id;
      IF NOT FOUND THEN
        CONTINUE;
      END IF;

      IF public.category_needs_qc(public.detect_service_category(v_svc.name)) THEN
        v_has_coating := true;
      END IF;

      IF v_svc.workflow_role = 'addon_no_step' THEN
        CONTINUE;
      END IF;

      IF jsonb_typeof(v_svc.workflow_steps) = 'array' AND jsonb_array_length(v_svc.workflow_steps) > 0 THEN
        v_prio := CASE
          WHEN public.category_needs_qc(public.detect_service_category(v_svc.name)) THEN 3
          WHEN lower(COALESCE(v_svc.category::text, '')) IN ('coating', 'detailing') THEN 2
          ELSE 1
        END;
        IF v_prio > v_best_prio THEN
          v_best_prio := v_prio;
          v_best_steps := v_svc.workflow_steps;
        END IF;
      END IF;
    END LOOP;
  END IF;

  IF v_best_steps IS NOT NULL THEN
    RETURN v_best_steps;
  END IF;

  IF v_has_coating THEN
    RETURN '[
      {"id":"queued","label":"Antri","phase":"queued"},
      {"id":"prep","label":"Persiapan Cat","phase":"in_progress"},
      {"id":"coating","label":"Coating","phase":"in_progress"},
      {"id":"curing","label":"Curing","phase":"in_progress"},
      {"id":"qc","label":"QC Review","phase":"qc_review"},
      {"id":"done","label":"Selesai","phase":"completed"},
      {"id":"pickup","label":"Siap Diambil","phase":"menunggu_diambil"}
    ]'::jsonb;
  END IF;

  RETURN '[
    {"id":"queued","label":"Antri","phase":"queued"},
    {"id":"wash","label":"Pencucian","phase":"in_progress"},
    {"id":"dry","label":"Pengeringan","phase":"in_progress"},
    {"id":"done","label":"Selesai","phase":"completed"},
    {"id":"pickup","label":"Siap Diambil","phase":"menunggu_diambil"}
  ]'::jsonb;
END;
$function$;

-- -----------------------------------------------------------------------------
-- 3. RPC Pengaturan Workflow Jasa (services.manage)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_service_workflow(
  p_service_id    uuid,
  p_workflow_role text,
  p_workflow_steps jsonb
)
RETURNS public.services
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_profile_id uuid;
  v_service    public.services%rowtype;
  v_role       text := COALESCE(NULLIF(btrim(p_workflow_role), ''), 'main_workflow');
  v_steps      jsonb := COALESCE(p_workflow_steps, '[]'::jsonb);
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Autentikasi diperlukan.';
  END IF;
  v_profile_id := public.current_profile_id();
  IF v_profile_id IS NULL THEN
    RAISE EXCEPTION 'Sesi tidak valid.';
  END IF;
  IF NOT COALESCE(public.has_permission('services.manage'), false) THEN
    RAISE EXCEPTION 'Peran Anda tidak berwenang mengatur workflow jasa.';
  END IF;

  IF v_role NOT IN ('main_workflow', 'addon_no_step') THEN
    RAISE EXCEPTION 'Tipe workflow harus main_workflow atau addon_no_step.';
  END IF;

  IF v_role = 'addon_no_step' THEN
    v_steps := '[]'::jsonb;
  ELSIF jsonb_typeof(v_steps) <> 'array' OR jsonb_array_length(v_steps) = 0 THEN
    RAISE EXCEPTION 'Jasa utama wajib memiliki minimal 1 langkah pengerjaan.';
  END IF;

  UPDATE public.services
     SET workflow_role  = v_role,
         workflow_steps = v_steps,
         updated_at     = now()
   WHERE id = p_service_id
   RETURNING * INTO v_service;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Layanan tidak ditemukan.';
  END IF;

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    v_profile_id,
    'service.workflow_updated',
    'services',
    p_service_id,
    jsonb_build_object(
      'service_name', v_service.name,
      'workflow_role', v_role,
      'workflow_steps', v_steps
    )
  );

  RETURN v_service;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.update_service_workflow(uuid, text, jsonb) TO authenticated;

-- -----------------------------------------------------------------------------
-- 4. RPC Majukan Step Pengerjaan Dinamis (advance_order_workflow_step)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.advance_order_workflow_step(
  p_order_id     uuid,
  p_target_index integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_profile_id   uuid;
  v_order        public.orders%rowtype;
  v_steps        jsonb;
  v_len          integer;
  v_cur_idx      integer;
  v_tgt_idx      integer;
  v_tgt_step     jsonb;
  v_tgt_phase    text;
  v_tgt_label    text;
  v_warranty     text := NULL;
  v_updated      public.orders%rowtype;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Autentikasi diperlukan.';
  END IF;
  v_profile_id := public.current_profile_id();
  IF v_profile_id IS NULL THEN
    RAISE EXCEPTION 'Sesi tidak valid.';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order tidak ditemukan.';
  END IF;
  IF NOT COALESCE(public.can_access_branch(v_order.branch_id), false) THEN
    RAISE EXCEPTION 'Order ini berada di luar cabang Anda.';
  END IF;

  v_steps := v_order.workflow_steps;
  IF v_steps IS NULL OR jsonb_typeof(v_steps) <> 'array' OR jsonb_array_length(v_steps) = 0 THEN
    SELECT public.resolve_order_workflow_steps(
      COALESCE(
        (SELECT jsonb_agg(jsonb_build_object('service_id', oi.service_id)) FROM public.order_items oi WHERE oi.order_id = p_order_id),
        '[]'::jsonb
      )
    ) INTO v_steps;
  END IF;

  v_len := jsonb_array_length(v_steps);
  v_cur_idx := GREATEST(0, LEAST(COALESCE(v_order.current_step_index, 0), v_len - 1));
  v_tgt_idx := COALESCE(p_target_index, v_cur_idx + 1);

  IF v_tgt_idx < 0 OR v_tgt_idx >= v_len THEN
    RAISE EXCEPTION 'Langkah pengerjaan sudah berada di tahap akhir.';
  END IF;

  v_tgt_step  := v_steps->v_tgt_idx;
  v_tgt_phase := COALESCE(v_tgt_step->>'phase', 'in_progress');
  v_tgt_label := COALESCE(v_tgt_step->>'label', v_tgt_phase);

  -- Jika fase tetap sama (misal antar sub-step in_progress: Pencucian -> Pengeringan)
  IF v_tgt_phase = v_order.status::text THEN
    IF v_order.status = 'in_progress'::public.order_status THEN
      IF NOT (
        COALESCE(public.has_permission('order.manage_status'), false)
        OR EXISTS (
          SELECT 1 FROM public.order_team_members t
          WHERE t.order_id = p_order_id AND t.profile_id = v_profile_id
        )
      ) THEN
        RAISE EXCEPTION 'Hanya anggota tim atau pengelola order yang bisa memajukan tahap pengerjaan.';
      END IF;
    END IF;

    PERFORM pg_catalog.set_config('app.trusted_order_write', 'on', true);
    UPDATE public.orders
       SET workflow_steps     = v_steps,
           current_step_index = v_tgt_idx,
           updated_at         = now()
     WHERE id = p_order_id
     RETURNING * INTO v_updated;
    PERFORM pg_catalog.set_config('app.trusted_order_write', 'off', true);

    INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
    VALUES (
      v_profile_id,
      'order.step_advanced',
      'orders',
      p_order_id,
      jsonb_build_object(
        'order_number', v_order.order_number,
        'step_index', v_tgt_idx,
        'step_label', v_tgt_label,
        'phase', v_tgt_phase
      )
    );

    RETURN jsonb_build_object(
      'status', v_updated.status::text,
      'current_step_index', v_updated.current_step_index,
      'step_label', v_tgt_label,
      'warranty_code', NULL
    );
  END IF;

  -- Jika berpindah fase sistem, jalankan validasi penuh lewat apply_order_status
  v_warranty := public.apply_order_status(p_order_id, v_tgt_phase::public.order_status);

  PERFORM pg_catalog.set_config('app.trusted_order_write', 'on', true);
  UPDATE public.orders
     SET workflow_steps     = v_steps,
         current_step_index = v_tgt_idx,
         updated_at         = now()
   WHERE id = p_order_id
   RETURNING * INTO v_updated;
  PERFORM pg_catalog.set_config('app.trusted_order_write', 'off', true);

  RETURN jsonb_build_object(
    'status', v_updated.status::text,
    'current_step_index', v_updated.current_step_index,
    'step_label', v_tgt_label,
    'warranty_code', v_warranty
  );
END;
$function$;

GRANT EXECUTE ON FUNCTION public.advance_order_workflow_step(uuid, integer) TO authenticated;

-- -----------------------------------------------------------------------------
-- 5. RPC Edit Identitas & Keterangan Order (update_order_details)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_order_details(
  p_order_id       uuid,
  p_customer_name  text,
  p_customer_phone text,
  p_vehicle_model  text,
  p_license_plate  text,
  p_vehicle_size   public.vehicle_size,
  p_order_notes    text DEFAULT NULL,
  p_reprice_items  boolean DEFAULT false
)
RETURNS public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_profile_id uuid;
  v_order      public.orders%rowtype;
  v_item       public.order_items%rowtype;
  v_svc        public.services%rowtype;
  v_new_price  numeric(12,2);
  v_new_total  numeric(12,2) := 0;
  v_new_state  public.order_payment_state;
  v_new_status public.order_status;
  v_paid       numeric(12,2);
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Autentikasi diperlukan.';
  END IF;
  v_profile_id := public.current_profile_id();
  IF v_profile_id IS NULL THEN
    RAISE EXCEPTION 'Sesi tidak valid.';
  END IF;

  IF NOT (
    COALESCE(public.has_permission('pos.create'), false)
    OR COALESCE(public.has_permission('order.manage_status'), false)
    OR COALESCE(public.has_permission('cash.record_payment'), false)
  ) THEN
    RAISE EXCEPTION 'Peran Anda tidak berwenang mengubah data order.';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order tidak ditemukan.';
  END IF;

  IF NOT COALESCE(public.can_access_branch(v_order.branch_id), false) THEN
    RAISE EXCEPTION 'Order ini berada di luar cabang Anda.';
  END IF;

  IF v_order.status = 'cancelled'::public.order_status THEN
    RAISE EXCEPTION 'Order yang sudah dibatalkan tidak bisa diedit.';
  END IF;

  PERFORM pg_catalog.set_config('app.trusted_order_write', 'on', true);
  UPDATE public.orders
     SET customer_name  = NULLIF(btrim(COALESCE(p_customer_name, '')), ''),
         customer_phone = NULLIF(btrim(COALESCE(p_customer_phone, '')), ''),
         vehicle_model  = NULLIF(btrim(COALESCE(p_vehicle_model, '')), ''),
         license_plate  = upper(NULLIF(btrim(COALESCE(p_license_plate, '')), '')),
         vehicle_size   = COALESCE(p_vehicle_size, vehicle_size),
         order_notes    = NULLIF(btrim(COALESCE(p_order_notes, '')), ''),
         updated_at     = now()
   WHERE id = p_order_id
   RETURNING * INTO v_order;

  IF p_reprice_items AND v_order.status <> 'diserahkan'::public.order_status THEN
    FOR v_item IN SELECT * FROM public.order_items WHERE order_id = p_order_id LOOP
      IF v_item.service_id IS NOT NULL AND v_item.item_type = 'service' AND v_item.custom_price IS NULL THEN
        SELECT * INTO v_svc FROM public.services WHERE id = v_item.service_id;
        IF FOUND THEN
          v_new_price := public.service_price_for_size(v_svc, v_order.vehicle_size);
          IF (v_new_price IS NULL OR v_new_price <= 0) AND v_order.vehicle_size::text LIKE 'Motor %' THEN
            v_new_price := v_svc.price_motor;
          END IF;
          IF v_new_price IS NOT NULL AND v_new_price > 0 THEN
            UPDATE public.order_items
               SET price = v_new_price,
                   vehicle_size = v_order.vehicle_size
             WHERE id = v_item.id;
            v_new_total := v_new_total + round(v_new_price * v_item.quantity, 2);
            CONTINUE;
          END IF;
        END IF;
      END IF;
      v_new_total := v_new_total + round(v_item.price * v_item.quantity, 2);
    END LOOP;

    v_paid := COALESCE(v_order.paid_amount, 0);
    IF v_paid >= v_new_total THEN
      v_new_state := 'paid'::public.order_payment_state;
    ELSIF v_paid > 0 THEN
      v_new_state := 'partial'::public.order_payment_state;
    ELSE
      v_new_state := 'unpaid'::public.order_payment_state;
    END IF;

    v_new_status := v_order.status;
    IF v_order.status = 'menunggu_diambil'::public.order_status
       AND v_new_state IN ('unpaid'::public.order_payment_state, 'partial'::public.order_payment_state) THEN
      v_new_status := 'menunggu_pembayaran'::public.order_status;
    ELSIF v_order.status = 'menunggu_pembayaran'::public.order_status
       AND v_new_state = 'paid'::public.order_payment_state THEN
      v_new_status := 'menunggu_diambil'::public.order_status;
    END IF;

    UPDATE public.orders
       SET total_price   = v_new_total,
           payment_state = v_new_state,
           status        = v_new_status,
           updated_at    = now()
     WHERE id = p_order_id
     RETURNING * INTO v_order;
  END IF;
  PERFORM pg_catalog.set_config('app.trusted_order_write', 'off', true);

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    v_profile_id,
    'order.details_updated',
    'orders',
    p_order_id,
    jsonb_build_object(
      'order_number', v_order.order_number,
      'customer_name', v_order.customer_name,
      'license_plate', v_order.license_plate,
      'vehicle_model', v_order.vehicle_model,
      'vehicle_size', v_order.vehicle_size::text,
      'order_notes', v_order.order_notes,
      'reprice_items', p_reprice_items
    )
  );

  RETURN v_order;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.update_order_details(uuid, text, text, text, text, public.vehicle_size, text, boolean) TO authenticated;

-- -----------------------------------------------------------------------------
-- 6. Perbarui create_pos_order_with_hold (tambah p_order_notes + workflow_steps)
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
  p_application_areas   text[] DEFAULT NULL::text[],
  p_order_notes         text DEFAULT NULL::text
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
  v_wf_steps         jsonb;
  v_init_step_idx    integer := 0;
  v_i                integer;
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

  IF v_has_coating AND v_work_mode = 'completed' THEN
    RAISE EXCEPTION 'Paket Coating wajib melewati tahapan QC Review sebelum selesai agar garansi resmi dapat diterbitkan. Pilih "Masuk Antrean" atau "Kerjakan Sekarang".';
  END IF;

  IF v_total < 0 THEN RAISE EXCEPTION 'Total transaksi tidak boleh negatif.'; END IF;

  v_wf_steps := public.resolve_order_workflow_steps(p_items);
  IF v_work_mode = 'in_progress' THEN
    FOR v_i IN 0 .. jsonb_array_length(v_wf_steps) - 1 LOOP
      IF (v_wf_steps->v_i)->>'phase' = 'in_progress' THEN
        v_init_step_idx := v_i;
        EXIT;
      END IF;
    END LOOP;
  ELSIF v_work_mode = 'completed' THEN
    v_init_step_idx := jsonb_array_length(v_wf_steps) - 1;
    FOR v_i IN 0 .. jsonb_array_length(v_wf_steps) - 1 LOOP
      IF (v_wf_steps->v_i)->>'phase' IN ('completed', 'menunggu_diambil') THEN
        v_init_step_idx := v_i;
        IF (v_wf_steps->v_i)->>'phase' = 'completed' THEN EXIT; END IF;
      END IF;
    END LOOP;
  END IF;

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
    order_notes, workflow_steps, current_step_index,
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
    nullif(btrim(coalesce(p_order_notes, '')), ''),
    v_wf_steps,
    v_init_step_idx,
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
      'order_notes', v_order.order_notes,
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
  text, text, integer, text[], text
) TO authenticated;

-- -----------------------------------------------------------------------------
-- 7. Perbarui update_order_payment_method untuk koreksi per transaksi (p_order_payment_id)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_order_payment_method(
  p_order_id         uuid,
  p_new_method       public.payment_method,
  p_reason           text,
  p_order_payment_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_profile       uuid;
  v_order         public.orders%rowtype;
  v_pay           public.order_payments%rowtype;
  v_old_method    text;
  v_cf_id         uuid;
  v_cf_updated    integer := 0;
  v_latest_method public.payment_method;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Harus login untuk mengoreksi metode pembayaran.';
  END IF;

  IF NOT COALESCE((SELECT public.has_permission('cash.record_payment')), false)
     AND NOT COALESCE((SELECT public.has_permission('cash.shift_manage')), false) THEN
    RAISE EXCEPTION 'Peran Anda tidak berwenang mengubah metode pembayaran.';
  END IF;

  v_profile := public.current_profile_id();
  IF length(btrim(coalesce(p_reason, ''))) < 3 THEN
    RAISE EXCEPTION 'Alasan koreksi metode pembayaran wajib diisi.';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order tidak ditemukan.';
  END IF;

  IF NOT public.can_access_branch(v_order.branch_id) THEN
    RAISE EXCEPTION 'Order ini berada di luar cabang Anda.';
  END IF;

  IF v_order.status = 'cancelled' THEN
    RAISE EXCEPTION 'Order yang sudah dibatalkan tidak dapat diubah metode pembayarannya.';
  END IF;

  IF p_order_payment_id IS NOT NULL THEN
    SELECT * INTO v_pay
      FROM public.order_payments
     WHERE id = p_order_payment_id
       AND order_id = p_order_id
       FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Transaksi pembayaran tidak ditemukan pada order ini.';
    END IF;

    v_old_method := v_pay.payment_method::text;

    UPDATE public.order_payments
       SET payment_method = p_new_method
     WHERE id = v_pay.id;

    SELECT cf.id INTO v_cf_id
      FROM public.cash_flow cf
     WHERE cf.order_id = p_order_id
       AND cf.type = 'in'::public.cash_flow_type
       AND cf.amount = v_pay.amount
       AND cf.payment_method = v_pay.payment_method
     ORDER BY abs(extract(epoch FROM (cf.created_at - v_pay.created_at))) ASC
     LIMIT 1;

    IF v_cf_id IS NOT NULL THEN
      UPDATE public.cash_flow
         SET payment_method = p_new_method
       WHERE id = v_cf_id;
      v_cf_updated := 1;
    END IF;

    SELECT op.payment_method INTO v_latest_method
      FROM public.order_payments op
     WHERE op.order_id = p_order_id
     ORDER BY op.created_at DESC
     LIMIT 1;

    PERFORM pg_catalog.set_config('app.trusted_order_write', 'on', true);
    UPDATE public.orders
       SET payment_method = COALESCE(v_latest_method, p_new_method),
           cash_hold_payment_method = CASE WHEN cash_hold_profile_id IS NOT NULL THEN COALESCE(v_latest_method, p_new_method) ELSE cash_hold_payment_method END,
           updated_at = now()
     WHERE id = p_order_id;
    PERFORM pg_catalog.set_config('app.trusted_order_write', 'off', true);
  ELSE
    v_old_method := COALESCE(v_order.payment_method::text, '-');

    PERFORM pg_catalog.set_config('app.trusted_order_write', 'on', true);
    UPDATE public.orders
       SET payment_method = p_new_method,
           cash_hold_payment_method = CASE WHEN cash_hold_profile_id IS NOT NULL THEN p_new_method ELSE cash_hold_payment_method END,
           updated_at = now()
     WHERE id = p_order_id;
    PERFORM pg_catalog.set_config('app.trusted_order_write', 'off', true);

    UPDATE public.order_payments
       SET payment_method = p_new_method
     WHERE order_id = p_order_id;

    WITH updated_cf AS (
      UPDATE public.cash_flow
         SET payment_method = p_new_method
       WHERE order_id = p_order_id
         AND type = 'in'::public.cash_flow_type
      RETURNING id
    )
    SELECT count(*)::integer INTO v_cf_updated FROM updated_cf;
  END IF;

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    v_profile,
    'order.payment_method_corrected',
    'orders',
    p_order_id,
    jsonb_build_object(
      'order_number', v_order.order_number,
      'order_payment_id', p_order_payment_id,
      'from', v_old_method,
      'to', p_new_method::text,
      'reason', btrim(p_reason),
      'cash_flow_rows_updated', v_cf_updated
    )
  );

  RETURN jsonb_build_object(
    'old_method', v_old_method,
    'new_method', p_new_method::text,
    'order_payment_id', p_order_payment_id,
    'cash_flow_updated', v_cf_updated
  );
END;
$function$;

GRANT EXECUTE ON FUNCTION public.update_order_payment_method(uuid, public.payment_method, text, uuid) TO authenticated;

-- -----------------------------------------------------------------------------
-- 8. Perbarui get_order_tracking agar mengirim workflow_steps & step aktif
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
  v_steps      jsonb;
  v_step_idx   integer;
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

  v_steps := v_order.workflow_steps;
  IF v_steps IS NULL OR jsonb_typeof(v_steps) <> 'array' OR jsonb_array_length(v_steps) = 0 THEN
    SELECT public.resolve_order_workflow_steps(
      COALESCE(
        (SELECT jsonb_agg(jsonb_build_object('service_id', oi.service_id)) FROM public.order_items oi WHERE oi.order_id = v_order.id),
        '[]'::jsonb
      )
    ) INTO v_steps;
  END IF;

  v_step_idx := GREATEST(0, LEAST(COALESCE(v_order.current_step_index, 0), jsonb_array_length(v_steps) - 1));

  SELECT EXISTS (
    SELECT 1 FROM public.order_inspections i
    WHERE i.order_id = v_order.id AND i.phase = 'process'
  ) INTO v_has_proc;

  IF v_order.status = 'cancelled'::public.order_status THEN
    v_stage := 0;
    v_stage_lbl := 'Dibatalkan';
  ELSIF v_order.status = 'queued'::public.order_status THEN
    v_stage := 1;
    v_stage_lbl := COALESCE((v_steps->v_step_idx)->>'label', 'Antrean');
  ELSIF v_order.status = 'in_progress'::public.order_status AND NOT v_has_proc THEN
    v_stage := 2;
    v_stage_lbl := COALESCE((v_steps->v_step_idx)->>'label', 'Persiapan Cat');
  ELSIF v_order.status = 'in_progress'::public.order_status AND v_has_proc THEN
    v_stage := 3;
    v_stage_lbl := COALESCE((v_steps->v_step_idx)->>'label', 'Proses Coating');
  ELSIF v_order.status = 'qc_review'::public.order_status THEN
    v_stage := 4;
    v_stage_lbl := COALESCE((v_steps->v_step_idx)->>'label', 'Curing & QC');
  ELSE
    v_stage := 5;
    v_stage_lbl := COALESCE((v_steps->v_step_idx)->>'label', 'Selesai / Siap Diambil');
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
      'workflow_steps',       v_steps,
      'current_step_index',   v_step_idx,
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
                   WHEN i.photo_url ~ '^https?://' THEN i.photo_url
                   WHEN COALESCE(i.photo_url, '') <> '' THEN
                     'https://qidtfssldidzvehssevk.supabase.co/storage/v1/object/public/order-inspections/' || ltrim(i.photo_url, '/')
                   ELSE NULL
                 END,
                 'notes',      i.notes,
                 'created_at', i.created_at
               )
               ORDER BY i.created_at ASC
             )
        FROM public.order_inspections i
       WHERE i.order_id = v_order.id
    ), '[]'::jsonb),
    'warranty', (
      SELECT jsonb_build_object(
               'warranty_code',  w.warranty_code,
               'package_tier',   w.package_tier,
               'warranty_years', w.warranty_years,
               'start_date',     w.start_date,
               'end_date',       w.end_date,
               'status',         w.status
             )
        FROM public.warranties w
       WHERE w.order_id = v_order.id
       LIMIT 1
    )
  );

  RETURN v_result;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.get_order_tracking(text) TO anon, authenticated;
