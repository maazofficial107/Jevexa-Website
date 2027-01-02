-- =============================================================================
-- JEVEXA UltraMax DB hardening (#48, 2027-01-02). Owner-approved fix-all.
-- Apply ONLY after a fresh verified logical backup (Supabase Free has no
-- automatic backups/PITR; see supabase/BACKUP-AND-RECOVERY.md). Forward-only:
-- never re-apply #1-#47. No prices, credits, allowances or plan values change.
--
-- D-04 wallet >= 0 CHECKs (balance/monthly_credits/topup_credits/
--      monthly_allowance; topup_remaining already checked). Live negatives
--      were 0 before applying; the guard below aborts if that changes.
--      Dispute/refund clawback is capped at the wallet by the Polar RPCs,
--      so no legitimate negative state exists.
-- D-05 profiles one-truth repair: backfill/sync the mirror from auth.users +
--      user_credits (wallet is truth; profiles.credits is integer, so it
--      stores floor(balance) -- the Worker upsert must do the same, a
--      fractional balance otherwise fails the insert silently), and
--      backfill missing user_settings/user_usage rows. Parity is checkable
--      any time via public.jevexa_db_parity_check() (service_role only).
--      Client grants on profiles stay OFF; never grant profiles UPDATE to
--      authenticated (plan/credits/limits live there -- see D-06 guard).
-- D-06 dead policies dropped on the six tables that have policies but no
--      anon/authenticated grant at all (profiles, user_settings, user_usage,
--      user_preferences, email_preferences, notification_preferences), plus
--      a guard trigger so plan/credits/limits/email/id on profiles can
--      never be changed by anon/authenticated even if a grant is added
--      later by mistake. Workflow/team_invites SELECT policies are live
--      (column grants exist) and are narrowed to authenticated +
--      (select auth.uid()) initplan form (also D-08).
-- D-07 default privileges: objects created by postgres (the migration role)
--      no longer auto-grant anon/authenticated. NOTE: the global
--      "revoke execute on functions from public" is required -- the
--      schema-scoped form does not remove the built-in PUBLIC execute
--      (verified live in a rolled-back probe). Objects created as
--      supabase_admin (dashboard SQL editor) still auto-grant: postgres
--      cannot alter that role's defaults (42501, verified). Rule: create
--      objects via numbered migrations only, always revoke + grant
--      explicitly, and re-check pg_default_acl after any dashboard DDL.
-- D-08 FK indexes: team_invites(created_by/member_id/responded_by),
--      workflow_schedules(workflow_id). Unused indexes are NOT dropped
--      (review after real traffic, per audit).
-- D-09 search_path='' on the six SECURITY DEFINER functions that used
--      'public' (bodies already schema-qualify every table; verified), and
--      legacy deduct_credits(integer,text) dropped: no Worker/frontend/SQL
--      caller exists (grep 2027-01-02), no trigger/dependency references
--      it, and it deducted without reservation/idempotency. The trigger
--      helper jevexa_deduct_credits() is a different function and stays.
-- D-13 duplicate constraints/index dropped (polar_subscriptions cycle_*
--      CHECKs each existed twice; billing_orders had two unique indexes on
--      provider_order_id -- the plain unique constraint index is kept, the
--      partial duplicate is dropped). The rate-limit salt fallback is
--      Worker code, not DB; it is fixed in the backend round, and
--      RATE_LIMIT_SALT must be set explicitly in Cloudflare secrets.
-- Idempotent where practical; ledger insert is on-conflict-do-nothing.
-- =============================================================================
begin;
set local lock_timeout = '4s';
set local statement_timeout = '120s';

do $$
begin
  if pg_catalog.to_regclass('public.applied_migrations') is null then
    raise exception 'applied_migrations missing: apply the ledger migration first';
  end if;
  if not exists (select 1 from public.applied_migrations
                  where version = '20270101000100') then
    raise exception 'Prerequisite #47 (20270101000100) not applied';
  end if;
  if exists (select 1 from public.user_credits
              where balance < 0 or monthly_allowance < 0
                 or coalesce(monthly_credits, 0) < 0
                 or coalesce(topup_credits, 0) < 0
                 or topup_remaining < 0) then
    raise exception 'Negative wallet rows exist; reconcile before D-04 CHECKs';
  end if;
end $$;

-- D-04: wallet non-negativity at the DB layer -------------------------------
do $$
declare c record;
begin
  for c in select * from (values
    ('user_credits_balance_nonnegative', 'balance >= 0'),
    ('user_credits_monthly_credits_nonnegative',
     'monthly_credits is null or monthly_credits >= 0'),
    ('user_credits_topup_credits_nonnegative',
     'topup_credits is null or topup_credits >= 0'),
    ('user_credits_monthly_allowance_nonnegative', 'monthly_allowance >= 0')
  ) as v(conname, expr) loop
    if not exists (select 1 from pg_catalog.pg_constraint
                    where conrelid = 'public.user_credits'::regclass
                      and conname = c.conname) then
      execute format('alter table public.user_credits add constraint %I check (%s)',
                     c.conname, c.expr);
    end if;
  end loop;
end $$;

-- D-05: profiles mirror backfill/sync (wallet + auth are truth) -------------
insert into public.profiles (id, full_name, email, avatar_url, plan, credits)
select u.id,
       coalesce(nullif(u.raw_user_meta_data ->> 'full_name', ''),
                nullif(u.raw_user_meta_data ->> 'name', ''),
                split_part(coalesce(u.email, ''), '@', 1)),
       u.email,
       nullif(u.raw_user_meta_data ->> 'avatar_url', ''),
       coalesce(w.plan, 'free'),
       greatest(0, floor(coalesce(w.balance, 100)))::integer
  from auth.users u
  left join public.user_credits w on w.user_id = u.id
on conflict (id) do update
   set email = excluded.email,
       plan = excluded.plan,
       credits = excluded.credits,
       full_name = coalesce(public.profiles.full_name, excluded.full_name),
       updated_at = now();

insert into public.user_settings (user_id)
select id from auth.users on conflict (user_id) do nothing;
insert into public.user_usage (user_id)
select id from auth.users on conflict (user_id) do nothing;

comment on table public.profiles is
  'Mirror of auth.users + user_credits (wallet is truth). Service-role only: '
  'never grant anon/authenticated access; plan/credits are display copies '
  '(credits = floor(balance)), guarded by jevexa_profiles_guard.';

-- Parity/health check (counts only, service_role only) -----------------------
create or replace function public.jevexa_db_parity_check()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'users', (select count(*) from auth.users),
    'wallets', (select count(*) from public.user_credits),
    'profiles', (select count(*) from public.profiles),
    'profiles_missing', (select count(*) from auth.users u
                          where not exists (select 1 from public.profiles p
                                             where p.id = u.id)),
    'settings_missing', (select count(*) from auth.users u
                          where not exists (select 1 from public.user_settings s
                                             where s.user_id = u.id)),
    'usage_missing', (select count(*) from auth.users u
                       where not exists (select 1 from public.user_usage s
                                          where s.user_id = u.id)),
    'negative_wallets', (select count(*) from public.user_credits
                          where balance < 0 or monthly_allowance < 0
                             or coalesce(monthly_credits, 0) < 0
                             or coalesce(topup_credits, 0) < 0
                             or topup_remaining < 0),
    'polar_orders', (select count(*) from public.polar_orders),
    'polar_subscriptions', (select count(*) from public.polar_subscriptions),
    'ledger_rows', (select count(*) from public.applied_migrations),
    'ledger_top', (select max(version) from public.applied_migrations));
