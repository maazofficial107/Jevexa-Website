-- ==============================================================================
-- Phase 1 RLS, Ownership & Storage Integrity Migration
-- Version: 20261221000100
-- Requires: 20261221000000_migration_ledger.sql, user_files.sql,
--           crm_and_outreach.sql, team_management.sql
-- Safe to run multiple times (idempotent).
-- ==============================================================================
begin;
set local lock_timeout = '4s';
set local statement_timeout = '60s';

-- 1. R2 (`jevexa-files`) orphan & quota bypass prevention on public.user_files
-- Clients may SELECT their own metadata, but DELETE/INSERT/UPDATE MUST go
-- through the Worker API so R2 object deletion and quota accounting stay atomic.
revoke all on public.user_files from public, anon, authenticated;
grant select on public.user_files to authenticated;
grant select, insert, update, delete on public.user_files to service_role;

drop policy if exists "Users can delete their own file metadata" on public.user_files;
drop policy if exists "Users can insert their own file metadata" on public.user_files;
drop policy if exists "Users can update their own file metadata" on public.user_files;

alter table public.user_files
  add column if not exists r2_delete_status text not null default 'active'
    check (r2_delete_status in ('active', 'pending_delete', 'deleted')),
  add column if not exists deleted_at timestamptz;

create index if not exists idx_user_files_pending_delete
  on public.user_files (r2_delete_status, deleted_at)
  where r2_delete_status = 'pending_delete';

-- Keep a retry queue for R2 deletions that fail mid-flight so no object is orphaned.
create or replace function public.jevexa_user_files_pending_deletes(p_limit integer default 100)
returns table (id text, user_id uuid, object_key text)
language sql
security definer
set search_path = ''
as $$
  select id, user_id, object_key
  from public.user_files
  where r2_delete_status = 'pending_delete'
  order by deleted_at asc nulls first
  limit least(greatest(coalesce(p_limit, 100), 1), 500);
$$;
revoke all on function public.jevexa_user_files_pending_deletes(integer) from public, anon, authenticated;
grant execute on function public.jevexa_user_files_pending_deletes(integer) to service_role;

-- 2. Cross-user CRM lead linking protection (defense-in-depth with composite FK + trigger)
create unique index if not exists crm_leads_owner_id_idx on public.crm_leads(user_id, id);

revoke truncate, references, trigger on public.crm_leads, public.crm_activities,
  public.outreach_sequences from public, anon, authenticated;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.crm_activities'::regclass and conname = 'activity_owned_lead'
  ) then
    alter table public.crm_activities
      add constraint activity_owned_lead foreign key (user_id, lead_id)
      references public.crm_leads(user_id, id) deferrable initially deferred not valid;
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.outreach_sequences'::regclass and conname = 'sequence_owned_lead'
  ) then
    alter table public.outreach_sequences
      add constraint sequence_owned_lead foreign key (user_id, lead_id)
      references public.crm_leads(user_id, id) deferrable initially deferred not valid;
  end if;
end $$;

create or replace function public.jevexa_enforce_same_owner_lead()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.lead_id is not null then
    perform 1 from public.crm_leads
      where id = new.lead_id and user_id = new.user_id;
    if not found then
      raise exception 'cross_user_lead_reference: lead does not belong to user';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.jevexa_enforce_same_owner_lead() from public, anon, authenticated;

drop trigger if exists trg_crm_activities_owner_lead on public.crm_activities;
create trigger trg_crm_activities_owner_lead
  before insert or update of user_id, lead_id on public.crm_activities
  for each row execute function public.jevexa_enforce_same_owner_lead();

drop trigger if exists trg_outreach_sequences_owner_lead on public.outreach_sequences;
create trigger trg_outreach_sequences_owner_lead
  before insert or update of user_id, lead_id on public.outreach_sequences
  for each row execute function public.jevexa_enforce_same_owner_lead();

-- 3. Move team roles & audit logs out of client-writable user_metadata
revoke all on public.team_members from public, anon, authenticated;
grant select on public.team_members to authenticated;
grant select, insert, update, delete on public.team_members to service_role;

drop policy if exists "Workspace owners manage own team_members" on public.team_members;
drop policy if exists "Workspace owners read own team_members" on public.team_members;
create policy "Workspace owners read own team_members"
  on public.team_members for select
  to authenticated
  using (auth.uid() = workspace_user_id);

create table if not exists public.team_audit_logs (
  id uuid primary key default gen_random_uuid(),
  workspace_user_id uuid not null references auth.users(id) on delete cascade,
  action text not null check (char_length(action) between 1 and 80),
  actor text not null check (char_length(actor) between 1 and 200),
  details text not null check (char_length(details) <= 500),
  status text not null default 'Success' check (status in ('Success', 'Failed', 'Blocked')),
  created_at timestamptz not null default now()
);

create index if not exists idx_team_audit_logs_workspace_created
  on public.team_audit_logs (workspace_user_id, created_at desc);

alter table public.team_audit_logs enable row level security;
revoke all on public.team_audit_logs from public, anon, authenticated;
grant select on public.team_audit_logs to authenticated;
grant select, insert on public.team_audit_logs to service_role;

drop policy if exists "Workspace owners read own team_audit_logs" on public.team_audit_logs;
create policy "Workspace owners read own team_audit_logs"
  on public.team_audit_logs for select
  to authenticated
  using (auth.uid() = workspace_user_id);

-- Update seat limit trigger to stop trusting client-writable raw_user_meta_data.jevexa_team.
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

-- 4. Lock down security_invoker views (re-asserted idempotently)
do $$
declare v text;
begin
  foreach v in array array[
    'jevexa_credit_reservations',
    'jevexa_credit_ledger',
    'jevexa_user_credits',
    'jevexa_billing_orders',
    'jevexa_support_tickets'
  ] loop
    if exists (select 1 from pg_views where schemaname = 'public' and viewname = v) then
      execute format('alter view public.%I set (security_invoker = true)', v);
    end if;
  end loop;
end $$;

insert into public.applied_migrations (version, filename, notes)
values ('20261221000100', 'supabase/migrations/20261221000100_phase1_rls_and_storage_integrity.sql', 'R2 delete lockdown, CRM cross-user FK triggers, server-side team roles and audit logs')
on conflict (version) do nothing;

notify pgrst, 'reload schema';
commit;
