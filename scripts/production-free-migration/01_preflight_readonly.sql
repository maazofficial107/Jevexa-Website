-- JEVEXA AI Production Free-Launch Preflight (Read-Only)
-- Target: Production Supabase project byopcuspgnhwsrmsxqvm
-- Run in Supabase SQL Editor BEFORE 02_apply_production_free_repair.sql.
-- Returns ONLY catalog metadata, pricing check status, and non-PII aggregate counts/sums.

begin transaction isolation level repeatable read read only;
set local lock_timeout = '2s';
set local statement_timeout = '15s';
set local search_path = pg_catalog, public;

with expected_tables(name, columns) as (
  values
    ('user_credits', 'user_id,balance,plan,monthly_allowance,updated_at'),
    ('credit_transactions', 'id,user_id,amount,request_id,metadata,reference,description,type,created_at,service,status'),
    ('credit_reservations', 'id,user_id,request_id,status,charged_credits,provider_usage,service,reserved_credits,fixed_credits,credits_per_1000_tokens,created_at,completed_at'),
    ('jevexa_service_pricing', 'service_key,display_name,integration_status,fixed_credits,credits_per_1000_tokens,enabled,updated_at'),
    ('chat_sessions', 'user_id,id,title,pinned,messages,language_override,created_at,updated_at'),
    ('user_memories', 'user_id,id,content,enabled,created_at,updated_at'),
    ('support_tickets', 'id,user_id,name,email,subject,message,status,created_at,updated_at'),
    ('crm_leads', 'id,user_id,name,email,phone,company,role,website,deal_value,stage,lead_score,ai_summary,notes,last_contacted_at,next_followup_at,created_at,updated_at'),
    ('crm_activities', 'id,user_id,lead_id,type,description,created_at'),
    ('outreach_sequences', 'id,user_id,lead_id,recipient_name,recipient_email,company,goal,tone,initial_subject,initial_body,followup_1_subject,followup_1_body,followup_2_subject,followup_2_body,status,created_at'),
    ('team_members', 'id,workspace_user_id,name,email,role,status,last_active_at,created_at')
), required_functions(signature) as (
  values
    ('jevexa_credit_quote(text,integer)'),
    ('jevexa_credit_reserve(uuid,uuid,text,integer)'),
    ('jevexa_credit_settle(uuid,uuid,integer,integer,jsonb)'),
    ('jevexa_credit_release(uuid,uuid)'),
    ('jevexa_credit_adjust(uuid,uuid,integer,text,text,text)'),
    ('jevexa_mark_outreach_sent(uuid,uuid,uuid)')
), required_triggers(relation, name) as (
  values
    ('auth.users', 'on_auth_user_created_jevexa'),
    ('public.credit_transactions', 'jevexa_credit_ledger_immutable'),
    ('public.team_members', 'jevexa_team_seat_limit')
), ownership(relation, name) as (
  values
    ('public.crm_activities', 'activity_owned_lead'),
    ('public.outreach_sequences', 'sequence_owned_lead')
), catalog_checks as (
  select 'catalog/' || 'table/' || e.name as item,
    case when c.oid is null then 'missing'
      when not c.relrowsecurity then 'RLS off'
      when exists (select 1 from unnest(string_to_array(e.columns, ',')) col
        where not exists (select 1 from pg_attribute a where a.attrelid=c.oid
          and not a.attisdropped and a.attname=col)) then 'missing columns'
      when e.name in ('user_credits','credit_reservations','credit_transactions','support_tickets','team_members')
        and (has_table_privilege('authenticated', c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE')
          or has_table_privilege('anon', c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE')) then 'review grants'
      else 'ok' end as result
  from expected_tables e left join pg_class c on c.oid=to_regclass('public.' || e.name)
  union all
  select 'catalog/' || 'access/' || e.name, case
    when c.oid is null then 'missing'
    when c.relkind not in ('r','p') then 'unexpected object type'
    when has_table_privilege('anon', c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      or has_table_privilege('authenticated', c.oid, 'TRUNCATE,REFERENCES,TRIGGER') then 'review broad grants'
    when e.name <> 'jevexa_service_pricing' and not exists (
      select 1 from pg_policy p where p.polrelid=c.oid and p.polcmd in ('*','r')
      and p.polpermissive and p.polqual is not null
      and (0=any(p.polroles) or 'authenticated'::regrole=any(p.polroles))
    ) then 'review select policy'
    when e.name in ('user_credits','credit_transactions','credit_reservations','chat_sessions','support_tickets')
      and not has_table_privilege('authenticated', c.oid, 'SELECT') then 'missing client read'
    when e.name='chat_sessions' and (not has_table_privilege('authenticated',c.oid,'INSERT')
      or not has_table_privilege('authenticated',c.oid,'UPDATE')) then 'missing chat upsert'
    when exists (select 1 from unnest(case
      when e.name in ('user_memories','crm_leads','outreach_sequences','team_members') then array['SELECT','INSERT','UPDATE','DELETE']
      when e.name='chat_sessions' then array['SELECT','DELETE']
      when e.name in ('support_tickets','crm_activities') then array['SELECT','INSERT']
      else array['SELECT'] end) required_priv
      where not has_table_privilege('service_role', c.oid, required_priv)) then 'missing server access'
    else 'ok' end
  from expected_tables e left join pg_class c on c.oid=to_regclass('public.' || e.name)
  union all
  select 'catalog/' || 'function/' || f.signature,
    case when p.oid is null then 'missing'
      when has_function_privilege('anon', p.oid, 'EXECUTE')
        or has_function_privilege('authenticated', p.oid, 'EXECUTE')
        or not has_function_privilege('service_role', p.oid, 'EXECUTE') then 'review grants'
      else 'ok' end
  from required_functions f left join pg_proc p on p.oid=to_regprocedure('public.' || f.signature)
  union all
  select 'catalog/' || 'trigger/' || r.name, case when t.oid is null then 'missing'
    when t.tgenabled not in ('O','A') then 'inactive' else 'ok' end
  from required_triggers r left join pg_trigger t on t.tgrelid=to_regclass(r.relation) and t.tgname=r.name
  union all
  select 'catalog/' || 'foreign_key/' || o.name, case when k.oid is null then 'missing'
    when not k.convalidated then 'new writes only' else 'ok' end
  from ownership o left join pg_constraint k on k.conrelid=to_regclass(o.relation)
    and k.conname=o.name and k.contype='f' and k.confrelid=to_regclass('public.crm_leads')
), expected_rates(service_key, integration_status, fixed_credits, credits_per_1000_tokens, enabled) as (
  values
    ('ai_chat', 'available', 1, null::integer, true),
    ('ai_chat_pro', 'available', 3, null::integer, true),
    ('ai_chat_max', 'available', 18, null::integer, true),
    ('ai_chat_ultra', 'available', 18, null::integer, true),
    ('content_generation', 'available', null::integer, 1, true),
    ('email_outreach', 'available', null::integer, 1, true),
    ('mini_crm', 'available', null::integer, 1, true),
    ('document_ocr', 'available', null::integer, 1, true),
    ('social_assistant', 'available', null::integer, 1, true),
    ('business_analytics', 'available', null::integer, 1, true),
    ('workflow_automation', 'available', null::integer, 1, true),
    ('data_management', 'available', null::integer, 1, true)
), extra_checks as (
  select 'rate/' || e.service_key as item, case
    when p.service_key is null then 'missing'
    when (p.integration_status::text,p.fixed_credits,p.credits_per_1000_tokens,p.enabled)
      is distinct from (e.integration_status,e.fixed_credits,e.credits_per_1000_tokens,e.enabled) then 'review'
    else 'ok' end as result
  from expected_rates e left join public.jevexa_service_pricing p using(service_key)
  union all
  select 'precondition/open_reservations', case when exists (
    select 1 from public.credit_reservations where status='reserved'
  ) then 'STOP: open reservations exist' else 'ok' end
  union all
  select 'precondition/crm_activity_ownership_conflicts', case when exists (
    select 1 from public.crm_activities a where not exists
      (select 1 from public.crm_leads l where (l.user_id,l.id)=(a.user_id,a.lead_id))
  ) then 'STOP: ownership conflict' else 'ok' end
  union all
  select 'precondition/outreach_ownership_conflicts', case when exists (
    select 1 from public.outreach_sequences a where a.lead_id is not null and not exists
      (select 1 from public.crm_leads l where (l.user_id,l.id)=(a.user_id,a.lead_id))
  ) then 'STOP: ownership conflict' else 'ok' end
  union all
  select 'precondition/chat_sessions_pk', case when exists (
    select 1 from pg_constraint where conrelid='public.chat_sessions'::regclass
      and contype='p' and pg_get_constraintdef(oid)='PRIMARY KEY (user_id, id)'
  ) then 'ok' else 'STOP: unexpected PK' end
  union all
  select 'precondition/settlement_contract', case when (
    select count(*) = 1 and bool_and(
      oid = to_regprocedure('public.jevexa_credit_settle(uuid,uuid,integer,integer,jsonb)')
      and proargnames = array['p_user_id','p_request_id','p_usage_tokens','p_extra_credits','p_metadata']
      and pronargdefaults = 2
      and pg_get_expr(proargdefaults,0) = '0, ''{}''::jsonb'
      and prorettype = 'jsonb'::regtype and prokind = 'f'
      and has_function_privilege('service_role',oid,'EXECUTE')
      and not has_function_privilege('anon',oid,'EXECUTE')
      and not has_function_privilege('authenticated',oid,'EXECUTE')
    )
    from pg_proc where pronamespace='public'::regnamespace and proname='jevexa_credit_settle'
  ) is true then 'ok' else 'STOP: settlement signature drift' end
  union all
  select 'precondition/crm_timestamp_trigger', case when exists (
    select 1 from pg_trigger where tgrelid=to_regclass('public.crm_leads')
      and tgname='trigger_crm_leads_updated_at' and tgenabled in ('O','A')
      and tgfoid=to_regprocedure('public.handle_crm_leads_updated_at()')
  ) then 'ok' else 'review' end
  union all
  select 'digest/non_pii_counts',
    'users=' || (select count(*) from auth.users)
    || ',wallets=' || (select count(*) from public.user_credits)
    || ',balance_sum=' || (select coalesce(sum(balance),0) from public.user_credits)
    || ',ledger=' || (select count(*) from public.credit_transactions)
    || ',ledger_sum=' || (select coalesce(sum(amount),0) from public.credit_transactions)
    || ',reservations=' || (select count(*) from public.credit_reservations)
    || ',chats=' || (select count(*) from public.chat_sessions)
    || ',tickets=' || (select count(*) from public.support_tickets)
    || ',leads=' || (select count(*) from public.crm_leads)
    || ',activities=' || (select count(*) from public.crm_activities)
    || ',outreach=' || (select count(*) from public.outreach_sequences)
)
select item, result from (
  select item, result from catalog_checks
  union all
  select item, result from extra_checks
) all_rows
order by item;

rollback;
