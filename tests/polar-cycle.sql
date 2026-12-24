-- P1-01 regression suite: subscription upgrade credit expiration.
-- Isolated PostgreSQL only, AFTER the full migration sequence in
-- supabase/migrations/README.md (through 20261224000400), with the usual
-- Supabase prerequisites (auth.users, anon/authenticated/service_role
-- roles, public.profiles). Self-contained: every fixture rolls back.
--
-- Run (disposable database only, never production):
--   psql "$DISPOSABLE_DATABASE_URL" -v ON_ERROR_STOP=1 -f tests/polar-cycle.sql
-- Success = exit code 0 and no assertion error. The final ROLLBACK leaves
-- no synthetic users, wallets, subscriptions or transactions behind.
begin;

-- Test-only helpers (pg_temp; dropped by the rollback below).
create or replace function pg_temp.eq(actual numeric, expected numeric, label text)
returns void language plpgsql as $$
begin
  if actual is distinct from expected then
    raise exception 'FAIL %: expected %, got %', label, expected, actual;
  end if;
end $$;

create or replace function pg_temp.bal(p_uid uuid) returns numeric
language sql stable as $$ select balance from public.user_credits where user_id = p_uid $$;

create or replace function pg_temp.monthly(p_uid uuid) returns numeric
language sql stable as $$ select monthly_credits from public.user_credits where user_id = p_uid $$;

create or replace function pg_temp.topup(p_uid uuid) returns numeric
language sql stable as $$ select topup_credits from public.user_credits where user_id = p_uid $$;

create or replace function pg_temp.mk_user() returns uuid
language plpgsql as $$
declare uid uuid := gen_random_uuid();
begin
  insert into auth.users(id) values (uid);          -- trigger: 100 welcome credits
  insert into public.profiles(id) values (uid) on conflict do nothing;
  return uid;
end $$;

-- Spend like a settled usage debit (wallet + ledger in one step).
create or replace function pg_temp.spend(p_uid uuid, p_amount numeric) returns void
language plpgsql as $$
begin
  update public.user_credits set balance = balance - p_amount where user_id = p_uid;
  insert into public.credit_transactions(user_id, amount, type, description)
    values (p_uid, -p_amount, 'usage', 'polar-cycle test usage');
end $$;

-- Start a paid subscription through the real jevexa_polar RPC.
-- Returns subscription_id; checkout attempt/product/order are recoverable
-- from polar_subscriptions/polar_checkouts/polar_events.
create or replace function pg_temp.start_sub(
  p_uid uuid, p_plan text, p_credits integer, p_cents integer,
  p_interval text, p_origin timestamptz, p_end timestamptz)
returns uuid language plpgsql as $$
declare
  sid uuid := gen_random_uuid();
  attempt uuid := gen_random_uuid();
  cid uuid := gen_random_uuid();
  product uuid := gen_random_uuid();
  data jsonb;
  res jsonb;
begin
  data := jsonb_build_object('user_id', p_uid, 'attempt', attempt,
    'plan_id', p_plan, 'monthly_credits', p_credits, 'cents', p_cents,
    'product_id', product, 'billing_interval', p_interval);
  res := public.jevexa_polar(data || '{"kind":"prepare"}');
  if res <> '{"ok":true}'::jsonb then raise exception 'prepare failed: %', res; end if;
  data := data || jsonb_build_object('checkout_id', cid);
  res := public.jevexa_polar(data || '{"kind":"link"}');
  if res <> '{"ok":true}'::jsonb then raise exception 'link failed: %', res; end if;
  data := data || jsonb_build_object('subscription_id', sid,
    'occurred', now(), 'status', 'active');
  res := public.jevexa_polar(data || jsonb_build_object('kind', 'order.paid',
    'event_id', gen_random_uuid()::text, 'order_id', gen_random_uuid(),
    'start', p_origin, 'end', p_end,
    'interval', case when p_interval = 'annual' then 'year' else 'month' end));
  if res <> '{"ok":true}'::jsonb then raise exception 'order.paid failed: %', res; end if;
  return sid;
end $$;

-- Immediate portal plan change through the real jevexa_polar RPC.
create or replace function pg_temp.change_plan(
  p_uid uuid, p_sid uuid, p_plan text, p_credits integer, p_cents integer,
  p_interval text, p_event text default null, p_occurred timestamptz default null)
returns jsonb language plpgsql as $$
begin
  return public.jevexa_polar(jsonb_build_object(
    'kind', 'subscription.updated', 'user_id', p_uid, 'subscription_id', p_sid,
    'plan_id', p_plan, 'product_id', gen_random_uuid(),
    'monthly_credits', p_credits, 'list_cents', p_cents,
    'billing_interval', p_interval, 'status', 'active',
    'event_id', coalesce(p_event, gen_random_uuid()::text),
    'occurred', coalesce(p_occurred, now())));
