-- Additive migration. Existing wallets are untouched until a verified purchase.
begin;
create table if not exists public.polar_checkouts (
  attempt uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  checkout_id uuid unique,
  product_id uuid not null,
  plan text not null check (plan in ('starter','pro','business','ultra')),
  billing_interval text not null check (billing_interval in ('monthly','annual')),
  cents integer not null check (cents > 0),
  monthly_credits integer not null check (monthly_credits > 0),
  created_at timestamptz not null default now(),
  status text not null default 'pending',
  status_at timestamptz,
  paid boolean not null default false
);
create index if not exists polar_checkout_user on public.polar_checkouts(user_id, created_at);
create table if not exists public.polar_subscriptions (
  subscription_id uuid primary key,
  attempt uuid not null unique references public.polar_checkouts(attempt) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  status text not null default 'pending',
  status_at timestamptz,
  cancel_at_end boolean not null default false,
  revoked boolean not null default false,
  paid_start timestamptz,
  paid_end timestamptz,
  cycle_start timestamptz,
  prior_debits bigint not null default 0,
  next_reset timestamptz
);
create index if not exists polar_due on public.polar_subscriptions(next_reset);
create index if not exists polar_user on public.polar_subscriptions(user_id);
create table if not exists public.polar_events (
  event_id text primary key,
  kind text not null,
  order_id uuid unique,
  attempt uuid not null references public.polar_checkouts(attempt) on delete cascade,
  occurred timestamptz not null
);
alter table public.polar_checkouts enable row level security;
alter table public.polar_subscriptions enable row level security;
alter table public.polar_events enable row level security;
revoke all on public.polar_checkouts, public.polar_subscriptions, public.polar_events from public, anon, authenticated;

-- Always take the wallet lock before a subscription lock, including in cron.
create or replace function public.jevexa_polar_cycle(sid uuid, as_of timestamptz)
returns void language plpgsql security definer set search_path = '' set timezone = 'UTC' as $$
declare
  s public.polar_subscriptions;
  c public.polar_checkouts;
  wallet integer;
  unused integer := 0;
  debits bigint;
  allowance integer := 0;
  boundary timestamptz;
  following timestamptz;
  tier text := 'free';
  ref text;
begin
  select balance into wallet from public.user_credits where user_id =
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
    allowance := c.monthly_credits;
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
  select coalesce(sum(-amount::bigint),0) into debits from public.credit_transactions
    where user_id=s.user_id and amount<0 and type is distinct from 'polar_expiry';
  if s.cycle_start is not null then
    -- Spend expiring credits first. Welcome, purchase and manual grants survive.
    unused := least(wallet, greatest(0, c.monthly_credits - (debits - s.prior_debits)));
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
end $$;

