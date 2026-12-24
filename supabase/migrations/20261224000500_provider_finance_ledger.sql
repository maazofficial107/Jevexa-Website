-- Migration 20261224000500: durable provider finance ledger (additive).
-- PREPARED FOR OWNER APPROVAL — apply manually in Supabase SQL Editor
-- only after backup + ledger prerequisite checks (see README).
-- Worker is backward-compatible before/after: attempt telemetry keeps
-- flowing to Worker logs; this table is the durable reconciliation
-- store once the flagged write path (FINANCE_LEDGER_WRITE_ENABLED,
-- default OFF) is enabled AFTER this migration is applied. Enabling
-- the flag before applying is safe (writes fail soft and are logged
-- as finance_ledger_write_failed) but loses durable rows, so apply
-- first, then enable. No customer data, no raw prompts/queries/URLs
-- or user ids are stored — counts, costs and the unit-price snapshot
-- in force for the attempt only.
begin;
set local lock_timeout = '10s';
set local statement_timeout = '120s';

do $$
begin
  if pg_catalog.to_regclass('public.applied_migrations') is null then
    raise exception 'applied_migrations missing: apply 20261221000000 first';
  end if;
  if not exists (select 1 from public.applied_migrations where version = '20261224000400') then
    raise exception 'prerequisite missing: apply 20261224000400 first';
  end if;
end $$;

create table if not exists public.provider_attempt_ledger (
  attempt_id text primary key,
  trace_id text not null,
  request_id text,
  attempt_number integer not null default 1 check (attempt_number >= 1),
  plan text,
  service text,
  provider text not null,
  model text,
  outcome text not null,
  http_status integer check (http_status is null or (http_status >= 100 and http_status <= 599)),
  started_at timestamptz not null,
  finished_at timestamptz check (finished_at is null or finished_at >= started_at),
  duration_ms integer check (duration_ms is null or duration_ms >= 0),
  retry_reason text,
  reasoning_level text,
  search_requested boolean not null default false,
  search_executed boolean not null default false,
  search_grounded boolean not null default false,
  query_count integer not null default 0 check (query_count >= 0),
  source_count integer not null default 0 check (source_count >= 0),
  input_tokens bigint check (input_tokens is null or input_tokens >= 0),
  output_tokens bigint check (output_tokens is null or output_tokens >= 0),
  reasoning_tokens bigint check (reasoning_tokens is null or reasoning_tokens >= 0),
  cached_tokens bigint check (cached_tokens is null or cached_tokens >= 0),
  estimated_cost_usd numeric(14,8) check (estimated_cost_usd is null or estimated_cost_usd >= 0),
  token_cost_usd numeric(14,8) check (token_cost_usd is null or token_cost_usd >= 0),
  search_cost_usd numeric(14,8) check (search_cost_usd is null or search_cost_usd >= 0),
  invoiced_cost_usd numeric(14,8) check (invoiced_cost_usd is null or invoiced_cost_usd >= 0),
  -- Unit-price snapshot in force when the attempt was priced, so a
  -- later price-table change never rewrites history. Null when no
  -- verified price was configured (cost then stays unknown, not $0).
  input_usd_per_1m numeric(14,6) check (input_usd_per_1m is null or input_usd_per_1m >= 0),
  output_usd_per_1m numeric(14,6) check (output_usd_per_1m is null or output_usd_per_1m >= 0),
  cached_input_usd_per_1m numeric(14,6) check (cached_input_usd_per_1m is null or cached_input_usd_per_1m >= 0),
  tool_usd_per_1m numeric(14,6) check (tool_usd_per_1m is null or tool_usd_per_1m >= 0),
  search_usd_per_query numeric(14,8) check (search_usd_per_query is null or search_usd_per_query >= 0),
  price_is_estimate boolean not null default false,
  price_snapshot_at timestamptz,
  reconciliation_required boolean not null default false,
  credits_charged numeric(14,4) check (credits_charged is null or credits_charged >= 0),
  created_at timestamptz not null default now()
);

-- Additive repair for a database where an earlier draft of this
-- (never production-applied) migration created the table without the
-- cost-split / price-snapshot columns. No-ops on a fresh install.
alter table public.provider_attempt_ledger
  add column if not exists token_cost_usd numeric(14,8)
    check (token_cost_usd is null or token_cost_usd >= 0),
  add column if not exists search_cost_usd numeric(14,8)
    check (search_cost_usd is null or search_cost_usd >= 0),
  add column if not exists input_usd_per_1m numeric(14,6)
    check (input_usd_per_1m is null or input_usd_per_1m >= 0),
  add column if not exists output_usd_per_1m numeric(14,6)
    check (output_usd_per_1m is null or output_usd_per_1m >= 0),
  add column if not exists cached_input_usd_per_1m numeric(14,6)
    check (cached_input_usd_per_1m is null or cached_input_usd_per_1m >= 0),
  add column if not exists tool_usd_per_1m numeric(14,6)
    check (tool_usd_per_1m is null or tool_usd_per_1m >= 0),
  add column if not exists search_usd_per_query numeric(14,8)
    check (search_usd_per_query is null or search_usd_per_query >= 0),
  add column if not exists price_is_estimate boolean not null default false,
  add column if not exists price_snapshot_at timestamptz;

create index if not exists provider_attempt_ledger_started_idx
  on public.provider_attempt_ledger (started_at);
create index if not exists provider_attempt_ledger_plan_started_idx
  on public.provider_attempt_ledger (plan, started_at);
create index if not exists provider_attempt_ledger_provider_started_idx
  on public.provider_attempt_ledger (provider, started_at);
create index if not exists provider_attempt_ledger_unresolved_idx
  on public.provider_attempt_ledger (started_at)
  where reconciliation_required;

alter table public.provider_attempt_ledger enable row level security;
revoke all on table public.provider_attempt_ledger from public, anon, authenticated;
grant select, insert, update on table public.provider_attempt_ledger to service_role;

insert into public.applied_migrations (version, filename, notes)
values (
  '20261224000500',
  'supabase/migrations/20261224000500_provider_finance_ledger.sql',
  'Durable provider attempt finance ledger for margin reconciliation (counts/costs/unit-price snapshot only, RLS on, service_role only); flagged Worker write path FINANCE_LEDGER_WRITE_ENABLED default off'
)
on conflict (version) do nothing;

notify pgrst, 'reload schema';
commit;
