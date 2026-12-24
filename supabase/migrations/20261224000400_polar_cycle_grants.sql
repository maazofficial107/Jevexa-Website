-- 2026-12-24: P1-01 subscription upgrade credit expiration.
-- Run AFTER 20261224000300 (ledger #25). Additive/backward-compatible:
-- three nullable/defaulted accounting columns on polar_subscriptions plus
-- create-or-replace functions with unchanged signatures and return shapes.
-- The current Worker never reads or writes the new columns, so it keeps
-- working before and after this migration. No prices, allowances or Boost
-- values change; no blanket wallet updates; no historical transaction
-- rewrites. Owner applies manually in the Supabase SQL Editor after a
-- verified backup (see supabase/migrations/README.md).
--
-- Defect: the monthly expiry in jevexa_polar_cycle only counted the
-- original 'polar:grant:' amount. A mid-cycle upgrade difference
-- ('polar:plan-change:') was never expired, e.g. Lite 1,000 + upgrade
-- difference 2,500 with zero usage reset to 6,000 instead of 3,500.
--
-- Fix: track the full amount granted for the open cycle
-- (cycle_granted = initial grant + upgrade differences, capped so a
-- downgrade-then-upgrade cannot grant the same allowance twice), the
-- amount already reversed by refund/dispute (cycle_reversed, so expiry
-- never subtracts it twice), and the usage-debit baseline at cycle start
-- (cycle_usage_baseline). Legacy open cycles (cycle_granted is null) are
-- estimated from the grant transaction plus plan-change transactions
-- linked to the same checkout attempt via polar_events, capped at the
-- current plan allowance, and frozen on first touch
-- (jevexa_cycle_materialize). Boost (topup_remaining) and welcome credits
-- stay protected exactly as before.
begin;
set local lock_timeout = '4s';
set local statement_timeout = '60s';

-- 0) Prerequisite / no-regression guard: fail loudly, change nothing ------
do $$
begin
  if pg_catalog.to_regclass('public.applied_migrations') is null then
    raise exception 'applied_migrations missing: apply 20261221000000 first';
  end if;
  if not exists (select 1 from public.applied_migrations
                  where version = '20261224000300') then
    raise exception 'Prerequisite 20261224000300 not applied';
  end if;
  if exists (select 1 from public.applied_migrations
              where version > '20261224000400') then
    raise exception 'A newer migration is applied; do not re-run 20261224000400';
  end if;
  if pg_catalog.to_regprocedure('public.jevexa_polar(jsonb)') is null
     or pg_catalog.to_regprocedure('public.jevexa_polar_adjust(jsonb)') is null
     or pg_catalog.to_regprocedure('public.jevexa_polar_cycle(uuid,timestamptz)') is null then
    raise exception 'Polar functions missing: apply the earlier migrations in README order first';
  end if;
  if not exists (select 1 from information_schema.columns
                  where table_schema='public' and table_name='polar_subscriptions'
                    and column_name='pending_plan')
     or not exists (select 1 from information_schema.columns
                  where table_schema='public' and table_name='polar_checkouts'
                    and column_name='reversed_credits') then
    raise exception 'Polar schema incomplete: apply 20261221000400 and 20261224000100 first';
  end if;
end $$;

-- 1) Per-cycle grant accounting columns ------------------------------------
alter table public.polar_subscriptions
  add column if not exists cycle_granted numeric(22,2)
    check (cycle_granted is null or cycle_granted >= 0),
  add column if not exists cycle_reversed numeric(22,2) not null default 0
    check (cycle_reversed >= 0),
  add column if not exists cycle_usage_baseline numeric(22,2)
    check (cycle_usage_baseline is null or cycle_usage_baseline >= 0);

