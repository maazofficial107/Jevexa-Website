-- Synthetic isolated PostgreSQL only. This creates no production objects.
create role anon;
create role authenticated;
create role service_role bypassrls;
create schema auth;
create table auth.users (id uuid primary key,email text,raw_user_meta_data jsonb);
create function auth.uid() returns uuid language sql stable as $$select current_setting('request.jwt.claim.sub',true)::uuid$$;
grant usage on schema auth to authenticated;
create table public.user_credits(user_id uuid primary key,plan text);
create table public.credit_reservations(status text);
create function public.jevexa_credit_quote(text,integer) returns integer language sql as $$select 1$$;
revoke all on function public.jevexa_credit_quote(text,integer) from public;
grant execute on function public.jevexa_credit_quote(text,integer) to authenticated,service_role;
-- Signature-only stub to prove argument resolution. No simulation of hosted credit logic.
create function public.jevexa_credit_settle(p_user_id uuid,p_request_id uuid,p_usage_tokens integer,
  p_extra_credits integer default 0,p_metadata jsonb default '{}'::jsonb)
  returns jsonb language sql as $$select p_metadata$$;
revoke all on function public.jevexa_credit_settle(uuid,uuid,integer,integer,jsonb) from public;
grant execute on function public.jevexa_credit_settle(uuid,uuid,integer,integer,jsonb) to service_role;
create table public.chat_sessions(id text,user_id uuid references auth.users,title text not null default 'New Chat',
 messages jsonb not null default '[]',updated_at timestamptz not null default now(),primary key(user_id,id));
alter table public.chat_sessions enable row level security;
create policy owner on public.chat_sessions using(auth.uid()=user_id) with check(auth.uid()=user_id);
grant truncate,references,trigger on public.chat_sessions to authenticated,anon,service_role;
create table public.support_tickets(id uuid primary key default gen_random_uuid(),user_id uuid references auth.users,
 name text not null,email text not null,message text not null,status text not null default 'new',created_at timestamptz not null default now());
alter table public.support_tickets enable row level security;
create policy own on public.support_tickets for select to authenticated using(auth.uid()=user_id);
grant select on public.support_tickets to authenticated;
grant all on public.support_tickets to service_role;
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


grant all on public.crm_leads,public.crm_activities,public.outreach_sequences to authenticated,service_role;
grant truncate,references,trigger on public.crm_leads,public.crm_activities,public.outreach_sequences to anon;
insert into auth.users(id,email) values
('11111111-1111-4111-8111-111111111111','a@example.invalid'),
('22222222-2222-4222-8222-222222222222','b@example.invalid');
insert into chat_sessions(user_id,id,title) select id,'shared',email from auth.users;
insert into support_tickets(name,email,message) values('test','a@example.invalid','legacy');
