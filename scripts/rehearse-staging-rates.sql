-- Local review only. The three-argument RPC stays untouched. No defaults on the
-- new overload so existing callers cannot match both signatures. Review the
-- original function and PostgREST resolution before any hosted change.
begin;
set local lock_timeout = '3s';
set local statement_timeout = '20s';
do $$
begin
  if to_regprocedure('public.jevexa_credit_settle(uuid,uuid,integer)') is null
     or to_regprocedure('public.jevexa_credit_settle(uuid,uuid,integer,integer,jsonb)') is not null then
    raise exception 'Unexpected settlement signature. Stop for review.';
  end if;
  if exists (select 1 from public.credit_reservations where status = 'reserved') then
    raise exception 'Open reservation. Stop for review.';
  end if;
end $$;

-- Only the current application price rows from complete_credit_and_saas_schema.sql.
insert into public.jevexa_service_pricing
  (service_key, display_name, integration_status, fixed_credits, credits_per_1000_tokens, enabled)
values
  ('ai_chat', 'AI Chat — Lite', 'available', 1, null, true),
  ('ai_chat_pro', 'AI Chat — Pro', 'available', 3, null, true),
  ('ai_chat_max', 'AI Chat — Max', 'available', 18, null, true),
  ('ai_chat_ultra', 'AI Chat — Ultra', 'available', 18, null, true),
  ('content_generation', 'Content Generation', 'available', null, 1, true),
  ('email_outreach', 'Email & Outreach AI', 'available', null, 1, true),
  ('mini_crm', 'Mini CRM', 'available', null, 1, true),
  ('document_ocr', 'Document AI & OCR', 'available', null, 1, true),
  ('social_assistant', 'Social Media Assistant', 'available', null, 1, true),
  ('business_analytics', 'Business Analytics', 'available', null, 1, true),
  ('workflow_automation', 'Workflow Automation', 'available', null, 1, true),
  ('data_management', 'Data Management', 'available', null, 1, true)
on conflict (service_key) do update
set display_name = excluded.display_name,
    integration_status = excluded.integration_status,
    fixed_credits = excluded.fixed_credits,
    credits_per_1000_tokens = excluded.credits_per_1000_tokens,
    enabled = excluded.enabled,
    updated_at = now();

create function public.jevexa_credit_settle(
  p_user_id uuid,
  p_request_id uuid,
  p_usage_tokens integer,
  p_extra_credits integer,
  p_metadata jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_balance integer;
  v_charge integer;
  v_extra integer;
  v_applied_extra integer;
  v_total_charged integer;
  v_available_after_base integer;
  v_metadata jsonb;
  v_reservation public.credit_reservations%rowtype;
begin
  if p_usage_tokens is null or p_usage_tokens < 1 or p_usage_tokens > 50000 then
    raise exception 'Invalid measured provider usage';
  end if;

  select balance into v_balance from public.user_credits
  where user_id = p_user_id for update;
  if not found then raise exception 'Credit account is not provisioned'; end if;

  select * into v_reservation from public.credit_reservations
  where user_id = p_user_id and request_id = p_request_id for update;
  if not found then raise exception 'Credit reservation was not found'; end if;

  if v_reservation.status = 'settled' then
    v_applied_extra := coalesce((v_reservation.provider_usage->>'extra_credits')::integer, 0);
    return pg_catalog.jsonb_build_object(
      'ok', true, 'duplicate', true, 'charged_credits', v_reservation.charged_credits,
      'extra_credits_charged', v_applied_extra,
      'total_charged_credits', v_reservation.charged_credits + v_applied_extra,
      'balance', v_balance
    );
  end if;
  if v_reservation.status <> 'reserved' then
    raise exception 'Credit reservation is no longer active';
  end if;

  if v_reservation.fixed_credits is not null then
    v_charge := v_reservation.fixed_credits;
  elsif v_reservation.credits_per_1000_tokens is not null then
    v_charge := greatest(1, pg_catalog.ceil(
      p_usage_tokens::numeric * v_reservation.credits_per_1000_tokens / 1000
    )::integer);
  else
    raise exception 'Service pricing is not configured';
  end if;

  if v_charge > v_reservation.reserved_credits then
    v_charge := v_reservation.reserved_credits;
  end if;

  v_available_after_base := v_balance + v_reservation.reserved_credits - v_charge;
  v_extra := greatest(0, coalesce(p_extra_credits, 0));
  v_applied_extra := least(v_extra, greatest(0, v_available_after_base));
  v_total_charged := v_charge + v_applied_extra;
  v_metadata := coalesce(p_metadata, '{}'::jsonb)
    || pg_catalog.jsonb_build_object(
      'total_tokens', p_usage_tokens,
      'base_credits', v_charge,
      'extra_credits', v_applied_extra
    );

  update public.user_credits
  set balance = v_available_after_base - v_applied_extra,
      updated_at = pg_catalog.now()
  where user_id = p_user_id
  returning balance into v_balance;

  update public.credit_reservations
  set status = 'settled', charged_credits = v_charge,
      provider_usage = v_metadata,
      completed_at = pg_catalog.now()
  where id = v_reservation.id;

  insert into public.credit_transactions
    (user_id, amount, description, type, reference, service, status, request_id, metadata)
  values
    (p_user_id, -v_total_charged, 'AI chatbot usage', 'usage',
     'usage:' || p_request_id::text, v_reservation.service, 'settled',
     p_request_id, v_metadata);

  return pg_catalog.jsonb_build_object(
    'ok', true, 'duplicate', false, 'charged_credits', v_charge,
    'extra_credits_charged', v_applied_extra,
    'total_charged_credits', v_total_charged,
    'balance', v_balance, 'total_tokens', p_usage_tokens
  );
end;
$$;
revoke all on function public.jevexa_credit_settle(uuid,uuid,integer,integer,jsonb)
  from public, anon, authenticated;
grant execute on function public.jevexa_credit_settle(uuid,uuid,integer,integer,jsonb)
  to service_role;
rollback;
