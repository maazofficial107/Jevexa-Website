-- Rollback for 20261229210000_username_uniqueness_and_chat_tombstones.sql
-- PREPARED, NOT APPLIED. Run ONLY if the forward migration was applied
-- and must be undone, after a fresh verified backup and owner approval.
-- WARNING (destructive to exactly this data):
--   * dropping profiles.username discards claimed usernames
--     (metadata copies in auth user_metadata may remain);
--   * dropping the tombstone/watermark tables discards deletion
--     metadata, so deleted chats/memories can resurrect again from a
--     stale device (the C-05 defect returns);
--   * the ledger row is removed so the migration can be re-applied.
-- No other table, price, credit, or billing record is touched.
begin;
set local lock_timeout = '4s';
set local statement_timeout = '60s';
drop table if exists public.deletion_watermarks;
drop table if exists public.memory_tombstones;
drop table if exists public.chat_tombstones;
drop index if exists public.profiles_username_unique;
alter table public.profiles drop constraint if exists profiles_username_format;
alter table public.profiles drop column if exists username;
delete from public.applied_migrations where version = '20261229210000';
commit;
