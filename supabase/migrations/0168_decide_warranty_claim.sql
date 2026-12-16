-- ============================================================================
-- 0168_decide_warranty_claim.sql
-- Menambahkan RPC decide_warranty_claim agar staf berizin warranty.manage
-- dapat menyetujui (approved) atau menolak (rejected) klaim garansi pending
-- beserta catatan penanganannya (resolution_note).
-- ============================================================================

CREATE OR REPLACE FUNCTION public.decide_warranty_claim(
  p_claim_id        uuid,
  p_decision        text,
  p_resolution_note text DEFAULT NULL
)
RETURNS public.warranty_claims
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_profile   uuid;
  v_claim     public.warranty_claims%rowtype;
  v_branch_id uuid;
  v_decision  text;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Harus login untuk memproses klaim garansi.';
  END IF;

  IF NOT COALESCE(public.has_permission('warranty.manage'), false) THEN
    RAISE EXCEPTION 'Peran Anda tidak berwenang menyetujui atau menolak klaim garansi.';
  END IF;

  v_profile := public.current_profile_id();
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'Sesi tidak valid.';
  END IF;

  v_decision := lower(btrim(coalesce(p_decision, '')));
  IF v_decision NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'Keputusan klaim harus approved atau rejected.';
  END IF;

  SELECT wc.* INTO v_claim
    FROM public.warranty_claims wc
   WHERE wc.id = p_claim_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Data klaim garansi tidak ditemukan.';
  END IF;

  SELECT o.branch_id INTO v_branch_id
    FROM public.orders o
   WHERE o.id = v_claim.order_id;

  IF v_branch_id IS NOT NULL AND NOT public.can_access_branch(v_branch_id) THEN
    RAISE EXCEPTION 'Klaim garansi ini milik cabang lain.';
  END IF;

  IF v_claim.status <> 'pending'::public.warranty_claim_status THEN
    RAISE EXCEPTION 'Klaim garansi ini sudah diproses sebelumnya (%).', v_claim.status::text;
  END IF;

  IF v_decision = 'rejected' AND length(btrim(coalesce(p_resolution_note, ''))) < 5 THEN
    RAISE EXCEPTION 'Alasan penolakan wajib diisi minimal 5 karakter.';
  END IF;

  UPDATE public.warranty_claims
     SET status          = v_decision::public.warranty_claim_status,
         resolution_note = NULLIF(btrim(coalesce(p_resolution_note, '')), ''),
         handled_by      = v_profile,
         updated_at      = now()
   WHERE id = p_claim_id
   RETURNING * INTO v_claim;

  INSERT INTO public.activity_logs (actor_id, action, entity, entity_id, metadata)
  VALUES (
    v_profile,
    CASE WHEN v_decision = 'approved' THEN 'warranty_claim.approved' ELSE 'warranty_claim.rejected' END,
    'warranty_claims',
    p_claim_id,
    jsonb_build_object(
      'order_id', v_claim.order_id,
      'decision', v_decision,
      'resolution_note', v_claim.resolution_note
    )
  );

  RETURN v_claim;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.decide_warranty_claim(uuid, text, text) TO authenticated;
