-- =============================================================================
-- JEVEXA webhook engine, Phase 1 (prepared 2026-12-27, NOT applied).
-- Owner applies manually after a verified backup, then sets the Worker
-- variable JEVEXA_WEBHOOKS_ENABLED=true. Until both happen the Worker
-- answers 503 webhooks_not_enabled / webhooks_not_ready and nothing fakes
-- success. No prices or plan credits are touched; Credit Rule A adds an
-- included monthly outbound quota per plan (no credit deduction).
--
-- Secret storage (see webhooks.mjs header for the full rationale): inbound
-- HMAC verification and outbound signing need the raw secret, so raw values
-- live only where the service role can read them:
--   * webhook_secrets        — RLS on, no client policies, privileges
--                              revoked from anon/authenticated;
--   * webhook_outbound.secret — column privileges deny client roles
--                              select/insert/update on secret/secret_hash.
-- Endpoints/outbound also store secret_hash (SHA-256) + secret_hint (masked)
-- for integrity checks and display. Secrets are shown once at create/rotate.
-- =============================================================================
begin;
set local lock_timeout = '4s';
set local statement_timeout = '30s';

create extension if not exists "pgcrypto";

-- Inbound endpoints (senders POST signed events to /api/webhooks/inbound/:id)
create table if not exists public.webhook_endpoints (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  secret_hash text not null,
  secret_hint text,
  event_types text[] not null default '{}'
    check (event_types <@ array['lead.created','lead.updated','form.submitted','workflow.completed','test.ping']),
  enabled boolean not null default true,
  -- Owner opt-in (default off): create a Draft outreach sequence per lead.
  email_draft_enabled boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  rotated_at timestamptz
);

