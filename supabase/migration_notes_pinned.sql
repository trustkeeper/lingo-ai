-- LINGO AI Notes: persistent pinning support
-- Run once in Supabase SQL Editor before deploying this update.
ALTER TABLE public.notes
  ADD COLUMN IF NOT EXISTS pinned boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS notes_user_pinned_updated_idx
  ON public.notes(user_id, pinned DESC, updated_at DESC);
