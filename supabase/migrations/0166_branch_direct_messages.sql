-- 0166_branch_direct_messages.sql
--
-- Chat Pribadi (Account-to-Account / DM) sesama cabang:
-- - Dua akun dalam satu cabang dapat saling berkirim pesan pribadi (teks, foto, voice note, reply).
-- - Khusus Maintainer dapat memantau seluruh thread DM aktif (sudah ada percakapan)
--   antar karyawan/staf di cabang (HANYA BACA & HAPUS; tidak dapat mengirim pesan di thread orang lain).

CREATE TABLE IF NOT EXISTS public.direct_chat_threads (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id            uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  user_a_id            uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  user_b_id            uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  last_message_at      timestamptz NULL,
  last_message_preview text NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT direct_chat_threads_ordered_users CHECK (user_a_id < user_b_id),
  CONSTRAINT direct_chat_threads_unique UNIQUE (branch_id, user_a_id, user_b_id)
);

CREATE INDEX IF NOT EXISTS idx_direct_chat_threads_branch_last
  ON public.direct_chat_threads (branch_id, last_message_at DESC NULLS LAST);

CREATE TABLE IF NOT EXISTS public.direct_chat_messages (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id          uuid NOT NULL REFERENCES public.direct_chat_threads(id) ON DELETE CASCADE,
  branch_id          uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  sender_id          uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  body               text NULL,
  media_type         text NOT NULL DEFAULT 'text' CHECK (media_type IN ('text', 'image', 'audio')),
  media_path         text NULL,
  audio_duration_sec integer NULL,
  reply_to_id        uuid NULL REFERENCES public.direct_chat_messages(id) ON DELETE SET NULL,
  read_at            timestamptz NULL,
  created_at         timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_direct_chat_messages_thread_created
  ON public.direct_chat_messages (thread_id, created_at ASC);

ALTER TABLE public.direct_chat_threads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.direct_chat_messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS direct_chat_threads_select ON public.direct_chat_threads;
CREATE POLICY direct_chat_threads_select ON public.direct_chat_threads
  FOR SELECT TO authenticated
  USING (
    public.current_profile_id() IN (user_a_id, user_b_id)
    OR (
      EXISTS (
        SELECT 1 FROM public.profiles p
         WHERE p.id = public.current_profile_id()
           AND p.role::text = 'maintainer'
      )
      AND public.can_access_branch(branch_id)
      AND last_message_at IS NOT NULL
    )
  );

DROP POLICY IF EXISTS direct_chat_threads_insert ON public.direct_chat_threads;
CREATE POLICY direct_chat_threads_insert ON public.direct_chat_threads
  FOR INSERT TO authenticated
  WITH CHECK (
    public.current_profile_id() IN (user_a_id, user_b_id)
    AND public.can_access_branch(branch_id)
  );

DROP POLICY IF EXISTS direct_chat_messages_select ON public.direct_chat_messages;
CREATE POLICY direct_chat_messages_select ON public.direct_chat_messages
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.direct_chat_threads t
       WHERE t.id = direct_chat_messages.thread_id
         AND (
           public.current_profile_id() IN (t.user_a_id, t.user_b_id)
           OR (
             EXISTS (
               SELECT 1 FROM public.profiles p
                WHERE p.id = public.current_profile_id()
                  AND p.role::text = 'maintainer'
             )
             AND public.can_access_branch(t.branch_id)
           )
         )
    )
  );

DROP POLICY IF EXISTS direct_chat_messages_insert ON public.direct_chat_messages;
CREATE POLICY direct_chat_messages_insert ON public.direct_chat_messages
  FOR INSERT TO authenticated
  WITH CHECK (
    sender_id = public.current_profile_id()
    AND EXISTS (
      SELECT 1 FROM public.direct_chat_threads t
       WHERE t.id = direct_chat_messages.thread_id
         AND public.current_profile_id() IN (t.user_a_id, t.user_b_id)
    )
  );

DROP POLICY IF EXISTS direct_chat_messages_delete ON public.direct_chat_messages;
CREATE POLICY direct_chat_messages_delete ON public.direct_chat_messages
  FOR DELETE TO authenticated
  USING (
    sender_id = public.current_profile_id()
    OR EXISTS (
      SELECT 1 FROM public.profiles p
       WHERE p.id = public.current_profile_id()
         AND p.role::text = 'maintainer'
    )
  );

