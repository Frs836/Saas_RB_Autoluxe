-- 0165_cancel_order_face_and_payment_method_fix.sql
--
-- Case 1: Validasi pembatalan order dengan:
--   - Tahap pengerjaan (cancel_stage) & alasan wajib
--   - Checklist bahan yang benar-benar sudah terpakai (hanya bahan yang TIDAK
--     dicentang yang dikembalikan ke stok)
--   - Verifikasi wajah (Face ID) penerima pembatalan + refund kas opsional
-- Case 2: Koreksi metode pembayaran salah input (cash <-> qris <-> bank_transfer)
--   secara atomik di orders, order_payments, dan cash_flow.

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS cancelled_by      uuid NULL REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS cancelled_at      timestamptz NULL,
  ADD COLUMN IF NOT EXISTS cancel_stage      text NULL,
  ADD COLUMN IF NOT EXISTS cancel_face_score numeric NULL;

CREATE OR REPLACE FUNCTION public.get_order_consumed_materials(p_order_id uuid)
 RETURNS TABLE(
   log_id uuid,
   material_name text,
   unit text,
   quantity numeric,
   is_bundle boolean
 )
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN QUERY
  SELECT
    sl.id AS log_id,
    COALESCE(ii.item_name, bi.bundle_name, 'Bahan')::text AS material_name,
    COALESCE(ii.unit, bi.unit, '')::text AS unit,
    sl.quantity,
    (sl.bundle_id IS NOT NULL) AS is_bundle
  FROM public.stock_logs sl
  LEFT JOIN public.inventory_items ii ON ii.id = sl.item_id
  LEFT JOIN public.bundle_items bi ON bi.id = sl.bundle_id
  WHERE sl.reference_id = p_order_id
    AND sl.log_type = 'out'::public.stock_log_type
    AND NOT EXISTS (
      SELECT 1 FROM public.stock_logs rb
      WHERE rb.reference_id = p_order_id
        AND rb.log_type = 'in'::public.stock_log_type
        AND (
          (rb.item_id IS NOT NULL AND rb.item_id = sl.item_id) OR
          (rb.bundle_id IS NOT NULL AND rb.bundle_id = sl.bundle_id)
        )
    )
  ORDER BY sl.created_at ASC;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.get_order_consumed_materials(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.restore_selected_order_materials(
  p_order_id uuid,
  p_consumed_log_ids uuid[] DEFAULT ARRAY[]::uuid[]
)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_log       record;
  v_balance   numeric;
  v_restored  integer := 0;
  v_consumed  uuid[] := COALESCE(p_consumed_log_ids, ARRAY[]::uuid[]);
BEGIN
  FOR v_log IN
    SELECT sl.*
    FROM public.stock_logs sl
    WHERE sl.reference_id = p_order_id
      AND sl.log_type = 'out'::public.stock_log_type
      AND NOT (sl.id = ANY(v_consumed))
      AND NOT EXISTS (
        SELECT 1 FROM public.stock_logs rb
        WHERE rb.reference_id = p_order_id
          AND rb.log_type = 'in'::public.stock_log_type
          AND (
            (rb.item_id IS NOT NULL AND rb.item_id = sl.item_id) OR
            (rb.bundle_id IS NOT NULL AND rb.bundle_id = sl.bundle_id)
          )
      )
  LOOP
    IF v_log.item_id IS NOT NULL THEN
      UPDATE public.inventory_items
         SET current_stock = current_stock + v_log.quantity
       WHERE id = v_log.item_id
       RETURNING current_stock INTO v_balance;

      INSERT INTO public.stock_logs (
        branch_id, item_id, bundle_id, log_type, quantity, balance_after,
        reference_id, created_by, note, unit_cost, cost_amount
      ) VALUES (
        v_log.branch_id,
        v_log.item_id,
        NULL,
        'in'::public.stock_log_type,
        v_log.quantity,
        v_balance,
        p_order_id,
        public.current_profile_id(),
        'Rollback sebagian pembatalan order #' || SUBSTRING(p_order_id::text, 1, 8),
        v_log.unit_cost,
        v_log.cost_amount
      );
      v_restored := v_restored + 1;
    END IF;

    IF v_log.bundle_id IS NOT NULL THEN
      UPDATE public.bundle_items
         SET current_stock = current_stock + v_log.quantity
       WHERE id = v_log.bundle_id
       RETURNING current_stock INTO v_balance;

      INSERT INTO public.stock_logs (
        branch_id, item_id, bundle_id, log_type, quantity, balance_after,
        reference_id, created_by, note, unit_cost, cost_amount
      ) VALUES (
        v_log.branch_id,
        NULL,
        v_log.bundle_id,
        'in'::public.stock_log_type,
        v_log.quantity,
        v_balance,
        p_order_id,
        public.current_profile_id(),
        'Rollback sebagian racikan order #' || SUBSTRING(p_order_id::text, 1, 8),
        v_log.unit_cost,
        v_log.cost_amount
      );
      v_restored := v_restored + 1;
    END IF;
  END LOOP;

  RETURN v_restored;
END;
$function$;

CREATE OR REPLACE FUNCTION public.cancel_order_validated(
  p_order_id uuid,
  p_reason text,
  p_stage text,
  p_consumed_log_ids uuid[] DEFAULT ARRAY[]::uuid[],
  p_face_descriptor double precision[] DEFAULT NULL,
  p_refund_cash boolean DEFAULT true
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_profile       uuid;
  v_order         public.orders%rowtype;
  v_stored        double precision[];
  v_threshold     double precision;
  v_similarity    double precision;
  v_restored_cnt  integer := 0;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Pembatalan hanya bisa dilakukan oleh pengguna yang sudah masuk.';
  END IF;

  IF NOT COALESCE((SELECT public.has_permission('order.cancel')), false) THEN
    RAISE EXCEPTION 'Peran Anda tidak berwenang membatalkan order.';
  END IF;

  v_profile := public.current_profile_id();
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'Sesi tidak valid.';
  END IF;

  IF length(btrim(coalesce(p_reason, ''))) < 5 THEN
    RAISE EXCEPTION 'Alasan pembatalan wajib diisi minimal 5 karakter.';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order tidak ditemukan.';
  END IF;

  IF NOT public.can_access_branch(v_order.branch_id) THEN
    RAISE EXCEPTION 'Order ini berada di luar cabang Anda.';
  END IF;

  IF v_order.status = 'cancelled' THEN
    RAISE EXCEPTION 'Order ini sudah berstatus batal.';
  END IF;

  -- Validasi wajah penerima pembatalan
  SELECT p.face_descriptor INTO v_stored FROM public.profiles p WHERE p.id = v_profile;
  IF v_stored IS NULL OR array_length(v_stored, 1) IS DISTINCT FROM public.face_descriptor_length() THEN
    RAISE EXCEPTION 'Wajah Anda belum terdaftar di sistem. Daftarkan Face ID di menu Absensi terlebih dahulu untuk memvalidasi pembatalan order.';
  END IF;

  IF p_face_descriptor IS NULL OR array_length(p_face_descriptor, 1) <> public.face_descriptor_length() THEN
    RAISE EXCEPTION 'Pemindaian wajah diperlukan untuk memvalidasi penerima pembatalan order.';
  END IF;

  SELECT b.face_match_threshold INTO v_threshold FROM public.branches b WHERE b.id = v_order.branch_id;
  v_threshold := COALESCE(v_threshold, 0.55);

  v_similarity := public.face_similarity(p_face_descriptor, v_stored);
  IF v_similarity IS NULL OR v_similarity < v_threshold THEN
    RAISE EXCEPTION 'Wajah tidak cocok dengan akun penerima (% persen, minimal % persen). Coba pindai ulang dengan cahaya cukup.',
      pg_catalog.round(COALESCE(v_similarity, 0) * 100)::int,
      pg_catalog.round(v_threshold * 100)::int;
  END IF;

  -- Kembalikan bahan baku yang TIDAK dicentang sebagai terpakai
  v_restored_cnt := public.restore_selected_order_materials(p_order_id, p_consumed_log_ids);

  -- Catat refund di cash_flow jika order sudah sempat menerima pembayaran
  IF COALESCE(p_refund_cash, true) AND COALESCE(v_order.paid_amount, 0) > 0 THEN
    INSERT INTO public.cash_flow (
      type, amount, category, description, payment_method, order_id, branch_id, created_by
    ) VALUES (
      'out'::public.cash_flow_type,
      v_order.paid_amount,
      'Refund Pembatalan Order',
      'Refund order #' || v_order.order_number || ' - ' || btrim(p_reason),
      COALESCE(v_order.payment_method, 'cash'::public.payment_method),
      p_order_id,
      v_order.branch_id,
      v_profile
    );
  END IF;

  PERFORM pg_catalog.set_config('app.trusted_order_write', 'on', true);
  UPDATE public.orders
     SET status              = 'cancelled'::public.order_status,
         cancellation_reason = btrim(p_reason),
         cancelled_by        = v_profile,
         cancelled_at        = now(),
         cancel_stage        = NULLIF(btrim(coalesce(p_stage, '')), ''),
         cancel_face_score   = round(v_similarity::numeric, 3),
         completed_at        = NULL,
         updated_at          = now()
   WHERE id = p_order_id;
  PERFORM pg_catalog.set_config('app.trusted_order_write', 'off', true);

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    v_profile,
    'order.cancelled.validated',
    'orders',
    p_order_id,
    jsonb_build_object(
      'order_number', v_order.order_number,
      'reason', btrim(p_reason),
      'stage', p_stage,
      'previous_status', v_order.status,
      'restored_items', v_restored_cnt,
      'consumed_log_ids', COALESCE(p_consumed_log_ids, ARRAY[]::uuid[]),
      'face_score', round(v_similarity::numeric, 3)
    )
  );

  RETURN jsonb_build_object(
    'restored_count', v_restored_cnt,
    'face_score', round(v_similarity::numeric, 3)
  );
END;
$function$;

GRANT EXECUTE ON FUNCTION public.cancel_order_validated(uuid, text, text, uuid[], double precision[], boolean) TO authenticated;

CREATE OR REPLACE FUNCTION public.update_order_payment_method(
  p_order_id uuid,
  p_new_method public.payment_method,
  p_reason text
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_profile    uuid;
  v_order      public.orders%rowtype;
  v_old_method text;
  v_cf_updated integer := 0;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Harus login untuk mengoreksi metode pembayaran.';
  END IF;

  IF NOT COALESCE((SELECT public.has_permission('cash.record_payment')), false)
     AND NOT COALESCE((SELECT public.has_permission('cash.shift_manage')), false) THEN
    RAISE EXCEPTION 'Peran Anda tidak berwenang mengubah metode pembayaran.';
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

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    v_profile,
    'order.payment_method_corrected',
    'orders',
    p_order_id,
    jsonb_build_object(
      'order_number', v_order.order_number,
      'from', v_old_method,
      'to', p_new_method::text,
      'reason', btrim(p_reason),
      'cash_flow_rows_updated', v_cf_updated
    )
  );

  RETURN jsonb_build_object(
    'old_method', v_old_method,
    'new_method', p_new_method::text,
    'cash_flow_updated', v_cf_updated
  );
END;
$function$;

GRANT EXECUTE ON FUNCTION public.update_order_payment_method(uuid, public.payment_method, text) TO authenticated;
