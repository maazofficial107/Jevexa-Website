begin;
set local lock_timeout = '4s';
set local statement_timeout = '60s';

-- EMERGENCY rollback for 20261231000300_crm_email_flagship.sql.
-- Verified backup first. Refuses while flagship data exists (tags,
-- soft-deleted contacts, suppressions, attested sequences) so a rollback
-- can never silently destroy user data; prefer a forward fix.

do $$
begin
  if exists (select 1 from public.crm_leads where deleted_at is not null or coalesce(array_length(tags, 1), 0) > 0) then
    raise exception 'Rollback refused: CRM flagship data exists';
  end if;
  if pg_catalog.to_regclass('public.outreach_suppressions') is not null
     and exists (select 1 from public.outreach_suppressions) then
    raise exception 'Rollback refused: suppression rows exist';
  end if;
  if exists (select 1 from public.outreach_sequences where compliance_confirmed_at is not null) then
    raise exception 'Rollback refused: attested sequences exist';
  end if;
end $$;

drop table if exists public.outreach_suppressions;
alter table public.crm_leads
  drop column if exists tags,
  drop column if exists lead_source,
  drop column if exists deleted_at,
  drop column if exists ai_generation_mode,
  drop column if exists ai_recommended_action,
  drop column if exists ai_key_topics,
  drop column if exists ai_next_step;
alter table public.outreach_sequences
  drop column if exists alternative_subject,
  drop column if exists role,
  drop column if exists website,
  drop column if exists call_to_action,
  drop column if exists personalization_depth,
  drop column if exists language,
  drop column if exists length,
  drop column if exists sender_name,
  drop column if exists sender_company,
  drop column if exists sender_address,
  drop column if exists campaign_name,
  drop column if exists compliance_confirmed_at,
  drop column if exists generation_mode,
  drop column if exists request_id,
  drop column if exists archived_at,
  drop column if exists version,
  drop column if exists updated_at;

delete from public.applied_migrations where version = '20261231000300';
notify pgrst, 'reload schema';
commit;
