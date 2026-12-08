-- 0161_opname_draft_refresh_and_delete.sql
--
-- 1. refresh_stock_opname_draft(p_opname_id):
--    Menyegarkan system_qty seluruh baris draf opname (inventory / bundle) dari
--    saldo terkini di inventory_items / bundle_items serta menambahkan item
--    baru yang belum masuk ke draf.
-- 2. open_stock_opname & open_bundle_stock_opname:
--    Saat melanjutkan draf yang sudah ada, otomatis menyegarkan saldo sistem.
-- 3. delete_stock_opname_draft(p_opname_id):
--    Menghapus sesi opname yang masih berstatus 'draft' agar pengguna bisa
--    membuka sesi baru yang bersih.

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

  SELECT role INTO v_role FROM public.profiles WHERE id = v_profile;
  IF v_role NOT IN ('owner', 'maintainer', 'maintener', 'manager', 'finance', 'admin_kasir', 'kepala_karyawan', 'kepala_mekanik') THEN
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
END;
$function$;

GRANT EXECUTE ON FUNCTION public.refresh_stock_opname_draft(uuid) TO authenticated;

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

  SELECT role INTO v_role FROM public.profiles WHERE id = v_profile;
  IF v_role NOT IN ('owner', 'maintainer', 'maintener', 'manager', 'finance', 'admin_kasir', 'kepala_karyawan', 'kepala_mekanik') THEN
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
END;
$function$;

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

  SELECT role INTO v_role FROM public.profiles WHERE id = v_profile;
  IF v_role NOT IN ('owner', 'maintainer', 'maintener', 'manager', 'finance', 'admin_kasir', 'kepala_karyawan', 'kepala_mekanik') THEN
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
END;
$function$;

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

  SELECT role INTO v_role FROM public.profiles WHERE id = v_profile;
  IF v_role NOT IN ('owner', 'maintainer', 'maintener', 'manager', 'finance', 'admin_kasir', 'kepala_karyawan', 'kepala_mekanik') THEN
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
END;
$function$;

GRANT EXECUTE ON FUNCTION public.delete_stock_opname_draft(uuid) TO authenticated;
