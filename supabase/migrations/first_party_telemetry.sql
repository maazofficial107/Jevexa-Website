-- Additive, privacy-safe first-party telemetry migration.
-- Stores ONLY aggregate daily counts and ephemeral 2-day rotating SHA-256
-- session deduplication hashes (never raw IPs, emails, names, user IDs,
-- query strings, cookies, or inferred age/gender demographics).
-- Safe to run once or re-run idempotently in Supabase SQL Editor.

begin;
set local lock_timeout = '4s';
set local statement_timeout = '60s';

create table if not exists public.site_telemetry_daily (
  day date not null,
  event_type text not null check (event_type in (
    'page_view',
    'route_impression',
    'pricing_view',
    'checkout_view',
    'checkout_plan_selected',
    'checkout_pack_selected',
    'checkout_pack_removed',
    'checkout_submit',
    'checkout_redirect',
    'checkout_returned'
  )),
  path text not null default '/' check (char_length(path) <= 120),
  plan text not null default '' check (plan in ('', 'free', 'lite', 'pro', 'max', 'ultra')),
  cycle text not null default '' check (cycle in ('', 'monthly', 'annual')),
  pack text not null default '' check (pack in ('', 'mini', 'standard', 'power')),
  outcome text not null default '' check (outcome in ('', 'success', 'cancelled', 'unavailable', 'auth_redirect', 'error')),
  referrer_host text not null default 'direct' check (char_length(referrer_host) <= 100),
  device_class text not null default 'unknown' check (device_class in ('desktop', 'mobile', 'tablet', 'unknown')),
  hit_count bigint not null default 0 check (hit_count >= 0),
  unique_sessions bigint not null default 0 check (unique_sessions >= 0),
  updated_at timestamptz not null default now(),
  primary key (day, event_type, path, plan, cycle, pack, outcome, referrer_host, device_class)
);

create index if not exists site_telemetry_daily_day_event_idx
  on public.site_telemetry_daily(day, event_type);

-- Ephemeral UTC-day-scoped dedup hashes only. Purged automatically after 2 days.
create table if not exists public.site_telemetry_daily_sessions (
  day date not null,
  session_hash char(32) not null check (session_hash ~ '^[0-9a-f]{32}$'),
  scope text not null default 'site' check (char_length(scope) <= 140),
  created_at timestamptz not null default now(),
  primary key (day, session_hash, scope)
);

create index if not exists site_telemetry_daily_sessions_day_idx
  on public.site_telemetry_daily_sessions(day);

alter table public.site_telemetry_daily enable row level security;
alter table public.site_telemetry_daily_sessions enable row level security;

revoke all on public.site_telemetry_daily, public.site_telemetry_daily_sessions
  from public, anon, authenticated;

create or replace function public.jevexa_telemetry_prune(p_keep_days integer default 2)
returns integer
language plpgsql
security definer
set search_path = ''
set timezone = 'UTC'
as $$
declare
  v_keep integer := least(greatest(coalesce(p_keep_days, 2), 1), 7);
  v_deleted integer := 0;
begin
  delete from public.site_telemetry_daily_sessions
    where day < (current_date - v_keep);
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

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
    'checkout_returned'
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
      'checkout_submit', 'checkout_redirect', 'checkout_returned'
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

revoke all on function public.jevexa_telemetry_prune(integer) from public, anon, authenticated;
revoke all on function public.jevexa_telemetry_record(jsonb) from public, anon, authenticated;
revoke all on function public.jevexa_telemetry_summary(integer) from public, anon, authenticated;
grant execute on function public.jevexa_telemetry_prune(integer) to service_role;
grant execute on function public.jevexa_telemetry_record(jsonb) to service_role;
grant execute on function public.jevexa_telemetry_summary(integer) to service_role;

notify pgrst, 'reload schema';
commit;
