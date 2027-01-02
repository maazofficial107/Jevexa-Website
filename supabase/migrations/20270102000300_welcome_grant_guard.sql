-- =============================================================================
-- JEVEXA welcome-grant guard (#50, 2027-01-02). Flagship security hardening.
-- Apply ONLY after a fresh verified logical backup (Supabase Free has no
-- automatic backups/PITR; see supabase/BACKUP-AND-RECOVERY.md) and ONLY
-- after the r176 Worker code is live: the new bootstrap guard runs when
-- the welcome grant is still pending (no wallet, OR balance<=0 + free +
-- zero credit_transactions), so code-first is safe with the old trigger,
-- and this migration then closes the trigger-side bypass. Forward-only:
-- never re-apply #1-#48. No prices, credits, allowances or plan values
-- change: the welcome grant stays exactly 100 credits, granted once.
--
-- CONFIRMED S2: on_auth_user_created_jevexa is ENABLED in production and
-- handle_new_jevexa_user() seeded balance=100 + the welcome ledger row at
-- signup, so the Worker bootstrap farming guard (disposable-email +
-- velocity caps) never ran: hasWallet was always true. This migration
-- makes the trigger create an empty (balance=0) free wallet with NO
-- ledger row. The 100-credit welcome is then granted exactly once by the
-- Worker bootstrap path (jevexa_provision_welcome_wallet RPC, which
-- already requires balance<=0 + free + zero transactions) AFTER the
-- disposable/velocity/global-ceiling guard passes. Existing users,
-- balances and ledger rows are untouched; the other auth triggers
-- (profiles/settings/usage) are not modified.
-- Idempotent where practical; ledger insert is on-conflict-do-nothing.
-- =============================================================================
begin;
set local lock_timeout = '4s';
set local statement_timeout = '60s';

do $$
begin
  if pg_catalog.to_regclass('public.applied_migrations') is null then
    raise exception 'applied_migrations missing: apply the ledger migration first';
  end if;
  if not exists (select 1 from public.applied_migrations
                  where version = '20270102000100') then
    raise exception 'migration #48 (20270102000100) not applied: apply it before #50';
  end if;
end $$;

-- Empty wallet only. The welcome grant is the Worker's job now, behind
-- the farming guard; granting it here would bypass that guard entirely
-- (see header). security definer + empty search_path are kept, and every
-- table reference stays schema-qualified.
create or replace function public.handle_new_jevexa_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.user_credits(user_id, balance, monthly_allowance, plan)
  values (new.id, 0, 0, 'free')
  on conflict (user_id) do nothing;
  return new;
end;
$$;

-- Trigger functions never need direct EXECUTE for API roles.
revoke all on function public.handle_new_jevexa_user()
  from public, anon, authenticated;

comment on function public.handle_new_jevexa_user() is
  'Creates an empty free wallet at signup. The 100-credit welcome grant is issued once by the Worker bootstrap (jevexa_provision_welcome_wallet) after the disposable/velocity farming guard; granting it in this trigger bypassed that guard (S2, migration #50).';

insert into public.applied_migrations (version, filename, notes)
values (
  '20270102000300',
  'supabase/migrations/20270102000300_welcome_grant_guard.sql',
  'Welcome-grant guard #50: handle_new_jevexa_user() creates balance=0 free wallet with no welcome ledger row, so the Worker bootstrap disposable/velocity/global-ceiling guard actually runs before jevexa_provision_welcome_wallet grants the unchanged 100 welcome credits once; other auth triggers untouched; no prices/credits touched'
)
on conflict (version) do nothing;

notify pgrst, 'reload schema';
commit;