-- Raw inbound secrets, service-role only. Kept out of webhook_endpoints so
-- no client role can ever select a usable secret, even for its own rows.
create table if not exists public.webhook_secrets (
  endpoint_id uuid primary key references public.webhook_endpoints(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  secret text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Outbound subscriptions (JEVEXA POSTs signed events to the owner's URL)
create table if not exists public.webhook_outbound (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  url text not null check (url ~ '^https://'),
  secret text not null,
  secret_hash text not null,
  secret_hint text,
  event_types text[] not null default '{}'
    check (event_types <@ array['lead.created','lead.updated','form.submitted','workflow.completed','test.ping']),
  enabled boolean not null default true,
  consecutive_failures integer not null default 0 check (consecutive_failures >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  rotated_at timestamptz
);

-- Accepted inbound events. Unique (endpoint_id, idempotency_key) is the
-- duplicate-delivery guard; payload is owner-visible only (may hold lead PII).
create table if not exists public.webhook_events (
  id uuid primary key default gen_random_uuid(),
  endpoint_id uuid references public.webhook_endpoints(id) on delete set null,
  user_id uuid not null references auth.users(id) on delete cascade,
  event_type text not null
    check (event_type in ('lead.created','lead.updated','form.submitted','workflow.completed','test.ping')),
  payload jsonb not null,
  idempotency_key text,
  received_at timestamptz not null default now(),
  unique (endpoint_id, idempotency_key)
);

-- Delivery log + outbound retry queue. payload is stored so retries resend
-- the exact signed body; it is never returned by the deliveries list API.
create table if not exists public.webhook_deliveries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  direction text not null check (direction in ('inbound','outbound')),
  endpoint_id uuid references public.webhook_endpoints(id) on delete set null,
  outbound_id uuid references public.webhook_outbound(id) on delete set null,
  event_id uuid references public.webhook_events(id) on delete set null,
  event_type text not null
    check (event_type in ('lead.created','lead.updated','form.submitted','workflow.completed','test.ping')),
  status text not null default 'pending'
    check (status in ('pending','sending','retrying','delivered','received','ignored','dead')),
  attempts integer not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz,
  response_status integer,
  last_error text,
  payload jsonb,
  -- Set only on successful outbound delivery; Credit Rule A quota counts
  -- these rows in the current UTC month (failed attempts never count).
  delivered_at timestamptz,
  -- Atomic quota reservation while an attempt is in flight (Rule A).
  quota_claimed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_webhook_endpoints_user
  on public.webhook_endpoints (user_id, created_at desc);
create index if not exists idx_webhook_outbound_user
  on public.webhook_outbound (user_id, created_at desc);
create index if not exists idx_webhook_events_user
  on public.webhook_events (user_id, received_at desc);
create index if not exists idx_webhook_deliveries_user
  on public.webhook_deliveries (user_id, created_at desc);
-- Cron due-scan: only rows that can still be attempted.
create index if not exists idx_webhook_deliveries_due
  on public.webhook_deliveries (next_attempt_at)
  where direction = 'outbound' and status in ('pending','retrying');
-- Credit Rule A monthly quota count (successful outbound only).
create index if not exists idx_webhook_deliveries_quota
  on public.webhook_deliveries (user_id, delivered_at)
  where direction = 'outbound' and status = 'delivered';

create or replace function public.webhook_outbound_usage(p_user_id uuid, p_since timestamptz)
returns bigint
language sql
stable
security definer
set search_path = public
as $$
  select count(*)::bigint
  from public.webhook_deliveries
  where user_id = p_user_id
    and direction = 'outbound'
    and status = 'delivered'
    and delivered_at >= p_since;
$$;
revoke all on function public.webhook_outbound_usage(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.webhook_outbound_usage(uuid, timestamptz) to service_role;

-- Re-runnable guards if a partial earlier draft created the table.
alter table public.webhook_deliveries add column if not exists delivered_at timestamptz;
alter table public.webhook_deliveries add column if not exists quota_claimed_at timestamptz;

-- Atomic Rule A reservation: per-user advisory lock, counts delivered +
-- in-flight claims this month, claims a slot only under quota. Prevents
-- concurrent attempts overshooting the cap (check-then-send race).
create or replace function public.webhook_quota_claim(
  p_user_id uuid, p_delivery_id uuid, p_quota integer, p_since timestamptz)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  used_count bigint;
begin
  perform pg_advisory_xact_lock(hashtext('jevexa_webhook_quota:' || p_user_id::text));
  select count(*) into used_count
  from public.webhook_deliveries
  where user_id = p_user_id
    and direction = 'outbound'
    and ((status = 'delivered' and delivered_at >= p_since)
         or (status = 'sending' and quota_claimed_at >= p_since and id <> p_delivery_id));
  if used_count >= p_quota then
    return false;
  end if;
  update public.webhook_deliveries
     set quota_claimed_at = now(), updated_at = now()
   where id = p_delivery_id and user_id = p_user_id and direction = 'outbound';
  return found;
end;
$$;
revoke all on function public.webhook_quota_claim(uuid, uuid, integer, timestamptz) from public, anon, authenticated;
grant execute on function public.webhook_quota_claim(uuid, uuid, integer, timestamptz) to service_role;

-- ---------------------------------------------------------------------------
-- RLS: owner-scoped. Service role bypasses RLS (Worker path); client roles
-- additionally face column privileges below so secrets are never selectable.
-- ---------------------------------------------------------------------------
alter table public.webhook_endpoints enable row level security;
alter table public.webhook_secrets enable row level security;
alter table public.webhook_outbound enable row level security;
alter table public.webhook_events enable row level security;
alter table public.webhook_deliveries enable row level security;

drop policy if exists "Owners select own webhook_endpoints" on public.webhook_endpoints;
drop policy if exists "Owners insert own webhook_endpoints" on public.webhook_endpoints;
drop policy if exists "Owners update own webhook_endpoints" on public.webhook_endpoints;
drop policy if exists "Owners delete own webhook_endpoints" on public.webhook_endpoints;
create policy "Owners select own webhook_endpoints" on public.webhook_endpoints
  for select using (auth.uid() = user_id);
create policy "Owners insert own webhook_endpoints" on public.webhook_endpoints
  for insert with check (auth.uid() = user_id);
create policy "Owners update own webhook_endpoints" on public.webhook_endpoints
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "Owners delete own webhook_endpoints" on public.webhook_endpoints
  for delete using (auth.uid() = user_id);

drop policy if exists "Owners select own webhook_outbound" on public.webhook_outbound;
drop policy if exists "Owners insert own webhook_outbound" on public.webhook_outbound;
drop policy if exists "Owners update own webhook_outbound" on public.webhook_outbound;
drop policy if exists "Owners delete own webhook_outbound" on public.webhook_outbound;
create policy "Owners select own webhook_outbound" on public.webhook_outbound
  for select using (auth.uid() = user_id);
create policy "Owners insert own webhook_outbound" on public.webhook_outbound
  for insert with check (auth.uid() = user_id);
create policy "Owners update own webhook_outbound" on public.webhook_outbound
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "Owners delete own webhook_outbound" on public.webhook_outbound
  for delete using (auth.uid() = user_id);

-- Events/deliveries are system-written; owners may read their own log only.
drop policy if exists "Owners select own webhook_events" on public.webhook_events;
create policy "Owners select own webhook_events" on public.webhook_events
  for select using (auth.uid() = user_id);
drop policy if exists "Owners select own webhook_deliveries" on public.webhook_deliveries;
create policy "Owners select own webhook_deliveries" on public.webhook_deliveries
  for select using (auth.uid() = user_id);

-- webhook_secrets deliberately has NO policies: deny-all for client roles.

-- ---------------------------------------------------------------------------
-- Privileges. Start from zero, then grant the minimum. Note: creation is a
-- Worker (service-role) path because secrets are generated server-side;
-- secret_hash/secret are NOT NULL and client roles hold no privilege on
-- those columns, so direct client inserts cannot mint usable endpoints.
-- ---------------------------------------------------------------------------
revoke all on public.webhook_endpoints from public, anon, authenticated;
revoke all on public.webhook_secrets from public, anon, authenticated;
revoke all on public.webhook_outbound from public, anon, authenticated;
revoke all on public.webhook_events from public, anon, authenticated;
revoke all on public.webhook_deliveries from public, anon, authenticated;

grant select (id, user_id, name, secret_hint, event_types, enabled,
              email_draft_enabled, created_at, updated_at, rotated_at),
      insert (id, user_id, name, event_types, enabled, email_draft_enabled),
      update (name, event_types, enabled, email_draft_enabled, updated_at),
      delete
  on public.webhook_endpoints to authenticated;

grant select (id, user_id, name, url, secret_hint, event_types, enabled,
              consecutive_failures, created_at, updated_at, rotated_at),
      insert (id, user_id, name, url, event_types, enabled),
      update (name, url, event_types, enabled, updated_at),
      delete
  on public.webhook_outbound to authenticated;

grant select (id, endpoint_id, user_id, event_type, payload, idempotency_key, received_at)
  on public.webhook_events to authenticated;

-- Delivery payload deliberately excluded from client select.
grant select (id, user_id, direction, endpoint_id, outbound_id, event_id,
              event_type, status, attempts, next_attempt_at, response_status,
              last_error, created_at, updated_at, delivered_at)
  on public.webhook_deliveries to authenticated;

grant all on public.webhook_endpoints to service_role;
grant all on public.webhook_secrets to service_role;
grant all on public.webhook_outbound to service_role;
grant all on public.webhook_events to service_role;
grant all on public.webhook_deliveries to service_role;

-- Ledger (same pattern as 20261225000200). The migrations README sequence
-- count/inventory must be updated by whoever lands this migration.
insert into public.applied_migrations (version, filename, notes)
values (
  '20261227000100',
  'supabase/migrations/20261227000100_webhook_engine.sql',
  'Webhook engine Phase 1 + Credit Rule A quota: endpoints/secrets/outbound/events/deliveries, delivered_at/quota claim RPCs, owner RLS, secret column privileges; Worker flag JEVEXA_WEBHOOKS_ENABLED default off'
)
on conflict (version) do nothing;

notify pgrst, 'reload schema';

commit;
