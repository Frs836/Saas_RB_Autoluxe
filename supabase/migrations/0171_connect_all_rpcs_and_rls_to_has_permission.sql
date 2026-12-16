-- =============================================================================
-- 0171_connect_all_rpcs_and_rls_to_has_permission.sql
-- Menghubungkan seluruh RPC, RLS Policy, dan Trigger yang masih memakai
-- has_role() / hardcode role ke tabel public.role_permissions melalui
-- public.has_permission(text), serta menambahkan izin cash.deposit_decide.
-- =============================================================================

-- 1. Seed izin baru cash.deposit_decide (default hanya owner & maintainer)
DO $$
DECLARE
  v_role public.user_role;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['owner','admin_kasir','maintainer','karyawan','manager','finance','kepala_karyawan']::public.user_role[] LOOP
    INSERT INTO public.role_permissions (role, permission_key, enabled)
    VALUES (v_role, 'cash.deposit_decide', v_role IN ('owner'::public.user_role, 'maintainer'::public.user_role))
    ON CONFLICT (role, permission_key) DO NOTHING;
  END LOOP;
END $$;

-- --- public.set_service (dari 0047_service_management.sql) ---
create or replace function public.set_service(
  p_service_id  uuid default null,
  p_name        text default null,
  p_category    public.service_category default 'wash'::public.service_category,
  p_price_s     numeric default 0,
  p_price_m     numeric default 0,
  p_price_l     numeric default 0,
  p_price_xl    numeric default 0,
  p_price_motor numeric default 0,
  p_price_motor_s numeric default 0,
  p_price_motor_m numeric default 0,
  p_price_motor_l numeric default 0,
  p_price_motor_xl numeric default 0,
  p_is_addon    boolean default false,
  p_is_active   boolean default true
)
returns public.services
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_actor  uuid;
  v_nama   text := nullif(btrim(p_name), '');
  v_maks   numeric := 100000000;
  v_sekarang public.services%rowtype;
  v_row    public.services%rowtype;
  v_harga  numeric[];
begin
  v_actor := (select public.current_profile_id());
  if v_actor is null then
    raise exception 'Sesi tidak valid.';
  end if;

  if not coalesce((select public.has_permission('services.manage')), false) then
    raise exception 'Hanya owner, admin kasir, dan maintainer yang bisa mengubah jasa.';
  end if;

  if v_nama is null or length(v_nama) < 3 then
    raise exception 'Nama jasa minimal 3 karakter.';
  end if;

  if length(v_nama) > 120 then
    raise exception 'Nama jasa maksimal 120 karakter.';
  end if;

-- Katalog dibaca memakai nama, jadi nama ganda membuat ambigu saat pencarian
-- dan membingungkan saat order dibuat.
  if exists (
    select 1 from public.services s
     where lower(s.name) = lower(v_nama)
       and (p_service_id is null or s.id <> p_service_id)
  ) then
    raise exception 'Jasa dengan nama tersebut sudah ada.';
  end if;

  v_harga := array[
    coalesce(p_price_s, 0), coalesce(p_price_m, 0),
    coalesce(p_price_l, 0), coalesce(p_price_xl, 0),
    coalesce(p_price_motor, 0), coalesce(p_price_motor_s, 0),
    coalesce(p_price_motor_m, 0), coalesce(p_price_motor_l, 0),
    coalesce(p_price_motor_xl, 0)
  ];

  if exists (select 1 from unnest(v_harga) h where h < 0) then
    raise exception 'Harga tidak boleh negatif.';
  end if;

  if exists (select 1 from unnest(v_harga) h where h > v_maks) then
    raise exception 'Harga per ukuran maksimal Rp 100.000.000.';
  end if;

  if p_service_id is null then
    insert into public.services (
      name, category, price_s, price_m, price_l, price_xl, price_motor,
      price_motor_s, price_motor_m, price_motor_l, price_motor_xl,
      is_addon, is_active
    )
    values (
      v_nama, p_category,
      coalesce(p_price_s, 0), coalesce(p_price_m, 0),
      coalesce(p_price_l, 0), coalesce(p_price_xl, 0),
      coalesce(p_price_motor, 0),
      coalesce(p_price_motor_s, 0), coalesce(p_price_motor_m, 0),
      coalesce(p_price_motor_l, 0), coalesce(p_price_motor_xl, 0),
      coalesce(p_is_addon, false), coalesce(p_is_active, true)
    )
    returning * into v_row;
  else
    select * into v_sekarang from public.services s where s.id = p_service_id;
    if not found then
      raise exception 'Jasa tidak ditemukan.';
    end if;

    update public.services
       set name = v_nama,
           category = p_category,
           price_s = coalesce(p_price_s, price_s),
           price_m = coalesce(p_price_m, price_m),
           price_l = coalesce(p_price_l, price_l),
           price_xl = coalesce(p_price_xl, price_xl),
           price_motor = coalesce(p_price_motor, price_motor),
           price_motor_s = coalesce(p_price_motor_s, price_motor_s),
           price_motor_m = coalesce(p_price_motor_m, price_motor_m),
           price_motor_l = coalesce(p_price_motor_l, price_motor_l),
           price_motor_xl = coalesce(p_price_motor_xl, price_motor_xl),
           is_addon = coalesce(p_is_addon, is_addon),
           is_active = coalesce(p_is_active, is_active),
           updated_at = now()
     where id = p_service_id
    returning * into v_row;
  end if;

  insert into public.activity_logs (actor_id, action, entity, entity_id, metadata)
  values (
    v_actor,
    case when p_service_id is null then 'service.create' else 'service.update' end,
    'service',
    v_row.id,
    jsonb_build_object(
      'nama', v_row.name,
      'kategori', v_row.category,
      'harga_sebelum', case when p_service_id is null then null
        else jsonb_build_object(
          'price_s', v_sekarang.price_s, 'price_m', v_sekarang.price_m,
          'price_l', v_sekarang.price_l, 'price_xl', v_sekarang.price_xl,
          'price_motor', v_sekarang.price_motor
        ) end,
      'harga_sesudah', jsonb_build_object(
        'price_s', v_row.price_s, 'price_m', v_row.price_m,
        'price_l', v_row.price_l, 'price_xl', v_row.price_xl,
        'price_motor', v_row.price_motor
      ),
      'is_active', v_row.is_active
    )
  );

  return v_row;
end;
$function$;

-- --- public.delete_service (dari 0047_service_management.sql) ---
create or replace function public.delete_service(p_service_id uuid)
returns boolean
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_actor uuid;
  v_nama  text;
begin
  v_actor := (select public.current_profile_id());
  if v_actor is null then
    raise exception 'Sesi tidak valid.';
  end if;

  if not coalesce((select public.has_permission('services.manage')), false) then
    raise exception 'Hanya owner, admin kasir, dan maintainer yang bisa menghapus jasa.';
  end if;

  if exists (
    select 1 from public.service_material_recipes r where r.service_id = p_service_id
  ) then
    raise exception
      'Jasa ini masih dipakai resep bahan. Hapus resepnya dulu sebelum menghapus jasa.';
  end if;

  select name into v_nama from public.services s where s.id = p_service_id;
  if v_nama is null then
    raise exception 'Jasa tidak ditemukan.';
  end if;

  delete from public.services s where s.id = p_service_id;

  insert into public.activity_logs (actor_id, action, entity, entity_id, metadata)
  values (
    v_actor, 'service.delete', 'service', p_service_id,
    jsonb_build_object('nama', v_nama)
  );

  return found;
end;
$function$;

-- --- public.set_service_recipe (dari 0068_fix_set_service_recipe_signature.sql) ---
CREATE OR REPLACE FUNCTION public.set_service_recipe(
  p_branch_id uuid,
  p_service_id uuid,
  p_item_id uuid,
  p_qty_s numeric DEFAULT NULL,
  p_qty_m numeric DEFAULT NULL,
  p_qty_l numeric DEFAULT NULL,
  p_qty_xl numeric DEFAULT NULL,
  p_qty_motor_s numeric DEFAULT NULL,
  p_qty_motor_m numeric DEFAULT NULL,
  p_qty_motor_l numeric DEFAULT NULL,
  p_qty_motor_xl numeric DEFAULT NULL,
  p_remove boolean DEFAULT false
)
RETURNS public.service_material_recipes
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_profile uuid;
  v_item    public.inventory_items%rowtype;
  v_row     public.service_material_recipes%rowtype;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Resep bahan hanya bisa diubah pengguna yang sudah masuk.';
  END IF;

  v_profile := public.current_profile_id();
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'Sesi tidak valid.';
  END IF;

  IF NOT COALESCE((
    SELECT public.has_permission('services.manage')
  ), false) THEN
    RAISE EXCEPTION 'Hanya owner, admin kasir, dan maintainer yang bisa mengatur resep bahan.';
  END IF;

  IF NOT public.can_access_branch(p_branch_id) THEN
    RAISE EXCEPTION 'Cabang tersebut tidak dapat diakses.';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.services WHERE id = p_service_id) THEN
    RAISE EXCEPTION 'Layanan tidak ditemukan.';
  END IF;

  SELECT * INTO v_item FROM public.inventory_items WHERE id = p_item_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Item stok tidak ditemukan.';
  END IF;

  IF v_item.branch_id <> p_branch_id THEN
    RAISE EXCEPTION 'Item stok bukan milik cabang yang dipilih.';
  END IF;

  IF COALESCE(p_remove, false) THEN
    DELETE FROM public.service_material_recipes
     WHERE branch_id = p_branch_id
       AND service_id = p_service_id
       AND item_id = p_item_id
    RETURNING * INTO v_row;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Resep tidak ditemukan.';
    END IF;
    RETURN v_row;
  END IF;

  -- Validasi: minimal qty_s harus diisi dan > 0
  IF p_qty_s IS NULL OR p_qty_s <= 0 THEN
    RAISE EXCEPTION 'Kuantitas minimal (qty_s) harus lebih dari nol.';
  END IF;

  INSERT INTO public.service_material_recipes (
    branch_id, service_id, item_id,
    qty_s, qty_m, qty_l, qty_xl,
    qty_motor_s, qty_motor_m, qty_motor_l, qty_motor_xl,
    created_by
  )
  VALUES (
    p_branch_id, p_service_id, p_item_id,
    p_qty_s,
    COALESCE(p_qty_m, p_qty_s),
    COALESCE(p_qty_l, p_qty_s),
    COALESCE(p_qty_xl, p_qty_s),
    p_qty_motor_s,
    p_qty_motor_m,
    p_qty_motor_l,
    p_qty_motor_xl,
    public.current_profile_id()
  )
  ON CONFLICT (branch_id, service_id, item_id)
  DO UPDATE SET
    qty_s = EXCLUDED.qty_s,
    qty_m = EXCLUDED.qty_m,
    qty_l = EXCLUDED.qty_l,
    qty_xl = EXCLUDED.qty_xl,
    qty_motor_s = EXCLUDED.qty_motor_s,
    qty_motor_m = EXCLUDED.qty_motor_m,
    qty_motor_l = EXCLUDED.qty_motor_l,
    qty_motor_xl = EXCLUDED.qty_motor_xl,
    updated_at = now()
  RETURNING * INTO v_row;

  RETURN v_row;
end;
$function$;

-- --- public.set_service_bundle_recipe (dari 0136_fix_bundle_recipe_rpc_and_rollback.sql) ---
CREATE OR REPLACE FUNCTION public.set_service_bundle_recipe(
  p_branch_id      uuid,
  p_service_id     uuid,
  p_bundle_item_id uuid,
  p_remove         boolean DEFAULT false,
  p_qty_s          numeric DEFAULT NULL,
  p_qty_m          numeric DEFAULT NULL,
  p_qty_l          numeric DEFAULT NULL,
  p_qty_xl         numeric DEFAULT NULL,
  p_qty_motor_s    numeric DEFAULT NULL,
  p_qty_motor_m    numeric DEFAULT NULL,
  p_qty_motor_l    numeric DEFAULT NULL,
  p_qty_motor_xl   numeric DEFAULT NULL
)
RETURNS setof public.service_material_recipes
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_role text;
BEGIN
  IF NOT COALESCE((SELECT public.has_permission('services.manage')), false) THEN
    RAISE EXCEPTION 'Hanya owner, manager, maintainer, finance, dan admin kasir yang dapat mengatur resep racikan.';
  END IF;

  IF p_remove THEN
    DELETE FROM public.service_material_recipes
    WHERE branch_id = p_branch_id
      AND service_id = p_service_id
      AND bundle_item_id = p_bundle_item_id;
    RETURN;
  END IF;

  RETURN QUERY
  INSERT INTO public.service_material_recipes (
    branch_id, service_id, item_id, bundle_item_id,
    qty_s, qty_m, qty_l, qty_xl,
    qty_motor_s, qty_motor_m, qty_motor_l, qty_motor_xl
  ) VALUES (
    p_branch_id, p_service_id, NULL, p_bundle_item_id,
    p_qty_s, p_qty_m, p_qty_l, p_qty_xl,
    p_qty_motor_s, p_qty_motor_m, p_qty_motor_l, p_qty_motor_xl
  )
  ON CONFLICT (branch_id, service_id, bundle_item_id)
  DO UPDATE SET
    qty_s        = EXCLUDED.qty_s,
    qty_m        = EXCLUDED.qty_m,
    qty_l        = EXCLUDED.qty_l,
    qty_xl       = EXCLUDED.qty_xl,
    qty_motor_s  = EXCLUDED.qty_motor_s,
    qty_motor_m  = EXCLUDED.qty_motor_m,
    qty_motor_l  = EXCLUDED.qty_motor_l,
    qty_motor_xl = EXCLUDED.qty_motor_xl
  RETURNING *;
end;
$$;

-- --- public.create_inventory_item (dari 0126_update_inventory_rpcs.sql) ---
CREATE OR REPLACE FUNCTION public.create_inventory_item(
  p_item_name            text,
  p_unit                 text,
  p_current_stock        numeric  DEFAULT 0,
  p_min_stock_alert      numeric  DEFAULT 0,
  p_unit_cost            numeric  DEFAULT NULL,
  p_branch_id            uuid     DEFAULT NULL,
  p_purchase_unit        text     DEFAULT 'Pcs',
  p_purchase_price       numeric  DEFAULT 0,
  p_purchase_content_qty numeric  DEFAULT 1
)
RETURNS public.inventory_items
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_profile_id  uuid;
  v_role        text;
  v_branch_id   uuid;
  v_item        public.inventory_items%ROWTYPE;
  v_cost        numeric;
BEGIN
  v_profile_id := (SELECT public.current_profile_id());
  IF v_profile_id IS NULL THEN RAISE EXCEPTION 'Sesi tidak valid.'; END IF;

  IF NOT COALESCE((SELECT public.has_permission('stock.approve')), false) THEN
    RAISE EXCEPTION 'Hanya owner, maintainer, manager, kepala karyawan, atau finance yang bisa menambah item stok.';
  END IF;

  IF NULLIF(btrim(p_item_name),'') IS NULL THEN
    RAISE EXCEPTION 'Nama item wajib diisi.';
  END IF;

  -- Tentukan branch_id
  v_branch_id := COALESCE(
    p_branch_id,
    (SELECT branch_id FROM public.profiles WHERE id = v_profile_id)
  );
  IF v_branch_id IS NULL THEN RAISE EXCEPTION 'Cabang tidak ditemukan.'; END IF;

  -- Hitung unit cost otomatis jika ada kemasan beli
  IF p_purchase_price IS NOT NULL AND p_purchase_price > 0
     AND p_purchase_content_qty IS NOT NULL AND p_purchase_content_qty > 0 THEN
    v_cost := round(p_purchase_price / p_purchase_content_qty, 2);
  ELSE
    v_cost := p_unit_cost;
  END IF;

  INSERT INTO public.inventory_items (
    item_name, unit, current_stock, min_stock_alert, unit_cost, branch_id,
    purchase_unit, purchase_price, purchase_content_qty
  ) VALUES (
    btrim(p_item_name),
    COALESCE(btrim(p_unit),'pcs'),
    GREATEST(0, COALESCE(p_current_stock,0)),
    GREATEST(0, COALESCE(p_min_stock_alert,0)),
    v_cost,
    v_branch_id,
    COALESCE(NULLIF(btrim(p_purchase_unit),''), 'Pcs'),
    GREATEST(0, COALESCE(p_purchase_price,0)),
    GREATEST(0.01, COALESCE(p_purchase_content_qty,1))
  ) RETURNING * INTO v_item;

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (v_profile_id, 'stock.item_created', 'inventory_items', v_item.id,
    jsonb_build_object(
      'item_name', v_item.item_name,
      'unit', v_item.unit,
      'purchase_unit', v_item.purchase_unit,
      'purchase_price', v_item.purchase_price,
      'purchase_content_qty', v_item.purchase_content_qty,
      'unit_cost', v_item.unit_cost,
      'initial_stock', p_current_stock
    ));

  RETURN v_item;
end;
$$;

-- --- public.update_inventory_item (dari 0129_inventory_upsert_and_edit.sql) ---
CREATE OR REPLACE FUNCTION public.update_inventory_item(
  p_item_id              uuid,
  p_item_name            text,
  p_unit                 text,
  p_min_stock_alert      numeric,
  p_purchase_unit        text,
  p_purchase_price       numeric,
  p_purchase_content_qty numeric,
  p_current_stock        numeric DEFAULT NULL -- opsional jika ingin koreksi stok langsung
)
RETURNS public.inventory_items
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_profile_id uuid;
  v_role       text;
  v_item       public.inventory_items%ROWTYPE;
  v_cost       numeric;
  v_p_price    numeric;
  v_p_qty      numeric;
