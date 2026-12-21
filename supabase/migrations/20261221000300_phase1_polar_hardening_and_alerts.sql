-- ==============================================================================
-- Phase 1 Polar Hardening, Alert Queue & Distributed Rate Limits Migration
-- Version: 20261221000300
-- Requires: 20261221000200_phase1_atomic_credits_and_quotas.sql,
--           polar_billing.sql, boost_credits.sql
-- Safe to run multiple times (idempotent).
-- ==============================================================================
begin;
set local lock_timeout = '4s';
set local statement_timeout = '60s';

-- 1. Operator Alert Queue for Polar payment anomalies, refunds, chargebacks, failures
create table if not exists public.polar_alert_queue (
  id uuid primary key default gen_random_uuid(),
  severity text not null check (severity in ('info', 'warning', 'critical')),
  category text not null check (char_length(category) between 1 and 80),
  event_id text,
  user_id uuid references auth.users(id) on delete set null,
  subscription_id uuid,
  order_id uuid,
  summary text not null check (char_length(summary) between 1 and 400),
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'open' check (status in ('open', 'acknowledged', 'resolved')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);

create unique index if not exists polar_alert_queue_dedup_idx
  on public.polar_alert_queue (category, event_id)
  where event_id is not null;

create index if not exists polar_alert_queue_open_idx
  on public.polar_alert_queue (status, created_at desc);

alter table public.polar_alert_queue enable row level security;
revoke all on public.polar_alert_queue from public, anon, authenticated;
grant select, insert, update on public.polar_alert_queue to service_role;

-- 2. Extend polar_checkouts to track refunds/chargebacks/plan changes
alter table public.polar_checkouts
  add column if not exists refunded_cents integer not null default 0 check (refunded_cents >= 0),
  add column if not exists disputed boolean not null default false,
  add column if not exists updated_at timestamptz not null default now();

-- 3. Operator alert RPC helper (idempotent per category+event_id)
create or replace function public.jevexa_polar_enqueue_alert(
  p_severity text,
  p_category text,
  p_summary text,
  p_event_id text default null,
  p_user_id uuid default null,
  p_subscription_id uuid default null,
  p_order_id uuid default null,
  p_payload jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  insert into public.polar_alert_queue (
    severity, category, event_id, user_id, subscription_id, order_id, summary, payload
  ) values (
    case when p_severity in ('info', 'warning', 'critical') then p_severity else 'warning' end,
    left(coalesce(nullif(btrim(p_category), ''), 'polar_event'), 80),
    nullif(btrim(coalesce(p_event_id, '')), ''),
    p_user_id,
    p_subscription_id,
    p_order_id,
    left(coalesce(nullif(btrim(p_summary), ''), 'Polar billing alert'), 400),
    coalesce(p_payload, '{}'::jsonb)
  )
  on conflict (category, event_id) where event_id is not null do nothing
  returning id into v_id;

  return pg_catalog.jsonb_build_object('ok', true, 'id', v_id, 'duplicate', v_id is null);
end;
$$;
revoke all on function public.jevexa_polar_enqueue_alert(text, text, text, text, uuid, uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.jevexa_polar_enqueue_alert(text, text, text, text, uuid, uuid, uuid, jsonb) to service_role;

-- 4. Refund / chargeback / dispute / portal-plan-sync handling via jevexa_polar_adjust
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
  v_c public.polar_checkouts;
  v_s public.polar_subscriptions;
  v_wallet numeric;
  v_granted numeric := 0;
  v_reverse numeric := 0;
  v_ref text;
begin
  if v_kind = 'list_open_alerts' then
    return pg_catalog.jsonb_build_object(
      'ok', true,
      'alerts', coalesce((
        select jsonb_agg(row_to_json(a)) from (
          select id, severity, category, event_id, user_id, subscription_id, order_id, summary, status, created_at
          from public.polar_alert_queue
          where status = 'open'
          order by created_at desc
          limit 50
        ) a
      ), '[]'::jsonb)
    );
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

  if v_kind in ('order.refunded', 'chargeback.created', 'dispute.created') then
    -- Resolve order -> subscription -> checkout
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

    if not found then
      perform public.jevexa_polar_enqueue_alert(
        'critical', v_kind,
        'Unmatched ' || v_kind || ' event for order ' || coalesce(v_order_id::text, 'unknown'),
        v_event_id, v_uid, v_sub_id, v_order_id, p
      );
      return pg_catalog.jsonb_build_object('ok', true, 'alerted', true, 'unmatched', true);
    end if;

    -- Lock wallet before subscription to prevent deadlocks
    select balance into v_wallet from public.user_credits where user_id = v_c.user_id for update;
    select * into v_s from public.polar_subscriptions where attempt = v_c.attempt for update;

    -- Record event idempotently
    insert into public.polar_events (event_id, kind, order_id, attempt, occurred)
    values (v_event_id, v_kind, null, v_c.attempt, coalesce((p->>'occurred')::timestamptz, now()))
    on conflict (event_id) do nothing;
    if not found then
      return pg_catalog.jsonb_build_object('ok', true, 'duplicate', true);
    end if;

    if v_kind = 'order.refunded' then
      update public.polar_checkouts
        set refunded_cents = greatest(refunded_cents, v_refund_cents),
            updated_at = now()
        where attempt = v_c.attempt;
    else
      update public.polar_checkouts
        set disputed = true,
            updated_at = now()
        where attempt = v_c.attempt;
    end if;

    -- Full refund or chargeback revokes active access and reverses remaining subscription grant
    if v_kind in ('chargeback.created', 'dispute.created') or v_refund_cents >= v_c.cents then
      if v_s.subscription_id is not null then
        update public.polar_subscriptions
          set revoked = true,
              status = case when v_kind = 'order.refunded' then 'refunded' else 'disputed' end,
              status_at = now(),
              next_reset = null
          where subscription_id = v_s.subscription_id;
      end if;

      v_ref := 'polar:' || case when v_kind = 'order.refunded' then 'refund:' else 'dispute:' end
        || coalesce(v_order_id::text, v_c.attempt::text);

      if not exists (
        select 1 from public.credit_transactions where user_id = v_c.user_id and reference = v_ref
      ) then
        v_granted := coalesce(v_c.monthly_credits, 0);
        v_reverse := least(coalesce(v_wallet, 0), v_granted);
        if v_reverse > 0 then
          insert into public.credit_transactions (user_id, amount, type, description, reference, metadata)
          values (
            v_c.user_id, -v_reverse, 'refund',
            case when v_kind = 'order.refunded' then 'Polar refund credit reversal' else 'Polar chargeback credit reversal' end,
            v_ref,
            pg_catalog.jsonb_build_object('event_id', v_event_id, 'refunded_cents', v_refund_cents)
          );
          update public.user_credits
            set balance = balance - v_reverse,
                plan = 'free',
                monthly_allowance = 0,
                updated_at = now()
            where user_id = v_c.user_id;
        else
          update public.user_credits
            set plan = 'free',
                monthly_allowance = 0,
                updated_at = now()
            where user_id = v_c.user_id;
        end if;
        if to_regclass('public.profiles') is not null then
          update public.profiles set plan = 'free' where id = v_c.user_id;
        end if;
      end if;
    end if;

    perform public.jevexa_polar_enqueue_alert(
      case when v_kind = 'order.refunded' then 'warning' else 'critical' end,
      v_kind,
      'Polar ' || v_kind || ' processed for user ' || v_c.user_id::text || ' (' || v_refund_cents || ' cents)',
      v_event_id, v_c.user_id, v_s.subscription_id, v_order_id, p
    );

    return pg_catalog.jsonb_build_object('ok', true, 'reversed_credits', v_reverse);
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

  if v_kind = 'list_open_alerts' then
    return pg_catalog.jsonb_build_object(
      'ok', true,
      'alerts', coalesce((
        select jsonb_agg(row_to_json(a)) from (
          select id, severity, category, event_id, user_id, subscription_id, order_id, summary, status, created_at
          from public.polar_alert_queue
          where status = 'open'
          order by created_at desc
          limit 50
        ) a
      ), '[]'::jsonb)
    );
  end if;

  return pg_catalog.jsonb_build_object('ok', false, 'error', 'unknown_kind');
end;
$$;
revoke all on function public.jevexa_polar_adjust(jsonb) from public, anon, authenticated;
grant execute on function public.jevexa_polar_adjust(jsonb) to service_role;

-- 5. Distributed rate limiting (replaces memory-only per-isolate Maps across Cloudflare edge)
create table if not exists public.jevexa_rate_limits (
  bucket_key text primary key check (char_length(bucket_key) between 1 and 180),
  window_start timestamptz not null default now(),
  hit_count integer not null default 1 check (hit_count >= 0),
  expires_at timestamptz not null default (now() + interval '1 hour')
);

create index if not exists jevexa_rate_limits_expiry_idx
  on public.jevexa_rate_limits (expires_at);

alter table public.jevexa_rate_limits enable row level security;
revoke all on public.jevexa_rate_limits from public, anon, authenticated;
grant select, insert, update, delete on public.jevexa_rate_limits to service_role;

create or replace function public.jevexa_rate_limit_check(
  p_key text,
  p_window_seconds integer,
  p_max_hits integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := pg_catalog.now();
  v_window interval := make_interval(secs => least(greatest(coalesce(p_window_seconds, 60), 1), 86400));
  v_max integer := least(greatest(coalesce(p_max_hits, 10), 1), 10000);
  v_row public.jevexa_rate_limits%rowtype;
begin
  if p_key is null or char_length(btrim(p_key)) = 0 or char_length(p_key) > 180 then
    raise exception 'Invalid rate limit key';
  end if;

  insert into public.jevexa_rate_limits (bucket_key, window_start, hit_count, expires_at)
  values (p_key, v_now, 1, v_now + v_window)
  on conflict (bucket_key) do update set
    window_start = case when public.jevexa_rate_limits.expires_at <= v_now then v_now else public.jevexa_rate_limits.window_start end,
    hit_count = case when public.jevexa_rate_limits.expires_at <= v_now then 1 else public.jevexa_rate_limits.hit_count + 1 end,
    expires_at = case when public.jevexa_rate_limits.expires_at <= v_now then v_now + v_window else public.jevexa_rate_limits.expires_at end
  returning * into v_row;

  if v_row.hit_count > v_max then
    return pg_catalog.jsonb_build_object(
      'allowed', false,
      'count', v_row.hit_count,
      'limit', v_max,
      'retry_after', greatest(1, ceil(extract(epoch from (v_row.expires_at - v_now)))::integer)
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'allowed', true,
    'count', v_row.hit_count,
    'limit', v_max,
    'remaining', greatest(0, v_max - v_row.hit_count)
  );
end;
$$;
revoke all on function public.jevexa_rate_limit_check(text, integer, integer) from public, anon, authenticated;
grant execute on function public.jevexa_rate_limit_check(text, integer, integer) to service_role;

create or replace function public.jevexa_rate_limits_prune()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare v_deleted integer := 0;
begin
  delete from public.jevexa_rate_limits where expires_at <= pg_catalog.now();
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;
revoke all on function public.jevexa_rate_limits_prune() from public, anon, authenticated;
grant execute on function public.jevexa_rate_limits_prune() to service_role;

insert into public.applied_migrations (version, filename, notes)
values ('20261221000300', 'supabase/migrations/20261221000300_phase1_polar_hardening_and_alerts.sql', 'Polar alert queue, refund/chargeback reversals, and distributed edge rate limiting')
on conflict (version) do nothing;

notify pgrst, 'reload schema';
commit;
