-- RamanFX members (owner 2026-12-07): this Supabase project also holds another app's accounts, and every account of
-- the project could sign in to RamanFX. Only the accounts listed here are let in: the app checks its own row after
-- sign-in (src/data/cloud.ts isMember) and the journal tables refuse everyone else (restrictive policies below).
-- Add a member: insert into public.rfx_members (user_id, note) select id, 'who' from auth.users where email = '...';
create table if not exists public.rfx_members (
  user_id uuid primary key references auth.users (id) on delete cascade,
  note text,
  added_at timestamptz not null default now()
);
alter table public.rfx_members enable row level security;
drop policy if exists rfx_members_self on public.rfx_members;
create policy rfx_members_self on public.rfx_members for select to authenticated using ((select auth.uid()) = user_id);
revoke insert, update, delete on public.rfx_members from anon, authenticated;

insert into public.rfx_members (user_id, note) values ('67967f02-d6fb-45f1-9edf-d14c3d3fcf12', 'owner') on conflict do nothing;

-- members only, on top of the existing own-rows policies (restrictive = both must pass)
drop policy if exists rfx_members_only on public.rfx_journal;
create policy rfx_members_only on public.rfx_journal as restrictive for all to authenticated
  using (exists (select 1 from public.rfx_members m where m.user_id = (select auth.uid())))
  with check (exists (select 1 from public.rfx_members m where m.user_id = (select auth.uid())));
drop policy if exists rfx_members_only on public.rfx_bars;
create policy rfx_members_only on public.rfx_bars as restrictive for all to authenticated
  using (exists (select 1 from public.rfx_members m where m.user_id = (select auth.uid())))
  with check (exists (select 1 from public.rfx_members m where m.user_id = (select auth.uid())));
drop policy if exists rfx_members_only on public.rfx_training_marks;
create policy rfx_members_only on public.rfx_training_marks as restrictive for all to authenticated
  using (exists (select 1 from public.rfx_members m where m.user_id = (select auth.uid())))
  with check (exists (select 1 from public.rfx_members m where m.user_id = (select auth.uid())));
