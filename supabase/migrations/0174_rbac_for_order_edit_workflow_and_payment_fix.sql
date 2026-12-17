-- =============================================================================
-- 0174_rbac_for_order_edit_workflow_and_payment_fix.sql
-- Menghubungkan seluruh fitur baru ke tabel public.role_permissions melalui
-- public.has_permission(text) agar dapat diatur per role di /pengaturan/hak-akses:
--   1. order.edit_details       -> update_order_details
--   2. order.edit_items         -> update_order_items
--   3. cash.fix_payment_method  -> update_order_payment_method
--   4. services.workflow_manage -> update_service_workflow
-- =============================================================================

-- 1. Seed 4 permission keys baru ke public.role_permissions (non-destruktif)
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
        'order.edit_details',
        v_role IN ('owner'::public.user_role, 'maintainer'::public.user_role, 'admin_kasir'::public.user_role, 'manager'::public.user_role)
      ),
      (
        v_role,
        'order.edit_items',
        v_role IN ('owner'::public.user_role, 'maintainer'::public.user_role, 'admin_kasir'::public.user_role, 'manager'::public.user_role, 'finance'::public.user_role)
      ),
      (
        v_role,
        'cash.fix_payment_method',
        v_role IN ('owner'::public.user_role, 'maintainer'::public.user_role, 'admin_kasir'::public.user_role, 'finance'::public.user_role)
      ),
      (
        v_role,
        'services.workflow_manage',
        v_role IN ('owner'::public.user_role, 'maintainer'::public.user_role)
      )
    ON CONFLICT (role, permission_key) DO NOTHING;
  END LOOP;
END $$;

-- 2. Gate update_service_workflow dengan services.workflow_manage
CREATE OR REPLACE FUNCTION public.update_service_workflow(
  p_service_id     uuid,
  p_workflow_role  text,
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
  IF NOT COALESCE(public.has_permission('services.workflow_manage'), false) THEN
    RAISE EXCEPTION 'Peran Anda tidak memiliki izin "Atur Step Workflow Jasa & Add-on".';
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

-- 3. Gate update_order_details dengan order.edit_details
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

  IF NOT COALESCE(public.has_permission('order.edit_details'), false) THEN
    RAISE EXCEPTION 'Peran Anda tidak memiliki izin "Edit Data Identitas & Keterangan Order".';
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

-- 4. Gate update_order_items dengan order.edit_items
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

  IF NOT COALESCE(public.has_permission('order.edit_items'), false) THEN
    RAISE EXCEPTION 'Peran Anda tidak memiliki izin "Edit Item, Harga & Tambah Add-on Invoice".';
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

-- 5. Gate update_order_payment_method dengan cash.fix_payment_method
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

  IF NOT COALESCE((SELECT public.has_permission('cash.fix_payment_method')), false) THEN
    RAISE EXCEPTION 'Peran Anda tidak memiliki izin "Koreksi Metode Pembayaran Transaksi".';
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
