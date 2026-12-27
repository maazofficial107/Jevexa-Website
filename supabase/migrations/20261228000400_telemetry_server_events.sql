-- 2026-12-28: Batch D telemetry allowlist (migration #34, Phases 13-15).
-- NOT applied by the authoring batch; coordinator/owner applies after a
-- verified backup, after #33 (20261228000300). Worker code is compatible
-- before and after: until this is applied, server-only telemetry events
-- recorded via the Supabase fallback RPC are rejected as 'invalid_event'
-- (the D1 path already counts them; recording is best-effort and never
-- blocks signup or payment). No prices, credits, tiers, multipliers or
-- allowances change. Image flag untouched (OFF).
--
-- Why: telemetry.mjs TELEMETRY_SERVER_ONLY_EVENTS
-- (signup_completed / upgrade_completed / purchase_completed) are emitted
-- only by Worker server paths that verified the underlying fact (welcome
-- wallet provisioned; signed Polar order paid) and the public ingest
-- endpoint rejects them from browsers (403). The Supabase table check
-- constraint and jevexa_telemetry_record allowlist from
-- first_party_telemetry.sql (#15) predate those events, so the Supabase
-- fallback silently dropped them. This migration extends both allowlists
-- and adds the matching totals/funnel steps to jevexa_telemetry_summary
-- (keys the Worker admin summary already merges: signupsCompleted,
-- upgradesCompleted, purchasesCompleted, checkoutReturned).
--
-- Deliberately NOT added: guest_try / first_success. No Worker/client
-- emitter or agreed event definition exists for them yet, so widening the
-- allowlist now would record nothing and only invite client-spoofed rows.
-- They stay blocked until a privacy-safe, rate-limited emitter is designed
-- and approved; then a forward migration can add them.
--
-- Privacy: unchanged. Aggregate daily counts only; server events carry
-- plan/cycle/pack/outcome only, no PII and no session hash.
-- Idempotent: safe to re-run (constraint dropped/re-added by lookup,
-- functions create-or-replace, ledger insert on-conflict-do-nothing).
begin;
set local lock_timeout = '4s';
set local statement_timeout = '60s';

do $$
begin
  if pg_catalog.to_regclass('public.applied_migrations') is null then
    raise exception 'applied_migrations missing: apply the ledger migration first';
  end if;
  if not exists (select 1 from public.applied_migrations
                  where version = '20261228000300') then
    raise exception 'Prerequisite 20261228000300 (security hardening) not applied';
  end if;
  if pg_catalog.to_regclass('public.site_telemetry_daily') is null
     or pg_catalog.to_regprocedure('public.jevexa_telemetry_record(jsonb)') is null
     or pg_catalog.to_regprocedure('public.jevexa_telemetry_summary(integer)') is null then
    raise exception 'Telemetry objects missing: apply first_party_telemetry.sql (#15) first';
  end if;
end $$;

-- Replace the event_type check constraint (its auto-generated name may
-- differ, so look it up) with the extended allowlist.
do $$
declare
  v_con record;
begin
  for v_con in
    select conname
    from pg_catalog.pg_constraint
    where conrelid = 'public.site_telemetry_daily'::regclass
      and contype = 'c'
      and pg_catalog.pg_get_constraintdef(oid) like '%event_type%'
  loop
    execute format('alter table public.site_telemetry_daily drop constraint %I', v_con.conname);
  end loop;
end $$;

alter table public.site_telemetry_daily
  add constraint site_telemetry_daily_event_type_check
  check (event_type in (
    'page_view',
    'route_impression',
    'pricing_view',
    'checkout_view',
    'checkout_plan_selected',
    'checkout_pack_selected',
    'checkout_pack_removed',
    'checkout_submit',
    'checkout_redirect',
    'checkout_returned',
    'signup_completed',
    'upgrade_completed',
    'purchase_completed'
  ));

create or replace function public.jevexa_telemetry_record(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
set timezone = 'UTC'
as $$
declare
  v_day date := coalesce(nullif(p->>'day', '')::date, current_date);
  v_event text := coalesce(p->>'event', '');
  v_path text := left(coalesce(nullif(p->>'path', ''), '/'), 120);
  v_plan text := coalesce(p->>'plan', '');
  v_cycle text := coalesce(p->>'cycle', '');
  v_pack text := coalesce(p->>'pack', '');
  v_outcome text := coalesce(p->>'outcome', '');
  v_referrer text := left(coalesce(nullif(p->>'referrer_host', ''), 'direct'), 100);
  v_device text := coalesce(nullif(p->>'device_class', ''), 'unknown');
  v_hash text := nullif(p->>'session_hash', '');
  v_is_unique integer := 0;
  v_scope text;
begin
  if v_event not in (
    'page_view',
    'route_impression',
    'pricing_view',
    'checkout_view',
    'checkout_plan_selected',
    'checkout_pack_selected',
    'checkout_pack_removed',
    'checkout_submit',
    'checkout_redirect',
    'checkout_returned',
    'signup_completed',
    'upgrade_completed',
    'purchase_completed'
  ) then
    return jsonb_build_object('ok', false, 'error', 'invalid_event');
  end if;

  if v_day < (current_date - 1) or v_day > (current_date + 1) then
    v_day := current_date;
  end if;

  if v_device not in ('desktop', 'mobile', 'tablet', 'unknown') then
    v_device := 'unknown';
  end if;

  if v_hash is not null and v_hash ~ '^[0-9a-f]{32}$' then
    v_scope := left(v_event || ':' || v_path, 140);
    insert into public.site_telemetry_daily_sessions(day, session_hash, scope)
      values (v_day, v_hash, v_scope)
      on conflict do nothing;
    if found then
      v_is_unique := 1;
    end if;

    insert into public.site_telemetry_daily_sessions(day, session_hash, scope)
      values (v_day, v_hash, 'site')
      on conflict do nothing;
  end if;

  insert into public.site_telemetry_daily(
    day, event_type, path, plan, cycle, pack, outcome,
    referrer_host, device_class, hit_count, unique_sessions, updated_at
  )
  values (
    v_day, v_event, v_path, v_plan, v_cycle, v_pack, v_outcome,
    v_referrer, v_device, 1, v_is_unique, now()
  )
  on conflict (day, event_type, path, plan, cycle, pack, outcome, referrer_host, device_class)
  do update set
    hit_count = public.site_telemetry_daily.hit_count + 1,
    unique_sessions = public.site_telemetry_daily.unique_sessions + v_is_unique,
    updated_at = now();

  return jsonb_build_object('ok', true, 'unique', v_is_unique = 1);
end;
$$;

create or replace function public.jevexa_telemetry_summary(p_days integer default 30)
returns jsonb
language plpgsql
security definer
set search_path = ''
set timezone = 'UTC'
as $$
declare
  v_days integer := least(greatest(coalesce(p_days, 30), 1), 90);
  v_since date := current_date - (v_days - 1);
  v_totals jsonb;
  v_top_paths jsonb;
  v_funnel jsonb;
  v_referrers jsonb;
  v_devices jsonb;
begin
  perform public.jevexa_telemetry_prune(2);

  select jsonb_build_object(
    'pageViews', coalesce(sum(hit_count) filter (where event_type = 'page_view'), 0),
    'routeImpressions', coalesce(sum(hit_count) filter (where event_type = 'route_impression'), 0),
    'pricingViews', coalesce(sum(hit_count) filter (where event_type = 'pricing_view'), 0),
    'checkoutViews', coalesce(sum(hit_count) filter (where event_type = 'checkout_view'), 0),
    'checkoutPlanSelections', coalesce(sum(hit_count) filter (where event_type = 'checkout_plan_selected'), 0),
    'checkoutPackSelections', coalesce(sum(hit_count) filter (where event_type = 'checkout_pack_selected'), 0),
    'checkoutPackRemovals', coalesce(sum(hit_count) filter (where event_type = 'checkout_pack_removed'), 0),
    'checkoutSubmits', coalesce(sum(hit_count) filter (where event_type = 'checkout_submit'), 0),
    'checkoutRedirects', coalesce(sum(hit_count) filter (where event_type = 'checkout_redirect'), 0),
    'checkoutReturned', coalesce(sum(hit_count) filter (where event_type = 'checkout_returned'), 0),
    'signupsCompleted', coalesce(sum(hit_count) filter (where event_type = 'signup_completed'), 0),
    'upgradesCompleted', coalesce(sum(hit_count) filter (where event_type = 'upgrade_completed'), 0),
    'purchasesCompleted', coalesce(sum(hit_count) filter (where event_type = 'purchase_completed'), 0),
    'checkoutReturnedSuccess', coalesce(sum(hit_count) filter (where event_type = 'checkout_returned' and outcome = 'success'), 0),
    'checkoutReturnedCancelled', coalesce(sum(hit_count) filter (where event_type = 'checkout_returned' and outcome = 'cancelled'), 0),
    'uniqueDailySessions', coalesce((
      select count(*) from public.site_telemetry_daily_sessions
      where scope = 'site' and day >= greatest(v_since, current_date - 2)
    ), 0),
    'uniqueSessionsRetentionDays', 2
  )
  into v_totals
  from public.site_telemetry_daily
  where day >= v_since;

  select coalesce(jsonb_agg(row_data), '[]'::jsonb)
  into v_top_paths
  from (
    select jsonb_build_object(
      'path', path,
      'pageViews', coalesce(sum(hit_count) filter (where event_type = 'page_view'), 0),
      'routeImpressions', coalesce(sum(hit_count) filter (where event_type = 'route_impression'), 0),
      'uniqueSessions', coalesce(sum(unique_sessions) filter (where event_type = 'page_view'), 0)
    ) as row_data
    from public.site_telemetry_daily
    where day >= v_since and event_type in ('page_view', 'route_impression')
    group by path
    order by coalesce(sum(hit_count) filter (where event_type = 'route_impression'), 0)
      + coalesce(sum(hit_count) filter (where event_type = 'page_view'), 0) desc
    limit 15
  ) t;

  select coalesce(jsonb_agg(row_data), '[]'::jsonb)
  into v_funnel
  from (
    select jsonb_build_object(
      'step', case when event_type = 'checkout_returned' and outcome <> '' then event_type || ':' || outcome else event_type end,
      'count', sum(hit_count)
    ) as row_data
    from public.site_telemetry_daily
    where day >= v_since and event_type in (
      'pricing_view', 'checkout_view', 'checkout_plan_selected',
      'checkout_pack_selected', 'checkout_pack_removed',
      'checkout_submit', 'checkout_redirect', 'checkout_returned',
      'signup_completed', 'upgrade_completed', 'purchase_completed'
    )
    group by event_type, outcome
    order by sum(hit_count) desc
  ) f;

  select coalesce(jsonb_agg(row_data), '[]'::jsonb)
  into v_referrers
  from (
    select jsonb_build_object('host', referrer_host, 'count', sum(hit_count)) as row_data
    from public.site_telemetry_daily
    where day >= v_since and event_type = 'page_view'
    group by referrer_host
    order by sum(hit_count) desc
    limit 10
  ) r;

  select coalesce(jsonb_agg(row_data), '[]'::jsonb)
  into v_devices
  from (
    select jsonb_build_object('device', device_class, 'count', sum(hit_count)) as row_data
    from public.site_telemetry_daily
    where day >= v_since and event_type = 'page_view'
    group by device_class
    order by sum(hit_count) desc
  ) d;

  return jsonb_build_object(
    'windowDays', v_days,
    'since', v_since,
    'totals', v_totals,
    'topPaths', v_top_paths,
    'funnel', v_funnel,
    'topReferrers', v_referrers,
    'devices', v_devices,
    'demographics', jsonb_build_object(
      'collected', false,
      'inferred', false,
      'note', 'First-party telemetry does not collect or infer exact age, gender, or personal identity from anonymous traffic.'
    )
  );
end;
$$;

revoke all on function public.jevexa_telemetry_record(jsonb) from public, anon, authenticated;
revoke all on function public.jevexa_telemetry_summary(integer) from public, anon, authenticated;
grant execute on function public.jevexa_telemetry_record(jsonb) to service_role;
grant execute on function public.jevexa_telemetry_summary(integer) to service_role;

insert into public.applied_migrations (version, filename, notes)
values (
  '20261228000400',
  'supabase/migrations/20261228000400_telemetry_server_events.sql',
  'Batch D telemetry: server-only signup/upgrade/purchase events in Supabase allowlist, constraint and summary totals'
)
on conflict (version) do nothing;

notify pgrst, 'reload schema';
commit;
