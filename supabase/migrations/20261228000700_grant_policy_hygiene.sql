-- Migration 37 (2026-12-28): grant/policy hygiene. No data, price or
-- credit change. Prerequisite: #35 in custom ledger; #36 applied live
-- (native ledger) but missing from custom ledger -- backfilled below.
--
-- DRAFT — DO NOT APPLY to production yet. Backup/PITR is unverified
-- (audit blocker B08). Apply gate, in order: (1) verified backup,
-- (2) disposable-database run, (3) advisor recheck (expect search_path 0,
-- initplan 0, multiple_permissive 0, unindexed FK 0), (4) owner approval.
-- This file was prepared in the repo only; nothing was applied by its
-- authoring round.
--
-- Rollback: recreate dropped policies/grants from git history of this
-- file's header notes; indexes can be dropped; ledger rows are never
-- deleted (forward-fix instead). Unused indexes (26) are deliberately
-- NOT dropped: no usage-window proof.
begin;
set local lock_timeout = '4s';
set local statement_timeout = '60s';

do $$
begin
  if pg_catalog.to_regclass('public.applied_migrations') is null then
    raise exception 'applied_migrations missing';
  end if;
  if not exists (select 1 from public.applied_migrations
                 where version = '20261228000500') then
    raise exception 'apply 20261228000500 (#35) first';
  end if;
end $$;

-- Backfill #36 (applied live 2026-12-28; its file has no ledger insert).
insert into public.applied_migrations (version, filename, notes)
values ('20261228000600',
        'supabase/migrations/20261228000600_drop_public_insert_contacts_support.sql',
        'Backfilled by #37; applied live via native ledger 2026-12-28')
on conflict (version) do nothing;

-- Mutable search_path: body is only NEW.updated_at = now() (pg_catalog).
alter function public.handle_crm_leads_updated_at() set search_path = '';
revoke execute on function public.handle_crm_leads_updated_at()
  from public, anon, authenticated;

-- Duplicate SELECT policy (identical qual; keep the authenticated one).
drop policy if exists "Users view own transactions"
  on public.credit_transactions;

-- Wart grants: no client role needs TRUNCATE/REFERENCES/TRIGGER anywhere.
do $$
declare r record;
begin
  for r in
    select c.relname
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r','v','m','p')
  loop
    execute format(
      'revoke truncate, references, trigger on table public.%I '
      'from public, anon, authenticated', r.relname);
  end loop;
end $$;

-- Webhook write policies: Worker service-role is the only write path;
-- INSERT/UPDATE grants already absent, so this changes no behaviour.
drop policy if exists "Owners insert own webhook_endpoints" on public.webhook_endpoints;
drop policy if exists "Owners update own webhook_endpoints" on public.webhook_endpoints;
drop policy if exists "Owners insert own webhook_outbound" on public.webhook_outbound;
drop policy if exists "Owners update own webhook_outbound" on public.webhook_outbound;

-- Narrow own-row public policies to authenticated + initplan rewrite:
-- auth.uid() -> (select auth.uid()) so it evaluates once per query.
do $$
declare p record; q text; w text;
begin
  for p in
    select tablename, policyname, cmd, roles, qual, with_check
    from pg_policies
    where schemaname = 'public'
      and (coalesce(qual,'') like '%auth.uid()%'
           or coalesce(with_check,'') like '%auth.uid()%')
  loop
    if p.roles = array['public']::name[] then
      execute format('alter policy %I on public.%I to authenticated',
                     p.policyname, p.tablename);
    end if;
    q := replace(p.qual, 'auth.uid()', '(select auth.uid())');
    w := replace(p.with_check, 'auth.uid()', '(select auth.uid())');
    if q is not null and q <> p.qual then
      execute format('alter policy %I on public.%I using (%s)',
                     p.policyname, p.tablename, q);
    end if;
    if w is not null and w <> p.with_check then
      execute format('alter policy %I on public.%I with check (%s)',
                     p.policyname, p.tablename, w);
    end if;
  end loop;
end $$;

-- Advisor unindexed FKs (exactly 10, verified 2026-12-28).
create index if not exists idx_credit_reservations_service
  on public.credit_reservations (service);
create index if not exists idx_crm_activities_lead_id
  on public.crm_activities (lead_id);
create index if not exists idx_outreach_sequences_user_lead
  on public.outreach_sequences (user_id, lead_id);
create index if not exists idx_polar_alert_queue_user_id
  on public.polar_alert_queue (user_id);
create index if not exists idx_polar_boost_events_attempt
  on public.polar_boost_events (attempt);
create index if not exists idx_polar_events_attempt
  on public.polar_events (attempt);
create index if not exists idx_webhook_deliveries_endpoint_id
  on public.webhook_deliveries (endpoint_id);
create index if not exists idx_webhook_deliveries_event_id
  on public.webhook_deliveries (event_id);
create index if not exists idx_webhook_deliveries_outbound_id
  on public.webhook_deliveries (outbound_id);
create index if not exists idx_webhook_secrets_user_id
  on public.webhook_secrets (user_id);

insert into public.applied_migrations (version, filename, notes)
values ('20261228000700',
        'supabase/migrations/20261228000700_grant_policy_hygiene.sql',
        'Grant/policy hygiene: search_path, duplicate policy, wart grants, initplan, FK indexes')
on conflict (version) do nothing;
commit;
