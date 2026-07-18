-- ─────────────────────────────────────────────
-- Bibble Board — Supabase setup
-- Run this once in your Supabase project:
-- Dashboard → SQL Editor → New query → paste → Run
-- ─────────────────────────────────────────────

-- 1. The state table (whole app state stored as one JSON blob per key)
create table if not exists public.board_state (
  key        text primary key,
  value      text not null,
  client_id  uuid,
  updated_at timestamptz not null default now()
);

-- 2. Row Level Security: on, with anon read/write allowed.
--    (See README for the honest security tradeoff here.)
alter table public.board_state enable row level security;

drop policy if exists "anon can read"   on public.board_state;
drop policy if exists "anon can insert" on public.board_state;
drop policy if exists "anon can update" on public.board_state;

create policy "anon can read"
  on public.board_state for select
  to anon using (true);

create policy "anon can insert"
  on public.board_state for insert
  to anon with check (true);

create policy "anon can update"
  on public.board_state for update
  to anon using (true) with check (true);

-- 3. Realtime: broadcast changes so other devices update live
alter publication supabase_realtime add table public.board_state;
