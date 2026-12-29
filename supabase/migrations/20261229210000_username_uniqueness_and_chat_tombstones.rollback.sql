-- Rollback for 20261229210000_username_uniqueness_and_chat_tombstones.sql
-- Run only if the forward migration was applied and must be undone.
-- Dropping the column discards claimed usernames (metadata copies remain).
drop table if exists public.memory_tombstones;
drop table if exists public.chat_tombstones;
drop index if exists public.profiles_username_unique;
alter table public.profiles drop constraint if exists profiles_username_format;
alter table public.profiles drop column if exists username;
