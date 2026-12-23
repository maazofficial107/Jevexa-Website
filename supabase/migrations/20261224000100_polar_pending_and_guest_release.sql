-- 2026-12-24: F8 Polar plan-change hardening + F5 guest-try release.
-- Run AFTER 20261223000100. Backward-compatible: additive columns +
-- create-or-replace functions. Owner applies in Supabase SQL editor;
-- until applied, worker guest-release is a no-op and pending plan
-- changes keep the previous behaviour (no double grant).
begin;

alter table public.polar_subscriptions
  add column if not exists pending_plan text,
  add column if not exists pending_billing_interval text,
  add column if not exists pending_product_id uuid,
  add column if not exists pending_cents integer,
  add column if not exists pending_monthly_credits integer;

-- Guest try release: decrement a claimed try when the provider failed
-- before producing an answer. Row-locked, never below zero, only
-- inside the active 24h window.
create or replace function public.jevexa_guest_release(p_hash text, p_tool text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r public.jevexa_guest_limits%rowtype;
begin
  if p_tool not in ('chat','content') then return '{"ok":false}'; end if;
  select * into r from public.jevexa_guest_limits
    where ip_hash=p_hash and started_at>now()-interval '24 hours' for update;
  if not found then return '{"ok":true,"released":false}'; end if;
  update public.jevexa_guest_limits
    set chat=greatest(0, chat-(p_tool='chat')::int),
        content=greatest(0, content-(p_tool='content')::int)
    where ip_hash=p_hash;
  return '{"ok":true,"released":true}';
end $$;
revoke all on function public.jevexa_guest_release(text,text) from public, anon, authenticated;
grant execute on function public.jevexa_guest_release(text,text) to service_role;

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
        update public.polar_checkouts
          set product_id=(p->>'product_id')::uuid, plan=new_plan,
              billing_interval=new_interval, cents=new_cents,
              monthly_credits=new_credits
          where attempt=c.attempt;
        if credit_diff>0 and not s.revoked and s.paid_end>now() and s.cycle_start is not null then
          insert into public.credit_transactions(user_id,amount,type,description,reference)
            values(uid,credit_diff,'purchase','Polar plan upgrade credit difference',
              'polar:plan-change:'||(p->>'event_id'));
          update public.user_credits
            set balance=balance+credit_diff, plan=new_plan,
                monthly_allowance=new_credits, updated_at=now()
            where user_id=uid;
          if to_regclass('public.profiles') is not null then
            update public.profiles set plan=new_plan where id=uid;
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

insert into public.applied_migrations (version, filename, notes)
values (
  '20261224000100',
  'supabase/migrations/20261224000100_polar_pending_and_guest_release.sql',
  'F8 pending/out-of-order/dedupe plan-change guards + F5 guest try release'
)
on conflict (version) do nothing;

notify pgrst, 'reload schema';
commit;
