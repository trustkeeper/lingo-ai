-- LINGO AI private workspace foundation (Supabase / PostgreSQL)
-- Run in Supabase SQL Editor. Every row is isolated by authenticated user ID.
create extension if not exists pgcrypto;

create table if not exists public.notes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null default '',
  body text not null default '',
  category text not null default 'Uncategorised',
  pinned boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.shipments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  sale_date date not null,
  origin_country text not null,
  origin_postcode text not null default '',
  destination_country text not null,
  destination_postcode text not null default '',
  distance_km numeric(10,1),
  carrier_price numeric(12,2) not null,
  customer_price numeric(12,2),
  vehicle_type text not null default '',
  body_type text not null default '',
  load_details jsonb not null default '{}'::jsonb,
  client_name text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.notes enable row level security;
alter table public.shipments enable row level security;

revoke all on public.notes from anon;
revoke all on public.shipments from anon;
grant select, insert, update, delete on public.notes to authenticated;
grant select, insert, update, delete on public.shipments to authenticated;

create policy "Users manage only their own notes" on public.notes
  for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "Users manage only their own shipments" on public.shipments
  for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

create index if not exists notes_user_updated_idx on public.notes(user_id, updated_at desc);
create index if not exists notes_user_pinned_updated_idx on public.notes(user_id, pinned desc, updated_at desc);
create index if not exists shipments_user_sale_date_idx on public.shipments(user_id, sale_date desc);
create index if not exists shipments_user_route_idx on public.shipments(user_id, origin_country, origin_postcode, destination_country, destination_postcode);
