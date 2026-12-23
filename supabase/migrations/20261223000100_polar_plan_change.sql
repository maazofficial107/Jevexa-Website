-- 2026-12-23: Polar plan-change (upgrade/downgrade via customer portal)
-- support in jevexa_polar. Run AFTER 20261221000400. Idempotent
-- (create or replace + ledger on-conflict). Until this is applied, portal
-- plan changes are rejected with a critical alert and no double grant —
-- applying it enables end-to-end new-plan credits. Discounted orders need
-- no SQL change: polar.mjs sends list-price cents, which the existing
-- snapshot check already accepts.
begin;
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
        insert into public.polar_events values(p->>'event_id',kind,null,c.attempt,stamp)
          on conflict do nothing;
        if not found then return '{"ok":true,"duplicate":true}'; end if;
        credit_diff := new_credits - c.monthly_credits;
        update public.polar_checkouts
          set product_id=(p->>'product_id')::uuid, plan=new_plan,
              billing_interval=new_interval, cents=new_cents,
              monthly_credits=new_credits
          where attempt=c.attempt;
        if credit_diff>0 and not s.revoked and s.paid_end>now() then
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
        update public.polar_subscriptions
          set status=coalesce(p->>'status',status), status_at=stamp,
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

revoke all on function public.jevexa_polar(jsonb) from public, anon, authenticated;
grant execute on function public.jevexa_polar(jsonb) to service_role;

insert into public.applied_migrations (version, filename, notes)
values (
  '20261223000100',
  'supabase/migrations/20261223000100_polar_plan_change.sql',
  'Portal plan-change snapshot update + upgrade credit difference, event dedupe'
)
on conflict (version) do nothing;

notify pgrst, 'reload schema';
commit;