BEGIN
  v_profile_id := (SELECT public.current_profile_id());
  IF v_profile_id IS NULL THEN RAISE EXCEPTION 'Sesi tidak valid.'; END IF;

  IF NOT COALESCE((SELECT public.has_permission('stock.approve')), false) THEN
    RAISE EXCEPTION 'Hanya owner, manager, atau finance yang bisa mengubah item stok.';
  END IF;

  SELECT * INTO v_item FROM public.inventory_items WHERE id = p_item_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Item stok tidak ditemukan.';
  END IF;

  v_p_price := COALESCE(p_purchase_price, v_item.purchase_price, 0);
  v_p_qty   := COALESCE(p_purchase_content_qty, v_item.purchase_content_qty, 1);

  IF v_p_price > 0 AND v_p_qty > 0 THEN
    v_cost := round(v_p_price / v_p_qty, 2);
  ELSE
    v_cost := v_item.unit_cost;
  END IF;

  UPDATE public.inventory_items
  SET
    item_name            = COALESCE(NULLIF(btrim(p_item_name),''), item_name),
    unit                 = COALESCE(NULLIF(btrim(p_unit),''), unit),
    min_stock_alert      = GREATEST(0, COALESCE(p_min_stock_alert, min_stock_alert)),
    purchase_unit        = COALESCE(NULLIF(btrim(p_purchase_unit),''), purchase_unit),
    purchase_price       = v_p_price,
    purchase_content_qty = GREATEST(0.01, v_p_qty),
    unit_cost            = v_cost,
    current_stock        = CASE WHEN p_current_stock IS NOT NULL THEN GREATEST(0, p_current_stock) ELSE current_stock END,
    updated_at           = now()
  WHERE id = p_item_id
  RETURNING * INTO v_item;

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (v_profile_id, 'stock.item_updated', 'inventory_items', v_item.id,
    jsonb_build_object(
      'item_name', v_item.item_name,
      'unit', v_item.unit,
      'purchase_unit', v_item.purchase_unit,
      'purchase_price', v_item.purchase_price,
      'purchase_content_qty', v_item.purchase_content_qty,
      'unit_cost', v_item.unit_cost,
      'current_stock', v_item.current_stock
    ));

  RETURN v_item;
end;
$$;

-- --- public.record_stock_in (dari 0125_production_cost_and_packaging_unit.sql) ---
CREATE OR REPLACE FUNCTION public.record_stock_in(
  p_item_id uuid,
  p_quantity numeric,
  p_unit_cost numeric default null,
  p_note text default null::text
)
RETURNS public.inventory_items
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_profile uuid;
  v_item    public.inventory_items%rowtype;
  v_balance numeric;
  v_row     public.inventory_items%rowtype;
  v_cost    numeric := 0;
  v_total   numeric := 0;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Stok masuk hanya bisa dicatat oleh pengguna yang sudah masuk.';
  END IF;

  v_profile := (SELECT public.current_profile_id());
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'Sesi tidak valid.';
  END IF;

  IF NOT coalesce((
    SELECT public.has_permission('stock.approve')
  ), false) THEN
    RAISE EXCEPTION 'Hanya staf berwenang yang bisa mencatat stok masuk.';
  END IF;

  IF p_quantity IS NULL OR p_quantity <= 0 THEN
    RAISE EXCEPTION 'Jumlah stok masuk harus lebih dari nol.';
  END IF;

  IF p_unit_cost IS NOT NULL AND p_unit_cost < 0 THEN
    RAISE EXCEPTION 'Harga beli tidak boleh negatif.';
  END IF;

  SELECT * INTO v_item
    FROM public.inventory_items
   WHERE id = p_item_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Item stok tidak ditemukan.';
  END IF;

  IF NOT public.can_access_branch(v_item.branch_id) THEN
    RAISE EXCEPTION 'Item stok ini milik cabang lain.';
  END IF;

  v_balance := round(v_item.current_stock + p_quantity, 2);
  v_cost := COALESCE(p_unit_cost, v_item.unit_cost, 0);
  v_total := round(p_quantity * v_cost, 2);

  UPDATE public.inventory_items
     SET current_stock = v_balance,
         unit_cost = CASE
           WHEN p_unit_cost IS NULL THEN v_item.unit_cost
           ELSE round(p_unit_cost, 2)
         END,
         updated_at = now()
   WHERE id = v_item.id
  RETURNING * INTO v_row;

  INSERT INTO public.stock_logs (
    branch_id, item_id, log_type, quantity, balance_after, note, created_by,
    unit_cost, cost_amount
  )
  VALUES (
    v_item.branch_id,
    v_item.id,
    'in'::public.stock_log_type,
    round(p_quantity, 2),
    v_balance,
    nullif(btrim(coalesce(p_note, '')), ''),
    v_profile,
    v_cost,
    v_total
  );

  RETURN v_row;
end;
$function$;

-- --- public.open_stock_opname (dari 0161_opname_draft_refresh_and_delete.sql) ---
CREATE OR REPLACE FUNCTION public.open_stock_opname(
  p_branch_id uuid,
  p_period_month date,
  p_notes text DEFAULT NULL::text
)
 RETURNS stock_opnames
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_profile   uuid;
  v_role      text;
  v_month     date;
  v_existing  public.stock_opnames%rowtype;
  v_row       public.stock_opnames%rowtype;
BEGIN
  v_profile := public.current_profile_id();
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'Sesi tidak valid.';
  END IF;

  IF NOT COALESCE((SELECT public.has_permission('stock.approve')), false) THEN
    RAISE EXCEPTION 'Hanya owner, manager, maintainer, finance, atau kasir yang bisa melakukan opname.';
  END IF;

  IF NOT public.can_access_branch(p_branch_id) THEN
    RAISE EXCEPTION 'Cabang tersebut tidak dapat diakses.';
  END IF;

  v_month := date_trunc('month', p_period_month)::date;

  SELECT * INTO v_existing
  FROM public.stock_opnames
  WHERE branch_id = p_branch_id
    AND period_month = v_month
    AND opname_type = 'inventory';

  IF FOUND THEN
    IF v_existing.status = 'submitted'::public.stock_opname_status THEN
      RAISE EXCEPTION 'Opname bulan % pada cabang ini sudah dikirim.', to_char(v_month, 'MM/YYYY');
    END IF;

    IF v_existing.status = 'cancelled'::public.stock_opname_status THEN
      RAISE EXCEPTION 'Opname bulan % pada cabang ini sudah dibatalkan.', to_char(v_month, 'MM/YYYY');
    END IF;

    PERFORM public.refresh_stock_opname_draft(v_existing.id);
    RETURN v_existing;
  END IF;

  INSERT INTO public.stock_opnames (branch_id, period_month, opname_type, notes, created_by)
  VALUES (
    p_branch_id, v_month, 'inventory', nullif(btrim(coalesce(p_notes, '')), ''), v_profile
  )
  RETURNING * INTO v_row;

  INSERT INTO public.stock_opname_lines (opname_id, item_id, system_qty)
  SELECT v_row.id, i.id, i.current_stock
  FROM public.inventory_items i
  WHERE i.branch_id = p_branch_id;

  RETURN v_row;
end;
$function$;

-- --- public.open_bundle_stock_opname (dari 0161_opname_draft_refresh_and_delete.sql) ---
CREATE OR REPLACE FUNCTION public.open_bundle_stock_opname(
  p_branch_id uuid,
  p_period_month date,
  p_notes text DEFAULT NULL::text
)
 RETURNS stock_opnames
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_profile   uuid;
  v_role      text;
  v_month     date;
  v_existing  public.stock_opnames%rowtype;
  v_row       public.stock_opnames%rowtype;
BEGIN
  v_profile := public.current_profile_id();
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'Sesi tidak valid.';
  END IF;

  IF NOT COALESCE((SELECT public.has_permission('stock.approve')), false) THEN
    RAISE EXCEPTION 'Hanya owner, manager, maintainer, finance, atau kasir yang bisa melakukan opname racikan.';
  END IF;

  IF NOT public.can_access_branch(p_branch_id) THEN
    RAISE EXCEPTION 'Cabang tersebut tidak dapat diakses.';
  END IF;

  v_month := date_trunc('month', p_period_month)::date;

  SELECT * INTO v_existing
  FROM public.stock_opnames
  WHERE branch_id = p_branch_id
    AND period_month = v_month
    AND opname_type = 'bundle';

  IF FOUND THEN
    IF v_existing.status = 'submitted'::public.stock_opname_status THEN
      RAISE EXCEPTION 'Opname racikan bulan % pada cabang ini sudah dikirim.', to_char(v_month, 'MM/YYYY');
    END IF;

    IF v_existing.status = 'cancelled'::public.stock_opname_status THEN
      RAISE EXCEPTION 'Opname racikan bulan % pada cabang ini sudah dibatalkan.', to_char(v_month, 'MM/YYYY');
    END IF;

    PERFORM public.refresh_stock_opname_draft(v_existing.id);
    RETURN v_existing;
  END IF;

  INSERT INTO public.stock_opnames (branch_id, period_month, opname_type, notes, created_by)
  VALUES (
    p_branch_id, v_month, 'bundle', nullif(btrim(coalesce(p_notes, '')), ''), v_profile
  )
  RETURNING * INTO v_row;

  INSERT INTO public.stock_opname_lines (opname_id, bundle_id, system_qty)
  SELECT v_row.id, b.id, COALESCE(b.current_stock, 0)
  FROM public.bundle_items b
  WHERE b.branch_id = p_branch_id
    AND b.is_active = true;

  RETURN v_row;
end;
$function$;

-- --- public.refresh_stock_opname_draft (dari 0161_opname_draft_refresh_and_delete.sql) ---
CREATE OR REPLACE FUNCTION public.refresh_stock_opname_draft(p_opname_id uuid)
 RETURNS stock_opnames
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_profile  uuid;
  v_role     text;
  v_opname   public.stock_opnames%rowtype;
BEGIN
  v_profile := public.current_profile_id();
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'Sesi tidak valid.';
  END IF;

  IF NOT COALESCE((SELECT public.has_permission('stock.approve')), false) THEN
    RAISE EXCEPTION 'Anda tidak memiliki izin memperbarui draf opname.';
  END IF;

  SELECT * INTO v_opname FROM public.stock_opnames WHERE id = p_opname_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sesi opname tidak ditemukan.';
  END IF;

  IF NOT public.can_access_branch(v_opname.branch_id) THEN
    RAISE EXCEPTION 'Cabang tersebut tidak dapat diakses.';
  END IF;

  IF v_opname.status <> 'draft'::public.stock_opname_status THEN
    RAISE EXCEPTION 'Hanya draf opname yang dapat diperbarui stok sistemnya.';
  END IF;

  IF v_opname.opname_type = 'bundle' THEN
    UPDATE public.stock_opname_lines l
       SET system_qty = COALESCE(b.current_stock, 0)
      FROM public.bundle_items b
     WHERE l.opname_id = p_opname_id
       AND l.bundle_id = b.id;

    INSERT INTO public.stock_opname_lines (opname_id, bundle_id, system_qty)
    SELECT p_opname_id, b.id, COALESCE(b.current_stock, 0)
      FROM public.bundle_items b
     WHERE b.branch_id = v_opname.branch_id
       AND b.is_active = true
       AND NOT EXISTS (
         SELECT 1 FROM public.stock_opname_lines l
          WHERE l.opname_id = p_opname_id
            AND l.bundle_id = b.id
       );
  ELSE
    UPDATE public.stock_opname_lines l
       SET system_qty = i.current_stock
      FROM public.inventory_items i
     WHERE l.opname_id = p_opname_id
       AND l.item_id = i.id;

    INSERT INTO public.stock_opname_lines (opname_id, item_id, system_qty)
    SELECT p_opname_id, i.id, i.current_stock
      FROM public.inventory_items i
     WHERE i.branch_id = v_opname.branch_id
       AND NOT EXISTS (
         SELECT 1 FROM public.stock_opname_lines l
          WHERE l.opname_id = p_opname_id
            AND l.item_id = i.id
       );
  END IF;

  RETURN v_opname;
end;
$function$;

-- --- public.delete_stock_opname_draft (dari 0161_opname_draft_refresh_and_delete.sql) ---
CREATE OR REPLACE FUNCTION public.delete_stock_opname_draft(p_opname_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_profile  uuid;
  v_role     text;
  v_opname   public.stock_opnames%rowtype;
BEGIN
  v_profile := public.current_profile_id();
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'Sesi tidak valid.';
  END IF;

  IF NOT COALESCE((SELECT public.has_permission('stock.approve')), false) THEN
    RAISE EXCEPTION 'Anda tidak memiliki izin menghapus draf opname.';
  END IF;

  SELECT * INTO v_opname FROM public.stock_opnames WHERE id = p_opname_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sesi opname tidak ditemukan.';
  END IF;

  IF NOT public.can_access_branch(v_opname.branch_id) THEN
    RAISE EXCEPTION 'Cabang tersebut tidak dapat diakses.';
  END IF;

  IF v_opname.status <> 'draft'::public.stock_opname_status THEN
    RAISE EXCEPTION 'Hanya sesi opname berstatus draf yang dapat dihapus.';
  END IF;

  DELETE FROM public.stock_opnames
   WHERE id = p_opname_id
     AND status = 'draft'::public.stock_opname_status;

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    v_profile,
    'stock.opname.draft.deleted',
    'stock_opname',
    p_opname_id,
    jsonb_build_object(
      'branch_id', v_opname.branch_id,
      'period_month', v_opname.period_month,
      'opname_type', v_opname.opname_type
    )
  );

  RETURN true;
end;
$function$;

-- --- public.save_stock_opname_lines (dari 0021_stock_opname.sql) ---
create or replace function public.save_stock_opname_lines(
  p_opname_id uuid,
  p_lines jsonb
)
returns integer
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_profile uuid;
  v_opname  public.stock_opnames%rowtype;
  v_count   integer := 0;
  l         record;
  v_physical numeric;
begin
  if (select auth.uid()) is null then
    raise exception 'Opname hanya bisa diubah pengguna yang sudah masuk.';
  end if;

  v_profile := public.current_profile_id();
  if v_profile is null then
    raise exception 'Sesi tidak valid.';
  end if;

  if not coalesce((
    select public.has_permission('stock.approve')
  ), false) then
    raise exception 'Hanya owner, admin kasir, dan maintainer yang bisa melakukan opname.';
  end if;

  select * into v_opname from public.stock_opnames where id = p_opname_id;
  if not found then
    raise exception 'Opname tidak ditemukan.';
  end if;

  if not public.can_access_branch(v_opname.branch_id) then
    raise exception 'Opname ini milik cabang lain.';
  end if;

  if v_opname.status <> 'draft'::public.stock_opname_status then
    raise exception 'Opname ini sudah dikirim dan tidak bisa diubah lagi.';
  end if;

  if p_lines is null or jsonb_typeof(p_lines) <> 'array' then
    raise exception 'Daftar hitungan fisik tidak valid.';
  end if;

  for l in select * from jsonb_to_recordset(p_lines) as x(
    item_id uuid,
    physical_qty numeric,
    note text
  )
  loop
    v_physical := l.physical_qty;

    if v_physical is not null and v_physical < 0 then
      raise exception 'Jumlah fisik tidak boleh negatif.';
    end if;

    update public.stock_opname_lines
       set physical_qty = v_physical,
           note          = nullif(btrim(coalesce(l.note, '')), '')
     where opname_id = p_opname_id
       and item_id = l.item_id;

    if found then
      v_count := v_count + 1;
    end if;
  end loop;

  update public.stock_opnames set updated_at = now() where id = p_opname_id;

  return v_count;
end;
$function$;

-- --- public.submit_stock_opname (dari 0021_stock_opname.sql) ---
create or replace function public.submit_stock_opname(
  p_opname_id uuid,
  p_apply_adjustment boolean default true
)
returns public.stock_opnames
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_profile uuid;
  v_opname  public.stock_opnames%rowtype;
  v_row     public.stock_opnames%rowtype;
  v_missing integer;
begin
  if (select auth.uid()) is null then
    raise exception 'Opname hanya bisa dikirim pengguna yang sudah masuk.';
  end if;

  v_profile := public.current_profile_id();
  if v_profile is null then
    raise exception 'Sesi tidak valid.';
  end if;

  if not coalesce((
    select public.has_permission('stock.approve')
  ), false) then
    raise exception 'Hanya owner, admin kasir, dan maintainer yang bisa mengirim opname.';
  end if;

  select * into v_opname from public.stock_opnames where id = p_opname_id;
  if not found then
    raise exception 'Opname tidak ditemukan.';
  end if;

  if not public.can_access_branch(v_opname.branch_id) then
    raise exception 'Opname ini milik cabang lain.';
  end if;

  if v_opname.status <> 'draft'::public.stock_opname_status then
    raise exception 'Opname ini sudah diproses.';
  end if;

  select count(*) into v_missing
    from public.stock_opname_lines
   where opname_id = p_opname_id
     and physical_qty is null;

  if v_missing > 0 then
    raise exception 'Masih ada % item yang belum dihitung fisiknya.', v_missing;
  end if;

  -- Saldo sistem disegarkan pada saat kirim, lalu selisihnya dihitung
  -- terhadap hitung fisik.
  update public.stock_opname_lines l
     set system_qty = i.current_stock
    from public.inventory_items i
   where l.opname_id = p_opname_id
     and i.id = l.item_id;

  update public.stock_opname_lines
     set difference = round(physical_qty - system_qty, 2)
   where opname_id = p_opname_id;

  if coalesce(p_apply_adjustment, true) then
    -- Selisih diambil dari kolom difference yang baru dihitung, bukan dari nilai
    -- inventory_items. Bila kolom itu dibaca setelah baris diperbarui,
    -- selisihnya akan selalu nol.
    update public.inventory_items i
       set current_stock = l.physical_qty,
           updated_at = now()
      from public.stock_opname_lines l
     where l.opname_id = p_opname_id
       and l.item_id = i.id
       and l.physical_qty <> l.system_qty;

    -- Koreksi opname dicatat sebagai penyesuaian isi gudang sehingga jejaknya
    -- masih bisa dibedakan dari pembelian dan pemakaian.
    insert into public.stock_logs (
      branch_id, item_id, log_type, quantity, balance_after,
      reference_id, created_by, note
    )
    select i.branch_id,
           l.item_id,
           case when l.difference > 0
                then 'in'::public.stock_log_type
                else 'out'::public.stock_log_type end,
           abs(l.difference),
           l.physical_qty,
           p_opname_id,
           v_profile,
           'opname ' || to_char(v_opname.period_month, 'MM/YYYY')
      from public.stock_opname_lines l
      join public.inventory_items i on i.id = l.item_id
     where l.opname_id = p_opname_id
       and l.difference is distinct from 0;
  end if;

  update public.stock_opnames
     set status       = 'submitted'::public.stock_opname_status,
         submitted_by = v_profile,
         submitted_at = now(),
         updated_at   = now()
   where id = p_opname_id
  returning * into v_row;

  insert into public.activity_logs (actor_id, action, entity, entity_id, metadata)
  values (
    v_profile, 'stock.opname.submitted', 'stock_opname', p_opname_id,
    jsonb_build_object(
      'period', to_char(v_opname.period_month, 'YYYY-MM'),
      'apply_adjustment', coalesce(p_apply_adjustment, true)
    )
  );

  return v_row;
end;
$function$;

-- --- public.cancel_stock_opname (dari 0021_stock_opname.sql) ---
create or replace function public.cancel_stock_opname(p_opname_id uuid)
returns public.stock_opnames
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_profile uuid;
  v_opname  public.stock_opnames%rowtype;
  v_row     public.stock_opnames%rowtype;
