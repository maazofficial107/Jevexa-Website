-- =============================================================================
-- JEVEXA workflow persistence (flagship round, prepared 2026-12-31).
-- Additive only: three new tables (workflows, workflow_runs,
-- workflow_schedules). No prices, credits, allowances or existing tables
-- are touched. Until this migration is applied the Worker answers
-- 501 { code: "persistence_pending" } for saved-workflow routes and the
-- schedule sweep is an honest no-op; manual workflow runs and free
-- deterministic data cleaning work without it.
--
-- Apply AFTER a verified backup (Supabase Free has no PITR), then verify:
--   select version from public.applied_migrations
--    where version = '20261231000400';
-- Idempotent: safe to re-run; the ledger insert is on-conflict-do-nothing.
-- =============================================================================
begin;
set local lock_timeout = '4s';
set local statement_timeout = '60s';

create extension if not exists "pgcrypto";

do $$
begin
  if pg_catalog.to_regclass('public.applied_migrations') is null then
    raise exception 'applied_migrations missing: apply the base migrations first';
  end if;
end $$;

-- Saved workflow definitions, owner-scoped. version supports optimistic
-- concurrency (PUT with a stale version answers 409 version_conflict).
create table if not exists public.workflows (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 100),
  trigger jsonb not null default '{"type":"manual"}'::jsonb
    check (octet_length(trigger::text) <= 4096),
  steps jsonb not null default '[]'::jsonb
    check (jsonb_typeof(steps) = 'array' and octet_length(steps::text) <= 65536),
  version integer not null default 1 check (version >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Server run history (manual, schedule and webhook-triggered runs).
-- steps_executed carries per-step status/output for the history UI.
create table if not exists public.workflow_runs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  workflow_id uuid references public.workflows(id) on delete set null,
  request_id text,
  name text not null default 'Untitled workflow'
    check (char_length(name) between 1 and 100),
  status text not null check (status in ('completed','partial','failed','aborted')),
  steps_executed jsonb not null default '[]'::jsonb
    check (jsonb_typeof(steps_executed) = 'array'),
  duration_ms integer not null default 0 check (duration_ms >= 0),
  credits_used numeric not null default 0 check (credits_used >= 0),
  source text not null default 'manual'
    check (source in ('manual','schedule','webhook_trigger')),
  created_at timestamptz not null default now()
);

-- Cron schedules. locked_at/lock_token claim a due run exactly once across
-- overlapping cron invocations; missed runs execute once (no burst).
create table if not exists public.workflow_schedules (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  workflow_id uuid not null references public.workflows(id) on delete cascade,
  cron text not null check (char_length(cron) between 1 and 100),
  timezone text not null default 'UTC' check (char_length(timezone) between 1 and 64),
  enabled boolean not null default true,
  next_run_at timestamptz,
  last_run_at timestamptz,
  last_status text,
  last_error text,
  locked_at timestamptz,
  lock_token uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_workflows_owner
  on public.workflows (owner_id, updated_at desc);
create index if not exists idx_workflow_runs_owner
  on public.workflow_runs (owner_id, created_at desc);
create index if not exists idx_workflow_runs_workflow
  on public.workflow_runs (workflow_id, created_at desc);
create unique index if not exists idx_workflow_runs_owner_request
  on public.workflow_runs (owner_id, request_id)
  where request_id is not null;
create index if not exists idx_workflow_schedules_owner
  on public.workflow_schedules (owner_id, created_at desc);
-- Cron due-scan: only enabled schedules that can still fire.
create index if not exists idx_workflow_schedules_due
  on public.workflow_schedules (next_run_at)
  where enabled = true and next_run_at is not null;

-- ---------------------------------------------------------------------------
-- RLS: owner-scoped (same pattern as the webhook engine migration).
-- Service role bypasses RLS (Worker path); client roles get the minimum.
-- ---------------------------------------------------------------------------
alter table public.workflows enable row level security;
alter table public.workflow_runs enable row level security;
alter table public.workflow_schedules enable row level security;

drop policy if exists "Owners select own workflows" on public.workflows;
drop policy if exists "Owners insert own workflows" on public.workflows;
drop policy if exists "Owners update own workflows" on public.workflows;
drop policy if exists "Owners delete own workflows" on public.workflows;
create policy "Owners select own workflows" on public.workflows
  for select using (auth.uid() = owner_id);
create policy "Owners insert own workflows" on public.workflows
  for insert with check (auth.uid() = owner_id);
create policy "Owners update own workflows" on public.workflows
  for update using (auth.uid() = owner_id) with check (auth.uid() = owner_id);
create policy "Owners delete own workflows" on public.workflows
  for delete using (auth.uid() = owner_id);

-- Run history is system-written; owners may read their own log only.
drop policy if exists "Owners select own workflow_runs" on public.workflow_runs;
create policy "Owners select own workflow_runs" on public.workflow_runs
  for select using (auth.uid() = owner_id);

drop policy if exists "Owners select own workflow_schedules" on public.workflow_schedules;
drop policy if exists "Owners insert own workflow_schedules" on public.workflow_schedules;
drop policy if exists "Owners update own workflow_schedules" on public.workflow_schedules;
drop policy if exists "Owners delete own workflow_schedules" on public.workflow_schedules;
create policy "Owners select own workflow_schedules" on public.workflow_schedules
  for select using (auth.uid() = owner_id);
create policy "Owners insert own workflow_schedules" on public.workflow_schedules
  for insert with check (auth.uid() = owner_id);
create policy "Owners update own workflow_schedules" on public.workflow_schedules
  for update using (auth.uid() = owner_id) with check (auth.uid() = owner_id);
create policy "Owners delete own workflow_schedules" on public.workflow_schedules
  for delete using (auth.uid() = owner_id);

-- ---------------------------------------------------------------------------
-- Privileges. Start from zero, then grant the minimum. Schedule lock
-- columns are Worker-only (not granted to client roles).
-- ---------------------------------------------------------------------------
revoke all on public.workflows from public, anon, authenticated;
revoke all on public.workflow_runs from public, anon, authenticated;
revoke all on public.workflow_schedules from public, anon, authenticated;

grant select (id, owner_id, name, trigger, steps, version, created_at, updated_at),
      insert (id, owner_id, name, trigger, steps, version),
      update (name, trigger, steps, version, updated_at),
      delete
  on public.workflows to authenticated;

grant select (id, owner_id, workflow_id, request_id, name, status,
              steps_executed, duration_ms, credits_used, source, created_at)
  on public.workflow_runs to authenticated;

grant select (id, owner_id, workflow_id, cron, timezone, enabled,
              next_run_at, last_run_at, last_status, created_at, updated_at),
      insert (id, owner_id, workflow_id, cron, timezone, enabled, next_run_at),
      update (cron, timezone, enabled, next_run_at, updated_at),
      delete
  on public.workflow_schedules to authenticated;

grant all on public.workflows to service_role;
grant all on public.workflow_runs to service_role;
grant all on public.workflow_schedules to service_role;

insert into public.applied_migrations (version, filename, notes)
values (
  '20261231000400',
  'supabase/migrations/20261231000400_workflow_persistence.sql',
  'Workflow persistence: workflows/workflow_runs/workflow_schedules tables with owner RLS; additive only, no prices/credits touched'
)
on conflict (version) do nothing;

notify pgrst, 'reload schema';
commit;
