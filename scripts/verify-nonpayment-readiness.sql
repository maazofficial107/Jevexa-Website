-- Non-payment preflight only. Run after explicit target approval and base schema checks.
-- Requires existing rate and reservation tables. Stop on any error or non-ok row.
-- No user identifiers or transaction details are returned.
begin transaction isolation level repeatable read read only;
set local lock_timeout = '2s';
set local statement_timeout = '15s';
with expected(service_key, display_name, integration_status, fixed_credits, credits_per_1000_tokens, enabled) as (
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
), checks as (
  select 'rate/' || e.service_key as item, case
    when p.service_key is null then 'missing'
    when (p.integration_status::text,p.fixed_credits,p.credits_per_1000_tokens,p.enabled)
      is distinct from (e.integration_status,e.fixed_credits,e.credits_per_1000_tokens,e.enabled) then 'review'
    else 'ok' end as result
  from expected e left join public.jevexa_service_pricing p using(service_key)
  union all
  select 'open reservations', case when exists (
    select from public.credit_reservations where status='reserved'
  ) then 'stop' else 'ok' end
  union all
  select 'settlement/' || f.signature, case
    when p.oid is null then 'missing'
    when p.pronargdefaults<>0 or has_function_privilege('anon',p.oid,'EXECUTE')
      or has_function_privilege('authenticated',p.oid,'EXECUTE')
      or not has_function_privilege('service_role',p.oid,'EXECUTE') then 'review'
    else 'ok' end
  from (values ('uuid,uuid,integer'),('uuid,uuid,integer,integer,jsonb')) f(signature)
  left join pg_proc p on p.oid=to_regprocedure('public.jevexa_credit_settle('||f.signature||')')
  union all
  select 'CRM timestamp trigger', case when exists (
    select from pg_trigger where tgrelid=to_regclass('public.crm_leads')
      and tgname='trigger_crm_leads_updated_at' and tgenabled in ('O','A')
      and tgfoid=to_regprocedure('public.handle_crm_leads_updated_at()')
  ) then 'ok' else 'review' end
)
select item,result from checks order by item;
rollback;