begin
  if (select auth.uid()) is null then
    raise exception 'Opname hanya bisa dibatalkan pengguna yang sudah masuk.';
  end if;

  v_profile := public.current_profile_id();
  if v_profile is null then
    raise exception 'Sesi tidak valid.';
  end if;

  if not coalesce((
    select public.has_permission('stock.approve')
  ), false) then
    raise exception 'Hanya owner, admin kasir, dan maintainer yang bisa membatalkan opname.';
  end if;

  select * into v_opname from public.stock_opnames where id = p_opname_id;
  if not found then
    raise exception 'Opname tidak ditemukan.';
  end if;

  if not public.can_access_branch(v_opname.branch_id) then
    raise exception 'Opname ini milik cabang lain.';
  end if;

  if v_opname.status <> 'draft'::public.stock_opname_status then
    raise exception 'Opname yang sudah dikirim tidak bisa dibatalkan.';
  end if;

  update public.stock_opnames
     set status     = 'cancelled'::public.stock_opname_status,
         updated_at = now()
   where id = p_opname_id
  returning * into v_row;

  return v_row;
end;
$function$;

-- --- public.save_bundle_opname_lines (dari 0134_bundle_stock_opname_and_period.sql) ---
CREATE OR REPLACE FUNCTION public.save_bundle_opname_lines(
  p_opname_id uuid,
  p_lines jsonb
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_profile   uuid;
  v_role      text;
  v_opname    public.stock_opnames%rowtype;
  v_count     integer := 0;
  l           record;
  v_physical  numeric;
BEGIN
  v_profile := public.current_profile_id();
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'Sesi tidak valid.';
  END IF;

  IF NOT COALESCE((SELECT public.has_permission('stock.approve')), false) THEN
    RAISE EXCEPTION 'Hanya owner, manager, maintainer, finance, atau kasir yang bisa menyimpan opname racikan.';
  END IF;

  SELECT * INTO v_opname FROM public.stock_opnames WHERE id = p_opname_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Opname tidak ditemukan.';
  END IF;

  IF NOT public.can_access_branch(v_opname.branch_id) THEN
    RAISE EXCEPTION 'Opname ini milik cabang lain.';
  END IF;

  IF v_opname.status <> 'draft'::public.stock_opname_status THEN
    RAISE EXCEPTION 'Opname ini sudah dikirim dan tidak bisa diubah lagi.';
  END IF;

  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' THEN
    RAISE EXCEPTION 'Daftar hitungan fisik tidak valid.';
  END IF;

  FOR l IN SELECT * FROM jsonb_to_recordset(p_lines) AS x(
    bundle_id uuid,
    physical_qty numeric,
    note text
  )
  LOOP
    v_physical := l.physical_qty;

    IF v_physical IS NOT NULL AND v_physical < 0 THEN
      RAISE EXCEPTION 'Jumlah fisik tidak boleh negatif.';
    END IF;

    UPDATE public.stock_opname_lines
    SET physical_qty = v_physical,
        note         = nullif(btrim(coalesce(l.note, '')), '')
    WHERE opname_id = p_opname_id
      AND bundle_id = l.bundle_id;

    IF FOUND THEN
      v_count := v_count + 1;
    END IF;
  END LOOP;

  UPDATE public.stock_opnames SET updated_at = now() WHERE id = p_opname_id;

  RETURN v_count;
end;
$function$;

-- --- public.submit_bundle_stock_opname (dari 0134_bundle_stock_opname_and_period.sql) ---
CREATE OR REPLACE FUNCTION public.submit_bundle_stock_opname(
  p_opname_id uuid,
  p_apply_adjustment boolean default true
)
RETURNS public.stock_opnames
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_profile   uuid;
  v_role      text;
  v_opname    public.stock_opnames%rowtype;
  v_row       public.stock_opnames%rowtype;
  v_missing   integer;
BEGIN
  v_profile := public.current_profile_id();
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'Sesi tidak valid.';
  END IF;

  IF NOT COALESCE((SELECT public.has_permission('stock.approve')), false) THEN
    RAISE EXCEPTION 'Hanya owner, manager, maintainer, finance, atau kasir yang bisa mengirim opname racikan.';
  END IF;

  SELECT * INTO v_opname FROM public.stock_opnames WHERE id = p_opname_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Opname tidak ditemukan.';
  END IF;

  IF NOT public.can_access_branch(v_opname.branch_id) THEN
    RAISE EXCEPTION 'Opname ini milik cabang lain.';
  END IF;

  IF v_opname.status <> 'draft'::public.stock_opname_status THEN
    RAISE EXCEPTION 'Opname ini sudah diproses.';
  END IF;

  SELECT count(*) INTO v_missing
  FROM public.stock_opname_lines
  WHERE opname_id = p_opname_id
    AND physical_qty IS NULL;

  IF v_missing > 0 THEN
    RAISE EXCEPTION 'Masih ada % racikan yang belum dihitung fisiknya.', v_missing;
  END IF;

  -- Segarkan saldo sistem terbaru lalu hitung selisih
  UPDATE public.stock_opname_lines l
  SET system_qty = b.current_stock
  FROM public.bundle_items b
  WHERE l.opname_id = p_opname_id
    AND b.id = l.bundle_id;

  UPDATE public.stock_opname_lines
  SET difference = round(physical_qty - system_qty, 2)
  WHERE opname_id = p_opname_id;

  IF coalesce(p_apply_adjustment, true) THEN
    -- Update saldo racikan langsung
    UPDATE public.bundle_items b
    SET current_stock = l.physical_qty
    FROM public.stock_opname_lines l
    WHERE l.opname_id = p_opname_id
      AND l.bundle_id = b.id
      AND l.physical_qty <> l.system_qty;

    -- Catat penyesuaian ke stock_logs
    INSERT INTO public.stock_logs (
      branch_id, item_id, bundle_id, log_type, quantity, balance_after,
      reference_id, created_by, note
    )
    SELECT
      b.branch_id,
      NULL,
      l.bundle_id,
      CASE WHEN l.difference > 0 THEN 'in'::public.stock_log_type ELSE 'out'::public.stock_log_type END,
      abs(l.difference),
      l.physical_qty,
      p_opname_id,
      v_profile,
      'Opname fisik racikan ' || to_char(v_opname.period_month, 'MM/YYYY') || coalesce(' - ' || l.note, '')
    FROM public.stock_opname_lines l
    JOIN public.bundle_items b ON b.id = l.bundle_id
    WHERE l.opname_id = p_opname_id
      AND l.difference IS DISTINCT FROM 0;
  END IF;

  UPDATE public.stock_opnames
  SET status       = 'submitted'::public.stock_opname_status,
      submitted_by = v_profile,
      submitted_at = now(),
      updated_at   = now()
  WHERE id = p_opname_id
  RETURNING * INTO v_row;

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    v_profile, 'stock.opname.bundle.submitted', 'stock_opname', p_opname_id,
    jsonb_build_object(
      'period', to_char(v_opname.period_month, 'YYYY-MM'),
      'opname_type', 'bundle',
      'apply_adjustment', coalesce(p_apply_adjustment, true)
    )
  );

  RETURN v_row;
end;
$function$;

-- --- public.opname_bundle (dari 0132_bundle_stock_complete_workflow.sql) ---
CREATE OR REPLACE FUNCTION public.opname_bundle(
  p_bundle_id     uuid,
  p_physical_qty  numeric,
  p_note          text DEFAULT NULL
)
RETURNS numeric
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_role        text;
  v_profile_id  uuid;
  v_bundle      record;
  v_diff        numeric;
  v_new_stock   numeric;
BEGIN
  v_profile_id := public.current_profile_id();
  IF NOT COALESCE((SELECT public.has_permission('stock.approve')), false) THEN
    RAISE EXCEPTION 'Hanya manager, finance, maintainer, atau owner yang dapat melakukan opname racikan.';
  END IF;

  IF p_physical_qty IS NULL OR p_physical_qty < 0 THEN
    RAISE EXCEPTION 'Stok fisik tidak boleh bernilai negatif.';
  END IF;

  SELECT * INTO v_bundle
  FROM public.bundle_items
  WHERE id = p_bundle_id AND is_active = true;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Racikan tidak ditemukan.';
  END IF;

  v_diff := p_physical_qty - COALESCE(v_bundle.current_stock, 0);

  -- Update stok fisik racikan
  UPDATE public.bundle_items
  SET current_stock = p_physical_qty
  WHERE id = p_bundle_id
  RETURNING current_stock INTO v_new_stock;

  -- Catat log opname jika ada selisih
  IF v_diff != 0 THEN
    INSERT INTO public.stock_logs (
      branch_id, item_id, bundle_id, log_type, quantity, balance_after,
      reference_id, created_by, note, unit_cost, cost_amount
    ) VALUES (
      v_bundle.branch_id,
      NULL,
      v_bundle.id,
      CASE WHEN v_diff > 0 THEN 'in'::public.stock_log_type ELSE 'out'::public.stock_log_type END,
      ABS(v_diff),
      v_new_stock,
      v_bundle.id,
      v_profile_id,
      'Opname fisik racikan ' || v_bundle.bundle_name || ': fisik ' || p_physical_qty || ' ' || v_bundle.unit ||
        ' (selisih ' || CASE WHEN v_diff > 0 THEN '+' ELSE '' END || v_diff || ' ' || v_bundle.unit || ')' ||
        CASE WHEN p_note IS NOT NULL AND p_note != '' THEN ' - ' || p_note ELSE '' END,
      NULL,
      NULL
    );
  END IF;

  RETURN v_new_stock;
end;
$$;

-- --- public.opname_bundle_batch (dari 0133_fix_bundle_record_operator_and_batch_opname.sql) ---
CREATE OR REPLACE FUNCTION public.opname_bundle_batch(
  p_items jsonb, -- array of { bundle_id: uuid, physical_qty: numeric, note?: text }
  p_general_note text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_role          text;
  v_profile_id    uuid;
  v_row           record;
  v_bundle        record;
  v_diff          numeric;
  v_updated_count integer := 0;
BEGIN
  v_profile_id := public.current_profile_id();
  IF NOT COALESCE((SELECT public.has_permission('stock.approve')), false) THEN
    RAISE EXCEPTION 'Hanya manager, finance, maintainer, atau owner yang dapat melakukan opname racikan.';
  END IF;

  FOR v_row IN
    SELECT x.bundle_id, x.physical_qty, x.note
    FROM jsonb_to_recordset(p_items) AS x(bundle_id uuid, physical_qty numeric, note text)
  LOOP
    IF v_row.bundle_id IS NULL OR v_row.physical_qty IS NULL OR v_row.physical_qty < 0 THEN
      CONTINUE;
    END IF;

    SELECT * INTO v_bundle
    FROM public.bundle_items
    WHERE id = v_row.bundle_id AND is_active = true;

    IF NOT FOUND THEN
      CONTINUE;
    END IF;

    v_diff := v_row.physical_qty - COALESCE(v_bundle.current_stock, 0);

    -- Update stok fisik
    UPDATE public.bundle_items
    SET current_stock = v_row.physical_qty
    WHERE id = v_row.bundle_id;

    v_updated_count := v_updated_count + 1;

    -- Catat log opname jika ada selisih
    IF v_diff != 0 THEN
      INSERT INTO public.stock_logs (
        branch_id, item_id, bundle_id, log_type, quantity, balance_after,
        reference_id, created_by, note
      ) VALUES (
        v_bundle.branch_id,
        NULL,
        v_bundle.id,
        CASE WHEN v_diff > 0 THEN 'in'::public.stock_log_type ELSE 'out'::public.stock_log_type END,
        ABS(v_diff),
        v_row.physical_qty,
        v_bundle.id,
        v_profile_id,
        'Opname fisik racikan ' || v_bundle.bundle_name || ': fisik ' || v_row.physical_qty || ' ' || v_bundle.unit ||
          ' (selisih ' || CASE WHEN v_diff > 0 THEN '+' ELSE '' END || v_diff || ' ' || v_bundle.unit || ')' ||
          CASE WHEN v_row.note IS NOT NULL AND v_row.note != '' THEN ' - ' || v_row.note
               WHEN p_general_note IS NOT NULL AND p_general_note != '' THEN ' - ' || p_general_note
               ELSE '' END
      );
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'updated_count', v_updated_count
  );
end;
$$;

