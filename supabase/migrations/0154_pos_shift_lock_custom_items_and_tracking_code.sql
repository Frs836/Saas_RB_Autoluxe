-- ============================================================================
-- 0154_pos_shift_lock_custom_items_and_tracking_code.sql
-- Batch 2:
-- 1. order_items: tambah item_type ('service' | 'custom_product') & item_note
-- 2. Kode tracking format RBA-01987UY (urutan harian WIB + 3 digit + 2 huruf plat)
-- 3. guard_order_identity: izinkan trusted_order_write untuk edit item order
-- 4. Shift Lock wajib open di create_pos_order_with_hold & record_order_payment
-- 5. Dukung custom_product add-on di create_pos_order_with_hold
-- 6. RPC update_order_items untuk edit/tambah item pada order DP/Bayar Nanti
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Kolom item_type & item_note pada order_items
-- ----------------------------------------------------------------------------
ALTER TABLE public.order_items
  ADD COLUMN IF NOT EXISTS item_type text NOT NULL DEFAULT 'service',
  ADD COLUMN IF NOT EXISTS item_note text NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'order_items_item_type_check'
  ) THEN
    ALTER TABLE public.order_items
      ADD CONSTRAINT order_items_item_type_check
      CHECK (item_type IN ('service', 'custom_product'));
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2. Generator Kode Tracking RBA-01987UY
--    Format: RBA- + [2+ digit nomor urut harian cabang WIB]
--                 + [3 digit terakhir angka plat]
--                 + [2 huruf terakhir plat]
--    Bila bentrok (mobil sama order ulang dengan urutan sama di hari lain),
--    tambahkan suffix -2, -3, dst. agar selalu unik.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.generate_order_tracking_code(
  p_branch_id     uuid,
  p_license_plate text
)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_today_wib date;
  v_seq       integer;
  v_seq_str   text;
  v_plate_up  text;
  v_digits    text;
  v_letters   text;
  v_base      text;
  v_candidate text;
  v_suffix    integer := 2;
BEGIN
  v_today_wib := (now() AT TIME ZONE 'Asia/Jakarta')::date;

  SELECT COUNT(*) + 1
    INTO v_seq
    FROM public.orders o
   WHERE (p_branch_id IS NULL OR o.branch_id = p_branch_id)
     AND (o.created_at AT TIME ZONE 'Asia/Jakarta')::date = v_today_wib;

  v_seq_str := LPAD(GREATEST(v_seq, 1)::text, 2, '0');

  v_plate_up := upper(COALESCE(p_license_plate, ''));
  v_digits   := regexp_replace(v_plate_up, '[^0-9]', '', 'g');
  v_letters  := regexp_replace(v_plate_up, '[^A-Z]', '', 'g');

  IF length(v_digits) >= 3 THEN
    v_digits := right(v_digits, 3);
  ELSE
    v_digits := lpad(v_digits, 3, '0');
  END IF;

  IF length(v_letters) >= 2 THEN
    v_letters := right(v_letters, 2);
  ELSE
    v_letters := rpad(v_letters, 2, 'X');
  END IF;

  v_base := 'RBA-' || v_seq_str || v_digits || v_letters;
  v_candidate := v_base;

  WHILE EXISTS (
    SELECT 1 FROM public.orders o WHERE o.tracking_token = v_candidate
  ) LOOP
    v_candidate := v_base || '-' || v_suffix::text;
    v_suffix := v_suffix + 1;
  END LOOP;

  RETURN v_candidate;
END;
$function$;

