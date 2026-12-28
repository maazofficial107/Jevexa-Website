-- Migration #29 gap-fill PREFLIGHT (read-only; safe on production).
-- Run BEFORE applying supabase/migrations/20261225000200_feature_quota_release.sql.
-- Expected on production as verified 2026-12-28: ledger has #28 and #30-#35,
-- #29 (20261225000200) is ABSENT, claims table exists, release RPC absent.
-- STOP and do not apply if: claims table missing, #23 (20261224000200)
-- missing from the ledger, or the RPC already exists with a different
-- signature. If #29 is already in the ledger AND the RPC exists, stop:
-- already applied, nothing to do.

select
  pg_catalog.to_regclass('public.applied_migrations') is not null
    as ledger_table_exists,
  pg_catalog.to_regclass('public.jevexa_feature_quota_claims') is not null
    as claims_table_exists,
  pg_catalog.to_regprocedure(
    'public.jevexa_feature_quota_release(uuid, uuid)') is not null
    as release_rpc_exists,
  pg_catalog.to_regprocedure(
    'public.jevexa_feature_quota_claim(uuid, text, integer, timestamptz)')
    is not null as claim_rpc_exists;

select version, filename, applied_at
from public.applied_migrations
where version in ('20261224000200', '20261225000100', '20261225000200',
                  '20261227000100', '20261228000500')
order by version asc;

select count(*) as ledger_rows, max(version) as latest_version,
       bool_or(version = '20261225000200') as migration_29_recorded
from public.applied_migrations;

-- Claims-table shape the RPC depends on (id + user_id, both uuid).
select column_name, data_type, is_nullable
from information_schema.columns
where table_schema = 'public'
  and table_name = 'jevexa_feature_quota_claims'
order by ordinal_position;

-- Row counts to note before/after (restore sanity check; #29 changes none).
select
  (select count(*) from public.jevexa_feature_quota_claims) as quota_claims,
  (select count(*) from public.user_credits) as user_credits,
  (select count(*) from public.credit_transactions) as credit_transactions;
