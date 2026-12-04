-- ============================================================================
-- 0153_dynamic_role_permissions.sql
-- Sistem Hak Akses Dinamis per Role (Single Source of Truth UI + Database):
-- 1. Tabel public.role_permissions + seed seluruh 7 role & 36 izin
-- 2. Fungsi public.has_permission(text) & public.update_role_permissions(...)
-- 3. Update helper SQL, RLS policy, dan RPC utama agar membaca role_permissions
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Tabel public.role_permissions
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.role_permissions (
  role           public.user_role NOT NULL,
  permission_key text NOT NULL,
  enabled        boolean NOT NULL DEFAULT false,
  updated_by     uuid NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (role, permission_key)
);

CREATE INDEX IF NOT EXISTS idx_role_permissions_perm_enabled
  ON public.role_permissions (permission_key, enabled)
  WHERE enabled = true;

ALTER TABLE public.role_permissions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS role_permissions_select_authenticated ON public.role_permissions;
CREATE POLICY role_permissions_select_authenticated
  ON public.role_permissions
  FOR SELECT
  TO authenticated
  USING (true);

-- Penulisan hanya lewat RPC update_role_permissions / super role
DROP POLICY IF EXISTS role_permissions_write_super ON public.role_permissions;
CREATE POLICY role_permissions_write_super
  ON public.role_permissions
  FOR ALL
  TO authenticated
  USING (public.has_role(ARRAY['owner', 'maintainer']::public.user_role[]))
  WITH CHECK (public.has_role(ARRAY['owner', 'maintainer']::public.user_role[]));

-- ----------------------------------------------------------------------------
-- 2. Seed Awal 7 Role x 36 Izin (mengikuti default + backup kasir/shift/POS)
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_all_perms constant text[] := ARRAY[
    'attendance.self',
    'attendance.audit',
    'attendance.manage_location',
    'time_off.request',
    'time_off.decide',
    'inspection.upload',
    'inspection.delete_any',
    'qc.review',
    'pos.create',
    'order.manage_status',
    'order.cancel',
    'order.start_work',
    'stock.claim',
    'stock.approve',
    'cash.view_own_hold',
    'cash.view_branch',
    'cash.shift_manage',
    'cash.petty_manage',
    'cash.record_payment',
    'reports.branch',
    'reports.executive',
    'reports.omset',
    'reports.komisi',
    'reports.self',
    'reports.audit',
    'reports.cashflow',
    'data.import',
    'warranty.manage',
    'whatsapp.draft',
    'staff.manage',
    'services.manage',
    'branch.switch',
    'branch.manage',
    'system.maintenance',
    'system.permissions',
    'commission.manage'
  ];
  v_roles constant public.user_role[] := ARRAY[
    'owner', 'admin_kasir', 'maintainer', 'karyawan', 'manager', 'finance', 'kepala_karyawan'
  ]::public.user_role[];
  v_role public.user_role;
  v_perm text;
  v_granted text[];
BEGIN
  -- Sisipkan seluruh kombinasi awal
  FOREACH v_role IN ARRAY v_roles LOOP
    v_granted := CASE v_role::text
      WHEN 'karyawan' THEN ARRAY[
        'attendance.self', 'time_off.request', 'pos.create', 'order.start_work',
        'inspection.upload', 'stock.claim', 'cash.view_own_hold',
        'cash.shift_manage', 'cash.record_payment', 'reports.self'
      ]
      WHEN 'kepala_karyawan' THEN ARRAY[
        'attendance.self', 'attendance.audit', 'time_off.request', 'time_off.decide',
        'pos.create', 'order.manage_status', 'order.start_work',
        'inspection.upload', 'qc.review', 'stock.claim', 'stock.approve',
        'cash.view_own_hold', 'cash.shift_manage', 'cash.record_payment',
        'warranty.manage', 'reports.self'
      ]
      WHEN 'admin_kasir' THEN ARRAY[
        'attendance.self', 'attendance.audit', 'time_off.request',
        'pos.create', 'order.manage_status', 'order.cancel',
        'inspection.upload', 'qc.review',
        'cash.view_branch', 'cash.shift_manage', 'cash.petty_manage', 'cash.record_payment',
        'reports.branch', 'reports.omset', 'reports.cashflow',
        'warranty.manage', 'whatsapp.draft'
      ]
      WHEN 'finance' THEN ARRAY[
        'attendance.self', 'attendance.audit', 'time_off.request',
        'pos.create', 'cash.view_branch', 'cash.shift_manage', 'cash.record_payment',
        'reports.branch', 'reports.executive', 'reports.omset', 'reports.komisi',
        'branch.switch', 'reports.audit', 'reports.cashflow'
      ]
      WHEN 'manager' THEN ARRAY[
        'attendance.self', 'attendance.audit', 'attendance.manage_location',
        'time_off.request', 'time_off.decide',
        'pos.create', 'order.manage_status', 'order.cancel',
        'inspection.upload', 'inspection.delete_any', 'qc.review',
        'stock.claim', 'stock.approve',
        'cash.view_branch', 'cash.shift_manage', 'cash.petty_manage', 'cash.record_payment',
        'reports.branch', 'reports.omset', 'reports.komisi', 'reports.audit', 'reports.cashflow',
        'warranty.manage', 'whatsapp.draft', 'staff.manage', 'branch.manage', 'data.import'
      ]
      WHEN 'maintainer' THEN ARRAY[
        'attendance.self', 'attendance.audit', 'attendance.manage_location',
        'time_off.request', 'time_off.decide',
        'pos.create', 'order.manage_status', 'order.cancel',
        'inspection.upload', 'inspection.delete_any', 'qc.review',
        'stock.claim', 'stock.approve',
        'cash.view_branch', 'cash.shift_manage', 'cash.petty_manage', 'cash.record_payment',
        'reports.branch', 'reports.executive', 'reports.omset', 'reports.komisi',
        'reports.audit', 'reports.cashflow',
        'warranty.manage', 'whatsapp.draft', 'staff.manage', 'services.manage',
        'branch.switch', 'branch.manage', 'data.import',
        'system.maintenance', 'system.permissions', 'commission.manage'
      ]
      WHEN 'owner' THEN ARRAY[
        'attendance.self', 'attendance.audit', 'attendance.manage_location',
        'time_off.request', 'time_off.decide',
        'pos.create', 'order.manage_status', 'order.cancel',
        'inspection.upload', 'inspection.delete_any', 'qc.review',
        'stock.claim', 'stock.approve',
        'cash.view_branch', 'cash.shift_manage', 'cash.petty_manage', 'cash.record_payment',
        'reports.branch', 'reports.executive', 'reports.omset', 'reports.komisi',
        'reports.audit', 'reports.cashflow',
        'warranty.manage', 'whatsapp.draft', 'staff.manage', 'services.manage',
        'branch.switch', 'branch.manage', 'data.import',
        'system.maintenance', 'system.permissions', 'commission.manage'
      ]
      ELSE ARRAY[]::text[]
    END;

    FOREACH v_perm IN ARRAY v_all_perms LOOP
      INSERT INTO public.role_permissions (role, permission_key, enabled)
      VALUES (v_role, v_perm, v_perm = ANY(v_granted))
      ON CONFLICT (role, permission_key) DO NOTHING;
    END LOOP;
  END LOOP;
END $$;