end $$;

do $$
declare
  uid uuid; sid uuid; origin timestamptz; res jsonb; evt text;
  n integer; amt numeric; plan_row record; usage numeric;
begin
  -- Privileges: helpers/cycle are internal, webhook RPCs are service-only.
  assert not has_function_privilege('anon', 'public.jevexa_cycle_grant(uuid)', 'execute');
  assert not has_function_privilege('authenticated', 'public.jevexa_cycle_grant(uuid)', 'execute');
  assert not has_function_privilege('service_role', 'public.jevexa_cycle_grant(uuid)', 'execute');
  assert not has_function_privilege('service_role', 'public.jevexa_polar_cycle(uuid,timestamptz)', 'execute');
  assert has_function_privilege('service_role', 'public.jevexa_polar(jsonb)', 'execute');
  assert has_function_privilege('service_role', 'public.jevexa_polar_adjust(jsonb)', 'execute');
  assert exists (select 1 from public.applied_migrations where version = '20261224000400');

  ---------------------------------------------------------------------------
  -- Headline defect: Lite 1,000 + upgrade difference 2,500, zero usage.
  -- Welcome spent first so the reset must produce EXACTLY 3,500.
  ---------------------------------------------------------------------------
  uid := pg_temp.mk_user();
  perform pg_temp.spend(uid, 100);
  origin := now() - interval '1 day';
  sid := pg_temp.start_sub(uid, 'lite', 1000, 4800, 'annual', origin, origin + interval '1 year');
  perform pg_temp.eq(pg_temp.bal(uid), 1000, 'lite grant');
  res := pg_temp.change_plan(uid, sid, 'pro', 3500, 14400, 'annual');
  assert res = '{"ok":true}'::jsonb;
  perform pg_temp.eq(pg_temp.bal(uid), 3500, 'lite->pro balance');
  perform pg_temp.eq((select cycle_granted from public.polar_subscriptions
    where subscription_id = sid), 3500, 'cycle_granted tracks full grant');
  perform public.jevexa_polar_cycle(sid, origin + interval '1 month');
  perform pg_temp.eq(pg_temp.bal(uid), 3500, 'lite->pro zero-usage reset is exactly 3500 (not 6000)');
  perform pg_temp.eq((select -amount from public.credit_transactions
    where user_id = uid and type = 'polar_expiry'), 3500, 'expiry removes full cycle grant');
  -- Second monthly reset on the annual plan: still exactly one allowance.
  perform public.jevexa_polar_cycle(sid, origin + interval '2 months');
  perform pg_temp.eq(pg_temp.bal(uid), 3500, 'annual second monthly reset');

  ---------------------------------------------------------------------------
  -- Usage variants: any usage up to the full grant resets to 3,500.
  ---------------------------------------------------------------------------
  foreach usage in array array[500, 1000, 3000, 3500]::numeric[] loop
    uid := pg_temp.mk_user();
    perform pg_temp.spend(uid, 100);
    origin := now() - interval '1 day';
    sid := pg_temp.start_sub(uid, 'lite', 1000, 4800, 'annual', origin, origin + interval '1 year');
    perform pg_temp.change_plan(uid, sid, 'pro', 3500, 14400, 'annual');
    perform pg_temp.spend(uid, usage);
    perform pg_temp.eq(public.jevexa_cycle_consumed(sid), usage, 'consumed tracks usage');
    perform public.jevexa_polar_cycle(sid, origin + interval '1 month');
    perform pg_temp.eq(pg_temp.bal(uid), 3500, 'lite->pro reset after usage ' || usage);
  end loop;

  ---------------------------------------------------------------------------
  -- Every upgrade pair, zero usage (welcome intact: +100).
  ---------------------------------------------------------------------------
  for plan_row in select * from (values
      ('pro', 3500, 14400, 'max', 7500, 27800),
      ('max', 7500, 27800, 'ultra', 15000, 47000),
      ('lite', 1000, 4800, 'ultra', 15000, 47000)
    ) as x(from_plan, from_credits, from_cents, to_plan, to_credits, to_cents) loop
    uid := pg_temp.mk_user();
    origin := now() - interval '1 day';
    sid := pg_temp.start_sub(uid, plan_row.from_plan, plan_row.from_credits,
      plan_row.from_cents, 'annual', origin, origin + interval '1 year');
    perform pg_temp.change_plan(uid, sid, plan_row.to_plan,
      plan_row.to_credits, plan_row.to_cents, 'annual');
    perform pg_temp.eq(pg_temp.bal(uid), 100 + plan_row.to_credits,
      plan_row.from_plan || '->' || plan_row.to_plan || ' balance');
    perform public.jevexa_polar_cycle(sid, origin + interval '1 month');
    perform pg_temp.eq(pg_temp.bal(uid), 100 + plan_row.to_credits,
      plan_row.from_plan || '->' || plan_row.to_plan || ' reset');
    perform pg_temp.eq(pg_temp.monthly(uid), 100 + plan_row.to_credits,
      plan_row.from_plan || '->' || plan_row.to_plan || ' monthly bucket');
  end loop;

  ---------------------------------------------------------------------------
  -- Multiple upgrades in one cycle: Lite -> Pro -> Max -> Ultra.
  ---------------------------------------------------------------------------
  uid := pg_temp.mk_user();
  origin := now() - interval '1 day';
  sid := pg_temp.start_sub(uid, 'lite', 1000, 4800, 'annual', origin, origin + interval '1 year');
  perform pg_temp.change_plan(uid, sid, 'pro', 3500, 14400, 'annual');
  perform pg_temp.change_plan(uid, sid, 'max', 7500, 27800, 'annual');
  perform pg_temp.change_plan(uid, sid, 'ultra', 15000, 47000, 'annual');
  perform pg_temp.eq(pg_temp.bal(uid), 15100, 'multiple upgrades balance');
  perform pg_temp.eq((select cycle_granted from public.polar_subscriptions
    where subscription_id = sid), 15000, 'multiple upgrades cycle_granted');
  perform public.jevexa_polar_cycle(sid, origin + interval '1 month');
  perform pg_temp.eq(pg_temp.bal(uid), 15100, 'multiple upgrades reset');

  ---------------------------------------------------------------------------
  -- Upgrade then immediate downgrade: no mid-cycle clawback, lower
  -- allowance and full-grant expiry at the reset.
  ---------------------------------------------------------------------------
  uid := pg_temp.mk_user();
  origin := now() - interval '1 day';
  sid := pg_temp.start_sub(uid, 'lite', 1000, 4800, 'annual', origin, origin + interval '1 year');
  perform pg_temp.change_plan(uid, sid, 'pro', 3500, 14400, 'annual');
  perform pg_temp.change_plan(uid, sid, 'lite', 1000, 4800, 'annual');
  perform pg_temp.eq(pg_temp.bal(uid), 3600, 'upgrade+downgrade keeps balance mid-cycle');
  perform public.jevexa_polar_cycle(sid, origin + interval '1 month');
  perform pg_temp.eq(pg_temp.bal(uid), 1100, 'upgrade+downgrade reset to lite allowance');
  assert (select plan = 'starter' from public.user_credits where user_id = uid);

  ---------------------------------------------------------------------------
  -- Downgrade then upgrade: the same allowance is never granted twice.
  ---------------------------------------------------------------------------
  uid := pg_temp.mk_user();
  origin := now() - interval '1 day';
  sid := pg_temp.start_sub(uid, 'pro', 3500, 14400, 'annual', origin, origin + interval '1 year');
  perform pg_temp.change_plan(uid, sid, 'lite', 1000, 4800, 'annual');
  evt := gen_random_uuid()::text;
  perform pg_temp.change_plan(uid, sid, 'pro', 3500, 14400, 'annual', evt);
  perform pg_temp.eq(pg_temp.bal(uid), 3600, 'downgrade+upgrade grants nothing twice');
  assert not exists (select 1 from public.credit_transactions
    where reference = 'polar:plan-change:' || evt);
  perform public.jevexa_polar_cycle(sid, origin + interval '1 month');
  perform pg_temp.eq(pg_temp.bal(uid), 3600, 'downgrade+upgrade reset');
  -- Downgrade then upgrade past the original plan grants only the excess.
  uid := pg_temp.mk_user();
  origin := now() - interval '1 day';
  sid := pg_temp.start_sub(uid, 'pro', 3500, 14400, 'annual', origin, origin + interval '1 year');
  perform pg_temp.change_plan(uid, sid, 'lite', 1000, 4800, 'annual');
  perform pg_temp.change_plan(uid, sid, 'max', 7500, 27800, 'annual');
  perform pg_temp.eq(pg_temp.bal(uid), 7600, 'pro->lite->max grants only 4000 excess');
  perform public.jevexa_polar_cycle(sid, origin + interval '1 month');
  perform pg_temp.eq(pg_temp.bal(uid), 7600, 'pro->lite->max reset');

  ---------------------------------------------------------------------------
  -- Duplicate / replayed / out-of-order webhooks.
  ---------------------------------------------------------------------------
  uid := pg_temp.mk_user();
  origin := now() - interval '1 day';
  sid := pg_temp.start_sub(uid, 'lite', 1000, 4800, 'annual', origin, origin + interval '1 year');
  evt := gen_random_uuid()::text;
  perform pg_temp.change_plan(uid, sid, 'pro', 3500, 14400, 'annual', evt);
  res := pg_temp.change_plan(uid, sid, 'pro', 3500, 14400, 'annual', evt);
  assert res->>'duplicate' = 'true';
  perform pg_temp.change_plan(uid, sid, 'pro', 3500, 14400, 'annual'); -- fresh event, diff 0
  perform pg_temp.eq(pg_temp.bal(uid), 3600, 'duplicate upgrade grants once');
  res := pg_temp.change_plan(uid, sid, 'lite', 1000, 4800, 'annual',
    null, now() - interval '1 day');
  assert res->>'ignored' = 'out_of_order';
  perform pg_temp.eq(pg_temp.bal(uid), 3600, 'out-of-order change ignored');
  perform public.jevexa_polar_cycle(sid, origin + interval '1 month');
  perform pg_temp.eq(pg_temp.bal(uid), 3600, 'duplicate webhook reset');

  ---------------------------------------------------------------------------
  -- Monthly upgrade + renewal order.paid (period ends within 5 minutes so
  -- the renewal start passes the future-start guard).
  ---------------------------------------------------------------------------
  uid := pg_temp.mk_user();
  perform pg_temp.spend(uid, 100);
  origin := now() - interval '1 month' + interval '4 minutes';
  sid := pg_temp.start_sub(uid, 'lite', 1000, 500, 'monthly', origin, origin + interval '1 month');
  declare
    product uuid := gen_random_uuid();
    attempt uuid;
    cid uuid;
    oid uuid := gen_random_uuid();
    data jsonb;
  begin
    perform public.jevexa_polar(jsonb_build_object('kind', 'subscription.updated',
      'user_id', uid, 'subscription_id', sid, 'plan_id', 'pro',
      'product_id', product, 'monthly_credits', 3500, 'list_cents', 1500,
      'billing_interval', 'monthly', 'status', 'active',
      'event_id', gen_random_uuid()::text, 'occurred', now()));
    perform pg_temp.eq(pg_temp.bal(uid), 3500, 'monthly lite->pro balance');
    select s.attempt, c.checkout_id into attempt, cid
      from public.polar_subscriptions s
      join public.polar_checkouts c on c.attempt = s.attempt
      where s.subscription_id = sid;
    data := jsonb_build_object('kind', 'order.paid', 'user_id', uid,
      'subscription_id', sid, 'attempt', attempt, 'checkout_id', cid,
      'product_id', product, 'cents', 1500, 'interval', 'month',
      'event_id', gen_random_uuid()::text, 'order_id', oid,
      'occurred', now(), 'status', 'active',
      'start', origin + interval '1 month', 'end', origin + interval '2 months');
    res := public.jevexa_polar(data);
    assert res = '{"ok":true}'::jsonb;
    -- Renewal period starts minutes ahead; the cron tick at period start
    -- expires the old cycle grant and grants the new allowance.
    perform public.jevexa_polar_cycle(sid, origin + interval '1 month');
    perform pg_temp.eq(pg_temp.bal(uid), 3500, 'upgrade+renewal balance');
    res := public.jevexa_polar(data || jsonb_build_object('event_id', gen_random_uuid()::text));
    assert res->>'duplicate' = 'true';
    perform pg_temp.eq(pg_temp.bal(uid), 3500, 'duplicate renewal grants once');
  end;

  ---------------------------------------------------------------------------
  -- Scheduled (pending) downgrade applied by the renewal order.
  ---------------------------------------------------------------------------
  uid := pg_temp.mk_user();
  origin := now() - interval '1 month' + interval '4 minutes';
  sid := pg_temp.start_sub(uid, 'pro', 3500, 1500, 'monthly', origin, origin + interval '1 month');
  declare
    pending_product uuid := gen_random_uuid();
    attempt uuid;
    cid uuid;
    data jsonb;
  begin
    res := public.jevexa_polar(jsonb_build_object('kind', 'subscription.updated',
      'user_id', uid, 'subscription_id', sid, 'plan_id', 'pro',
      'product_id', gen_random_uuid(), 'monthly_credits', 3500,
      'list_cents', 1500, 'billing_interval', 'monthly', 'status', 'active',
      'event_id', gen_random_uuid()::text, 'occurred', now(),
      'pending_plan_id', 'lite', 'pending_product_id', pending_product,
      'pending_list_cents', 500, 'pending_monthly_credits', 1000,
      'pending_billing_interval', 'monthly'));
    assert res->>'pending' = 'true';
    perform pg_temp.eq(pg_temp.bal(uid), 3600, 'pending downgrade not applied early');
    select s.attempt, c.checkout_id into attempt, cid
      from public.polar_subscriptions s
      join public.polar_checkouts c on c.attempt = s.attempt
      where s.subscription_id = sid;
    data := jsonb_build_object('kind', 'order.paid', 'user_id', uid,
      'subscription_id', sid, 'attempt', attempt, 'checkout_id', cid,
      'product_id', pending_product, 'cents', 500, 'interval', 'month',
      'event_id', gen_random_uuid()::text, 'order_id', gen_random_uuid(),
      'occurred', now(), 'status', 'active',
      'start', origin + interval '1 month', 'end', origin + interval '2 months');
    res := public.jevexa_polar(data);
    assert res = '{"ok":true}'::jsonb;
    perform public.jevexa_polar_cycle(sid, origin + interval '1 month');
    perform pg_temp.eq(pg_temp.bal(uid), 1100, 'pending downgrade renewal balance');
    assert (select plan = 'starter' from public.user_credits where user_id = uid);
  end;

  ---------------------------------------------------------------------------
  -- Boost protection: unused Boost and partially spent Boost survive reset.
  ---------------------------------------------------------------------------
  uid := pg_temp.mk_user();
  perform pg_temp.spend(uid, 100);
  origin := now() - interval '1 day';
  sid := pg_temp.start_sub(uid, 'lite', 1000, 4800, 'annual', origin, origin + interval '1 year');
  declare
    payload jsonb := jsonb_build_object('user_id', uid, 'attempt', gen_random_uuid(),
      'pack', 'mini', 'product_id', gen_random_uuid(), 'cents', 500, 'credits', 750);
  begin
    perform public.jevexa_boost(payload || '{"kind":"prepare"}');
    payload := payload || jsonb_build_object('checkout_id', gen_random_uuid());
    perform public.jevexa_boost(payload || '{"kind":"link"}');
    payload := payload || jsonb_build_object('kind', 'order.paid',
      'order_id', gen_random_uuid(), 'event_id', gen_random_uuid()::text);
    perform public.jevexa_boost(payload);
  end;
  perform pg_temp.change_plan(uid, sid, 'pro', 3500, 14400, 'annual');
  perform pg_temp.eq(pg_temp.bal(uid), 4250, 'boost + upgrade balance');
  perform pg_temp.eq(pg_temp.topup(uid), 750, 'boost bucket before reset');
  perform pg_temp.spend(uid, 500);
  perform public.jevexa_polar_cycle(sid, origin + interval '1 month');
  perform pg_temp.eq(pg_temp.bal(uid), 4250, 'boost untouched by reset');
  perform pg_temp.eq(pg_temp.topup(uid), 750, 'boost bucket after reset');
  perform pg_temp.eq(pg_temp.monthly(uid), 3500, 'monthly bucket after reset');
  -- Spend deep into the Boost bucket, then reset: remaining Boost survives.
  perform pg_temp.spend(uid, 3850);
  perform pg_temp.eq(pg_temp.topup(uid), 400, 'partially spent boost bucket');
  perform public.jevexa_polar_cycle(sid, origin + interval '2 months');
  perform pg_temp.eq(pg_temp.topup(uid), 400, 'partial boost survives reset');
  perform pg_temp.eq(pg_temp.bal(uid), 3900, 'partial boost reset balance');

  ---------------------------------------------------------------------------
  -- Welcome credits protected through upgrade, reset and final expiry.
  ---------------------------------------------------------------------------
  uid := pg_temp.mk_user();
  origin := now() - interval '1 day';
  sid := pg_temp.start_sub(uid, 'lite', 1000, 4800, 'annual', origin, origin + interval '1 year');
  perform pg_temp.change_plan(uid, sid, 'ultra', 15000, 47000, 'annual');
  perform public.jevexa_polar_cycle(sid, origin + interval '1 month');
  perform pg_temp.eq(pg_temp.bal(uid), 15100, 'welcome survives upgrade reset');
  perform public.jevexa_polar_cycle(sid, origin + interval '1 year');
  perform pg_temp.eq(pg_temp.bal(uid), 100, 'welcome survives final expiry');
  assert (select plan = 'free' and monthly_allowance = 0
    from public.user_credits where user_id = uid);
  assert (select cycle_granted is null and cycle_reversed = 0
    from public.polar_subscriptions where subscription_id = sid);

  ---------------------------------------------------------------------------
  -- Annual anniversary: Jan 31 -> Feb 29 (leap) -> Mar 31, with upgrade.
  ---------------------------------------------------------------------------
  uid := pg_temp.mk_user();
  declare
    attempt uuid := gen_random_uuid();
  begin
    perform public.jevexa_polar(jsonb_build_object('kind', 'prepare',
      'user_id', uid, 'attempt', attempt, 'plan_id', 'lite',
      'monthly_credits', 1000, 'cents', 4800, 'product_id', gen_random_uuid(),
      'billing_interval', 'annual'));
    sid := gen_random_uuid();
    insert into public.polar_subscriptions(subscription_id, user_id, attempt, paid_start, paid_end)
      values (sid, uid, attempt, '2028-01-31 13:00:00+00', '2029-01-31 13:00:00+00');
    perform public.jevexa_polar_cycle(sid, '2028-01-31 13:00:00+00');
    perform pg_temp.eq(pg_temp.bal(uid), 1100, 'leap anchor initial grant');
    assert (select next_reset = '2028-02-29 13:00:00+00'
      from public.polar_subscriptions where subscription_id = sid);
    perform pg_temp.change_plan(uid, sid, 'pro', 3500, 14400, 'annual');
    perform pg_temp.eq(pg_temp.bal(uid), 3600, 'leap anchor upgrade');
    perform public.jevexa_polar_cycle(sid, '2028-02-29 13:00:00+00');
    perform pg_temp.eq(pg_temp.bal(uid), 3600, 'leap Feb reset after upgrade');
    assert (select next_reset = '2028-03-31 13:00:00+00'
      from public.polar_subscriptions where subscription_id = sid);
    perform public.jevexa_polar_cycle(sid, '2028-03-31 13:00:00+00');
    perform pg_temp.eq(pg_temp.bal(uid), 3600, 'leap Mar reset');
  end;
  -- Non-leap: Jan 31 -> Feb 28 -> Mar 31.
  uid := pg_temp.mk_user();
  declare
    attempt uuid := gen_random_uuid();
  begin
    perform public.jevexa_polar(jsonb_build_object('kind', 'prepare',
      'user_id', uid, 'attempt', attempt, 'plan_id', 'lite',
      'monthly_credits', 1000, 'cents', 4800, 'product_id', gen_random_uuid(),
      'billing_interval', 'annual'));
    sid := gen_random_uuid();
    insert into public.polar_subscriptions(subscription_id, user_id, attempt, paid_start, paid_end)
      values (sid, uid, attempt, '2027-01-31 13:00:00+00', '2028-01-31 13:00:00+00');
    perform public.jevexa_polar_cycle(sid, '2027-01-31 13:00:00+00');
    assert (select next_reset = '2027-02-28 13:00:00+00'
      from public.polar_subscriptions where subscription_id = sid);
    perform public.jevexa_polar_cycle(sid, '2027-02-28 13:00:00+00');
    assert (select next_reset = '2027-03-31 13:00:00+00'
      from public.polar_subscriptions where subscription_id = sid);
    perform pg_temp.eq(pg_temp.bal(uid), 1100, 'non-leap Feb reset');
  end;

  ---------------------------------------------------------------------------
  -- Cancellation: access and monthly resets continue to paid_end, then
  -- the full remaining grant expires and welcome credits remain.
  ---------------------------------------------------------------------------
  uid := pg_temp.mk_user();
  origin := now() - interval '1 day';
  sid := pg_temp.start_sub(uid, 'lite', 1000, 4800, 'annual', origin, origin + interval '1 year');
  perform pg_temp.change_plan(uid, sid, 'pro', 3500, 14400, 'annual');
  declare
    attempt uuid;
    cid uuid;
    product uuid;
  begin
    select s.attempt, c.checkout_id, c.product_id into attempt, cid, product
      from public.polar_subscriptions s
      join public.polar_checkouts c on c.attempt = s.attempt
      where s.subscription_id = sid;
    perform public.jevexa_polar(jsonb_build_object('kind', 'subscription.canceled',
      'user_id', uid, 'subscription_id', sid, 'attempt', attempt,
      'checkout_id', cid, 'product_id', product,
      'event_id', gen_random_uuid()::text, 'occurred', now(), 'status', 'canceled'));
  end;
  assert (select cancel_at_end from public.polar_subscriptions where subscription_id = sid);
  perform public.jevexa_polar_cycle(sid, origin + interval '1 month');
  perform pg_temp.eq(pg_temp.bal(uid), 3600, 'canceled sub still resets inside paid period');
  perform public.jevexa_polar_cycle(sid, origin + interval '1 year');
  perform pg_temp.eq(pg_temp.bal(uid), 100, 'canceled sub expires at paid_end');
  assert (select plan = 'free' from public.user_credits where user_id = uid);

  ---------------------------------------------------------------------------
  -- Refunds: full refund after upgrade reverses the full remaining grant;
  -- expiry afterwards must not subtract it again (welcome preserved).
  ---------------------------------------------------------------------------
  uid := pg_temp.mk_user();
  origin := now() - interval '1 day';
  sid := pg_temp.start_sub(uid, 'lite', 1000, 4800, 'annual', origin, origin + interval '1 year');
  perform pg_temp.change_plan(uid, sid, 'pro', 3500, 14400, 'annual');
  perform pg_temp.spend(uid, 500);
  declare
    oid uuid;
  begin
    select order_id into oid from public.polar_events
      where attempt = (select attempt from public.polar_subscriptions
        where subscription_id = sid) and kind = 'order.paid';
    res := public.jevexa_polar_adjust(jsonb_build_object('kind', 'order.refunded',
      'event_id', gen_random_uuid()::text, 'order_id', oid,
      'subscription_id', sid, 'user_id', uid, 'refunded_amount', 14400,
      'occurred', now()));
    assert res->>'full_reversal' = 'true';
    perform pg_temp.eq((res->>'reversed_credits')::numeric, 3000,
      'full refund reverses grant minus usage');
  end;
  perform pg_temp.eq(pg_temp.bal(uid), 100, 'full refund leaves welcome credits');
  assert (select plan = 'free' from public.user_credits where user_id = uid);
  perform public.jevexa_polar_cycle(sid, origin + interval '1 month');
  perform pg_temp.eq(pg_temp.bal(uid), 100, 'no double expiry after refund');

  -- Partial refunds reverse incrementally, never twice; duplicates no-op.
  uid := pg_temp.mk_user();
  origin := now() - interval '1 day';
  sid := pg_temp.start_sub(uid, 'pro', 3500, 1500, 'monthly', origin, origin + interval '1 month');
  declare
    oid uuid;
    ev1 text := gen_random_uuid()::text;
  begin
    select order_id into oid from public.polar_events
      where attempt = (select attempt from public.polar_subscriptions
        where subscription_id = sid) and kind = 'order.paid';
    res := public.jevexa_polar_adjust(jsonb_build_object('kind', 'order.refunded',
      'event_id', ev1, 'order_id', oid, 'subscription_id', sid,
      'user_id', uid, 'refunded_amount', 750, 'occurred', now()));
    perform pg_temp.eq((res->>'reversed_credits')::numeric, 1750, 'partial refund half');
    perform pg_temp.eq(pg_temp.bal(uid), 1850, 'partial refund balance');
    res := public.jevexa_polar_adjust(jsonb_build_object('kind', 'order.refunded',
      'event_id', ev1, 'order_id', oid, 'subscription_id', sid,
      'user_id', uid, 'refunded_amount', 750, 'occurred', now()));
    assert res->>'duplicate' = 'true';
    perform pg_temp.eq(pg_temp.bal(uid), 1850, 'duplicate refund no-op');
    res := public.jevexa_polar_adjust(jsonb_build_object('kind', 'order.refunded',
      'event_id', gen_random_uuid()::text, 'order_id', oid,
      'subscription_id', sid, 'user_id', uid, 'refunded_amount', 1500,
      'occurred', now()));
    perform pg_temp.eq((res->>'reversed_credits')::numeric, 1750,
      'second partial refund reverses only the increment');
    perform pg_temp.eq(pg_temp.bal(uid), 100, 'refunds total to welcome only');
    perform pg_temp.eq((select cycle_reversed from public.polar_subscriptions
      where subscription_id = sid), 3500, 'cycle_reversed tracks total');
  end;

  -- Chargeback reverses remaining grant and revokes; Boost untouched.
  uid := pg_temp.mk_user();
  origin := now() - interval '1 day';
  sid := pg_temp.start_sub(uid, 'max', 7500, 2900, 'monthly', origin, origin + interval '1 month');
  declare
    payload jsonb := jsonb_build_object('user_id', uid, 'attempt', gen_random_uuid(),
      'pack', 'mini', 'product_id', gen_random_uuid(), 'cents', 500, 'credits', 750);
    oid uuid;
  begin
    perform public.jevexa_boost(payload || '{"kind":"prepare"}');
    payload := payload || jsonb_build_object('checkout_id', gen_random_uuid());
    perform public.jevexa_boost(payload || '{"kind":"link"}');
    perform public.jevexa_boost(payload || jsonb_build_object('kind', 'order.paid',
      'order_id', gen_random_uuid(), 'event_id', gen_random_uuid()::text));
    perform pg_temp.spend(uid, 500);
    select order_id into oid from public.polar_events
      where attempt = (select attempt from public.polar_subscriptions
        where subscription_id = sid) and kind = 'order.paid';
    res := public.jevexa_polar_adjust(jsonb_build_object('kind', 'chargeback.created',
      'event_id', gen_random_uuid()::text, 'order_id', oid,
      'subscription_id', sid, 'user_id', uid, 'occurred', now()));
    perform pg_temp.eq((res->>'reversed_credits')::numeric, 7000,
      'chargeback reverses remaining grant');
  end;
  perform pg_temp.eq(pg_temp.topup(uid), 750, 'chargeback leaves Boost untouched');
  perform pg_temp.eq(pg_temp.bal(uid), 850, 'chargeback leaves welcome + Boost');

  ---------------------------------------------------------------------------
  -- Active reservation defers expiry; reset proceeds once released.
  ---------------------------------------------------------------------------
  uid := pg_temp.mk_user();
  origin := now() - interval '1 day';
  sid := pg_temp.start_sub(uid, 'lite', 1000, 4800, 'annual', origin, origin + interval '1 year');
  perform pg_temp.change_plan(uid, sid, 'pro', 3500, 14400, 'annual');
  insert into public.credit_reservations(user_id, request_id, service, reserved_credits, status)
    values (uid, gen_random_uuid(), 'ai_chat', 10, 'reserved');
  perform public.jevexa_polar_cycle(sid, origin + interval '1 month');
  perform pg_temp.eq(pg_temp.bal(uid), 3600, 'reservation defers expiry');
  assert (select cycle_start = origin from public.polar_subscriptions
    where subscription_id = sid);
  update public.credit_reservations set status = 'released' where user_id = uid;
  perform public.jevexa_polar_cycle(sid, origin + interval '1 month');
  perform pg_temp.eq(pg_temp.bal(uid), 3600, 'reset after reservation released');
  assert (select cycle_start = origin + interval '1 month'
    from public.polar_subscriptions where subscription_id = sid);

  ---------------------------------------------------------------------------
  -- Legacy open cycle (pre-migration): tracked columns null, upgrade
  -- difference identified via polar_events linkage and expired in full.
  ---------------------------------------------------------------------------
  uid := pg_temp.mk_user();
  origin := now() - interval '1 day';
  sid := pg_temp.start_sub(uid, 'lite', 1000, 4800, 'annual', origin, origin + interval '1 year');
  perform pg_temp.change_plan(uid, sid, 'pro', 3500, 14400, 'annual');
  update public.polar_subscriptions
    set cycle_granted = null, cycle_usage_baseline = null, cycle_reversed = 0
    where subscription_id = sid;
  perform pg_temp.eq(public.jevexa_cycle_grant(sid), 3500, 'legacy grant estimate');
  perform pg_temp.spend(uid, 500);
  perform public.jevexa_polar_cycle(sid, origin + interval '1 month');
  perform pg_temp.eq(pg_temp.bal(uid), 3600, 'legacy cycle reset after upgrade');

  -- Legacy cross-subscription grants are never attributed: a plan-change
  -- transaction linked to a different checkout attempt is ignored.
  uid := pg_temp.mk_user();
  origin := now() - interval '1 day';
  sid := pg_temp.start_sub(uid, 'lite', 1000, 4800, 'annual', origin, origin + interval '1 year');
  declare
    other_attempt uuid;
    ev text := gen_random_uuid()::text;
  begin
    select attempt into other_attempt from public.polar_subscriptions
      where subscription_id <> sid limit 1;
    if other_attempt is not null then
      insert into public.polar_events(event_id, kind, order_id, attempt, occurred)
        values (ev, 'subscription.updated', null, other_attempt, now());
      insert into public.credit_transactions(user_id, amount, type, description, reference)
        values (uid, 2500, 'purchase', 'foreign plan change', 'polar:plan-change:' || ev);
      update public.polar_subscriptions
        set cycle_granted = null, cycle_usage_baseline = null
        where subscription_id = sid;
      perform pg_temp.eq(public.jevexa_cycle_grant(sid), 1000,
        'foreign checkout grant not attributed');
    end if;
  end;

  ---------------------------------------------------------------------------
  -- Never negative: inconsistent ledger / empty wallet still reset safely.
  ---------------------------------------------------------------------------
  uid := pg_temp.mk_user();
  origin := now() - interval '1 day';
  sid := pg_temp.start_sub(uid, 'lite', 1000, 4800, 'annual', origin, origin + interval '1 year');
  perform pg_temp.change_plan(uid, sid, 'pro', 3500, 14400, 'annual');
  update public.user_credits set balance = 0 where user_id = uid;
  perform public.jevexa_polar_cycle(sid, origin + interval '1 month');
  perform pg_temp.eq(pg_temp.bal(uid), 3500, 'empty wallet resets to allowance, never negative');
  assert (select balance >= 0 from public.user_credits where user_id = uid);

  -- Usage in one cycle does not leak into the next cycle baseline.
  uid := pg_temp.mk_user();
  origin := now() - interval '1 day';
  sid := pg_temp.start_sub(uid, 'pro', 3500, 14400, 'annual', origin, origin + interval '1 year');
  perform pg_temp.spend(uid, 3000);
  perform public.jevexa_polar_cycle(sid, origin + interval '1 month');
  perform pg_temp.eq(pg_temp.bal(uid), 3600, 'baseline cycle 1 reset');
  perform pg_temp.spend(uid, 100);
  perform pg_temp.eq(public.jevexa_cycle_consumed(sid), 100, 'baseline cycle 2 consumed');
  perform public.jevexa_polar_cycle(sid, origin + interval '2 months');
  perform pg_temp.eq(pg_temp.bal(uid), 3600, 'baseline cycle 2 reset');

  raise notice 'polar-cycle: all assertions passed';
end $$;

rollback;
