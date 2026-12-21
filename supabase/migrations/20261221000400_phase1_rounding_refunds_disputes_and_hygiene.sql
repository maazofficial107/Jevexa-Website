-- ==============================================================================
-- Phase 1 Follow-up Hardening Migration (CR-01, CR-02, HI-01, HI-02, HI-08,
-- HI-11, ME-01, ME-02, ME-11)
-- Version: 20261221000400
-- Requires: 20261221000300_phase1_polar_hardening_and_alerts.sql
-- Safe to run multiple times (idempotent). Non-destructive.
-- ==============================================================================
begin;
set local lock_timeout = '4s';
set local statement_timeout = '60s';

-- ------------------------------------------------------------------------------
-- 1. HI-08: Canonical service pricing baseline (matches worker.js service keys)
-- ------------------------------------------------------------------------------
insert into public.jevexa_service_pricing (
  service_key, display_name, integration_status, fixed_credits, credits_per_1000_tokens, enabled
) values
  ('ai_chat', 'AI Chat — Core (1.0x)', 'available', null, 1.00, true),
  ('ai_chat_pro', 'AI Chat — Pro (2.5x)', 'available', null, 2.50, true),
  ('ai_chat_max', 'AI Chat — Deep Reasoning Max (8.0x)', 'available', null, 8.00, true),
  ('ai_chat_ultra', 'AI Chat — Deep Reasoning Ultra (8.0x)', 'available', null, 8.00, true),
  ('content_generation', 'Content Generation', 'available', null, 1.00, true),
  ('email_outreach', 'Email & Outreach AI', 'available', null, 1.00, true),
  ('mini_crm', 'Mini CRM', 'available', null, 1.00, true),
  ('document_ocr', 'Document AI & OCR', 'available', null, 1.00, true),
  ('social_assistant', 'Social Media Assistant', 'available', null, 1.00, true),
  ('business_analytics', 'Business Analytics', 'available', null, 1.00, true),
  ('workflow_automation', 'Workflow Automation', 'available', null, 1.00, true),
  ('data_management', 'Data Management', 'available', null, 1.00, true)
on conflict (service_key) do update set
  fixed_credits = excluded.fixed_credits,
  credits_per_1000_tokens = excluded.credits_per_1000_tokens,
  integration_status = excluded.integration_status,
  enabled = excluded.enabled;

-- ------------------------------------------------------------------------------
-- 2. CR-01: Exact integer-scaled credit rounding helper (matches credit-policy.mjs)
--    Uses half-away-from-zero rounding to 0.01 credits (no floating-point drift).
-- ------------------------------------------------------------------------------
create or replace function public.jevexa_calc_credits(
  p_tokens integer,
  p_rate numeric,
  p_addons numeric default 0
)
returns numeric
language sql
immutable
set search_path = ''
as $$
  select greatest(
    0.10::numeric,
    (
      (
        (greatest(coalesce(p_tokens, 0), 0)::bigint * round(greatest(coalesce(p_rate, 1), 0) * 10)::bigint)
        + 50
      ) / 100
    )::numeric / 100.0
    + round(greatest(coalesce(p_addons, 0), 0), 2)
  )::numeric(22,2);
$$;
revoke all on function public.jevexa_calc_credits(integer, numeric, numeric) from public, anon, authenticated;
grant execute on function public.jevexa_calc_credits(integer, numeric, numeric) to service_role;

