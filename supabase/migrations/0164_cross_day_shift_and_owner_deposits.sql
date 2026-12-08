-- 0164_cross_day_shift_and_owner_deposits.sql
--
-- 1. Tabel & RPC public.owner_cash_deposits untuk pencatatan setoran kas
--    (tunai / transfer) dari Finance / Admin / Kasir ke Owner.
-- 2. RPC get_branch_cash_balance(p_branch_id) untuk menghitung saldo kas tunai
--    riil yang masih dipegang cabang vs yang sudah disetor ke Owner.
-- 3. Pembaruan open_shift_handoff & close_shift_handoff agar shift kasir tetap
--    berjalan lintas hari (tidak reset otomatis lewat jam 12 malam) hingga
--    benar-benar ditutup manual, serta menghitung kas sejak opened_at.

CREATE TABLE IF NOT EXISTS public.owner_cash_deposits (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id         uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  deposited_by      uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  received_by       uuid NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  shift_handoff_id  uuid NULL REFERENCES public.shift_handoffs(id) ON DELETE SET NULL,
  amount            numeric(14,2) NOT NULL CHECK (amount > 0),
  method            text NOT NULL CHECK (method IN ('cash', 'bank_transfer')),
  deposit_date      date NOT NULL DEFAULT ((now() AT TIME ZONE 'Asia/Jakarta')::date),
  notes             text NULL,
  proof_photo_url   text NULL,
  status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'rejected')),
  rejection_reason  text NULL,
  confirmed_at      timestamptz NULL,
  created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_owner_cash_deposits_branch_date
  ON public.owner_cash_deposits (branch_id, deposit_date DESC, created_at DESC);

ALTER TABLE public.owner_cash_deposits ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS owner_cash_deposits_select ON public.owner_cash_deposits;
CREATE POLICY owner_cash_deposits_select ON public.owner_cash_deposits
  FOR SELECT TO authenticated
  USING (public.can_access_branch(branch_id));

