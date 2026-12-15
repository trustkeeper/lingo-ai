-- LINGO AI: add note/template type to the existing notes table
-- Run once in Supabase SQL Editor. Safe for existing notes.
alter table public.notes
  add column if not exists kind text not null default 'note';

alter table public.notes
  drop constraint if exists notes_kind_check;

alter table public.notes
  add constraint notes_kind_check check (kind in ('note', 'template'));

create index if not exists notes_user_kind_updated_idx
  on public.notes(user_id, kind, updated_at desc);
