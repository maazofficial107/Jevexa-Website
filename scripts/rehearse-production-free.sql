-- Production-specific rehearsal. No auto-migration. Always rolls back.
-- Restrict to the verified target after a new backup, restore test and separate written approval.
-- Stop writes during the approved window. Run the whole file as one transaction.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '20s';
set local search_path = pg_catalog, public;
lock table public.credit_reservations, public.chat_sessions, public.support_tickets,
  public.crm_leads, public.crm_activities, public.outreach_sequences
  in share row exclusive mode nowait;

do $guard$
begin
  if to_regclass('public.team_members') is not null or to_regclass('public.user_memories') is not null
     or to_regprocedure('public.jevexa_check_team_seats()') is not null
     or to_regprocedure('public.jevexa_mark_outreach_sent(uuid,uuid,uuid)') is not null
     or not exists (select 1 from pg_constraint where conrelid='public.chat_sessions'::regclass
       and contype='p' and pg_get_constraintdef(oid)='PRIMARY KEY (user_id, id)')
     or not exists (select 1 from pg_proc where oid=to_regprocedure('public.jevexa_credit_settle(uuid,uuid,integer,integer,jsonb)')
       and pronargdefaults=2 and not has_function_privilege('authenticated',oid,'EXECUTE')
       and not has_function_privilege('anon',oid,'EXECUTE') and has_function_privilege('service_role',oid,'EXECUTE'))
     or to_regprocedure('public.jevexa_credit_settle(uuid,uuid,integer)') is not null
     or exists (select 1 from pg_constraint where conname in ('activity_owned_lead','sequence_owned_lead')
         and conrelid in ('public.crm_activities'::regclass,'public.outreach_sequences'::regclass))
     or exists (select 1 from pg_class where oid in ('public.chat_sessions'::regclass,
       'public.support_tickets'::regclass,'public.crm_activities'::regclass,'public.crm_leads'::regclass,
       'public.outreach_sequences'::regclass) and not relrowsecurity)
  then raise exception 'Schema drift. Stop.'; end if;
  if exists (select from public.credit_reservations where status='reserved')
  then raise exception 'Unsettled reservations. Stop.'; end if;
  if exists (select from public.crm_activities a where not exists
    (select from public.crm_leads l where (l.user_id,l.id)=(a.user_id,a.lead_id)))
  or exists (select from public.outreach_sequences a where a.lead_id is not null and not exists
    (select from public.crm_leads l where (l.user_id,l.id)=(a.user_id,a.lead_id)))
  then raise exception 'Ownership conflict. Stop without changing data.'; end if;
end $guard$;

-- Do not invent historical timestamps or ticket subjects.
alter table public.chat_sessions add column pinned boolean not null default false,
  add column language_override text, add column created_at timestamptz;
alter table public.chat_sessions alter column created_at set default now();
alter table public.support_tickets add column subject text check (char_length(subject) between 1 and 120),
  add column updated_at timestamptz;
alter table public.support_tickets alter column updated_at set default now();

create table public.user_memories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  content text not null check (length(trim(content)) > 0 and length(content) <= 2000),
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index idx_user_memories_user_id on public.user_memories(user_id);
create index idx_user_memories_updated on public.user_memories(user_id, updated_at desc);

alter table public.user_memories enable row level security;

create policy "Users can view their own memories"
  on public.user_memories for select to authenticated
  using (auth.uid() = user_id);

CREATE TABLE public.team_members (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('Admin', 'Member', 'Viewer')) DEFAULT 'Member',
    status TEXT NOT NULL CHECK (status IN ('Active', 'Suspended', 'Pending Invite')) DEFAULT 'Pending Invite',
    last_active_at TIMESTAMPTZ DEFAULT now(),
    created_at TIMESTAMPTZ DEFAULT now(),
    UNIQUE (workspace_user_id, email)
);

ALTER TABLE public.team_members ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Workspace owners read own team_members"
    ON public.team_members
    FOR SELECT TO authenticated USING (auth.uid() = workspace_user_id);


-- Keep existing owner policies. Limit the clients to operations used by the candidate.
revoke all on public.user_memories, public.team_members from public, anon, authenticated, service_role;
grant select on public.user_memories, public.team_members to authenticated;
grant select, insert, update, delete on public.user_memories to service_role;
revoke truncate, references, trigger on public.chat_sessions, public.crm_leads, public.crm_activities,
  public.outreach_sequences from public, anon, authenticated, service_role;
revoke insert, update, delete on public.crm_leads, public.crm_activities from authenticated;
revoke insert, update on public.outreach_sequences from authenticated;
grant select, insert, update on public.chat_sessions to authenticated;
grant select, delete on public.chat_sessions to service_role;
revoke execute on function public.jevexa_credit_quote(text,integer) from public, anon, authenticated;
grant execute on function public.jevexa_credit_quote(text,integer) to service_role;
-- Existing settlement function supports 3 and 5 arguments. Never introduce an ambiguous overload.
create unique index crm_leads_owner_id_idx on public.crm_leads(user_id, id);
-- Enforce ownership for new references while retaining all historical rows.
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.crm_activities'::regclass and conname = 'activity_owned_lead') then
    alter table public.crm_activities add constraint activity_owned_lead foreign key (user_id, lead_id)
      references public.crm_leads(user_id, id) deferrable initially deferred;
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.outreach_sequences'::regclass and conname = 'sequence_owned_lead') then
    alter table public.outreach_sequences add constraint sequence_owned_lead foreign key (user_id, lead_id)
      references public.crm_leads(user_id, id) deferrable initially deferred;
  end if;
end $$;

-- Lock one owner's roster through commit so concurrent invites count the prior insert.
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
revoke all on function public.jevexa_check_team_seats() from public, anon, authenticated;

create trigger jevexa_team_seat_limit before insert on public.team_members
  for each row execute function public.jevexa_check_team_seats();
revoke insert, update, delete on public.team_members from public, anon, authenticated;
grant select, insert, update, delete on public.team_members to service_role;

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
revoke all on function public.jevexa_mark_outreach_sent(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.jevexa_mark_outreach_sent(uuid, uuid, uuid) to service_role;


set constraints all immediate;
-- Inspect preflight results inside the transaction before any separately authorized commit.
rollback;
