-- =============================================================================
-- JEVEXA workflow client-write revocation (r160 NEW-M2, prepared 2027-01-01).
-- Owner-approved 2027-01-01 (r161) for application after a fresh verified
-- logical backup (Supabase Free has no PITR). Do not apply without it.
--
-- Problem: migration #44 (20261231000400_workflow_persistence.sql) grants
-- authenticated INSERT/UPDATE/DELETE on public.workflows and
-- public.workflow_schedules, so a signed-in user can write directly via
-- PostgREST and bypass every Worker-side guard (plan caps on saved
-- workflows/schedules, the 15-minute minimum schedule interval, step
-- limits). All legitimate writes already go through the Worker service
-- role (handleWorkflowsCrud), so client write grants are not needed.
--
-- Fix, following the pattern of #33
-- (20261228000300_security_hardening.sql, CRM/outreach/chat_sessions):
-- revoke INSERT/UPDATE/DELETE from authenticated on both tables, keep
-- owner-scoped SELECT, and drop the insert/update/delete RLS policies so
-- the policy layer matches the grant layer. Service role keeps full
-- access for the Worker path. workflow_runs is already select-only for
-- clients and is untouched.
--
-- No prices, credits, allowances or data change. Worker code is
-- compatible before and after (it never relies on client writes).
-- Idempotent: safe to re-run; the ledger insert is on-conflict-do-nothing.
-- Apply AFTER #45 and a verified backup. #46 (team invites) is NOT a
-- prerequisite: it stays prepared for a bundled copy/UI release, and its
-- guard was amended in r161 to permit this version. Then verify:
--   select version from public.applied_migrations
--    where version = '20270101000100';
-- =============================================================================
begin;
set local lock_timeout = '4s';
set local statement_timeout = '60s';

do $$
begin
  if pg_catalog.to_regclass('public.applied_migrations') is null then
    raise exception 'applied_migrations missing: apply the ledger migration first';
  end if;
  if not exists (select 1 from public.applied_migrations
                  where version = '20261231000400') then
    raise exception 'Prerequisite 20261231000400 (workflow persistence) not applied';
  end if;
  if pg_catalog.to_regclass('public.workflows') is null
     or pg_catalog.to_regclass('public.workflow_schedules') is null then
    raise exception 'Required workflow tables missing; apply #44 first';
  end if;
end $$;

-- Grant layer: clients keep read-only access to their own rows (RLS
-- below still scopes SELECT to the owner). Column-level SELECT grants
-- from #44 are replaced by table-level SELECT of the same client-visible
-- columns, so schedule lock columns (locked_at/lock_token) stay
-- Worker-only exactly as #44 intended.
revoke all on public.workflows from public, anon, authenticated;
revoke all on public.workflow_schedules from public, anon, authenticated;

grant select (id, owner_id, name, trigger, steps, version, created_at, updated_at)
  on public.workflows to authenticated;
grant select (id, owner_id, workflow_id, cron, timezone, enabled,
              next_run_at, last_run_at, last_status, created_at, updated_at)
  on public.workflow_schedules to authenticated;

grant all on public.workflows to service_role;
grant all on public.workflow_schedules to service_role;

-- Policy layer matches the grant layer (defence in depth): owner SELECT
-- remains; insert/update/delete policies are dropped.
alter table public.workflows enable row level security;
alter table public.workflow_schedules enable row level security;

drop policy if exists "Owners insert own workflows" on public.workflows;
drop policy if exists "Owners update own workflows" on public.workflows;
drop policy if exists "Owners delete own workflows" on public.workflows;
drop policy if exists "Owners select own workflows" on public.workflows;
create policy "Owners select own workflows" on public.workflows
  for select using (auth.uid() = owner_id);

drop policy if exists "Owners insert own workflow_schedules" on public.workflow_schedules;
drop policy if exists "Owners update own workflow_schedules" on public.workflow_schedules;
drop policy if exists "Owners delete own workflow_schedules" on public.workflow_schedules;
drop policy if exists "Owners select own workflow_schedules" on public.workflow_schedules;
create policy "Owners select own workflow_schedules" on public.workflow_schedules
  for select using (auth.uid() = owner_id);

insert into public.applied_migrations (version, filename, notes)
values (
  '20270101000100',
  'supabase/migrations/20270101000100_workflow_client_write_revoke.sql',
  'Workflow client-write revoke (r160 NEW-M2): authenticated INSERT/UPDATE/DELETE revoked on workflows/workflow_schedules, owner SELECT kept, Worker service-role writes only; no prices/credits touched'
)
on conflict (version) do nothing;

notify pgrst, 'reload schema';
commit;
