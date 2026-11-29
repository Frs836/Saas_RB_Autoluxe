-- ============================================================
-- 0151_coating_only_maintenance_and_warranty.sql
-- Penegasan Aturan Bisnis RB Autoluxe:
-- 1. Invoice berlaku untuk SEMUA jenis jasa (Wash, Detailing, Polish, Coating, dll).
-- 2. Jadwal Maintenance Berkala & Garansi HANYA untuk paket COATING saja.
-- 3. Jasa lain (Wash, Polish / Poles, Detailing biasa, Jamur Kaca, Interior, Engine)
--    TIDAK diperbolehkan memiliki jadwal maintenance berkala ataupun kartu garansi.
-- ============================================================

-- 1. Perbarui fungsi generate_maintenance_schedules: STRICT COATING ONLY
CREATE OR REPLACE FUNCTION public.generate_maintenance_schedules(p_order_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_order     public.orders%rowtype;
  v_warranty  public.warranties%rowtype;
  v_base_date date;
  v_pkg_lower text;
  v_is_non_coating boolean;
  v_is_coating boolean;
BEGIN
  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id;
  IF NOT FOUND THEN RETURN; END IF;

  SELECT * INTO v_warranty FROM public.warranties WHERE order_id = p_order_id LIMIT 1;

  v_pkg_lower := lower(COALESCE(v_order.service_package, ''));

  -- Cek apakah paket adalah non-coating
  v_is_non_coating := (
    strpos(v_pkg_lower, 'wash') > 0
    OR strpos(v_pkg_lower, 'cuci') > 0
    OR strpos(v_pkg_lower, 'polish') > 0
    OR strpos(v_pkg_lower, 'poles') > 0
    OR strpos(v_pkg_lower, 'detailing') > 0
    OR strpos(v_pkg_lower, 'interior') > 0
    OR strpos(v_pkg_lower, 'engine') > 0
    OR strpos(v_pkg_lower, 'jamur') > 0
  );

  -- Cek apakah paket adalah coating
  v_is_coating := NOT v_is_non_coating AND (
    strpos(v_pkg_lower, 'coating') > 0
    OR strpos(v_pkg_lower, 'ceramic') > 0
    OR strpos(v_pkg_lower, 'graphene') > 0
    OR strpos(v_pkg_lower, 'liquid glass') > 0
    OR strpos(v_pkg_lower, 'nano') > 0
    OR v_warranty.id IS NOT NULL
  );

  -- Jika BUKAN coating murni, batalkan pembuatan maintenance schedule
  IF NOT v_is_coating THEN
    RETURN;
  END IF;

  v_base_date := COALESCE(v_order.completed_at::date, CURRENT_DATE);

  -- 1. Jadwal Perawatan 6 Bulan (Bulan ke-6)
  INSERT INTO public.maintenance_schedules (
    order_id, branch_id, warranty_id,
    customer_name, customer_phone, license_plate, vehicle_model, service_package,
    schedule_type, due_date, status, notes
  ) VALUES (
    v_order.id, v_order.branch_id, v_warranty.id,
    COALESCE(v_order.customer_name, 'Pelanggan'),
    v_order.customer_phone,
    v_order.license_plate,
    v_order.vehicle_model,
    v_order.service_package,
    '6_month',
    v_base_date + interval '6 months',
    'pending',
    'Perawatan berkala layer coating, pembersihan jamur & kerak air (Bulan ke-6).'
  )
  ON CONFLICT (order_id, schedule_type) DO UPDATE SET
    due_date = EXCLUDED.due_date,
    customer_name = EXCLUDED.customer_name,
    customer_phone = EXCLUDED.customer_phone,
    license_plate = EXCLUDED.license_plate,
    vehicle_model = EXCLUDED.vehicle_model,
    service_package = EXCLUDED.service_package;

  -- 2. Jadwal Perawatan 12 Bulan (1 Tahun)
  INSERT INTO public.maintenance_schedules (
    order_id, branch_id, warranty_id,
    customer_name, customer_phone, license_plate, vehicle_model, service_package,
    schedule_type, due_date, status, notes
  ) VALUES (
    v_order.id, v_order.branch_id, v_warranty.id,
    COALESCE(v_order.customer_name, 'Pelanggan'),
    v_order.customer_phone,
    v_order.license_plate,
    v_order.vehicle_model,
    v_order.service_package,
    '12_month',
    v_base_date + interval '12 months',
    'pending',
    'Inspeksi tahunan ketebalan coating, evaluasi garansi & touch-up proteksi cat (Bulan ke-12).'
  )
  ON CONFLICT (order_id, schedule_type) DO UPDATE SET
    due_date = EXCLUDED.due_date,
    customer_name = EXCLUDED.customer_name,
    customer_phone = EXCLUDED.customer_phone,
    license_plate = EXCLUDED.license_plate,
    vehicle_model = EXCLUDED.vehicle_model,
    service_package = EXCLUDED.service_package;

END;
$$;

-- 2. Bersihkan jadwal maintenance yang salah dibuat untuk paket non-coating di masa lalu
DELETE FROM public.maintenance_schedules ms
WHERE EXISTS (
  SELECT 1 FROM public.orders o
  WHERE o.id = ms.order_id
    AND (
      lower(o.service_package) LIKE '%wash%'
      OR lower(o.service_package) LIKE '%cuci%'
      OR lower(o.service_package) LIKE '%polish%'
      OR lower(o.service_package) LIKE '%poles%'
      OR lower(o.service_package) LIKE '%detailing%'
      OR lower(o.service_package) LIKE '%jamur%'
      OR lower(o.service_package) LIKE '%interior%'
      OR lower(o.service_package) LIKE '%engine%'
    )
    AND lower(o.service_package) NOT LIKE '%coating%'
    AND lower(o.service_package) NOT LIKE '%ceramic%'
    AND lower(o.service_package) NOT LIKE '%graphene%'
);

-- 3. Pastikan helper category_has_warranty hanya true untuk kategori coating
CREATE OR REPLACE FUNCTION public.category_has_warranty(p_category text)
RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path TO ''
AS $$
  SELECT p_category IN (
    'coating_light', 'coating_premium', 'coating_graphene'
  );
$$;

GRANT EXECUTE ON FUNCTION public.generate_maintenance_schedules(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.category_has_warranty(text) TO authenticated, service_role;
