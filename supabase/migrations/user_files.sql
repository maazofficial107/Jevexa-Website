-- Additive metadata-only table for Cloudflare R2 (`FILES_BUCKET` / `jevexa-files`).
-- Stores ONLY object keys and lightweight file metadata. Never store binary blobs
-- or base64 file payloads in Postgres.
-- Safe to run once or re-run idempotently in Supabase SQL Editor.

begin;
set local lock_timeout = '4s';
set local statement_timeout = '60s';

create table if not exists public.user_files (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  object_key text not null unique check (
    object_key ~ '^users/[A-Za-z0-9_-]{1,128}/(ocr|pdf|image|export)/[A-Za-z0-9_-]{1,128}\.[a-z0-9]{1,10}$'
  ),
  category text not null check (category in ('ocr', 'pdf', 'image', 'export')),
  filename text not null check (char_length(filename) between 1 and 180),
  mime_type text not null check (mime_type in (
    'application/pdf',
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/gif',
    'text/csv',
    'application/json',
    'text/plain',
    'text/markdown'
  )),
  size_bytes bigint not null check (size_bytes > 0),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_user_files_user_created
  on public.user_files(user_id, created_at desc);

create index if not exists idx_user_files_user_category
  on public.user_files(user_id, category, created_at desc);

alter table public.user_files enable row level security;

revoke all on public.user_files from public, anon, authenticated;
grant select, delete on public.user_files to authenticated;
grant select, insert, update, delete on public.user_files to service_role;

drop policy if exists "Users can view their own file metadata" on public.user_files;
create policy "Users can view their own file metadata"
  on public.user_files for select
  using (auth.uid() = user_id);

drop policy if exists "Users can delete their own file metadata" on public.user_files;
create policy "Users can delete their own file metadata"
  on public.user_files for delete
  using (auth.uid() = user_id);

commit;
