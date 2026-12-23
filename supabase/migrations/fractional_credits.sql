-- Run after polar_billing.sql. Preserve wallet values and all historical ledger rows.
--
-- DEPRECATED / DO NOT RE-APPLY (2026-12-23): this legacy baseline migration
-- (ledger version 20261205000100) defines jevexa_credit_reserve with a flat
-- 0.10-credit authorization hold. That hold was superseded by the computed
-- hold in 20261221000200_phase1_atomic_credits_and_quotas.sql (fixed credits
-- + extra + search add-ons, or estimated-token pricing with a 0.25 floor).
-- Re-applying this file after the Phase 1 migrations would regress the hold
-- and the reserve/settle/release functions, so the guard below raises an
-- exception in that case. It still runs as baseline step 11 on a fresh /
-- restored database (before 20261221000200 exists), where the dated
-- migrations then replace these functions in order. Chosen over mirroring
-- the computed hold here: duplicating that logic in a legacy baseline risks
-- the two copies drifting apart, while the guard cannot silently regress.
do $jevexa_deprecated_guard$
begin
  if pg_catalog.to_regclass('public.applied_migrations') is not null
     and exists (
       select 1 from public.applied_migrations
       where version >= '20261221000200'
     ) then
    raise exception 'fractional_credits.sql is deprecated and must not be re-applied after 20261221000200 (computed credit hold). Apply the dated migrations in supabase/migrations/README.md order instead.';
  end if;
  if exists (
    select 1
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname = 'jevexa_credit_reserve'
      and p.prosrc like '%v_search_count%'
  ) then
    raise exception 'fractional_credits.sql is deprecated: the computed-hold jevexa_credit_reserve from 20261221000200 is already installed and must not be regressed to the flat 0.10 hold.';
  end if;
end
$jevexa_deprecated_guard$;

begin;
set local lock_timeout = '4s';
set local statement_timeout = '30s';

-- Dependent aliases have no storage. Recreate with invoker security in this transaction.
drop view if exists public.jevexa_credit_reservations, public.jevexa_credit_ledger, public.jevexa_user_credits;
alter table public.user_credits alter column balance type numeric(22,2);
alter table public.credit_transactions alter column amount type numeric(22,2);
alter table public.credit_reservations
  alter column reserved_credits type numeric(22,2),
  alter column charged_credits type numeric(22,2),
  alter column credits_per_1000_tokens type numeric(8,2);
alter table public.jevexa_service_pricing alter column credits_per_1000_tokens type numeric(8,2);
alter table public.polar_subscriptions alter column prior_debits type numeric(22,2);

create view public.jevexa_user_credits with (security_invoker=true) as
 select * from public.user_credits;
create view public.jevexa_credit_ledger with (security_invoker=true) as
 select * from public.credit_transactions;
create view public.jevexa_credit_reservations with (security_invoker=true) as
 select * from public.credit_reservations;
revoke all on public.jevexa_user_credits,public.jevexa_credit_ledger,public.jevexa_credit_reservations from public,anon,authenticated;
grant select on public.jevexa_user_credits,public.jevexa_credit_ledger,public.jevexa_credit_reservations to authenticated,service_role;

