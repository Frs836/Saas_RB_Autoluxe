-- 0178: Separate MP3 sound URLs for Open/Close/Absen alarms,
-- fix advance_handover from completed/qc_passed -> menunggu_diambil/diserahkan,
-- and sync orders.payment_method in record_order_payment.

ALTER TABLE public.branches
  ADD COLUMN IF NOT EXISTS alarm_open_sound_url  text,
  ADD COLUMN IF NOT EXISTS alarm_close_sound_url text,
  ADD COLUMN IF NOT EXISTS alarm_absen_sound_url text;

-- Backfill per-alarm URLs from legacy alarm_sound_url if present
UPDATE public.branches
SET
  alarm_open_sound_url  = COALESCE(alarm_open_sound_url, alarm_sound_url),
  alarm_close_sound_url = COALESCE(alarm_close_sound_url, alarm_sound_url),
  alarm_absen_sound_url = COALESCE(alarm_absen_sound_url, alarm_sound_url)
WHERE alarm_sound_url IS NOT NULL;

CREATE OR REPLACE FUNCTION public.update_branch_alarm_settings(
  p_branch_id                 uuid,
  p_alarm_open_enabled        boolean,
  p_alarm_open_offset_minutes integer,
  p_alarm_close_enabled       boolean,
  p_alarm_close_offset_minutes integer,
  p_alarm_absen_enabled       boolean,
  p_alarm_absen_offset_minutes integer,
  p_alarm_duration_seconds    integer,
  p_alarm_sound_url           text DEFAULT NULL::text,
  p_alarm_open_sound_url      text DEFAULT NULL::text,
  p_alarm_close_sound_url     text DEFAULT NULL::text,
  p_alarm_absen_sound_url     text DEFAULT NULL::text
)
RETURNS branches
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_actor  uuid;
  v_branch public.branches%rowtype;
BEGIN
  v_actor := public.current_profile_id();
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Sesi tidak valid.'; END IF;

  IF NOT COALESCE(public.has_permission('system.alarm_settings'), false)
     AND NOT COALESCE(public.has_permission('branch.manage'), false) THEN
    RAISE EXCEPTION 'Peran Anda tidak memiliki izin mengatur Alarm Operasional.';
  END IF;

  IF NOT COALESCE(public.can_access_branch(p_branch_id), false) THEN
    RAISE EXCEPTION 'Cabang berada di luar wewenang Anda.';
  END IF;

  UPDATE public.branches
     SET alarm_open_enabled         = COALESCE(p_alarm_open_enabled, true),
         alarm_open_offset_minutes  = GREATEST(1, LEAST(120, COALESCE(p_alarm_open_offset_minutes, 10))),
         alarm_close_enabled        = COALESCE(p_alarm_close_enabled, true),
         alarm_close_offset_minutes = GREATEST(1, LEAST(120, COALESCE(p_alarm_close_offset_minutes, 10))),
         alarm_absen_enabled        = COALESCE(p_alarm_absen_enabled, true),
         alarm_absen_offset_minutes = GREATEST(1, LEAST(120, COALESCE(p_alarm_absen_offset_minutes, 10))),
         alarm_duration_seconds     = GREATEST(0, LEAST(600, COALESCE(p_alarm_duration_seconds, 60))),
         alarm_sound_url            = NULLIF(btrim(COALESCE(p_alarm_sound_url, '')), ''),
         alarm_open_sound_url       = NULLIF(btrim(COALESCE(p_alarm_open_sound_url, '')), ''),
         alarm_close_sound_url      = NULLIF(btrim(COALESCE(p_alarm_close_sound_url, '')), ''),
         alarm_absen_sound_url      = NULLIF(btrim(COALESCE(p_alarm_absen_sound_url, '')), ''),
         updated_at                 = now()
   WHERE id = p_branch_id
   RETURNING * INTO v_branch;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cabang tidak ditemukan.';
  END IF;

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    v_actor, 'branch.alarm_settings_updated', 'branches', p_branch_id,
    jsonb_build_object(
      'open_offset', v_branch.alarm_open_offset_minutes,
      'close_offset', v_branch.alarm_close_offset_minutes,
      'absen_offset', v_branch.alarm_absen_offset_minutes,
      'duration_sec', v_branch.alarm_duration_seconds,
      'open_sound_url', v_branch.alarm_open_sound_url,
      'close_sound_url', v_branch.alarm_close_sound_url,
      'absen_sound_url', v_branch.alarm_absen_sound_url
    )
  );

  RETURN v_branch;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.update_branch_alarm_settings(
  uuid, boolean, integer, boolean, integer, boolean, integer, integer, text, text, text, text
) TO authenticated;

-- Fix advance_handover so completed / qc_passed orders can move to menunggu_diambil / diserahkan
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
    (v_order.status IN ('menunggu_pembayaran', 'completed', 'qc_passed') AND p_next = 'menunggu_diambil') OR
    (v_order.status IN ('menunggu_diambil', 'completed', 'qc_passed')    AND p_next = 'diserahkan')
  ) THEN
    RAISE EXCEPTION
      'Status tidak bisa berubah dari % ke %. Alur: completed/menunggu_pembayaran -> menunggu_diambil -> diserahkan.',
      v_order.status, p_next
      USING errcode = '22023';
  END IF;

  IF v_order.payment_state IN ('unpaid'::public.order_payment_state, 'partial'::public.order_payment_state) THEN
    RAISE EXCEPTION 'Order ini belum lunas. Selesaikan pembayaran terlebih dahulu via Kas > Bayar Nanti.';
  END IF;

  PERFORM pg_catalog.set_config('app.trusted_order_write', 'on', true);

  UPDATE public.orders
     SET status = p_next,
         completed_at = CASE WHEN p_next = 'diserahkan' THEN COALESCE(completed_at, now()) ELSE completed_at END,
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

-- Sync orders.payment_method when record_order_payment is called
CREATE OR REPLACE FUNCTION public.record_order_payment(
  p_order_id uuid,
  p_amount numeric,
  p_payment_method public.payment_method,
  p_payment_type text,
  p_note text DEFAULT NULL::text
)
RETURNS public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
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
    payment_state  = v_new_state,
    payment_method = COALESCE(p_payment_method, payment_method),
    paid_amount    = CASE WHEN v_new_paid >= total_price THEN total_price ELSE v_new_paid END,
    paid_by        = CASE WHEN v_new_state = 'paid' THEN v_profile_id ELSE paid_by END,
    paid_at        = CASE WHEN v_new_state = 'paid' THEN now() ELSE paid_at END,
    status         = v_new_status,
    updated_at     = now()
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
$function$;

-- Backfill orders.payment_method from latest order_payments row where orders.payment_method IS NULL
SELECT pg_catalog.set_config('app.trusted_order_write', 'on', true);
UPDATE public.orders o
SET payment_method = sub.payment_method
FROM (
  SELECT DISTINCT ON (order_id) order_id, payment_method
  FROM public.order_payments
  ORDER BY order_id, created_at DESC
) sub
WHERE o.id = sub.order_id
  AND o.payment_method IS NULL;
SELECT pg_catalog.set_config('app.trusted_order_write', 'off', true);