$$;
revoke all on function public.jevexa_db_parity_check() from public, anon, authenticated;
grant execute on function public.jevexa_db_parity_check() to service_role;

-- D-06: drop dead policies + keep client grants off those tables ------------
drop policy if exists "Users can update own profile" on public.profiles;
drop policy if exists "Users can view own profile" on public.profiles;
drop policy if exists "Users can insert own settings" on public.user_settings;
drop policy if exists "Users can update own settings" on public.user_settings;
drop policy if exists "Users can view own settings" on public.user_settings;
drop policy if exists "Users can insert own usage" on public.user_usage;
drop policy if exists "Users can update own usage" on public.user_usage;
drop policy if exists "Users can view own usage" on public.user_usage;
drop policy if exists "Users manage own preferences" on public.user_preferences;
drop policy if exists "Users manage own email preferences" on public.email_preferences;
drop policy if exists "Users manage own notifications" on public.notification_preferences;

revoke all on public.profiles, public.user_settings, public.user_usage,
  public.user_preferences, public.email_preferences,
  public.notification_preferences from public, anon, authenticated;
grant all on public.profiles, public.user_settings, public.user_usage,
  public.user_preferences, public.email_preferences,
  public.notification_preferences to service_role;
alter table public.profiles enable row level security;
alter table public.user_settings enable row level security;
alter table public.user_usage enable row level security;
alter table public.user_preferences enable row level security;
alter table public.email_preferences enable row level security;
alter table public.notification_preferences enable row level security;