REVOKE ALL ON FUNCTION public.generate_order_tracking_code(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.generate_order_tracking_code(uuid, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 3. guard_order_identity: gunakan generate_order_tracking_code saat INSERT
--    dan hormati app.trusted_order_write = 'on' saat UPDATE dari RPC aman
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_order_identity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_role  public.user_role := (SELECT public.current_user_role());
  v_allow text[] := array[
    'status', 'completed_at', 'cancellation_reason', 'updated_at',
    'payment_state', 'started_by', 'started_at'
  ];
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NULLIF(btrim(COALESCE(NEW.order_number, '')), '') IS NULL THEN
      NEW.order_number := public.next_order_number();
    END IF;

    IF (SELECT auth.uid()) IS NOT NULL THEN
      NEW.created_by := COALESCE(NEW.created_by, (SELECT public.current_profile_id()));
      NEW.branch_id  := COALESCE(
        NEW.branch_id,
        (SELECT p.branch_id FROM public.profiles p WHERE p.id = NEW.created_by)
      );
    END IF;

    IF NULLIF(btrim(COALESCE(NEW.tracking_token, '')), '') IS NULL THEN
      NEW.tracking_token := public.generate_order_tracking_code(NEW.branch_id, NEW.license_plate);
    END IF;

    RETURN NEW;
  END IF;

  IF (SELECT auth.uid()) IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.order_number IS DISTINCT FROM OLD.order_number
     OR NEW.tracking_token IS DISTINCT FROM OLD.tracking_token
     OR NEW.branch_id IS DISTINCT FROM OLD.branch_id THEN
    RAISE EXCEPTION
      'Kolom created_by, order_number, tracking_token, dan branch_id pada order tidak dapat diubah.';
  END IF;

  -- Izinkan RPC tepercaya (misal apply_order_status, record_order_payment, update_order_items)
  IF current_setting('app.trusted_order_write', true) = 'on' THEN
    RETURN NEW;
  END IF;

  IF v_role IS DISTINCT FROM 'maintainer'::public.user_role THEN
    IF (SELECT public.has_permission('order.manage_status')) THEN
      v_allow := v_allow || array['assigned_to'];
    END IF;

    IF NEW.started_by IS DISTINCT FROM OLD.started_by THEN
      IF NEW.started_by IS NULL
         OR NEW.started_by IS DISTINCT FROM (SELECT public.current_profile_id()) THEN
        RAISE EXCEPTION
          'Kolom started_by hanya dapat diisi dengan profil pemanggil.';
      END IF;
    END IF;

    IF (to_jsonb(NEW) - v_allow) IS DISTINCT FROM (to_jsonb(OLD) - v_allow) THEN
      RAISE EXCEPTION
        'Kolom order di luar daftar itu hanya dapat diubah oleh pengelola berwenang.';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

-- ----------------------------------------------------------------------------
-- 4. create_pos_order_with_hold:
--    - Wajib ada shift_handoffs berstatus 'open' di cabang aktif
--    - Dukung custom_product (is_custom = true / service_id NULL)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_pos_order_with_hold(
  p_license_plate   TEXT,
  p_vehicle_model   TEXT,
  p_vehicle_size    public.vehicle_size,
  p_customer_name   TEXT,
  p_customer_phone  TEXT,
  p_service_package TEXT,
  p_items           JSONB,
  p_payment_method  public.payment_method DEFAULT 'cash',
  p_payment_state   TEXT DEFAULT 'paid',
  p_start_work      BOOLEAN DEFAULT FALSE,
  p_team_ids        uuid[] DEFAULT NULL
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
  v_is_cash_holder   boolean;
  v_order            public.orders%rowtype;
  v_total            numeric(12,2) := 0;
  v_qty              numeric(12,2);
  v_price            numeric(12,2);
  v_custom_price     numeric(12,2);
  v_final_price      numeric(12,2);
  v_service          public.services%rowtype;
  v_service_id       uuid;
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

  -- Resolve cabang fallback jika profil super-admin tidak punya branch_id tetap
  IF v_branch_id IS NULL THEN
    SELECT b.id INTO v_branch_id
      FROM public.branches b
     WHERE b.is_active = true
     ORDER BY b.created_at
     LIMIT 1;
  END IF;

  -- WAJIB SHIFT KASIR TERBUKA di cabang ini sebelum bisa membuat order POS
  IF NOT EXISTS (
    SELECT 1
      FROM public.shift_handoffs sh
     WHERE sh.branch_id = v_branch_id
       AND sh.status = 'open'::public.shift_handoff_status
  ) THEN
    RAISE EXCEPTION 'Shift kasir belum dibuka di cabang ini. Buka kasir shift terlebih dahulu sebelum membuat order POS.';
  END IF;

  IF NULLIF(btrim(p_license_plate), '') IS NULL THEN
    RAISE EXCEPTION 'Plat nomor wajib diisi.';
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
  IF COALESCE(p_start_work, false) AND array_length(v_team, 1) IS NULL THEN
    RAISE EXCEPTION 'Pilih minimal satu teknisi sebelum memulai pengerjaan.';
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

      v_price := public.service_price_for_size(v_service, p_vehicle_size);
      IF (v_price IS NULL OR v_price <= 0) AND p_vehicle_size::text LIKE 'Motor %' THEN
        v_price := v_service.price_motor;
      END IF;
      IF v_price IS NULL OR v_price <= 0 THEN
        RAISE EXCEPTION 'Layanan % tidak tersedia untuk ukuran kendaraan ini.', v_service.name;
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

  IF v_total < 0 THEN RAISE EXCEPTION 'Total transaksi tidak boleh negatif.'; END IF;

  v_is_cash_holder := COALESCE(public.has_permission('cash.view_branch'), false)
    OR EXISTS (
      SELECT 1 FROM public.shift_handoffs sh
      WHERE sh.branch_id = v_branch_id
        AND sh.status = 'open'::public.shift_handoff_status
        AND sh.opened_by = v_profile_id
    );

  -- service_package mengutamakan layanan jasa agar logika QC & Garansi murni ikut jasa utama
  v_service_pkg := COALESCE(
    NULLIF(array_to_string(v_service_names, ', '), ''),
    NULLIF(array_to_string(v_all_names, ', '), ''),
    'Layanan POS'
  );
  v_category := CASE WHEN v_is_cash_holder THEN 'pos_order' ELSE 'employee_cash_hold' END;
  v_holds_cash := (NOT v_is_cash_holder) AND v_state = 'paid'::public.order_payment_state;

  INSERT INTO public.orders (
    license_plate, vehicle_model, vehicle_size,
    customer_name, customer_phone, service_package,
    total_price, payment_method, status, payment_state,
    paid_amount, paid_by, paid_at,
    cash_hold_profile_id, cash_hold_amount, cash_hold_payment_method,
    branch_id
  ) VALUES (
    upper(nullif(btrim(p_license_plate), '')),
    nullif(btrim(p_vehicle_model), ''),
    p_vehicle_size,
    nullif(btrim(p_customer_name), ''),
    nullif(btrim(p_customer_phone), ''),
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
    v_branch_id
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
        custom_price, discount_note, item_type, item_note
      ) VALUES (
        v_order.id, NULL, v_custom_name, v_final_price, v_qty,
        v_final_price, v_discount_note, 'custom_product', v_item_note
      );
    ELSE
      v_custom_price := NULLIF((v_item->>'custom_price')::numeric, 0);
      SELECT s.* INTO v_service FROM public.services s WHERE s.id = v_service_id;
      v_price := public.service_price_for_size(v_service, p_vehicle_size);
      IF (v_price IS NULL OR v_price <= 0) AND p_vehicle_size::text LIKE 'Motor %' THEN
        v_price := v_service.price_motor;
      END IF;
      v_final_price := COALESCE(v_custom_price, v_price);

      INSERT INTO public.order_items (
        order_id, service_id, item_name, price, quantity,
        custom_price, discount_note, item_type, item_note
      ) VALUES (
        v_order.id, v_service_id, v_service.name, v_final_price, v_qty,
        v_custom_price, v_discount_note, 'service', v_item_note
      );
    END IF;
  END LOOP;

  IF v_state = 'paid'::public.order_payment_state THEN
    INSERT INTO public.cash_flow (type, amount, category, description, payment_method, order_id, branch_id, created_by)
    VALUES (
      'in'::public.cash_flow_type,
      v_total,
      v_category,
      v_order.order_number || ' - ' || v_service_pkg || CASE WHEN v_is_cash_holder THEN '' ELSE ' (kas titipan karyawan)' END,
      v_effective_method,
      v_order.id,
      v_order.branch_id,
      v_profile_id
    );
  END IF;

  IF COALESCE(p_start_work, false) THEN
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
      'total_price', v_total,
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

-- ----------------------------------------------------------------------------
-- 5. record_order_payment: wajib ada shift terbuka di cabang order
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_order_payment(
  p_order_id       uuid,
  p_amount         numeric,
  p_payment_method public.payment_method,
  p_payment_type   text,
  p_note           text DEFAULT NULL
)
RETURNS public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id    uuid;
  v_profile_id uuid;
  v_role       text;
  v_order      public.orders%ROWTYPE;
  v_new_paid   numeric(12,2);
  v_new_state  public.order_payment_state;
  v_new_status public.order_status;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Hanya pengguna yang sudah masuk yang bisa mencatat pembayaran.';
  END IF;

  SELECT id, role::text INTO v_profile_id, v_role
  FROM public.profiles
  WHERE auth_id = v_user_id
  LIMIT 1;

  IF v_profile_id IS NULL THEN
    RAISE EXCEPTION 'Profil tidak ditemukan.';
  END IF;

  IF NOT COALESCE(public.has_permission('cash.record_payment'), false) THEN
    RAISE EXCEPTION 'Peran % tidak berwenang mencatat pembayaran.', v_role;
  END IF;

  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Jumlah pembayaran harus lebih dari 0.';
  END IF;

  IF p_payment_type NOT IN ('dp', 'pelunasan', 'full') THEN
    RAISE EXCEPTION 'Tipe pembayaran tidak valid: gunakan dp, pelunasan, atau full.';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order tidak ditemukan.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.shift_handoffs sh
     WHERE sh.branch_id = v_order.branch_id
       AND sh.status = 'open'::public.shift_handoff_status
  ) THEN
    RAISE EXCEPTION 'Shift kasir cabang ini belum dibuka. Buka kasir shift terlebih dahulu sebelum menerima pembayaran.';
  END IF;

  IF v_order.status IN ('cancelled'::public.order_status, 'diserahkan'::public.order_status) THEN
    RAISE EXCEPTION 'Tidak bisa mencatat pembayaran untuk order berstatus %.', v_order.status;
  END IF;

  IF v_order.payment_state = 'paid'::public.order_payment_state THEN
    RAISE EXCEPTION 'Order ini sudah lunas.';
  END IF;

  v_new_paid := COALESCE(v_order.paid_amount, 0) + p_amount;

  IF v_new_paid >= v_order.total_price THEN
    v_new_state  := 'paid'::public.order_payment_state;
    v_new_status := CASE
      WHEN v_order.status = 'menunggu_pembayaran'::public.order_status
      THEN 'menunggu_diambil'::public.order_status
      ELSE v_order.status
    END;
  ELSE
    v_new_state  := 'partial'::public.order_payment_state;
    v_new_status := v_order.status;
  END IF;

  INSERT INTO public.order_payments (order_id, amount, payment_method, payment_type, recorded_by, note)
  VALUES (p_order_id, p_amount, p_payment_method, p_payment_type, v_profile_id, p_note);

  PERFORM pg_catalog.set_config('app.trusted_order_write', 'on', true);

  UPDATE public.orders
  SET
    payment_state = v_new_state,
    paid_amount   = CASE WHEN v_new_paid >= total_price THEN total_price ELSE v_new_paid END,
    paid_by       = CASE WHEN v_new_state = 'paid' THEN v_profile_id ELSE paid_by END,
    paid_at       = CASE WHEN v_new_state = 'paid' THEN now() ELSE paid_at END,
    status        = v_new_status,
    updated_at    = now()
  WHERE id = p_order_id
  RETURNING * INTO v_order;

  PERFORM pg_catalog.set_config('app.trusted_order_write', 'off', true);

  INSERT INTO public.cash_flow (type, category, amount, payment_method, order_id, branch_id, created_by)
  VALUES (
    'in'::public.cash_flow_type,
    'pos_order',
    p_amount,
    p_payment_method,
    p_order_id,
    v_order.branch_id,
    v_profile_id
  );

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    v_profile_id,
    'payment.record',
    'order',
    p_order_id,
    jsonb_build_object(
      'amount', p_amount,
      'payment_method', p_payment_method,
      'payment_type', p_payment_type,
      'new_payment_state', v_new_state,
      'new_paid_amount', v_order.paid_amount,
      'note', p_note
    )
  );

  RETURN v_order;
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. RPC update_order_items: edit / tambah jasa & add-on produk tengah jalan
--    sebelum unit diserahkan / dibatalkan. Otomatis sinkron ke invoice.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_order_items(
  p_order_id uuid,
  p_items    jsonb
)
RETURNS public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_profile_id    uuid;
  v_order         public.orders%rowtype;
  v_item          jsonb;
  v_service_id    uuid;
  v_is_custom     boolean;
  v_custom_name   text;
  v_qty           numeric(12,2);
  v_price         numeric(12,2);
  v_custom_price  numeric(12,2);
  v_final_price   numeric(12,2);
  v_discount_note text;
  v_item_note     text;
  v_service       public.services%rowtype;
  v_total         numeric(12,2) := 0;
  v_service_names text[] := ARRAY[]::text[];
  v_all_names     text[] := ARRAY[]::text[];
  v_service_pkg   text;
  v_paid          numeric(12,2);
  v_new_state     public.order_payment_state;
  v_new_status    public.order_status;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Perubahan item order hanya bisa dilakukan pengguna yang sudah masuk.';
  END IF;

  v_profile_id := (SELECT public.current_profile_id());
  IF v_profile_id IS NULL THEN RAISE EXCEPTION 'Sesi tidak valid.'; END IF;

  IF NOT (
    COALESCE(public.has_permission('pos.create'), false)
    OR COALESCE(public.has_permission('order.manage_status'), false)
    OR COALESCE(public.has_permission('cash.record_payment'), false)
  ) THEN
    RAISE EXCEPTION 'Peran Anda tidak berwenang mengubah item pesanan.';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Order tidak ditemukan.'; END IF;

  IF NOT COALESCE(public.can_access_branch(v_order.branch_id), false) THEN
    RAISE EXCEPTION 'Order ini berada di luar cabang Anda.';
  END IF;

  IF v_order.status IN ('cancelled'::public.order_status, 'diserahkan'::public.order_status) THEN
    RAISE EXCEPTION 'Order yang sudah dibatalkan atau diserahkan tidak bisa diubah itemnya.';
  END IF;

  IF jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Order minimal harus memiliki 1 item pesanan.';
  END IF;
  IF jsonb_array_length(p_items) > 40 THEN
    RAISE EXCEPTION 'Rincian pesanan melebihi batas 40 baris.';
  END IF;

  -- Validasi & hitung total baru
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

      v_price := public.service_price_for_size(v_service, v_order.vehicle_size);
      IF (v_price IS NULL OR v_price <= 0) AND v_order.vehicle_size::text LIKE 'Motor %' THEN
        v_price := v_service.price_motor;
      END IF;
      v_custom_price := NULLIF((v_item->>'custom_price')::numeric, 0);
      v_final_price := COALESCE(v_custom_price, NULLIF((v_item->>'price')::numeric, 0), v_price, 0);
      IF v_final_price < 0 THEN
        RAISE EXCEPTION 'Harga layanan % tidak boleh negatif.', v_service.name;
      END IF;
      v_total := v_total + round(v_final_price * v_qty, 2);
      v_service_names := v_service_names || v_service.name;
      v_all_names := v_all_names || v_service.name;
    END IF;
  END LOOP;

  -- Ganti order_items
  DELETE FROM public.order_items WHERE order_id = p_order_id;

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
        custom_price, discount_note, item_type, item_note
      ) VALUES (
        p_order_id, NULL, v_custom_name, v_final_price, v_qty,
        v_final_price, v_discount_note, 'custom_product', v_item_note
      );
    ELSE
      SELECT s.* INTO v_service FROM public.services s WHERE s.id = v_service_id;
      v_price := public.service_price_for_size(v_service, v_order.vehicle_size);
      IF (v_price IS NULL OR v_price <= 0) AND v_order.vehicle_size::text LIKE 'Motor %' THEN
        v_price := v_service.price_motor;
      END IF;
      v_custom_price := NULLIF((v_item->>'custom_price')::numeric, 0);
      v_final_price := COALESCE(v_custom_price, NULLIF((v_item->>'price')::numeric, 0), v_price, 0);

      INSERT INTO public.order_items (
        order_id, service_id, item_name, price, quantity,
        custom_price, discount_note, item_type, item_note
      ) VALUES (
        p_order_id, v_service_id, v_service.name, v_final_price, v_qty,
        v_custom_price, v_discount_note, 'service', v_item_note
      );
    END IF;
  END LOOP;

  v_service_pkg := COALESCE(
    NULLIF(array_to_string(v_service_names, ', '), ''),
    NULLIF(array_to_string(v_all_names, ', '), ''),
    v_order.service_package
  );

  v_paid := COALESCE(v_order.paid_amount, 0);
  IF v_paid >= v_total THEN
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

  PERFORM pg_catalog.set_config('app.trusted_order_write', 'on', true);
  UPDATE public.orders
     SET total_price     = v_total,
         service_package = v_service_pkg,
         payment_state   = v_new_state,
         status          = v_new_status,
         updated_at      = now()
   WHERE id = p_order_id
   RETURNING * INTO v_order;
  PERFORM pg_catalog.set_config('app.trusted_order_write', 'off', true);

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    v_profile_id,
    'order.items_updated',
    'order',
    p_order_id,
    jsonb_build_object(
      'order_number', v_order.order_number,
      'new_total_price', v_total,
      'new_payment_state', v_new_state::text,
      'items', p_items
    )
  );

  RETURN v_order;
END;
$function$;

REVOKE ALL ON FUNCTION public.update_order_items(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_order_items(uuid, jsonb) TO authenticated;