-- --- public.set_bundle_definition (dari 0133_fix_bundle_record_operator_and_batch_opname.sql) ---
CREATE OR REPLACE FUNCTION public.set_bundle_definition(
  p_branch_id     uuid,
  p_bundle_name   text,
  p_unit          text,
  p_description   text DEFAULT NULL,
  p_components    jsonb DEFAULT '[]'::jsonb,
  p_output_qty    numeric DEFAULT 1,
  p_bundle_id     uuid DEFAULT NULL,
  p_current_stock numeric DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_role          text;
  v_branch_id     uuid;
  v_bundle_id     uuid;
  v_clean_unit    text;
  v_old_stock     numeric;
  v_profile_id    uuid;
BEGIN
  v_profile_id := public.current_profile_id();
  SELECT branch_id INTO v_branch_id FROM public.profiles WHERE id = v_profile_id;
  IF NOT COALESCE((SELECT public.has_permission('stock.approve')), false) THEN
    RAISE EXCEPTION 'Hanya owner, manager, maintainer, dan finance yang dapat mengelola racikan.';
  END IF;

  -- Normalisasi unit: ml, gr, pcs
  v_clean_unit := LOWER(TRIM(COALESCE(p_unit, 'ml')));
  IF v_clean_unit NOT IN ('ml', 'gr', 'pcs') THEN
    v_clean_unit := 'ml';
  END IF;

  -- Fallback branch_id jika kosong
  v_branch_id := COALESCE(p_branch_id, v_branch_id);
  IF v_branch_id IS NULL THEN
    SELECT id INTO v_branch_id FROM public.branches WHERE is_active = true LIMIT 1;
  END IF;

  IF p_bundle_id IS NOT NULL THEN
    -- Ambil stok lama
    SELECT current_stock INTO v_old_stock FROM public.bundle_items WHERE id = p_bundle_id;

    -- Update racikan yang sudah ada
    UPDATE public.bundle_items
    SET
      bundle_name   = TRIM(p_bundle_name),
      unit          = v_clean_unit,
      output_qty    = GREATEST(COALESCE(p_output_qty, 1), 0.01),
      description   = TRIM(p_description),
      current_stock = COALESCE(p_current_stock, current_stock),
      is_active     = true
    WHERE id = p_bundle_id
    RETURNING id INTO v_bundle_id;

    -- Jika stok fisik diubah langsung melalui modal edit, catat ke stock_logs
    IF p_current_stock IS NOT NULL AND v_old_stock IS DISTINCT FROM p_current_stock THEN
      INSERT INTO public.stock_logs (
        branch_id, item_id, bundle_id, log_type, quantity, balance_after,
        reference_id, created_by, note
      ) VALUES (
        v_branch_id,
        NULL,
        v_bundle_id,
        CASE WHEN p_current_stock >= COALESCE(v_old_stock, 0) THEN 'in'::public.stock_log_type ELSE 'out'::public.stock_log_type END,
        ABS(p_current_stock - COALESCE(v_old_stock, 0)),
        p_current_stock,
        v_bundle_id,
        v_profile_id,
        'Koreksi stok fisik via edit racikan: dari ' || COALESCE(v_old_stock, 0) || ' ke ' || p_current_stock || ' ' || v_clean_unit
      );
    END IF;

  ELSE
    -- Upsert by (bundle_name, branch_id)
    INSERT INTO public.bundle_items (
      branch_id, bundle_name, unit, output_qty, current_stock, description, is_active
    )
    VALUES (
      v_branch_id,
      TRIM(p_bundle_name),
      v_clean_unit,
      GREATEST(COALESCE(p_output_qty, 1), 0.01),
      COALESCE(p_current_stock, 0),
      TRIM(p_description),
      true
    )
    ON CONFLICT (bundle_name, branch_id)
    DO UPDATE SET
      unit          = EXCLUDED.unit,
      output_qty    = EXCLUDED.output_qty,
      current_stock = CASE WHEN p_current_stock IS NOT NULL THEN EXCLUDED.current_stock ELSE bundle_items.current_stock END,
      description   = EXCLUDED.description,
      is_active     = true
    RETURNING id INTO v_bundle_id;
  END IF;

  -- Hapus komponen lama lalu insert komponen baru memakai jsonb_to_recordset
  -- AMAN & TYPE-SAFE: Menghindari error 'operator does not exist: record ->> unknown'
  DELETE FROM public.bundle_components WHERE bundle_id = v_bundle_id;

  INSERT INTO public.bundle_components (bundle_id, item_id, quantity)
  SELECT
    v_bundle_id,
    x.item_id,
    x.quantity
  FROM jsonb_to_recordset(p_components) AS x(item_id uuid, quantity numeric);

  RETURN v_bundle_id;
end;
$$;

-- --- public.delete_bundle (dari 0144_fix_hard_delete_recipes_and_cleanup_old_data.sql) ---
CREATE OR REPLACE FUNCTION public.delete_bundle(p_bundle_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_role text;
BEGIN
  IF NOT COALESCE((SELECT public.has_permission('stock.approve')), false) THEN
    RAISE EXCEPTION 'Hanya owner, manager, maintainer, dan finance yang dapat menghapus racikan.';
  END IF;

  -- 1. Hapus relasi di resep jasa (service_material_recipes)
  DELETE FROM public.service_material_recipes WHERE bundle_item_id = p_bundle_id;

  -- 2. Hapus relasi komponen bahan baku racikan (bundle_components)
  DELETE FROM public.bundle_components WHERE bundle_id = p_bundle_id;

  -- 3. Hapus relasi opname dan klaim
  DELETE FROM public.stock_claims WHERE bundle_id = p_bundle_id;
  DELETE FROM public.stock_opname_lines WHERE bundle_id = p_bundle_id;
  DELETE FROM public.stock_logs WHERE bundle_id = p_bundle_id;

  -- 4. Hard delete master racikan agar tidak menyisakan data yatim / hantu di backend
  DELETE FROM public.bundle_items WHERE id = p_bundle_id;
end;
$$;

-- --- public.confirm_bundle_claim (dari 0132_bundle_stock_complete_workflow.sql) ---
CREATE OR REPLACE FUNCTION public.confirm_bundle_claim(p_claim_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_role        text;
  v_profile_id  uuid;
  v_claim       record;
  v_bundle      record;
  v_comp        record;
  v_needed      numeric;
  v_current     numeric;
  v_added_stock numeric;
  v_total_cost  numeric := 0;
  v_balance     numeric;
BEGIN
  v_profile_id := public.current_profile_id();
  IF NOT COALESCE((SELECT public.has_permission('stock.approve')), false) THEN
    RAISE EXCEPTION 'Hanya manager, finance, maintainer, atau owner yang dapat menyetujui pengajuan racikan.';
  END IF;

  -- Ambil klaim
  SELECT * INTO v_claim
  FROM public.stock_claims
  WHERE id = p_claim_id AND bundle_id IS NOT NULL AND status = 'pending';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pengajuan racikan tidak ditemukan atau sudah diproses.';
  END IF;

  -- Ambil data bundle
  SELECT * INTO v_bundle
  FROM public.bundle_items
  WHERE id = v_claim.bundle_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Data master racikan tidak ditemukan.';
  END IF;

  -- ========================================================
  -- KASUS A: PRODUKSI RACIKAN (claim_type = 'produce')
  -- Ini SATU-SATUNYA trigger yang memotong stok utama dan menambah stok racikan!
  -- ========================================================
  IF v_claim.claim_type = 'produce' THEN
    -- Loop komponen: validasi kecukupan stok bahan baku & potong
    FOR v_comp IN
      SELECT bc.item_id, bc.quantity, ii.current_stock, ii.item_name, ii.unit, ii.unit_cost
      FROM public.bundle_components bc
      JOIN public.inventory_items ii ON ii.id = bc.item_id
      WHERE bc.bundle_id = v_claim.bundle_id
    LOOP
      v_needed := v_comp.quantity * v_claim.quantity;
      v_current := COALESCE(v_comp.current_stock, 0);

      IF v_current < v_needed THEN
        RAISE EXCEPTION 'Stok bahan baku % tidak cukup. Tersedia: % %, dibutuhkan: % %.',
          v_comp.item_name,
          v_current, v_comp.unit,
          v_needed, v_comp.unit;
      END IF;

      -- Kurangi stok bahan baku gudang
      UPDATE public.inventory_items
      SET current_stock = current_stock - v_needed
      WHERE id = v_comp.item_id
      RETURNING current_stock INTO v_balance;

      -- Hitung total cost
      IF v_comp.unit_cost IS NOT NULL THEN
        v_total_cost := v_total_cost + (v_needed * v_comp.unit_cost);
      END IF;

      -- Log pemotongan bahan baku di stock_logs
      INSERT INTO public.stock_logs (
        branch_id, item_id, bundle_id, log_type, quantity, balance_after,
        reference_id, created_by, note, unit_cost, cost_amount
      ) VALUES (
        v_claim.branch_id,
        v_comp.item_id,
        v_bundle.id,
        'out'::public.stock_log_type,
        v_needed,
        v_balance,
        v_claim.id,
        v_profile_id,
        'Bahan baku untuk produksi racikan ' || v_bundle.bundle_name || ' (' || v_claim.quantity || ' batch)',
        v_comp.unit_cost,
        CASE WHEN v_comp.unit_cost IS NOT NULL THEN v_needed * v_comp.unit_cost ELSE NULL END
      );
    END LOOP;

    -- Tambah stok fisik racikan jadi: (output_qty * quantity)
    v_added_stock := COALESCE(v_bundle.output_qty, 1) * v_claim.quantity;
    UPDATE public.bundle_items
    SET current_stock = current_stock + v_added_stock
    WHERE id = v_claim.bundle_id
    RETURNING current_stock INTO v_balance;

    -- Log penambahan stok fisik racikan
    INSERT INTO public.stock_logs (
      branch_id, item_id, bundle_id, log_type, quantity, balance_after,
      reference_id, created_by, note, unit_cost, cost_amount
    ) VALUES (
      v_claim.branch_id,
      NULL,
      v_claim.bundle_id,
      'in'::public.stock_log_type,
      v_added_stock,
      v_balance,
      v_claim.id,
      v_profile_id,
      'Hasil produksi racikan jadi: +' || v_added_stock || ' ' || v_bundle.unit || ' (' || v_claim.quantity || ' batch)',
      CASE WHEN v_added_stock > 0 AND v_total_cost > 0 THEN v_total_cost / v_added_stock ELSE NULL END,
      v_total_cost
    );

  -- ========================================================
  -- KASUS B: KLAIM PEMAKAIAN RACIKAN (claim_type = 'use')
  -- Mengambil racikan jadi yang sudah tersedia di rak.
  -- TIDAK memotong bahan baku! Hanya memotong current_stock racikan.
  -- ========================================================
  ELSE
    v_current := COALESCE(v_bundle.current_stock, 0);
    IF v_current < v_claim.quantity THEN
      RAISE EXCEPTION 'Stok racikan % tidak cukup. Tersedia: % %, diminta: % %.',
        v_bundle.bundle_name,
        v_current, v_bundle.unit,
        v_claim.quantity, v_bundle.unit;
    END IF;

    -- Kurangi stok racikan
    UPDATE public.bundle_items
    SET current_stock = current_stock - v_claim.quantity
    WHERE id = v_claim.bundle_id
    RETURNING current_stock INTO v_balance;

    -- Log pemakaian racikan
    INSERT INTO public.stock_logs (
      branch_id, item_id, bundle_id, log_type, quantity, balance_after,
      reference_id, created_by, note, unit_cost, cost_amount
    ) VALUES (
      v_claim.branch_id,
      NULL,
      v_claim.bundle_id,
      'out'::public.stock_log_type,
      v_claim.quantity,
      v_balance,
      COALESCE(v_claim.order_id, v_claim.id),
      v_profile_id,
      'Klaim pemakaian racikan ' || v_bundle.bundle_name || 
        CASE WHEN v_claim.order_id IS NOT NULL THEN ' (Order #' || SUBSTRING(v_claim.order_id::text, 1, 8) || ')' ELSE '' END ||
        CASE WHEN v_claim.note IS NOT NULL AND v_claim.note != '' THEN ' - ' || v_claim.note ELSE '' END,
      NULL,
      NULL
    );
  END IF;

  -- Update status klaim menjadi disetujui (confirmed)
  UPDATE public.stock_claims
  SET status = 'confirmed', confirmed_by = v_profile_id, confirmed_at = now()
  WHERE id = p_claim_id;
end;
$$;

-- --- public.bulk_import_inventory (dari 0129_inventory_upsert_and_edit.sql) ---
CREATE OR REPLACE FUNCTION public.bulk_import_inventory(
  p_items    jsonb,   -- [{item_name, unit, current_stock, min_stock_alert, purchase_unit, purchase_price, purchase_content_qty, unit_cost}]
  p_branch_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_profile_id uuid;
  v_role       text;
  v_branch_id  uuid;
  v_item       jsonb;
  v_imported   int := 0;
  v_skipped    int := 0;
  v_errors     jsonb := '[]'::jsonb;
  v_name       text;
  v_p_price    numeric;
  v_p_qty      numeric;
  v_cost       numeric;
  v_cur_stock  numeric;
  v_min_alert  numeric;
BEGIN
  v_profile_id := (SELECT public.current_profile_id());
  IF NOT COALESCE((SELECT public.has_permission('data.import')), false) THEN
    RAISE EXCEPTION 'Hanya owner, maintainer, manager, atau finance yang bisa bulk import stok.';
  END IF;

  v_branch_id := COALESCE(p_branch_id,
    (SELECT branch_id FROM public.profiles WHERE id = v_profile_id));
  IF v_branch_id IS NULL THEN
    RAISE EXCEPTION 'Cabang tidak ditentukan.';
  END IF;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
  LOOP
    v_name := btrim(COALESCE(v_item->>'item_name',''));
    IF v_name = '' THEN
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;

    v_p_price   := COALESCE((v_item->>'purchase_price')::numeric, 0);
    v_p_qty     := GREATEST(0.01, COALESCE((v_item->>'purchase_content_qty')::numeric, 1));
    v_cur_stock := GREATEST(0, COALESCE((v_item->>'current_stock')::numeric, 0));
    v_min_alert := GREATEST(0, COALESCE((v_item->>'min_stock_alert')::numeric, 0));

    -- Otomatis hitung unit_cost dari harga beli / isi kemasan
    IF v_p_price > 0 AND v_p_qty > 0 THEN
      v_cost := round(v_p_price / v_p_qty, 2);
    ELSE
      v_cost := NULLIF((v_item->>'unit_cost')::numeric, 0);
    END IF;

    BEGIN
      INSERT INTO public.inventory_items (
        item_name, unit, current_stock, min_stock_alert, unit_cost, branch_id,
        purchase_unit, purchase_price, purchase_content_qty
      )
      VALUES (
        v_name,
        COALESCE(NULLIF(btrim(v_item->>'unit'),''),'pcs'),
        v_cur_stock,
        v_min_alert,
        v_cost,
        v_branch_id,
        COALESCE(NULLIF(btrim(v_item->>'purchase_unit'),''),'Pcs'),
        v_p_price,
        v_p_qty
      )
      ON CONFLICT (item_name, branch_id) DO UPDATE SET
        current_stock        = EXCLUDED.current_stock,
        min_stock_alert      = EXCLUDED.min_stock_alert,
        purchase_unit        = EXCLUDED.purchase_unit,
        purchase_price       = EXCLUDED.purchase_price,
        purchase_content_qty = EXCLUDED.purchase_content_qty,
        unit_cost            = EXCLUDED.unit_cost,
        unit                 = EXCLUDED.unit,
        updated_at           = now();

      v_imported := v_imported + 1;
    EXCEPTION WHEN OTHERS THEN
      v_errors := v_errors || jsonb_build_object('item', v_name, 'error', SQLERRM);
      v_skipped := v_skipped + 1;
    END;
  END LOOP;

  RETURN jsonb_build_object('imported', v_imported, 'skipped', v_skipped, 'errors', v_errors);
end;
$$;

-- --- public.bulk_import_cash_flow (dari 0110_sprint7_bulk_cashflow.sql) ---
CREATE OR REPLACE FUNCTION public.bulk_import_cash_flow(
  p_rows      jsonb,   -- [{type,amount,category,description,payment_method,created_at}]
  p_branch_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_profile_id uuid;
  v_role       text;
  v_branch_id  uuid;
  v_row        jsonb;
  v_imported   int := 0;
  v_skipped    int := 0;
  v_errors     jsonb := '[]'::jsonb;
BEGIN
  v_profile_id := (SELECT public.current_profile_id());
  IF NOT COALESCE((SELECT public.has_permission('data.import')), false) THEN
    RAISE EXCEPTION 'Hanya owner, maintainer, atau finance yang bisa import kas historis.';
  END IF;
  v_branch_id := COALESCE(p_branch_id,
    (SELECT branch_id FROM public.profiles WHERE id = v_profile_id));

  FOR v_row IN SELECT * FROM jsonb_array_elements(p_rows)
  LOOP
    BEGIN
      INSERT INTO public.cash_flow (
        type, amount, category, description, payment_method, branch_id, created_by,
        created_at
      ) VALUES (
        COALESCE(v_row->>'type','in')::public.cash_flow_type,
        GREATEST(0, (v_row->>'amount')::numeric),
        COALESCE(NULLIF(btrim(v_row->>'category'),''),'Lainnya'),
        NULLIF(btrim(COALESCE(v_row->>'description','')),''),
        COALESCE(v_row->>'payment_method','cash')::public.payment_method,
        v_branch_id,
        v_profile_id,
        COALESCE(NULLIF(v_row->>'created_at','')::timestamptz, now())
      );
      v_imported := v_imported + 1;
    EXCEPTION WHEN OTHERS THEN
      v_errors := v_errors || jsonb_build_object('row', v_row, 'error', SQLERRM);
      v_skipped := v_skipped + 1;
    END;
  END LOOP;

  RETURN jsonb_build_object('imported', v_imported, 'skipped', v_skipped, 'errors', v_errors);
end;
$$;

-- --- public.create_branch (dari 0035_branch_creation_and_independent_active_flag.sql) ---
CREATE OR REPLACE FUNCTION public.create_branch(
  p_branch_name text,
  p_address text DEFAULT '',
  p_latitude numeric DEFAULT NULL::numeric,
  p_longitude numeric DEFAULT NULL::numeric,
  p_radius_meters numeric DEFAULT 30,
  p_open_time time DEFAULT '07:30'::time,
  p_close_time time DEFAULT '21:00'::time,
  p_office_open_time time DEFAULT '10:00'::time,
  p_office_close_time time DEFAULT '18:00'::time,
  p_face_match_threshold double precision DEFAULT 0.8
)
RETURNS public.branches
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_profile uuid;
  v_name   text;
  v_row    public.branches%rowtype;
  v_ambang double precision;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Cabang hanya bisa dibuat pengguna yang sudah masuk.';
  END IF;

  v_profile := (SELECT public.current_profile_id());
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'Sesi tidak valid.';
  END IF;

  IF NOT COALESCE((
    SELECT public.has_permission('branch.manage')
  ), false) THEN
    RAISE EXCEPTION 'Hanya owner dan maintainer yang bisa membuat cabang baru.';
  END IF;

  v_name := NULLIF(btrim(COALESCE(p_branch_name, '')), '');
  IF v_name IS NULL THEN
    RAISE EXCEPTION 'Nama cabang wajib diisi.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.branches WHERE lower(branch_name) = lower(v_name)
  ) THEN
    RAISE EXCEPTION 'Sudah ada cabang bernama "%".', v_name;
  END IF;

  IF p_close_time <= p_open_time THEN
    RAISE EXCEPTION 'Jam tutup harus lebih besar dari jam buka.';
  END IF;

  IF p_office_close_time <= p_office_open_time THEN
    RAISE EXCEPTION 'Jam pulang kantor harus lebih besar dari jam masuk kantor.';
  END IF;

  IF p_latitude IS NOT NULL OR p_longitude IS NOT NULL THEN
    IF p_latitude IS NULL OR p_longitude IS NULL THEN
      RAISE EXCEPTION 'Isi latitude dan longitude, atau kosongkan keduanya.';
    END IF;

    IF p_latitude < -90 OR p_latitude > 90 THEN
      RAISE EXCEPTION 'Latitude harus antara -90 sampai 90.';
    END IF;

    IF p_longitude < -180 OR p_longitude > 180 THEN
      RAISE EXCEPTION 'Longitude harus antara -180 sampai 180.';
    END IF;

    IF p_latitude = 0 AND p_longitude = 0 THEN
      RAISE EXCEPTION 'Koordinat 0,0 bukan lokasi workshop.';
    END IF;
  END IF;

  IF p_radius_meters IS NULL OR p_radius_meters < 5 OR p_radius_meters > 5000 THEN
    RAISE EXCEPTION 'Radius geofence harus antara 5 sampai 5000 meter.';
  END IF;

  v_ambang := COALESCE(p_face_match_threshold, 0.8);
  IF v_ambang < 0.5 OR v_ambang > 0.99 THEN
    RAISE EXCEPTION 'Ambang kecocokan wajah harus antara 0,5 sampai 0,99.';
  END IF;

  INSERT INTO public.branches (
    branch_name, address, latitude, longitude, geofence_radius_meters,
    operating_open_time, operating_close_time,
    office_open_time, office_close_time, face_match_threshold, is_active
  ) VALUES (
    v_name, COALESCE(NULLIF(btrim(COALESCE(p_address, '')), ''), ''),
    p_latitude, p_longitude, p_radius_meters,
    p_open_time, p_close_time,
    p_office_open_time, p_office_close_time, v_ambang, true
  )
  RETURNING * INTO v_row;

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    v_profile, 'branch.created', 'branches', v_row.id,
    jsonb_build_object(
      'nama', v_name,
      'latitude', p_latitude,
      'longitude', p_longitude,
      'radius', p_radius_meters,
      'lapangan', p_open_time::text || '-' || p_close_time::text,
      'kantor', p_office_open_time::text || '-' || p_office_close_time::text
    )
  );

  RETURN v_row;
end;
$function$;

-- --- public.update_branch_settings (dari 0035_branch_creation_and_independent_active_flag.sql) ---
CREATE OR REPLACE FUNCTION public.update_branch_settings(
  p_branch_id uuid,
  p_branch_name text,
  p_address text,
  p_latitude numeric DEFAULT NULL::numeric,
  p_longitude numeric DEFAULT NULL::numeric,
  p_radius_meters numeric DEFAULT NULL::numeric,
  p_open_time time DEFAULT NULL::time,
  p_close_time time DEFAULT NULL::time,
  p_set_coordinates boolean DEFAULT false,
  p_is_active boolean DEFAULT NULL::boolean
)
RETURNS branches
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_profile  uuid;
  v_branch   public.branches%rowtype;
  v_name     text;
  v_latitude numeric;
  v_longitude numeric;
  v_row      public.branches%rowtype;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Konfigurasi cabang hanya bisa diubah pengguna yang sudah masuk.';
  END IF;

  v_profile := (SELECT public.current_profile_id());
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'Sesi tidak valid.';
  END IF;

  IF NOT COALESCE((
    SELECT public.has_permission('branch.manage')
  ), false) THEN
    RAISE EXCEPTION 'Hanya owner dan maintainer yang bisa mengubah konfigurasi cabang.';
  END IF;

  SELECT * INTO v_branch FROM public.branches WHERE id = p_branch_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cabang tidak ditemukan.';
  END IF;

  v_name := NULLIF(btrim(coalesce(p_branch_name, '')), '');
  IF v_name IS NULL THEN
    RAISE EXCEPTION 'Nama cabang wajib diisi.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.branches b
     WHERE lower(b.branch_name) = lower(v_name)
       AND b.id <> p_branch_id
  ) THEN
    RAISE EXCEPTION 'Sudah ada cabang bernama "%".', v_name;
  END IF;

  IF p_open_time IS NOT NULL AND p_close_time IS NOT NULL THEN
    IF p_close_time <= p_open_time THEN
      RAISE EXCEPTION 'Jam tutup harus lebih besar dari jam buka.';
    END IF;
  END IF;

  IF COALESCE(p_set_coordinates, false) THEN
    IF p_latitude IS NULL OR p_longitude IS NULL THEN
      RAISE EXCEPTION 'Latitude dan longitude wajib diisi saat geofence diaktifkan.';
    END IF;

    IF p_latitude < -90 OR p_latitude > 90 THEN
      RAISE EXCEPTION 'Latitude harus antara -90 sampai 90.';
    END IF;

    IF p_longitude < -180 OR p_longitude > 180 THEN
      RAISE EXCEPTION 'Longitude harus antara -180 sampai 180.';
    END IF;

    IF p_latitude = 0 AND p_longitude = 0 THEN
      RAISE EXCEPTION 'Koordinat 0,0 bukan lokasi workshop.';
    END IF;

    v_latitude := p_latitude;
    v_longitude := p_longitude;
  ELSE
    v_latitude := NULL;
    v_longitude := NULL;
  END IF;

  IF v_latitude IS NOT NULL THEN
    IF p_radius_meters IS NULL OR p_radius_meters < 5 OR p_radius_meters > 5000 THEN
      RAISE EXCEPTION 'Radius geofence harus antara 5 sampai 5000 meter.';
    END IF;
  END IF;

  UPDATE public.branches
     SET branch_name            = v_name,
         address                = COALESCE(NULLIF(btrim(COALESCE(p_address, '')), ''), ''),
         latitude               = v_latitude,
         longitude              = v_longitude,
         geofence_radius_meters = CASE
                                   WHEN v_latitude IS NULL THEN 30
                                   ELSE round(p_radius_meters, 2)
                                 END,
         operating_open_time    = COALESCE(p_open_time, v_branch.operating_open_time),
         operating_close_time   = COALESCE(p_close_time, v_branch.operating_close_time),
         updated_at             = now()
   WHERE id = p_branch_id
  RETURNING * INTO v_row;

  /*
   * Sakelar aktif sengaja tidak ikut di sini.
   *
   * Sebelumnya sakelar ini ikut di parameter yang sama, dan kalau dimatikan
   * sementara masih ada staf, seluruh permintaan ditolak. Nama, deskripsi,
   * dan koordinat ikut hilang padahal tidak ada hubungannya dengan staffing.
   * Sekarang keduanya terpisah: perubahan data selalu tersimpan, dan hanya
   *status aktif yang punya syarat sendiri lewat set_branch_active.
   */
  IF p_is_active IS NOT NULL AND p_is_active <> v_branch.is_active THEN
    PERFORM public.set_branch_active(p_branch_id, p_is_active);
    SELECT * INTO v_row FROM public.branches WHERE id = p_branch_id;
  END IF;

  RETURN v_row;
end;
$function$;

-- --- public.update_branch_office_hours (dari 0032_branch_office_hours_editor.sql) ---
CREATE OR REPLACE FUNCTION public.update_branch_office_hours(
  p_branch_id  uuid,
  p_open_time  time,
  p_close_time time
)
RETURNS public.branches
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_lapangan_buka  time;
  v_lapangan_tutup time;
  v_row           public.branches%rowtype;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Konfigurasi cabang hanya bisa diubah pengguna yang sudah masuk.';
  END IF;

  IF (SELECT public.current_profile_id()) IS NULL THEN
    RAISE EXCEPTION 'Sesi tidak valid.';
  END IF;

  IF NOT COALESCE((
    SELECT public.has_permission('branch.manage')
  ), false) THEN
    RAISE EXCEPTION 'Hanya owner dan maintainer yang bisa mengubah jam kerja kantor.';
  END IF;

  IF p_open_time IS NULL OR p_close_time IS NULL THEN
    RAISE EXCEPTION 'Jam masuk dan jam pulang kantor wajib diisi.';
  END IF;

  -- Jam pulang harus setelah jam masuk. Kalau tidak, siapa pun yang punya
  -- jadwal kantor akan selalu tercatat terlambat sepanjang hari.
  IF p_close_time <= p_open_time THEN
    RAISE EXCEPTION 'Jam pulang kantor harus setelah jam masuk. Sekarang jam masuk % dan jam pulang %.',
      p_open_time::text, p_close_time::text;
  END IF;

  SELECT b.operating_open_time, b.operating_close_time
    INTO v_lapangan_buka, v_lapangan_tutup
    FROM public.branches b
   WHERE b.id = p_branch_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cabang tidak ditemukan.';
  END IF;

  -- Jam kantor yang sama persis dengan jam lapangan membuat
  -- pilihan jadwal tidak berarti apa-apa, jadi itu ditolak lebih awal
  -- dengan pesan yang jelas.
  IF p_open_time = v_lapangan_buka AND p_close_time = v_lapangan_tutup THEN
    RAISE EXCEPTION
      'Jam kantor sama dengan jam lapangan. Kalau memang begitu, tidak perlu dipisah.';
  END IF;

  UPDATE public.branches
     SET office_open_time = p_open_time,
         office_close_time = p_close_time,
         updated_at = now()
   WHERE id = p_branch_id
  RETURNING * INTO v_row;

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    (SELECT public.current_profile_id()),
    'branch.office_hours_changed', 'branches', p_branch_id,
    jsonb_build_object(
      'kantor_masuk', p_open_time::text,
      'kantor_pulang', p_close_time::text,
      'lapangan_masuk', v_lapangan_buka::text,
      'lapangan_pulang', v_lapangan_tutup::text
    )
  );

  RETURN v_row;
end;
$function$;

-- --- public.set_branch_active (dari 0035_branch_creation_and_independent_active_flag.sql) ---
CREATE OR REPLACE FUNCTION public.set_branch_active(
  p_branch_id uuid,
  p_active    boolean
)
RETURNS public.branches
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_staff integer;
  v_row   public.branches%rowtype;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Konfigurasi cabang hanya bisa diubah pengguna yang sudah masuk.';
  END IF;

  IF NOT COALESCE((
    SELECT public.has_permission('branch.manage')
  ), false) THEN
    RAISE EXCEPTION 'Hanya owner dan maintainer yang bisa mengubah status cabang.';
  END IF;

  IF NOT p_active THEN
    SELECT count(*) INTO v_staff
      FROM public.profiles
     WHERE branch_id = p_branch_id
       AND is_active;

    IF v_staff > 0 THEN
      -- Pinat ada di daftar siapa, supaya tidak hanya jumurnya.
      RAISE EXCEPTION 'Cabang masih punya % staf aktif: %. Pindahkan mereka ke cabang lain atau nonaktifkan akunnya lebih dulu.',
        v_staff,
        (SELECT string_agg(pp.full_name, ', ' ORDER BY pp.full_name)
           FROM public.profiles pp
          WHERE pp.branch_id = p_branch_id AND pp.is_active);
    END IF;
  END IF;

  UPDATE public.branches
     SET is_active = p_active, updated_at = now()
   WHERE id = p_branch_id
  RETURNING * INTO v_row;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cabang tidak ditemukan.';
  END IF;

  RETURN v_row;
end;
$function$;

-- --- public.delete_branch (dari 0121_delete_branch_and_status_info.sql) ---
CREATE OR REPLACE FUNCTION public.delete_branch(
  p_branch_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_branch_count integer;
  v_staff_count integer;
  v_order_count integer;
  v_cash_count integer;
  v_invoice_count integer;
  v_stock_count integer;
  v_branch_name text;
BEGIN
  -- 1. Verifikasi autentikasi
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Aksi hanya bisa dilakukan oleh pengguna yang sudah masuk.';
  END IF;

  -- 2. Verifikasi role (Hanya owner & maintainer)
  IF NOT COALESCE((
    SELECT public.has_permission('branch.manage')
  ), false) THEN
    RAISE EXCEPTION 'Hanya owner dan maintainer yang memiliki wewenang untuk menghapus cabang.';
  END IF;

  -- 3. Cek apakah cabang ada
  SELECT branch_name INTO v_branch_name FROM public.branches WHERE id = p_branch_id;
  IF v_branch_name IS NULL THEN
    RAISE EXCEPTION 'Cabang tidak ditemukan.';
  END IF;

  -- 4. Minimal harus ada 1 cabang di sistem
  SELECT count(*) INTO v_branch_count FROM public.branches;
  IF v_branch_count <= 1 THEN
    RAISE EXCEPTION 'Tidak dapat menghapus cabang terakhir. Sistem memerlukan minimal satu cabang.';
  END IF;

  -- 5. Cek apakah masih ada staf terikat (aktif maupun nonaktif)
  SELECT count(*) INTO v_staff_count FROM public.profiles WHERE branch_id = p_branch_id;
  IF v_staff_count > 0 THEN
    RAISE EXCEPTION 'Cabang masih memiliki % staf terikat. Pindahkan atau ubah penempatan cabang staf tersebut terlebih dahulu.', v_staff_count;
  END IF;

  -- 6. Cek riwayat order (orders)
  SELECT count(*) INTO v_order_count FROM public.orders WHERE branch_id = p_branch_id;
  IF v_order_count > 0 THEN
    RAISE EXCEPTION 'Cabang "%" sudah memiliki % riwayat transaksi order. Untuk menjaga integritas data keuangan dan garansi pelanggan, cabang ini tidak dapat dihapus permanen. Silakan gunakan opsi Tutup Permanen (Nonaktifkan).', v_branch_name, v_order_count;
  END IF;

  -- 7. Cek riwayat arus kas (cash_flow)
  SELECT count(*) INTO v_cash_count FROM public.cash_flow WHERE branch_id = p_branch_id;
  IF v_cash_count > 0 THEN
    RAISE EXCEPTION 'Cabang "%" memiliki riwayat pembukuan arus kas. Gunakan opsi Tutup Permanen (Nonaktifkan) agar audit keuangan tetap utuh.', v_branch_name;
  END IF;

  -- 8. Cek riwayat invoice
  SELECT count(*) INTO v_invoice_count FROM public.invoices WHERE branch_id = p_branch_id;
  IF v_invoice_count > 0 THEN
    RAISE EXCEPTION 'Cabang "%" memiliki riwayat invoice/faktur. Gunakan opsi Tutup Permanen (Nonaktifkan).', v_branch_name;
  END IF;

  -- 9. Cek riwayat klaim stok
  SELECT count(*) INTO v_stock_count FROM public.stock_claims WHERE branch_id = p_branch_id;
  IF v_stock_count > 0 THEN
    RAISE EXCEPTION 'Cabang "%" memiliki riwayat klaim stok inventaris. Gunakan opsi Tutup Permanen (Nonaktifkan).', v_branch_name;
  END IF;

  -- 10. Hapus cabang (tabel berelasi seperti attendance, stock_opnames, shift_handoffs memiliki ON DELETE CASCADE)
  DELETE FROM public.branches WHERE id = p_branch_id;

  RETURN true;
end;
$function$;

-- --- public.set_branch_location (dari 0023_security_hardening.sql) ---
CREATE OR REPLACE FUNCTION public.set_branch_location(
  p_branch_id       uuid,
  p_latitude        numeric,
  p_longitude       numeric,
  p_radius_meters   numeric DEFAULT 30
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_branch public.branches%rowtype;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Lokasi cabang hanya dapat diubah oleh pengguna yang sudah masuk.';
  END IF;

  IF NOT COALESCE(public.has_permission('attendance.manage_location'), false) THEN
    RAISE EXCEPTION 'Hanya owner atau maintainer yang dapat mengubah lokasi cabang.';
  END IF;

  IF NOT COALESCE(public.can_access_branch(p_branch_id), false)
     AND NOT COALESCE(public.has_permission('branch.switch'), false) THEN
    RAISE EXCEPTION 'Cabang di luar cakupan Anda.';
  END IF;

  IF p_latitude IS NULL OR p_longitude IS NULL THEN
    RAISE EXCEPTION 'Koordinat wajib diisi.';
  END IF;

  IF p_latitude < -90 OR p_latitude > 90
     OR p_longitude < -180 OR p_longitude > 180 THEN
    RAISE EXCEPTION 'Koordinat di luar rentang geografis yang valid.';
  END IF;

  -- Batas atas 5 km. Nilai yang lebih besar membatalkan fungsi geofence, jadi
  -- tidak boleh bisa diminta, bukan hanya tidak ditampilkan di UI.
  IF p_radius_meters IS NULL OR p_radius_meters < 5 OR p_radius_meters > 5000 THEN
    RAISE EXCEPTION 'Radius geofence harus antara 5 sampai 5000 meter.';
  END IF;

  UPDATE public.branches
     SET latitude = p_latitude,
         longitude = p_longitude,
         geofence_radius_meters = p_radius_meters,
         updated_at = now()
   WHERE id = p_branch_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cabang tidak ditemukan.';
  END IF;
end;
$function$;

-- --- public.create_staff_profile (dari 0089_fix_gen_salt_search_path.sql) ---
CREATE OR REPLACE FUNCTION public.create_staff_profile(
    p_full_name text,
    p_email text,
    p_password text,
    p_phone_number text DEFAULT NULL,
    p_date_of_birth date DEFAULT NULL,
    p_branch_id uuid DEFAULT NULL,
    p_role user_role DEFAULT 'karyawan'::user_role,
    p_work_schedule work_schedule DEFAULT 'field'::work_schedule,
    p_is_active boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_actor       uuid;
    v_actor_role  public.user_role;
    v_profile_id  uuid;
    v_auth_user   uuid;
    v_profile     public.profiles%rowtype;
BEGIN
    -- 1. Authorization: hanya maintainer/owner
    v_actor := public.current_profile_id();
    IF v_actor IS NULL THEN RAISE EXCEPTION 'Sesi tidak valid.'; END IF;
    SELECT role INTO v_actor_role FROM public.profiles WHERE id = v_actor;
    IF NOT COALESCE((SELECT public.has_permission('staff.manage')), false) THEN
        RAISE EXCEPTION 'Hanya maintainer/owner yang bisa menambah staf.';
    END IF;

    -- 2. Validasi input
    IF p_full_name IS NULL OR trim(p_full_name) = '' THEN RAISE EXCEPTION 'Nama lengkap wajib diisi.'; END IF;
    IF p_email IS NULL OR trim(p_email) = '' THEN RAISE EXCEPTION 'Email wajib diisi.'; END IF;
    IF p_email !~* '^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$' THEN RAISE EXCEPTION 'Format email tidak valid.'; END IF;
    IF p_password IS NULL OR length(p_password) < 8 THEN RAISE EXCEPTION 'Password minimal 8 karakter.'; END IF;
    IF p_date_of_birth IS NOT NULL AND p_date_of_birth > CURRENT_DATE THEN RAISE EXCEPTION 'Tanggal lahir tidak boleh di masa depan.'; END IF;

    -- Branch access check
    IF p_branch_id IS NOT NULL AND NOT public.can_access_branch(p_branch_id) THEN
        RAISE EXCEPTION 'Cabang tujuan tidak dapat diakses.';
    END IF;

    -- Create auth user - FIX: gunakan extensions.gen_salt('bf') eksplisit
    INSERT INTO auth.users (instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_user_meta_data, created_at, updated_at, confirmation_token)
    VALUES ('00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', lower(p_email), crypt(p_password, extensions.gen_salt('bf')), NOW(), jsonb_build_object('full_name', p_full_name), NOW(), NOW(), '') RETURNING id INTO v_auth_user;

    -- Fallback branch_id
    IF p_branch_id IS NULL THEN
        SELECT branch_id INTO p_branch_id FROM public.profiles WHERE id = public.current_profile_id();
    END IF;

    -- Create profile
    INSERT INTO public.profiles (id, auth_id, full_name, email, phone_number, date_of_birth, role, branch_id, work_schedule, is_active, created_at, updated_at)
    VALUES (v_auth_user, v_auth_user, p_full_name, lower(p_email), p_phone_number, p_date_of_birth, p_role, p_branch_id, p_work_schedule, p_is_active, NOW(), NOW())
    RETURNING * INTO v_profile;

    -- Activity log
    INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
    VALUES (public.current_profile_id(), 'staff.create', 'profile', v_auth_user, jsonb_build_object('full_name', p_full_name, 'email', p_email, 'role', p_role));

    RETURN jsonb_build_object('profile', to_jsonb(v_profile), 'auth_user_id', v_auth_user);
end;
$$;

-- --- public.update_staff_profile (dari 0105_fix_staff_update_delete.sql) ---
CREATE OR REPLACE FUNCTION public.update_staff_profile(
  p_profile_id    uuid,
  p_role          public.user_role DEFAULT NULL,
  p_branch_id     uuid DEFAULT NULL,
  p_is_active     boolean DEFAULT NULL,
  p_work_schedule public.work_schedule DEFAULT NULL,
  p_default_off_day integer DEFAULT NULL
)
RETURNS public.profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_caller_id   uuid;
  v_caller_role public.user_role;
  v_target      public.profiles%ROWTYPE;
BEGIN
  v_caller_id := (SELECT public.current_profile_id());
  IF v_caller_id IS NULL THEN RAISE EXCEPTION 'Sesi tidak valid.'; END IF;

  SELECT role INTO v_caller_role FROM public.profiles WHERE id = v_caller_id;

  IF NOT COALESCE((SELECT public.has_permission('staff.manage')), false) THEN
    RAISE EXCEPTION 'Hanya owner, maintainer, atau manager yang boleh mengubah profil staf.';
  END IF;

  SELECT * INTO v_target FROM public.profiles WHERE id = p_profile_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Profil tidak ditemukan.'; END IF;

  -- Hanya owner/maintainer yang boleh ubah role
  IF p_role IS NOT NULL AND p_role <> v_target.role THEN
    IF NOT COALESCE((SELECT public.has_permission('staff.manage')), false) THEN
      RAISE EXCEPTION 'Hanya owner dan maintainer yang boleh mengubah jabatan/role staf.';
    END IF;
  END IF;

  -- Manager tidak boleh edit profil owner/maintainer
  IF v_caller_role NOT IN ('owner','maintainer') AND v_target.role IN ('owner','maintainer') THEN
    RAISE EXCEPTION 'Manager tidak bisa mengubah profil owner atau maintainer.';
  END IF;

  UPDATE public.profiles SET
    role            = COALESCE(p_role, role),
    branch_id       = COALESCE(p_branch_id, branch_id),
    is_active       = COALESCE(p_is_active, is_active),
    work_schedule   = COALESCE(p_work_schedule, work_schedule),
    default_off_day = COALESCE(p_default_off_day, default_off_day),
    updated_at      = now()
  WHERE id = p_profile_id
  RETURNING * INTO v_target;

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    v_caller_id, 'staff.update', 'profile', p_profile_id,
    jsonb_build_object(
      'caller_role', v_caller_role,
      'changes', jsonb_strip_nulls(jsonb_build_object(
        'role', p_role, 'branch_id', p_branch_id,
        'is_active', p_is_active, 'work_schedule', p_work_schedule
      ))
    )
  );

  RETURN v_target;
end;
$$;

-- --- public.delete_staff_profile (dari 0105_fix_staff_update_delete.sql) ---
CREATE OR REPLACE FUNCTION public.delete_staff_profile(
  p_profile_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_caller_id   uuid;
  v_caller_role public.user_role;
  v_target      public.profiles%ROWTYPE;
BEGIN
  v_caller_id := (SELECT public.current_profile_id());
  IF v_caller_id IS NULL THEN RAISE EXCEPTION 'Sesi tidak valid.'; END IF;

  SELECT role INTO v_caller_role FROM public.profiles WHERE id = v_caller_id;

  IF NOT COALESCE((SELECT public.has_permission('staff.manage')), false) THEN
    RAISE EXCEPTION 'Hanya owner dan maintainer yang boleh menghapus akun staf.';
  END IF;

  IF p_profile_id = v_caller_id THEN
    RAISE EXCEPTION 'Tidak bisa menghapus akun sendiri.';
  END IF;

  SELECT * INTO v_target FROM public.profiles WHERE id = p_profile_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Profil tidak ditemukan.'; END IF;

  IF v_target.role = 'owner' AND v_caller_role <> 'maintainer' THEN
    RAISE EXCEPTION 'Hanya maintainer yang bisa menghapus akun owner.';
  END IF;

  -- Activity log sebelum hapus
  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    v_caller_id, 'staff.delete', 'profile', p_profile_id,
    jsonb_build_object(
      'deleted_name', v_target.full_name,
      'deleted_role', v_target.role::text,
      'caller_role',  v_caller_role::text
    )
  );

  -- Hapus semua data terkait secara berurutan (FK constraints)
  -- 1. Notifikasi yang dibuat oleh user ini
  DELETE FROM public.notifications    WHERE created_by = p_profile_id;
  -- 2. Notifikasi yang ditujukan ke user ini
  DELETE FROM public.notifications    WHERE recipient_id = p_profile_id;
  -- 3. Attendance logs
  DELETE FROM public.attendance_logs  WHERE profile_id = p_profile_id;
  -- 4. Time off requests
  DELETE FROM public.time_off_requests WHERE profile_id = p_profile_id;
  -- 5. Kas titipan (set null â€” bukan hapus, agar rekam jejak kas tetap ada)
  UPDATE public.orders SET
    cash_hold_profile_id = NULL
  WHERE cash_hold_profile_id = p_profile_id;
  -- 6. Order team members
  DELETE FROM public.order_team_members WHERE profile_id = p_profile_id;
  -- 7. Hapus profil (CASCADE akan handle sisanya)
  DELETE FROM public.profiles WHERE id = p_profile_id;

end;
$$;

-- --- public.reset_staff_face (dari 0148_fix_face_registration_and_reset.sql) ---
CREATE OR REPLACE FUNCTION public.reset_staff_face(p_profile_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_reviewer   uuid;
  v_role       text;
  v_target_name text;
BEGIN
  v_reviewer := public.current_profile_id();
  IF v_reviewer IS NULL THEN
    RAISE EXCEPTION 'Sesi tidak valid.' USING errcode = '42501';
  END IF;

  IF NOT COALESCE((SELECT public.has_permission('staff.manage')), false) THEN
    RAISE EXCEPTION 'Hanya owner atau maintainer yang dapat mereset data wajah.';
  END IF;

  SELECT full_name INTO v_target_name FROM public.profiles WHERE id = p_profile_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profil staf tidak ditemukan.';
  END IF;

  -- Kosongkan seluruh data wajah
  UPDATE public.profiles
     SET face_descriptor          = NULL,
         face_reference_photo_url = NULL,
         face_registered_at       = NULL,
         face_verification        = NULL,
         face_review_note         = NULL,
         face_reviewed_at         = NULL,
         face_reviewed_by         = NULL,
         updated_at               = now()
   WHERE id = p_profile_id;

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    v_reviewer,
    'profile.face_reset',
    'profiles',
    p_profile_id,
    jsonb_build_object('target_name', v_target_name)
  );

  INSERT INTO public.notifications (recipient_id, title, body, category, payload)
  VALUES (
    p_profile_id,
    'Data Wajah Direset',
    'Data wajah Anda telah direset oleh maintainer. Silakan daftarkan ulang wajah Anda di menu Absensi.',
    'account',
    jsonb_build_object('action', 'face_reset')
  );

  RETURN true;
end;
$$;

-- --- public.pending_face_registrations (dari 0030_face_reviewer_role_and_handover.sql) ---
CREATE OR REPLACE FUNCTION public.pending_face_registrations()
RETURNS TABLE(
  profile_id              uuid,
  full_name               text,
  role                    user_role,
  branch_name             text,
  face_verification       face_verification_status,
  face_review_note        text,
  registered_at           timestamptz,
  reference_photo_url     text,
  has_descriptor          boolean
)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Daftar verifikasi wajah hanya bisa dibaca pengguna yang sudah masuk.';
  END IF;

  -- Owner ikutzulolkong, sama seperti maintainer. Sebelumnya owner terkunci di
  -- fungsi padahal halamannya terbuka untuknya.
  IF NOT COALESCE((
    SELECT public.has_permission('staff.manage')
  ), false) THEN
    RAISE EXCEPTION 'Daftar verifikasi wajah hanya bisa dibaca oleh owner atau maintainer.';
  END IF;

  RETURN QUERY
  SELECT p.id,
         p.full_name::text,
         p.role,
         b.branch_name::text,
         COALESCE(p.face_verification, 'pending'::public.face_verification_status),
         p.face_review_note::text,
         COALESCE(p.face_registered_at, p.updated_at),
         p.face_reference_photo_url::text,
         (p.face_descriptor IS NOT NULL)
    FROM public.profiles p
    LEFT JOIN public.branches b ON b.id = p.branch_id
   WHERE p.face_descriptor IS NOT NULL
   ORDER BY
     CASE COALESCE(p.face_verification, 'pending'::public.face_verification_status)
       WHEN 'pending' THEN 0
       WHEN 'rejected' THEN 1
       ELSE 2
     END,
     p.full_name;
end;
$function$;

-- --- public.review_staff_face (dari 0030_face_reviewer_role_and_handover.sql) ---
CREATE OR REPLACE FUNCTION public.review_staff_face(
  p_profile_id uuid,
  p_approved boolean,
  p_note text DEFAULT NULL
) RETURNS profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_reviewer uuid;
  v_target   public.profiles%rowtype;
  v_row      public.profiles%rowtype;
  v_status   public.face_verification_status;
  v_note     text;
  v_mandiri  boolean;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Verifikasi wajah hanya bisa dilakukan pengguna yang sudah masuk.';
  END IF;

  v_reviewer := public.current_profile_id();
  IF v_reviewer IS NULL THEN
    RAISE EXCEPTION 'Sesi tidak valid.';
  END IF;

  IF NOT COALESCE((
    SELECT public.has_permission('staff.manage')
  ), false) THEN
    RAISE EXCEPTION 'Verifikasi wajah hanya bisa dilakukan oleh owner atau maintainer.';
  END IF;

  SELECT * INTO v_target FROM public.profiles WHERE id = p_profile_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profil staf tidak ditemukan.';
  END IF;

  -- Self-review diizinkan. Diworkshop dengan satu orangQB maintainer,
  -- melarangnya membuat maintainer tidak bisa absen sama sekali. Yang
  -- berubah adalah pencatatannya:self-review selalu ditandai di jejak audit
  -- supaya penyimpangan ini terlihat.
  v_mandiri := (v_target.id = v_reviewer);

  IF v_target.face_descriptor IS NULL THEN
    RAISE EXCEPTION 'Staf ini belum mendaftarkan sampel wajah.';
  END IF;

  IF NOT v_target.is_active THEN
    RAISE EXCEPTION 'Akun staf ini sedang tidak aktif.';
  END IF;

  v_status := CASE
                WHEN p_approved THEN 'approved'::public.face_verification_status
                ELSE 'rejected'::public.face_verification_status
              END;

  v_note := NULLIF(btrim(coalesce(p_note, '')), '');

  IF NOT p_approved AND v_note IS NULL THEN
    RAISE EXCEPTION 'Penolakan wajib disertai alasan yang bisa dibaca staf.';
  END IF;

  UPDATE public.profiles
     SET face_verification = v_status,
         face_reviewed_by  = v_reviewer,
         face_reviewed_at  = now(),
         face_review_note  = v_note,
         updated_at        = now()
   WHERE id = p_profile_id
  RETURNING * INTO v_row;

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    v_reviewer,
    'profile.face_review.' || v_status::text,
    'profiles', p_profile_id,
    jsonb_build_object('status', v_status::text, 'note', v_note, 'self_review', v_mandiri)
  );

  INSERT INTO public.notifications (recipient_id, title, body, category, payload)
  VALUES (
    p_profile_id,
    CASE WHEN p_approved THEN 'Wajah Anda disetujui' ELSE 'Wajah Anda ditolak' END,
    CASE WHEN p_approved
         THEN 'Sampel wajah Anda sudah diverifikasi. Anda dapat melakukan absensi.'
         ELSE 'Sampel wajah Anda ditolak. Alasan: ' || COALESCE(v_note, '-') ||
              '. Silakan mendaftarkan ulang di halaman absensi.'
    END,
    'account',
    jsonb_build_object('face_status', v_status::text)
  );

  RETURN v_row;
end;
$function$;

-- --- public.get_attendance_audit (dari 0031_work_schedule_and_attendance_retention.sql) ---
CREATE OR REPLACE FUNCTION public.get_attendance_audit(
  p_from date,
  p_to   date
)
RETURNS TABLE(
  profile_id     uuid,
  full_name      text,
  role           user_role,
  branch_name    text,
  work_schedule  public.work_schedule,
  date           date,
  clock_in       timestamptz,
  clock_out      timestamptz,
  status         text,
  late_minutes   integer,
  late_reason    text,
  face_score     numeric,
  liveness       boolean,
  expected_open  time,
  expected_close time,
  notes          text
)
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

  -- Cegah satu permintaan menarik seluruh riwayat.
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
   ORDER BY a.date DESC, p.full_name;
end;
$function$;

-- --- public.set_work_schedule (dari 0031_work_schedule_and_attendance_retention.sql) ---
CREATE OR REPLACE FUNCTION public.set_work_schedule(
  p_profile_id uuid,
  p_schedule  public.work_schedule,
  p_note      text DEFAULT NULL
) RETURNS public.profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_row        public.profiles%rowtype;
  v_aktor      uuid;
  v_cabang     uuid;
  v_lama       public.work_schedule;
  v_lama_nama  text;
  v_baru_nama  text;
  v_buka_lama  time;
  v_buka_baru  time;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Jadwal kerja hanya bisa diubah oleh pengguna yang sudah masuk.';
  END IF;

  v_aktor := public.current_profile_id();
  IF NOT COALESCE((
    SELECT public.has_permission('attendance.audit')
  ), false) THEN
    RAISE EXCEPTION 'Jadwal kerja hanya bisa diubah oleh owner atau maintainer.';
  END IF;

  SELECT p.work_schedule INTO v_lama FROM public.profiles p WHERE p.id = p_profile_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profil staf tidak ditemukan.';
  END IF;

  UPDATE public.profiles
     SET work_schedule = p_schedule, updated_at = now()
   WHERE id = p_profile_id
  RETURNING * INTO v_row;

  v_cabang := v_row.branch_id;

  -- resolve_schedule mengembalikan TABLE, jadi kolomnya diambil tanpa awalan
  -- alias. Menulis s.open_time akan gagal karena tidak ada tabel alias s.
  SELECT open_time INTO v_buka_lama FROM public.resolve_schedule(v_cabang, v_lama);
  SELECT open_time INTO v_buka_baru FROM public.resolve_schedule(v_cabang, p_schedule);

  v_lama_nama := CASE WHEN v_lama = 'office' THEN 'kantor 10-18' ELSE 'lapangan 07:30-21' END;
  v_baru_nama := CASE WHEN p_schedule = 'office' THEN 'kantor 10-18' ELSE 'lapangan 07:30-21' END;

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    v_aktor, 'profile.work_schedule_changed', 'profiles', p_profile_id,
    jsonb_build_object(
      'nama', v_row.full_name::text,
      'dari', v_lama::text, 'ke', p_schedule::text,
      'jam_buka_sebelumnya', v_buka_lama::text,
      'jam_buka_sekarang', v_buka_baru::text,
      'catatan', p_note
    )
  );

  RETURN v_row;
end;
$function$;

-- --- public.adjust_off_in_lieu_balance (dari 0122_off_in_lieu_tabungan_libur.sql) ---
CREATE OR REPLACE FUNCTION public.adjust_off_in_lieu_balance(
  p_profile_id uuid,
  p_change_amount int,
  p_reason text
)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_actor_role public.user_role;
  v_actor_profile uuid;
  v_cur_bal int;
  v_new_bal int;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Aksi hanya bisa dilakukan oleh pengguna yang masuk.';
  END IF;

  v_actor_profile := (SELECT public.current_profile_id());
  v_actor_role := (SELECT public.current_user_role());

  IF NOT COALESCE((SELECT public.has_permission('time_off.decide')), false) THEN
    RAISE EXCEPTION 'Hanya owner, maintainer, atau manager yang boleh menyesuaikan saldo tabungan libur.';
  END IF;

  IF p_change_amount = 0 THEN
    RAISE EXCEPTION 'Jumlah penyesuaian tidak boleh nol.';
  END IF;

  SELECT off_in_lieu_balance INTO v_cur_bal FROM public.profiles WHERE id = p_profile_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profil staf tidak ditemukan.';
  END IF;

  v_new_bal := v_cur_bal + p_change_amount;
  IF v_new_bal < 0 THEN
    RAISE EXCEPTION 'Saldo tidak boleh menjadi negatif (Saldo saat ini: %).', v_cur_bal;
  END IF;

  UPDATE public.profiles SET off_in_lieu_balance = v_new_bal WHERE id = p_profile_id;

  INSERT INTO public.off_in_lieu_logs (
    profile_id, change_amount, previous_balance, new_balance, reason, created_by
  ) VALUES (
    p_profile_id, p_change_amount, v_cur_bal, v_new_bal,
    COALESCE(NULLIF(btrim(p_reason), ''), 'Penyesuaian manual oleh manajemen'),
    v_actor_profile
  );

  RETURN v_new_bal;
end;
$$;

-- --- public.guard_time_off_decision (dari 0058_time_off_decision_actor.sql) ---
create or replace function public.guard_time_off_decision()
returns trigger
language plpgsql
set search_path to ''
as $function$
begin
  IF coalesce(public.current_jwt_role(), '') in ('service_role', 'postgres') THEN
    RETURN NEW;
  END IF;

  -- Penarikan oleh pemohon sendiri: status jadi cancelled dan kolom
  -- penolakan dikosongkan.
  IF NEW.status = 'cancelled'::public.time_off_status THEN
    IF OLD.profile_id <> (SELECT public.current_profile_id()) THEN
      RAISE EXCEPTION 'Pengajuan hanya dapat dibatalkan oleh pemohonnya.';
    END IF;
    IF OLD.status <> 'pending'::public.time_off_status THEN
      RAISE EXCEPTION 'Pengajuan ini sudah diputuskan dan tidak dapat ditarik lagi.';
    END IF;
    NEW.approver_id := NULL;
    NEW.decided_at := NULL;
    NEW.cancelled_by := OLD.profile_id;
    NEW.cancelled_at := now();
    RETURN NEW;
  END IF;

  -- Penolakan oleh pemohon sendiri tidak lagi dipakai; ditolak agar tidak ada
  -- dua jalan untuk hal yang sama.
  IF NEW.status = 'rejected'::public.time_off_status THEN
    IF OLD.profile_id = (SELECT public.current_profile_id()) THEN
      RAISE EXCEPTION 'Menarik pengajuan sendiri memakai status batal, bukan ditolak.';
    END IF;
  END IF;

  -- Selain itu hanya owner dan maintainer yang boleh memutuskan.
  IF OLD.profile_id = (SELECT public.current_profile_id()) THEN
    RAISE EXCEPTION 'Pengajuan hanya dapat dibatalkan oleh pemohonnya.';
  END IF;

  IF NOT COALESCE((SELECT public.has_permission('time_off.decide')), false) THEN
    RAISE EXCEPTION 'Hanya owner dan maintainer yang bisa memutuskan pengajuan.';
  END IF;

  IF OLD.status <> 'pending'::public.time_off_status THEN
    RAISE EXCEPTION 'Pengajuan ini sudah diputuskan dan tidak dapat diubah lagi.';
  END IF;

  -- Jejak keputusan selalu berasal dari sesi yang bertindak.
  IF NEW.status IN ('approved'::public.time_off_status,
                    'rejected'::public.time_off_status) THEN
    NEW.approver_id := (SELECT public.current_profile_id());
    NEW.decided_at := now();
  END IF;

  RETURN NEW;
end;
$function$;

-- --- public.create_warranty_claim (dari 0039_warranty_claim_served_status.sql) ---
CREATE OR REPLACE FUNCTION public.create_warranty_claim(
  p_order_id           uuid,
  p_problem_description text,
  p_proof_photo_url    text DEFAULT NULL
)
RETURNS public.warranty_claims
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_profile   uuid;
  v_branch_id uuid;
  v_order     public.orders%rowtype;
  v_warranty  public.warranties%rowtype;
  v_today     date := (now() AT TIME ZONE 'Asia/Jakarta')::date;
  v_row       public.warranty_claims%rowtype;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Klaim garansi hanya bisa diajukan oleh pengguna yang sudah masuk.';
  END IF;

  IF NOT COALESCE((SELECT (public.has_permission('warranty.manage') OR public.has_permission('pos.create'))), false) THEN
    RAISE EXCEPTION 'Hanya owner, admin kasir, dan maintainer yang bisa mengajukan klaim garansi.';
  END IF;

  v_profile := (SELECT public.current_profile_id());
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'Sesi tidak valid.';
  END IF;

  v_branch_id := (SELECT p.branch_id FROM public.profiles p WHERE p.id = v_profile);

  IF length(btrim(coalesce(p_problem_description, ''))) < 10 THEN
    RAISE EXCEPTION 'Detail keluhan minimal 10 karakter.';
  END IF;

  SELECT * INTO v_order FROM public.orders o WHERE o.id = p_order_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order tidak ditemukan.';
  END IF;

  IF v_order.status NOT IN (
    'completed'::public.order_status,
    'menunggu_diambil'::public.order_status,
    'diserahkan'::public.order_status
  ) THEN
    RAISE EXCEPTION 'Klaim garansi hanya bisa diajukan untuk order yang sudah selesai.';
  END IF;

  IF v_branch_id IS NULL OR v_order.branch_id <> v_branch_id THEN
    RAISE EXCEPTION 'Order ini bukan milik cabang Anda.';
  END IF;

  SELECT * INTO v_warranty
    FROM public.warranties w
   WHERE w.order_id = p_order_id
   ORDER BY w.created_at DESC
   LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order ini tidak memiliki sertifikat garansi.';
  END IF;

  IF v_warranty.end_date < v_today THEN
    RAISE EXCEPTION 'Masa garansi berakhir pada %s.',
      to_char(v_warranty.end_date, 'DD/MM/YYYY');
  END IF;

  IF v_warranty.status <> 'active'::public.warranty_status THEN
    RAISE EXCEPTION 'Sertifikat garansi berstatus %, tidak dapat diklaim.',
      v_warranty.status;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.warranty_claims c
     WHERE c.order_id = p_order_id
       AND c.status = 'pending'::public.warranty_claim_status
  ) THEN
    RAISE EXCEPTION 'Sudah ada klaim yang sedang diproses untuk order ini.';
  END IF;

  INSERT INTO public.warranty_claims (
    order_id, problem_description, proof_photo_url, status, created_by
  ) VALUES (
    p_order_id,
    btrim(p_problem_description),
    nullif(btrim(coalesce(p_proof_photo_url, '')), ''),
    'pending'::public.warranty_claim_status,
    v_profile
  ) RETURNING * INTO v_row;

  RETURN v_row;
