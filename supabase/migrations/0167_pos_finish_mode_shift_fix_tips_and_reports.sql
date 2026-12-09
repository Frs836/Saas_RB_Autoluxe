-- ============================================================================
-- 0167_pos_finish_mode_shift_fix_tips_and_reports.sql
--
-- 1. RBAC Dinamis:
--    - Tambah izin baru: pos.bypass_shift_lock, tip.payout, order.delete_permanent
--    - Perbarui default cash.shift_manage (karyawan & kepala_karyawan = false)
-- 2. Tabel & RPC Kantong Tip Karyawan (1 Pool Cabang): public.employee_tips
-- 3. Pemisahan Ketat Transaksi Antar Shift:
--    - orders.shift_handoff_id + trigger cash_flow hanya ikat shift open
--    - close_shift_handoff hanya hitung cf.shift_handoff_id = p_handoff_id
--    - open_shift_handoff mendukung p_opened_at opsional (tervalidasi)
-- 4. Upgrade create_pos_order_with_hold:
--    - p_work_mode ('queued' | 'in_progress' | 'completed')
--    - p_tip_amount & p_tip_payment_method
--    - Bypass shift lock untuk role dengan pos.bypass_shift_lock -> masuk Kas Titipan
-- 5. Statistik Karyawan Per-Unit (get_staff_commission_report)
-- 6. Antrean Order tampilkan status 'cancelled' + Hapus Satuan khusus Maintainer
-- 7. Upgrade get_cash_flow_statement: pisahkan Refund Batal dari Pengeluaran Operasional
--    dan ikat shift secara ketat per shift_handoff_id + sertakan ringkasan tip
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. RBAC Dinamis: seed izin baru & sesuaikan default role_permissions
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_roles constant public.user_role[] := ARRAY[
    'owner', 'admin_kasir', 'maintainer', 'karyawan', 'manager', 'finance', 'kepala_karyawan'
  ]::public.user_role[];
  v_role public.user_role;
BEGIN
  FOREACH v_role IN ARRAY v_roles LOOP
    INSERT INTO public.role_permissions (role, permission_key, enabled)
    VALUES
      (v_role, 'pos.bypass_shift_lock', v_role::text IN ('karyawan', 'kepala_karyawan')),
      (v_role, 'tip.payout',            v_role::text IN ('owner', 'maintainer', 'finance')),
      (v_role, 'order.delete_permanent', v_role::text = 'maintainer')
    ON CONFLICT (role, permission_key) DO NOTHING;
  END LOOP;

  -- Karyawan & Kepala Karyawan defaultnya tidak memegang buka/tutup kasir shift office
  -- (bisa diubah sewaktu-waktu lewat /pengaturan/hak-akses).
  UPDATE public.role_permissions
     SET enabled = false, updated_at = now()
   WHERE permission_key = 'cash.shift_manage'
     AND role IN ('karyawan'::public.user_role, 'kepala_karyawan'::public.user_role);
END $$;

