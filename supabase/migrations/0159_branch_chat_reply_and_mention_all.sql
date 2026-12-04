-- ============================================================================
-- 0159_branch_chat_reply_and_mention_all.sql
-- Tambah dukungan Reply Pesan (reply_to_id) dan @all Mention (mention_all)
-- pada tabel branch_chat_messages.
-- ============================================================================

ALTER TABLE public.branch_chat_messages
  ADD COLUMN IF NOT EXISTS reply_to_id uuid NULL REFERENCES public.branch_chat_messages(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS mention_all boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_branch_chat_messages_reply
  ON public.branch_chat_messages (reply_to_id)
  WHERE reply_to_id IS NOT NULL;
