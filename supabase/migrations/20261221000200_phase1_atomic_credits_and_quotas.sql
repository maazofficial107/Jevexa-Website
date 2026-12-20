-- ==============================================================================
-- Phase 1 Atomic Credit Reservation, Settlement, Sweeper & Quota Migration
-- Version: 20261221000200
-- Requires: 20261221000100_phase1_rls_and_storage_integrity.sql,
--           fractional_credits.sql, boost_credits.sql
-- Safe to run multiple times (idempotent).
-- ==============================================================================
begin;
set local lock_timeout = '4s';
set local statement_timeout = '60s';

-- 1. Extend credit_reservations with expiry, release reason, and reserved search count
alter table public.credit_reservations
  add column if not exists expires_at timestamptz not null default (now() + interval '5 minutes'),
  add column if not exists settled_at timestamptz,
  add column if not exists released_at timestamptz,
  add column if not exists release_reason text,
  add column if not exists search_count integer not null default 0 check (search_count >= 0);

create index if not exists credit_reservations_expiry_idx
  on public.credit_reservations (expires_at)
  where status = 'reserved';

create index if not exists credit_reservations_user_created_search_idx
  on public.credit_reservations (user_id, created_at desc)
  where search_count > 0;

-- 2. SQL-side daily web search quota helper (matches TIER_PLAN_LIMITS)
create or replace function public.jevexa_web_search_daily_limit(p_plan text)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case lower(coalesce(p_plan, 'free'))
    when 'pro' then 15
    when 'max' then 50
    when 'business' then 50
    when 'ultra' then 150
    else 0
  end;
$$;
revoke all on function public.jevexa_web_search_daily_limit(text) from public, anon, authenticated;

-- Drop old ambiguous signatures before recreating with defaults so PostgREST resolves cleanly
drop function if exists public.jevexa_credit_reserve(uuid, uuid, text, integer);
drop function if exists public.jevexa_credit_release(uuid, uuid);