CREATE OR REPLACE FUNCTION public.get_branch_cash_balance(p_branch_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_cash_in     numeric := 0;
  v_cash_out    numeric := 0;
  v_confirmed   numeric := 0;
  v_pending     numeric := 0;
BEGIN
  IF p_branch_id IS NULL THEN
    RETURN jsonb_build_object(
      'cash_in', 0, 'cash_out', 0,
      'confirmed_deposits', 0, 'pending_deposits', 0, 'cash_on_hand', 0
    );
  END IF;

  SELECT
    COALESCE(SUM(CASE WHEN type = 'in' AND COALESCE(payment_method::text, 'cash') = 'cash' THEN amount ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN type = 'out' AND COALESCE(payment_method::text, 'cash') = 'cash' THEN amount ELSE 0 END), 0)
  INTO v_cash_in, v_cash_out
  FROM public.cash_flow
  WHERE branch_id = p_branch_id;

  SELECT
    COALESCE(SUM(CASE WHEN status = 'confirmed' AND method = 'cash' THEN amount ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN status = 'pending' AND method = 'cash' THEN amount ELSE 0 END), 0)
  INTO v_confirmed, v_pending
  FROM public.owner_cash_deposits
  WHERE branch_id = p_branch_id;

  RETURN jsonb_build_object(
    'cash_in', v_cash_in,
    'cash_out', v_cash_out,
    'confirmed_deposits', v_confirmed,
    'pending_deposits', v_pending,
    'cash_on_hand', GREATEST(v_cash_in - v_cash_out - v_confirmed, 0)
  );
END;
$function$;

GRANT EXECUTE ON FUNCTION public.get_branch_cash_balance(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.submit_owner_cash_deposit(
  p_branch_id uuid,
  p_amount numeric,
  p_method text,
  p_notes text DEFAULT NULL,
  p_proof_photo_url text DEFAULT NULL,
  p_shift_handoff_id uuid DEFAULT NULL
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
    RAISE EXCEPTION 'Harus login untuk mengajukan setoran ke owner.';
  END IF;

  v_profile := public.current_profile_id();
  IF v_profile IS NULL THEN RAISE EXCEPTION 'Sesi tidak valid.'; END IF;

  SELECT role::text INTO v_role FROM public.profiles WHERE id = v_profile;
  IF NOT COALESCE(public.has_permission('cash.petty_manage'), false)
     AND NOT COALESCE(public.has_permission('cash.shift_manage'), false)
     AND v_role NOT IN ('owner', 'maintainer', 'maintener', 'finance', 'manager', 'admin_kasir') THEN
    RAISE EXCEPTION 'Peran Anda tidak berwenang mengajukan setoran kas ke owner.';
  END IF;

  IF NOT public.can_access_branch(p_branch_id) THEN
    RAISE EXCEPTION 'Cabang tidak dapat diakses.';
  END IF;

  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Nominal setoran harus lebih dari 0.';
  END IF;

  IF p_method NOT IN ('cash', 'bank_transfer') THEN
    RAISE EXCEPTION 'Metode setoran harus cash atau bank_transfer.';
  END IF;

  INSERT INTO public.owner_cash_deposits (
    branch_id, deposited_by, shift_handoff_id, amount, method,
    notes, proof_photo_url, status
  ) VALUES (
    p_branch_id,
    v_profile,
    p_shift_handoff_id,
    p_amount,
    p_method,
    NULLIF(btrim(coalesce(p_notes, '')), ''),
    NULLIF(btrim(coalesce(p_proof_photo_url, '')), ''),
    CASE WHEN v_role IN ('owner', 'maintainer', 'maintener') THEN 'confirmed' ELSE 'pending' END
  ) RETURNING * INTO v_row;

  IF v_row.status = 'confirmed' THEN
    UPDATE public.owner_cash_deposits
       SET received_by = v_profile,
           confirmed_at = now()
     WHERE id = v_row.id
     RETURNING * INTO v_row;
  END IF;

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    v_profile, 'cash.owner_deposit.created', 'owner_cash_deposits', v_row.id,
    jsonb_build_object('branch_id', p_branch_id, 'amount', p_amount, 'method', p_method, 'status', v_row.status)
  );

  RETURN v_row;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.submit_owner_cash_deposit(uuid, numeric, text, text, text, uuid) TO authenticated;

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
  SELECT role::text INTO v_role FROM public.profiles WHERE id = v_profile;

  IF v_role NOT IN ('owner', 'maintainer', 'maintener') THEN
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
END;
$function$;

GRANT EXECUTE ON FUNCTION public.decide_owner_cash_deposit(uuid, text, text) TO authenticated;

-- Perbarui open_shift_handoff agar tidak membuat shift ganda jika masih ada shift open
CREATE OR REPLACE FUNCTION public.open_shift_handoff(
  p_date date,
  p_opening_cash numeric,
  p_notes text,
  p_shift_id uuid DEFAULT NULL::uuid
)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_profile   uuid;
  v_branch_id uuid;
  v_open_id   uuid;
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

  SELECT id INTO v_open_id
    FROM public.shift_handoffs
   WHERE branch_id = v_branch_id
     AND status = 'open'::public.shift_handoff_status
   ORDER BY opened_at DESC
   LIMIT 1;

  IF v_open_id IS NOT NULL THEN
    RAISE EXCEPTION 'Shift kasir cabang ini masih terbuka. Tutup shift yang sedang berjalan terlebih dahulu sebelum membuka shift baru.';
  END IF;

  INSERT INTO public.shift_handoffs (
    shift_date, shift_id, opening_cash, expected_cash, unknown_method_cash,
    status, notes, opened_by, branch_id
  )
  VALUES (
    p_date, p_shift_id, p_opening_cash, p_opening_cash, 0,
    'open'::public.shift_handoff_status,
    NULLIF(BTRIM(COALESCE(p_notes, '')), ''), v_profile, v_branch_id
  )
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$function$;

-- Perbarui close_shift_handoff agar menghitung seluruh kas sejak opened_at (lintas hari)
-- dikurangi setoran tunai ke Owner yang berasal dari shift ini
CREATE OR REPLACE FUNCTION public.close_shift_handoff(
  p_handoff_id uuid,
  p_actual_cash numeric,
  p_notes text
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

  SELECT
    COALESCE(SUM(CASE WHEN cf.type = 'in' AND cf.payment_method = 'cash'::public.payment_method THEN cf.amount ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN cf.type = 'out' AND cf.payment_method = 'cash'::public.payment_method THEN cf.amount ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN cf.type = 'in' AND cf.payment_method IS NULL THEN cf.amount ELSE 0 END), 0)
  INTO v_cash_in, v_cash_out, v_unknown
  FROM public.cash_flow cf
  WHERE cf.branch_id = v_row.branch_id
    AND cf.created_at >= v_row.opened_at
    AND (cf.shift_handoff_id IS NULL OR cf.shift_handoff_id = p_handoff_id);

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
