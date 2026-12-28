-- Migration #29 gap-fill POSTFLIGHT (read-only verification).
-- Run immediately after applying
-- supabase/migrations/20261225000200_feature_quota_release.sql.
-- Every boolean below must be true except anon_can_call /
-- authenticated_can_call, which must be false.

select
  pg_catalog.to_regprocedure(
    'public.jevexa_feature_quota_release(uuid, uuid)') is not null
    as release_rpc_exists,
  has_function_privilege('service_role',
    'public.jevexa_feature_quota_release(uuid, uuid)', 'execute')
    as service_role_can_call,
  has_function_privilege('anon',
    'public.jevexa_feature_quota_release(uuid, uuid)', 'execute')
    as anon_can_call,
  has_function_privilege('authenticated',
    'public.jevexa_feature_quota_release(uuid, uuid)', 'execute')
    as authenticated_can_call;

-- Ledger: #29 row now present. On production (34 custom rows before,
-- #36 native-ledger-only) expect 35 rows, latest still 20261228000500.
select count(*) as ledger_rows, max(version) as latest_version,
       bool_or(version = '20261225000200') as migration_29_recorded
from public.applied_migrations;

select version, filename, notes
from public.applied_migrations
where version = '20261225000200';

-- Function hardening: security definer + empty search_path.
select p.prosecdef as security_definer,
       coalesce(array_to_string(p.proconfig, ','), '') as function_config
from pg_catalog.pg_proc p
join pg_catalog.pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname = 'jevexa_feature_quota_release';
-- Expect security_definer = true and function_config contains search_path="".

-- Safe functional probe: fake ids delete nothing, expect {"released": false}.
-- (Callable here because the SQL editor runs as a privileged role; browser
-- anon/authenticated keys cannot call it, proven by the grants check above.)
select public.jevexa_feature_quota_release(
  '00000000-0000-0000-0000-000000000000'::uuid,
  '00000000-0000-0000-0000-000000000000'::uuid) as fake_release_probe;

select public.jevexa_feature_quota_release(null, null) as null_release_probe;
-- Expect {"released": false} for both probes.
