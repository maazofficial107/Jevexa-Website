-- Migration #29 gap-fill ROLLBACK (only if something looks wrong after apply).
-- The Worker treats a missing release RPC as best-effort, so dropping it
-- restores the exact pre-#29 behaviour: failed-run quota claims age out of
-- the 5-minute counting window instead of being released immediately.
-- No data is touched. Do NOT delete the applied_migrations row for
-- 20261225000200 (house rule: never rewrite ledger history); if the RPC
-- must stay removed permanently, ship a forward migration instead.
-- Restoring from backup is not warranted for this migration.

drop function if exists public.jevexa_feature_quota_release(uuid, uuid);

notify pgrst, 'reload schema';