create or replace function public.jevexa_polar(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' set timezone = 'UTC' as $$
declare
  kind text := p->>'kind';
  uid uuid := (p->>'user_id')::uuid;
  sid uuid := (p->>'subscription_id')::uuid;
  attempt_id uuid := (p->>'attempt')::uuid;
  cid uuid := (p->>'checkout_id')::uuid;
  stamp timestamptz := (p->>'occurred')::timestamptz;
  start_at timestamptz := (p->>'start')::timestamptz;
  end_at timestamptz := (p->>'end')::timestamptz;
  c public.polar_checkouts;
  s public.polar_subscriptions;
  ok constant jsonb := '{"ok":true}';
  rejected constant jsonb := '{"ok":false}';
  due uuid;
begin
  if kind='tick' then
    for due in select subscription_id from public.polar_subscriptions where next_reset<=now()
      order by next_reset limit 200 loop
      perform public.jevexa_polar_cycle(due,now());
    end loop;
    return ok;
  end if;
  if kind='status' then
    select * into c from public.polar_checkouts where attempt=attempt_id and user_id=uid;
    if not found then return rejected; end if;
    return jsonb_build_object('ok',true,'paid',c.paid,'credits',c.monthly_credits,
      'active',exists(select 1 from public.polar_subscriptions where attempt=c.attempt and cycle_start is not null and not revoked and paid_end>now()));
  end if;
  perform 1 from public.user_credits where user_id=uid for update;
  if not found then return rejected; end if;
  if kind='prepare' then
    if exists(select 1 from public.polar_subscriptions where user_id=uid and not revoked and paid_end>now())
      or exists(select 1 from public.polar_checkouts where user_id=uid and created_at>now()-interval '1 minute')
      then return rejected; end if;
    insert into public.polar_checkouts(attempt,user_id,product_id,plan,billing_interval,cents,monthly_credits)
      values(attempt_id,uid,(p->>'product_id')::uuid,
        case p->>'plan_id' when 'lite' then 'starter' when 'max' then 'business' else p->>'plan_id' end,
        p->>'billing_interval',(p->>'cents')::integer,(p->>'monthly_credits')::integer);
    return ok;
  end if;
  if kind='link' then
    update public.polar_checkouts set checkout_id=cid where attempt=attempt_id and user_id=uid
      and (checkout_id is null or checkout_id=cid);
    if not found then return rejected; end if;
    return ok;
  end if;

  select * into c from public.polar_checkouts where user_id=uid
    and product_id=(p->>'product_id')::uuid
    and attempt=coalesce(attempt_id,(select attempt from public.polar_subscriptions where subscription_id=sid),
      (select attempt from public.polar_checkouts where checkout_id=cid)) for update;
  if not found or (cid is not null and c.checkout_id is not null and cid<>c.checkout_id) then return rejected; end if;
  if kind='order.paid' and ((p->>'order_id') is null or (p->>'cents')::integer is distinct from c.cents
    or p->>'interval' is distinct from (case when c.billing_interval='annual' then 'year' else 'month' end)
    or start_at is null or end_at is null or end_at<=start_at or start_at>now()+interval '5 minutes'
    or end_at-start_at > (case when c.billing_interval='annual' then interval '367 days' else interval '32 days' end))
    then return rejected; end if;
  insert into public.polar_events values(p->>'event_id',kind,(p->>'order_id')::uuid,c.attempt,stamp)
    on conflict do nothing;
  if not found then return '{"ok":true,"duplicate":true}'; end if;
  if kind='checkout.updated' then
    update public.polar_checkouts set status=p->>'status',status_at=stamp
      where attempt=c.attempt and (status_at is null or status_at<stamp) and not paid;
    return ok;
  end if;
  insert into public.polar_subscriptions(subscription_id,user_id,attempt) values(sid,uid,c.attempt)
    on conflict(subscription_id) do nothing;
  select * into strict s from public.polar_subscriptions where subscription_id=sid and attempt=c.attempt for update;
  if s.revoked then return ok; end if;
  if s.status_at is null or stamp>=s.status_at or kind='subscription.revoked' then
    update public.polar_subscriptions set status=case when kind='subscription.revoked' then 'revoked'
      when kind='subscription.canceled' then 'canceled' else p->>'status' end,
      status_at=stamp, cancel_at_end=kind='subscription.canceled' or coalesce((p->>'cancel_at_end')::boolean,false),
      revoked=kind='subscription.revoked' or coalesce((p->>'ended_at')::timestamptz<=now(),false)
      where subscription_id=sid;
  end if;
  if kind='order.paid' and (s.paid_start is null or start_at>=s.paid_end) and end_at>now() then
    for due in select subscription_id from public.polar_subscriptions where user_id=uid
      and subscription_id<>sid and cycle_start is not null loop
      perform public.jevexa_polar_cycle(due,now());
    end loop;
    if exists(select 1 from public.polar_subscriptions where user_id=uid and subscription_id<>sid
      and (cycle_start is not null or (not revoked and paid_end>now()))) then
      raise exception 'Existing subscription requires review';
    end if;
    update public.polar_checkouts set paid=true,status='paid',status_at=stamp where attempt=c.attempt;
    update public.polar_subscriptions set paid_start=start_at,paid_end=end_at,next_reset=start_at
      where subscription_id=sid;
  end if;
  perform public.jevexa_polar_cycle(sid,now());
  return ok;
end $$;
revoke all on function public.jevexa_polar_cycle(uuid,timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.jevexa_polar(jsonb) from public, anon, authenticated;
grant execute on function public.jevexa_polar(jsonb) to service_role;
notify pgrst, 'reload schema';
commit;
