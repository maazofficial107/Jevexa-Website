-- Batch A money-gap + reconciliation lifecycle suite (migration
-- 20261228000200). Isolated PostgreSQL only, AFTER the full migration
-- sequence in supabase/migrations/README.md (through 20261228000200),
-- with Supabase prerequisites (auth.users, anon/authenticated/
-- service_role roles, public.profiles). Self-contained: rolls back.
--   psql "$DISPOSABLE_DATABASE_URL" -v ON_ERROR_STOP=1 -f tests/polar-money-batch-a.sql
begin;

create or replace function pg_temp.eq(actual numeric, expected numeric, label text)
returns void language plpgsql as $$
begin
  if actual is distinct from expected then
    raise exception 'FAIL %: expected %, got %', label, expected, actual;
  end if;
end $$;
create or replace function pg_temp.bal(p_uid uuid) returns numeric
language sql stable as $$ select balance from public.user_credits where user_id = p_uid $$;
create or replace function pg_temp.mk_user() returns uuid
language plpgsql as $$
declare uid uuid := gen_random_uuid();
begin
  insert into auth.users(id) values (uid);
  insert into public.profiles(id) values (uid) on conflict do nothing;
  return uid;
end $$;
create or replace function pg_temp.prep(p_uid uuid) returns uuid
language plpgsql as $$
declare attempt uuid := gen_random_uuid(); res jsonb;
begin
  res := public.jevexa_polar(jsonb_build_object(
    'kind','prepare','user_id',p_uid,'attempt',attempt,'plan_id','starter',
    'monthly_credits',1000,'cents',500,'product_id','11111111-1111-4111-8111-111111111111'::uuid,
    'billing_interval','monthly'));
  if res <> '{"ok":true}'::jsonb then raise exception 'prepare failed: %', res; end if;
  res := public.jevexa_polar(jsonb_build_object(
    'kind','link','user_id',p_uid,'attempt',attempt,'checkout_id',gen_random_uuid()));
  if res <> '{"ok":true}'::jsonb then raise exception 'link failed: %', res; end if;
  return attempt;
end $$;
create or replace function pg_temp.pay(
  p_uid uuid, p_attempt uuid, p_sid uuid, p_order uuid,
  p_paid integer, p_start timestamptz, p_end timestamptz)
returns jsonb language plpgsql as $$
begin
  return public.jevexa_polar(jsonb_build_object(
    'kind','order.paid','user_id',p_uid,'attempt',p_attempt,
    'subscription_id',p_sid,'order_id',p_order,'event_id',gen_random_uuid()::text,
    'plan_id','starter','monthly_credits',1000,'cents',500,'paid_cents',p_paid,
    'discount_cents',500 - p_paid,'total_cents',p_paid,
    'product_id','11111111-1111-4111-8111-111111111111'::uuid,'billing_interval','monthly',
    'occurred',now(),'status','active','start',p_start,'end',p_end,'interval','month'));
end $$;
create or replace function pg_temp.adjust(
  p_kind text, p_order uuid, p_sid uuid, p_uid uuid, p_refunded integer,
  p_status text default '')
returns jsonb language plpgsql as $$
begin
  return public.jevexa_polar_adjust(jsonb_build_object(
    'kind',p_kind,'event_id',gen_random_uuid()::text,'order_id',p_order,
    'subscription_id',p_sid,'user_id',p_uid,'refunded_amount',p_refunded,
    'dispute_status',p_status,'occurred',now()));
end $$;

do $$
#variable_conflict use_variable
declare
  uid uuid; attempt uuid; sid uuid; oid uuid; oid2 uuid; res jsonb; n integer;
