-- P1 money-edge regression suite (migration 20261228000100).
-- Isolated PostgreSQL only, AFTER the full migration sequence in
-- supabase/migrations/README.md (through 20261228000100), with Supabase
-- prerequisites (auth.users, anon/authenticated/service_role roles,
-- public.profiles). Self-contained: every fixture rolls back.
--   psql "$DISPOSABLE_DATABASE_URL" -v ON_ERROR_STOP=1 -f tests/polar-money-p1.sql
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

-- Prepare + link a Lite checkout; returns attempt (checkout row key).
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
  uid uuid; attempt uuid; sid uuid; oid uuid; oid2 uuid; res jsonb;
  req uuid; n integer;
begin
  assert exists (select 1 from public.applied_migrations where version = '20261228000100');
  assert not has_table_privilege('anon', 'public.polar_orders', 'select');
  assert not has_table_privilege('authenticated', 'public.polar_pending_adjustments', 'select');
  assert has_table_privilege('service_role', 'public.polar_orders', 'insert');

  -- 1) Refund BEFORE order.paid is parked, then replayed on grant:
  --    discounted Lite paid 400, refunded 400 first => grant then full
  --    reversal, balance back to welcome 100, plan free.
  uid := pg_temp.mk_user(); attempt := pg_temp.prep(uid);
  sid := gen_random_uuid(); oid := gen_random_uuid();
  res := pg_temp.adjust('order.refunded', oid, sid, uid, 400);
  if coalesce((res->>'pending')::boolean, false) is not true then
    raise exception 'refund-first not parked: %', res; end if;
  res := pg_temp.pay(uid, attempt, sid, oid, 400, now(), now() + interval '30 days');
  if res <> '{"ok":true}'::jsonb then raise exception 'pay failed: %', res; end if;
  perform pg_temp.eq(pg_temp.bal(uid), 100, 'refund-first replay reverses grant');
  select count(*) into n from public.polar_pending_adjustments
   where order_id = oid and applied_at is not null;
  perform pg_temp.eq(n, 1, 'pending adjustment marked applied');
  if (select plan from public.user_credits where user_id = uid) <> 'free' then
    raise exception 'refund-first plan not free'; end if;

  -- 2) Discounted partial refund judged on net paid: paid 400 of 500 list,
  --    refund 200 => half of 1,000 reversed, plan stays.
  uid := pg_temp.mk_user(); attempt := pg_temp.prep(uid);
  sid := gen_random_uuid(); oid := gen_random_uuid();
  perform pg_temp.pay(uid, attempt, sid, oid, 400, now(), now() + interval '30 days');
  perform pg_temp.eq(pg_temp.bal(uid), 1100, 'discounted grant');
  res := pg_temp.adjust('order.refunded', oid, sid, uid, 200);
  perform pg_temp.eq((res->>'reversed_credits')::numeric, 500, 'net-basis partial reversal');
  perform pg_temp.eq(pg_temp.bal(uid), 600, 'net-basis partial balance');
  if (select plan from public.user_credits where user_id = uid) <> 'starter' then
    raise exception 'partial refund must keep plan'; end if;

  -- 4) Dispute created reverses; dispute won restores exactly once.
  res := pg_temp.adjust('dispute.created', oid, sid, uid, 0);
  perform pg_temp.eq(pg_temp.bal(uid), 100, 'dispute reverses remaining grant');
  res := pg_temp.adjust('dispute.updated', oid, sid, uid, 0, 'won');
  perform pg_temp.eq((res->>'restored_credits')::numeric, 500, 'dispute-won restores dispute reversal only');
  perform pg_temp.eq(pg_temp.bal(uid), 600, 'dispute-won balance (partial refund stands)');
  res := pg_temp.adjust('dispute.updated', oid, sid, uid, 0, 'won');
  perform pg_temp.eq((res->>'restored_credits')::numeric, 0, 'duplicate won restores 0');
  perform pg_temp.eq(pg_temp.bal(uid), 600, 'duplicate won balance stable');

  -- 3) Old-cycle refund never claws the current cycle: pay cycle 1,
  --    renew with a second order, refund order 1 in full.
  uid := pg_temp.mk_user(); attempt := pg_temp.prep(uid);
  sid := gen_random_uuid(); oid := gen_random_uuid(); oid2 := gen_random_uuid();
  perform pg_temp.pay(uid, attempt, sid, oid, 500, now() - interval '31 days', now() - interval '1 day');
  perform pg_temp.pay(uid, attempt, sid, oid2, 500, now() - interval '1 day', now() + interval '29 days');
  perform pg_temp.eq(pg_temp.bal(uid), 1100, 'renewal reset balance');
  res := pg_temp.adjust('order.refunded', oid, sid, uid, 500);
  if coalesce((res->>'old_cycle')::boolean, false) is not true then
    raise exception 'old-cycle refund not attributed: %', res; end if;
  perform pg_temp.eq(pg_temp.bal(uid), 1100, 'old-cycle refund leaves current cycle');
  if (select plan from public.user_credits where user_id = uid) <> 'starter' then
    raise exception 'old-cycle refund must keep current plan'; end if;

  -- 5) Linked unpaid checkout blocks a second prepare for 30 minutes.
  uid := pg_temp.mk_user(); attempt := pg_temp.prep(uid);
  update public.polar_checkouts set created_at = now() - interval '2 minutes'
   where attempt = attempt;
  res := public.jevexa_polar(jsonb_build_object(
    'kind','prepare','user_id',uid,'attempt',gen_random_uuid(),'plan_id','starter',
    'monthly_credits',1000,'cents',500,'product_id',gen_random_uuid(),
    'billing_interval','monthly'));
  if res->>'reason' <> 'recent_checkout' then
    raise exception 'recent checkout guard failed: %', res; end if;
  update public.polar_checkouts set created_at = now() - interval '31 minutes'
   where attempt = attempt;
  res := public.jevexa_polar(jsonb_build_object(
    'kind','prepare','user_id',uid,'attempt',gen_random_uuid(),'plan_id','starter',
    'monthly_credits',1000,'cents',500,'product_id',gen_random_uuid(),
    'billing_interval','monthly'));
  if res <> '{"ok":true}'::jsonb then
    raise exception 'guard must expire after 30 minutes: %', res; end if;

  -- 6) Sweeper respects TTL; expired hold can still settle exactly once.
  uid := pg_temp.mk_user(); req := gen_random_uuid();
  perform public.jevexa_credit_reserve(uid, req, 'ai_chat', 10000, 0, 0, 900);
  update public.credit_reservations set created_at = now() - interval '6 minutes'
   where request_id = req;
  perform public.jevexa_credit_sweep_expired();
  if (select status from public.credit_reservations where request_id = req) <> 'reserved' then
    raise exception 'sweeper released a live 900s hold'; end if;
  update public.credit_reservations set expires_at = now() - interval '1 minute'
   where request_id = req;
  perform public.jevexa_credit_sweep_expired();
  if (select status from public.credit_reservations where request_id = req) <> 'released' then
    raise exception 'sweeper did not release expired hold'; end if;
  perform pg_temp.eq(pg_temp.bal(uid), 100, 'sweep refunded hold');
  res := public.jevexa_credit_settle(uid, req, 1000, 0, '{"charged_credits":1}'::jsonb);
  if coalesce((res->>'ok')::boolean, false) is not true then
    raise exception 'settle after expired release failed: %', res; end if;
  perform pg_temp.eq(pg_temp.bal(uid), 99, 'expired hold settled once (1 credit)');
  res := public.jevexa_credit_settle(uid, req, 1000, 0, '{"charged_credits":1}'::jsonb);
  perform pg_temp.eq(pg_temp.bal(uid), 99, 'duplicate settle charges 0 more');

  raise notice 'polar-money-p1: all assertions passed';
end $$;

rollback;
