-- ============================================================================
-- 0156_branch_group_chat.sql
-- Batch 4: Grup Chat Cabang (Full WhatsApp-Style)
-- 1. branch_chat_messages (teks, emoji, image, audio VN, urgent auto-pin 7 hari, @mention)
-- 2. branch_chat_receipts (delivered_at + read_at untuk centang 1 / 2 abu / 2 biru + Info Pesan)
-- 3. branch_chat_mutes (toggle mute per cabang per user)
-- 4. Bucket chat-media + pg_cron cleanup media > 20 hari
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Tabel Pesan Grup Cabang
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.branch_chat_messages (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id             uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  sender_id             uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  body                  text NULL,
  media_type            text NOT NULL DEFAULT 'text' CHECK (media_type IN ('text', 'image', 'audio')),
  media_path            text NULL,
  media_expired         boolean NOT NULL DEFAULT false,
  audio_duration_sec    integer NULL,
  is_urgent             boolean NOT NULL DEFAULT false,
  pinned_until          timestamptz NULL,
  mentioned_profile_ids uuid[] NOT NULL DEFAULT ARRAY[]::uuid[],
  created_at            timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_branch_chat_messages_branch_created
  ON public.branch_chat_messages (branch_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_branch_chat_messages_pinned
  ON public.branch_chat_messages (branch_id, pinned_until DESC)
  WHERE is_urgent = true AND pinned_until IS NOT NULL;

ALTER TABLE public.branch_chat_messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS branch_chat_messages_select ON public.branch_chat_messages;
CREATE POLICY branch_chat_messages_select
  ON public.branch_chat_messages
  FOR SELECT TO authenticated
  USING (public.can_access_branch(branch_id));

DROP POLICY IF EXISTS branch_chat_messages_insert ON public.branch_chat_messages;
CREATE POLICY branch_chat_messages_insert
  ON public.branch_chat_messages
  FOR INSERT TO authenticated
  WITH CHECK (
    sender_id = public.current_profile_id()
    AND public.can_access_branch(branch_id)
  );

-- ----------------------------------------------------------------------------
-- 2. Tabel Status Terkirim & Terbaca (Receipts)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.branch_chat_receipts (
  message_id   uuid NOT NULL REFERENCES public.branch_chat_messages(id) ON DELETE CASCADE,
  profile_id   uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  delivered_at timestamptz NOT NULL DEFAULT now(),
  read_at      timestamptz NULL,
  PRIMARY KEY (message_id, profile_id)
);

CREATE INDEX IF NOT EXISTS idx_branch_chat_receipts_profile
  ON public.branch_chat_receipts (profile_id, read_at);

ALTER TABLE public.branch_chat_receipts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS branch_chat_receipts_select ON public.branch_chat_receipts;
CREATE POLICY branch_chat_receipts_select
  ON public.branch_chat_receipts
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1
        FROM public.branch_chat_messages m
       WHERE m.id = message_id
         AND public.can_access_branch(m.branch_id)
    )
  );

DROP POLICY IF EXISTS branch_chat_receipts_upsert_own ON public.branch_chat_receipts;
CREATE POLICY branch_chat_receipts_upsert_own
  ON public.branch_chat_receipts
  FOR ALL TO authenticated
  USING (profile_id = public.current_profile_id())
  WITH CHECK (profile_id = public.current_profile_id());

-- ----------------------------------------------------------------------------
-- 3. Tabel Toggle Mute per User per Cabang
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.branch_chat_mutes (
  branch_id  uuid NOT NULL REFERENCES public.branches(id) ON DELETE CASCADE,
  profile_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  is_muted   boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (branch_id, profile_id)
);

ALTER TABLE public.branch_chat_mutes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS branch_chat_mutes_own ON public.branch_chat_mutes;
CREATE POLICY branch_chat_mutes_own
  ON public.branch_chat_mutes
  FOR ALL TO authenticated
  USING (profile_id = public.current_profile_id())
  WITH CHECK (profile_id = public.current_profile_id());