-- Re-assert the non-negative checks if a column pre-existed without one.
do $$
begin
  if not exists (select 1 from pg_catalog.pg_constraint
                  where conname='polar_subscriptions_cycle_granted_nonnegative') then
    alter table public.polar_subscriptions
      add constraint polar_subscriptions_cycle_granted_nonnegative
      check (cycle_granted is null or cycle_granted >= 0);
  end if;
  if not exists (select 1 from pg_catalog.pg_constraint
                  where conname='polar_subscriptions_cycle_reversed_nonnegative') then
    alter table public.polar_subscriptions
      add constraint polar_subscriptions_cycle_reversed_nonnegative
      check (cycle_reversed >= 0);
  end if;
  if not exists (select 1 from pg_catalog.pg_constraint
                  where conname='polar_subscriptions_cycle_usage_baseline_nonnegative') then
    alter table public.polar_subscriptions
      add constraint polar_subscriptions_cycle_usage_baseline_nonnegative
      check (cycle_usage_baseline is null or cycle_usage_baseline >= 0);
  end if;
end $$;

-- 2) Cycle accounting helpers (internal; callers hold the wallet lock) -----
-- Total subscription credits granted for the open cycle. Tracked value
-- wins; legacy cycles fall back to grant + same-checkout upgrade grants.
create or replace function public.jevexa_cycle_grant(p_subscription_id uuid)
returns numeric
language plpgsql
stable
security definer
set search_path = ''
set timezone = 'UTC'
as $$
declare
  s public.polar_subscriptions;
  c public.polar_checkouts;
  base_grant numeric;
  upgrade_grants numeric;
  allowance numeric;
begin
  select * into s from public.polar_subscriptions
    where subscription_id = p_subscription_id;
  if not found or s.cycle_start is null then return 0; end if;
  if s.cycle_granted is not null then return s.cycle_granted; end if;
  select * into c from public.polar_checkouts where attempt = s.attempt;
  if not found then return 0; end if;
  allowance := case c.plan when 'starter' then 1000 when 'pro' then 3500
    when 'business' then 7500 when 'ultra' then 15000
    else c.monthly_credits end;
  select max(amount) into base_grant from public.credit_transactions
    where user_id = s.user_id
      and reference = 'polar:grant:' || s.subscription_id || ':'
        || extract(epoch from s.cycle_start);
  base_grant := coalesce(base_grant, c.monthly_credits);
  -- Upgrade differences for THIS checkout and THIS cycle only: the
  -- plan-change reference carries the Polar event id, which polar_events
  -- links back to the checkout attempt. Other subscriptions/checkouts and
  -- earlier cycles (created before cycle_start) are never attributed.
  select coalesce(sum(t.amount), 0) into upgrade_grants
    from public.credit_transactions t
    join public.polar_events e
      on e.attempt = s.attempt
     and e.event_id = substring(t.reference from 19)
    where t.user_id = s.user_id
      and t.amount > 0
      and t.reference like 'polar:plan-change:%'
      and t.created_at >= s.cycle_start;
  -- Cap at the current allowance so a legacy downgrade-then-upgrade double
  -- grant is not expired twice; never below the original grant itself.
  return greatest(base_grant, least(base_grant + upgrade_grants, allowance));
end $$;

-- Usage consumed against the open cycle grant. Refund reversals and prior
-- expiries are not usage; they are tracked separately (cycle_reversed).
create or replace function public.jevexa_cycle_consumed(p_subscription_id uuid)
returns numeric
language plpgsql
stable
security definer
set search_path = ''
set timezone = 'UTC'
as $$
declare
  s public.polar_subscriptions;
  debits_excl numeric;
  baseline numeric;
begin
  select * into s from public.polar_subscriptions
    where subscription_id = p_subscription_id;
  if not found or s.cycle_start is null then return 0; end if;
  select coalesce(sum(-amount), 0) into debits_excl
    from public.credit_transactions
    where user_id = s.user_id and amount < 0
      and type is distinct from 'polar_expiry'
      and type is distinct from 'refund';
  baseline := s.cycle_usage_baseline;
  if baseline is null then
    -- Legacy cycle: prior_debits counted refund debits too; remove the
    -- refunds that predated this cycle to recover the usage baseline.
    baseline := greatest(0, coalesce(s.prior_debits, 0) - coalesce((
      select sum(-amount) from public.credit_transactions
      where user_id = s.user_id and amount < 0 and type = 'refund'
        and created_at < s.cycle_start), 0));
  end if;
  return greatest(0, debits_excl - baseline);