end;
$function$;

-- --- public.delete_order_inspection (dari 0015_inspection_and_time_off.sql) ---
CREATE OR REPLACE FUNCTION public.delete_order_inspection(p_inspection_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_profile uuid;
  v_row     public.order_inspections%rowtype;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Penghapusan foto inspeksi hanya untuk pengguna yang sudah masuk.';
  END IF;

  v_profile := (SELECT public.current_profile_id());
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'Sesi tidak valid.';
  END IF;

  SELECT * INTO v_row FROM public.order_inspections WHERE id = p_inspection_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Foto inspeksi tidak ditemukan.';
  END IF;

  -- Maintainer boleh menghapus apa pun untuk koreksi data. Selain itu hanya
  -- pemilik foto sendiri, dan hanya selama order belum selesai.
  IF NOT COALESCE((
    SELECT public.has_permission('inspection.delete_any')
  ), false) THEN
    IF v_row.inspector_id IS DISTINCT FROM v_profile THEN
      RAISE EXCEPTION 'Hanya Maintainer yang bisa menghapus foto inspeksi orang lain.';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.orders o
       WHERE o.id = v_row.order_id AND o.status = 'completed'::public.order_status
    ) THEN
      RAISE EXCEPTION 'Foto inspeksi order yang sudah selesai tidak bisa dihapus.';
    END IF;
  END IF;

  DELETE FROM public.order_inspections WHERE id = p_inspection_id;
  RETURN true;
