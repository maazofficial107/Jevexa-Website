-- 2026-12-28: Batch A money gaps + Phase 3 reconciliation (migration #32).
-- NOT applied by the authoring batch; coordinator/owner applies after a
-- verified backup, after #31 (20261228000100). Worker code is compatible
-- before and after (reconciliation RPC absence is a guarded skip; extra
-- jsonb flags are ignored by older Worker code). No prices, credits,
-- tiers, multipliers or allowances change. Image flag untouched.
--
-- Fixes on top of #31: refund/dispute for an unknown order parks even
-- when the subscription matches (never claws the current cycle); pending
-- replay also matches checkout_id; old-cycle attribution when cycle_start
-- is null / period already ended, with old-cycle dispute-won restore;
-- dispute-won judged on the order's own refunded_cents, not the checkout
-- cumulative counter; net-paid basis falls back to the event net_amount
-- for legacy orders; Boost linked checkout blocks a second checkout for
-- 30 minutes; stale subscription.revoked cannot revoke a renewed period;
-- paid order after revocation alerts instead of silent ok; reconciliation
-- dead-letters stale pending adjustments and alerts on Polar paid orders
-- unknown to polar_orders (alert-only, never auto-grants).
begin;
set local lock_timeout = '4s';
set local statement_timeout = '60s';

do $$
begin
  if pg_catalog.to_regclass('public.applied_migrations') is null then
    raise exception 'applied_migrations missing: apply the ledger migration first';
  end if;
  if not exists (select 1 from public.applied_migrations
                  where version = '20261228000100') then
    raise exception 'Prerequisite 20261228000100 (polar money edges) not applied';
  end if;
  if pg_catalog.to_regclass('public.polar_orders') is null
     or pg_catalog.to_regclass('public.polar_pending_adjustments') is null then
    raise exception 'polar_orders/polar_pending_adjustments missing: apply #31 first';
  end if;
end $$;

alter table public.polar_pending_adjustments
  add column if not exists dead_letter_at timestamptz;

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
  pending_rec record;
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
    -- P1: a linked, unpaid Polar checkout stays payable well past one
    -- minute, so it blocks a second subscription checkout for 30 minutes.
    -- Unlinked rows (URL never returned) block only the in-flight minute.
    if exists(select 1 from public.polar_subscriptions where user_id=uid and not revoked and paid_end>now())
      then return '{"ok":false,"reason":"active_subscription"}'; end if;
    if exists(select 1 from public.polar_checkouts where user_id=uid and (
        created_at>now()-interval '1 minute'
        or (checkout_id is not null and not paid
            and created_at>now()-interval '30 minutes')))
      then return '{"ok":false,"reason":"recent_checkout"}'; end if;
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
  if not found then
    -- P1: a refund/dispute parked after the first grant's replay scan
    -- must still apply on redelivery of order.paid.
    if kind='order.paid' and (p->>'order_id') is not null then
      for pending_rec in
        select * from public.polar_pending_adjustments
        where applied_at is null and (order_id=(p->>'order_id')::uuid
          or (cid is not null and checkout_id=cid))
        order by occurred asc, created_at asc
        for update
      loop
        perform public.jevexa_polar_adjust(pending_rec.payload);
        update public.polar_pending_adjustments
          set applied_at=now() where event_id=pending_rec.event_id;
      end loop;
    end if;
    return '{"ok":true,"duplicate":true}';
  end if;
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
  if s.revoked then
    -- Batch A: a paid period arriving after revocation is stranded money,
    -- never a silent ok. Alert once (queue dedups category+event_id) and
    -- flag it for the Worker; granting is an operator decision because a
    -- revoked Polar subscription should not renew.
    if kind='order.paid' and end_at is not null and end_at>now()
       and (s.paid_end is null or start_at>=s.paid_end) then
      perform public.jevexa_polar_enqueue_alert('critical','stranded_revoked_order',
        'Paid order for revoked subscription '||sid::text||' requires review',
        p->>'event_id', uid, sid, (p->>'order_id')::uuid, p);
      return '{"ok":true,"stranded_revoked":true}';
    end if;
    -- A newer explicit reactivation with a live paid period un-revokes.
    if kind in ('subscription.active','subscription.uncanceled')
       and (s.status_at is null or stamp>s.status_at)
       and s.paid_end is not null and s.paid_end>now() then
      update public.polar_subscriptions
        set revoked=false, status='active', status_at=stamp,
            next_reset=coalesce(next_reset, s.paid_start)
        where subscription_id=sid;
      perform public.jevexa_polar_cycle(sid,now());
      return ok;
    end if;
    return ok;
  end if;
  -- Batch A: a stale subscription.revoked replay (occurred before the
  -- current paid period was extended) must not revoke live access. It
  -- applies only when it is not older than the last status, or its
  -- ended_at covers the whole current paid period.
  if s.status_at is null or stamp>=s.status_at
     or (kind='subscription.revoked'
         and ((p->>'ended_at')::timestamptz is null or s.paid_end is null
              or (p->>'ended_at')::timestamptz>=s.paid_end)) then
    update public.polar_subscriptions set status=case
      when kind='subscription.revoked'
           and ((p->>'ended_at')::timestamptz is null or s.paid_end is null
                or (p->>'ended_at')::timestamptz>=s.paid_end) then 'revoked'
      when kind='subscription.canceled' then 'canceled' else p->>'status' end,
      status_at=greatest(coalesce(s.status_at,stamp),stamp),
      cancel_at_end=kind='subscription.canceled' or coalesce((p->>'cancel_at_end')::boolean,false),
      revoked=(kind='subscription.revoked'
               and ((p->>'ended_at')::timestamptz is null or s.paid_end is null
                    or (p->>'ended_at')::timestamptz>=s.paid_end))
              or coalesce((p->>'ended_at')::timestamptz<=now()
                          and (s.paid_end is null
                               or (p->>'ended_at')::timestamptz>=s.paid_end),false)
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
  if kind='order.paid' then
    -- P1: order-level money record. paid_cents is the net amount actually
    -- paid (after discount); refund maths must use it, not list price.
    insert into public.polar_orders(order_id, attempt, subscription_id, user_id,
      kind, list_cents, paid_cents, discount_cents, tax_cents, total_cents,
      period_start, period_end, cycle_start)
    values ((p->>'order_id')::uuid, c.attempt, sid, uid, 'subscription',
      (p->>'cents')::integer,
      coalesce((p->>'paid_cents')::integer, (p->>'cents')::integer),
      coalesce((p->>'discount_cents')::integer, 0),
      coalesce((p->>'tax_cents')::integer, 0),
      coalesce((p->>'total_cents')::integer, (p->>'paid_cents')::integer, (p->>'cents')::integer),
      start_at, end_at, start_at)
    on conflict (order_id) do nothing;
    -- P1: replay refund/dispute events that arrived before order.paid.
    for pending_rec in
      select * from public.polar_pending_adjustments
      where applied_at is null and (order_id=(p->>'order_id')::uuid
          or (cid is not null and checkout_id=cid))
      order by occurred asc, created_at asc
      for update
    loop
      perform public.jevexa_polar_adjust(pending_rec.payload);
      update public.polar_pending_adjustments
        set applied_at=now() where event_id=pending_rec.event_id;
    end loop;
  end if;
  return ok;
end $$;

revoke all on function public.jevexa_polar(jsonb) from public, anon, authenticated;
grant execute on function public.jevexa_polar(jsonb) to service_role;

create or replace function public.jevexa_boost(p jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  uid uuid := (p->>'user_id')::uuid;
  aid uuid := (p->>'attempt')::uuid;
  cid uuid := (p->>'checkout_id')::uuid;
  oid uuid := (p->>'order_id')::uuid;
  c public.polar_boost_checkouts;
  pending_rec record;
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
    -- Batch A: same 30-minute linked-checkout guard as subscriptions; a
    -- linked unpaid Boost checkout stays payable past one minute.
    if exists(select 1 from public.polar_boost_checkouts where user_id=uid
      and paid_at is null and (created_at>now()-interval '1 minute'
        or (checkout_id is not null and created_at>now()-interval '30 minutes')))
      then return '{"ok":false,"reason":"recent_checkout"}'; end if;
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
    if c.order_id = oid then
      for pending_rec in
        select * from public.polar_pending_adjustments
        where applied_at is null and (order_id=oid or (cid is not null and checkout_id=cid))
        order by occurred asc, created_at asc
        for update
      loop
        perform public.jevexa_polar_adjust(pending_rec.payload);
        update public.polar_pending_adjustments
          set applied_at=now() where event_id=pending_rec.event_id;
      end loop;
      return '{"ok":true,"duplicate":true}';
    end if;
    if c.paid_at is not null then return rejected; end if;
    update public.polar_boost_checkouts set paid_at=now(), order_id=oid, event_id=p->>'event_id'
      where attempt=c.attempt;
    update public.user_credits set balance=balance+c.credits,
      topup_remaining=topup_remaining+c.credits, updated_at=now() where user_id=uid;
    insert into public.credit_transactions(user_id,amount,type,description,reference)
      values(uid,c.credits,'purchase',initcap(c.pack)||' Boost','polar:boost:'||oid);
    insert into public.polar_orders(order_id, attempt, subscription_id, user_id,
      kind, list_cents, paid_cents, discount_cents, tax_cents, total_cents)
    values (oid, c.attempt, null, uid, 'boost', c.cents,
      coalesce((p->>'paid_cents')::integer, c.cents),
      coalesce((p->>'discount_cents')::integer, 0),
      coalesce((p->>'tax_cents')::integer, 0),
      coalesce((p->>'total_cents')::integer, (p->>'paid_cents')::integer, c.cents))
    on conflict (order_id) do nothing;
    for pending_rec in
      select * from public.polar_pending_adjustments
      where applied_at is null and (order_id=oid or (cid is not null and checkout_id=cid))
      order by occurred asc, created_at asc
      for update
    loop
      perform public.jevexa_polar_adjust(pending_rec.payload);
      update public.polar_pending_adjustments
        set applied_at=now() where event_id=pending_rec.event_id;
    end loop;
    return ok;
  end if;
  return rejected;
end $$;
revoke all on function public.jevexa_boost(jsonb) from public, anon, authenticated;
grant execute on function public.jevexa_boost(jsonb) to service_role;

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
  v_o public.polar_orders;
  v_basis integer := 0;
  v_restore numeric := 0;
  v_checkout_id uuid := nullif(p->>'checkout_id', '')::uuid;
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
    return public.jevexa_polar_enqueue_alert(
      coalesce(p->>'severity', 'warning'),
      coalesce(p->>'category', 'polar_anomaly'),
      coalesce(p->>'summary', 'Polar billing event requires review'),
      v_event_id, v_uid, v_sub_id, v_order_id, p
    ) || pg_catalog.jsonb_build_object('alerted', true);
  end if;

  if v_event_id is null then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'missing_event_id');
  end if;

  if v_kind in ('order.refunded', 'chargeback.created', 'dispute.created', 'dispute.updated') then
    -- P1: order-level record first; it carries the net paid basis and the
    -- exact cycle this order funded.
    if v_order_id is not null then
      select * into v_o from public.polar_orders where order_id = v_order_id for update;
    end if;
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

    if v_o.order_id is not null and v_o.kind = 'subscription' then
      select * into v_c from public.polar_checkouts where attempt = v_o.attempt for update;
    end if;

    -- 2. HI-01: If no subscription match, look up purchase-specific Boost order
    if (not found or v_o.kind = 'boost') and v_order_id is not null then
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

        -- P1: dispute won restores credits the dispute reversed.
        if v_kind = 'dispute.updated' and v_dispute_status in ('won', 'closed_won', 'dismissed') then
          v_basis := least(v_b.cents, coalesce(v_o.paid_cents,
            nullif((p->>'net_amount')::integer,0), v_b.cents));
          v_restore := greatest(0, coalesce(v_o.dispute_reversed_credits, 0)
            - coalesce(v_o.dispute_restored_credits, 0));
          if v_o.order_id is not null and coalesce(v_b.refunded_cents, 0) >= v_basis then
            v_restore := 0;
          end if;
          if v_restore > 0 then
            insert into public.credit_transactions (user_id, amount, type, description, reference, metadata)
            values (v_b.user_id, v_restore, 'adjustment',
              'Boost dispute won credit restore',
              'polar:dispute-restore:' || v_order_id::text || ':' || v_event_id,
              pg_catalog.jsonb_build_object('event_id', v_event_id, 'order_id', v_order_id));
            update public.user_credits
              set balance = balance + v_restore,
                  topup_remaining = topup_remaining + v_restore,
                  updated_at = now()
              where user_id = v_b.user_id;
            update public.polar_boost_checkouts
              set reversed_credits = greatest(0, reversed_credits - v_restore),
                  updated_at = now()
              where attempt = v_b.attempt;
            update public.polar_orders
              set dispute_restored_credits = dispute_restored_credits + v_restore,
                  updated_at = now()
              where order_id = v_order_id;
          end if;
          update public.polar_boost_checkouts
            set disputed = false, updated_at = now()
            where attempt = v_b.attempt;
          perform public.jevexa_polar_enqueue_alert(
            'info', v_kind,
            'Boost dispute resolved (' || v_dispute_status || ') for order ' || v_order_id::text,
            v_event_id, v_b.user_id, null, v_order_id, p
          );
          return pg_catalog.jsonb_build_object('ok', true, 'kind', 'boost', 'dispute_status', v_dispute_status, 'reversed_credits', 0, 'restored_credits', v_restore);
        end if;

        v_basis := least(v_b.cents, coalesce(v_o.paid_cents,
            nullif((p->>'net_amount')::integer,0), v_b.cents));
        v_effective_refund_cents := case
          when v_kind in ('chargeback.created', 'dispute.created') then v_basis
          when v_kind = 'dispute.updated' and v_dispute_status in ('lost', 'accepted') then v_basis
          else least(v_basis, greatest(v_b.refunded_cents,
            coalesce(v_o.refunded_cents, 0), v_refund_cents))
        end;

        if v_kind = 'order.refunded' then
          update public.polar_boost_checkouts
            set refunded_cents = case when v_kind = 'order.refunded' then greatest(refunded_cents, v_effective_refund_cents) else refunded_cents end,
                updated_at = now()
            where attempt = v_b.attempt;
        elsif v_kind in ('chargeback.created', 'dispute.created') or (v_kind = 'dispute.updated' and v_dispute_status not in ('won', 'closed_won', 'dismissed')) then
          update public.polar_boost_checkouts
            set disputed = true, updated_at = now()
            where attempt = v_b.attempt;
        end if;

        v_target_reversal := case
          when v_basis > 0 then round(v_b.credits::numeric * (v_effective_refund_cents::numeric / v_basis::numeric), 2)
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
        if v_o.order_id is not null then
          update public.polar_orders
            set refunded_cents = case when v_kind = 'order.refunded' then greatest(refunded_cents, v_effective_refund_cents) else refunded_cents end,
                reversed_credits = reversed_credits + v_reverse,
                dispute_reversed_credits = dispute_reversed_credits
                  + case when v_kind = 'order.refunded' then 0 else v_reverse end,
                disputed = v_kind <> 'order.refunded',
                updated_at = now()
            where order_id = v_order_id;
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

    -- 3. P1: unmatched refund/dispute arrived before order.paid. Park it
    -- for replay inside the grant transaction instead of dropping it.
    if v_c.attempt is null or v_o.kind = 'boost'
       or (v_order_id is not null and v_o.order_id is null) then
      insert into public.polar_pending_adjustments(event_id, kind, order_id,
        subscription_id, checkout_id, user_id, refunded_amount,
        dispute_status, occurred, payload)
      values (v_event_id, v_kind, v_order_id, v_sub_id, v_checkout_id, v_uid,
        v_refund_cents, v_dispute_status,
        coalesce((p->>'occurred')::timestamptz, now()), p)
      on conflict (event_id) do nothing;
      perform public.jevexa_polar_enqueue_alert(
        'critical', v_kind,
        'Parked unmatched ' || v_kind || ' event for order ' || coalesce(v_order_id::text, 'unknown'),
        v_event_id, v_uid, v_sub_id, v_order_id, p
      );
      return pg_catalog.jsonb_build_object('ok', true, 'alerted', true, 'pending', true);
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

    -- P1: refunding an order that no longer funds the current period
    -- records the refund on that order only. It must not claw back the
    -- current cycle or revoke currently-paid access. The annual funding
    -- order (period_end = paid_end) still applies to the current cycle.
    if v_o.order_id is not null and v_o.period_end is not null
       and v_o.period_end is distinct from v_s.paid_end
       and (v_o.cycle_start is distinct from v_s.cycle_start
            or v_o.period_end <= now())
       and not (v_o.cycle_start is not distinct from v_s.cycle_start
                and v_o.period_end > now()) then
      -- Dispute won on an old cycle still owes the restored credits to the
      -- wallet, but must not reinstate or touch the current cycle.
      if v_kind = 'dispute.updated'
         and v_dispute_status in ('won', 'closed_won', 'dismissed') then
        v_restore := greatest(0, coalesce(v_o.dispute_reversed_credits, 0)
          - coalesce(v_o.dispute_restored_credits, 0));
        if coalesce(v_o.refunded_cents, 0) >= least(v_c.cents,
             coalesce(v_o.paid_cents, nullif((p->>'net_amount')::integer,0), v_c.cents)) then
          v_restore := 0;
        end if;
        if v_restore > 0 then
          insert into public.credit_transactions (user_id, amount, type, description, reference, metadata)
          values (v_c.user_id, v_restore, 'adjustment',
            'Old-cycle dispute won credit restore',
            'polar:dispute-restore:' || v_order_id::text || ':' || v_event_id,
            pg_catalog.jsonb_build_object('event_id', v_event_id, 'order_id', v_order_id));
          update public.user_credits set balance = balance + v_restore, updated_at = now()
            where user_id = v_c.user_id;
          update public.polar_orders
            set dispute_restored_credits = dispute_restored_credits + v_restore,
                disputed = false, updated_at = now()
            where order_id = v_order_id;
        else
          update public.polar_orders set disputed = false, updated_at = now()
            where order_id = v_order_id;
        end if;
        return pg_catalog.jsonb_build_object('ok', true, 'kind', 'subscription',
          'reversed_credits', 0, 'restored_credits', v_restore, 'old_cycle', true);
      end if;
      update public.polar_orders
        set refunded_cents = case when v_kind = 'order.refunded'
              then greatest(refunded_cents, v_refund_cents) else refunded_cents end,
            disputed = case when v_kind = 'order.refunded' then disputed else true end,
            updated_at = now()
        where order_id = v_order_id;
      perform public.jevexa_polar_enqueue_alert(
        'warning', v_kind,
        'Old-cycle ' || v_kind || ' recorded on order ' || v_order_id::text
          || ' without touching the current cycle',
        v_event_id, v_c.user_id, v_s.subscription_id, v_order_id, p
      );
      return pg_catalog.jsonb_build_object('ok', true, 'kind', 'subscription',
        'reversed_credits', 0, 'old_cycle', true);
    end if;

    -- HI-11: dispute.updated won/dismissed reinstates active access only if not refunded and period still active
    if v_kind = 'dispute.updated' and v_dispute_status in ('won', 'closed_won', 'dismissed') then
      v_basis := least(v_c.cents, coalesce(v_o.paid_cents,
          nullif((p->>'net_amount')::integer,0), v_c.cents));
      v_restore := greatest(0, coalesce(v_o.dispute_reversed_credits, 0)
        - coalesce(v_o.dispute_restored_credits, 0));
      if v_o.order_id is not null and coalesce(v_o.refunded_cents, 0) >= v_basis then
        v_restore := 0;
      end if;
      update public.polar_checkouts
        set disputed = false, updated_at = now()
        where attempt = v_c.attempt;
      if v_restore > 0 then
        insert into public.credit_transactions (user_id, amount, type, description, reference, metadata)
        values (v_c.user_id, v_restore, 'adjustment',
          'Subscription dispute won credit restore',
          'polar:dispute-restore:' || coalesce(v_order_id::text, v_c.attempt::text) || ':' || v_event_id,
          pg_catalog.jsonb_build_object('event_id', v_event_id, 'order_id', v_order_id));
        update public.user_credits
          set balance = balance + v_restore, updated_at = now()
          where user_id = v_c.user_id;
        update public.polar_checkouts
          set reversed_credits = greatest(0, reversed_credits - v_restore),
              updated_at = now()
          where attempt = v_c.attempt;
        if v_s.cycle_start is not null and v_o.cycle_start is not distinct from v_s.cycle_start then
          update public.polar_subscriptions
            set cycle_reversed = greatest(0, cycle_reversed - v_restore)
            where subscription_id = v_s.subscription_id;
        elsif v_s.cycle_start is not null then
          update public.polar_subscriptions
            set cycle_granted = coalesce(cycle_granted, 0) + v_restore
            where subscription_id = v_s.subscription_id;
        end if;
        update public.polar_orders
          set dispute_restored_credits = dispute_restored_credits + v_restore,
              disputed = false, updated_at = now()
          where order_id = v_order_id;
      end if;
      if v_s.subscription_id is not null and coalesce(v_o.refunded_cents, v_c.refunded_cents, 0) < v_basis and v_s.paid_end > now() then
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
      return pg_catalog.jsonb_build_object('ok', true, 'kind', 'subscription', 'dispute_status', v_dispute_status, 'reinstated', coalesce(v_o.refunded_cents, v_c.refunded_cents, 0) < v_basis and v_s.paid_end > now(), 'restored_credits', v_restore);
    end if;

    v_basis := least(v_c.cents, coalesce(v_o.paid_cents,
          nullif((p->>'net_amount')::integer,0), v_c.cents));
    v_effective_refund_cents := case
      when v_kind in ('chargeback.created', 'dispute.created') then v_basis
      when v_kind = 'dispute.updated' and v_dispute_status in ('lost', 'accepted') then v_basis
      else least(v_basis, greatest(
        case when v_o.order_id is not null then v_o.refunded_cents else v_c.refunded_cents end,
        v_refund_cents))
    end;
    v_is_full := v_kind in ('chargeback.created', 'dispute.created')
      or (v_kind = 'dispute.updated' and v_dispute_status in ('lost', 'accepted'))
      or v_effective_refund_cents >= v_basis;

    if v_kind = 'order.refunded' then
      update public.polar_checkouts
        set refunded_cents = case when v_kind = 'order.refunded' then greatest(refunded_cents, v_effective_refund_cents) else refunded_cents end,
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
        when v_basis > 0 then least(greatest(0, v_cycle_grant - v_consumed), round(v_cycle_grant * (v_effective_refund_cents::numeric / v_basis::numeric), 2))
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
    if v_o.order_id is not null then
      update public.polar_orders
        set refunded_cents = case when v_kind = 'order.refunded' then greatest(refunded_cents, v_effective_refund_cents) else refunded_cents end,
            reversed_credits = reversed_credits + v_reverse,
            dispute_reversed_credits = dispute_reversed_credits
              + case when v_kind = 'order.refunded' then 0 else v_reverse end,
            disputed = v_kind <> 'order.refunded',
            updated_at = now()
        where order_id = v_order_id;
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

-- Phase 3 reconciliation (alert/dead-letter only; never grants credits).
-- kind=dead_letter: park-age guard. Pending adjustments unapplied after
--   24h (or 1h when they carry no order_id to replay against) are marked
--   dead-lettered and alerted once per event for operator review.
-- kind=seen_orders: order_ids the Worker just read from Polar as paid;
--   any id unknown to polar_orders alerts once per order (off-site or
--   stranded purchase). Known ids are a no-op.
-- kind=summary: counts for cron logging.
create or replace function public.jevexa_polar_reconcile(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
set timezone = 'UTC'
as $$
declare
  v_kind text := p->>'kind';
  v_rec record;
  v_count integer := 0;
  v_unknown jsonb := '[]'::jsonb;
  v_id uuid;
begin
  if v_kind = 'dead_letter' then
    for v_rec in
      select * from public.polar_pending_adjustments
      where applied_at is null and dead_letter_at is null
        and ((order_id is not null and created_at <= now() - interval '24 hours')
             or (order_id is null and created_at <= now() - interval '1 hour'))
      order by created_at asc
      limit 200
      for update skip locked
    loop
      update public.polar_pending_adjustments
        set dead_letter_at = now() where event_id = v_rec.event_id;
      perform public.jevexa_polar_enqueue_alert(
        'critical', 'reconciliation_dead_letter',
        'Pending Polar ' || v_rec.kind || ' dead-lettered after '
          || case when v_rec.order_id is null then '1h without order_id' else '24h unapplied' end
          || ' (order ' || coalesce(v_rec.order_id::text, 'unknown') || ')',
        'dead-letter:' || v_rec.event_id, v_rec.user_id,
        v_rec.subscription_id, v_rec.order_id, v_rec.payload);
      v_count := v_count + 1;
    end loop;
    return pg_catalog.jsonb_build_object('ok', true, 'dead_lettered', v_count);
  end if;

  if v_kind = 'seen_orders' then
    for v_id in
      select distinct value::uuid
      from pg_catalog.jsonb_array_elements_text(
        case when pg_catalog.jsonb_typeof(p->'order_ids') = 'array'
             then p->'order_ids' else '[]'::jsonb end)
      where value ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
      limit 500
    loop
      if not exists (select 1 from public.polar_orders where order_id = v_id) then
        perform public.jevexa_polar_enqueue_alert(
          'critical', 'reconciliation_unknown_order',
          'Polar reports paid order ' || v_id::text
            || ' unknown to JEVEXA ledger; possible off-site/stranded purchase',
          'reconcile:' || v_id::text, null, null, v_id, '{}'::jsonb);
        v_unknown := v_unknown || pg_catalog.jsonb_build_array(v_id);
        v_count := v_count + 1;
      end if;
    end loop;
    return pg_catalog.jsonb_build_object(
      'ok', true, 'unknown_count', v_count, 'unknown_order_ids', v_unknown);
  end if;

  if v_kind = 'summary' then
    return pg_catalog.jsonb_build_object('ok', true,
      'pending_unapplied', (select count(*) from public.polar_pending_adjustments
                             where applied_at is null),
      'dead_lettered', (select count(*) from public.polar_pending_adjustments
                         where applied_at is null and dead_letter_at is not null),
      'open_alerts', (select count(*) from public.polar_alert_queue
                       where status = 'open'));
  end if;

  return pg_catalog.jsonb_build_object('ok', false, 'error', 'unknown_kind');
end;
$$;
revoke all on function public.jevexa_polar_reconcile(jsonb) from public, anon, authenticated;
grant execute on function public.jevexa_polar_reconcile(jsonb) to service_role;

insert into public.applied_migrations (version, filename, notes)
values (
  '20261228000200',
  'supabase/migrations/20261228000200_polar_reconciliation.sql',
  'Batch A: unknown-order refund parking, checkout replay, old-cycle dispute restore, order-level dispute-won basis, Boost 30m guard, stale revoked guard, stranded revoked alert, reconciliation dead-letter/unknown-order alerts'
)
on conflict (version) do nothing;

notify pgrst, 'reload schema';
commit;
