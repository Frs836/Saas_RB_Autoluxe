-- =============================================================================
-- 0176_delete_permanent_order_face_and_stock_restore.sql
-- Memperbarui maintainer_delete_single_order agar:
--   1. Wajib verifikasi wajah (Face ID) pemegang izin order.delete_permanent
--   2. Wajib alasan hapus permanen (misal: Double Input / Salah Input)
--   3. Otomatis mengembalikan seluruh stok bahan baku & racikan ke gudang via
--      restore_selected_order_materials(p_order_id, ARRAY[]::uuid[])
-- =============================================================================

CREATE OR REPLACE FUNCTION public.maintainer_delete_single_order(
  p_order_id        uuid,
  p_reason          text DEFAULT 'Double Input',
  p_face_descriptor double precision[] DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_profile    uuid;
  v_order      public.orders%rowtype;
  v_stored     double precision[];
  v_threshold  double precision;
  v_similarity double precision;
  v_restored   integer := 0;
  v_reason     text := NULLIF(btrim(COALESCE(p_reason, '')), '');
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Harus login.';
  END IF;

  v_profile := public.current_profile_id();
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'Sesi tidak valid.';
  END IF;

  IF NOT COALESCE(public.has_permission('order.delete_permanent'), false) THEN
    RAISE EXCEPTION 'Peran Anda tidak memiliki izin Hapus Permanen Order.';
  END IF;

  IF v_reason IS NULL OR length(v_reason) < 3 THEN
    RAISE EXCEPTION 'Alasan hapus permanen wajib diisi (misal: Double Input atau Salah Input).';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order tidak ditemukan.';
  END IF;

  IF NOT COALESCE(public.can_access_branch(v_order.branch_id), false) THEN
    RAISE EXCEPTION 'Order ini berada di luar cabang Anda.';
  END IF;

  -- Validasi wajah (Face ID) pemegang izin sebelum hapus permanen
  SELECT p.face_descriptor INTO v_stored FROM public.profiles p WHERE p.id = v_profile;
  IF v_stored IS NULL OR array_length(v_stored, 1) IS DISTINCT FROM public.face_descriptor_length() THEN
    RAISE EXCEPTION 'Wajah Anda belum terdaftar di sistem. Daftarkan Face ID di menu Absensi terlebih dahulu untuk menghapus permanen order.';
  END IF;

  IF p_face_descriptor IS NULL OR array_length(p_face_descriptor, 1) <> public.face_descriptor_length() THEN
    RAISE EXCEPTION 'Verifikasi wajah (Face ID) wajib dilakukan sebelum menghapus permanen order.';
  END IF;

  SELECT b.face_match_threshold INTO v_threshold FROM public.branches b WHERE b.id = v_order.branch_id;
  v_threshold := COALESCE(v_threshold, 0.55);

  v_similarity := public.face_similarity(p_face_descriptor, v_stored);
  IF v_similarity IS NULL OR v_similarity < v_threshold THEN
    RAISE EXCEPTION 'Wajah tidak cocok dengan akun Anda (% persen, minimal % persen). Pindai ulang dengan cahaya cukup.',
      pg_catalog.round(COALESCE(v_similarity, 0) * 100)::int,
      pg_catalog.round(v_threshold * 100)::int;
  END IF;

  -- Otomatis kembalikan seluruh stok bahan & racikan yang terpakai order ke gudang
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
    v_profile,
    'order.deleted_permanent',
    'orders',
    p_order_id,
    jsonb_build_object(
      'order_number', v_order.order_number,
      'status', v_order.status,
      'total_price', v_order.total_price,
      'restored_materials', v_restored,
      'face_score', v_similarity,
      'reason', v_reason
    )
  );

  RETURN jsonb_build_object(
    'deleted', true,
    'order_number', v_order.order_number,
    'restored_materials', v_restored,
    'face_score', v_similarity
  );
END;
$function$;

GRANT EXECUTE ON FUNCTION public.maintainer_delete_single_order(uuid, text, double precision[]) TO authenticated;
