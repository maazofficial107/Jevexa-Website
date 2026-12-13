-- JEVEXA AI Emergency Rollback for 02_apply_production_free_repair.sql
-- ONLY use with explicit owner/rollback-operator approval if rollback is required before live writes
-- accumulate in user_memories or team_members.
-- Safety guard: ABORTS if user_memories or team_members already contain rows, or if chat_sessions
-- has pinned/language_override data, so active customer data is NEVER silently destroyed.

begin;
set local lock_timeout = '2s';
set local statement_timeout = '20s';
set local search_path = pg_catalog, public;

lock table public.chat_sessions, public.support_tickets, public.crm_leads,
  public.crm_activities, public.outreach_sequences
  in share row exclusive mode nowait;

do $rb_guard$
begin
  if to_regclass('public.user_memories') is not null and exists (select 1 from public.user_memories) then
    raise exception 'Rollback blocked: public.user_memories already contains rows. Preserve data via isolated restore plan.';
  end if;
  if to_regclass('public.team_members') is not null and exists (select 1 from public.team_members) then
    raise exception 'Rollback blocked: public.team_members already contains rows. Preserve data via isolated restore plan.';
  end if;
  if exists (
    select 1 from pg_attribute where attrelid='public.chat_sessions'::regclass and not attisdropped and attname='pinned'
  ) and exists (
    select 1 from public.chat_sessions where pinned = true or language_override is not null
  ) then
    raise exception 'Rollback blocked: public.chat_sessions has non-default pinned or language_override values.';
  end if;
  if exists (
    select 1 from pg_attribute where attrelid='public.support_tickets'::regclass and not attisdropped and attname='subject'
  ) and exists (
    select 1 from public.support_tickets where subject is not null
  ) then
    raise exception 'Rollback blocked: public.support_tickets has populated subject values.';
  end if;
end $rb_guard$;

drop trigger if exists jevexa_team_seat_limit on public.team_members;
drop function if exists public.jevexa_check_team_seats();
drop function if exists public.jevexa_mark_outreach_sent(uuid, uuid, uuid);

alter table public.crm_activities drop constraint if exists activity_owned_lead;
alter table public.outreach_sequences drop constraint if exists sequence_owned_lead;
drop index if exists public.crm_leads_owner_id_idx;

drop table if exists public.team_members;
drop table if exists public.user_memories;

alter table public.chat_sessions
  drop column if exists pinned,
  drop column if exists language_override,
  drop column if exists created_at;

alter table public.support_tickets
  drop column if exists subject,
  drop column if exists updated_at;

-- Restore exact baseline grants observed in production snapshot 2026-12-13 15:27 UTC.
grant execute on function public.jevexa_credit_quote(text, integer) to authenticated, service_role;

revoke all on public.chat_sessions from authenticated, service_role;
grant truncate, references, trigger, maintain on public.chat_sessions to anon, authenticated, service_role;

grant all on public.crm_leads, public.crm_activities, public.outreach_sequences to authenticated, service_role;
grant truncate, references, trigger, maintain on public.crm_leads, public.crm_activities, public.outreach_sequences to anon;

commit;

notify pgrst, 'reload schema';
