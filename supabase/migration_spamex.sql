-- SpamEX MVP: manually supplied freight offers, isolated per authenticated user.
create extension if not exists pgcrypto;

create table if not exists public.spamex_offers (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  source_label text not null default 'Freight offer',
  raw_text text not null,
  normalized_text text not null,
  status text not null default 'new' check (status in ('new','reviewed','blacklist')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.spamex_offers enable row level security;
revoke all on public.spamex_offers from anon;
grant select, insert, update, delete on public.spamex_offers to authenticated;

drop policy if exists "Users manage only their own SpamEX offers" on public.spamex_offers;
create policy "Users manage only their own SpamEX offers" on public.spamex_offers
  for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

create unique index if not exists spamex_user_normalized_offer_uidx
  on public.spamex_offers(user_id, normalized_text);
create index if not exists spamex_user_status_created_idx
  on public.spamex_offers(user_id, status, created_at desc);