begin
  assert exists (select 1 from public.applied_migrations where version = '20261228000200');
  assert not has_function_privilege('anon',
    'public.jevexa_polar_reconcile(jsonb)', 'execute');

  -- 1) Refund for a not-yet-granted renewal order parks even though the
  --    subscription already exists; current cycle untouched, then the
  --    renewal grant replays it.
  uid := pg_temp.mk_user(); attempt := pg_temp.prep(uid);
  sid := gen_random_uuid(); oid := gen_random_uuid(); oid2 := gen_random_uuid();
  perform pg_temp.pay(uid, attempt, sid, oid, 500, now() - interval '31 days', now() - interval '1 day');
  res := pg_temp.adjust('order.refunded', oid2, sid, uid, 500);
  if coalesce((res->>'pending')::boolean, false) is not true then
    raise exception 'unknown-order refund not parked: %', res; end if;
  perform pg_temp.pay(uid, attempt, sid, oid2, 500, now() - interval '1 day', now() + interval '29 days');
  select count(*) into n from public.polar_pending_adjustments
   where order_id = oid2 and applied_at is not null;
  perform pg_temp.eq(n, 1, 'parked refund replayed on renewal grant');
  perform pg_temp.eq(pg_temp.bal(uid), 100, 'replayed refund reverses renewal grant');

  -- 5) Boost linked unpaid checkout blocks a second prepare for 30 min.
  uid := pg_temp.mk_user();
  res := public.jevexa_boost(jsonb_build_object('kind','prepare','user_id',uid,
    'attempt',gen_random_uuid(),'product_id',gen_random_uuid(),'pack','mini',
    'cents',500,'credits',750));
  if res <> '{"ok":true}'::jsonb then raise exception 'boost prepare failed: %', res; end if;
  update public.polar_boost_checkouts
     set checkout_id = gen_random_uuid(), created_at = now() - interval '2 minutes'
   where user_id = uid;
  res := public.jevexa_boost(jsonb_build_object('kind','prepare','user_id',uid,
    'attempt',gen_random_uuid(),'product_id',gen_random_uuid(),'pack','mini',
    'cents',500,'credits',750));
  if res->>'reason' <> 'recent_checkout' then
    raise exception 'boost 30m guard failed: %', res; end if;
  update public.polar_boost_checkouts set created_at = now() - interval '31 minutes'
   where user_id = uid;
  res := public.jevexa_boost(jsonb_build_object('kind','prepare','user_id',uid,
    'attempt',gen_random_uuid(),'product_id',gen_random_uuid(),'pack','mini',
    'cents',500,'credits',750));
  if res <> '{"ok":true}'::jsonb then
    raise exception 'boost guard must expire after 30 minutes: %', res; end if;

  -- 7) Stale subscription.revoked replay cannot revoke a renewed period;
  --    paid order after genuine revocation alerts as stranded.
  uid := pg_temp.mk_user(); attempt := pg_temp.prep(uid);
  sid := gen_random_uuid(); oid := gen_random_uuid();
  perform pg_temp.pay(uid, attempt, sid, oid, 500, now() - interval '1 day', now() + interval '29 days');
  res := public.jevexa_polar(jsonb_build_object(
    'kind','subscription.revoked','user_id',uid,'attempt',attempt,
    'subscription_id',sid,'event_id',gen_random_uuid()::text,
    'product_id','11111111-1111-4111-8111-111111111111'::uuid,
    'occurred',now() - interval '2 days','status','revoked',
    'ended_at',now() - interval '2 days'));
  if (select revoked from public.polar_subscriptions where subscription_id = sid) then
    raise exception 'stale revoked revoked a live period'; end if;
  update public.polar_subscriptions set revoked = true, status = 'revoked',
    status_at = now(), paid_end = now() - interval '1 day'
   where subscription_id = sid;
  oid2 := gen_random_uuid();
  res := pg_temp.pay(uid, attempt, sid, oid2, 500, now(), now() + interval '30 days');
  if coalesce((res->>'stranded_revoked')::boolean, false) is not true then
    raise exception 'paid-after-revoked not flagged stranded: %', res; end if;
  select count(*) into n from public.polar_alert_queue
   where category = 'stranded_revoked_order' and order_id = oid2;
  perform pg_temp.eq(n, 1, 'stranded revoked alert queued once');

  -- 8) Reconciliation: dead-letter stale pending + unknown paid order.
  insert into public.polar_pending_adjustments(event_id, kind, order_id,
    user_id, refunded_amount, occurred, payload, created_at)
  values ('batch-a-stale-1','order.refunded',gen_random_uuid(),uid,500,
          now() - interval '2 days','{}'::jsonb, now() - interval '2 days');
  res := public.jevexa_polar_reconcile('{"kind":"dead_letter"}'::jsonb);
  if coalesce((res->>'dead_lettered')::integer,0) < 1 then
    raise exception 'dead_letter failed: %', res; end if;
  res := public.jevexa_polar_reconcile('{"kind":"dead_letter"}'::jsonb);
  select count(*) into n from public.polar_alert_queue
   where category = 'reconciliation_dead_letter'
     and event_id = 'dead-letter:batch-a-stale-1';
  perform pg_temp.eq(n, 1, 'dead-letter alert deduped');
  oid := gen_random_uuid();
  res := public.jevexa_polar_reconcile(jsonb_build_object(
    'kind','seen_orders','order_ids',jsonb_build_array(oid)));
  perform pg_temp.eq((res->>'unknown_count')::numeric, 1, 'unknown order flagged');
  res := public.jevexa_polar_reconcile(jsonb_build_object(
    'kind','seen_orders','order_ids',jsonb_build_array(oid)));
  select count(*) into n from public.polar_alert_queue
   where category = 'reconciliation_unknown_order' and order_id = oid;
  perform pg_temp.eq(n, 1, 'unknown-order alert deduped');

  raise notice 'polar-money-batch-a: all assertions passed';
end $$;

rollback;
