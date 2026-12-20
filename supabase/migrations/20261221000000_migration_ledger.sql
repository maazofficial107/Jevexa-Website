-- ==============================================================================
-- Ordered Migration Ledger: public.applied_migrations
-- Version: 20261221000000
-- Safe to run multiple times (idempotent).
-- ==============================================================================
begin;
set local lock_timeout = '4s';
set local statement_timeout = '30s';

create table if not exists public.applied_migrations (
  version text primary key check (version ~ '^[0-9]{14}$'),
  filename text not null unique,
  checksum_sha256 text,
  applied_at timestamptz not null default now(),
  applied_by text not null default current_user,
  notes text not null default ''
);

alter table public.applied_migrations enable row level security;
revoke all on public.applied_migrations from public, anon, authenticated;
grant select, insert on public.applied_migrations to service_role;

-- Register baseline legacy migrations in canonical execution order so fresh
-- environments and live audits can verify reproducibility.
insert into public.applied_migrations (version, filename, notes)
values
  ('20261001000100', 'supabase/jevexa_saas_setup.sql', 'Baseline SaaS schema (profiles, contact_messages, newsletter_subscribers)'),
  ('20261001000200', 'supabase/credit_system_migration.sql', 'Baseline credit wallet, ledger, reservations, and service pricing'),
  ('20261001000300', 'supabase/chat_sessions_migration.sql', 'Chat session cross-device persistence'),
  ('20261001000400', 'supabase/user_memories_migration.sql', 'User persistent memories'),
  ('20261001000500', 'supabase/support_tickets_migration.sql', 'Support tickets'),
  ('20261101000100', 'supabase/migrations/crm_and_outreach.sql', 'CRM leads, activities, and outreach sequences'),
  ('20261101000200', 'supabase/migrations/team_management.sql', 'Workspace team_members table'),
  ('20261115000100', 'supabase/migrations/workspace_access.sql', 'Explicit chat/memory RLS and grants'),
  ('20261115000200', 'supabase/migrations/workspace_integrity.sql', 'CRM ownership FK constraints and team seat limit trigger'),
  ('20261201000100', 'supabase/migrations/polar_billing.sql', 'Polar checkout, subscription, and event tables + jevexa_polar RPC'),
  ('20261205000100', 'supabase/migrations/fractional_credits.sql', 'Fractional numeric(22,2) credit ledger and guest limit table'),
  ('20261208000100', 'supabase/migrations/boost_credits.sql', 'One-time Boost packs and topup_remaining bucket tracking'),
  ('20261210000100', 'supabase/migrations/security_invoker_views.sql', 'Enforce security_invoker on compatibility views'),
  ('20261215000100', 'supabase/migrations/user_files.sql', 'R2 user_files metadata table'),
  ('20261218000100', 'supabase/migrations/first_party_telemetry.sql', 'Privacy-safe aggregate telemetry counters'),
  ('20261221000000', 'supabase/migrations/20261221000000_migration_ledger.sql', 'Phase 1 migration ledger bootstrap')
on conflict (version) do nothing;

commit;