end $$;

-- Portion of the open cycle grant already reversed by refund/dispute.
create or replace function public.jevexa_cycle_reversed(p_subscription_id uuid)
returns numeric
language plpgsql
stable
security definer
set search_path = ''
set timezone = 'UTC'
as $$
declare
  s public.polar_subscriptions;
  legacy_reversed numeric;
begin
  select * into s from public.polar_subscriptions
    where subscription_id = p_subscription_id;
  if not found or s.cycle_start is null then return 0; end if;
  if s.cycle_granted is not null then return coalesce(s.cycle_reversed, 0); end if;
  select coalesce(sum(-amount), 0) into legacy_reversed
    from public.credit_transactions
    where user_id = s.user_id and amount < 0 and type = 'refund'
      and (reference like 'polar:refund:%' or reference like 'polar:dispute:%')
      and created_at >= s.cycle_start;
  return least(public.jevexa_cycle_grant(p_subscription_id),
    coalesce(s.cycle_reversed, 0) + legacy_reversed);
end $$;

-- Freeze a legacy open cycle's accounting into the tracked columns.
-- Callers must already hold the wallet lock (jevexa_polar,
-- jevexa_polar_adjust and jevexa_polar_cycle all do), which serializes
-- this against concurrent upgrades, refunds and resets for the user.
create or replace function public.jevexa_cycle_materialize(p_subscription_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
set timezone = 'UTC'
as $$
declare
  s public.polar_subscriptions;
  debits_excl numeric;
begin
  select * into s from public.polar_subscriptions
    where subscription_id = p_subscription_id for update;
  if not found or s.cycle_start is null or s.cycle_granted is not null then
    return;
  end if;
  select coalesce(sum(-amount), 0) into debits_excl
    from public.credit_transactions
    where user_id = s.user_id and amount < 0
      and type is distinct from 'polar_expiry'
      and type is distinct from 'refund';
  update public.polar_subscriptions set
    cycle_granted = public.jevexa_cycle_grant(p_subscription_id),
    cycle_reversed = public.jevexa_cycle_reversed(p_subscription_id),
    cycle_usage_baseline = greatest(0,
      debits_excl - public.jevexa_cycle_consumed(p_subscription_id))
  where subscription_id = p_subscription_id;
end $$;

revoke all on function public.jevexa_cycle_grant(uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.jevexa_cycle_consumed(uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.jevexa_cycle_reversed(uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.jevexa_cycle_materialize(uuid)
  from public, anon, authenticated, service_role;

-- 3) Monthly cycle reset with full-grant expiry ----------------------------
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
  debits_excl numeric;
  grant_total numeric;
  consumed_total numeric;
  reversed_total numeric;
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
    -- Freeze legacy cycle accounting (no-op once cycle_granted is tracked).
    perform public.jevexa_cycle_materialize(sid);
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
  select coalesce(sum(-amount),0) into debits_excl from public.credit_transactions
    where user_id=s.user_id and amount<0 and type is distinct from 'polar_expiry'
      and type is distinct from 'refund';
  if s.cycle_start is not null then
    -- Spend expiring credits first. Welcome, Boost and manual grants survive.
    -- P1-01: expire the FULL cycle grant (initial grant + mid-cycle upgrade
    -- differences), minus usage and minus amounts already reversed by a
    -- refund/dispute, so upgrade credits cannot survive the reset and a
    -- refunded amount is never expired twice.
    grant_total := public.jevexa_cycle_grant(sid);
    consumed_total := public.jevexa_cycle_consumed(sid);
    reversed_total := public.jevexa_cycle_reversed(sid);
    unused := least(available_monthly,
      greatest(0, grant_total - consumed_total - reversed_total));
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
  update public.user_credits set balance=greatest(0,wallet-unused+allowance), plan=tier,
    monthly_allowance=allowance, updated_at=now() where user_id=s.user_id;
  if to_regclass('public.profiles') is not null then
    update public.profiles set plan=tier where id=s.user_id;
  end if;
  update public.polar_subscriptions set cycle_start=boundary, next_reset=following,
    prior_debits=debits,
    cycle_granted=case when boundary is null then null else allowance end,
    cycle_reversed=0,
    cycle_usage_baseline=debits_excl,
    status=case when boundary is null and not revoked then
      case when cancel_at_end then 'canceled' else 'expired' end else status end
    where subscription_id=sid;
end $function$;

revoke all on function public.jevexa_polar_cycle(uuid,timestamptz)
  from public, anon, authenticated, service_role;

-- 4) Polar webhook RPC: upgrade differences join the cycle grant -----------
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
  pending_match boolean := false;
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
  -- 2026-12-23 plan change via Polar customer portal: subscription.updated
  -- carries the NEW plan snapshot. Update the checkout snapshot for this
  -- subscription (so renewal order.paid validates against the new product),
  -- grant the monthly-credit difference once on upgrade, never claw back
  -- on downgrade, and dedupe on the Polar event id.
  if kind='subscription.updated' and sid is not null
     and (p->>'plan_id') is not null and (p->>'product_id') is not null then
    select * into s from public.polar_subscriptions
      where subscription_id=sid and user_id=uid for update;
    if found then
      select * into c from public.polar_checkouts where attempt=s.attempt for update;
      declare
        new_plan text := case p->>'plan_id' when 'lite' then 'starter'
                           when 'max' then 'business' else p->>'plan_id' end;
        new_credits integer := (p->>'monthly_credits')::integer;
        new_cents integer := coalesce((p->>'list_cents')::integer,(p->>'cents')::integer);
        new_interval text := p->>'billing_interval';
        credit_diff integer;
        effective_diff integer;
      begin
        if new_plan not in ('starter','pro','business','ultra')
           or new_credits is null or new_credits<=0
           or new_cents is null or new_cents<=0
           or new_interval not in ('monthly','annual') then
          return rejected;
        end if;
        -- Out-of-order guard: an older subscription.updated must never
        -- rewrite a newer snapshot or re-grant a credit difference.
        if s.status_at is not null and stamp < s.status_at then
          return '{"ok":true,"ignored":"out_of_order"}';
        end if;
        -- Dedupe on the Polar event id. A redelivery with a fresh event
        -- id is still safe: credit_diff is computed against the current
        -- snapshot, so a replayed change has diff 0 and grants nothing.
        -- (A content dedupe_key would wrongly drop legitimate later
        -- changes in the same period, e.g. schedule-then-cancel pending.)
        insert into public.polar_events values(p->>'event_id',kind,null,c.attempt,stamp)
          on conflict do nothing;
        if not found then return '{"ok":true,"duplicate":true}'; end if;
        -- Scheduled (pending) plan change: store it, do NOT apply early.
        -- The snapshot/allowance move when the renewal order.paid for the
        -- pending product arrives (see order.paid handling below).
        if (p->>'pending_plan_id') is not null
           and (p->>'pending_product_id') is not null
           and coalesce((p->>'pending_list_cents')::integer,0) > 0
           and coalesce((p->>'pending_monthly_credits')::integer,0) > 0
           and (p->>'pending_billing_interval') in ('monthly','annual') then
          update public.polar_subscriptions
            set status=coalesce(p->>'status',status), status_at=stamp,
                cancel_at_end=coalesce((p->>'cancel_at_end')::boolean,cancel_at_end),
                pending_plan=case p->>'pending_plan_id' when 'lite' then 'starter'
                               when 'max' then 'business' else p->>'pending_plan_id' end,
                pending_billing_interval=p->>'pending_billing_interval',
                pending_product_id=(p->>'pending_product_id')::uuid,
                pending_cents=(p->>'pending_list_cents')::integer,
                pending_monthly_credits=(p->>'pending_monthly_credits')::integer
            where subscription_id=sid;
          return '{"ok":true,"pending":true}';
        end if;
        credit_diff := new_credits - c.monthly_credits;
        -- P1-01: freeze the open cycle's granted total BEFORE the snapshot
        -- moves, so a later downgrade cannot shrink the expiry basis and a
        -- downgrade-then-upgrade cannot grant the same allowance twice.
        if s.cycle_start is not null then
          perform public.jevexa_cycle_materialize(sid);
        end if;
        update public.polar_checkouts
          set product_id=(p->>'product_id')::uuid, plan=new_plan,
              billing_interval=new_interval, cents=new_cents,
              monthly_credits=new_credits
          where attempt=c.attempt;
        if credit_diff>0 and not s.revoked and s.paid_end>now() and s.cycle_start is not null then
          -- Grant only the part of the new allowance not already granted
          -- this cycle (initial grant + earlier upgrade differences).
          effective_diff := least(credit_diff, greatest(0, new_credits - coalesce(
            (select cycle_granted from public.polar_subscriptions
              where subscription_id=sid), 0)));
          if effective_diff>0 then
            insert into public.credit_transactions(user_id,amount,type,description,reference)
              values(uid,effective_diff,'purchase','Polar plan upgrade credit difference',
                'polar:plan-change:'||(p->>'event_id'));
            update public.user_credits
              set balance=balance+effective_diff, plan=new_plan,
                  monthly_allowance=new_credits, updated_at=now()
              where user_id=uid;
            if to_regclass('public.profiles') is not null then
              update public.profiles set plan=new_plan where id=uid;
            end if;
            update public.polar_subscriptions
              set cycle_granted=coalesce(cycle_granted,0)+effective_diff
              where subscription_id=sid;
          end if;
        end if;
        -- Downgrade semantics: snapshot moves now (renewal validates
        -- against the new product), wallet plan/allowance and balance
        -- are NOT clawed back mid-cycle; jevexa_polar_cycle applies the
        -- lower allowance at the next cycle boundary.
        update public.polar_subscriptions
          set status=coalesce(p->>'status',status), status_at=stamp,
              pending_plan=null, pending_billing_interval=null,
              pending_product_id=null, pending_cents=null,
              pending_monthly_credits=null,
              cancel_at_end=coalesce((p->>'cancel_at_end')::boolean,cancel_at_end)
          where subscription_id=sid;
        perform public.jevexa_polar_cycle(sid,now());
        return ok;
      end;
    end if;
  end if;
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

  -- Renewal for a scheduled pending plan: validate against the pending
  -- snapshot WITHOUT mutating anything. The snapshot copy happens only
  -- after validation + event dedupe below, so a rejected or duplicate
  -- order.paid can never consume the pending change.
  if kind='order.paid' and sid is not null then
    select * into s from public.polar_subscriptions
      where subscription_id=sid and user_id=uid for update;
    pending_match := found and s.pending_product_id is not null
      and s.pending_product_id=(p->>'product_id')::uuid
      and s.pending_cents is not null and s.pending_monthly_credits is not null;
  end if;

  if pending_match then
    select * into c from public.polar_checkouts
      where attempt=s.attempt and user_id=uid for update;
  else
    select * into c from public.polar_checkouts where user_id=uid
      and product_id=(p->>'product_id')::uuid
      and attempt=coalesce(attempt_id,(select attempt from public.polar_subscriptions where subscription_id=sid),
        (select attempt from public.polar_checkouts where checkout_id=cid)) for update;
  end if;
  if not found or (cid is not null and c.checkout_id is not null and cid<>c.checkout_id) then return rejected; end if;
  if kind='order.paid' and ((p->>'order_id') is null
    or (p->>'cents')::integer is distinct from (case when pending_match then s.pending_cents else c.cents end)
    or p->>'interval' is distinct from (case when (case when pending_match then s.pending_billing_interval else c.billing_interval end)='annual' then 'year' else 'month' end)
    or start_at is null or end_at is null or end_at<=start_at or start_at>now()+interval '5 minutes'
    or end_at-start_at > (case when (case when pending_match then s.pending_billing_interval else c.billing_interval end)='annual' then interval '367 days' else interval '32 days' end))
    then return rejected; end if;
  insert into public.polar_events values(p->>'event_id',kind,(p->>'order_id')::uuid,c.attempt,stamp)
    on conflict do nothing;
  if not found then return '{"ok":true,"duplicate":true}'; end if;
  if kind='checkout.updated' then
    update public.polar_checkouts set status=p->>'status',status_at=stamp
      where attempt=c.attempt and (status_at is null or status_at<stamp) and not paid;
    return ok;
  end if;
  if pending_match and kind='order.paid' then
    update public.polar_checkouts
      set product_id=s.pending_product_id, plan=s.pending_plan,
          billing_interval=s.pending_billing_interval,
          cents=s.pending_cents, monthly_credits=s.pending_monthly_credits
      where attempt=s.attempt;
    update public.polar_subscriptions
      set pending_plan=null, pending_billing_interval=null,
          pending_product_id=null, pending_cents=null,
          pending_monthly_credits=null
      where subscription_id=sid;
    select * into c from public.polar_checkouts where attempt=s.attempt;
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

revoke all on function public.jevexa_polar(jsonb) from public, anon, authenticated;
grant execute on function public.jevexa_polar(jsonb) to service_role;

-- 5) Refund/dispute RPC: reversal basis is the full cycle grant ------------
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
      -- P1-01: attribute the reversal to the FULL cycle grant (initial
      -- grant + upgrade differences), tracked per cycle. The checkout-level
      -- reversed_credits counter spans cycles and must not suppress a
      -- reversal in a later cycle, nor allow the same credits twice.
      perform public.jevexa_cycle_materialize(v_s.subscription_id);
      select * into v_s from public.polar_subscriptions
        where subscription_id = v_s.subscription_id;
      v_cycle_grant := public.jevexa_cycle_grant(v_s.subscription_id);
      v_consumed := public.jevexa_cycle_consumed(v_s.subscription_id);
      v_already_reversed := public.jevexa_cycle_reversed(v_s.subscription_id);
      v_remaining_grant := greatest(0, v_cycle_grant - v_consumed - v_already_reversed);
      v_available_monthly := greatest(0, coalesce(v_wallet, 0) - coalesce(v_topup, 0));

      -- v_target_reversal is the TOTAL reversal entitlement for this cycle;
      -- only the increment above v_already_reversed is reversed now.
      v_target_reversal := case
        when v_is_full then greatest(0, v_cycle_grant - v_consumed)
        when v_c.cents > 0 then least(greatest(0, v_cycle_grant - v_consumed), round(v_cycle_grant * (v_effective_refund_cents::numeric / v_c.cents::numeric), 2))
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
      update public.polar_subscriptions
        set cycle_reversed = cycle_reversed + v_reverse
        where subscription_id = v_s.subscription_id;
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

insert into public.applied_migrations (version, filename, notes)
values (
  '20261224000400',
  'supabase/migrations/20261224000400_polar_cycle_grants.sql',
  'P1-01 cycle grant tracking (cycle_granted/cycle_reversed/cycle_usage_baseline): upgrade differences expire at reset, downgrade-upgrade cannot double grant, refund reversals tracked per cycle'
)
on conflict (version) do nothing;

notify pgrst, 'reload schema';
commit;
