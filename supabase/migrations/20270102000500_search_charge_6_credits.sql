-- Migration #52: Live Web Search charge +2 -> +6 credits per billable
-- query (owner-approved 2027-01-02, r180). Prices, plan credits,
-- annual prices and Boost packages are unchanged.
--
-- The two function bodies below are the exact production definitions
-- (pg_get_functiondef, fetched 2027-01-02) with ONLY the search
-- surcharge multiplier changed from 2 to 6 per query
-- (reserve: 2 sites, settle floor: 1 site). Nothing else changes:
-- balances, history, entitlements, RLS and grants are preserved
-- (CREATE OR REPLACE keeps existing grants). Idempotent: re-running
-- re-creates the same definitions and the ledger insert conflicts
-- do nothing. Rollback: re-apply the previous definitions with * 2
-- (documented in the r180 report) — no data rollback needed.
begin;

CREATE OR REPLACE FUNCTION public.jevexa_credit_reserve(p_user_id uuid, p_request_id uuid, p_service text, p_estimated_tokens integer, p_extra_credits numeric DEFAULT 0, p_search_count integer DEFAULT 0, p_ttl_seconds integer DEFAULT 300)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET "TimeZone" TO 'UTC'
AS $function$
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

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text || ':' || p_request_id::text, 0));

  select balance, plan into v_balance, v_plan
  from public.user_credits
  where user_id = p_user_id
  for update;

  if not found then
    raise exception 'Credit account is not provisioned';
  end if;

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

  if v_pricing.fixed_credits is not null then
    v_reserved := round(v_pricing.fixed_credits::numeric + v_extra + (v_search_count * 6), 2);
  else
    v_reserved := greatest(
      0.25::numeric,
      public.jevexa_calc_credits(
        p_estimated_tokens,
        coalesce(v_pricing.credits_per_1000_tokens, 1)::numeric,
        v_extra + (v_search_count * 6)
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
$function$;

CREATE OR REPLACE FUNCTION public.jevexa_credit_settle(p_user_id uuid, p_request_id uuid, p_usage_tokens integer, p_extra_credits integer DEFAULT 0, p_metadata jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET "TimeZone" TO 'UTC'
AS $function$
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
  v_hold numeric := 0;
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

  -- P1: a hold swept as expired_timeout after output was produced may
  -- still settle against the (already refunded) balance, so delivered
  -- work is charged exactly once instead of becoming free. Any other
  -- release (cancel/failure) stays terminal.
  if v_reservation.status = 'reserved' then
    v_hold := v_reservation.reserved_credits;
  elsif v_reservation.status = 'released'
      and v_reservation.release_reason = 'expired_timeout' then
    v_hold := 0;
  else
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
  -- never suppress the search (search_count x 6) or generated-image (12/45)
  -- minimums verified here in SQL.
  -- Batch B (audit 16): generated-image floor is the owner-approved
  -- flat charge — Standard 12 / Quality 45 — never the +2 attachment
  -- surcharge. Quality is read from metadata; an explicit
  -- image_generation_credits must be exactly 12 or 45 and can only
  -- raise the floor. Attachment surcharge (+2 vision input) stays in
  -- v_attachment_surcharge, separate from generation.
  if coalesce(p_metadata->>'image_generation_credits', '') <> ''
     and (p_metadata->>'image_generation_credits') not in ('12', '45', '12.0', '45.0', '12.00', '45.00') then
    raise exception 'Invalid image generation credits';
  end if;
  v_extra_surcharge := greatest(
    coalesce(nullif(p_metadata->>'extra_surcharge', '')::numeric, 0),
    (v_search_count * 6)::numeric,
    case when coalesce(p_metadata->>'image_generation', '') in ('true','t','yes','on','1')
         then case when coalesce(p_metadata->>'image_quality', '') = 'quality'
                   then 45::numeric else 12::numeric end
         else 0 end,
    coalesce(nullif(p_metadata->>'image_generation_credits', '')::numeric, 0),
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

  if v_charge > v_balance + v_hold then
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
  set balance = v_balance + v_hold - v_charge,
      updated_at = pg_catalog.now()
  where user_id = p_user_id
  returning balance into v_balance;

  update public.credit_reservations
  set status = 'settled',
      charged_credits = v_charge,
      search_count = v_search_count,
      provider_usage = v_metadata,
      completed_at = pg_catalog.now(),
      settled_at = pg_catalog.now(),
      release_reason = null,
      released_at = null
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
$function$;

insert into public.applied_migrations (version, filename, notes)
values (
  '20270102000500',
  'supabase/migrations/20270102000500_search_charge_6_credits.sql',
  'Search charge #52: jevexa_credit_reserve + jevexa_credit_settle search surcharge 2 -> 6 credits/query (owner-approved 2027-01-02 r180); function bodies otherwise byte-identical to production; no prices/plan credits/Boost/balances/history changed'
)
on conflict (version) do nothing;

notify pgrst, 'reload schema';
commit;
