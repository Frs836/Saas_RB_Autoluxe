-- ============================================================================
-- 0158_notifications_soft_delete.sql
-- Soft delete riwayat notifikasi per akun (recipient_id = current_profile_id).
-- Menghapus notifikasi hanya menyembunyikan untuk akun pemanggil sendiri,
-- tidak pernah menghapus atau memengaruhi notifikasi akun/role lain.
-- ============================================================================

ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz NULL;

CREATE INDEX IF NOT EXISTS idx_notifications_recipient_active
  ON public.notifications (recipient_id, created_at DESC)
  WHERE deleted_at IS NULL;

CREATE OR REPLACE FUNCTION public.soft_delete_notification(p_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_profile_id uuid;
BEGIN
  v_profile_id := (SELECT public.current_profile_id());
  IF v_profile_id IS NULL THEN
    RAISE EXCEPTION 'Sesi tidak valid.';
  END IF;

  UPDATE public.notifications
     SET deleted_at = now(),
         is_read    = true
   WHERE id = p_id
     AND recipient_id = v_profile_id
     AND deleted_at IS NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.soft_delete_notification(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.soft_delete_notification(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.soft_delete_all_my_notifications()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_profile_id uuid;
  v_count      integer := 0;
BEGIN
  v_profile_id := (SELECT public.current_profile_id());
  IF v_profile_id IS NULL THEN
    RAISE EXCEPTION 'Sesi tidak valid.';
  END IF;

  WITH upd AS (
    UPDATE public.notifications
       SET deleted_at = now(),
           is_read    = true
     WHERE recipient_id = v_profile_id
       AND deleted_at IS NULL
     RETURNING id
  )
  SELECT count(*) INTO v_count FROM upd;

  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.soft_delete_all_my_notifications() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.soft_delete_all_my_notifications() TO authenticated;
