-- Apply after crm_and_outreach.sql and team_management.sql.
begin;

-- RLS filters rows for ordinary DML. Whole-table privileges are unnecessary.
revoke truncate, references, trigger on public.crm_leads, public.crm_activities,
  public.outreach_sequences, public.team_members from public, anon, authenticated;

create unique index if not exists crm_leads_owner_id_idx on public.crm_leads(user_id, id);
-- Enforce ownership for new references while retaining all historical rows.
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.crm_activities'::regclass and conname = 'activity_owned_lead') then
    alter table public.crm_activities add constraint activity_owned_lead foreign key (user_id, lead_id)
      references public.crm_leads(user_id, id) deferrable initially deferred not valid;
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.outreach_sequences'::regclass and conname = 'sequence_owned_lead') then
    alter table public.outreach_sequences add constraint sequence_owned_lead foreign key (user_id, lead_id)
      references public.crm_leads(user_id, id) deferrable initially deferred not valid;
  end if;
end $$;

-- Lock one owner's roster through commit so concurrent invites count the prior insert.
create or replace function public.jevexa_check_team_seats() returns trigger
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
drop trigger if exists jevexa_team_seat_limit on public.team_members;
create trigger jevexa_team_seat_limit before insert on public.team_members
  for each row execute function public.jevexa_check_team_seats();
revoke insert, update, delete on public.team_members from public, anon, authenticated;
grant select, insert, update, delete on public.team_members to service_role;

create or replace function public.jevexa_mark_outreach_sent(p_user_id uuid, p_sequence_id uuid, p_lead_id uuid)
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

commit;
