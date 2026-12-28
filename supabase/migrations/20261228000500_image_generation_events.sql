-- Migration 20261228000500 (#35): image generation events, atomic
-- per-user daily caps + global daily provider-spend cap.
-- Renumbers/replaces the never-applied 20261226000100 draft.
-- PREPARED FOR OWNER APPROVAL — apply manually after backup, after
-- #34 (20261228000400). IMAGE_GENERATION_ENABLED stays OFF until this
-- is applied + providers funded + controlled test images verified.
-- Worker fails closed while flag ON if jevexa_image_claim is absent:
-- no claim, no provider call, reservation released, 0 credits charged.
--
-- Cap accounting: rows in reserved/succeeded/failed count against the
-- user daily cap and the global spend cap. "released" rows (every
-- attempt definitively rejected before generation, cost $0) do not.
-- Ambiguous failures (timeout/empty/safety) stay "failed" and keep
-- counting, because the provider may still have billed the attempt.
begin;
set local lock_timeout = '10s';
set local statement_timeout = '120s';

do $$
begin
  if pg_catalog.to_regclass('public.applied_migrations') is null then
    raise exception 'applied_migrations missing: apply 20261221000000 first';
  end if;
  if not exists (select 1 from public.applied_migrations where version = '20261228000400') then
    raise exception 'prerequisite missing: apply 20261228000400 first';
  end if;
end $$;

create table if not exists public.jevexa_image_generation_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  request_id text not null unique,
  quality text not null check (quality in ('standard','quality')),
  aspect_ratio text not null default '1:1',
  credits_charged integer not null check (credits_charged in (12,45)),
  provider text,
  model text,
  provider_cost_usd numeric(10,6),
  estimated_cost_usd numeric(10,6) not null default 0,
  attempts jsonb not null default '[]'::jsonb,
  status text not null default 'reserved'
    check (status in ('reserved','succeeded','failed','released','refunded')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- Idempotent upgrade if the 20261226000100 draft was ever applied.
alter table public.jevexa_image_generation_events
  add column if not exists model text,
  add column if not exists estimated_cost_usd numeric(10,6) not null default 0,
  add column if not exists attempts jsonb not null default '[]'::jsonb,
  add column if not exists updated_at timestamptz not null default now();
alter table public.jevexa_image_generation_events
  drop constraint if exists jevexa_image_generation_events_status_check;
alter table public.jevexa_image_generation_events
  add constraint jevexa_image_generation_events_status_check
  check (status in ('reserved','succeeded','failed','released','refunded'));

create index if not exists jevexa_image_events_user_day
  on public.jevexa_image_generation_events (user_id, created_at desc);
create index if not exists jevexa_image_events_day_status
  on public.jevexa_image_generation_events (created_at desc, status);

-- Service-role only: RLS on with NO policies, plus explicit revokes.
alter table public.jevexa_image_generation_events enable row level security;
revoke all on table public.jevexa_image_generation_events from public, anon, authenticated;
grant select, insert, update on table public.jevexa_image_generation_events to service_role;

create or replace function public.jevexa_image_claim(
  p_user_id uuid,
  p_request_id text,
  p_quality text,
  p_aspect_ratio text,
  p_credits integer,
  p_daily_cap integer,
  p_estimated_cost_usd numeric,
  p_global_daily_cap_usd numeric
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set timezone = 'UTC'
as $$
declare
  v_day_start timestamptz := pg_catalog.date_trunc('day', pg_catalog.now() at time zone 'UTC') at time zone 'UTC';
  v_used integer := 0;
  v_global_spent numeric := 0;
begin
  if p_user_id is null or p_request_id is null or pg_catalog.length(p_request_id) < 8
     or p_quality not in ('standard','quality')
     or (p_quality = 'standard' and p_credits <> 12)
     or (p_quality = 'quality' and p_credits <> 45)
     or p_daily_cap is null or p_daily_cap <= 0 or p_daily_cap > 1000
     or p_estimated_cost_usd is null or p_estimated_cost_usd <= 0 or p_estimated_cost_usd > 1
     or p_global_daily_cap_usd is null or p_global_daily_cap_usd <= 0 or p_global_daily_cap_usd > 1000 then
    raise exception 'Invalid image claim arguments';
  end if;

  -- Serialize global spend accounting first, then the per-user cap,
  -- in a fixed order so concurrent claims cannot race either limit.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('jevexa_image_global_spend', 0));
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('jevexa_image_user:' || p_user_id::text, 0));

  if exists (select 1 from public.jevexa_image_generation_events
             where request_id = p_request_id) then
    return pg_catalog.jsonb_build_object(
      'allowed', false, 'code', 'image_duplicate_request');
  end if;

  select pg_catalog.count(*) into v_used
  from public.jevexa_image_generation_events
  where user_id = p_user_id
    and created_at >= v_day_start
    and status in ('reserved','succeeded','failed');
  if v_used >= p_daily_cap then
    return pg_catalog.jsonb_build_object(
      'allowed', false, 'code', 'image_daily_limit',
      'used_today', v_used, 'daily_cap', p_daily_cap);
  end if;

  select coalesce(pg_catalog.sum(
           coalesce(provider_cost_usd, estimated_cost_usd)), 0)
    into v_global_spent
  from public.jevexa_image_generation_events
  where created_at >= v_day_start
    and status in ('reserved','succeeded','failed');
  if v_global_spent + p_estimated_cost_usd > p_global_daily_cap_usd then
    return pg_catalog.jsonb_build_object(
      'allowed', false, 'code', 'image_global_spend_cap',
      'global_spent_usd', v_global_spent,
      'global_daily_cap_usd', p_global_daily_cap_usd);
  end if;

  insert into public.jevexa_image_generation_events (
    user_id, request_id, quality, aspect_ratio, credits_charged,
    estimated_cost_usd, status
  ) values (
    p_user_id, p_request_id, p_quality,
    coalesce(nullif(p_aspect_ratio, ''), '1:1'), p_credits,
    p_estimated_cost_usd, 'reserved'
  );

  return pg_catalog.jsonb_build_object(
    'allowed', true, 'used_today', v_used + 1, 'daily_cap', p_daily_cap,
    'global_spent_usd', v_global_spent + p_estimated_cost_usd,
    'global_daily_cap_usd', p_global_daily_cap_usd);
end;
$$;
revoke all on function public.jevexa_image_claim(uuid, text, text, text, integer, integer, numeric, numeric)
  from public, anon, authenticated;
grant execute on function public.jevexa_image_claim(uuid, text, text, text, integer, integer, numeric, numeric)
  to service_role;

create or replace function public.jevexa_image_event_update(
  p_request_id text,
  p_status text,
  p_provider text default null,
  p_model text default null,
  p_provider_cost_usd numeric default null,
  p_attempts jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set timezone = 'UTC'
as $$
declare
  v_updated integer := 0;
begin
  if p_request_id is null or p_status not in ('succeeded','failed','released') then
    raise exception 'Invalid image event update arguments';
  end if;
  -- Terminal states are immutable: only a reserved claim finalises.
  update public.jevexa_image_generation_events
  set status = p_status,
      provider = coalesce(p_provider, provider),
      model = coalesce(p_model, model),
      provider_cost_usd = coalesce(p_provider_cost_usd, provider_cost_usd),
      attempts = case when pg_catalog.jsonb_typeof(p_attempts) = 'array'
                      then p_attempts else attempts end,
      updated_at = pg_catalog.now()
  where request_id = p_request_id and status = 'reserved';
  get diagnostics v_updated = row_count;
  return pg_catalog.jsonb_build_object('ok', true, 'updated', v_updated = 1);
end;
$$;
revoke all on function public.jevexa_image_event_update(text, text, text, text, numeric, jsonb)
  from public, anon, authenticated;
grant execute on function public.jevexa_image_event_update(text, text, text, text, numeric, jsonb)
  to service_role;

insert into public.applied_migrations (version, filename, notes)
values (
  '20261228000500',
  'supabase/migrations/20261228000500_image_generation_events.sql',
  'Image generation events (model/cost/attempts), atomic per-user daily caps + $2/day global spend cap claim, service-role only; replaces 20261226000100 draft'
)
on conflict (version) do nothing;

notify pgrst, 'reload schema';
commit;
