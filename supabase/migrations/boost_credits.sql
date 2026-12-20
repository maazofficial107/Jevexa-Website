-- Apply after polar_billing.sql and fractional_credits.sql. No wallet backfill:
-- the legacy balance remains the spendable total, including any welcome grants.
begin;
set local lock_timeout = '4s';
set local statement_timeout = '60s';

-- Welcome credits are issued once. Existing balances and ledger entries stay intact.
alter table public.user_credits alter column monthly_allowance set default 0;
update public.user_credits set monthly_allowance=0 where plan='free' and monthly_allowance=100;
create or replace function public.handle_new_jevexa_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.user_credits(user_id, balance, monthly_allowance, plan)
  values (new.id, 100, 0, 'free')
  on conflict (user_id) do nothing;

  insert into public.credit_transactions(user_id, amount, description, type, reference)
  values (new.id, 100, 'Welcome credits', 'welcome', 'signup:' || new.id::text)
  on conflict do nothing;
  return new;
end;
$$;

-- topup_remaining includes temporary holds. The two available buckets always
-- add up to balance, even if overlapping requests settle in reverse order.
alter table public.user_credits
  add column if not exists topup_remaining numeric(22,2) not null default 0 check (topup_remaining >= 0),
  add column if not exists monthly_credits numeric(22,2)
    generated always as (greatest(balance - topup_remaining, 0)) stored,
  add column if not exists topup_credits numeric(22,2)
    generated always as (least(balance, topup_remaining)) stored;
create or replace view public.jevexa_user_credits with (security_invoker=true) as
  select * from public.user_credits;

-- The existing settlement and adjustment RPCs lock the wallet, check funds,
-- update balance, close any reservation and insert a debit in one transaction.
-- Only a committed debit can spend a Boost. Include other pending holds in
-- the unspent total, so releasing a failed request restores the right bucket.
create or replace function public.jevexa_deduct_credits()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  update public.user_credits w
    set topup_remaining = least(w.topup_remaining, w.balance + coalesce((
      select sum(r.reserved_credits) from public.credit_reservations r
      where r.user_id = new.user_id and r.status = 'reserved'
    ), 0))
    where w.user_id = new.user_id and w.topup_remaining > w.balance;
  return new;
end $$;
revoke all on function public.jevexa_deduct_credits() from public, anon, authenticated, service_role;
create or replace trigger jevexa_deduct_credits after insert on public.credit_transactions
  for each row when (new.amount < 0 and new.type is distinct from 'polar_expiry')
  execute function public.jevexa_deduct_credits();

-- One linked checkout accepts a single order. Never write to subscriptions,
-- profiles, plan or allowance from this RPC.
create table if not exists public.polar_boost_checkouts (
  attempt uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  product_id uuid not null,
  pack text not null,
  cents integer not null,
  credits integer not null,
  check ((pack,cents,credits) in (('mini',500,750),('standard',1000,2000),('power',2500,5500))),
  checkout_id uuid unique,
  event_id text unique,
  order_id uuid unique,
  created_at timestamptz not null default now(),
  paid_at timestamptz
);
create index if not exists polar_boost_user on public.polar_boost_checkouts(user_id,created_at);
alter table public.polar_boost_checkouts enable row level security;
revoke all on public.polar_boost_checkouts from public, anon, authenticated;

