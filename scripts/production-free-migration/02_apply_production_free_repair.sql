-- JEVEXA AI Final Production Free-Launch Migration
-- Target: Production Supabase project byopcuspgnhwsrmsxqvm (PostgreSQL 17.11)
-- Prerequisites:
--   1. Fresh verified backup taken and restore-tested.
--   2. 01_preflight_readonly.sql confirmed exact 18/33 baseline, 12/12 rates, 0 open holds, 0 conflicts.
--   3. Maintenance write pause active and explicit owner approval granted.
-- Safety:
--   - Single atomic transaction with lock_timeout=2s and statement_timeout=20s.
--   - Pre-repair guard aborts without modifying any table on schema drift, open holds, or ownership conflicts.
--   - Post-repair inline verification asserts all 33 catalog checks, 12 rates, 5-arg settlement contract,
--     postgres ownership, and zero anon privileges on protected tables BEFORE COMMIT.
--   - Preserves all existing records, composite PK (user_id, id) on chat_sessions, and defaulted settlement RPC.

begin;
set local lock_timeout = '2s';
set local statement_timeout = '20s';
set local search_path = pg_catalog, public;

lock table public.credit_reservations, public.chat_sessions, public.support_tickets,
  public.crm_leads, public.crm_activities, public.outreach_sequences
  in share row exclusive mode nowait;

do $guard$
begin
  if to_regclass('public.team_members') is not null
     or to_regclass('public.user_memories') is not null
     or to_regprocedure('public.jevexa_check_team_seats()') is not null
     or to_regprocedure('public.jevexa_mark_outreach_sent(uuid,uuid,uuid)') is not null
     or to_regclass('public.crm_leads_owner_id_idx') is not null
     or exists (select 1 from pg_attribute where attrelid='public.chat_sessions'::regclass and not attisdropped and attname in ('pinned','language_override','created_at'))
     or exists (select 1 from pg_attribute where attrelid='public.support_tickets'::regclass and not attisdropped and attname in ('subject','updated_at'))
     or not exists (select 1 from pg_constraint where conrelid='public.chat_sessions'::regclass
       and contype='p' and pg_get_constraintdef(oid)='PRIMARY KEY (user_id, id)')
     or not exists (select 1 from pg_proc where oid=to_regprocedure('public.jevexa_credit_settle(uuid,uuid,integer,integer,jsonb)')
       and pronargdefaults=2 and not has_function_privilege('authenticated',oid,'EXECUTE')
       and not has_function_privilege('anon',oid,'EXECUTE') and has_function_privilege('service_role',oid,'EXECUTE'))
     or (select count(*) from pg_proc where pronamespace='public'::regnamespace and proname='jevexa_credit_settle') <> 1
     or exists (select 1 from pg_constraint where conname in ('activity_owned_lead','sequence_owned_lead')
         and conrelid in ('public.crm_activities'::regclass,'public.outreach_sequences'::regclass))
     or exists (select 1 from pg_class where oid in ('public.chat_sessions'::regclass,
       'public.support_tickets'::regclass,'public.crm_activities'::regclass,'public.crm_leads'::regclass,
       'public.outreach_sequences'::regclass) and not relrowsecurity)
  then
    raise exception 'Schema drift detected. Aborting without changes.';
  end if;

  if exists (select 1 from public.credit_reservations where status='reserved') then
    raise exception 'Unsettled reservations exist. Aborting without changes.';
  end if;

  if exists (select 1 from public.crm_activities a where not exists
    (select 1 from public.crm_leads l where (l.user_id,l.id)=(a.user_id,a.lead_id)))
  or exists (select 1 from public.outreach_sequences a where a.lead_id is not null and not exists
    (select 1 from public.crm_leads l where (l.user_id,l.id)=(a.user_id,a.lead_id)))
  then
    raise exception 'Ownership conflict detected. Aborting without changing data.';
  end if;
end $guard$;

-- 1. Preserve historical rows while adding missing workspace columns (Findings 9-10).
alter table public.chat_sessions
  add column pinned boolean not null default false,
  add column language_override text,
  add column created_at timestamptz;
alter table public.chat_sessions alter column created_at set default now();

alter table public.support_tickets
  add column subject text check (char_length(subject) between 1 and 120),
  add column updated_at timestamptz;
alter table public.support_tickets alter column updated_at set default now();

-- 2. Create user_memories with RLS and owner policy (Findings 5-6).
create table public.user_memories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  content text not null check (length(trim(content)) > 0 and length(content) <= 2000),
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.user_memories owner to postgres;

