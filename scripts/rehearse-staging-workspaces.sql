-- Review candidate for jevexa-staging only. Never run from a migration pipeline.
-- Use only if the owner catalog proves ALL seven tables and associated functions absent.
-- This file deliberately ends in rollback. No pricing, ledger, Auth or customer row changes.
-- Derived from the seven workspace definitions and workspace_integrity.sql.
begin;
set local lock_timeout = '3s';
set local statement_timeout = '20s';
do $$
declare item text;
begin
  foreach item in array array['chat_sessions','user_memories','support_tickets','crm_leads',
    'crm_activities','outreach_sequences','team_members'] loop
    if to_regclass('public.' || item) is not null then
      raise exception 'Existing workspace object. Review project catalog first.';
    end if;
  end loop;
  if to_regclass('auth.users') is null or to_regclass('public.user_credits') is null then
    raise exception 'Missing prerequisite';
  end if;
  if exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace
             and proname in ('handle_crm_leads_updated_at', 'jevexa_check_team_seats', 'jevexa_mark_outreach_sent')) then
    raise exception 'Existing workspace function. Review project catalog first.';
  end if;
end $$;

-- chat_sessions_migration.sql
create table public.chat_sessions (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null default 'New chat',
  pinned boolean not null default false,
  language_override text,
  messages jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index idx_chat_sessions_user_updated
  on public.chat_sessions(user_id, updated_at desc);

alter table public.chat_sessions enable row level security;

create policy "Users can view their own chat sessions"
  on public.chat_sessions for select to authenticated
  using (auth.uid() = user_id);

create policy "Users can insert their own chat sessions"
  on public.chat_sessions for insert to authenticated
  with check (auth.uid() = user_id);

create policy "Users can update their own chat sessions"
  on public.chat_sessions for update to authenticated
  using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- user_memories_migration.sql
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

-- support_tickets_migration.sql
create table public.support_tickets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  name text,
  email text,
  subject text not null check (char_length(subject) between 1 and 120),
  message text not null check (char_length(message) between 1 and 5000),
  status text not null default 'open' check (status in ('open', 'in_progress', 'resolved')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index support_tickets_user_created_idx
  on public.support_tickets(user_id, created_at desc);

alter table public.support_tickets enable row level security;
revoke all on public.support_tickets from public, anon, authenticated, service_role;
grant select on public.support_tickets to authenticated;
grant select, insert on public.support_tickets to service_role;

create policy "Users read own support tickets" on public.support_tickets
  for select to authenticated using (auth.uid() = user_id);

-- migrations/crm_and_outreach.sql
CREATE TABLE public.crm_leads (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    email TEXT,
    phone TEXT,
    company TEXT,
    role TEXT,
    website TEXT,
    deal_value NUMERIC DEFAULT 0,
    stage TEXT CHECK (stage IN ('New', 'Contacted', 'Replied', 'Qualified', 'Won', 'Lost')) DEFAULT 'New',
    lead_score INTEGER CHECK (lead_score IS NULL OR (lead_score >= 0 AND lead_score <= 100)) DEFAULT NULL,
    ai_summary TEXT,
    notes TEXT,
    last_contacted_at TIMESTAMPTZ,
    next_followup_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE public.crm_activities (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    lead_id UUID NOT NULL REFERENCES public.crm_leads(id) ON DELETE CASCADE,
    type TEXT CHECK (type IN ('note', 'stage_change', 'ai_score', 'email_generated', 'email_sent')),
    description TEXT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE public.outreach_sequences (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    lead_id UUID REFERENCES public.crm_leads(id) ON DELETE SET NULL,
    recipient_name TEXT,
    recipient_email TEXT,
    company TEXT,
    goal TEXT,
    tone TEXT,
    initial_subject TEXT,
    initial_body TEXT,
    followup_1_subject TEXT,
    followup_1_body TEXT,
    followup_2_subject TEXT,
    followup_2_body TEXT,
    status TEXT CHECK (status IN ('Draft', 'Opened in Gmail', 'Sent', 'Replied')) DEFAULT 'Draft',
    created_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX idx_crm_leads_user_stage ON public.crm_leads (user_id, stage);
CREATE INDEX idx_crm_leads_user_created ON public.crm_leads (user_id, created_at DESC);
CREATE INDEX idx_crm_activities_user_lead ON public.crm_activities (user_id, lead_id, created_at DESC);
CREATE INDEX idx_outreach_sequences_user_created ON public.outreach_sequences (user_id, created_at DESC);
CREATE INDEX idx_outreach_sequences_lead_id ON public.outreach_sequences (lead_id);

ALTER TABLE public.crm_leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_activities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.outreach_sequences ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users read own crm_leads"
    ON public.crm_leads
    FOR SELECT TO authenticated USING (auth.uid() = user_id);

CREATE POLICY "Users read own crm_activities"
    ON public.crm_activities
    FOR SELECT TO authenticated USING (auth.uid() = user_id);

CREATE POLICY "Users read own outreach_sequences"
    ON public.outreach_sequences
    FOR SELECT TO authenticated USING (auth.uid() = user_id);

-- outreach.js deleteSavedSequence falls back to an authenticated owner request.
CREATE POLICY "Users remove own outreach_sequences" ON public.outreach_sequences
    FOR DELETE TO authenticated USING (auth.uid() = user_id);

create function public.handle_crm_leads_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = '';

CREATE TRIGGER trigger_crm_leads_updated_at
    BEFORE UPDATE ON public.crm_leads
    FOR EACH ROW
    EXECUTE FUNCTION public.handle_crm_leads_updated_at();

-- migrations/team_management.sql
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

-- Remove project-specific client defaults on these new objects only.
revoke all on public.chat_sessions, public.user_memories, public.crm_leads,
  public.crm_activities, public.outreach_sequences, public.team_members from public, anon, authenticated, service_role;
grant select, insert, update on public.chat_sessions to authenticated;
grant select, delete on public.chat_sessions to service_role;
grant select on public.user_memories, public.crm_leads, public.crm_activities,
  public.outreach_sequences, public.team_members to authenticated;
grant delete on public.outreach_sequences to authenticated;
grant select, insert, update, delete on public.user_memories, public.crm_leads,
  public.outreach_sequences to service_role;
grant select, insert on public.crm_activities to service_role;
revoke all on function public.handle_crm_leads_updated_at() from public, anon, authenticated;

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

-- Review only. This rehearsal cannot persist changes.
rollback;