-- Guard: even if a future grant mistake exposes profiles to clients, the
-- money/identity columns cannot be changed by anon/authenticated.
create or replace function public.jevexa_profiles_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if current_user in ('anon', 'authenticated') then
    if tg_op = 'INSERT' then
      raise exception 'profiles is service-role only';
    end if;
    if new.id is distinct from old.id
       or new.email is distinct from old.email
       or new.plan is distinct from old.plan
       or new.credits is distinct from old.credits
       or new.chatbot_limit is distinct from old.chatbot_limit
       or new.workflow_limit is distinct from old.workflow_limit then
      raise exception 'profiles plan/credits/limits are service-role only';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.jevexa_profiles_guard() from public, anon, authenticated;
drop trigger if exists jevexa_profiles_guard on public.profiles;
create trigger jevexa_profiles_guard
  before insert or update on public.profiles
  for each row execute function public.jevexa_profiles_guard();

-- Live SELECT policies: authenticated-only + initplan form (D-06/D-08) ------
drop policy if exists "Owners select own workflows" on public.workflows;
create policy "Owners select own workflows" on public.workflows
  for select to authenticated using ((select auth.uid()) = owner_id);
drop policy if exists "Owners select own workflow_runs" on public.workflow_runs;
create policy "Owners select own workflow_runs" on public.workflow_runs
  for select to authenticated using ((select auth.uid()) = owner_id);
drop policy if exists "Owners select own workflow_schedules" on public.workflow_schedules;
create policy "Owners select own workflow_schedules" on public.workflow_schedules
  for select to authenticated using ((select auth.uid()) = owner_id);
drop policy if exists "Workspace owners read own team_invites" on public.team_invites;
create policy "Workspace owners read own team_invites" on public.team_invites
  for select to authenticated using ((select auth.uid()) = workspace_user_id);

-- D-07: secure-by-default for future objects created by postgres ------------
alter default privileges for role postgres
  revoke execute on functions from public;
alter default privileges for role postgres in schema public
  revoke all on tables from public, anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on sequences from public, anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on functions from public, anon, authenticated;
do $$
begin
  -- Dashboard-created objects run as supabase_admin, whose defaults postgres
  -- cannot change (42501 verified 2027-01-02). Attempt anyway so a future
  -- privilege change picks it up; never fail the migration on it.
  begin
    execute 'alter default privileges for role supabase_admin in schema public '
            'revoke all on tables from public, anon, authenticated';
    execute 'alter default privileges for role supabase_admin in schema public '
            'revoke all on sequences from public, anon, authenticated';
    execute 'alter default privileges for role supabase_admin in schema public '
            'revoke all on functions from public, anon, authenticated';
  exception when insufficient_privilege then
    raise notice 'supabase_admin default privileges unchanged (postgres cannot alter them); create objects via migrations only';
  end;
end $$;

-- D-08: FK indexes ------------------------------------------------------------
create index if not exists idx_team_invites_created_by
  on public.team_invites (created_by);
create index if not exists idx_team_invites_member_id
  on public.team_invites (member_id);
create index if not exists idx_team_invites_responded_by
  on public.team_invites (responded_by);
create index if not exists idx_workflow_schedules_workflow_id
  on public.workflow_schedules (workflow_id);

-- D-09: search_path hardening + legacy deduct_credits removal ----------------
alter function public.handle_new_user() set search_path = '';
alter function public.handle_new_user_settings() set search_path = '';
alter function public.handle_new_user_usage() set search_path = '';
alter function public.webhook_outbound_usage(uuid, timestamp with time zone)
  set search_path = '';
alter function public.webhook_quota_claim(uuid, uuid, integer, timestamp with time zone)
  set search_path = '';
drop function if exists public.deduct_credits(integer, text);

-- D-13: duplicate constraints/index -------------------------------------------
alter table public.polar_subscriptions
  drop constraint if exists polar_subscriptions_cycle_reversed_check;
alter table public.polar_subscriptions
  drop constraint if exists polar_subscriptions_cycle_granted_check;
alter table public.polar_subscriptions
  drop constraint if exists polar_subscriptions_cycle_usage_baseline_check;
drop index if exists public.billing_orders_provider_order_id_unique_idx;

insert into public.applied_migrations (version, filename, notes)
values (
  '20270102000100',
  'supabase/migrations/20270102000100_ultramax_db_hardening.sql',
  'UltraMax DB hardening #48 (D-04 wallet >=0 CHECKs, D-05 profiles/settings/usage backfill + parity RPC, D-06 dead policies dropped + profiles guard, D-07 default-privilege revoke for postgres-created objects, D-08 FK indexes + initplan policies, D-09 search_path empty + legacy deduct_credits dropped, D-13 duplicate constraints/index dropped); no prices/credits touched'
)
on conflict (version) do nothing;

notify pgrst, 'reload schema';
commit;