-- ----------------------------------------------------------------------------
-- 4. RPC Mark Delivered & Mark Read
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mark_branch_chat_delivered(p_branch_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_profile_id uuid;
BEGIN
  v_profile_id := (SELECT public.current_profile_id());
  IF v_profile_id IS NULL THEN RETURN; END IF;
  IF NOT COALESCE(public.can_access_branch(p_branch_id), false) THEN RETURN; END IF;

  INSERT INTO public.branch_chat_receipts (message_id, profile_id, delivered_at)
  SELECT m.id, v_profile_id, now()
    FROM public.branch_chat_messages m
   WHERE m.branch_id = p_branch_id
     AND m.sender_id <> v_profile_id
     AND NOT EXISTS (
       SELECT 1 FROM public.branch_chat_receipts r
        WHERE r.message_id = m.id AND r.profile_id = v_profile_id
     )
  ON CONFLICT (message_id, profile_id) DO NOTHING;
END;
$$;

REVOKE ALL ON FUNCTION public.mark_branch_chat_delivered(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_branch_chat_delivered(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.mark_branch_chat_read(p_branch_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_profile_id uuid;
BEGIN
  v_profile_id := (SELECT public.current_profile_id());
  IF v_profile_id IS NULL THEN RETURN; END IF;
  IF NOT COALESCE(public.can_access_branch(p_branch_id), false) THEN RETURN; END IF;

  INSERT INTO public.branch_chat_receipts (message_id, profile_id, delivered_at, read_at)
  SELECT m.id, v_profile_id, now(), now()
    FROM public.branch_chat_messages m
   WHERE m.branch_id = p_branch_id
     AND m.sender_id <> v_profile_id
  ON CONFLICT (message_id, profile_id) DO UPDATE
    SET read_at = COALESCE(public.branch_chat_receipts.read_at, now());
END;
$$;

REVOKE ALL ON FUNCTION public.mark_branch_chat_read(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_branch_chat_read(uuid) TO authenticated;

-- ----------------------------------------------------------------------------
-- 5. Realtime Publication
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.branch_chat_messages;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.branch_chat_receipts;
EXCEPTION WHEN OTHERS THEN NULL;
END $$;

-- ----------------------------------------------------------------------------
-- 6. Storage Bucket chat-media & Auto-Cleanup 20 Hari via pg_cron
-- ----------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public)
VALUES ('chat-media', 'chat-media', true)
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS chat_media_read ON storage.objects;
CREATE POLICY chat_media_read
  ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'chat-media');

DROP POLICY IF EXISTS chat_media_insert ON storage.objects;
CREATE POLICY chat_media_insert
  ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'chat-media');

CREATE OR REPLACE FUNCTION public.cleanup_expired_chat_media()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_count integer := 0;
BEGIN
  -- Tandai pesan > 20 hari sebagai media_expired (teks pesan tetap tersimpan)
  WITH updated AS (
    UPDATE public.branch_chat_messages
       SET media_expired = true,
           media_path = NULL
     WHERE media_path IS NOT NULL
       AND created_at < now() - interval '20 days'
     RETURNING id
  )
  SELECT count(*) INTO v_count FROM updated;

  -- Hapus objek file fisik di Storage bucket chat-media yang > 20 hari
  DELETE FROM storage.objects
   WHERE bucket_id = 'chat-media'
     AND created_at < now() - interval '20 days';

  RETURN v_count;
END;
$$;

DO $$
DECLARE
  v_has_cron boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') INTO v_has_cron;
  IF v_has_cron THEN
    PERFORM cron.unschedule('rba_cleanup_chat_media_20d')
    WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'rba_cleanup_chat_media_20d');

    PERFORM cron.schedule(
      'rba_cleanup_chat_media_20d',
      '0 20 * * *',
      $cmd$ SELECT public.cleanup_expired_chat_media(); $cmd$
    );
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pg_cron cleanup schedule skipped: %', SQLERRM;
END $$;
