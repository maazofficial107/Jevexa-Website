begin;
set local lock_timeout = '4s';
set local statement_timeout = '60s';

-- Migration #46 (2026-12-31): Team Admin flagship invites.
-- Additive only: secure copy-link invitation tokens (hash-only storage,
-- expiry, single-use status), linked colleague accounts on
-- team_members, and verified-activity flag. No prices, credits, seats
-- (Free 3 / Lite 5 / Pro 15 / Max 50 / Ultra 250, owner included) or
-- billing data are changed. Worker is backward-compatible before this
-- is applied: roster/invite-member flows keep working and invite-link
-- endpoints return an honest 503 until the table exists.
-- Apply gate: verified logical backup first, after #45. Idempotent;
-- re-running after a newer migration raises, except #47
-- (20270101000100 workflow client-write revoke), which is independent
-- of Team Admin and may legitimately be applied before #46 (r161).

do $$
begin
  if pg_catalog.to_regclass('public.applied_migrations') is null then
    raise exception 'applied_migrations missing: apply 20261221000000 first';
  end if;
  if not exists (select 1 from public.applied_migrations where version = '20261231000500') then
    raise exception 'Prerequisite 20261231000500 not applied';
  end if;
  if exists (select 1 from public.applied_migrations
             where version > '20261231000600'
               and version <> '20270101000100') then
    raise exception 'A newer migration is applied; do not re-run 20261231000600';
  end if;
  if pg_catalog.to_regclass('public.team_members') is null then
    raise exception 'public.team_members missing: apply team_management first';
  end if;
end $$;

-- Linked colleague account + verified activity on the roster row.
alter table public.team_members
  add column if not exists linked_user_id uuid references auth.users(id) on delete set null;
alter table public.team_members
  add column if not exists activity_verified boolean not null default false;
alter table public.team_members
  add column if not exists invited_at timestamptz;
alter table public.team_members
  add column if not exists accepted_at timestamptz;

-- One linked account per workspace; one workspace seat per account row.
create unique index if not exists uq_team_members_workspace_linked_user
  on public.team_members (workspace_user_id, linked_user_id)
  where linked_user_id is not null;
create index if not exists idx_team_members_linked_user
  on public.team_members (linked_user_id)
  where linked_user_id is not null;

-- Strong email bounds at the DB layer too (worker validates first).
do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conname = 'team_members_email_bounds'
      and conrelid = 'public.team_members'::regclass
  ) then
    alter table public.team_members
      add constraint team_members_email_bounds
      check (char_length(email) between 3 and 254 and email = lower(email));
  end if;
end $$;

-- Secure invitation tokens: only the SHA-256 hash is stored. The raw
-- token is shown to the inviter exactly once (copy-link delivery; no
-- email provider is configured, so nothing claims an email was sent).
create table if not exists public.team_invites (
  id uuid primary key default gen_random_uuid(),
  workspace_user_id uuid not null references auth.users(id) on delete cascade,
  member_id uuid references public.team_members(id) on delete cascade,
  email text not null check (char_length(email) between 3 and 254 and email = lower(email)),
  role text not null check (role in ('Admin', 'Member', 'Viewer')),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  status text not null default 'pending'
    check (status in ('pending', 'accepted', 'declined', 'revoked', 'expired')),
  expires_at timestamptz not null,
  created_by uuid references auth.users(id) on delete set null,
  responded_at timestamptz,
  responded_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists idx_team_invites_workspace_status
  on public.team_invites (workspace_user_id, status, created_at desc);
create index if not exists idx_team_invites_email_status
  on public.team_invites (email, status);
-- At most one live pending invite per workspace+email.
create unique index if not exists uq_team_invites_one_pending
  on public.team_invites (workspace_user_id, email)
  where status = 'pending';

alter table public.team_invites enable row level security;
revoke all on public.team_invites from public, anon, authenticated;
grant select on public.team_invites to authenticated;
grant select, insert, update, delete on public.team_invites to service_role;

drop policy if exists "Workspace owners read own team_invites" on public.team_invites;
create policy "Workspace owners read own team_invites"
  on public.team_invites for select
  to authenticated
  using (auth.uid() = workspace_user_id);

-- Re-assert the seat trigger so pending invites (team_members rows in
-- 'Pending Invite' status) and linked members both occupy seats, the
-- owner counts as one, and concurrent inserts serialize on the owner
-- row lock. Seat numbers unchanged.
create or replace function public.jevexa_check_team_seats() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  owner_email text;
  seat_limit integer;
  occupied integer;
begin
  select email into strict owner_email from auth.users where id = new.workspace_user_id for update;
  select case lower(plan) when 'ultra' then 250 when 'max' then 50 when 'business' then 50
    when 'pro' then 15 when 'lite' then 5 when 'starter' then 5 else 3 end
    into seat_limit from public.user_credits where user_id = new.workspace_user_id;
  select count(*) into occupied from (
    select lower(email) from public.team_members where workspace_user_id = new.workspace_user_id
    union select lower(owner_email)
  ) as roster;
  if occupied >= coalesce(seat_limit, 3) then raise exception 'workspace_seat_limit'; end if;
  return new;
end $$;
revoke all on function public.jevexa_check_team_seats() from public, anon, authenticated;

insert into public.applied_migrations (version, filename, notes)
values (
  '20261231000600',
  'supabase/migrations/20261231000600_team_invites_and_linked_members.sql',
  'Team Admin flagship: hash-only expiring single-use copy-link invites (team_invites, RLS owner-read/service-write), linked_user_id + activity_verified on team_members, email bounds, seat trigger re-asserted (3/5/15/50/250 owner included). No price/credit/seat change; no email sending.'
)
on conflict (version) do nothing;

notify pgrst, 'reload schema';
commit;