-- Update jevexa_credit_reserve to use exact integer-scaled hold calculation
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
    v_reserved := round(v_pricing.fixed_credits::numeric + v_extra + (v_search_count * 2), 2);
  else
    v_reserved := greatest(
      0.25::numeric,
      public.jevexa_calc_credits(
        p_estimated_tokens,
        coalesce(v_pricing.credits_per_1000_tokens, 1)::numeric,
        v_extra + (v_search_count * 2)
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

-- Update jevexa_credit_settle to enforce exact integer-scaled floor via jevexa_calc_credits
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

  v_min_expected := public.jevexa_calc_credits(
    v_tokens,
    coalesce(v_reservation.credits_per_1000_tokens, 1)::numeric,
    (v_search_count * 2)::numeric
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

-- ------------------------------------------------------------------------------
-- 3. CR-02, HI-01, HI-02, HI-11: Boost refund tracking, FK-safe Boost event log,
--    subscription refund attribution (preserving Boost, welcome, manual, and
--    active reservations), dispute.updated lifecycle, and fixed alert listing.
-- ------------------------------------------------------------------------------
alter table public.polar_checkouts
  add column if not exists reversed_credits numeric(22,2) not null default 0 check (reversed_credits >= 0);

alter table public.polar_boost_checkouts
  add column if not exists refunded_cents integer not null default 0 check (refunded_cents >= 0),
  add column if not exists disputed boolean not null default false,
  add column if not exists reversed_credits numeric(22,2) not null default 0 check (reversed_credits >= 0),
  add column if not exists updated_at timestamptz not null default now();

create table if not exists public.polar_boost_events (
  event_id text primary key,
  kind text not null,
  order_id uuid,
  attempt uuid not null references public.polar_boost_checkouts(attempt) on delete cascade,
  occurred timestamptz not null default now()
);
alter table public.polar_boost_events enable row level security;
revoke all on public.polar_boost_events from public, anon, authenticated;
grant select, insert on public.polar_boost_events to service_role;

create or replace function public.jevexa_polar_adjust(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
set timezone = 'UTC'
as $$
declare
  v_kind text := p->>'kind';
  v_event_id text := nullif(btrim(coalesce(p->>'event_id', '')), '');
  v_order_id uuid := nullif(p->>'order_id', '')::uuid;
  v_sub_id uuid := nullif(p->>'subscription_id', '')::uuid;
  v_uid uuid := nullif(p->>'user_id', '')::uuid;
  v_refund_cents integer := greatest(0, coalesce((p->>'refunded_amount')::integer, 0));
  v_dispute_status text := lower(btrim(coalesce(p->>'dispute_status', '')));
  v_c public.polar_checkouts;
  v_s public.polar_subscriptions;
  v_b public.polar_boost_checkouts;
  v_wallet numeric := 0;
  v_topup numeric := 0;
  v_available_monthly numeric := 0;
  v_cycle_grant numeric := 0;
  v_debits numeric := 0;
  v_consumed numeric := 0;
  v_remaining_grant numeric := 0;
  v_target_reversal numeric := 0;
  v_already_reversed numeric := 0;
  v_reverse numeric := 0;
  v_unrecovered numeric := 0;
  v_effective_refund_cents integer := 0;
  v_is_full boolean := false;
  v_ref text;
  v_alert_id uuid;
begin
  -- HI-02: Alert queue reads and alert-only enqueues never require event_id.
  if v_kind = 'list_open_alerts' then
    return pg_catalog.jsonb_build_object(
      'ok', true,
      'alerts', coalesce((
        select jsonb_agg(row_to_json(a)) from (
          select id, severity, category, event_id, user_id, subscription_id, order_id, summary, status, created_at
          from public.polar_alert_queue
          where status = 'open'
          order by created_at desc
          limit least(greatest(coalesce((p->>'limit')::integer, 50), 1), 200)
        ) a
      ), '[]'::jsonb)
    );
  end if;

  if v_kind = 'resolve_alert' then
    v_alert_id := nullif(p->>'alert_id', '')::uuid;
    if v_alert_id is null then
      return pg_catalog.jsonb_build_object('ok', false, 'error', 'missing_alert_id');
    end if;
    update public.polar_alert_queue
      set status = case when p->>'status' in ('acknowledged', 'resolved') then p->>'status' else 'resolved' end,
          resolved_at = now()
      where id = v_alert_id;
    return pg_catalog.jsonb_build_object('ok', true, 'alert_id', v_alert_id);
  end if;

  if v_kind = 'alert_only' then
    perform public.jevexa_polar_enqueue_alert(
      coalesce(p->>'severity', 'warning'),
      coalesce(p->>'category', 'polar_anomaly'),
      coalesce(p->>'summary', 'Polar billing event requires review'),
      v_event_id, v_uid, v_sub_id, v_order_id, p
    );
    return pg_catalog.jsonb_build_object('ok', true, 'alerted', true);
  end if;

  if v_event_id is null then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'missing_event_id');
  end if;

  if v_kind in ('order.refunded', 'chargeback.created', 'dispute.created', 'dispute.updated') then
    -- 1. Try matching subscription order -> polar_checkouts
    select * into v_c
    from public.polar_checkouts
    where attempt = (
      select attempt from public.polar_events where order_id = v_order_id limit 1
    )
    for update;

    if not found and v_sub_id is not null then
      select * into v_c
      from public.polar_checkouts
      where attempt = (
        select attempt from public.polar_subscriptions where subscription_id = v_sub_id limit 1
      )
      for update;
    end if;

    -- 2. HI-01: If no subscription match, look up purchase-specific Boost order
    if not found and v_order_id is not null then
      select * into v_b
      from public.polar_boost_checkouts
      where order_id = v_order_id
      for update;

      if found then
        select balance, topup_remaining into v_wallet, v_topup
        from public.user_credits
        where user_id = v_b.user_id
        for update;

        insert into public.polar_boost_events (event_id, kind, order_id, attempt, occurred)
        values (v_event_id, v_kind, v_order_id, v_b.attempt, coalesce((p->>'occurred')::timestamptz, now()))
        on conflict (event_id) do nothing;
        if not found then
          return pg_catalog.jsonb_build_object('ok', true, 'duplicate', true, 'kind', 'boost');
        end if;

        -- HI-11: dispute.updated won clears disputed flag without reversing more credits
        if v_kind = 'dispute.updated' and v_dispute_status in ('won', 'closed_won', 'dismissed') then
          update public.polar_boost_checkouts
            set disputed = false, updated_at = now()
            where attempt = v_b.attempt;
          perform public.jevexa_polar_enqueue_alert(
            'info', v_kind,
            'Boost dispute resolved (' || v_dispute_status || ') for order ' || v_order_id::text,
            v_event_id, v_b.user_id, null, v_order_id, p
          );
          return pg_catalog.jsonb_build_object('ok', true, 'kind', 'boost', 'dispute_status', v_dispute_status, 'reversed_credits', 0);
        end if;

        v_effective_refund_cents := case
          when v_kind in ('chargeback.created', 'dispute.created') then v_b.cents
          when v_kind = 'dispute.updated' and v_dispute_status in ('lost', 'accepted') then v_b.cents
          else least(v_b.cents, greatest(v_b.refunded_cents, v_refund_cents))
        end;

        if v_kind = 'order.refunded' then
          update public.polar_boost_checkouts
            set refunded_cents = greatest(refunded_cents, v_effective_refund_cents),
                updated_at = now()
            where attempt = v_b.attempt;
        elsif v_kind in ('chargeback.created', 'dispute.created') or (v_kind = 'dispute.updated' and v_dispute_status not in ('won', 'closed_won', 'dismissed')) then
          update public.polar_boost_checkouts
            set disputed = true, updated_at = now()
            where attempt = v_b.attempt;
        end if;

        v_target_reversal := case
          when v_b.cents > 0 then round(v_b.credits::numeric * (v_effective_refund_cents::numeric / v_b.cents::numeric), 2)
          else 0
        end;
        v_already_reversed := coalesce(v_b.reversed_credits, 0);
        v_reverse := least(
          greatest(0, coalesce(v_topup, 0)),
          greatest(0, coalesce(v_wallet, 0)),
          greatest(0, v_target_reversal - v_already_reversed)
        );
        v_unrecovered := greatest(0, (v_target_reversal - v_already_reversed) - v_reverse);

        if v_reverse > 0 then
          v_ref := 'polar:boost_refund:' || v_order_id::text || ':' || v_event_id;
          insert into public.credit_transactions (user_id, amount, type, description, reference, metadata)
          values (
            v_b.user_id, -v_reverse, 'refund',
            'Boost pack refund credit reversal (' || initcap(v_b.pack) || ' Boost)',
            v_ref,
            pg_catalog.jsonb_build_object(
              'event_id', v_event_id,
              'order_id', v_order_id,
              'pack', v_b.pack,
              'refunded_cents', v_effective_refund_cents,
              'unrecovered_credits', v_unrecovered
            )
          );
          update public.user_credits
            set balance = balance - v_reverse,
                topup_remaining = greatest(0, topup_remaining - v_reverse),
                updated_at = now()
            where user_id = v_b.user_id;
          update public.polar_boost_checkouts
            set reversed_credits = reversed_credits + v_reverse,
                updated_at = now()
            where attempt = v_b.attempt;
        end if;

        perform public.jevexa_polar_enqueue_alert(
          case when v_unrecovered > 0 or v_kind <> 'order.refunded' then 'critical' else 'warning' end,
          v_kind,
          'Boost ' || v_kind || ' reconciled for order ' || v_order_id::text
            || ' (reversed=' || v_reverse || ', unrecovered=' || v_unrecovered || ')',
          v_event_id, v_b.user_id, null, v_order_id,
          p || pg_catalog.jsonb_build_object('reversed_credits', v_reverse, 'unrecovered_credits', v_unrecovered, 'partial_consumption', v_unrecovered > 0)
        );

        return pg_catalog.jsonb_build_object(
          'ok', true,
          'kind', 'boost',
          'reversed_credits', v_reverse,
          'unrecovered_credits', v_unrecovered,
          'partial_consumption', v_unrecovered > 0
        );
      end if;
    end if;

    -- 3. Unmatched order -> queue critical alert
    if v_c.attempt is null then
      perform public.jevexa_polar_enqueue_alert(
        'critical', v_kind,
        'Unmatched ' || v_kind || ' event for order ' || coalesce(v_order_id::text, 'unknown'),
        v_event_id, v_uid, v_sub_id, v_order_id, p
      );
      return pg_catalog.jsonb_build_object('ok', true, 'alerted', true, 'unmatched', true);
    end if;

    -- Lock wallet before subscription to prevent deadlocks
    select balance, topup_remaining into v_wallet, v_topup
    from public.user_credits
    where user_id = v_c.user_id
    for update;
    select * into v_s from public.polar_subscriptions where attempt = v_c.attempt for update;

    insert into public.polar_events (event_id, kind, order_id, attempt, occurred)
    values (v_event_id, v_kind, null, v_c.attempt, coalesce((p->>'occurred')::timestamptz, now()))
    on conflict (event_id) do nothing;
    if not found then
      return pg_catalog.jsonb_build_object('ok', true, 'duplicate', true, 'kind', 'subscription');
    end if;

    -- HI-11: dispute.updated won/dismissed reinstates active access only if not refunded and period still active
    if v_kind = 'dispute.updated' and v_dispute_status in ('won', 'closed_won', 'dismissed') then
      update public.polar_checkouts
        set disputed = false, updated_at = now()
        where attempt = v_c.attempt;
      if v_s.subscription_id is not null and v_c.refunded_cents < v_c.cents and v_s.paid_end > now() then
        update public.polar_subscriptions
          set revoked = false,
              status = 'active',
              status_at = now(),
              next_reset = coalesce(next_reset, v_s.paid_start)
          where subscription_id = v_s.subscription_id;
        update public.user_credits
          set plan = v_c.plan,
              monthly_allowance = v_c.monthly_credits,
              updated_at = now()
          where user_id = v_c.user_id;
        if to_regclass('public.profiles') is not null then
          update public.profiles set plan = v_c.plan where id = v_c.user_id;
        end if;
      end if;
      perform public.jevexa_polar_enqueue_alert(
        'info', v_kind,
        'Subscription dispute resolved (' || v_dispute_status || ') for user ' || v_c.user_id::text,
        v_event_id, v_c.user_id, v_s.subscription_id, v_order_id, p
      );
      return pg_catalog.jsonb_build_object('ok', true, 'kind', 'subscription', 'dispute_status', v_dispute_status, 'reinstated', v_c.refunded_cents < v_c.cents and v_s.paid_end > now());
    end if;

    v_effective_refund_cents := case
      when v_kind in ('chargeback.created', 'dispute.created') then v_c.cents
      when v_kind = 'dispute.updated' and v_dispute_status in ('lost', 'accepted') then v_c.cents
      else least(v_c.cents, greatest(v_c.refunded_cents, v_refund_cents))
    end;
    v_is_full := v_kind in ('chargeback.created', 'dispute.created')
      or (v_kind = 'dispute.updated' and v_dispute_status in ('lost', 'accepted'))
      or v_effective_refund_cents >= v_c.cents;

    if v_kind = 'order.refunded' then
      update public.polar_checkouts
        set refunded_cents = greatest(refunded_cents, v_effective_refund_cents),
            updated_at = now()
        where attempt = v_c.attempt;
    else
      update public.polar_checkouts
        set disputed = true,
            updated_at = now()
        where attempt = v_c.attempt;
    end if;

    -- CR-02: Attribute refund reversal strictly to remaining unused credits
    -- from this subscription's active cycle grant. Never drain Boost packs
    -- (topup_remaining), welcome credits, manual adjustments, or active holds.
    if v_s.cycle_start is not null then
      select amount into v_cycle_grant
      from public.credit_transactions
      where user_id = v_c.user_id
        and reference = 'polar:grant:' || v_s.subscription_id || ':' || extract(epoch from v_s.cycle_start);

      v_cycle_grant := coalesce(v_cycle_grant, 0);

      select coalesce(sum(-amount), 0) into v_debits
      from public.credit_transactions
      where user_id = v_c.user_id
        and amount < 0
        and type is distinct from 'polar_expiry'
        and type is distinct from 'refund';

      v_consumed := greatest(0, v_debits - coalesce(v_s.prior_debits, 0));
      v_remaining_grant := greatest(0, v_cycle_grant - v_consumed);
      v_already_reversed := coalesce(v_c.reversed_credits, 0);
      v_available_monthly := greatest(0, coalesce(v_wallet, 0) - coalesce(v_topup, 0));

      v_target_reversal := case
        when v_is_full then v_remaining_grant
        when v_c.cents > 0 then least(v_remaining_grant, round(v_cycle_grant * (v_effective_refund_cents::numeric / v_c.cents::numeric), 2))
        else 0
      end;

      v_reverse := least(v_available_monthly, greatest(0, v_target_reversal - v_already_reversed));
      v_unrecovered := greatest(0, (v_target_reversal - v_already_reversed) - v_reverse);
    end if;

    if v_is_full and v_s.subscription_id is not null then
      update public.polar_subscriptions
        set revoked = true,
            status = case when v_kind = 'order.refunded' then 'refunded' else 'disputed' end,
            status_at = now(),
            next_reset = null
        where subscription_id = v_s.subscription_id;
    end if;

    v_ref := 'polar:' || case when v_kind = 'order.refunded' then 'refund:' else 'dispute:' end
      || coalesce(v_order_id::text, v_c.attempt::text) || ':' || v_event_id;

    if v_reverse > 0 then
      insert into public.credit_transactions (user_id, amount, type, description, reference, metadata)
      values (
        v_c.user_id, -v_reverse, 'refund',
        case when v_kind = 'order.refunded' then 'Polar refund credit reversal' else 'Polar chargeback credit reversal' end,
        v_ref,
        pg_catalog.jsonb_build_object(
          'event_id', v_event_id,
          'refunded_cents', v_effective_refund_cents,
          'full_reversal', v_is_full,
          'cycle_grant', v_cycle_grant,
          'cycle_consumed', v_consumed,
          'unrecovered_credits', v_unrecovered
        )
      );
      update public.polar_checkouts
        set reversed_credits = reversed_credits + v_reverse,
            updated_at = now()
        where attempt = v_c.attempt;
    end if;

    if v_is_full then
      update public.user_credits
        set balance = balance - v_reverse,
            plan = 'free',
            monthly_allowance = 0,
            updated_at = now()
        where user_id = v_c.user_id;
      if to_regclass('public.profiles') is not null then
        update public.profiles set plan = 'free' where id = v_c.user_id;
      end if;
    elsif v_reverse > 0 then
      update public.user_credits
        set balance = balance - v_reverse,
            updated_at = now()
        where user_id = v_c.user_id;
    end if;

    perform public.jevexa_polar_enqueue_alert(
      case when v_kind = 'order.refunded' and v_unrecovered = 0 then 'warning' else 'critical' end,
      v_kind,
      'Polar ' || v_kind || ' processed for user ' || v_c.user_id::text
        || ' (' || v_effective_refund_cents || ' cents, reversed=' || v_reverse || ', unrecovered=' || v_unrecovered || ')',
      v_event_id, v_c.user_id, v_s.subscription_id, v_order_id,
      p || pg_catalog.jsonb_build_object('reversed_credits', v_reverse, 'unrecovered_credits', v_unrecovered, 'full_reversal', v_is_full)
    );

    return pg_catalog.jsonb_build_object(
      'ok', true,
      'kind', 'subscription',
      'reversed_credits', v_reverse,
      'unrecovered_credits', v_unrecovered,
      'full_reversal', v_is_full
    );
  end if;

  return pg_catalog.jsonb_build_object('ok', false, 'error', 'unknown_kind');
end;
$$;
revoke all on function public.jevexa_polar_adjust(jsonb) from public, anon, authenticated;
grant execute on function public.jevexa_polar_adjust(jsonb) to service_role;

-- ------------------------------------------------------------------------------
-- 4. ME-01: Atomic welcome wallet + ledger provisioning RPC
-- ------------------------------------------------------------------------------
create or replace function public.jevexa_provision_welcome_wallet(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.user_credits%rowtype;
  v_created boolean := false;
begin
  if p_user_id is null then
    raise exception 'User ID is required';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('welcome:' || p_user_id::text, 0));

  select * into v_row from public.user_credits where user_id = p_user_id for update;
  if not found then
    insert into public.user_credits (user_id, balance, monthly_allowance, plan, updated_at)
    values (p_user_id, 100, 0, 'free', pg_catalog.now())
    on conflict (user_id) do nothing
    returning * into v_row;

    if found then
      v_created := true;
      insert into public.credit_transactions (user_id, amount, description, type, reference)
      values (p_user_id, 100, 'Welcome credits', 'welcome', 'signup:' || p_user_id::text)
      on conflict do nothing;
    else
      select * into v_row from public.user_credits where user_id = p_user_id;
    end if;
  end if;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'provisioned', v_created,
    'balance', v_row.balance,
    'monthly_allowance', v_row.monthly_allowance,
    'plan', v_row.plan
  );
end;
$$;
revoke all on function public.jevexa_provision_welcome_wallet(uuid) from public, anon, authenticated;
grant execute on function public.jevexa_provision_welcome_wallet(uuid) to service_role;

-- ------------------------------------------------------------------------------
-- 5. ME-02: Concurrency-safe storage accounting trigger on public.user_files
-- ------------------------------------------------------------------------------
create or replace function public.jevexa_enforce_user_files_quota()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_plan text := 'free';
  v_max_files integer;
  v_max_bytes bigint;
  v_count integer;
  v_bytes bigint;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('user_files:' || new.user_id::text, 0));
  select coalesce(lower(plan), 'free') into v_plan from public.user_credits where user_id = new.user_id;
  v_max_files := case v_plan
    when 'ultra' then 10000
    when 'max' then 3000 when 'business' then 3000
    when 'pro' then 1000
    when 'lite' then 250 when 'starter' then 250
    else 50
  end;
  v_max_bytes := case v_plan
    when 'ultra' then 5368709120
    when 'max' then 2147483648 when 'business' then 2147483648
    when 'pro' then 524288000
    when 'lite' then 104857600 when 'starter' then 104857600
    else 26214400
  end;

  select count(*), coalesce(sum(size_bytes), 0)
    into v_count, v_bytes
    from public.user_files
    where user_id = new.user_id
      and r2_delete_status <> 'deleted';

  if (v_count + 1) > v_max_files then
    raise exception 'storage_file_count_exceeded';
  end if;
  if (v_bytes + greatest(coalesce(new.size_bytes, 0), 0)) > v_max_bytes then
    raise exception 'storage_quota_exceeded';
  end if;
  return new;
end;
$$;
revoke all on function public.jevexa_enforce_user_files_quota() from public, anon, authenticated;

drop trigger if exists trg_user_files_enforce_quota on public.user_files;
create trigger trg_user_files_enforce_quota
  before insert on public.user_files
  for each row execute function public.jevexa_enforce_user_files_quota();

-- ------------------------------------------------------------------------------
-- 6. ME-11: Safe non-destructive historical integrity check for composite FKs
-- ------------------------------------------------------------------------------
create or replace function public.jevexa_check_workspace_fk_integrity()
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'orphan_crm_activities', (
      select count(*) from public.crm_activities a
      where a.lead_id is not null
        and not exists (
          select 1 from public.crm_leads l
          where l.id = a.lead_id and l.user_id = a.user_id
        )
    ),
    'orphan_outreach_sequences', (
      select count(*) from public.outreach_sequences s
      where s.lead_id is not null
        and not exists (
          select 1 from public.crm_leads l
          where l.id = s.lead_id and l.user_id = s.user_id
        )
    )
  );
$$;
revoke all on function public.jevexa_check_workspace_fk_integrity() from public, anon, authenticated;
grant execute on function public.jevexa_check_workspace_fk_integrity() to service_role;

insert into public.applied_migrations (version, filename, notes)
values (
  '20261221000400',
  'supabase/migrations/20261221000400_phase1_rounding_refunds_disputes_and_hygiene.sql',
  'Exact decimal rounding, subscription/boost refund attribution, dispute lifecycle, alert listing fix, atomic welcome wallet, storage quota trigger, pricing baseline'
)
on conflict (version) do nothing;

notify pgrst, 'reload schema';
commit;