-- ----------------------------------------------------------------------------
-- 2. Tabel & RPC Kantong Tip Karyawan (1 Pool Cabang)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.employee_tips (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id        uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  order_id         uuid NULL REFERENCES public.orders(id) ON DELETE SET NULL,
  shift_handoff_id uuid NULL REFERENCES public.shift_handoffs(id) ON DELETE SET NULL,
  amount           numeric(12,2) NOT NULL CHECK (amount > 0),
  payment_method   public.payment_method NOT NULL DEFAULT 'cash'::public.payment_method,
  holder_bucket    text NOT NULL DEFAULT 'owner_wallet'
                   CHECK (holder_bucket IN ('owner_wallet', 'branch_cash', 'employee_hold')),
  payout_status    text NOT NULL DEFAULT 'unpaid'
                   CHECK (payout_status IN ('unpaid', 'paid_out')),
  paid_out_at      timestamptz NULL,
  paid_out_by      uuid NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  payout_note      text NULL,
  notes            text NULL,
  created_by       uuid NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_employee_tips_branch_date
  ON public.employee_tips (branch_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_employee_tips_payout
  ON public.employee_tips (branch_id, payout_status, created_at DESC);

ALTER TABLE public.employee_tips ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS employee_tips_select ON public.employee_tips;
CREATE POLICY employee_tips_select ON public.employee_tips
  FOR SELECT TO authenticated
  USING (public.can_access_branch(branch_id));

CREATE OR REPLACE FUNCTION public.record_standalone_tip(
  p_branch_id      uuid,
  p_amount         numeric,
  p_payment_method public.payment_method DEFAULT 'qris'::public.payment_method,
  p_notes          text DEFAULT NULL
)
RETURNS public.employee_tips
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_profile       uuid;
  v_branch        uuid;
  v_open_shift_id uuid;
  v_is_cash_holder boolean;
  v_bucket        text;
  v_row           public.employee_tips%rowtype;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Harus login untuk mencatat tip karyawan.';
  END IF;

  v_profile := public.current_profile_id();
  IF v_profile IS NULL THEN RAISE EXCEPTION 'Sesi tidak valid.'; END IF;

  IF NOT COALESCE(public.has_permission('pos.create'), false)
     AND NOT COALESCE(public.has_permission('cash.record_payment'), false) THEN
    RAISE EXCEPTION 'Peran Anda tidak berwenang mencatat tip karyawan.';
  END IF;

  v_branch := COALESCE(
    p_branch_id,
    (SELECT p.branch_id FROM public.profiles p WHERE p.id = v_profile)
  );
  IF v_branch IS NULL OR NOT public.can_access_branch(v_branch) THEN
    RAISE EXCEPTION 'Cabang tidak valid atau tidak dapat diakses.';
  END IF;

  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Nominal tip harus lebih dari Rp 0.';
  END IF;

  SELECT sh.id INTO v_open_shift_id
    FROM public.shift_handoffs sh
   WHERE sh.branch_id = v_branch
     AND sh.status = 'open'::public.shift_handoff_status
   ORDER BY sh.opened_at DESC
   LIMIT 1;

  v_is_cash_holder := v_open_shift_id IS NOT NULL
    AND (
      COALESCE(public.has_permission('cash.view_branch'), false)
      OR EXISTS (
        SELECT 1 FROM public.shift_handoffs sh
        WHERE sh.id = v_open_shift_id AND sh.opened_by = v_profile
      )
    );

  v_bucket := CASE
    WHEN p_payment_method IN ('qris'::public.payment_method, 'bank_transfer'::public.payment_method) THEN 'owner_wallet'
    WHEN v_is_cash_holder THEN 'branch_cash'
    ELSE 'employee_hold'
  END;

  INSERT INTO public.employee_tips (
    branch_id, shift_handoff_id, amount, payment_method, holder_bucket, notes, created_by
  ) VALUES (
    v_branch,
    v_open_shift_id,
    round(p_amount, 2),
    COALESCE(p_payment_method, 'qris'::public.payment_method),
    v_bucket,
    NULLIF(btrim(coalesce(p_notes, '')), ''),
    v_profile
  ) RETURNING * INTO v_row;

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    v_profile, 'tip.recorded', 'employee_tips', v_row.id,
    jsonb_build_object('branch_id', v_branch, 'amount', v_row.amount, 'method', v_row.payment_method::text, 'bucket', v_bucket)
  );

  RETURN v_row;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.record_standalone_tip(uuid, numeric, public.payment_method, text) TO authenticated;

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

  IF NOT COALESCE(public.has_permission('tip.payout'), false)
     AND v_role NOT IN ('owner', 'maintainer', 'maintener', 'finance') THEN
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
END;
$function$;

GRANT EXECUTE ON FUNCTION public.mark_employee_tips_paid_out(uuid, date, date, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_employee_tip_pool_summary(
  p_branch_id uuid DEFAULT NULL,
  p_from      date DEFAULT NULL,
  p_to        date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_staff_count integer := 0;
BEGIN
  SELECT COUNT(*)::integer INTO v_staff_count
    FROM public.profiles p
   WHERE p.is_active = true
     AND p.role IN ('karyawan'::public.user_role, 'kepala_karyawan'::public.user_role)
     AND (p_branch_id IS NULL OR p.branch_id = p_branch_id);

  RETURN (
    WITH filtered AS (
      SELECT
        t.*,
        o.order_number,
        o.license_plate,
        COALESCE(actor.full_name, 'Sistem') AS created_by_name,
        payer.full_name AS paid_out_by_name
      FROM public.employee_tips t
      LEFT JOIN public.orders o ON o.id = t.order_id
      LEFT JOIN public.profiles actor ON actor.id = t.created_by
      LEFT JOIN public.profiles payer ON payer.id = t.paid_out_by
      WHERE (p_branch_id IS NULL OR t.branch_id = p_branch_id)
        AND (p_from IS NULL OR (t.created_at AT TIME ZONE 'Asia/Jakarta')::date >= p_from)
        AND (p_to   IS NULL OR (t.created_at AT TIME ZONE 'Asia/Jakarta')::date <= p_to)
    )
    SELECT jsonb_build_object(
      'total_amount',      COALESCE(SUM(amount), 0),
      'owner_wallet_total',COALESCE(SUM(CASE WHEN holder_bucket = 'owner_wallet' THEN amount ELSE 0 END), 0),
      'qris_total',        COALESCE(SUM(CASE WHEN payment_method = 'qris' THEN amount ELSE 0 END), 0),
      'transfer_total',    COALESCE(SUM(CASE WHEN payment_method = 'bank_transfer' THEN amount ELSE 0 END), 0),
      'cash_total',        COALESCE(SUM(CASE WHEN payment_method = 'cash' THEN amount ELSE 0 END), 0),
      'unpaid_total',      COALESCE(SUM(CASE WHEN payout_status = 'unpaid' THEN amount ELSE 0 END), 0),
      'owner_wallet_unpaid', COALESCE(SUM(CASE WHEN holder_bucket = 'owner_wallet' AND payout_status = 'unpaid' THEN amount ELSE 0 END), 0),
      'paid_out_total',    COALESCE(SUM(CASE WHEN payout_status = 'paid_out' THEN amount ELSE 0 END), 0),
      'count',             COUNT(*),
      'active_staff_count',v_staff_count,
      'equal_share_estimate', CASE WHEN v_staff_count > 0 THEN ROUND(COALESCE(SUM(CASE WHEN payout_status = 'unpaid' THEN amount ELSE 0 END), 0) / v_staff_count, 0) ELSE 0 END,
      'entries', COALESCE((
        SELECT jsonb_agg(
          jsonb_build_object(
            'id', f.id,
            'created_at', f.created_at,
            'date', (f.created_at AT TIME ZONE 'Asia/Jakarta')::date,
            'time_wib', to_char(f.created_at AT TIME ZONE 'Asia/Jakarta', 'HH24:MI'),
            'amount', f.amount,
            'payment_method', f.payment_method::text,
            'holder_bucket', f.holder_bucket,
            'payout_status', f.payout_status,
            'paid_out_at', f.paid_out_at,
            'paid_out_by_name', f.paid_out_by_name,
            'payout_note', f.payout_note,
            'order_id', f.order_id,
            'order_number', f.order_number,
            'license_plate', f.license_plate,
            'notes', f.notes,
            'created_by_name', f.created_by_name
          ) ORDER BY f.created_at DESC
        )
        FROM filtered f
      ), '[]'::jsonb)
    )
    FROM filtered
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_employee_tip_pool_summary(uuid, date, date) TO authenticated;

-- ----------------------------------------------------------------------------
-- 3. Pemisahan Ketat Transaksi Antar Shift & Opsi Jam Buka Shift
-- ----------------------------------------------------------------------------
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS shift_handoff_id uuid NULL REFERENCES public.shift_handoffs(id) ON DELETE SET NULL;

DROP FUNCTION IF EXISTS public.open_shift_handoff(date, numeric, text, uuid);

CREATE OR REPLACE FUNCTION public.open_shift_handoff(
  p_date         date,
  p_opening_cash numeric,
  p_notes        text,
  p_shift_id     uuid DEFAULT NULL::uuid,
  p_opened_at    timestamptz DEFAULT NULL::timestamptz
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_profile       uuid;
  v_branch_id     uuid;
  v_open_id       uuid;
  v_id            uuid;
  v_effective_at  timestamptz;
  v_last_closed   timestamptz;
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

  SELECT id INTO v_open_id
    FROM public.shift_handoffs
   WHERE branch_id = v_branch_id
     AND status = 'open'::public.shift_handoff_status
   ORDER BY opened_at DESC
   LIMIT 1;

  IF v_open_id IS NOT NULL THEN
    RAISE EXCEPTION 'Shift kasir cabang ini masih terbuka. Tutup shift yang sedang berjalan terlebih dahulu sebelum membuka shift baru.';
  END IF;

  v_effective_at := COALESCE(p_opened_at, now());
  IF v_effective_at > now() + interval '5 minutes' THEN
    RAISE EXCEPTION 'Jam buka shift tidak boleh di masa depan.';
  END IF;

  SELECT MAX(closed_at) INTO v_last_closed
    FROM public.shift_handoffs
   WHERE branch_id = v_branch_id
     AND status = 'closed'::public.shift_handoff_status;

  IF v_last_closed IS NOT NULL AND v_effective_at < v_last_closed THEN
    RAISE EXCEPTION 'Jam buka shift tidak boleh mendahului waktu tutup shift sebelumnya (% WIB).',
      TO_CHAR(v_last_closed AT TIME ZONE 'Asia/Jakarta', 'DD/MM/YYYY HH24:MI');
  END IF;

  INSERT INTO public.shift_handoffs (
    shift_date, shift_id, opening_cash, expected_cash, unknown_method_cash,
    status, notes, opened_by, branch_id, opened_at
  )
  VALUES (
    COALESCE(p_date, (v_effective_at AT TIME ZONE 'Asia/Jakarta')::date),
    p_shift_id,
    p_opening_cash,
    p_opening_cash,
    0,
    'open'::public.shift_handoff_status,
    NULLIF(BTRIM(COALESCE(p_notes, '')), ''),
    v_profile,
    v_branch_id,
    v_effective_at
  )
  RETURNING id INTO v_id;

  IF p_opened_at IS NOT NULL THEN
    INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
    VALUES (
      v_profile, 'shift.opened_custom_time', 'shift_handoffs', v_id,
      jsonb_build_object('opened_at', v_effective_at, 'recorded_at', now())
    );
  END IF;

  RETURN v_id;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.open_shift_handoff(date, numeric, text, uuid, timestamptz) TO authenticated;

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
  v_profile        uuid;
  v_row            public.shift_handoffs%rowtype;
  v_cash_in        numeric := 0;
  v_cash_out       numeric := 0;
  v_unknown        numeric := 0;
  v_deposited_cash numeric := 0;
  v_expected       numeric;
  v_diff           numeric;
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

  -- STRICT: hanya hitung mutasi kas yang benar-benar terikat pada shift ini!
  -- Transaksi luar shift / kas titipan (shift_handoff_id IS NULL) tidak ikut terseret.
  SELECT
    COALESCE(SUM(CASE WHEN cf.type = 'in'  AND cf.payment_method = 'cash'::public.payment_method THEN cf.amount ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN cf.type = 'out' AND cf.payment_method = 'cash'::public.payment_method THEN cf.amount ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN cf.type = 'in'  AND cf.payment_method IS NULL THEN cf.amount ELSE 0 END), 0)
  INTO v_cash_in, v_cash_out, v_unknown
  FROM public.cash_flow cf
  WHERE cf.branch_id = v_row.branch_id
    AND cf.shift_handoff_id = p_handoff_id;

  SELECT COALESCE(SUM(d.amount), 0)
    INTO v_deposited_cash
    FROM public.owner_cash_deposits d
   WHERE d.shift_handoff_id = p_handoff_id
     AND d.method = 'cash'
     AND d.status = 'confirmed';

  v_expected := v_row.opening_cash + v_cash_in - v_cash_out - v_deposited_cash;
  v_diff := p_actual_cash - v_expected;

  UPDATE public.shift_handoffs
     SET actual_cash         = p_actual_cash,
         expected_cash       = v_expected,
         unknown_method_cash = v_unknown,
         difference          = v_diff,
         status              = 'closed'::public.shift_handoff_status,
         closed_by           = v_profile,
         closed_at           = now(),
         notes               = COALESCE(NULLIF(BTRIM(COALESCE(p_notes, '')), ''), v_row.notes),
         updated_at          = now()
   WHERE id = p_handoff_id;

  RETURN v_diff;
END;
$function$;

CREATE OR REPLACE FUNCTION public.trg_attach_cash_flow_shift_handoff()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_profile_id uuid;
  v_branch_id  uuid;
  v_shift_id   uuid;
BEGIN
  v_profile_id := COALESCE(NEW.created_by, (SELECT public.current_profile_id()));
  NEW.created_by := v_profile_id;

  v_branch_id := COALESCE(
    NEW.branch_id,
    (SELECT p.branch_id FROM public.profiles p WHERE p.id = v_profile_id)
  );
  NEW.branch_id := v_branch_id;

  -- Jika kategori kas titipan (employee_cash_hold), biarkan shift_handoff_id NULL
  -- sampai nanti diserahkan ke kasir saat shift buka (employee_cash_hold_settlement).
  IF NEW.shift_handoff_id IS NULL AND v_branch_id IS NOT NULL AND COALESCE(NEW.category, '') <> 'employee_cash_hold' THEN
    SELECT sh.id
      INTO v_shift_id
      FROM public.shift_handoffs sh
     WHERE sh.branch_id = v_branch_id
       AND sh.status = 'open'::public.shift_handoff_status
     ORDER BY sh.opened_at DESC
     LIMIT 1;

    NEW.shift_handoff_id := v_shift_id;
  END IF;

  RETURN NEW;
END;
$function$;

-- ----------------------------------------------------------------------------
-- 4. Upgrade create_pos_order_with_hold:
--    - p_work_mode ('queued' | 'in_progress' | 'completed')
--    - p_tip_amount & p_tip_payment_method
--    - pos.bypass_shift_lock -> masuk Kas Titipan saat kasir belum buka
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.create_pos_order_with_hold(
  text, text, public.vehicle_size, text, text, text, jsonb,
  public.payment_method, text, boolean, uuid[]
);

CREATE OR REPLACE FUNCTION public.create_pos_order_with_hold(
  p_license_plate      text,
  p_vehicle_model      text,
  p_vehicle_size       public.vehicle_size,
  p_customer_name      text,
  p_customer_phone     text,
  p_service_package    text,
  p_items              jsonb,
  p_payment_method     public.payment_method DEFAULT 'cash'::public.payment_method,
  p_payment_state      text DEFAULT 'paid'::text,
  p_start_work         boolean DEFAULT false,
  p_team_ids           uuid[] DEFAULT NULL::uuid[],
  p_work_mode          text DEFAULT NULL::text,
  p_tip_amount         numeric DEFAULT 0,
  p_tip_payment_method public.payment_method DEFAULT NULL::public.payment_method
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

  -- Jika kasir belum buka, maka siapa pun (termasuk bypass karyawan/kepala karyawan)
  -- otomatis menjadi pemegang Kas Titipan (bukan kasir shift aktif).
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
    customer_name, customer_phone, service_package,
    total_price, payment_method, status, payment_state,
    paid_amount, paid_by, paid_at,
    cash_hold_profile_id, cash_hold_amount, cash_hold_payment_method,
    branch_id, shift_handoff_id
  ) VALUES (
    upper(nullif(btrim(coalesce(p_license_plate, '')), '')),
    nullif(btrim(coalesce(p_vehicle_model, '')), ''),
    p_vehicle_size,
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

  -- Simpan Kantong Tip Karyawan (terpisah dari omzet toko)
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

  -- Terapkan work mode setelah order_items tersimpan agar trigger consume_order_materials akurat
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
    -- Tidak cek assert_staff_available karena pekerjaan SUDAH SELESAI dan teknisi langsung bebas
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
  public.payment_method, text, boolean, uuid[], text, numeric, public.payment_method
) TO authenticated;

-- ----------------------------------------------------------------------------
-- 5. Statistik Karyawan Per-Unit (get_staff_commission_report)
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.get_staff_commission_report(uuid, date, date);

CREATE FUNCTION public.get_staff_commission_report(
  p_branch_id uuid DEFAULT NULL,
  p_from      date DEFAULT NULL,
  p_to        date DEFAULT NULL
)
RETURNS TABLE (
  profile_id     uuid,
  full_name      text,
  role           text,
  branch_name    text,
  total_orders   bigint,   -- jumlah unit dikerjakan (per-unit sesuai order_items.quantity)
  order_count    bigint,   -- jumlah transaksi / struk order
  lead_orders    bigint,   -- unit di mana ia jadi lead
  member_orders  bigint,   -- unit di mana ia jadi anggota
  total_revenue  numeric,
  lead_revenue   numeric,
  wash_orders    bigint,   -- unit wash
  coating_orders bigint,   -- unit coating
  poles_orders   bigint,   -- unit poles/detailing
  other_orders   bigint    -- unit lainnya
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH order_units AS (
    SELECT
      o.id AS order_id,
      o.branch_id,
      o.total_price,
      o.service_package,
      o.completed_at,
      COALESCE(
        NULLIF(SUM(CASE WHEN COALESCE(oi.item_type, 'service') = 'service' THEN COALESCE(oi.quantity, 1) ELSE 0 END), 0),
        1
      )::bigint AS unit_qty,
      COALESCE(
        SUM(CASE
          WHEN COALESCE(oi.item_type, 'service') = 'service'
           AND (lower(oi.item_name) LIKE '%wash%' OR lower(oi.item_name) LIKE '%cuci%' OR lower(oi.item_name) LIKE '%jamur%')
          THEN COALESCE(oi.quantity, 1) ELSE 0
        END), 0
      )::bigint AS wash_qty,
      COALESCE(
        SUM(CASE
          WHEN COALESCE(oi.item_type, 'service') = 'service'
           AND (lower(oi.item_name) LIKE '%coating%' OR lower(oi.item_name) LIKE '%ceramic%' OR lower(oi.item_name) LIKE '%nano%' OR lower(oi.item_name) LIKE '%graphene%' OR lower(oi.item_name) LIKE '%light package%' OR lower(oi.item_name) LIKE '%premium package%' OR lower(oi.item_name) LIKE '%maintenance%')
          THEN COALESCE(oi.quantity, 1) ELSE 0
        END), 0
      )::bigint AS coating_qty,
      COALESCE(
        SUM(CASE
          WHEN COALESCE(oi.item_type, 'service') = 'service'
           AND (lower(oi.item_name) LIKE '%poles%' OR lower(oi.item_name) LIKE '%polish%' OR lower(oi.item_name) LIKE '%detailing%')
          THEN COALESCE(oi.quantity, 1) ELSE 0
        END), 0
      )::bigint AS poles_qty
    FROM public.orders o
    LEFT JOIN public.order_items oi ON oi.order_id = o.id
    WHERE o.status IN (
      'completed'::public.order_status,
      'menunggu_diambil'::public.order_status,
      'diserahkan'::public.order_status
    )
      AND (p_branch_id IS NULL OR o.branch_id = p_branch_id)
      AND (p_from IS NULL OR (COALESCE(o.completed_at, o.created_at) AT TIME ZONE 'Asia/Jakarta')::date >= p_from)
      AND (p_to   IS NULL OR (COALESCE(o.completed_at, o.created_at) AT TIME ZONE 'Asia/Jakarta')::date <= p_to)
    GROUP BY o.id, o.branch_id, o.total_price, o.service_package, o.completed_at
  )
  SELECT
    p.id                                                    AS profile_id,
    p.full_name::text                                       AS full_name,
    p.role::text                                            AS role,
    COALESCE(b.branch_name::text, '-')                      AS branch_name,
    COALESCE(SUM(ou.unit_qty), 0)::bigint                   AS total_orders,
    COUNT(DISTINCT ou.order_id)::bigint                     AS order_count,
    COALESCE(SUM(ou.unit_qty) FILTER (WHERE tm.is_lead), 0)::bigint       AS lead_orders,
    COALESCE(SUM(ou.unit_qty) FILTER (WHERE NOT tm.is_lead), 0)::bigint   AS member_orders,
    COALESCE(SUM(ou.total_price), 0)                        AS total_revenue,
    COALESCE(SUM(ou.total_price) FILTER (WHERE tm.is_lead), 0) AS lead_revenue,
    COALESCE(SUM(ou.wash_qty), 0)::bigint                   AS wash_orders,
    COALESCE(SUM(ou.coating_qty), 0)::bigint                AS coating_orders,
    COALESCE(SUM(ou.poles_qty), 0)::bigint                  AS poles_orders,
    GREATEST(
      COALESCE(SUM(ou.unit_qty), 0)
      - COALESCE(SUM(ou.wash_qty), 0)
      - COALESCE(SUM(ou.coating_qty), 0)
      - COALESCE(SUM(ou.poles_qty), 0),
      0
    )::bigint                                               AS other_orders
  FROM public.order_team_members tm
  JOIN order_units ou ON ou.order_id = tm.order_id
  JOIN public.profiles p ON p.id = tm.profile_id
  LEFT JOIN public.branches b ON b.id = p.branch_id
  GROUP BY p.id, p.full_name, p.role, b.branch_name
  ORDER BY total_orders DESC, full_name;
$$;

REVOKE ALL ON FUNCTION public.get_staff_commission_report(uuid, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_staff_commission_report(uuid, date, date) TO authenticated;

-- ----------------------------------------------------------------------------
-- 6. Antrean Order tampilkan 'cancelled' + Maintainer Hapus Satuan
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.get_order_queue_with_team(uuid, integer, text);

CREATE FUNCTION public.get_order_queue_with_team(
  p_branch_id     uuid DEFAULT NULL::uuid,
  p_limit         integer DEFAULT 300,
  p_status_filter text DEFAULT 'all'::text
)
RETURNS TABLE(
  id                  uuid,
  order_number        text,
  license_plate       text,
  vehicle_model       text,
  vehicle_size        text,
  customer_name       text,
  customer_phone      text,
  service_package     text,
  status              text,
  total_price         numeric,
  paid_amount         numeric,
  payment_method      text,
  payment_state       text,
  created_at          timestamptz,
  completed_at        timestamptz,
  assigned_to         uuid,
  cancellation_reason text,
  cancelled_at        timestamptz,
  cancel_stage        text,
  branch_id           uuid,
  team                jsonb
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE v_status_filter public.order_status[];
BEGIN
  IF p_status_filter = 'all' THEN
    v_status_filter := ARRAY[
      'queued','in_progress','qc_review','completed',
      'menunggu_pembayaran','menunggu_diambil','diserahkan','cancelled'
    ]::public.order_status[];
  ELSIF p_status_filter = 'selesai' THEN
    v_status_filter := ARRAY['completed','menunggu_pembayaran','menunggu_diambil','diserahkan']::public.order_status[];
  ELSE
    v_status_filter := ARRAY[p_status_filter]::public.order_status[];
  END IF;

  RETURN QUERY
  SELECT
    o.id, o.order_number::text, o.license_plate::text, o.vehicle_model::text,
    o.vehicle_size::text, o.customer_name::text, o.customer_phone::text,
    o.service_package::text, o.status::text, o.total_price,
    COALESCE(o.paid_amount, 0) AS paid_amount,
    o.payment_method::text, o.payment_state::text, o.created_at,
    o.completed_at, o.assigned_to, o.cancellation_reason::text,
    o.cancelled_at, o.cancel_stage::text, o.branch_id,
    COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object('id', tm.profile_id, 'full_name', p.full_name, 'is_lead', tm.is_lead)
        ORDER BY tm.is_lead DESC, p.full_name
      )
      FROM public.order_team_members tm
      JOIN public.profiles p ON p.id = tm.profile_id
      WHERE tm.order_id = o.id
    ), '[]'::jsonb) AS team
  FROM public.orders o
  WHERE (p_branch_id IS NULL OR o.branch_id = p_branch_id)
    AND o.status = ANY(v_status_filter)
  ORDER BY o.created_at DESC
  LIMIT p_limit;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.get_order_queue_with_team(uuid, integer, text) TO authenticated;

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

  IF NOT COALESCE(public.has_permission('order.delete_permanent'), false)
     AND v_role NOT IN ('maintainer', 'maintener') THEN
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
END;
$function$;

GRANT EXECUTE ON FUNCTION public.maintainer_delete_single_order(uuid, text) TO authenticated;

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

  IF NOT COALESCE(public.has_permission('order.delete_permanent'), false)
     AND v_role NOT IN ('maintainer', 'maintener') THEN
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
END;
$function$;

GRANT EXECUTE ON FUNCTION public.maintainer_delete_single_cash_flow(uuid, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 7. Upgrade get_cash_flow_statement:
--    - Shift ketat berdasarkan cf.shift_handoff_id (tidak menyedot order luar shift)
--    - Pisahkan kategori Refund / Koreksi Batal dari Pengeluaran Operasional
--    - Sertakan ringkasan Kantong Tip Karyawan
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_cash_flow_statement(
  p_branch_id uuid DEFAULT NULL,
  p_from      date DEFAULT NULL,
  p_to        date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT COALESCE(public.has_permission('reports.cashflow'), false)
     AND NOT COALESCE(public.has_permission('reports.branch'), false)
     AND NOT COALESCE(public.has_permission('reports.omset'), false) THEN
    RAISE EXCEPTION 'Akses ditolak. Peran Anda tidak berwenang melihat laporan keuangan.';
  END IF;

  RETURN (
    WITH
    txn_raw AS (
      SELECT
        cf.id,
        cf.branch_id,
        cf.type,
        cf.amount,
        cf.category,
        (cf.category IN ('Refund Pembatalan Order', 'Koreksi Pembatalan Order')) AS is_refund,
        COALESCE(
          cf.description,
          CASE
            WHEN o.order_number IS NOT NULL THEN 'Order #' || o.order_number || COALESCE(' (' || o.license_plate || ')', '') || COALESCE(' - ' || o.service_package, '')
            ELSE NULL
          END,
          cf.category
        ) AS description,
        COALESCE(cf.payment_method::text, 'cash') AS payment_method,
        (cf.created_at AT TIME ZONE 'Asia/Jakarta')::date AS txn_date,
        to_char(cf.created_at AT TIME ZONE 'Asia/Jakarta', 'HH24:MI') AS time_wib,
        cf.created_at,
        cf.order_id,
        COALESCE(actor.full_name, 'Sistem') AS actor_name,
        cf.shift_handoff_id AS resolved_handoff_id
      FROM public.cash_flow cf
      LEFT JOIN public.orders o ON o.id = cf.order_id
      LEFT JOIN public.profiles actor ON actor.id = cf.created_by
      WHERE (p_branch_id IS NULL OR cf.branch_id = p_branch_id)
        AND (p_from IS NULL OR (cf.created_at AT TIME ZONE 'Asia/Jakarta')::date >= p_from)
        AND (p_to   IS NULL OR (cf.created_at AT TIME ZONE 'Asia/Jakarta')::date <= p_to)
    ),
    inflow AS (
      SELECT
        COALESCE(SUM(CASE WHEN category IN ('pos_order','employee_cash_hold_settlement') THEN amount ELSE 0 END), 0) AS from_orders,
        COALESCE(SUM(CASE WHEN category NOT IN ('pos_order','employee_cash_hold_settlement') AND type='in' THEN amount ELSE 0 END), 0) AS other_in,
        COALESCE(SUM(CASE WHEN type='in' THEN amount ELSE 0 END), 0) AS total_in
      FROM txn_raw WHERE type = 'in'
    ),
    outflow AS (
      SELECT
        COALESCE(SUM(CASE WHEN NOT is_refund AND category IN ('Perlengkapan Wash','Bahan Detailing') THEN amount ELSE 0 END), 0) AS bahan,
        COALESCE(SUM(CASE WHEN NOT is_refund AND category IN ('Konsumsi Staf') THEN amount ELSE 0 END), 0) AS konsumsi,
        COALESCE(SUM(CASE WHEN NOT is_refund AND category IN ('Operasional Umum') THEN amount ELSE 0 END), 0) AS operasional,
        COALESCE(SUM(CASE WHEN NOT is_refund AND category NOT IN ('Perlengkapan Wash','Bahan Detailing','Konsumsi Staf','Operasional Umum') AND type='out' THEN amount ELSE 0 END), 0) AS lainnya,
        COALESCE(SUM(CASE WHEN NOT is_refund AND type='out' THEN amount ELSE 0 END), 0) AS total_out,
        COALESCE(SUM(CASE WHEN is_refund AND type='out' THEN amount ELSE 0 END), 0) AS total_refunds
      FROM txn_raw WHERE type = 'out'
    ),
    methods_list AS (
      SELECT 'cash' AS method UNION ALL SELECT 'qris' UNION ALL SELECT 'bank_transfer'
    ),
    by_method AS (
      SELECT
        m.method,
        COALESCE(SUM(CASE WHEN t.type='in' THEN t.amount ELSE 0 END), 0) AS masuk,
        COALESCE(SUM(CASE WHEN t.type='out' AND NOT t.is_refund THEN t.amount ELSE 0 END), 0) AS keluar,
        COALESCE(SUM(CASE WHEN t.type='out' AND t.is_refund THEN t.amount ELSE 0 END), 0) AS refund_keluar,
        COALESCE(COUNT(CASE WHEN t.type='in' THEN 1 END), 0) AS count_in,
        COALESCE(COUNT(CASE WHEN t.type='out' AND NOT t.is_refund THEN 1 END), 0) AS count_out
      FROM methods_list m
      LEFT JOIN txn_raw t ON t.payment_method = m.method
      GROUP BY m.method
    ),
    daily AS (
      SELECT
        txn_date,
        SUM(CASE WHEN type='in' THEN amount ELSE 0 END) AS masuk,
        SUM(CASE WHEN type='out' AND NOT is_refund THEN amount ELSE 0 END) AS keluar,
        SUM(CASE WHEN type='out' AND is_refund THEN amount ELSE 0 END) AS refund_keluar,
        SUM(CASE WHEN type='in' THEN amount ELSE -amount END) AS net
      FROM txn_raw
      GROUP BY txn_date
      ORDER BY txn_date DESC
    ),
    shift_groups AS (
      SELECT
        t.txn_date,
        COALESCE(t.resolved_handoff_id::text, 'outside') AS group_key,
        t.resolved_handoff_id AS handoff_id,
        COALESCE(s.name, CASE WHEN t.resolved_handoff_id IS NULL THEN 'Luar Shift / Kas Titipan' ELSE 'Shift Kasir' END) AS shift_name,
        COALESCE(opener.full_name, CASE WHEN t.resolved_handoff_id IS NULL THEN 'Non-Shift' ELSE 'Petugas' END) AS cashier_name,
        COALESCE(opener.role::text, '-') AS cashier_role,
        closer.full_name AS closed_by_name,
        sh.opened_at,
        sh.closed_at,
        COALESCE(sh.status::text, 'outside') AS shift_status,
        COALESCE(sh.opening_cash, 0) AS opening_cash,
        sh.actual_cash,
        sh.expected_cash,
        sh.difference,
        SUM(CASE WHEN t.type='in' THEN t.amount ELSE 0 END) AS masuk,
        SUM(CASE WHEN t.type='out' AND NOT t.is_refund THEN t.amount ELSE 0 END) AS keluar,
        SUM(CASE WHEN t.type='out' AND t.is_refund THEN t.amount ELSE 0 END) AS refund_keluar,
        SUM(CASE WHEN t.type='in' THEN t.amount ELSE -t.amount END) AS net,
        SUM(CASE WHEN t.type='in'  AND t.payment_method='cash' THEN t.amount ELSE 0 END) AS cash_in,
        SUM(CASE WHEN t.type='out' AND t.payment_method='cash' THEN t.amount ELSE 0 END) AS cash_out,
        SUM(CASE WHEN t.type='in'  AND t.payment_method='qris' THEN t.amount ELSE 0 END) AS qris_in,
        SUM(CASE WHEN t.type='out' AND t.payment_method='qris' THEN t.amount ELSE 0 END) AS qris_out,
        SUM(CASE WHEN t.type='in'  AND t.payment_method='bank_transfer' THEN t.amount ELSE 0 END) AS transfer_in,
        SUM(CASE WHEN t.type='out' AND t.payment_method='bank_transfer' THEN t.amount ELSE 0 END) AS transfer_out,
        jsonb_agg(
          jsonb_build_object(
            'id', t.id,
            'date', t.txn_date,
            'time_wib', t.time_wib,
            'created_at', t.created_at,
            'type', t.type,
            'amount', t.amount,
            'category', t.category,
            'is_refund', t.is_refund,
            'description', t.description,
            'payment_method', t.payment_method,
            'order_id', t.order_id,
            'actor_name', t.actor_name
          ) ORDER BY t.created_at DESC, t.id
        ) AS transactions
      FROM txn_raw t
      LEFT JOIN public.shift_handoffs sh ON sh.id = t.resolved_handoff_id
      LEFT JOIN public.shifts s ON s.id = sh.shift_id
      LEFT JOIN public.profiles opener ON opener.id = sh.opened_by
      LEFT JOIN public.profiles closer ON closer.id = sh.closed_by
      GROUP BY
        t.txn_date, t.resolved_handoff_id, s.name, opener.full_name, opener.role,
        closer.full_name, sh.opened_at, sh.closed_at, sh.status,
        sh.opening_cash, sh.actual_cash, sh.expected_cash, sh.difference
    ),
    daily_breakdown AS (
      SELECT
        d.txn_date AS date,
        d.masuk,
        d.keluar,
        d.refund_keluar,
        d.net,
        COALESCE(SUM(sg.cash_in), 0) AS cash_in,
        COALESCE(SUM(sg.qris_in), 0) AS qris_in,
        COALESCE(SUM(sg.transfer_in), 0) AS transfer_in,
        COALESCE(jsonb_agg(
          jsonb_build_object(
            'group_key', sg.group_key,
            'handoff_id', sg.handoff_id,
            'shift_name', sg.shift_name,
            'cashier_name', sg.cashier_name,
            'cashier_role', sg.cashier_role,
            'closed_by_name', sg.closed_by_name,
            'opened_at', sg.opened_at,
            'closed_at', sg.closed_at,
            'status', sg.shift_status,
            'opening_cash', sg.opening_cash,
            'actual_cash', sg.actual_cash,
            'expected_cash', sg.expected_cash,
            'difference', sg.difference,
            'masuk', sg.masuk,
            'keluar', sg.keluar,
            'refund_keluar', sg.refund_keluar,
            'net', sg.net,
            'cash_in', sg.cash_in,
            'cash_out', sg.cash_out,
            'qris_in', sg.qris_in,
            'qris_out', sg.qris_out,
            'transfer_in', sg.transfer_in,
            'transfer_out', sg.transfer_out,
            'transactions', sg.transactions
          ) ORDER BY sg.opened_at ASC NULLS LAST
        ), '[]'::jsonb) AS shifts
      FROM daily d
      LEFT JOIN shift_groups sg ON sg.txn_date = d.txn_date
      GROUP BY d.txn_date, d.masuk, d.keluar, d.refund_keluar, d.net
      ORDER BY d.txn_date DESC
    ),
    detail AS (
      SELECT jsonb_agg(
        jsonb_build_object(
          'id', t.id,
          'date', t.txn_date,
          'time_wib', t.time_wib,
          'created_at', t.created_at,
          'type', t.type,
          'amount', t.amount,
          'category', t.category,
          'is_refund', t.is_refund,
          'description', t.description,
          'payment_method', t.payment_method,
          'order_id', t.order_id,
          'actor_name', t.actor_name
        ) ORDER BY t.created_at DESC, t.id
      ) AS rows FROM txn_raw t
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
                       'total',        o.total_out,
                       'refunds',      o.total_refunds
                     ),
      'net_cash',    i.total_in - o.total_out - o.total_refunds,
      'by_method',   COALESCE((SELECT jsonb_agg(jsonb_build_object(
                       'method', m.method,
                       'masuk',  m.masuk,
                       'keluar', m.keluar,
                       'refund_keluar', m.refund_keluar,
                       'count_in', m.count_in,
                       'count_out', m.count_out
                     )) FROM by_method m), '[]'),
      'daily',       COALESCE((SELECT jsonb_agg(jsonb_build_object(
                       'date', d.txn_date, 'masuk', d.masuk,
                       'keluar', d.keluar, 'refund_keluar', d.refund_keluar, 'net', d.net
                     )) FROM daily d), '[]'),
      'daily_breakdown', COALESCE((SELECT jsonb_agg(row_to_json(db)) FROM daily_breakdown db), '[]'),
      'transactions', COALESCE((SELECT d.rows FROM detail d), '[]'),
      'generated_at', now()
    )
    FROM inflow i, outflow o
  );
END;
$$;