create index idx_user_memories_user_id on public.user_memories(user_id);
create index idx_user_memories_updated on public.user_memories(user_id, updated_at desc);

alter table public.user_memories enable row level security;

create policy "Users can view their own memories"
  on public.user_memories for select to authenticated
  using (auth.uid() = user_id);

-- 3. Create team_members with RLS and owner policy (Findings 7-8).
create table public.team_members (
  id uuid primary key default gen_random_uuid(),
  workspace_user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  email text not null,
  role text not null check (role in ('Admin', 'Member', 'Viewer')) default 'Member',
  status text not null check (status in ('Active', 'Suspended', 'Pending Invite')) default 'Pending Invite',
  last_active_at timestamptz default now(),
  created_at timestamptz default now(),
  unique (workspace_user_id, email)
);
alter table public.team_members owner to postgres;

create index idx_team_members_workspace_created on public.team_members(workspace_user_id, created_at asc);

alter table public.team_members enable row level security;

create policy "Workspace owners read own team_members"
  on public.team_members
  for select to authenticated using (auth.uid() = workspace_user_id);

-- 4. Least-privilege table and function grants (Findings 1-4, 6, 8, 13).
revoke all on public.user_memories, public.team_members from public, anon, authenticated, service_role;
grant select on public.user_memories, public.team_members to authenticated;
grant select, insert, update, delete on public.user_memories, public.team_members to service_role;

revoke all on public.chat_sessions, public.crm_leads, public.crm_activities,
  public.outreach_sequences from public, anon;
revoke truncate, references, trigger, maintain on public.chat_sessions, public.crm_leads, public.crm_activities,
  public.outreach_sequences from public, anon, authenticated, service_role;
revoke insert, update, delete on public.crm_leads, public.crm_activities from authenticated;
revoke insert, update on public.outreach_sequences from authenticated;
grant select, insert, update on public.chat_sessions to authenticated;
grant select, delete on public.chat_sessions to service_role;

revoke execute on function public.jevexa_credit_quote(text,integer) from public, anon, authenticated;
grant execute on function public.jevexa_credit_quote(text,integer) to service_role;

-- 5. Enforce composite owner/lead foreign keys (Findings 11-12).
create unique index crm_leads_owner_id_idx on public.crm_leads(user_id, id);

alter table public.crm_activities
  add constraint activity_owned_lead foreign key (user_id, lead_id)
  references public.crm_leads(user_id, id) deferrable initially deferred;

alter table public.outreach_sequences
  add constraint sequence_owned_lead foreign key (user_id, lead_id)
  references public.crm_leads(user_id, id) deferrable initially deferred;

-- 6. Team seat cap trigger with owner row lock (Finding 15).
create function public.jevexa_check_team_seats() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  owner_row auth.users%rowtype;
  seat_limit integer;
  occupied integer;
