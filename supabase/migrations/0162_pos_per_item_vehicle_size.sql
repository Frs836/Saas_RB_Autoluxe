-- 0162_pos_per_item_vehicle_size.sql
--
-- Mendukung multi-ukuran kendaraan dalam satu order POS (contoh: Basic Wash
-- Mobil M + Basic Wash Motor L dalam 1 transaksi).
-- 1. Tambah kolom vehicle_size (nullable) pada order_items.
-- 2. create_pos_order_with_hold membaca v_item->>'vehicle_size' per item
--    (fallback ke p_vehicle_size) untuk menghitung harga katalog & menyimpan
--    vehicle_size + label ukuran pada item_name.
-- 3. consume_order_materials memakai COALESCE(oi.vehicle_size, v_order.vehicle_size)
--    per baris order_items serta mengalikan dengan quantity item.

ALTER TABLE public.order_items
  ADD COLUMN IF NOT EXISTS vehicle_size public.vehicle_size NULL;

CREATE OR REPLACE FUNCTION public.create_pos_order_with_hold(
  p_license_plate text,
  p_vehicle_model text,
  p_vehicle_size public.vehicle_size,
  p_customer_name text,
  p_customer_phone text,
  p_service_package text,
  p_items jsonb,
  p_payment_method public.payment_method DEFAULT 'cash'::public.payment_method,
  p_payment_state text DEFAULT 'paid'::text,
  p_start_work boolean DEFAULT false,
  p_team_ids uuid[] DEFAULT NULL::uuid[]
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

  IF v_total < 0 THEN RAISE EXCEPTION 'Total transaksi tidak boleh negatif.'; END IF;

  v_is_cash_holder := COALESCE(public.has_permission('cash.view_branch'), false)
    OR EXISTS (
      SELECT 1 FROM public.shift_handoffs sh
      WHERE sh.branch_id = v_branch_id
        AND sh.status = 'open'::public.shift_handoff_status
        AND sh.opened_by = v_profile_id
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

CREATE OR REPLACE FUNCTION public.consume_order_materials(p_order_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_order       record;
  v_recipe      record;
  v_qty_col     text;
  v_qty         numeric;
  v_bundle_cost numeric;
  v_balance     numeric;
  v_size_str    text;
BEGIN
  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id;
  IF NOT FOUND THEN RETURN; END IF;

  IF EXISTS (
    SELECT 1 FROM public.stock_logs
    WHERE reference_id = p_order_id AND log_type = 'out'::public.stock_log_type
  ) THEN
    RETURN;
  END IF;

  -- A. Potong bahan gudang reguler (item_id IS NOT NULL) per baris order_items
  FOR v_recipe IN
    SELECT smr.*, ii.unit_cost, oi.vehicle_size AS item_vehicle_size, GREATEST(COALESCE(oi.quantity, 1), 1) AS item_qty
    FROM public.order_items oi
    JOIN public.service_material_recipes smr
      ON smr.service_id = oi.service_id
     AND smr.branch_id = v_order.branch_id
     AND smr.item_id IS NOT NULL
    LEFT JOIN public.inventory_items ii ON ii.id = smr.item_id
    WHERE oi.order_id = p_order_id
      AND oi.service_id IS NOT NULL
  LOOP
    v_size_str := COALESCE(v_recipe.item_vehicle_size::text, v_order.vehicle_size::text, 'M');
    v_qty_col := CASE
      WHEN v_size_str = 'Motor S'  THEN 'qty_motor_s'
      WHEN v_size_str = 'Motor M'  THEN 'qty_motor_m'
      WHEN v_size_str = 'Motor L'  THEN 'qty_motor_l'
      WHEN v_size_str = 'Motor XL' THEN 'qty_motor_xl'
      WHEN v_size_str = 'Motor'    THEN 'qty_motor_s'
      WHEN v_size_str = 'S'        THEN 'qty_s'
      WHEN v_size_str = 'M'        THEN 'qty_m'
      WHEN v_size_str = 'L'        THEN 'qty_l'
      WHEN v_size_str = 'XL'       THEN 'qty_xl'
      ELSE 'qty_m'
    END;

    v_qty := CASE v_qty_col
      WHEN 'qty_s'        THEN v_recipe.qty_s
      WHEN 'qty_m'        THEN v_recipe.qty_m
      WHEN 'qty_l'        THEN v_recipe.qty_l
      WHEN 'qty_xl'       THEN v_recipe.qty_xl
      WHEN 'qty_motor_s'  THEN v_recipe.qty_motor_s
      WHEN 'qty_motor_m'  THEN v_recipe.qty_motor_m
      WHEN 'qty_motor_l'  THEN v_recipe.qty_motor_l
      WHEN 'qty_motor_xl' THEN v_recipe.qty_motor_xl
      ELSE NULL
    END;

    IF v_qty IS NULL OR v_qty <= 0 THEN CONTINUE; END IF;
    v_qty := v_qty * v_recipe.item_qty;

    UPDATE public.inventory_items
    SET current_stock = GREATEST(current_stock - v_qty, 0)
    WHERE id = v_recipe.item_id
    RETURNING current_stock INTO v_balance;

    INSERT INTO public.stock_logs (
      branch_id, item_id, bundle_id, log_type, quantity, balance_after,
      reference_id, created_by, note, unit_cost, cost_amount
    ) VALUES (
      v_order.branch_id,
      v_recipe.item_id,
      NULL,
      'out'::public.stock_log_type,
      v_qty,
      v_balance,
      p_order_id,
      NULL,
      'Pemakaian otomatis order #' || SUBSTRING(p_order_id::text, 1, 8),
      v_recipe.unit_cost,
      CASE WHEN v_recipe.unit_cost IS NOT NULL THEN v_qty * v_recipe.unit_cost ELSE NULL END
    );
  END LOOP;

  -- B. Potong bahan racikan (bundle_item_id IS NOT NULL) per baris order_items
  FOR v_recipe IN
    SELECT smr.*, bi.bundle_name, bi.unit, bi.output_qty, oi.vehicle_size AS item_vehicle_size, GREATEST(COALESCE(oi.quantity, 1), 1) AS item_qty
    FROM public.order_items oi
    JOIN public.service_material_recipes smr
      ON smr.service_id = oi.service_id
     AND smr.branch_id = v_order.branch_id
     AND smr.bundle_item_id IS NOT NULL
    JOIN public.bundle_items bi ON bi.id = smr.bundle_item_id
    WHERE oi.order_id = p_order_id
      AND oi.service_id IS NOT NULL
  LOOP
    v_size_str := COALESCE(v_recipe.item_vehicle_size::text, v_order.vehicle_size::text, 'M');
    v_qty_col := CASE
      WHEN v_size_str = 'Motor S'  THEN 'qty_motor_s'
      WHEN v_size_str = 'Motor M'  THEN 'qty_motor_m'
      WHEN v_size_str = 'Motor L'  THEN 'qty_motor_l'
      WHEN v_size_str = 'Motor XL' THEN 'qty_motor_xl'
      WHEN v_size_str = 'Motor'    THEN 'qty_motor_s'
      WHEN v_size_str = 'S'        THEN 'qty_s'
      WHEN v_size_str = 'M'        THEN 'qty_m'
      WHEN v_size_str = 'L'        THEN 'qty_l'
      WHEN v_size_str = 'XL'       THEN 'qty_xl'
      ELSE 'qty_m'
    END;

    v_qty := CASE v_qty_col
      WHEN 'qty_s'        THEN v_recipe.qty_s
      WHEN 'qty_m'        THEN v_recipe.qty_m
      WHEN 'qty_l'        THEN v_recipe.qty_l
      WHEN 'qty_xl'       THEN v_recipe.qty_xl
      WHEN 'qty_motor_s'  THEN v_recipe.qty_motor_s
      WHEN 'qty_motor_m'  THEN v_recipe.qty_motor_m
      WHEN 'qty_motor_l'  THEN v_recipe.qty_motor_l
      WHEN 'qty_motor_xl' THEN v_recipe.qty_motor_xl
      ELSE NULL
    END;

    IF v_qty IS NULL OR v_qty <= 0 THEN CONTINUE; END IF;
    v_qty := v_qty * v_recipe.item_qty;

    SELECT COALESCE(SUM(bc.quantity * COALESCE(ii.unit_cost, 0)), 0) / GREATEST(COALESCE(v_recipe.output_qty, 1), 0.01)
    INTO v_bundle_cost
    FROM public.bundle_components bc
    JOIN public.inventory_items ii ON ii.id = bc.item_id
    WHERE bc.bundle_id = v_recipe.bundle_item_id;

    UPDATE public.bundle_items
    SET current_stock = GREATEST(current_stock - v_qty, 0)
    WHERE id = v_recipe.bundle_item_id
    RETURNING current_stock INTO v_balance;

    INSERT INTO public.stock_logs (
      branch_id, item_id, bundle_id, log_type, quantity, balance_after,
      reference_id, created_by, note, unit_cost, cost_amount
    ) VALUES (
      v_order.branch_id,
      NULL,
      v_recipe.bundle_item_id,
      'out'::public.stock_log_type,
      v_qty,
      v_balance,
      p_order_id,
      NULL,
      'Pemakaian racikan ' || v_recipe.bundle_name || ' untuk order #' || SUBSTRING(p_order_id::text, 1, 8),
      v_bundle_cost,
      CASE WHEN v_bundle_cost > 0 THEN v_qty * v_bundle_cost ELSE NULL END
    );
  END LOOP;
END;
$function$;