-- 3. Atomic credit reservation with computed hold (no weak flat 0.10 hold),
--    duplicate-request lock, expiry TTL, and SQL-side web-search quota verification.
create or replace function public.jevexa_credit_reserve(
  p_user_id uuid,
  p_request_id uuid,
  p_service text,
  p_estimated_tokens integer,
  p_extra_credits numeric default 0,
  p_search_count integer default 0,
  p_ttl_seconds integer default 300
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set timezone = 'UTC'
as $$
declare
  v_balance numeric;
  v_plan text;
  v_reserved numeric;
  v_extra numeric;
  v_search_count integer;
  v_ttl integer;
  v_daily_limit integer;
  v_used_today integer := 0;
  v_inflight_searches integer := 0;
  v_recent_requests integer;
  v_existing public.credit_reservations%rowtype;
  v_pricing public.jevexa_service_pricing%rowtype;
begin
  if p_user_id is null or p_request_id is null then
    raise exception 'User and idempotency request ID are required';
  end if;
  if p_estimated_tokens is null or p_estimated_tokens < 1 or p_estimated_tokens > 200000 then
    raise exception 'Invalid estimated tokens';
  end if;

  v_extra := greatest(0, coalesce(p_extra_credits, 0));
  if v_extra > 10000 or round(v_extra, 2) <> v_extra then
    raise exception 'Invalid extra credits';
  end if;
  v_search_count := greatest(0, coalesce(p_search_count, 0));
  if v_search_count > 10 then
    raise exception 'Invalid search count';
  end if;
  v_ttl := least(greatest(coalesce(p_ttl_seconds, 300), 60), 900);

  -- Serialize concurrent requests for this user wallet (prevents double-spend & search quota race).
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text || ':' || p_request_id::text, 0));

  select balance, plan into v_balance, v_plan
  from public.user_credits
  where user_id = p_user_id
  for update;

  if not found then
    raise exception 'Credit account is not provisioned';
  end if;

  -- Duplicate-request lock (idempotent replay check)
  select * into v_existing
  from public.credit_reservations
  where user_id = p_user_id and request_id = p_request_id;

  if found then
    return pg_catalog.jsonb_build_object(
      'ok', true,
      'duplicate', true,
      'status', v_existing.status,
      'reserved_credits', v_existing.reserved_credits,
      'charged_credits', v_existing.charged_credits,
      'balance', v_balance
    );
  end if;

  -- Per-user burst rate limit (30 reservations / minute)
  select pg_catalog.count(*) into v_recent_requests
  from public.credit_reservations
  where user_id = p_user_id
    and created_at > pg_catalog.now() - interval '1 minute';
  if v_recent_requests >= 30 then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rate_limited');
  end if;

  select * into v_pricing from public.jevexa_service_pricing
  where service_key = p_service and enabled
    and integration_status in ('available', 'partial')
  for share;

  if not found then
    raise exception 'Service is unavailable';
  end if;

  -- SQL-side daily web search quota verification (counts settled + active inflight holds)
  if v_search_count > 0 then
    v_daily_limit := public.jevexa_web_search_daily_limit(v_plan);
    if v_daily_limit <= 0 then
      return pg_catalog.jsonb_build_object(
        'ok', false,
        'error', 'web_search_tier_required',
        'daily_limit', 0,
        'used_today', 0
      );
    end if;

    select coalesce(sum(
      coalesce(nullif(metadata->>'search_count', '')::integer,
        case when (metadata->>'web_search')::boolean is true then 1 else 0 end)
    ), 0) into v_used_today
    from public.credit_transactions
    where user_id = p_user_id
      and type = 'usage'
      and created_at >= pg_catalog.date_trunc('day', pg_catalog.now() at time zone 'UTC') at time zone 'UTC';

    select coalesce(sum(search_count), 0) into v_inflight_searches
    from public.credit_reservations
    where user_id = p_user_id
      and status = 'reserved'
      and expires_at > pg_catalog.now()
      and created_at >= pg_catalog.date_trunc('day', pg_catalog.now() at time zone 'UTC') at time zone 'UTC';

    if (v_used_today + v_inflight_searches + v_search_count) > v_daily_limit then
      return pg_catalog.jsonb_build_object(
        'ok', false,
        'error', 'web_search_daily_limit',
        'daily_limit', v_daily_limit,
        'used_today', v_used_today + v_inflight_searches
      );
    end if;
  end if;

  -- Real server-side atomic hold derived from service pricing + estimated tokens + add-ons
  -- (replaces weak flat 0.10 authorization hold while still settling exact usage on completion).
  if v_pricing.fixed_credits is not null then
    v_reserved := round(v_pricing.fixed_credits::numeric + v_extra + (v_search_count * 2), 2);
  else
    v_reserved := greatest(
      0.25,
      round(
        (p_estimated_tokens::numeric / 1000.0) * coalesce(v_pricing.credits_per_1000_tokens, 1)::numeric
        + v_extra
        + (v_search_count * 2),
        2
      )
    );
  end if;

  if v_balance < v_reserved then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'error', 'insufficient_credits',
      'required_credits', v_reserved,
      'available_credits', v_balance
    );
  end if;

  update public.user_credits
  set balance = balance - v_reserved, updated_at = pg_catalog.now()
  where user_id = p_user_id
  returning balance into v_balance;

  insert into public.credit_reservations (
    user_id, request_id, service, reserved_credits,
    fixed_credits, credits_per_1000_tokens, status,
    expires_at, search_count
  ) values (
    p_user_id, p_request_id, p_service, v_reserved,
    v_pricing.fixed_credits, v_pricing.credits_per_1000_tokens, 'reserved',
    pg_catalog.now() + make_interval(secs => v_ttl), v_search_count
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'duplicate', false,
    'status', 'reserved',
    'reserved_credits', v_reserved,
    'balance', v_balance,
    'expires_at', pg_catalog.now() + make_interval(secs => v_ttl)
  );
end;
$$;
revoke all on function public.jevexa_credit_reserve(uuid, uuid, text, integer, numeric, integer, integer) from public, anon, authenticated;
grant execute on function public.jevexa_credit_reserve(uuid, uuid, text, integer, numeric, integer, integer) to service_role;