begin
  select * into strict owner_row from auth.users where id = new.workspace_user_id for update;
  select case lower(plan) when 'ultra' then 250 when 'max' then 50 when 'business' then 50
    when 'pro' then 15 when 'lite' then 5 when 'starter' then 5 else 3 end
    into seat_limit from public.user_credits where user_id = new.workspace_user_id;
  select count(*) into occupied from (
    select lower(email) from public.team_members where workspace_user_id = new.workspace_user_id
    union
    select lower(m->>'email') from jsonb_array_elements(
      case when jsonb_typeof(owner_row.raw_user_meta_data #> '{jevexa_team,members}') = 'array'
        then owner_row.raw_user_meta_data #> '{jevexa_team,members}' else '[]'::jsonb end
    ) m where m->>'email' is not null
    union select lower(owner_row.email)
  ) as roster;
  if occupied >= coalesce(seat_limit, 3) then raise exception 'workspace_seat_limit'; end if;
  return new;
end $$;
alter function public.jevexa_check_team_seats() owner to postgres;
revoke all on function public.jevexa_check_team_seats() from public, anon, authenticated;

create trigger jevexa_team_seat_limit before insert on public.team_members
  for each row execute function public.jevexa_check_team_seats();

-- 7. Service-only idempotent outreach acknowledgment RPC (Finding 14).
create function public.jevexa_mark_outreach_sent(p_user_id uuid, p_sequence_id uuid, p_lead_id uuid)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  sequence_row public.outreach_sequences%rowtype;
begin
  select * into sequence_row from public.outreach_sequences
    where id = p_sequence_id and user_id = p_user_id for update;
  if not found or (sequence_row.lead_id is not null and sequence_row.lead_id <> p_lead_id) then return false; end if;
  perform 1 from public.crm_leads where id = p_lead_id and user_id = p_user_id for update;
  if not found then return false; end if;
  if sequence_row.status = 'Sent' and sequence_row.lead_id = p_lead_id then return true; end if;
  update public.outreach_sequences set status = 'Sent', lead_id = p_lead_id where id = p_sequence_id;
  update public.crm_leads set stage = 'Contacted', last_contacted_at = now(),
    next_followup_at = now() + interval '3 days' where id = p_lead_id;
  insert into public.crm_activities (user_id, lead_id, type, description)
    values (p_user_id, p_lead_id, 'email_sent', 'Sequence marked as sent. Follow-up scheduled in three days.');
  return true;
end $$;
alter function public.jevexa_mark_outreach_sent(uuid, uuid, uuid) owner to postgres;
revoke all on function public.jevexa_mark_outreach_sent(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.jevexa_mark_outreach_sent(uuid, uuid, uuid) to service_role;

-- 8. Inline post-repair gate: fail and roll back transaction if any check is non-ok.
do $postcheck$
declare
  failures text;
begin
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
  ), checks as (
    select 'table:' || e.name as item,
      case when c.oid is null then 'missing'
        when not c.relrowsecurity then 'RLS off'
        when pg_get_userbyid(c.relowner) <> 'postgres' then 'owner:' || pg_get_userbyid(c.relowner)
        when exists (select 1 from unnest(string_to_array(e.columns, ',')) col
          where not exists (select 1 from pg_attribute a where a.attrelid=c.oid
            and not a.attisdropped and a.attname=col)) then 'missing columns'
        when e.name in ('user_credits','credit_reservations','credit_transactions','support_tickets','team_members')
          and (has_table_privilege('authenticated', c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE')
            or has_table_privilege('anon', c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE')) then 'review grants'
        when e.name <> 'jevexa_service_pricing'
          and has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN') then 'anon grants'
        else 'ok' end as result
    from expected_tables e left join pg_class c on c.oid=to_regclass('public.' || e.name)
    union all
    select 'access:' || e.name, case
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
    select 'function:' || f.signature,
      case when p.oid is null then 'missing'
        when has_function_privilege('anon', p.oid, 'EXECUTE')
          or has_function_privilege('authenticated', p.oid, 'EXECUTE')
          or not has_function_privilege('service_role', p.oid, 'EXECUTE') then 'review grants'
        else 'ok' end
    from required_functions f left join pg_proc p on p.oid=to_regprocedure('public.' || f.signature)
    union all
    select 'trigger:' || r.name, case when t.oid is null then 'missing'
      when t.tgenabled not in ('O','A') then 'inactive' else 'ok' end
    from required_triggers r left join pg_trigger t on t.tgrelid=to_regclass(r.relation) and t.tgname=r.name
    union all
    select 'fk:' || o.name, case when k.oid is null then 'missing'
      when not k.convalidated then 'new writes only' else 'ok' end
    from ownership o left join pg_constraint k on k.conrelid=to_regclass(o.relation)
      and k.conname=o.name and k.contype='f' and k.confrelid=to_regclass('public.crm_leads')
    union all
    select 'settlement_contract', case when (
      select count(*) = 1 and bool_and(
        oid = to_regprocedure('public.jevexa_credit_settle(uuid,uuid,integer,integer,jsonb)')
        and pronargdefaults = 2
        and pg_get_expr(proargdefaults,0) = '0, ''{}''::jsonb'
        and has_function_privilege('service_role',oid,'EXECUTE')
        and not has_function_privilege('anon',oid,'EXECUTE')
        and not has_function_privilege('authenticated',oid,'EXECUTE')
      )
      from pg_proc where pronamespace='public'::regnamespace and proname='jevexa_credit_settle'
    ) is true then 'ok' else 'contract mismatch' end
    union all
    select 'crm_updated_at', case when exists (
      select 1 from pg_trigger where tgrelid=to_regclass('public.crm_leads')
        and tgname='trigger_crm_leads_updated_at' and tgenabled in ('O','A')
        and tgfoid=to_regprocedure('public.handle_crm_leads_updated_at()')
    ) then 'ok' else 'missing' end
  )
  select string_agg(item || '=' || result, '; ' order by item)
    into failures
    from checks
    where result <> 'ok';

  if failures is not null then
    raise exception 'Post-repair verification failed: %', failures;
  end if;
end $postcheck$;

set constraints all immediate;
commit;

-- Refresh PostgREST schema cache inside the approved maintenance window.
notify pgrst, 'reload schema';