create or replace function public.jevexa_boost(p jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  uid uuid := (p->>'user_id')::uuid;
  aid uuid := (p->>'attempt')::uuid;
  cid uuid := (p->>'checkout_id')::uuid;
  oid uuid := (p->>'order_id')::uuid;
  c public.polar_boost_checkouts;
  ok constant jsonb := '{"ok":true}';
  rejected constant jsonb := '{"ok":false}';
begin
  if p->>'kind' = 'status' then
    select * into c from public.polar_boost_checkouts where attempt=aid and user_id=uid;
    if not found then return rejected; end if;
    return jsonb_build_object('ok',true,'paid',c.paid_at is not null,'credits',c.credits,'pack',c.pack);
  end if;
  perform 1 from public.user_credits where user_id=uid for update;
  if not found then return rejected; end if;
  if p->>'kind' = 'prepare' then
    if exists(select 1 from public.polar_boost_checkouts where user_id=uid
      and paid_at is null and created_at>now()-interval '1 minute') then return rejected; end if;
    insert into public.polar_boost_checkouts(attempt,user_id,product_id,pack,cents,credits)
      values(aid,uid,(p->>'product_id')::uuid,p->>'pack',(p->>'cents')::integer,(p->>'credits')::integer);
    return ok;
  elsif p->>'kind' = 'link' and cid is not null then
    update public.polar_boost_checkouts set checkout_id=cid
      where user_id=uid and attempt=aid and (checkout_id is null or checkout_id=cid);
    if not found then return rejected; end if;
    return ok;
  elsif p->>'kind' = 'order.paid' and oid is not null and nullif(p->>'event_id','') is not null then
    select * into c from public.polar_boost_checkouts where checkout_id=cid and user_id=uid
      and product_id=(p->>'product_id')::uuid and pack=p->>'pack' and cents=(p->>'cents')::integer for update;
    if not found then return rejected; end if;
    if c.order_id = oid then return '{"ok":true,"duplicate":true}'; end if;
    if c.paid_at is not null then return rejected; end if;
    update public.polar_boost_checkouts set paid_at=now(), order_id=oid, event_id=p->>'event_id'
      where attempt=c.attempt;
    update public.user_credits set balance=balance+c.credits,
      topup_remaining=topup_remaining+c.credits, updated_at=now() where user_id=uid;
    insert into public.credit_transactions(user_id,amount,type,description,reference)
      values(uid,c.credits,'purchase',initcap(c.pack)||' Boost','polar:boost:'||oid);
    return ok;
  end if;
  return rejected;
end $$;
revoke all on function public.jevexa_boost(jsonb) from public, anon, authenticated;
grant execute on function public.jevexa_boost(jsonb) to service_role;

-- Preserve the original anniversary and legacy-grant logic. Expire at most
-- the non-Boost portion. Existing cycles finish with their original grant.
CREATE OR REPLACE FUNCTION public.jevexa_polar_cycle(sid uuid, as_of timestamp with time zone)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET "TimeZone" TO 'UTC'
AS $function$
declare
  s public.polar_subscriptions;
  c public.polar_checkouts;
  wallet numeric;
  available_monthly numeric;
  unused numeric := 0;
  debits numeric;
  allowance integer := 0;
  boundary timestamptz;
  following timestamptz;
  tier text := 'free';
  ref text;
begin
  select balance,monthly_credits into wallet,available_monthly from public.user_credits where user_id =
    (select user_id from public.polar_subscriptions where subscription_id=sid) for update;
  select * into strict s from public.polar_subscriptions where subscription_id=sid for update;
  if s.paid_start is null or s.paid_start > as_of then return; end if;
  select * into strict c from public.polar_checkouts where attempt=s.attempt;
  if not s.revoked and as_of < s.paid_end then
    -- Derive each anniversary from the original date. Jan 31 -> Feb 28 -> Mar 31.
    select s.paid_start + make_interval(months => n),
           least(s.paid_start + make_interval(months => n+1), s.paid_end)
      into boundary, following
      from generate_series(0, case when c.billing_interval='annual' then 11 else 0 end) n
      where s.paid_start + make_interval(months => n) <= as_of order by n desc limit 1;
    -- Existing checkouts retain their original purchase snapshot. The next
    -- grant follows current plan limits, including annual monthly resets.
    allowance := case c.plan when 'starter' then 1000 when 'pro' then 3500
      when 'business' then 7500 when 'ultra' then 15000 else c.monthly_credits end;
    tier := c.plan;
  end if;
  if boundary is not distinct from s.cycle_start then
    update public.polar_subscriptions set next_reset=following where subscription_id=sid;
    return;
  end if;
  -- A reservation may still be refunded. Retry once settled rather than expiring it twice.
  if exists (select 1 from public.credit_reservations where user_id=s.user_id and status='reserved') then
    update public.polar_subscriptions set next_reset=as_of + interval '1 minute' where subscription_id=sid;
    return;
  end if;
  select coalesce(sum(-amount),0) into debits from public.credit_transactions
    where user_id=s.user_id and amount<0 and type is distinct from 'polar_expiry';
  if s.cycle_start is not null then
    -- Spend expiring credits first. Welcome, purchase and manual grants survive.
    unused := least(available_monthly, greatest(0, coalesce((
      select amount from public.credit_transactions where user_id=s.user_id
      and reference='polar:grant:'||sid||':'||extract(epoch from s.cycle_start)
    ), c.monthly_credits) - (debits - s.prior_debits)));
    if unused > 0 then
      insert into public.credit_transactions(user_id,amount,type,description,reference)
        values(s.user_id,-unused,'polar_expiry','Unused subscription credits expired',
          'polar:expiry:'||sid||':'||extract(epoch from s.cycle_start));
    end if;
  end if;
  if allowance > 0 then
    ref := 'polar:grant:'||sid||':'||extract(epoch from boundary);
    insert into public.credit_transactions(user_id,amount,type,description,reference)
      values(s.user_id,allowance,'purchase','Monthly Polar subscription credits',ref);
  end if;
  update public.user_credits set balance=wallet-unused+allowance, plan=tier,
    monthly_allowance=allowance, updated_at=now() where user_id=s.user_id;
  if to_regclass('public.profiles') is not null then
    update public.profiles set plan=tier where id=s.user_id;
  end if;
  update public.polar_subscriptions set cycle_start=boundary, next_reset=following,
    prior_debits=debits,
    status=case when boundary is null and not revoked then
      case when cancel_at_end then 'canceled' else 'expired' end else status end
    where subscription_id=sid;
end $function$;

notify pgrst,'reload schema';
commit;