-- ----------------------------------------------------------------------------
-- 3. Fungsi Inti has_permission(text) & update_role_permissions
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.has_permission(p_permission text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    LEFT JOIN public.role_permissions rp
      ON rp.role = p.role
     AND rp.permission_key = p_permission
    WHERE p.auth_id = auth.uid()
      AND p.is_active = true
      AND (
        -- Pengaman anti-lockout: Owner & Maintainer selalu punya izin kontrol inti
        (p.role IN ('owner'::public.user_role, 'maintainer'::public.user_role)
         AND p_permission IN ('system.permissions', 'system.maintenance', 'staff.manage'))
        OR COALESCE(rp.enabled, false) = true
      )
  );
$$;

REVOKE ALL ON FUNCTION public.has_permission(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_permission(text) TO authenticated;

CREATE OR REPLACE FUNCTION public.update_role_permissions(
  p_role        public.user_role,
  p_permissions jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_actor_id    uuid;
  v_key         text;
  v_val_text    text;
  v_enabled     boolean;
  v_locked_keys constant text[] := ARRAY['system.permissions', 'system.maintenance', 'staff.manage'];
  v_changes     jsonb := '{}'::jsonb;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Sesi tidak valid. Silakan login kembali.';
  END IF;

  IF NOT (SELECT public.has_permission('system.permissions')) THEN
    RAISE EXCEPTION 'Hanya Owner atau Maintainer yang dapat mengatur hak akses role.';
  END IF;

  v_actor_id := (SELECT public.current_profile_id());

  IF p_permissions IS NULL OR jsonb_typeof(p_permissions) <> 'object' THEN
    RAISE EXCEPTION 'Format pembaruan izin harus berupa objek JSON.';
  END IF;

  FOR v_key, v_val_text IN SELECT key, value FROM jsonb_each_text(p_permissions) LOOP
    v_enabled := lower(COALESCE(v_val_text, 'false')) IN ('true', 't', '1');

    -- Anti-lockout: Owner & Maintainer tidak boleh dicabut izin kontrol sistem inti
    IF p_role IN ('owner'::public.user_role, 'maintainer'::public.user_role)
       AND v_key = ANY(v_locked_keys)
       AND NOT v_enabled THEN
      v_enabled := true;
    END IF;

    INSERT INTO public.role_permissions (role, permission_key, enabled, updated_by, updated_at)
    VALUES (p_role, v_key, v_enabled, v_actor_id, now())
    ON CONFLICT (role, permission_key) DO UPDATE
      SET enabled    = EXCLUDED.enabled,
          updated_by = EXCLUDED.updated_by,
          updated_at = EXCLUDED.updated_at;

    v_changes := v_changes || jsonb_build_object(v_key, v_enabled);
  END LOOP;

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    v_actor_id,
    'rbac.permissions_updated',
    'role_permissions',
    v_actor_id,
    jsonb_build_object('target_role', p_role::text, 'permissions', v_changes)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.update_role_permissions(public.user_role, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_role_permissions(public.user_role, jsonb) TO authenticated;

-- ----------------------------------------------------------------------------
-- 4. Update SQL Helper & RLS Functions agar Mengacu ke has_permission()
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.can_access_branch(p_branch_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT p_branch_id IS NOT NULL
     AND (
       public.has_permission('branch.switch')
       OR exists (
         SELECT 1
           FROM public.profiles p
          WHERE p.id = public.current_profile_id()
            AND p.branch_id = p_branch_id
       )
     );
$function$;

CREATE OR REPLACE FUNCTION public.is_privileged_role()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $$
  SELECT public.has_permission('order.manage_status')
      OR public.has_permission('cash.view_branch')
      OR public.has_permission('reports.branch')
      OR public.has_permission('attendance.audit');
$$;

CREATE OR REPLACE FUNCTION public.can_manage_orders()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $$
  SELECT public.has_permission('order.manage_status');
$$;

CREATE OR REPLACE FUNCTION public.can_view_finance()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $$
  SELECT public.has_permission('cash.view_branch')
      OR public.has_permission('reports.cashflow')
      OR public.has_permission('reports.branch');
$$;

CREATE OR REPLACE FUNCTION public.can_manage_staff()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $$
  SELECT public.has_permission('staff.manage')
      OR public.has_permission('branch.manage');
$$;

CREATE OR REPLACE FUNCTION public._rbac_can_approve_qc()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $$
  SELECT public.has_permission('qc.review');
$$;

CREATE OR REPLACE FUNCTION public._rbac_can_cancel_order()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $$
  SELECT public.has_permission('order.cancel');
$$;

CREATE OR REPLACE FUNCTION public._rbac_can_handover()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $$
  SELECT public.has_permission('order.manage_status')
      OR public.has_permission('order.start_work')
      OR public.has_permission('pos.create');
$$;

-- RLS Policies terkait Izin/Cuti & Stok Inventory
DROP POLICY IF EXISTS time_off_select_own_or_privileged ON public.time_off_requests;
CREATE POLICY time_off_select_own_or_privileged
  ON public.time_off_requests
  FOR SELECT
  TO authenticated
  USING (
    profile_id = (SELECT public.current_profile_id())
    OR public.has_permission('time_off.decide')
  );

DROP POLICY IF EXISTS time_off_decide_privileged ON public.time_off_requests;
CREATE POLICY time_off_decide_privileged
  ON public.time_off_requests
  FOR UPDATE
  TO authenticated
  USING (public.has_permission('time_off.decide'))
  WITH CHECK (public.has_permission('time_off.decide'));

DROP POLICY IF EXISTS off_in_lieu_logs_select ON public.off_in_lieu_logs;
CREATE POLICY off_in_lieu_logs_select
  ON public.off_in_lieu_logs
  FOR SELECT
  TO authenticated
  USING (
    profile_id = public.current_profile_id()
    OR public.has_permission('attendance.audit')
    OR public.has_permission('time_off.decide')
  );

DROP POLICY IF EXISTS inventory_items_insert_privileged ON public.inventory_items;
CREATE POLICY inventory_items_insert_privileged
  ON public.inventory_items
  FOR INSERT
  WITH CHECK (
    public.has_permission('stock.approve')
    AND public.can_access_branch(branch_id)
  );

DROP POLICY IF EXISTS inventory_items_update_privileged ON public.inventory_items;
CREATE POLICY inventory_items_update_privileged
  ON public.inventory_items
  FOR UPDATE
  USING (
    public.has_permission('stock.approve')
    AND public.can_access_branch(branch_id)
  )
  WITH CHECK (
    public.has_permission('stock.approve')
    AND public.can_access_branch(branch_id)
  );

-- ----------------------------------------------------------------------------
-- 5. Update RPC Operasional agar Mengacu ke public.has_permission()
-- ----------------------------------------------------------------------------

-- A. create_pos_order_with_hold (sekarang menggunakan has_permission('pos.create'))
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
  v_names            text[] := ARRAY[]::text[];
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
    IF v_service_id IS NULL THEN
      RAISE EXCEPTION 'Setiap item harus menunjuk layanan di katalog.';
    END IF;

    v_qty := COALESCE((v_item->>'qty')::numeric, 1);
    IF v_qty <= 0 OR v_qty > 999 THEN
      RAISE EXCEPTION 'Jumlah tiap layanan harus di antara 1 dan 999.';
    END IF;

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
    v_discount_note := NULLIF(btrim(COALESCE(v_item->>'discount_note', '')), '');

    IF v_custom_price IS NOT NULL AND v_custom_price < 0 THEN
      RAISE EXCEPTION 'Harga custom tidak boleh negatif untuk layanan %.', v_service.name;
    END IF;

    v_final_price := COALESCE(v_custom_price, v_price);
    v_total := v_total + round(v_final_price * v_qty, 2);
    v_names := v_names || v_service.name;
  END LOOP;

  IF v_total < 0 THEN RAISE EXCEPTION 'Total transaksi tidak boleh negatif.'; END IF;

  -- Jika pembuat order punya cash.view_branch ATAU sedang memegang kasir shift terbuka di cabangnya,
  -- uang masuk dicatat langsung ke kas cabang/shift; selainnya (misal karyawan lapangan tanpa buka shift)
  -- dicatat sebagai kas titipan karyawan.
  v_is_cash_holder := COALESCE(public.has_permission('cash.view_branch'), false)
    OR EXISTS (
      SELECT 1 FROM public.shift_handoffs sh
      WHERE sh.branch_id = v_branch_id
        AND sh.status = 'open'::public.shift_handoff_status
        AND sh.opened_by = v_profile_id
    );

  v_service_pkg := array_to_string(v_names, ', ');
  v_category := CASE WHEN v_is_cash_holder THEN 'pos_order' ELSE 'employee_cash_hold' END;
  v_holds_cash := (NOT v_is_cash_holder) AND v_state = 'paid'::public.order_payment_state;

  INSERT INTO public.orders (
    license_plate, vehicle_model, vehicle_size,
    customer_name, customer_phone, service_package,
    total_price, payment_method, status, payment_state,
    paid_amount, paid_by, paid_at,
    cash_hold_profile_id, cash_hold_amount, cash_hold_payment_method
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
    CASE WHEN v_holds_cash THEN v_effective_method END
  ) RETURNING * INTO v_order;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_service_id   := NULLIF(v_item->>'service_id', '')::uuid;
    v_qty          := COALESCE((v_item->>'qty')::numeric, 1);
    v_custom_price := NULLIF((v_item->>'custom_price')::numeric, 0);
    v_discount_note := NULLIF(btrim(COALESCE(v_item->>'discount_note', '')), '');

    SELECT s.* INTO v_service FROM public.services s WHERE s.id = v_service_id;
    v_price := public.service_price_for_size(v_service, p_vehicle_size);
    IF (v_price IS NULL OR v_price <= 0) AND p_vehicle_size::text LIKE 'Motor %' THEN
      v_price := v_service.price_motor;
    END IF;
    v_final_price := COALESCE(v_custom_price, v_price);

    INSERT INTO public.order_items (order_id, service_id, item_name, price, quantity, custom_price, discount_note)
    VALUES (
      v_order.id,
      v_service_id,
      v_service.name,
      v_final_price,
      v_qty,
      v_custom_price,
      v_discount_note
    );
  END LOOP;

  IF v_state = 'paid'::public.order_payment_state THEN
    INSERT INTO public.cash_flow (type, amount, category, description, payment_method, order_id)
    VALUES (
      'in'::public.cash_flow_type,
      v_total,
      v_category,
      v_order.order_number || ' - ' || v_service_pkg || CASE WHEN v_is_cash_holder THEN '' ELSE ' (kas titipan karyawan)' END,
      v_effective_method,
      v_order.id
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
      'branch_id', v_order.branch_id,
      'total_price', v_total,
      'payment_method', v_effective_method::text,
      'payment_state', v_state::text,
      'cash_hold', v_holds_cash,
      'items', p_items,
      'team', to_jsonb(v_team),
      'harga_dari_katalog', true
    )
  );

  RETURN v_order;
END;
$function$;

-- B. record_order_payment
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

-- C. cancel_order
CREATE OR REPLACE FUNCTION public.cancel_order(p_order_id uuid, p_reason TEXT DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_order public.orders%rowtype;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Pembatalan hanya bisa dilakukan oleh pengguna yang sudah masuk.';
  END IF;

  IF NOT COALESCE((SELECT public.has_permission('order.cancel')), false) THEN
    RAISE EXCEPTION 'Peran Anda tidak berwenang membatalkan order.';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order tidak ditemukan.';
  END IF;

  IF v_order.status = 'cancelled' THEN
    RAISE EXCEPTION 'Order ini sudah berstatus batal.';
  END IF;

  IF v_order.status = 'completed' THEN
    PERFORM public.restore_order_materials(p_order_id);
  END IF;

  UPDATE public.orders
     SET status = 'cancelled'::public.order_status,
         cancellation_reason = nullif(btrim(coalesce(p_reason, '')), ''),
         completed_at = NULL,
         updated_at = now()
   WHERE id = p_order_id;

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    (SELECT public.current_profile_id()),
    'order.cancelled',
    'orders', p_order_id,
    jsonb_build_object('order_number', v_order.order_number, 'reason', p_reason, 'previous_status', v_order.status)
  );
END;
$$;

-- D. open_shift_handoff & close_shift_handoff
CREATE OR REPLACE FUNCTION public.open_shift_handoff(
  p_date         date,
  p_opening_cash numeric,
  p_notes        text,
  p_shift_id     uuid DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_profile   uuid;
  v_branch_id uuid;
  v_expected  numeric;
  v_unknown   numeric;
  v_id        uuid;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Serah terima kas hanya bisa dibuka oleh pengguna yang sudah masuk.';
  END IF;

  IF NOT COALESCE((SELECT public.has_permission('cash.shift_manage')), false) THEN
    RAISE EXCEPTION 'Peran Anda tidak berwenang membuka serah terima kas shift.';
  END IF;

  v_profile := (SELECT public.current_profile_id());
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'Sesi tidak valid.';
  END IF;

  IF p_opening_cash IS NULL OR p_opening_cash < 0 THEN
    RAISE EXCEPTION 'Kas awal tidak boleh negatif.';
  END IF;

  IF p_shift_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.shifts s WHERE s.id = p_shift_id) THEN
    RAISE EXCEPTION 'Shift tidak ditemukan.';
  END IF;

  v_branch_id := COALESCE(
    (SELECT p.branch_id FROM public.profiles p WHERE p.id = v_profile),
    (SELECT b.id FROM public.branches b WHERE b.is_active ORDER BY b.created_at LIMIT 1)
  );

  SELECT p_opening_cash + COALESCE(f.cash_in, 0) - COALESCE(f.cash_out, 0),
         COALESCE(f.unknown_method, 0)
    INTO v_expected, v_unknown
  FROM public.expected_cash_for_date(p_date, p_opening_cash, v_branch_id) f;

  INSERT INTO public.shift_handoffs (
    shift_date, shift_id, opening_cash, expected_cash, unknown_method_cash,
    status, notes, opened_by, branch_id
  )
  VALUES (
    p_date, p_shift_id, p_opening_cash, v_expected, v_unknown,
    'open'::public.shift_handoff_status,
    NULLIF(BTRIM(COALESCE(p_notes, '')), ''), v_profile, v_branch_id
  )
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.close_shift_handoff(
  p_handoff_id  uuid,
  p_actual_cash numeric,
  p_notes       text
)
RETURNS numeric
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_profile  uuid;
  v_row      public.shift_handoffs%rowtype;
  v_expected numeric;
  v_unknown  numeric;
  v_diff     numeric;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Serah terima kas hanya bisa ditutup oleh pengguna yang sudah masuk.';
  END IF;

  IF NOT COALESCE((SELECT public.has_permission('cash.shift_manage')), false) THEN
    RAISE EXCEPTION 'Peran Anda tidak berwenang menutup serah terima kas shift.';
  END IF;

  v_profile := (SELECT public.current_profile_id());
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'Sesi tidak valid.';
  END IF;

  IF p_actual_cash IS NULL OR p_actual_cash < 0 THEN
    RAISE EXCEPTION 'Jumlah uang fisik tidak boleh kosong atau negatif.';
  END IF;

  SELECT * INTO v_row
    FROM public.shift_handoffs
   WHERE id = p_handoff_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Catatan serah terima kas tidak ditemukan.';
  END IF;

  IF v_row.status = 'closed'::public.shift_handoff_status THEN
    RAISE EXCEPTION 'Serah terima kas ini sudah ditutup pada %.',
      TO_CHAR(v_row.closed_at AT TIME ZONE 'Asia/Jakarta', 'DD/MM/YYYY HH24:MI');
  END IF;

  IF NOT public.can_access_branch(v_row.branch_id) THEN
    RAISE EXCEPTION 'Catatan serah terima kas ini milik cabang lain.';
  END IF;

  SELECT v_row.opening_cash + COALESCE(f.cash_in, 0) - COALESCE(f.cash_out, 0),
         COALESCE(f.unknown_method, 0)
    INTO v_expected, v_unknown
  FROM public.expected_cash_for_date(v_row.shift_date, v_row.opening_cash, v_row.branch_id) f;

  v_diff := p_actual_cash - v_expected;

  UPDATE public.shift_handoffs
     SET actual_cash         = p_actual_cash,
         expected_cash       = v_expected,
         unknown_method_cash = v_unknown,
         difference          = v_diff,
         status              = 'closed'::public.shift_handoff_status,
         closed_by           = v_profile,
         closed_at           = now(),
         notes               = v_row.notes,
         updated_at          = now()
   WHERE id = p_handoff_id;

  IF NULLIF(BTRIM(COALESCE(p_notes, '')), '') IS NOT NULL THEN
    UPDATE public.shift_handoffs
       SET notes = BTRIM(p_notes)
     WHERE id = p_handoff_id;
  END IF;

  RETURN v_diff;
END;
$function$;

-- E. apply_order_status & advance_handover & team management
CREATE OR REPLACE FUNCTION public.apply_order_status(
  p_order_id uuid,
  p_status   public.order_status
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_order        public.orders%rowtype;
  v_profile      uuid;
  v_started      timestamptz;
  v_warranty     text;
  v_reviewer     uuid;
  v_next_status  public.order_status;
  v_category     text;
  v_needs_qc     boolean;
  v_has_warranty boolean;
  v_is_manager   boolean;
  v_in_team      boolean;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Perubahan status hanya bisa dilakukan oleh pengguna yang sudah masuk.';
  END IF;

  v_profile := (SELECT public.current_profile_id());
  IF v_profile IS NULL THEN RAISE EXCEPTION 'Sesi tidak valid.'; END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Order tidak ditemukan.'; END IF;

  IF NOT COALESCE(public.can_access_branch(v_order.branch_id), false) THEN
    RAISE EXCEPTION 'Order ini berada di luar cabang Anda.';
  END IF;

  v_category     := public.detect_service_category(COALESCE(v_order.service_package, ''));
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
           'Unit ' || v_order.license_plate || ' siap QC.',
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
    IF v_order.payment_state = 'paid' THEN
      v_next_status := 'menunggu_diambil';
    ELSE
      v_next_status := 'menunggu_pembayaran';
    END IF;

    IF v_has_warranty THEN
      INSERT INTO public.warranties (order_id, warranty_code, start_date, end_date)
      VALUES (p_order_id, 'WRT-' || v_order.order_number, v_started, v_started + interval '180 days')
      ON CONFLICT (order_id) DO NOTHING
      RETURNING warranty_code INTO v_warranty;

      IF v_warranty IS NULL THEN
        SELECT w.warranty_code INTO v_warranty FROM public.warranties w WHERE w.order_id = p_order_id;
      END IF;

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

CREATE OR REPLACE FUNCTION public.advance_handover(p_order_id uuid, p_next public.order_status)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_order   public.orders%rowtype;
  v_profile uuid;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Status serah terima hanya bisa diubah oleh pengguna yang sudah masuk.';
  END IF;

  v_profile := public.current_profile_id();
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'Sesi tidak valid.';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order tidak ditemukan.';
  END IF;

  IF NOT COALESCE(public.can_access_branch(v_order.branch_id), false) THEN
    RAISE EXCEPTION 'Order ini berada di luar cabang Anda.';
  END IF;

  IF NOT COALESCE((SELECT public._rbac_can_handover()), false) THEN
    RAISE EXCEPTION 'Peran Anda tidak berwenang mengubah status serah terima.';
  END IF;

  IF NOT (
    (v_order.status = 'menunggu_pembayaran' AND p_next = 'menunggu_diambil') OR
    (v_order.status = 'menunggu_diambil'    AND p_next = 'diserahkan')
  ) THEN
    RAISE EXCEPTION
      'Status tidak bisa berubah dari % ke %. Alur: menunggu_pembayaran, menunggu_diambil, diserahkan.',
      v_order.status, p_next
      USING errcode = '22023';
  END IF;

  IF v_order.payment_state IN ('unpaid'::public.order_payment_state, 'partial'::public.order_payment_state) THEN
    RAISE EXCEPTION 'Order ini belum lunas. Selesaikan pembayaran terlebih dahulu via Kas > Bayar Nanti.';
  END IF;

  PERFORM pg_catalog.set_config('app.trusted_order_write', 'on', true);

  UPDATE public.orders
     SET status = p_next,
         completed_at = CASE WHEN p_next = 'diserahkan' THEN now() ELSE completed_at END,
         updated_at = now()
   WHERE id = p_order_id;

  PERFORM pg_catalog.set_config('app.trusted_order_write', 'off', true);

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    v_profile, 'order.status.' || p_next::text, 'order', p_order_id,
    jsonb_build_object(
      'from', v_order.status, 'to', p_next::text,
      'order_number', v_order.order_number, 'branch_id', v_order.branch_id
    )
  );

  RETURN p_next::text;
END;
$function$;

CREATE OR REPLACE FUNCTION public.add_order_team_member(
  p_order_id    uuid,
  p_profile_ids uuid[]
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_order_branch uuid;
  v_order_status public.order_status;
  v_ids          uuid[] := COALESCE(p_profile_ids, ARRAY[]::uuid[]);
  v_id           uuid;
  v_role         public.user_role;
  v_aktif        boolean;
  v_branch       uuid;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Hanya pengguna yang sudah masuk yang bisa menambah anggota tim.';
  END IF;

  IF NOT COALESCE((SELECT public.has_permission('order.manage_status')), false) THEN
    RAISE EXCEPTION 'Peran Anda tidak berwenang menambah anggota tim.';
  END IF;

  SELECT branch_id, status INTO v_order_branch, v_order_status
    FROM public.orders
   WHERE id = p_order_id
     FOR UPDATE;

  IF v_order_branch IS NULL THEN RAISE EXCEPTION 'Order tidak ditemukan.'; END IF;
  IF v_order_status NOT IN ('in_progress'::public.order_status, 'qc_review'::public.order_status) THEN
    RAISE EXCEPTION 'Anggota hanya bisa ditambahkan ke order yang sedang dikerjakan (in_progress atau qc_review).';
  END IF;
  IF NOT COALESCE(public.can_access_branch(v_order_branch), false) THEN
    RAISE EXCEPTION 'Order ini berada di luar cabang Anda.';
  END IF;
  IF array_length(v_ids, 1) IS NULL THEN RETURN; END IF;

  FOREACH v_id IN ARRAY v_ids LOOP
    SELECT p.role, p.is_active, p.branch_id INTO v_role, v_aktif, v_branch
      FROM public.profiles p WHERE p.id = v_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Profil tidak ditemukan untuk id %', v_id; END IF;
    IF NOT COALESCE(v_aktif, false) THEN RAISE EXCEPTION 'Karyawan sudah tidak aktif dan tidak bisa ditugaskan.'; END IF;
    IF v_role NOT IN ('karyawan'::public.user_role, 'kepala_karyawan'::public.user_role) THEN
      RAISE EXCEPTION 'Tim order hanya bisa diisi oleh karyawan atau kepala karyawan.';
    END IF;
    IF v_branch IS DISTINCT FROM v_order_branch THEN
      RAISE EXCEPTION 'Karyawan yang dipilih berada di cabang lain dari order ini.';
    END IF;
    IF EXISTS (SELECT 1 FROM public.order_team_members WHERE order_id = p_order_id AND profile_id = v_id) THEN
      CONTINUE;
    END IF;
  END LOOP;

  PERFORM public.assert_staff_available(
    p_order_id,
    ARRAY(
      SELECT v_id2 FROM unnest(v_ids) AS v_id2
       WHERE NOT EXISTS (
         SELECT 1 FROM public.order_team_members WHERE order_id = p_order_id AND profile_id = v_id2
       )
    )
  );

  INSERT INTO public.order_team_members (order_id, profile_id, is_lead)
  SELECT p_order_id, new_id, false
    FROM unnest(v_ids) AS new_id
   WHERE NOT EXISTS (
     SELECT 1 FROM public.order_team_members WHERE order_id = p_order_id AND profile_id = new_id
   );

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    public.current_profile_id(), 'order.team_member_added', 'orders', p_order_id,
    jsonb_build_object(
      'order_number', (SELECT order_number FROM public.orders WHERE id = p_order_id),
      'branch_id', v_order_branch, 'added_profiles', to_jsonb(v_ids)
    )
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.remove_order_team_member(
  p_order_id   uuid,
  p_profile_id uuid,
  p_reason     text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_order_branch uuid;
  v_order_status public.order_status;
  v_is_lead      boolean;
  v_new_lead     uuid;
  v_member_count integer;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Hanya pengguna yang sudah masuk yang bisa melepas anggota tim.';
  END IF;

  IF NOT COALESCE((SELECT public.has_permission('order.manage_status')), false) THEN
    RAISE EXCEPTION 'Peran Anda tidak berwenang melepas anggota tim.';
  END IF;

  SELECT branch_id, status INTO v_order_branch, v_order_status
    FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF v_order_branch IS NULL THEN RAISE EXCEPTION 'Order tidak ditemukan.'; END IF;
  IF v_order_status NOT IN ('in_progress'::public.order_status, 'qc_review'::public.order_status) THEN
    RAISE EXCEPTION 'Anggota hanya bisa dilepas dari order yang sedang dikerjakan (in_progress atau qc_review).';
  END IF;
  IF NOT COALESCE(public.can_access_branch(v_order_branch), false) THEN
    RAISE EXCEPTION 'Order ini berada di luar cabang Anda.';
  END IF;

  SELECT COUNT(*) INTO v_member_count FROM public.order_team_members
   WHERE order_id = p_order_id AND profile_id <> p_profile_id;
  IF v_member_count < 1 THEN
    RAISE EXCEPTION 'Tidak bisa melepas anggota: harus ada minimal 1 anggota tim yang tersisa.';
  END IF;

  SELECT is_lead INTO v_is_lead FROM public.order_team_members
   WHERE order_id = p_order_id AND profile_id = p_profile_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Anggota tidak ditemukan dalam tim order ini.'; END IF;

  DELETE FROM public.order_team_members WHERE order_id = p_order_id AND profile_id = p_profile_id;

  IF COALESCE(v_is_lead, false) THEN
    SELECT profile_id INTO v_new_lead FROM public.order_team_members WHERE order_id = p_order_id LIMIT 1;
    IF v_new_lead IS NOT NULL THEN
      UPDATE public.order_team_members SET is_lead = true WHERE order_id = p_order_id AND profile_id = v_new_lead;
      PERFORM pg_catalog.set_config('app.trusted_order_write', 'on', true);
      UPDATE public.orders SET assigned_to = v_new_lead WHERE id = p_order_id;
      PERFORM pg_catalog.set_config('app.trusted_order_write', 'off', true);
    END IF;
  END IF;

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    public.current_profile_id(), 'order.team_member_removed', 'orders', p_order_id,
    jsonb_build_object(
      'order_number', (SELECT order_number FROM public.orders WHERE id = p_order_id),
      'branch_id', v_order_branch, 'removed_profile', p_profile_id, 'reason', p_reason
    )
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.set_order_team(
  p_order_id    uuid,
  p_profile_ids uuid[]
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_order_branch uuid;
  v_ids          uuid[] := COALESCE(p_profile_ids, ARRAY[]::uuid[]);
  v_lead         uuid;
BEGIN
  v_lead := v_ids[1];
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Penugasan tim hanya bisa dilakukan oleh pengguna yang sudah masuk.';
  END IF;
  IF NOT COALESCE((SELECT public.has_permission('order.manage_status')), false) THEN
    RAISE EXCEPTION 'Peran Anda tidak berwenang menugaskan tim.';
  END IF;

  SELECT branch_id INTO v_order_branch FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF v_order_branch IS NULL THEN RAISE EXCEPTION 'Order tidak ditemukan.'; END IF;
  IF NOT COALESCE(public.can_access_branch(v_order_branch), false) THEN
    RAISE EXCEPTION 'Order ini berada di luar cabang Anda.';
  END IF;

  PERFORM public.assert_order_team(v_order_branch, v_ids);
  PERFORM public.assert_staff_available(p_order_id, v_ids);

  DELETE FROM public.order_team_members WHERE order_id = p_order_id;
  INSERT INTO public.order_team_members (order_id, profile_id, is_lead)
  SELECT p_order_id, member, member = v_lead FROM unnest(v_ids) AS member;

  PERFORM pg_catalog.set_config('app.trusted_order_write', 'on', true);
  UPDATE public.orders SET assigned_to = v_lead WHERE id = p_order_id;
  PERFORM pg_catalog.set_config('app.trusted_order_write', 'off', true);

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    public.current_profile_id(), 'order.team_assigned', 'orders', p_order_id,
    jsonb_build_object(
      'order_number', (SELECT order_number FROM public.orders WHERE id = p_order_id),
      'branch_id', v_order_branch, 'team', to_jsonb(v_ids), 'lead', v_lead
    )
  );
END;
$function$;

-- F. confirm_stock_claim & reject_stock_claim
CREATE OR REPLACE FUNCTION public.confirm_stock_claim(p_claim_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_profile_id uuid := (SELECT public.current_profile_id());
  v_claim      public.stock_claims%rowtype;
  v_item       public.inventory_items%rowtype;
  v_balance    numeric;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Konfirmasi stok hanya bisa dilakukan oleh pengguna yang sudah masuk.';
  END IF;

  IF NOT COALESCE((SELECT public.has_permission('stock.approve')), false) THEN
    RAISE EXCEPTION 'Peran Anda tidak berwenang mengonfirmasi klaim stok.';
  END IF;

  SELECT * INTO v_claim FROM public.stock_claims WHERE id = p_claim_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Klaim stok tidak ditemukan.'; END IF;
  IF NOT COALESCE(public.can_access_branch(v_claim.branch_id), false) THEN
    RAISE EXCEPTION 'Klaim stok ini berada di luar cabang Anda.';
  END IF;
  IF v_claim.status <> 'pending' THEN
    RAISE EXCEPTION 'Klaim ini sudah % dan tidak bisa dikonfirmasi lagi.', v_claim.status;
  END IF;

  SELECT * INTO v_item FROM public.inventory_items WHERE id = v_claim.item_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Item stok tidak ditemukan.'; END IF;
  IF v_item.current_stock < v_claim.quantity THEN
    RAISE EXCEPTION 'Stok % tidak cukup (tersisa %, diminta %).',
      v_item.item_name, v_item.current_stock, v_claim.quantity;
  END IF;

  v_balance := v_item.current_stock - v_claim.quantity;
  UPDATE public.inventory_items SET current_stock = v_balance WHERE id = v_item.id;

  INSERT INTO public.stock_logs (
    branch_id, item_id, log_type, quantity, balance_after, reference_id, created_by
  )
  VALUES (
    v_claim.branch_id, v_claim.item_id, 'out'::public.stock_log_type,
    v_claim.quantity, v_balance, v_claim.id, v_profile_id
  );

  UPDATE public.stock_claims
     SET status = 'confirmed', confirmed_by = v_profile_id, confirmed_at = now()
   WHERE id = p_claim_id;

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    v_profile_id, 'stock.claim_confirmed', 'stock_claims', p_claim_id,
    jsonb_build_object(
      'item_id', v_claim.item_id, 'quantity', v_claim.quantity,
      'balance_after', v_balance, 'branch_id', v_claim.branch_id
    )
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.reject_stock_claim(
  p_claim_id uuid,
  p_reason   text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_profile_id uuid;
BEGIN
  v_profile_id := public.current_profile_id();
  IF v_profile_id IS NULL THEN
    RAISE EXCEPTION 'Sesi tidak valid.';
  END IF;

  IF NOT COALESCE((SELECT public.has_permission('stock.approve')), false) THEN
    RAISE EXCEPTION 'Peran Anda tidak berwenang menolak pengajuan stok.';
  END IF;

  UPDATE public.stock_claims
  SET
    status = 'rejected',
    confirmed_by = v_profile_id,
    confirmed_at = now(),
    note = CASE
      WHEN note IS NOT NULL AND note != '' THEN note || ' | Ditolak: ' || COALESCE(p_reason, 'Tidak disetujui')
      ELSE 'Ditolak: ' || COALESCE(p_reason, 'Tidak disetujui')
    END
  WHERE id = p_claim_id AND status = 'pending';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pengajuan tidak ditemukan atau sudah diproses.';
  END IF;
END;
$$;

-- G. decide_time_off_request
CREATE OR REPLACE FUNCTION public.decide_time_off_request(
  p_id       uuid,
  p_decision public.time_off_status
)
RETURNS public.time_off_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_profile   uuid;
  v_row       public.time_off_requests%rowtype;
  v_requester uuid;
  v_days      int;
  v_cur_bal   int;
  v_date      date;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Keputusan hanya bisa diambil pengguna yang sudah masuk.';
  END IF;

  v_profile := (SELECT public.current_profile_id());
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'Sesi tidak valid.';
  END IF;

  IF NOT COALESCE((SELECT public.has_permission('time_off.decide')), false) THEN
    RAISE EXCEPTION 'Peran Anda tidak berwenang memutuskan pengajuan izin/cuti.';
  END IF;

  IF p_decision NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'Keputusan harus approved atau rejected.';
  END IF;

  SELECT * INTO v_row FROM public.time_off_requests WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pengajuan tidak ditemukan.';
  END IF;

  IF v_row.status <> 'pending'::public.time_off_status THEN
    RAISE EXCEPTION 'Pengajuan ini sudah diputuskan.';
  END IF;

  IF v_row.profile_id = v_profile THEN
    RAISE EXCEPTION 'Anda tidak boleh memutuskan pengajuan milik sendiri.';
  END IF;

  v_days := (v_row.end_date - v_row.start_date) + 1;
  v_requester := v_row.profile_id;

  IF v_row.type = 'libur_pengganti'::public.time_off_type AND p_decision = 'rejected' THEN
    SELECT off_in_lieu_balance INTO v_cur_bal FROM public.profiles WHERE id = v_requester FOR UPDATE;
    UPDATE public.profiles
       SET off_in_lieu_balance = off_in_lieu_balance + v_days
     WHERE id = v_requester;

    INSERT INTO public.off_in_lieu_logs (
      profile_id, change_amount, previous_balance, new_balance, reason, time_off_id, created_by
    ) VALUES (
      v_requester, v_days, v_cur_bal, v_cur_bal + v_days,
      'Pengajuan libur pengganti ditolak (Saldo ' || v_days || ' hari dikembalikan)',
      v_row.id, v_profile
    );
  END IF;

  UPDATE public.time_off_requests
     SET status      = p_decision,
         approver_id = v_profile,
         decided_at  = now()
   WHERE id = p_id
  RETURNING * INTO v_row;

  IF p_decision = 'approved' THEN
    v_date := v_row.start_date;
    WHILE v_date <= v_row.end_date LOOP
      INSERT INTO public.attendance_logs (
        profile_id, date, status, notes
      ) VALUES (
        v_requester,
        v_date,
        CASE
          WHEN v_row.type = 'libur_pengganti' THEN 'libur_shift'::public.attendance_status
          WHEN v_row.type = 'sakit' THEN 'sakit'::public.attendance_status
          ELSE 'izin'::public.attendance_status
        END,
        CASE
          WHEN v_row.type = 'libur_pengganti' THEN 'Libur Pengganti (Tabungan Libur)'
          ELSE 'Izin disetujui: ' || v_row.reason
        END
      )
      ON CONFLICT (profile_id, date) DO UPDATE
         SET status = EXCLUDED.status,
             notes = EXCLUDED.notes;

      v_date := v_date + 1;
    END LOOP;
  END IF;

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    v_profile, 'time_off.' || p_decision::text, 'time_off_request', p_id,
    jsonb_build_object('type', v_row.type::text, 'profile_id', v_requester)
  );

  INSERT INTO public.notifications (recipient_id, title, body, category, payload)
  VALUES (
    v_requester,
    'Pengajuan ' || v_row.type::text || ' ' ||
      CASE WHEN p_decision = 'approved'::public.time_off_status
           THEN 'disetujui' ELSE 'ditolak' END,
    CASE WHEN p_decision = 'approved'::public.time_off_status
      THEN 'Pengajuan Anda tanggal ' || to_char(v_row.start_date, 'DD/MM/YYYY') ||
           ' sampai ' || to_char(v_row.end_date, 'DD/MM/YYYY') || ' telah disetujui.'
      ELSE 'Pengajuan Anda tanggal ' || to_char(v_row.start_date, 'DD/MM/YYYY') ||
           ' sampai ' || to_char(v_row.end_date, 'DD/MM/YYYY') ||
           ' ditolak. Saldo libur (jika ada) telah dikembalikan.'
    END,
    'attendance',
    jsonb_build_object('time_off_id', p_id, 'status', p_decision::text)
  );

  RETURN v_row;
END;
$function$;

-- H. Laporan RPCs: get_cash_flow_statement, get_production_cost_report, get_audit_trail
CREATE OR REPLACE FUNCTION public.get_cash_flow_statement(
  p_branch_id uuid  DEFAULT NULL,
  p_from      date  DEFAULT NULL,
  p_to        date  DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT COALESCE(public.has_permission('reports.cashflow'), false)
     AND NOT COALESCE(public.has_permission('reports.branch'), false) THEN
    RAISE EXCEPTION 'Akses ditolak. Peran Anda tidak berwenang melihat laporan arus kas.';
  END IF;

  RETURN (
    WITH
    txn AS (
      SELECT
        cf.id,
        cf.type,
        cf.amount,
        cf.category,
        COALESCE(
          cf.description,
          CASE
            WHEN o.order_number IS NOT NULL THEN 'Order #' || o.order_number || COALESCE(' (' || o.license_plate || ')', '') || COALESCE(' - ' || o.service_package, '')
            ELSE NULL
          END,
          cf.category
        ) AS description,
        COALESCE(cf.payment_method::text, 'cash') AS payment_method,
        cf.created_at::date AS txn_date,
        cf.created_at,
        cf.order_id
      FROM public.cash_flow cf
      LEFT JOIN public.orders o ON o.id = cf.order_id
      WHERE (p_branch_id IS NULL OR cf.branch_id = p_branch_id)
        AND (p_from IS NULL OR cf.created_at::date >= p_from)
        AND (p_to   IS NULL OR cf.created_at::date <= p_to)
    ),
    inflow AS (
      SELECT
        COALESCE(SUM(CASE WHEN category IN ('pos_order','employee_cash_hold_settlement') THEN amount ELSE 0 END),0) AS from_orders,
        COALESCE(SUM(CASE WHEN category NOT IN ('pos_order','employee_cash_hold_settlement') AND type='in' THEN amount ELSE 0 END),0) AS other_in,
        COALESCE(SUM(CASE WHEN type='in' THEN amount ELSE 0 END),0) AS total_in
      FROM txn WHERE type = 'in'
    ),
    outflow AS (
      SELECT
        COALESCE(SUM(CASE WHEN category IN ('Perlengkapan Wash','Bahan Detailing') THEN amount ELSE 0 END),0) AS bahan,
        COALESCE(SUM(CASE WHEN category IN ('Konsumsi Staf') THEN amount ELSE 0 END),0) AS konsumsi,
        COALESCE(SUM(CASE WHEN category IN ('Operasional Umum') THEN amount ELSE 0 END),0) AS operasional,
        COALESCE(SUM(CASE WHEN category NOT IN ('Perlengkapan Wash','Bahan Detailing','Konsumsi Staf','Operasional Umum') AND type='out' THEN amount ELSE 0 END),0) AS lainnya,
        COALESCE(SUM(CASE WHEN type='out' THEN amount ELSE 0 END),0) AS total_out
      FROM txn WHERE type = 'out'
    ),
    methods_list AS (
      SELECT 'cash' AS method UNION ALL SELECT 'qris' UNION ALL SELECT 'bank_transfer'
    ),
    by_method AS (
      SELECT
        m.method,
        COALESCE(SUM(CASE WHEN t.type='in' THEN t.amount ELSE 0 END), 0) AS masuk,
        COALESCE(SUM(CASE WHEN t.type='out' THEN t.amount ELSE 0 END), 0) AS keluar,
        COALESCE(COUNT(CASE WHEN t.type='in' THEN 1 END), 0) AS count_in,
        COALESCE(COUNT(CASE WHEN t.type='out' THEN 1 END), 0) AS count_out
      FROM methods_list m
      LEFT JOIN txn t ON t.payment_method = m.method
      GROUP BY m.method
    ),
    daily AS (
      SELECT
        txn_date,
        SUM(CASE WHEN type='in'  THEN amount ELSE 0 END) AS masuk,
        SUM(CASE WHEN type='out' THEN amount ELSE 0 END) AS keluar,
        SUM(CASE WHEN type='in'  THEN amount ELSE -amount END) AS net
      FROM txn
      GROUP BY txn_date
      ORDER BY txn_date
    ),
    detail AS (
      SELECT jsonb_agg(
        jsonb_build_object(
          'id', t.id,
          'date', t.txn_date,
          'created_at', t.created_at,
          'type', t.type,
          'amount', t.amount,
          'category', t.category,
          'description', t.description,
          'payment_method', t.payment_method,
          'order_id', t.order_id
        ) ORDER BY t.created_at DESC, t.id
      ) AS rows FROM txn t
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
                       'total',        o.total_out
                     ),
      'net_cash',    i.total_in - o.total_out,
      'by_method',   COALESCE((SELECT jsonb_agg(jsonb_build_object(
                       'method', m.method,
                       'masuk',  m.masuk,
                       'keluar', m.keluar,
                       'count_in', m.count_in,
                       'count_out', m.count_out
                     )) FROM by_method m), '[]'),
      'daily',       COALESCE((SELECT jsonb_agg(jsonb_build_object(
                       'date', d.txn_date, 'masuk', d.masuk,
                       'keluar', d.keluar, 'net', d.net
                     )) FROM daily d), '[]'),
      'transactions', COALESCE((SELECT d.rows FROM detail d), '[]'),
      'generated_at', now()
    )
    FROM inflow i, outflow o
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.get_production_cost_report(
  p_branch_id uuid DEFAULT NULL,
  p_from      timestamptz DEFAULT NULL,
  p_to        timestamptz DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_profile_id uuid;
  v_from       timestamptz;
  v_to         timestamptz;
  v_result     jsonb;
BEGIN
  v_profile_id := (SELECT public.current_profile_id());
  IF v_profile_id IS NOT NULL THEN
    IF NOT COALESCE(public.has_permission('reports.branch'), false) THEN
      RAISE EXCEPTION 'Peran Anda tidak berwenang melihat laporan biaya produksi.';
    END IF;
  END IF;

  v_from := COALESCE(p_from, date_trunc('month', now()));
  v_to   := COALESCE(p_to, now());

  WITH order_materials AS (
    SELECT
      l.reference_id AS order_id,
      l.branch_id,
      l.created_at AS log_time,
      jsonb_build_object(
        'item_id', COALESCE(l.item_id, l.bundle_id),
        'item_name', COALESCE(i.item_name, b.bundle_name, 'Bahan Produksi'),
        'unit', COALESCE(i.unit, b.unit, 'satuan'),
        'quantity', l.quantity,
        'unit_cost', COALESCE(l.unit_cost, i.unit_cost, 0),
        'cost_amount', COALESCE(l.cost_amount, l.quantity * COALESCE(l.unit_cost, i.unit_cost, 0), 0)
      ) AS material_item,
      COALESCE(l.cost_amount, l.quantity * COALESCE(l.unit_cost, i.unit_cost, 0), 0) AS item_cost,
      l.quantity AS item_qty,
      COALESCE(i.item_name, b.bundle_name, 'Bahan Produksi') AS item_name,
      COALESCE(i.unit, b.unit, 'satuan') AS unit
    FROM public.stock_logs l
    LEFT JOIN public.inventory_items i ON i.id = l.item_id
    LEFT JOIN public.bundle_items b ON b.id = l.bundle_id
    WHERE l.log_type = 'out'::public.stock_log_type
      AND l.reference_id IS NOT NULL
      AND (p_branch_id IS NULL OR l.branch_id = p_branch_id)
      AND l.created_at >= v_from
      AND l.created_at <= v_to
  ),
  aggregated_orders AS (
    SELECT
      om.order_id,
      o.order_number,
      o.license_plate,
      o.vehicle_model,
      o.vehicle_size::text AS vehicle_size,
      o.service_package,
      COALESCE(o.total_price, 0) AS total_price,
      o.status::text AS order_status,
      o.completed_at,
      o.created_at AS order_created_at,
      COALESCE(b.branch_name, 'Cabang Utama') AS branch_name,
      ROUND(SUM(om.item_cost), 2) AS total_production_cost,
      jsonb_agg(om.material_item) AS materials
    FROM order_materials om
    JOIN public.orders o ON o.id = om.order_id
    LEFT JOIN public.branches b ON b.id = o.branch_id
    GROUP BY
      om.order_id, o.order_number, o.license_plate, o.vehicle_model,
      o.vehicle_size, o.service_package, o.total_price, o.status,
      o.completed_at, o.created_at, b.branch_name
    ORDER BY o.created_at DESC
  ),
  material_totals AS (
    SELECT
      om.item_name,
      om.unit,
      ROUND(SUM(om.item_qty), 2) AS total_qty,
      ROUND(SUM(om.item_cost), 2) AS total_cost
    FROM order_materials om
    JOIN public.orders o ON o.id = om.order_id
    GROUP BY om.item_name, om.unit
    ORDER BY total_cost DESC
  )
  SELECT jsonb_build_object(
    'summary', jsonb_build_object(
      'total_production_cost', COALESCE((SELECT ROUND(SUM(total_production_cost), 2) FROM aggregated_orders), 0),
      'total_revenue', COALESCE((SELECT ROUND(SUM(total_price), 2) FROM aggregated_orders), 0),
      'total_orders', COALESCE((SELECT COUNT(*) FROM aggregated_orders), 0),
      'total_gross_profit', COALESCE((SELECT ROUND(SUM(total_price - total_production_cost), 2) FROM aggregated_orders), 0)
    ),
    'orders', COALESCE((SELECT jsonb_agg(row_to_json(ao)) FROM aggregated_orders ao), '[]'::jsonb),
    'material_breakdown', COALESCE((SELECT jsonb_agg(row_to_json(mt)) FROM material_totals mt), '[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

DROP FUNCTION IF EXISTS public.get_audit_trail(uuid, text, date, date, int, int);
CREATE OR REPLACE FUNCTION public.get_audit_trail(
  p_branch_id   uuid    DEFAULT NULL,
  p_category    text    DEFAULT 'all',
  p_from        date    DEFAULT NULL,
  p_to          date    DEFAULT NULL,
  p_limit       int     DEFAULT 50,
  p_offset      int     DEFAULT 0
)
RETURNS TABLE (
  id            uuid,
  created_at    timestamptz,
  action        text,
  category      text,
  actor_id      uuid,
  actor_name    text,
  actor_role    text,
  entity        text,
  entity_id     uuid,
  metadata      jsonb,
  label         text,
  order_number  text,
  target_name   text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT COALESCE(public.has_permission('reports.audit'), false) THEN
    RAISE EXCEPTION 'Peran Anda tidak berwenang membuka audit trail log aktivitas.';
  END IF;

  RETURN QUERY
  SELECT
    al.id,
    al.created_at,
    al.action,
    CASE
      WHEN al.action LIKE 'order.%'     THEN 'order'
      WHEN al.action = 'payment_recorded' OR al.action = 'payment.record' THEN 'payment'
      WHEN al.action LIKE 'staff.%'     THEN 'staff'
      WHEN al.action LIKE 'time_off.%'  THEN 'time_off'
      WHEN al.action LIKE 'stock.%'     THEN 'stock'
      WHEN al.action LIKE 'attendance.%'THEN 'attendance'
      WHEN al.action LIKE 'rbac.%'      THEN 'system'
      WHEN al.action LIKE 'branch.%'    THEN 'system'
      WHEN al.action LIKE 'profile.%'   THEN 'system'
      ELSE 'system'
    END::text AS category,
    al.actor_id,
    COALESCE(actor.full_name, 'Sistem')::text AS actor_name,
    COALESCE(actor.role::text, '-')           AS actor_role,
    al.entity,
    al.entity_id,
    al.metadata,
    CASE al.action
      WHEN 'order.create'              THEN 'Order dibuat'
      WHEN 'order.completed'           THEN 'Order diselesaikan'
      WHEN 'order.cancelled'           THEN 'Order dibatalkan'
      WHEN 'order.qc_revision'         THEN 'QC gagal — dikembalikan ke teknisi'
      WHEN 'order.status.in_progress'  THEN 'Pengerjaan dimulai'
      WHEN 'order.status.qc_review'    THEN 'Diajukan ke QC'
      WHEN 'order.status.completed'    THEN 'QC disetujui / order selesai'
      WHEN 'order.status.menunggu_diambil' THEN 'Ditandai siap diambil'
      WHEN 'order.status.diserahkan'   THEN 'Kendaraan diserahkan ke pelanggan'
      WHEN 'order.status.menunggu_pembayaran' THEN 'Menunggu pembayaran'
      WHEN 'payment_recorded'          THEN 'Pembayaran dicatat'
      WHEN 'payment.record'            THEN 'Pembayaran dicatat'
      WHEN 'staff.create'              THEN 'Akun staf dibuat'
      WHEN 'staff.update'              THEN 'Profil staf diubah'
      WHEN 'staff.delete'              THEN 'Akun staf dihapus'
      WHEN 'time_off.approved'         THEN 'Izin/cuti disetujui'
      WHEN 'time_off.rejected'         THEN 'Izin/cuti ditolak'
      WHEN 'stock.claim_confirmed'     THEN 'Klaim stok dikonfirmasi'
      WHEN 'stock.claim_rejected'      THEN 'Klaim stok ditolak'
      WHEN 'stock.opname.submitted'    THEN 'Opname stok diserahkan'
      WHEN 'attendance.check_in'       THEN 'Absen masuk'
      WHEN 'attendance.check_out'      THEN 'Absen keluar'
      WHEN 'branch.settings.update'    THEN 'Pengaturan cabang diubah'
      WHEN 'branch.created'            THEN 'Cabang baru dibuat'
      WHEN 'rbac.permissions_updated'  THEN 'Hak akses role diubah'
      ELSE al.action
    END::text AS label,
    (al.metadata->>'order_number')::text AS order_number,
    COALESCE(
      al.metadata->>'deleted_name',
      al.metadata->>'full_name',
      al.metadata->>'target_name',
      al.metadata->>'target_role'
    )::text AS target_name
  FROM public.activity_logs al
  LEFT JOIN public.profiles actor ON actor.id = al.actor_id
  WHERE
    (p_category = 'all' OR
      CASE
        WHEN al.action LIKE 'order.%'     THEN 'order'
        WHEN al.action = 'payment_recorded' OR al.action = 'payment.record' THEN 'payment'
        WHEN al.action LIKE 'staff.%'     THEN 'staff'
        WHEN al.action LIKE 'time_off.%'  THEN 'time_off'
        WHEN al.action LIKE 'stock.%'     THEN 'stock'
        WHEN al.action LIKE 'attendance.%'THEN 'attendance'
        ELSE 'system'
      END = p_category
    )
    AND (p_branch_id IS NULL OR actor.branch_id = p_branch_id)
    AND (p_from IS NULL OR al.created_at::date >= p_from)
    AND (p_to   IS NULL OR al.created_at::date <= p_to)
  ORDER BY al.created_at DESC
  LIMIT p_limit
  OFFSET p_offset;
END;
$$;

REVOKE ALL ON FUNCTION public.get_audit_trail(uuid, text, date, date, int, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_audit_trail(uuid, text, date, date, int, int) TO authenticated;
