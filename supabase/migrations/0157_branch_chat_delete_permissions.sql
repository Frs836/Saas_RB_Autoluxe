-- ============================================================================
-- 0157_branch_chat_delete_permissions.sql
-- Fitur hapus pesan di Grup Chat Cabang:
-- 1. Semua role dapat menghapus pesan yang mereka kirim sendiri.
-- 2. HANYA role 'maintainer' yang dapat menghapus pesan milik siapa saja
--    serta menghapus seluruh riwayat chat grup (termasuk gambar & voice note).
-- ============================================================================

ALTER TABLE public.branch_chat_messages REPLICA IDENTITY FULL;

DROP POLICY IF EXISTS branch_chat_messages_delete ON public.branch_chat_messages;
CREATE POLICY branch_chat_messages_delete
  ON public.branch_chat_messages
  FOR DELETE TO authenticated
  USING (
    sender_id = public.current_profile_id()
    OR public.current_user_role() = 'maintainer'::public.user_role
  );

-- Hapus 1 pesan (milik sendiri, atau milik siapa saja khusus Maintainer)
CREATE OR REPLACE FUNCTION public.delete_branch_chat_message(p_message_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_profile_id uuid;
  v_role       public.user_role;
  v_msg        public.branch_chat_messages%rowtype;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Sesi tidak valid.';
  END IF;

  v_profile_id := (SELECT public.current_profile_id());
  v_role       := (SELECT public.current_user_role());

  IF v_profile_id IS NULL THEN
    RAISE EXCEPTION 'Profil tidak ditemukan.';
  END IF;

  SELECT * INTO v_msg
    FROM public.branch_chat_messages
   WHERE id = p_message_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pesan tidak ditemukan atau sudah dihapus.';
  END IF;

  IF v_msg.sender_id <> v_profile_id AND v_role IS DISTINCT FROM 'maintainer'::public.user_role THEN
    RAISE EXCEPTION 'Anda hanya dapat menghapus pesan yang Anda kirim sendiri.';
  END IF;

  DELETE FROM public.branch_chat_messages WHERE id = p_message_id;

  RETURN v_msg.media_path;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_branch_chat_message(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_branch_chat_message(uuid) TO authenticated;

-- Hapus seluruh pesan di grup cabang (HANYA Maintainer)
CREATE OR REPLACE FUNCTION public.clear_branch_chat_messages(p_branch_id uuid)
RETURNS text[]
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_role        public.user_role;
  v_media_paths text[];
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RAISE EXCEPTION 'Sesi tidak valid.';
  END IF;

  v_role := (SELECT public.current_user_role());
  IF v_role IS DISTINCT FROM 'maintainer'::public.user_role THEN
    RAISE EXCEPTION 'Hanya Maintainer yang berwenang menghapus seluruh pesan chat.';
  END IF;

  SELECT COALESCE(array_agg(m.media_path) FILTER (WHERE m.media_path IS NOT NULL), ARRAY[]::text[])
    INTO v_media_paths
    FROM public.branch_chat_messages m
   WHERE m.branch_id = p_branch_id;

  DELETE FROM public.branch_chat_messages
   WHERE branch_id = p_branch_id;

  RETURN v_media_paths;
END;
$$;

REVOKE ALL ON FUNCTION public.clear_branch_chat_messages(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.clear_branch_chat_messages(uuid) TO authenticated;