CREATE OR REPLACE FUNCTION public.jevexa_credit_release(p_user_id uuid, p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_balance numeric;
  v_reservation public.credit_reservations%rowtype;
begin
  select balance into v_balance from public.user_credits
  where user_id = p_user_id for update;
  if not found then raise exception 'Credit account is not provisioned'; end if;

  select * into v_reservation from public.credit_reservations
  where user_id = p_user_id and request_id = p_request_id for update;
  if not found then raise exception 'Credit reservation was not found'; end if;

  if v_reservation.status = 'released' then
    return pg_catalog.jsonb_build_object('ok', true, 'duplicate', true, 'balance', v_balance);
  end if;

  if v_reservation.status <> 'reserved' then
    raise exception 'Settled usage cannot be released';
  end if;

  update public.user_credits
  set balance = balance + v_reservation.reserved_credits,
      updated_at = pg_catalog.now()
  where user_id = p_user_id
  returning balance into v_balance;

  update public.credit_reservations
  set status = 'released',
      charged_credits = 0,
      completed_at = pg_catalog.now()
  where id = v_reservation.id;

  return pg_catalog.jsonb_build_object('ok', true, 'duplicate', false, 'balance', v_balance);
end;
$function$;

CREATE OR REPLACE FUNCTION public.jevexa_credit_adjust(p_user_id uuid, p_request_id uuid, p_amount integer, p_type text, p_description text, p_service text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_balance numeric;
  v_existing public.credit_transactions%rowtype;
begin
  if p_user_id is null or p_request_id is null or p_amount is null or p_amount = 0
     or p_amount not between -100000000 and 100000000
     or p_type is null or p_type not in ('grant', 'refund', 'adjustment')
     or p_description is null or pg_catalog.length(pg_catalog.btrim(p_description)) = 0
     or pg_catalog.length(p_description) > 200 then
    raise exception 'Invalid credit adjustment';
  end if;

  select balance into v_balance from public.user_credits
  where user_id = p_user_id for update;
  if not found then raise exception 'Credit account is not provisioned'; end if;

  select * into v_existing from public.credit_transactions
  where user_id = p_user_id and request_id = p_request_id;
  if found then
    return pg_catalog.jsonb_build_object(
      'ok', true,
      'duplicate', true,
      'balance', v_balance,
      'amount', v_existing.amount,
      'type', v_existing.type
    );
  end if;

  if v_balance + p_amount::bigint < 0
     or v_balance + p_amount::bigint > 2147483647 then
    raise exception 'Credit adjustment would create an invalid balance';
  end if;

  update public.user_credits
  set balance = balance + p_amount, updated_at = pg_catalog.now()
  where user_id = p_user_id
  returning balance into v_balance;

  insert into public.credit_transactions (
    user_id, amount, description, type, reference, service, status, request_id
  ) values (
    p_user_id, p_amount, p_description, p_type,
    'adjustment:' || p_request_id::text, p_service, 'settled', p_request_id
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'duplicate', false,
    'balance', v_balance,
    'amount', p_amount
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.jevexa_apply_safepay_payment(p_tracker text, p_amount_minor bigint, p_currency text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_order public.billing_orders%rowtype;
  v_balance numeric;
begin
  if p_tracker is null or length(p_tracker) < 8 or p_amount_minor is null or p_amount_minor <= 0 then
    raise exception 'Invalid payment details';
  end if;

  select * into v_order
  from public.billing_orders
  where provider_order_id = p_tracker and provider = 'safepay'
  for update;

  if not found then
    raise exception 'No JEVEXA order matches this Safepay tracker';
  end if;

  if upper(v_order.currency) <> upper(p_currency)
     or pg_catalog.round(v_order.amount * 100)::bigint <> p_amount_minor then
    raise exception 'Safepay amount/currency does not match the order';
  end if;

  if v_order.status = 'paid' then
    return pg_catalog.jsonb_build_object('ok', true, 'duplicate', true, 'order_id', v_order.id);
  end if;

  if v_order.status <> 'pending' then
    raise exception 'Order is not pending';
  end if;

  insert into public.user_credits(user_id, balance, monthly_allowance, plan, updated_at)
  values (v_order.user_id, 0, 0, 'free', pg_catalog.now())
  on conflict (user_id) do nothing;

  update public.user_credits
  set balance = balance + v_order.credits,
      monthly_allowance = v_order.credits,
      plan = v_order.plan,
      updated_at = pg_catalog.now()
  where user_id = v_order.user_id
  returning balance into v_balance;

  update public.billing_orders
  set status = 'paid', paid_at = pg_catalog.now()
  where id = v_order.id;

  insert into public.credit_transactions(user_id, amount, description, type, reference)
  values (
    v_order.user_id,
    v_order.credits,
    'Safepay purchase: ' || v_order.plan || ' (' || v_order.billing_cycle || ')',
    'purchase',
    'safepay:' || p_tracker
  )
  on conflict (user_id, reference) where reference is not null do nothing;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'duplicate', false,
    'order_id', v_order.id,
    'credits_added', v_order.credits,
    'new_balance', v_balance
  );
end;
$function$;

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
  unused numeric := 0;
  debits numeric;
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
    unused := least(wallet, greatest(0, coalesce((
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

CREATE OR REPLACE FUNCTION public.jevexa_credit_reserve(p_user_id uuid, p_request_id uuid, p_service text, p_estimated_tokens integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_balance numeric;
  v_reserved numeric;
  v_recent_requests integer;
  v_existing public.credit_reservations%rowtype;
  v_pricing public.jevexa_service_pricing%rowtype;
begin
  if p_user_id is null or p_request_id is null then
    raise exception 'User and idempotency request ID are required';
  end if;

  select balance into v_balance
  from public.user_credits
  where user_id = p_user_id
  for update;

  if not found then
    raise exception 'Credit account is not provisioned';
  end if;

  select * into v_existing
  from public.credit_reservations
  where user_id = p_user_id and request_id = p_request_id;

  if found then
    return pg_catalog.jsonb_build_object(
      'ok', true,
      'duplicate', true,
      'status', v_existing.status,
      'reserved_credits', v_existing.reserved_credits,
      'charged_credits', v_existing.charged_credits,
      'balance', v_balance
    );
  end if;

  select pg_catalog.count(*) into v_recent_requests
  from public.credit_reservations
  where user_id = p_user_id
    and created_at > pg_catalog.now() - interval '1 minute';
  if v_recent_requests >= 30 then
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'rate_limited');
  end if;

  select * into v_pricing from public.jevexa_service_pricing
  where service_key = p_service and enabled
    and integration_status in ('available', 'partial')
  for share;

  if not found then
    raise exception 'Service is unavailable';
  end if;

  -- An authorization hold only. The Worker settles exact usage after completion.
  v_reserved := 0.10;

  if v_balance < v_reserved then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'error', 'insufficient_credits',
      'required_credits', v_reserved,
      'available_credits', v_balance
    );
  end if;

  update public.user_credits
  set balance = balance - v_reserved, updated_at = pg_catalog.now()
  where user_id = p_user_id
  returning balance into v_balance;

  insert into public.credit_reservations (
    user_id, request_id, service, reserved_credits,
    fixed_credits, credits_per_1000_tokens, status
  ) values (
    p_user_id, p_request_id, p_service, v_reserved,
    v_pricing.fixed_credits, v_pricing.credits_per_1000_tokens, 'reserved'
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'duplicate', false,
    'status', 'reserved',
    'reserved_credits', v_reserved,
    'balance', v_balance
  );
end;
$function$;
CREATE OR REPLACE FUNCTION public.jevexa_credit_settle(p_user_id uuid, p_request_id uuid, p_usage_tokens integer, p_extra_credits integer DEFAULT 0, p_metadata jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_balance numeric;
  v_charge numeric;
  v_applied_extra numeric := 0;
  v_metadata jsonb;
  v_reservation public.credit_reservations%rowtype;
  v_tokens integer;
  v_description text;
begin
  v_tokens := p_usage_tokens;
  if v_tokens is null or v_tokens < 0 then raise exception 'Invalid usage'; end if;

  select balance into v_balance from public.user_credits
  where user_id = p_user_id for update;
  if not found then raise exception 'Credit account is not provisioned'; end if;

  select * into v_reservation from public.credit_reservations
  where user_id = p_user_id and request_id = p_request_id for update;
  if not found then raise exception 'Credit reservation was not found'; end if;

  if v_reservation.status = 'settled' then
    v_applied_extra := coalesce((v_reservation.provider_usage->>'extra_credits')::integer, 0);
    return pg_catalog.jsonb_build_object(
      'ok', true,
      'duplicate', true,
      'charged_credits', v_reservation.charged_credits,
      'extra_credits_charged', v_applied_extra,
      'total_charged_credits', v_reservation.charged_credits + v_applied_extra,
      'balance', v_balance
    );
  end if;

  if v_reservation.status <> 'reserved' then
    raise exception 'Credit reservation is no longer active';
  end if;

  -- Only the service role can submit a charge. Do not silently round, cap or
  -- split it into two transactions. Preserve pre-migration duplicate receipts.
  v_charge := (p_metadata->>'charged_credits')::numeric;
  if v_charge is null or v_charge < 0.10 or v_charge > 2147483647
      or round(v_charge,2) <> v_charge or coalesce(p_extra_credits,0) <> 0 then
    raise exception 'Invalid measured charge';
  end if;
  if v_charge > v_balance + v_reservation.reserved_credits then
    perform public.jevexa_credit_release(p_user_id,p_request_id);
    return jsonb_build_object('ok',false,'error','insufficient_credits');
  end if;
  v_metadata := (p_metadata - 'extra_credits') || jsonb_build_object('total_tokens', v_tokens);

  update public.user_credits
  set balance = v_balance + v_reservation.reserved_credits - v_charge,
      updated_at = pg_catalog.now()
  where user_id = p_user_id
  returning balance into v_balance;

  update public.credit_reservations
  set status = 'settled',
      charged_credits = v_charge,
      provider_usage = v_metadata,
      completed_at = pg_catalog.now()
  where id = v_reservation.id;

  if v_reservation.service = 'content_generation' then
    v_description := 'Content generation usage';
  elsif v_reservation.service like 'ai_chat%' then
    v_description := 'AI chat usage';
  else
    v_description := 'AI service usage';
  end if;

  insert into public.credit_transactions (
    user_id, amount, description, type, reference, service, status, request_id, metadata
  ) values (
    p_user_id,
    -v_charge,
    v_description,
    'usage',
    'usage:' || p_request_id::text,
    v_reservation.service,
    'settled',
    p_request_id,
    v_metadata
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'duplicate', false,
    'charged_credits', v_charge,
    'extra_credits_charged', v_applied_extra,
    'total_charged_credits', v_charge,
    'balance', v_balance,
    'total_tokens', v_tokens
  );
end;
$function$;

revoke all on function public.jevexa_credit_settle(uuid,uuid,integer,integer,jsonb) from public,anon,authenticated;
grant execute on function public.jevexa_credit_settle(uuid,uuid,integer,integer,jsonb) to service_role;
update public.jevexa_service_pricing set fixed_credits=null, credits_per_1000_tokens=
  case service_key when 'ai_chat_pro' then 2.5 when 'ai_chat_max' then 8 when 'ai_chat_ultra' then 8 else 1 end
  where service_key in ('ai_chat','ai_chat_pro','ai_chat_max','ai_chat_ultra');
-- Retire the integer-only quote API. The Worker computes quotes with the same policy as charges.
revoke execute on function public.jevexa_credit_quote(text,integer) from public,anon,authenticated,service_role;

-- Pseudonymous IP keys, shared across isolates. Atomic slots stop concurrent bypasses.
create table if not exists public.jevexa_guest_limits (
  ip_hash text primary key, started_at timestamptz not null default now(),
  chat smallint not null default 0, content smallint not null default 0
);
alter table public.jevexa_guest_limits enable row level security;
revoke all on public.jevexa_guest_limits from public,anon,authenticated;
create index if not exists guest_limits_started on public.jevexa_guest_limits(started_at);
create or replace function public.jevexa_guest_limit(p_hash text,p_tool text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r public.jevexa_guest_limits%rowtype;
begin
  if p_hash !~ '^[a-f0-9]{64}$' or p_tool not in ('chat','content','status') then raise exception 'Invalid guest request'; end if;
  if p_tool='status' then
    select * into r from public.jevexa_guest_limits where ip_hash=p_hash and started_at>now()-interval '24 hours';
  else
    insert into public.jevexa_guest_limits(ip_hash) values(p_hash) on conflict do nothing;
    select * into r from public.jevexa_guest_limits where ip_hash=p_hash for update;
    if r.started_at<=now()-interval '24 hours' then
      r.chat:=0; r.content:=0; r.started_at:=now();
    end if;
    if (p_tool='chat' and r.chat>=3) or (p_tool='content' and r.content>=3) then
      return jsonb_build_object('denied',true,'startedAt',extract(epoch from r.started_at)*1000);
    end if;
    update public.jevexa_guest_limits set chat=r.chat+(p_tool='chat')::int,
      content=r.content+(p_tool='content')::int, started_at=r.started_at where ip_hash=p_hash returning * into r;
  end if;
  return jsonb_build_object('chat',coalesce(r.chat,0),'content',coalesce(r.content,0),'startedAt',coalesce(extract(epoch from r.started_at)*1000,0));
end;
$$;
revoke all on function public.jevexa_guest_limit(text,text) from public,anon,authenticated;
grant execute on function public.jevexa_guest_limit(text,text) to service_role;
notify pgrst,'reload schema';
commit;
