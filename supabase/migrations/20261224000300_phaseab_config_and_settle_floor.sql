begin;
set local lock_timeout = '4s';
set local statement_timeout = '60s';

-- Phase A+B (2026-12-24): platform-config consistency + settle floor hardening.
-- PREPARED migration — owner applies manually in Supabase SQL Editor after
-- 20261224000200. No price/credit/multiplier changes: active rates stay
-- Core 1.00 / Pro 2.50 / Deep 8.00 / Deep Ultra 8.00, search +2, image +2,
-- document +1. Target 4-engine/5-reasoning config is recorded DISABLED.
-- Final-verification hardened (2026-12-24): prerequisite + no-regression
-- guards, divergence checks instead of silent overwrite, independent
-- search/image surcharge floor. Idempotent; re-running after a newer
-- migration raises instead of regressing production.

-- 0) Prerequisite / no-regression guard: fail loudly, change nothing ------
do $$
begin
  if pg_catalog.to_regclass('public.applied_migrations') is null then
    raise exception 'applied_migrations missing: apply 20261221000000 first';
  end if;
  if not exists (select 1 from public.applied_migrations where version = '20261224000200') then
    raise exception 'Prerequisite 20261224000200 not applied';
  end if;
  if exists (select 1 from public.applied_migrations where version > '20261224000300') then
    raise exception 'A newer migration is applied; do not re-run 20261224000300';
  end if;
  if pg_catalog.to_regprocedure('public.jevexa_calc_credits(integer,numeric,numeric)') is null
     or pg_catalog.to_regprocedure('public.jevexa_web_search_daily_limit(text)') is null
     or pg_catalog.to_regprocedure('public.jevexa_credit_release(uuid,uuid,text)') is null then
    raise exception 'Credit helper functions missing: apply 20261221000200/20261221000400 first';
  end if;
end $$;

-- 1) Platform config registry (DB reflection of platform-config.mjs) -------
create table if not exists public.jevexa_platform_config (
  id integer primary key check (id = 1),
  active_version text not null,
  target_version text not null,
  target_architecture_enabled boolean not null default false,
  updated_at timestamptz not null default now()
);
alter table public.jevexa_platform_config enable row level security;
revoke all on public.jevexa_platform_config from public, anon, authenticated;
grant select, insert, update on public.jevexa_platform_config to service_role;

insert into public.jevexa_platform_config (
  id, active_version, target_version, target_architecture_enabled
) values (
  1,
  '2026-12-24.phaseab-active-v1',
  '2026-12-24.phaseab-target-v1-staged',
  false
)
on conflict (id) do nothing;

-- Divergence check: never silently overwrite production config.
do $$
begin
  if exists (
    select 1 from public.jevexa_platform_config
    where id = 1 and (
      active_version <> '2026-12-24.phaseab-active-v1'
      or target_version <> '2026-12-24.phaseab-target-v1-staged'
      or target_architecture_enabled <> false)
  ) then
    raise exception 'jevexa_platform_config diverges from Phase A+B values; manual review required, nothing overwritten';
  end if;
end $$;

-- 2) Service pricing seed sync with ACTIVE config (values unchanged) -------
insert into public.jevexa_service_pricing (
  service_key, display_name, integration_status, fixed_credits, credits_per_1000_tokens, enabled
) values
  ('ai_chat', 'AI Chat — Core (1.0x)', 'available', null, 1.00, true),
  ('ai_chat_pro', 'AI Chat — Pro (2.5x)', 'available', null, 2.50, true),
  ('ai_chat_max', 'AI Chat — Deep Reasoning Max (8.0x)', 'available', null, 8.00, true),
  ('ai_chat_ultra', 'AI Chat — Deep Reasoning Ultra (8.0x)', 'available', null, 8.00, true)
on conflict (service_key) do nothing;

-- Divergence check: never silently reset live rates / re-enable a service.
do $$
begin
  if exists (
    select 1 from public.jevexa_service_pricing
    where service_key in ('ai_chat','ai_chat_pro','ai_chat_max','ai_chat_ultra')
      and (fixed_credits is not null
        or enabled <> true
        or credits_per_1000_tokens is distinct from case service_key
             when 'ai_chat' then 1.00 when 'ai_chat_pro' then 2.50
             when 'ai_chat_max' then 8.00 when 'ai_chat_ultra' then 8.00 end)
  ) then
    raise exception 'Live jevexa_service_pricing diverges from active rates 1.00/2.50/8.00/8.00 enabled; manual review required, nothing overwritten';
  end if;
  if (select count(*) from public.jevexa_service_pricing
      where service_key in ('ai_chat','ai_chat_pro','ai_chat_max','ai_chat_ultra')) <> 4 then
    raise exception 'Expected 4 ai_chat pricing rows after seed';
  end if;
end $$;

-- 3) Settle floor includes attachment/extra surcharges ----------------------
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
  v_attachment_surcharge numeric := 0;
  v_extra_surcharge numeric := 0;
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

  -- Phase A+B: SQL floor now includes attachment/document surcharges and
  -- other extra surcharges (generated images), not only web search.
  -- extra_surcharge includes search/image credits when present; SQL floors
  -- it independently below so it can never understate them (no double count:
  -- greatest(), not addition).
  if coalesce(p_metadata->>'attachment_surcharge', '') <> ''
     and (p_metadata->>'attachment_surcharge') !~ '^[0-9]+(\.[0-9]{1,2})?$' then
    raise exception 'Invalid surcharge metadata';
  end if;
  if coalesce(p_metadata->>'extra_surcharge', '') <> ''
     and (p_metadata->>'extra_surcharge') !~ '^[0-9]+(\.[0-9]{1,2})?$' then
    raise exception 'Invalid surcharge metadata';
  end if;
  v_attachment_surcharge := greatest(
    coalesce(nullif(p_metadata->>'attachment_surcharge', '')::numeric, 0), 0);
  -- Independent floor: an under-reported extra_surcharge aggregate can
  -- never suppress the search (search_count x 2) or generated-image (+2)
  -- minimums verified here in SQL.
  v_extra_surcharge := greatest(
    coalesce(nullif(p_metadata->>'extra_surcharge', '')::numeric, 0),
    (v_search_count * 2)::numeric,
    case when coalesce(p_metadata->>'image_generation', '') in ('true','t','yes','on','1')
         then 2::numeric else 0 end,
    0);
  if v_attachment_surcharge > 10000 or v_extra_surcharge > 10000 then
    raise exception 'Invalid surcharge metadata';
  end if;
  v_min_expected := public.jevexa_calc_credits(
    v_tokens,
    coalesce(v_reservation.credits_per_1000_tokens, 1)::numeric,
    v_attachment_surcharge + v_extra_surcharge
  );
  if v_charge < v_min_expected then
    raise exception 'Charge below SQL-verified usage floor';
  end if;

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
    'sql_verified_floor', v_min_expected,
    'attachment_surcharge', v_attachment_surcharge,
    'extra_surcharge', v_extra_surcharge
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

insert into public.applied_migrations (version, filename, notes)
values (
  '20261224000300',
  'supabase/migrations/20261224000300_phaseab_config_and_settle_floor.sql',
  'Phase A+B platform config registry (target disabled), active pricing seed sync, settle floor attachment/extra surcharges'
)
on conflict (version) do nothing;

notify pgrst, 'reload schema';
commit;