-- 4. Atomic release (idempotent, stores reason + timestamp)
create or replace function public.jevexa_credit_release(
  p_user_id uuid,
  p_request_id uuid,
  p_reason text default 'released'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_balance numeric;
  v_reservation public.credit_reservations%rowtype;
begin
  select balance into v_balance from public.user_credits
  where user_id = p_user_id for update;
  if not found then raise exception 'Credit account is not provisioned'; end if;

  select * into v_reservation from public.credit_reservations
  where user_id = p_user_id and request_id = p_request_id for update;
  if not found then raise exception 'Credit reservation was not found'; end if;

  if v_reservation.status = 'released' then
    return pg_catalog.jsonb_build_object('ok', true, 'duplicate', true, 'balance', v_balance, 'reason', v_reservation.release_reason);
  end if;

  if v_reservation.status <> 'reserved' then
    raise exception 'Settled usage cannot be released';
  end if;

  update public.user_credits
  set balance = balance + v_reservation.reserved_credits,
      updated_at = pg_catalog.now()
  where user_id = p_user_id
  returning balance into v_balance;

  update public.credit_reservations
  set status = 'released',
      charged_credits = 0,
      release_reason = left(coalesce(nullif(btrim(p_reason), ''), 'released'), 80),
      completed_at = pg_catalog.now(),
      released_at = pg_catalog.now()
  where id = v_reservation.id;

  return pg_catalog.jsonb_build_object('ok', true, 'duplicate', false, 'balance', v_balance);
end;
$$;
revoke all on function public.jevexa_credit_release(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.jevexa_credit_release(uuid, uuid, text) to service_role;

-- 5. Atomic settlement with SQL-side charge floor & web-search surcharge verification
create or replace function public.jevexa_credit_settle(
  p_user_id uuid,
  p_request_id uuid,
  p_usage_tokens integer,
  p_extra_credits integer default 0,
  p_metadata jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set timezone = 'UTC'
as $$
declare
  v_balance numeric;
  v_plan text;
  v_charge numeric;
  v_min_expected numeric;
  v_search_count integer := 0;
  v_daily_limit integer;
  v_used_today integer := 0;
  v_applied_extra numeric := 0;
  v_metadata jsonb;
  v_reservation public.credit_reservations%rowtype;
  v_tokens integer;
  v_description text;
begin
  v_tokens := p_usage_tokens;
  if v_tokens is null or v_tokens < 0 then raise exception 'Invalid usage'; end if;

  select balance, plan into v_balance, v_plan from public.user_credits
  where user_id = p_user_id for update;
  if not found then raise exception 'Credit account is not provisioned'; end if;

  select * into v_reservation from public.credit_reservations
  where user_id = p_user_id and request_id = p_request_id for update;
  if not found then raise exception 'Credit reservation was not found'; end if;

  if v_reservation.status = 'settled' then
    v_applied_extra := coalesce((v_reservation.provider_usage->>'extra_credits')::numeric, 0);
    return pg_catalog.jsonb_build_object(
      'ok', true,
      'duplicate', true,
      'charged_credits', v_reservation.charged_credits,
      'extra_credits_charged', v_applied_extra,
      'total_charged_credits', v_reservation.charged_credits + v_applied_extra,
      'balance', v_balance
    );
  end if;

  if v_reservation.status <> 'reserved' then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'reservation_released');
  end if;

  v_charge := (p_metadata->>'charged_credits')::numeric;
  if v_charge is null or v_charge < 0.10 or v_charge > 2147483647
      or round(v_charge, 2) <> v_charge or coalesce(p_extra_credits, 0) <> 0 then
    raise exception 'Invalid measured charge';
  end if;

  v_search_count := greatest(
    coalesce(nullif(p_metadata->>'search_count', '')::integer, 0),
    case when (p_metadata->>'web_search')::boolean is true then 1 else 0 end
  );

  -- Enforce minimum SQL-side charge matching token rate + web search add-on ($2 credits per search)
  v_min_expected := greatest(
    0.10,
    round(
      (v_tokens::numeric / 1000.0) * coalesce(v_reservation.credits_per_1000_tokens, 1)::numeric
      + (v_search_count * 2),
      2
    )
  );
  if v_charge < v_min_expected then
    raise exception 'Charge below SQL-verified usage floor';
  end if;

  -- Final SQL-side web search quota verification before settling
  if v_search_count > 0 then
    v_daily_limit := public.jevexa_web_search_daily_limit(v_plan);
    select coalesce(sum(
      coalesce(nullif(metadata->>'search_count', '')::integer,
        case when (metadata->>'web_search')::boolean is true then 1 else 0 end)
    ), 0) into v_used_today
    from public.credit_transactions
    where user_id = p_user_id
      and type = 'usage'
      and created_at >= pg_catalog.date_trunc('day', pg_catalog.now() at time zone 'UTC') at time zone 'UTC';
    if v_daily_limit <= 0 or (v_used_today + v_search_count) > v_daily_limit then
      perform public.jevexa_credit_release(p_user_id, p_request_id, 'search_quota_exceeded');
      return pg_catalog.jsonb_build_object('ok', false, 'error', 'web_search_daily_limit');
    end if;
  end if;

  if v_charge > v_balance + v_reservation.reserved_credits then
    perform public.jevexa_credit_release(p_user_id, p_request_id, 'insufficient_credits_at_settle');
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'insufficient_credits');
  end if;

  v_metadata := (p_metadata - 'extra_credits') || pg_catalog.jsonb_build_object(
    'total_tokens', v_tokens,
    'search_count', v_search_count,
    'sql_verified_floor', v_min_expected
  );

  update public.user_credits
  set balance = v_balance + v_reservation.reserved_credits - v_charge,
      updated_at = pg_catalog.now()
  where user_id = p_user_id
  returning balance into v_balance;

  update public.credit_reservations
  set status = 'settled',
      charged_credits = v_charge,
      search_count = v_search_count,
      provider_usage = v_metadata,
      completed_at = pg_catalog.now(),
      settled_at = pg_catalog.now()
  where id = v_reservation.id;

  if v_reservation.service = 'content_generation' then
    v_description := 'Content generation usage';
  elsif v_reservation.service like 'ai_chat%' then
    v_description := 'AI chat usage';
  else
    v_description := 'AI service usage';
  end if;

  insert into public.credit_transactions (
    user_id, amount, description, type, reference, service, status, request_id, metadata
  ) values (
    p_user_id,
    -v_charge,
    v_description,
    'usage',
    'usage:' || p_request_id::text,
    v_reservation.service,
    'settled',
    p_request_id,
    v_metadata
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'duplicate', false,
    'charged_credits', v_charge,
    'extra_credits_charged', v_applied_extra,
    'total_charged_credits', v_charge,
    'balance', v_balance,
    'total_tokens', v_tokens
  );
end;
$$;
revoke all on function public.jevexa_credit_settle(uuid, uuid, integer, integer, jsonb) from public, anon, authenticated;
grant execute on function public.jevexa_credit_settle(uuid, uuid, integer, integer, jsonb) to service_role;

-- 6. Expired reservation sweeper (called every minute by Worker cron)
-- Takes user_credits lock before credit_reservations lock to match jevexa_polar_cycle ordering.
create or replace function public.jevexa_credit_sweep_expired(p_limit integer default 200)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rec record;
  v_released_count integer := 0;
  v_released_credits numeric := 0;
begin
  for v_rec in
    select user_id, request_id, reserved_credits
    from public.credit_reservations
    where status = 'reserved'
      and (expires_at <= pg_catalog.now() or created_at <= pg_catalog.now() - interval '5 minutes')
    order by expires_at asc
    limit least(greatest(coalesce(p_limit, 200), 1), 500)
  loop
    perform 1 from public.user_credits where user_id = v_rec.user_id for update skip locked;
    if found then
      perform 1 from public.credit_reservations
        where user_id = v_rec.user_id and request_id = v_rec.request_id and status = 'reserved'
        for update skip locked;
      if found then
        perform public.jevexa_credit_release(v_rec.user_id, v_rec.request_id, 'expired_timeout');
        v_released_count := v_released_count + 1;
        v_released_credits := v_released_credits + v_rec.reserved_credits;
      end if;
    end if;
  end loop;
  return pg_catalog.jsonb_build_object(
    'ok', true,
    'released_count', v_released_count,
    'released_credits', v_released_credits
  );
end;
$$;
revoke all on function public.jevexa_credit_sweep_expired(integer) from public, anon, authenticated;
grant execute on function public.jevexa_credit_sweep_expired(integer) to service_role;

insert into public.applied_migrations (version, filename, notes)
values ('20261221000200', 'supabase/migrations/20261221000200_phase1_atomic_credits_and_quotas.sql', 'Atomic computed credit holds, expiry sweeper, SQL-side settlement floor and web search quota')
on conflict (version) do nothing;

notify pgrst, 'reload schema';
commit;