end;
$function$;

-- --- public.create_cash_transaction (dari 0012_security_tracking_cash_claim.sql) ---
CREATE OR REPLACE FUNCTION public.create_cash_transaction(
  p_type             public.cash_flow_type,
  p_amount           numeric,
  p_category         text,
  p_description      text DEFAULT NULL,
  p_payment_method   public.payment_method DEFAULT 'cash',
  p_proof_photo_url  text DEFAULT NULL,
  p_shift_handoff_id uuid DEFAULT NULL
)
RETURNS public.cash_flow
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_profile   uuid;
  v_branch_id uuid;
  v_handoff   uuid;
  v_row       public.cash_flow%rowtype;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Transaksi kas hanya bisa dicatat oleh pengguna yang sudah masuk.';
  END IF;

  IF NOT COALESCE((SELECT (public.has_permission('cash.petty_manage') OR public.has_permission('cash.record_payment'))), false) THEN
    RAISE EXCEPTION 'Hanya owner, admin kasir, dan maintainer yang bisa mencatat transaksi kas.';
  END IF;

  v_profile := (SELECT public.current_profile_id());
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'Sesi tidak valid.';
  END IF;

  v_branch_id := (SELECT p.branch_id FROM public.profiles p WHERE p.id = v_profile);
  IF v_branch_id IS NULL THEN
    RAISE EXCEPTION 'Akun Anda belum terikat pada cabang.';
  END IF;

  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Nominal transaksi harus lebih dari nol.';
  END IF;

  IF NULLIF(btrim(coalesce(p_category, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Kategori transaksi wajib diisi.';
  END IF;

  -- Petty cash wajib melampirkan foto nota (PRD 5.6).
  IF p_type = 'out'::public.cash_flow_type
     AND NULLIF(btrim(coalesce(p_proof_photo_url, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Pengeluaran kas wajib melampirkan foto nota.';
  END IF;

  IF p_shift_handoff_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.shift_handoffs s
       WHERE s.id = p_shift_handoff_id
         AND s.branch_id = v_branch_id
         AND s.status = 'open'::public.shift_handoff_status
    ) THEN
      RAISE EXCEPTION 'Serah terima kas aktif tidak ditemukan pada cabang ini.';
    END IF;
    v_handoff := p_shift_handoff_id;
  ELSE
    SELECT s.id INTO v_handoff
      FROM public.shift_handoffs s
     WHERE s.branch_id = v_branch_id
       AND s.status = 'open'::public.shift_handoff_status
     ORDER BY s.opened_at DESC
     LIMIT 1;
  END IF;

  INSERT INTO public.cash_flow (
    type, amount, category, description,
    payment_method, branch_id, proof_photo_url, created_by, shift_handoff_id
  ) VALUES (
    p_type,
    round(p_amount, 2),
    btrim(p_category),
    nullif(btrim(coalesce(p_description, '')), ''),
    p_payment_method,
    v_branch_id,
    nullif(btrim(coalesce(p_proof_photo_url, '')), ''),
    v_profile,
    v_handoff
  ) RETURNING * INTO v_row;

  RETURN v_row;
end;
$function$;

-- --- public.decide_owner_cash_deposit (dari 0164_cross_day_shift_and_owner_deposits.sql) ---
CREATE OR REPLACE FUNCTION public.decide_owner_cash_deposit(
  p_deposit_id uuid,
  p_decision text,
  p_reason text DEFAULT NULL
)
 RETURNS public.owner_cash_deposits
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_profile uuid;
  v_role    text;
  v_row     public.owner_cash_deposits%rowtype;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Harus login untuk memverifikasi setoran.';
  END IF;

  v_profile := public.current_profile_id();
  IF NOT COALESCE((SELECT public.has_permission('cash.deposit_decide')), false) THEN
    RAISE EXCEPTION 'Hanya Owner atau Maintainer yang dapat mengonfirmasi penerimaan setoran kas.';
  END IF;

  IF p_decision NOT IN ('confirmed', 'rejected') THEN
    RAISE EXCEPTION 'Keputusan harus confirmed atau rejected.';
  END IF;

  SELECT * INTO v_row FROM public.owner_cash_deposits WHERE id = p_deposit_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Data setoran tidak ditemukan.'; END IF;
  IF v_row.status <> 'pending' THEN
    RAISE EXCEPTION 'Setoran ini sudah diproses (%).', v_row.status;
  END IF;

  UPDATE public.owner_cash_deposits
     SET status = p_decision,
         received_by = v_profile,
         confirmed_at = now(),
         rejection_reason = CASE WHEN p_decision = 'rejected' THEN NULLIF(btrim(coalesce(p_reason, '')), '') ELSE NULL END
   WHERE id = p_deposit_id
   RETURNING * INTO v_row;

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    v_profile, 'cash.owner_deposit.' || p_decision, 'owner_cash_deposits', v_row.id,
    jsonb_build_object('amount', v_row.amount, 'method', v_row.method, 'reason', p_reason)
  );

  RETURN v_row;
end;
$function$;

-- --- public.mark_employee_tips_paid_out (dari 0167_pos_finish_mode_shift_fix_tips_and_reports.sql) ---
CREATE OR REPLACE FUNCTION public.mark_employee_tips_paid_out(
  p_branch_id uuid,
  p_from      date,
  p_to        date,
  p_note      text DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_profile uuid;
  v_role    text;
  v_count   integer := 0;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Harus login untuk mencairkan pool tip.';
  END IF;

  v_profile := public.current_profile_id();
  SELECT role::text INTO v_role FROM public.profiles WHERE id = v_profile;

  IF NOT COALESCE(public.has_permission('tip.payout'), false) THEN
    RAISE EXCEPTION 'Hanya Owner, Finance, atau Maintainer yang berwenang mencairkan pool tip.';
  END IF;

  IF p_branch_id IS NOT NULL AND NOT public.can_access_branch(p_branch_id) THEN
    RAISE EXCEPTION 'Cabang tidak dapat diakses.';
  END IF;

  UPDATE public.employee_tips t
     SET payout_status = 'paid_out',
         paid_out_at   = now(),
         paid_out_by   = v_profile,
         payout_note   = NULLIF(btrim(coalesce(p_note, '')), '')
   WHERE (p_branch_id IS NULL OR t.branch_id = p_branch_id)
     AND t.payout_status = 'unpaid'
     AND (p_from IS NULL OR (t.created_at AT TIME ZONE 'Asia/Jakarta')::date >= p_from)
     AND (p_to   IS NULL OR (t.created_at AT TIME ZONE 'Asia/Jakarta')::date <= p_to);

  GET DIAGNOSTICS v_count = ROW_COUNT;

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    v_profile, 'tip.pool.paid_out', 'employee_tips', COALESCE(p_branch_id, v_profile),
    jsonb_build_object('branch_id', p_branch_id, 'from', p_from, 'to', p_to, 'count', v_count, 'note', p_note)
  );

  RETURN v_count;
end;
$function$;

-- --- public.maintainer_delete_single_order (dari 0167_pos_finish_mode_shift_fix_tips_and_reports.sql) ---
CREATE OR REPLACE FUNCTION public.maintainer_delete_single_order(
  p_order_id uuid,
  p_reason   text DEFAULT 'Dihapus permanen oleh Maintainer'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_profile uuid;
  v_role    text;
  v_order   public.orders%rowtype;
  v_restored integer := 0;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Harus login.';
  END IF;

  v_profile := public.current_profile_id();
  SELECT role::text INTO v_role FROM public.profiles WHERE id = v_profile;

  IF NOT COALESCE(public.has_permission('order.delete_permanent'), false) THEN
    RAISE EXCEPTION 'Hanya Maintainer (atau role berizin Hapus Permanen) yang dapat menghapus permanen order.';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order tidak ditemukan.';
  END IF;

  -- Kembalikan bahan baku yang belum sempat di-rollback
  v_restored := public.restore_selected_order_materials(p_order_id, ARRAY[]::uuid[]);

  DELETE FROM public.employee_tips WHERE order_id = p_order_id;
  DELETE FROM public.cash_flow WHERE order_id = p_order_id;
  DELETE FROM public.warranty_claims WHERE order_id = p_order_id;
  DELETE FROM public.warranties WHERE order_id = p_order_id;
  DELETE FROM public.order_payments WHERE order_id = p_order_id;
  DELETE FROM public.order_team_members WHERE order_id = p_order_id;
  DELETE FROM public.order_inspections WHERE order_id = p_order_id;
  DELETE FROM public.order_items WHERE order_id = p_order_id;
  DELETE FROM public.invoices WHERE order_id = p_order_id;
  DELETE FROM public.orders WHERE id = p_order_id;

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    v_profile, 'order.deleted_permanent', 'orders', p_order_id,
    jsonb_build_object(
      'order_number', v_order.order_number,
      'status', v_order.status,
      'total_price', v_order.total_price,
      'restored_materials', v_restored,
      'reason', COALESCE(NULLIF(btrim(p_reason), ''), 'Dihapus permanen oleh Maintainer')
    )
  );

  RETURN jsonb_build_object('deleted', true, 'order_number', v_order.order_number, 'restored_materials', v_restored);
end;
$function$;

-- --- public.maintainer_delete_single_cash_flow (dari 0167_pos_finish_mode_shift_fix_tips_and_reports.sql) ---
CREATE OR REPLACE FUNCTION public.maintainer_delete_single_cash_flow(
  p_cash_flow_id uuid,
  p_reason       text DEFAULT 'Dihapus permanen oleh Maintainer'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_profile uuid;
  v_role    text;
  v_cf      public.cash_flow%rowtype;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Harus login.';
  END IF;

  v_profile := public.current_profile_id();
  SELECT role::text INTO v_role FROM public.profiles WHERE id = v_profile;

  IF NOT COALESCE(public.has_permission('order.delete_permanent'), false) THEN
    RAISE EXCEPTION 'Hanya Maintainer yang berwenang menghapus transaksi arus kas secara permanen.';
  END IF;

  SELECT * INTO v_cf FROM public.cash_flow WHERE id = p_cash_flow_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Transaksi kas tidak ditemukan.';
  END IF;

  DELETE FROM public.cash_flow WHERE id = p_cash_flow_id;

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    v_profile, 'cash_flow.deleted_permanent', 'cash_flow', p_cash_flow_id,
    jsonb_build_object(
      'type', v_cf.type,
      'amount', v_cf.amount,
      'category', v_cf.category,
      'order_id', v_cf.order_id,
      'reason', COALESCE(NULLIF(btrim(p_reason), ''), 'Dihapus permanen oleh Maintainer')
    )
  );

  RETURN jsonb_build_object('deleted', true, 'amount', v_cf.amount);
end;
$function$;

-- --- public.start_order_work (dari 0084_fix_start_order_work_no_restriction.sql) ---
CREATE OR REPLACE FUNCTION public.start_order_work(
  p_order_id uuid,
  p_team_ids uuid[] DEFAULT NULL
)
RETURNS public.order_status
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_profile_id uuid;
  v_is_staff   boolean;
  v_order      public.orders%rowtype;
  v_next       public.order_status;
  v_team       uuid[];
  v_caller_busy boolean;
  v_max_team   integer;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Order hanya bisa diubah oleh pengguna yang sudah masuk.';
  END IF;

  v_profile_id := (SELECT public.current_profile_id());
  IF v_profile_id IS NULL THEN
    RAISE EXCEPTION 'Sesi tidak valid.';
  END IF;

  IF NOT COALESCE((SELECT public.has_permission('order.start_work')), false) AND NOT COALESCE((SELECT public.has_permission('order.manage_status')), false) THEN
    RAISE EXCEPTION 'Peran Anda tidak berwenang memulai pengerjaan order.';
  END IF;
  v_is_staff := COALESCE((SELECT public.has_permission('order.manage_status')), false) AND NOT COALESCE((SELECT public.has_permission('order.start_work')), false);

  -- Kunci order dengan SKIP LOCKED: jika order sudah dikunci orang lain, langsung gagal cepat
  SELECT * INTO v_order
  FROM public.orders
  WHERE id = p_order_id
  FOR UPDATE SKIP LOCKED;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order tidak ditemukan atau sedang diproses orang lain. Silakan refresh halaman.';
  END IF;

  IF NOT COALESCE(public.can_access_branch(v_order.branch_id), false) THEN
    RAISE EXCEPTION 'Order ini berada di luar cabang Anda.';
  END IF;

  -- Cek status order HARUS queued (masih di antrean)
  IF v_order.status <> 'queued'::public.order_status THEN
    RAISE EXCEPTION 'Order ini sudah tidak bisa dikerjakan (status: %).', v_order.status;
  END IF;

  -- Ambil tim yang sudah ada (jika ada)
  SELECT array_agg(t.profile_id) INTO v_team
    FROM public.order_team_members t
    JOIN public.profiles p ON p.id = t.profile_id
   WHERE t.order_id = v_order.id
     AND p.is_active
     AND p.role = 'karyawan'::public.user_role;

  -- Cek apakah caller sudah sibuk di order lain in_progress/qc_review
  SELECT EXISTS (
    SELECT 1 FROM public.orders o
    JOIN public.order_team_members t ON t.order_id = o.id
    WHERE t.profile_id = v_profile_id
      AND o.status IN ('in_progress', 'qc_review')
      AND o.id <> p_order_id
  ) INTO v_caller_busy;

  -- Jika BELUM ada tim â†’ ini claim baru (auto-assign caller sebagai lead + tambah rekan dari p_team_ids)
  IF array_length(v_team, 1) IS NULL THEN
    -- Harus karyawan (bukan staff)
    IF v_is_staff THEN
      RAISE EXCEPTION 'Staff tidak bisa auto-claim order. Assign tim dulu lewat "Atur Tim".';
    END IF;

    -- Caller harus free (tidak di order lain)
    IF v_caller_busy THEN
      RAISE EXCEPTION 'Anda masih mengerjakan unit lain. Selesaikan dulu sebelum claim order baru.';
    END IF;

    -- Caller harus di cabang yang sama & karyawan aktif
    IF NOT EXISTS (
      SELECT 1 FROM public.profiles
       WHERE id = v_profile_id
         AND branch_id = v_order.branch_id
         AND role = 'karyawan'::public.user_role
         AND is_active
    ) THEN
      RAISE EXCEPTION 'Anda tidak termasuk karyawan cabang order ini.';
    END IF;

    -- Tentukan max team berdasarkan ukuran kendaraan
    v_max_team := CASE
      WHEN v_order.vehicle_size::text LIKE 'Motor %' THEN 3
      ELSE 4
    END;

    -- Validasi p_team_ids (rekan kerja yang dipilih)
    IF p_team_ids IS NOT NULL AND array_length(p_team_ids, 1) > 0 THEN
      -- Batas jumlah total tim (caller + rekan)
      IF array_length(p_team_ids, 1) + 1 > v_max_team THEN
        RAISE EXCEPTION 'Maksimal % orang untuk % (termasuk Anda). Kurangi pilihan rekan kerja.',
          v_max_team,
          CASE WHEN v_order.vehicle_size::text LIKE 'Motor %' THEN 'motor' ELSE 'mobil' END;
      END IF;

      -- Semua rekan harus: karyawan aktif, cabang sama, tidak busy, bukan caller
      PERFORM public.assert_staff_available(p_order_id, p_team_ids);

      -- Cek tiap rekan tidak sama dengan caller & tidak duplikat
      IF v_profile_id = ANY(p_team_ids) THEN
        RAISE EXCEPTION 'Anda tidak bisa memilih diri sendiri sebagai rekan kerja.';
      END IF;

      -- Cek duplikat di p_team_ids
      IF (SELECT count(DISTINCT x) FROM unnest(p_team_ids) AS x) <> array_length(p_team_ids, 1) THEN
        RAISE EXCEPTION 'Ada rekan kerja yang dipilih dua kali.';
      END IF;
    END IF;

    -- Auto-assign caller sebagai lead
    INSERT INTO public.order_team_members (order_id, profile_id, is_lead)
    VALUES (v_order.id, v_profile_id, true);

    -- Tambah rekan kerja jika ada
    IF p_team_ids IS NOT NULL AND array_length(p_team_ids, 1) > 0 THEN
      INSERT INTO public.order_team_members (order_id, profile_id, is_lead)
      SELECT v_order.id, member, false
        FROM unnest(p_team_ids) AS member;
    END IF;

    -- Bangun array tim lengkap (caller di depan sebagai lead)
    v_team := ARRAY[v_profile_id] || COALESCE(p_team_ids, ARRAY[]::uuid[]);

  ELSE
    -- SUDAH ADA TIM: caller bisa join tim jika belum ada
    -- Cek apakah caller sudah anggota tim
    IF NOT EXISTS (
      SELECT 1 FROM public.order_team_members t
       WHERE t.order_id = v_order.id AND t.profile_id = v_profile_id
    ) THEN
      -- Validasi max team size
      v_max_team := CASE
        WHEN v_order.vehicle_size::text LIKE 'Motor %' THEN 3
        ELSE 4
      END;
      
      IF array_length(v_team, 1) >= v_max_team THEN
        RAISE EXCEPTION 'Tim sudah penuh (maksimal % orang untuk %).', v_max_team,
          CASE WHEN v_order.vehicle_size::text LIKE 'Motor %' THEN 'motor' ELSE 'mobil' END;
      END IF;

      -- Validasi caller: karyawan aktif, cabang sama, tidak busy
      IF v_is_staff THEN
        RAISE EXCEPTION 'Staff tidak bisa join tim. Assign manual lewat "Atur Tim".';
      END IF;

      IF v_caller_busy THEN
        RAISE EXCEPTION 'Anda masih mengerjakan unit lain. Selesaikan dulu sebelum join order baru.';
      END IF;

      IF NOT EXISTS (
        SELECT 1 FROM public.profiles
         WHERE id = v_profile_id
           AND branch_id = v_order.branch_id
           AND role = 'karyawan'::public.user_role
           AND is_active
      ) THEN
        RAISE EXCEPTION 'Anda tidak termasuk karyawan cabang order ini.';
      END IF;

      -- Tambahkan caller sebagai member (bukan lead)
      INSERT INTO public.order_team_members (order_id, profile_id, is_lead)
      VALUES (v_order.id, v_profile_id, false);

      -- Update v_team array
      v_team := v_team || ARRAY[v_profile_id];
    END IF;
  END IF;

  -- Validasi tim tidak kosong
  IF array_length(v_team, 1) IS NULL THEN
    RAISE EXCEPTION 'Pilih minimal satu teknisi aktif sebelum memulai pengerjaan.';
  END IF;

  -- Cek ketersediaan SEMUA teknisi di tim (termasuk caller & rekan)
  PERFORM public.assert_staff_available(p_order_id, v_team);

  PERFORM pg_catalog.set_config('app.trusted_order_write', 'on', true);

  UPDATE public.orders
     SET status     = 'in_progress'::public.order_status,
         started_by = v_profile_id,
         started_at = now()
   WHERE id = v_order.id
  RETURNING status INTO v_next;

  PERFORM pg_catalog.set_config('app.trusted_order_write', 'off', true);

  RETURN v_next;
end;
$function$;

-- --- public.can_view_order (dari 0103_add_new_roles.sql) ---
CREATE OR REPLACE FUNCTION public.can_view_order(p_order_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  select
    (select public.current_profile_id()) is not null
    and (
      -- Finance, owner, admin_kasir, maintainer, manager bisa lihat semua order
      (public.has_permission('order.manage_status') OR public.has_permission('reports.branch') OR public.has_permission('cash.view_branch'))
      -- kepala_karyawan + karyawan: hanya order yang mereka buat atau tim
      or exists (
        select 1 from public.orders o
        where o.id = p_order_id
          and (o.assigned_to = (select public.current_profile_id())
            or o.created_by  = (select public.current_profile_id()))
      )
      or exists (
        select 1 from public.orders o
        join public.order_team_members t on t.order_id = o.id
        where o.id = p_order_id
          and t.profile_id = (select public.current_profile_id())
      )
      -- karyawan/kepala_karyawan bisa lihat order queued di cabang (untuk klaim)
      or exists (
        select 1 from public.orders o
        join public.profiles p on p.id = (select public.current_profile_id())
        where o.id = p_order_id
          and o.status = 'queued'::public.order_status
          and o.assigned_to is null
          and not exists (select 1 from public.order_team_members t where t.order_id = o.id)
          and o.branch_id = p.branch_id
          and p.role in ('karyawan','kepala_karyawan')
          and p.is_active
      )
    );
$function$;

-- --- public.is_super_role (dari 0103_add_new_roles.sql) ---
CREATE OR REPLACE FUNCTION public.is_super_role()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $$
  SELECT public.has_permission('branch.switch')
$$;

-- =============================================================================
-- 2. Update seluruh RLS Policy yang masih memakai has_role() -> has_permission()
-- =============================================================================

-- service_material_recipes
DROP POLICY IF EXISTS service_material_recipes_write_privileged ON public.service_material_recipes;
CREATE POLICY service_material_recipes_write_privileged
  ON public.service_material_recipes FOR ALL TO authenticated
  USING (public.has_permission('services.manage') AND public.can_access_branch(branch_id))
  WITH CHECK (public.has_permission('services.manage') AND public.can_access_branch(branch_id));

-- commission_settings
DROP POLICY IF EXISTS commission_settings_select_privileged ON public.commission_settings;
CREATE POLICY commission_settings_select_privileged
  ON public.commission_settings FOR SELECT TO authenticated
  USING (public.has_permission('commission.manage') OR public.has_permission('reports.komisi'));

DROP POLICY IF EXISTS commission_settings_insert_privileged ON public.commission_settings;
CREATE POLICY commission_settings_insert_privileged
  ON public.commission_settings FOR INSERT TO authenticated
  WITH CHECK (public.has_permission('commission.manage'));

DROP POLICY IF EXISTS commission_settings_update_privileged ON public.commission_settings;
CREATE POLICY commission_settings_update_privileged
  ON public.commission_settings FOR UPDATE TO authenticated
  USING (public.has_permission('commission.manage'))
  WITH CHECK (public.has_permission('commission.manage'));

DROP POLICY IF EXISTS commission_settings_delete_maintainer ON public.commission_settings;
CREATE POLICY commission_settings_delete_maintainer
  ON public.commission_settings FOR DELETE TO authenticated
  USING (public.has_permission('commission.manage'));

-- branches
DROP POLICY IF EXISTS branches_maintainer_write ON public.branches;
CREATE POLICY branches_maintainer_write
  ON public.branches FOR INSERT TO authenticated
  WITH CHECK (public.has_permission('branch.manage'));

DROP POLICY IF EXISTS branches_officer_update ON public.branches;
CREATE POLICY branches_officer_update
  ON public.branches FOR UPDATE TO authenticated
  USING (public.has_permission('branch.manage'))
  WITH CHECK (public.has_permission('branch.manage'));

DROP POLICY IF EXISTS branches_maintainer_delete ON public.branches;
CREATE POLICY branches_maintainer_delete
  ON public.branches FOR DELETE TO authenticated
  USING (public.has_permission('branch.manage'));

-- workshop_settings
DROP POLICY IF EXISTS workshop_settings_select_maintainer ON public.workshop_settings;
CREATE POLICY workshop_settings_select_maintainer
  ON public.workshop_settings FOR SELECT TO authenticated
  USING (public.has_permission('branch.manage') OR public.has_permission('system.maintenance'));

DROP POLICY IF EXISTS workshop_settings_write_maintainer ON public.workshop_settings;
DROP POLICY IF EXISTS workshop_settings_update_maintainer ON public.workshop_settings;
DROP POLICY IF EXISTS workshop_settings_delete_maintainer ON public.workshop_settings;
CREATE POLICY workshop_settings_write_maintainer
  ON public.workshop_settings FOR ALL TO authenticated
  USING (public.has_permission('branch.manage'))
  WITH CHECK (public.has_permission('branch.manage'));

-- inventory_items, stock_logs, stock_opnames, stock_claims
DROP POLICY IF EXISTS inventory_items_delete_maintainer ON public.inventory_items;
CREATE POLICY inventory_items_delete_maintainer
  ON public.inventory_items FOR DELETE TO authenticated
  USING (public.has_permission('stock.approve') AND public.can_access_branch(branch_id));

DROP POLICY IF EXISTS stock_logs_select_privileged ON public.stock_logs;
CREATE POLICY stock_logs_select_privileged
  ON public.stock_logs FOR SELECT TO authenticated
  USING ((public.has_permission('stock.approve') OR public.has_permission('reports.branch')) AND public.can_access_branch(branch_id));

DROP POLICY IF EXISTS stock_logs_insert_privileged ON public.stock_logs;
CREATE POLICY stock_logs_insert_privileged
  ON public.stock_logs FOR INSERT TO authenticated
  WITH CHECK ((public.has_permission('stock.approve') OR public.has_permission('stock.claim')) AND public.can_access_branch(branch_id));

DROP POLICY IF EXISTS stock_opnames_write_privileged ON public.stock_opnames;
CREATE POLICY stock_opnames_write_privileged
  ON public.stock_opnames FOR ALL TO authenticated
  USING (public.has_permission('stock.approve') AND public.can_access_branch(branch_id))
  WITH CHECK (public.has_permission('stock.approve') AND public.can_access_branch(branch_id));

DROP POLICY IF EXISTS stock_claims_update_privileged ON public.stock_claims;
CREATE POLICY stock_claims_update_privileged
  ON public.stock_claims FOR UPDATE TO authenticated
  USING (public.has_permission('stock.approve') AND public.can_access_branch(branch_id))
  WITH CHECK (public.has_permission('stock.approve') AND public.can_access_branch(branch_id));

-- warranty_claims
DROP POLICY IF EXISTS warranty_claims_select_authenticated ON public.warranty_claims;
DROP POLICY IF EXISTS warranty_claims_select_privileged ON public.warranty_claims;
CREATE POLICY warranty_claims_select_privileged
  ON public.warranty_claims FOR SELECT TO authenticated
  USING (
    (public.has_permission('warranty.manage') OR public.has_permission('pos.create') OR public.has_permission('reports.branch'))
    AND EXISTS (SELECT 1 FROM public.orders o WHERE o.id = warranty_claims.order_id AND public.can_access_branch(o.branch_id))
  );

DROP POLICY IF EXISTS warranty_claims_insert_privileged ON public.warranty_claims;
CREATE POLICY warranty_claims_insert_privileged
  ON public.warranty_claims FOR INSERT TO authenticated
  WITH CHECK (
    (public.has_permission('warranty.manage') OR public.has_permission('pos.create'))
    AND EXISTS (SELECT 1 FROM public.orders o WHERE o.id = warranty_claims.order_id AND public.can_access_branch(o.branch_id))
  );

DROP POLICY IF EXISTS warranty_claims_update_privileged ON public.warranty_claims;
CREATE POLICY warranty_claims_update_privileged
  ON public.warranty_claims FOR UPDATE TO authenticated
  USING (
    public.has_permission('warranty.manage')
    AND EXISTS (SELECT 1 FROM public.orders o WHERE o.id = warranty_claims.order_id AND public.can_access_branch(o.branch_id))
  )
  WITH CHECK (
    public.has_permission('warranty.manage')
    AND EXISTS (SELECT 1 FROM public.orders o WHERE o.id = warranty_claims.order_id AND public.can_access_branch(o.branch_id))
  );

DROP POLICY IF EXISTS warranty_claims_delete_privileged ON public.warranty_claims;
DROP POLICY IF EXISTS warranty_claims_delete_maintainer ON public.warranty_claims;
CREATE POLICY warranty_claims_delete_privileged
  ON public.warranty_claims FOR DELETE TO authenticated
  USING (
    public.has_permission('warranty.manage')
    AND EXISTS (SELECT 1 FROM public.orders o WHERE o.id = warranty_claims.order_id AND public.can_access_branch(o.branch_id))
  );

-- order_items, order_team_members, cash_flow, invoices, activity_logs, notifications
DROP POLICY IF EXISTS order_items_insert_privileged ON public.order_items;
CREATE POLICY order_items_insert_privileged
  ON public.order_items FOR INSERT TO authenticated
  WITH CHECK (
    (public.has_permission('pos.create') OR public.has_permission('order.manage_status'))
    AND EXISTS (SELECT 1 FROM public.orders o WHERE o.id = order_items.order_id AND public.can_access_branch(o.branch_id))
  );

DROP POLICY IF EXISTS order_items_update_privileged ON public.order_items;
CREATE POLICY order_items_update_privileged
  ON public.order_items FOR UPDATE TO authenticated
  USING (
    (public.has_permission('pos.create') OR public.has_permission('order.manage_status'))
    AND EXISTS (SELECT 1 FROM public.orders o WHERE o.id = order_items.order_id AND public.can_access_branch(o.branch_id))
  )
  WITH CHECK (
    (public.has_permission('pos.create') OR public.has_permission('order.manage_status'))
    AND EXISTS (SELECT 1 FROM public.orders o WHERE o.id = order_items.order_id AND public.can_access_branch(o.branch_id))
  );

DROP POLICY IF EXISTS order_items_delete_maintainer ON public.order_items;
CREATE POLICY order_items_delete_maintainer
  ON public.order_items FOR DELETE TO authenticated
  USING (public.has_permission('order.delete_permanent'));

DROP POLICY IF EXISTS order_team_members_insert_privileged ON public.order_team_members;
CREATE POLICY order_team_members_insert_privileged
  ON public.order_team_members FOR INSERT TO authenticated
  WITH CHECK (public.has_permission('order.manage_status'));

DROP POLICY IF EXISTS order_team_members_update_privileged ON public.order_team_members;
CREATE POLICY order_team_members_update_privileged
  ON public.order_team_members FOR UPDATE TO authenticated
  USING (public.has_permission('order.manage_status'))
  WITH CHECK (public.has_permission('order.manage_status'));

DROP POLICY IF EXISTS order_team_members_delete_privileged ON public.order_team_members;
CREATE POLICY order_team_members_delete_privileged
  ON public.order_team_members FOR DELETE TO authenticated
  USING (public.has_permission('order.manage_status'));

DROP POLICY IF EXISTS cash_flow_insert_privileged ON public.cash_flow;
CREATE POLICY cash_flow_insert_privileged
  ON public.cash_flow FOR INSERT TO authenticated
  WITH CHECK (
    (public.has_permission('cash.petty_manage') OR public.has_permission('cash.record_payment') OR public.has_permission('pos.create'))
    AND public.can_access_branch(branch_id)
  );

DROP POLICY IF EXISTS invoices_select_privileged ON public.invoices;
CREATE POLICY invoices_select_privileged
  ON public.invoices FOR SELECT TO authenticated
  USING (
    (public.has_permission('reports.branch') OR public.has_permission('cash.view_branch') OR public.has_permission('pos.create'))
    AND public.can_access_branch(branch_id)
  );

DROP POLICY IF EXISTS activity_logs_select_privileged ON public.activity_logs;
CREATE POLICY activity_logs_select_privileged
  ON public.activity_logs FOR SELECT TO authenticated
  USING (public.has_permission('reports.audit'));

DROP POLICY IF EXISTS activity_logs_insert_privileged ON public.activity_logs;
CREATE POLICY activity_logs_insert_privileged
  ON public.activity_logs FOR INSERT TO authenticated
  WITH CHECK ((SELECT auth.uid()) IS NOT NULL);

DROP POLICY IF EXISTS notifications_insert_privileged ON public.notifications;
CREATE POLICY notifications_insert_privileged
  ON public.notifications FOR INSERT TO authenticated
  WITH CHECK (
    public.has_permission('order.manage_status')
    OR public.has_permission('staff.manage')
    OR public.has_permission('time_off.decide')
    OR public.has_permission('stock.approve')
  );

-- shifts & bundling
DROP POLICY IF EXISTS shifts_maintainer_write ON public.shifts;
CREATE POLICY shifts_maintainer_write
  ON public.shifts FOR INSERT TO authenticated
  WITH CHECK (public.has_permission('branch.manage') OR public.has_permission('cash.shift_manage'));

DROP POLICY IF EXISTS shifts_maintainer_update ON public.shifts;
CREATE POLICY shifts_maintainer_update
  ON public.shifts FOR UPDATE TO authenticated
  USING (public.has_permission('branch.manage') OR public.has_permission('cash.shift_manage'))
  WITH CHECK (public.has_permission('branch.manage') OR public.has_permission('cash.shift_manage'));

DROP POLICY IF EXISTS shifts_maintainer_delete ON public.shifts;
CREATE POLICY shifts_maintainer_delete
  ON public.shifts FOR DELETE TO authenticated
  USING (public.has_permission('branch.manage'));

DROP POLICY IF EXISTS bundling_packages_maintainer_write ON public.bundling_packages;
DROP POLICY IF EXISTS bundling_packages_maintainer_update ON public.bundling_packages;
DROP POLICY IF EXISTS bundling_packages_maintainer_delete ON public.bundling_packages;
CREATE POLICY bundling_packages_maintainer_write ON public.bundling_packages FOR INSERT TO authenticated WITH CHECK (public.has_permission('services.manage'));
CREATE POLICY bundling_packages_maintainer_update ON public.bundling_packages FOR UPDATE TO authenticated USING (public.has_permission('services.manage')) WITH CHECK (public.has_permission('services.manage'));
CREATE POLICY bundling_packages_maintainer_delete ON public.bundling_packages FOR DELETE TO authenticated USING (public.has_permission('services.manage'));

DROP POLICY IF EXISTS bundling_items_maintainer_write ON public.bundling_items;
DROP POLICY IF EXISTS bundling_items_maintainer_update ON public.bundling_items;
DROP POLICY IF EXISTS bundling_items_maintainer_delete ON public.bundling_items;
CREATE POLICY bundling_items_maintainer_write ON public.bundling_items FOR INSERT TO authenticated WITH CHECK (public.has_permission('services.manage'));
CREATE POLICY bundling_items_maintainer_update ON public.bundling_items FOR UPDATE TO authenticated USING (public.has_permission('services.manage')) WITH CHECK (public.has_permission('services.manage'));
CREATE POLICY bundling_items_maintainer_delete ON public.bundling_items FOR DELETE TO authenticated USING (public.has_permission('services.manage'));

-- Storage buckets (attendance-photos, cash-proofs, timeoff-proofs)
DROP POLICY IF EXISTS "attendance_photos_select_scoped" ON storage.objects;
CREATE POLICY "attendance_photos_select_scoped"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'attendance-photos'
    AND (
      (storage.foldername(name))[1] = (SELECT public.current_profile_id())::text
      OR public.has_permission('attendance.audit')
    )
  );

DROP POLICY IF EXISTS "cash_proofs_select_scoped" ON storage.objects;
CREATE POLICY "cash_proofs_select_scoped"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'cash-proofs'
    AND (
      (storage.foldername(name))[1] = (SELECT public.current_profile_id())::text
      OR public.has_permission('cash.view_branch')
      OR public.has_permission('reports.cashflow')
    )
  );

DROP POLICY IF EXISTS "timeoff_proofs_select_scoped" ON storage.objects;
CREATE POLICY "timeoff_proofs_select_scoped"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'timeoff-proofs'
    AND (
      (storage.foldername(name))[1] = (SELECT public.current_profile_id())::text
      OR public.has_permission('time_off.decide')
    )
  );