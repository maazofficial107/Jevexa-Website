begin;
set local lock_timeout = '4s';
set local statement_timeout = '60s';

-- Mini CRM + Email Outreach flagship columns (2026-12-31, owner-authorised
-- ultra-max mission). ADDITIVE ONLY: no column is dropped, no data is
-- rewritten, plan caps/prices/credits are untouched.
--   crm_leads: tags, lead_source, soft-delete deleted_at, honest AI
--     provenance (ai_generation_mode/action/topics/next_step).
--   outreach_sequences: A/B subject, role/website/CTA/depth/language/
--     length, sender identity, campaign name, compliance attestation
--     timestamp, generation mode, idempotency request_id, archive/version.
--   outreach_suppressions: per-user do-not-contact list with RLS matching
--     the other workspace tables (authenticated SELECT/DELETE own rows;
--     Worker service-role is the only write path).
-- The Worker works BEFORE this migration (optional columns are stripped
-- on write fallback) and after it (full persistence). Rollback sibling:
-- supabase/migrations/20261231000300_crm_email_flagship.rollback.sql
-- (emergency only; refuses while flagship data exists).

do $$
begin
  if pg_catalog.to_regclass('public.applied_migrations') is null then
    raise exception 'applied_migrations missing: apply 20261221000000 first';
  end if;
  if not exists (select 1 from public.applied_migrations where version = '20261231000200') then
    raise exception 'Prerequisite 20261231000200 not applied';
  end if;
  if exists (select 1 from public.applied_migrations where version > '20261231000300') then
    raise exception 'A newer migration is applied; do not re-run 20261231000300';
  end if;
  if pg_catalog.to_regclass('public.crm_leads') is null
     or pg_catalog.to_regclass('public.outreach_sequences') is null then
    raise exception 'crm_leads/outreach_sequences missing; apply crm_and_outreach first';
  end if;
end $$;

alter table public.crm_leads
  add column if not exists tags text[] not null default '{}',
  add column if not exists lead_source text,
  add column if not exists deleted_at timestamptz,
  add column if not exists ai_generation_mode text
    check (ai_generation_mode is null or ai_generation_mode in ('ai', 'deterministic')),
  add column if not exists ai_recommended_action text,
  add column if not exists ai_key_topics jsonb,
  add column if not exists ai_next_step text;

alter table public.outreach_sequences
  add column if not exists alternative_subject text,
  add column if not exists role text,
  add column if not exists website text,
  add column if not exists call_to_action text,
  add column if not exists personalization_depth text,
  add column if not exists language text,
  add column if not exists length text,
  add column if not exists sender_name text,
  add column if not exists sender_company text,
  add column if not exists sender_address text,
  add column if not exists campaign_name text,
  add column if not exists compliance_confirmed_at timestamptz,
  add column if not exists generation_mode text
    check (generation_mode is null or generation_mode in ('ai', 'deterministic')),
  add column if not exists request_id text,
  add column if not exists archived_at timestamptz,
  add column if not exists version integer not null default 1,
  add column if not exists updated_at timestamptz;

create table if not exists public.outreach_suppressions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  email text not null,
  reason text,
  created_at timestamptz not null default now(),
  unique (user_id, email)
);

alter table public.outreach_suppressions enable row level security;
drop policy if exists "jevexa_outreach_suppressions_select_own" on public.outreach_suppressions;
drop policy if exists "jevexa_outreach_suppressions_delete_own" on public.outreach_suppressions;
create policy "jevexa_outreach_suppressions_select_own"
  on public.outreach_suppressions for select to authenticated
  using ((select auth.uid()) = user_id);
create policy "jevexa_outreach_suppressions_delete_own"
  on public.outreach_suppressions for delete to authenticated
  using ((select auth.uid()) = user_id);
revoke all on public.outreach_suppressions from public, anon, authenticated;
grant select, delete on public.outreach_suppressions to authenticated;
grant select, insert, update, delete on public.outreach_suppressions to service_role;

create index if not exists idx_crm_leads_user_deleted
  on public.crm_leads (user_id, deleted_at);
create index if not exists idx_crm_leads_user_email_lower
  on public.crm_leads (user_id, lower(email));
create index if not exists idx_outreach_sequences_user_request
  on public.outreach_sequences (user_id, request_id);
create index if not exists idx_outreach_suppressions_user_email
  on public.outreach_suppressions (user_id, email);

do $$
begin
  if pg_catalog.to_regclass('public.outreach_suppressions') is null then
    raise exception 'outreach_suppressions was not created';
  end if;
end $$;

insert into public.applied_migrations (version, filename, notes)
values ('20261231000300', '20261231000300_crm_email_flagship.sql',
        'CRM tags/source/soft-delete/AI provenance + outreach A/B/sender/compliance/request_id + suppressions; additive only')
on conflict (version) do nothing;

notify pgrst, 'reload schema';
commit;
