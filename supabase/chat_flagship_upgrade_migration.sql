-- ==============================================================================
-- JEVEXA AI Automation Studio — Flagship Chat Sessions Upgrade Migration
-- ==============================================================================
-- Additive & idempotent: adds `archived` flag to `public.chat_sessions`.
-- Message timestamps, feedback, web grounding citations, and truncation flags
-- are stored safely inside the existing `messages` JSONB array.
-- Safe to run multiple times; does not modify or delete existing rows.
-- ==============================================================================

alter table public.chat_sessions
  add column if not exists archived boolean not null default false;

create index if not exists idx_chat_sessions_user_archived_updated
  on public.chat_sessions(user_id, archived, updated_at desc);