CREATE OR REPLACE FUNCTION public.get_or_create_direct_thread(
  p_branch_id uuid,
  p_other_profile_id uuid
)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_me       uuid;
  v_a        uuid;
  v_b        uuid;
  v_thread   uuid;
BEGIN
  v_me := public.current_profile_id();
  IF v_me IS NULL THEN RAISE EXCEPTION 'Sesi tidak valid.'; END IF;
  IF p_other_profile_id IS NULL OR p_other_profile_id = v_me THEN
    RAISE EXCEPTION 'Pilih akun lain untuk memulai chat pribadi.';
  END IF;
  IF NOT public.can_access_branch(p_branch_id) THEN
    RAISE EXCEPTION 'Cabang tidak dapat diakses.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.profiles p
     WHERE p.id = p_other_profile_id
       AND p.is_active = true
  ) THEN
    RAISE EXCEPTION 'Akun tujuan tidak ditemukan atau tidak aktif.';
  END IF;

  v_a := LEAST(v_me, p_other_profile_id);
  v_b := GREATEST(v_me, p_other_profile_id);

  INSERT INTO public.direct_chat_threads (branch_id, user_a_id, user_b_id)
  VALUES (p_branch_id, v_a, v_b)
  ON CONFLICT (branch_id, user_a_id, user_b_id) DO NOTHING;

  SELECT id INTO v_thread
    FROM public.direct_chat_threads
   WHERE branch_id = p_branch_id
     AND user_a_id = v_a
     AND user_b_id = v_b;

  RETURN v_thread;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.get_or_create_direct_thread(uuid, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.mark_direct_thread_read(p_thread_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_me uuid;
BEGIN
  v_me := public.current_profile_id();
  IF v_me IS NULL THEN RETURN; END IF;

  -- Hanya peserta thread yang menandai pesan sudah dibaca (bukan maintainer yang memantau)
  UPDATE public.direct_chat_messages m
     SET read_at = now()
    FROM public.direct_chat_threads t
   WHERE m.thread_id = p_thread_id
     AND t.id = m.thread_id
     AND v_me IN (t.user_a_id, t.user_b_id)
     AND m.sender_id <> v_me
     AND m.read_at IS NULL;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.mark_direct_thread_read(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.delete_direct_message(p_message_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_me    uuid;
  v_role  text;
  v_msg   public.direct_chat_messages%rowtype;
BEGIN
  v_me := public.current_profile_id();
  IF v_me IS NULL THEN RAISE EXCEPTION 'Sesi tidak valid.'; END IF;

  SELECT role::text INTO v_role FROM public.profiles WHERE id = v_me;
  SELECT * INTO v_msg FROM public.direct_chat_messages WHERE id = p_message_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pesan tidak ditemukan.'; END IF;

  IF v_msg.sender_id <> v_me AND v_role <> 'maintainer' THEN
    RAISE EXCEPTION 'Anda hanya dapat menghapus pesan Anda sendiri.';
  END IF;

  DELETE FROM public.direct_chat_messages WHERE id = p_message_id;
  RETURN true;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.delete_direct_message(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.clear_direct_thread_messages(p_thread_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_me    uuid;
  v_role  text;
  v_cnt   integer := 0;
BEGIN
  v_me := public.current_profile_id();
  IF v_me IS NULL THEN RAISE EXCEPTION 'Sesi tidak valid.'; END IF;

  SELECT role::text INTO v_role FROM public.profiles WHERE id = v_me;
  IF v_role <> 'maintainer' THEN
    RAISE EXCEPTION 'Hanya Maintainer yang dapat mereset seluruh pesan chat pribadi.';
  END IF;

  WITH deleted AS (
    DELETE FROM public.direct_chat_messages
     WHERE thread_id = p_thread_id
    RETURNING id
  )
  SELECT count(*)::integer INTO v_cnt FROM deleted;

  UPDATE public.direct_chat_threads
     SET last_message_at = NULL,
         last_message_preview = NULL
   WHERE id = p_thread_id;

  RETURN v_cnt;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.clear_direct_thread_messages(uuid) TO authenticated;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
     WHERE pubname = 'supabase_realtime'
       AND schemaname = 'public'
       AND tablename = 'direct_chat_messages'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.direct_chat_messages;
  END IF;
END $$;
