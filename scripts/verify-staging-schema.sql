-- Run only in the confirmed jevexa-staging SQL editor. Catalog metadata only.
-- A missing API route may be an API exposure issue or a missing relation.
begin transaction read only;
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
  values ('public.crm_activities', 'activity_owned_lead'),
         ('public.outreach_sequences', 'sequence_owned_lead')
), checks as (
  select 'table' as kind, e.name as object_name,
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
  select 'access', e.name, case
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
  select 'function', f.signature,
    case when p.oid is null then 'missing'
      when has_function_privilege('anon', p.oid, 'EXECUTE')
        or has_function_privilege('authenticated', p.oid, 'EXECUTE')
        or not has_function_privilege('service_role', p.oid, 'EXECUTE') then 'review grants'
      else 'ok' end
  from required_functions f left join pg_proc p on p.oid=to_regprocedure('public.' || f.signature)
  union all
  select 'trigger', r.name, case when t.oid is null then 'missing'
    when t.tgenabled not in ('O','A') then 'inactive' else 'ok' end
  from required_triggers r left join pg_trigger t on t.tgrelid=to_regclass(r.relation) and t.tgname=r.name
  union all
  select 'foreign key', o.name, case when k.oid is null then 'missing'
    when not k.convalidated then 'new writes only' else 'ok' end
  from ownership o left join pg_constraint k on k.conrelid=to_regclass(o.relation)
    and k.conname=o.name and k.contype='f' and k.confrelid=to_regclass('public.crm_leads')
)
select kind, object_name, result from checks order by kind, object_name;
commit;
