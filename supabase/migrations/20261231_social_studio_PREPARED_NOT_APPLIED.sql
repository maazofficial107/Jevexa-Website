-- ==============================================================================
-- JEVEXA Social Studio — Phase B schema (PREPARED, NOT APPLIED)
-- Prepared: 2026-12-31. Status: design artifact only.
--
-- !!! DO NOT APPLY without (1) explicit owner approval for this migration,
--     (2) a fresh verified backup (Supabase Free Plan has no automatic
--     backups/PITR — take the private logical backup first), and
--     (3) a disposable-database rehearsal. !!!
--
-- Impact summary if applied later:
--   * Additive only: 14 new tables, 1 trigger function, indexes, RLS
--     policies. No existing table, billing record, Polar data, price, or
--     credit is touched. No data is seeded.
--   * Deliberately does NOT insert into public.applied_migrations and does
--     not follow the numbered-migration filename pattern, because it has
--     not been applied. Whoever applies it must rename it to the next
--     numbered migration, add the ledger insert, and record the backup.
--   * Social OAuth tokens are stored ONLY as AES-256-GCM ciphertext
--     envelopes (ciphertext + IV + key id). There is intentionally no
--     plaintext token column anywhere in this schema.
--   * RLS: owner-only. User-content tables allow the owner full CRUD via
--     PostgREST; connection/job/log/analytics tables are owner-SELECT only
--     for authenticated clients, with all writes reserved to service_role
--     (the Worker), so a browser session can never read or write tokens,
--     forge publish jobs, or fake analytics. Note service_role bypasses
--     RLS, so the Worker must still enforce user_id ownership on every
--     query it runs with that role.
--   * Rollback: drop the 14 tables and the trigger function; nothing else
--     references them.
-- Idempotent-ish: create-if-not-exists / drop-policy-if-exists throughout,
-- so a rehearsal run can be repeated on a disposable database.
-- ==============================================================================

begin;
set local lock_timeout = '4s';
set local statement_timeout = '60s';

-- Shared updated_at maintenance.
create or replace function public.social_studio_set_updated_at()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.updated_at := pg_catalog.now();
  return new;
end;
$$;
revoke all on function public.social_studio_set_updated_at()
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 1. Brand profiles + assets
-- ---------------------------------------------------------------------------
create table if not exists public.brand_profiles (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 160),
  voice text check (char_length(voice) <= 2000),
  audience text check (char_length(audience) <= 1000),
  website_url text check (char_length(website_url) <= 500),
  default_hashtags text[] not null default '{}',
  banned_words text[] not null default '{}',
  is_default boolean not null default false,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now()
);
create index if not exists brand_profiles_user_idx
  on public.brand_profiles (user_id, created_at desc);
create unique index if not exists brand_profiles_one_default_idx
  on public.brand_profiles (user_id) where is_default;

create table if not exists public.brand_assets (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  brand_profile_id uuid references public.brand_profiles(id) on delete set null,
  kind text not null check (kind in ('logo', 'image', 'video', 'document', 'other')),
  storage_key text not null check (char_length(storage_key) between 1 and 1000),
  mime_type text check (char_length(mime_type) <= 200),
  byte_size bigint check (byte_size is null or byte_size >= 0),
  width integer check (width is null or width > 0),
  height integer check (height is null or height > 0),
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now()
);
create index if not exists brand_assets_user_idx
  on public.brand_assets (user_id, created_at desc);

-- ---------------------------------------------------------------------------
-- 2. Social connections (encrypted tokens only — never plaintext)
-- ---------------------------------------------------------------------------
create table if not exists public.social_connections (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  provider text not null check (provider in
    ('meta', 'threads', 'tiktok', 'linkedin', 'youtube', 'x', 'pinterest')),
  external_account_id text not null check (char_length(external_account_id) between 1 and 300),
  external_account_name text check (char_length(external_account_name) <= 300),
  status text not null default 'pending'
    check (status in ('pending', 'connected', 'expired', 'revoked', 'error')),
  scopes text[] not null default '{}',
  -- AES-256-GCM envelope parts. Ciphertext/IV are base64url text.
  access_token_ciphertext text,
  access_token_iv text,
  refresh_token_ciphertext text,
  refresh_token_iv text,
  token_key_id text check (char_length(token_key_id) <= 64),
  token_alg text not null default 'AES-256-GCM' check (token_alg = 'AES-256-GCM'),
  token_expires_at timestamptz,
  last_error_code text check (char_length(last_error_code) <= 120),
  connected_at timestamptz,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  unique (user_id, provider, external_account_id),
  check ((access_token_ciphertext is null) = (access_token_iv is null)),
  check ((refresh_token_ciphertext is null) = (refresh_token_iv is null)),
  check (status <> 'connected' or access_token_ciphertext is not null)
);
create index if not exists social_connections_user_idx
  on public.social_connections (user_id, provider, status);

-- ---------------------------------------------------------------------------
-- 3. Campaigns, posts, variants, media, schedules
-- ---------------------------------------------------------------------------
create table if not exists public.social_campaigns (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  brand_profile_id uuid references public.brand_profiles(id) on delete set null,
  name text not null check (char_length(name) between 1 and 160),
  goal text check (char_length(goal) <= 500),
  status text not null default 'draft'
    check (status in ('draft', 'active', 'paused', 'completed', 'archived')),
  starts_on date,
  ends_on date,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  check (ends_on is null or starts_on is null or ends_on >= starts_on)
);
create index if not exists social_campaigns_user_idx
  on public.social_campaigns (user_id, status, created_at desc);

create table if not exists public.social_posts (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  campaign_id uuid references public.social_campaigns(id) on delete set null,
  brand_profile_id uuid references public.brand_profiles(id) on delete set null,
  title text check (char_length(title) <= 300),
  body text not null default '' check (char_length(body) <= 63206),
  status text not null default 'draft'
    check (status in ('draft', 'in_review', 'approved', 'scheduled',
                      'publishing', 'published', 'partially_published',
                      'failed', 'archived')),
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now()
);
create index if not exists social_posts_user_idx
  on public.social_posts (user_id, status, created_at desc);

create table if not exists public.social_post_variants (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  post_id uuid not null references public.social_posts(id) on delete cascade,
  provider text not null check (provider in
    ('meta', 'threads', 'tiktok', 'linkedin', 'youtube', 'x', 'pinterest')),
  title text check (char_length(title) <= 300),
  body text not null default '' check (char_length(body) <= 63206),
  hashtags text[] not null default '{}',
  status text not null default 'draft'
    check (status in ('draft', 'ready', 'scheduled', 'publishing',
                      'published', 'failed', 'skipped')),
  external_post_id text check (char_length(external_post_id) <= 300),
  external_post_url text check (char_length(external_post_url) <= 1000),
  published_at timestamptz,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  unique (post_id, provider)
);
create index if not exists social_post_variants_user_idx
  on public.social_post_variants (user_id, provider, status);

create table if not exists public.social_media_assets (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  post_id uuid references public.social_posts(id) on delete cascade,
  kind text not null check (kind in ('image', 'video', 'carousel_item', 'other')),
  storage_key text not null check (char_length(storage_key) between 1 and 1000),
  mime_type text check (char_length(mime_type) <= 200),
  byte_size bigint check (byte_size is null or byte_size >= 0),
  width integer check (width is null or width > 0),
  height integer check (height is null or height > 0),
  duration_seconds numeric check (duration_seconds is null or duration_seconds >= 0),
  sort_order integer not null default 0,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now()
);
create index if not exists social_media_assets_user_idx
  on public.social_media_assets (user_id, post_id, sort_order);

create table if not exists public.social_schedules (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  post_id uuid not null references public.social_posts(id) on delete cascade,
  scheduled_for timestamptz not null,
  timezone text not null default 'Asia/Karachi' check (char_length(timezone) <= 64),
  status text not null default 'pending'
    check (status in ('pending', 'claimed', 'done', 'cancelled', 'failed')),
  claimed_at timestamptz,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now()
);
create index if not exists social_schedules_due_idx
  on public.social_schedules (status, scheduled_for) where status = 'pending';
create index if not exists social_schedules_user_idx
  on public.social_schedules (user_id, scheduled_for desc);

-- ---------------------------------------------------------------------------
-- 4. Publish jobs + logs (Worker-written; idempotency enforced here)
-- ---------------------------------------------------------------------------
create table if not exists public.social_publish_jobs (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  post_id uuid not null references public.social_posts(id) on delete cascade,
  variant_id uuid references public.social_post_variants(id) on delete set null,
  connection_id uuid not null references public.social_connections(id) on delete restrict,
  provider text not null check (provider in
    ('meta', 'threads', 'tiktok', 'linkedin', 'youtube', 'x', 'pinterest')),
  idempotency_key text not null
    check (idempotency_key ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$'),
  status text not null default 'queued'
    check (status in ('queued', 'running', 'succeeded', 'failed',
                      'dead_letter', 'cancelled')),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  max_attempts integer not null default 5 check (max_attempts between 1 and 10),
  next_attempt_at timestamptz,
  last_error_category text check (char_length(last_error_category) <= 60),
  last_error_code text check (char_length(last_error_code) <= 120),
  external_post_id text check (char_length(external_post_id) <= 300),
  external_post_url text check (char_length(external_post_url) <= 1000),
  scheduled_for timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  -- One job per idempotency key per user: retried enqueues collide here
  -- instead of double-posting.
  unique (user_id, idempotency_key)
);
create index if not exists social_publish_jobs_due_idx
  on public.social_publish_jobs (status, next_attempt_at)
  where status in ('queued', 'failed');
create index if not exists social_publish_jobs_user_idx
  on public.social_publish_jobs (user_id, created_at desc);
create unique index if not exists social_publish_jobs_external_idx
  on public.social_publish_jobs (provider, external_post_id)
  where external_post_id is not null;

create table if not exists public.social_publish_logs (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  job_id uuid not null references public.social_publish_jobs(id) on delete cascade,
  attempt integer not null check (attempt >= 1),
  outcome text not null
    check (outcome in ('started', 'succeeded', 'failed', 'retry_scheduled', 'dead_letter')),
  provider_status integer,
  error_category text check (char_length(error_category) <= 60),
  error_code text check (char_length(error_code) <= 120),
  -- Redacted detail only: never store tokens, auth headers, or full
  -- provider payloads here.
  detail text check (char_length(detail) <= 1000),
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now()
);
create index if not exists social_publish_logs_job_idx
  on public.social_publish_logs (job_id, created_at);
create index if not exists social_publish_logs_user_idx
  on public.social_publish_logs (user_id, created_at desc);

-- ---------------------------------------------------------------------------
-- 5. Analytics snapshots, comments, approvals, activity
-- ---------------------------------------------------------------------------
create table if not exists public.social_analytics_snapshots (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  connection_id uuid references public.social_connections(id) on delete set null,
  variant_id uuid references public.social_post_variants(id) on delete set null,
  provider text not null check (provider in
    ('meta', 'threads', 'tiktok', 'linkedin', 'youtube', 'x', 'pinterest')),
  external_post_id text check (char_length(external_post_id) <= 300),
  -- Normalized metrics with per-metric quality tags, e.g.
  -- {"views": {"value": 1200, "quality": "actual"},
  --  "reach": {"value": null, "quality": "unavailable"}}
  -- quality in ('actual', 'estimated', 'unavailable'); unavailable values
  -- are null, never 0. Shape enforced by the Worker normalizer.
  metrics jsonb not null default '{}'::jsonb,
  captured_at timestamptz not null default pg_catalog.now(),
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now()
);
create index if not exists social_analytics_user_idx
  on public.social_analytics_snapshots (user_id, provider, captured_at desc);

create table if not exists public.social_comments (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  connection_id uuid references public.social_connections(id) on delete set null,
  variant_id uuid references public.social_post_variants(id) on delete set null,
  provider text not null check (provider in
    ('meta', 'threads', 'tiktok', 'linkedin', 'youtube', 'x', 'pinterest')),
  external_comment_id text not null check (char_length(external_comment_id) between 1 and 300),
  author_name text check (char_length(author_name) <= 300),
  body text check (char_length(body) <= 5000),
  status text not null default 'visible'
    check (status in ('visible', 'hidden', 'replied', 'deleted', 'spam')),
  commented_at timestamptz,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  unique (user_id, provider, external_comment_id)
);
create index if not exists social_comments_user_idx
  on public.social_comments (user_id, provider, created_at desc);

create table if not exists public.social_approvals (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  post_id uuid not null references public.social_posts(id) on delete cascade,
  requested_by uuid references auth.users(id) on delete set null,
  decided_by uuid references auth.users(id) on delete set null,
  status text not null default 'pending'
    check (status in ('pending', 'approved', 'rejected', 'changes_requested')),
  note text check (char_length(note) <= 1000),
  decided_at timestamptz,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now()
);
create index if not exists social_approvals_user_idx
  on public.social_approvals (user_id, status, created_at desc);

create table if not exists public.social_activity_logs (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  action text not null check (char_length(action) between 1 and 80),
  entity_type text check (char_length(entity_type) <= 60),
  entity_id uuid,
  -- Redacted metadata only; no tokens or secrets.
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now()
);
create index if not exists social_activity_logs_user_idx
  on public.social_activity_logs (user_id, created_at desc);

-- ---------------------------------------------------------------------------
-- 6. updated_at triggers
-- ---------------------------------------------------------------------------
do $$
declare
  t text;
begin
  foreach t in array array[
    'brand_profiles', 'brand_assets', 'social_connections',
    'social_campaigns', 'social_posts', 'social_post_variants',
    'social_media_assets', 'social_schedules', 'social_publish_jobs',
    'social_publish_logs', 'social_analytics_snapshots', 'social_comments',
    'social_approvals', 'social_activity_logs'
  ] loop
    execute format('drop trigger if exists %I on public.%I',
                   t || '_set_updated_at', t);
    execute format(
      'create trigger %I before update on public.%I '
      'for each row execute function public.social_studio_set_updated_at()',
      t || '_set_updated_at', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 7. RLS: enable everywhere, owner-only policies, least-privilege grants.
--    Group A (user content): owner CRUD for authenticated.
--    Group B (connections/jobs/logs/analytics/comments/activity):
--      owner SELECT only for authenticated; writes via service_role.
-- ---------------------------------------------------------------------------
do $$
declare
  t text;
begin
  foreach t in array array[
    'brand_profiles', 'brand_assets', 'social_campaigns', 'social_posts',
    'social_post_variants', 'social_media_assets', 'social_schedules',
    'social_approvals'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated', t);
    execute format('grant select, insert, update, delete on table public.%I to authenticated', t);
    execute format('grant select, insert, update, delete on table public.%I to service_role', t);
    execute format('drop policy if exists %I on public.%I', t || '_owner_select', t);
    execute format('drop policy if exists %I on public.%I', t || '_owner_insert', t);
    execute format('drop policy if exists %I on public.%I', t || '_owner_update', t);
    execute format('drop policy if exists %I on public.%I', t || '_owner_delete', t);
    execute format(
      'create policy %I on public.%I for select to authenticated '
      'using (auth.uid() = user_id)', t || '_owner_select', t);
    execute format(
      'create policy %I on public.%I for insert to authenticated '
      'with check (auth.uid() = user_id)', t || '_owner_insert', t);
    execute format(
      'create policy %I on public.%I for update to authenticated '
      'using (auth.uid() = user_id) with check (auth.uid() = user_id)',
      t || '_owner_update', t);
    execute format(
      'create policy %I on public.%I for delete to authenticated '
      'using (auth.uid() = user_id)', t || '_owner_delete', t);
  end loop;

  foreach t in array array[
    'social_connections', 'social_publish_jobs', 'social_publish_logs',
    'social_analytics_snapshots', 'social_comments', 'social_activity_logs'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated', t);
    execute format('grant select on table public.%I to authenticated', t);
    execute format('grant select, insert, update, delete on table public.%I to service_role', t);
    execute format('drop policy if exists %I on public.%I', t || '_owner_select', t);
    execute format(
      'create policy %I on public.%I for select to authenticated '
      'using (auth.uid() = user_id)', t || '_owner_select', t);
  end loop;
end $$;

-- NOTE: social_connections owner-SELECT still exposes ciphertext columns to
-- the owner's own session via PostgREST. Ciphertext without the Worker-held
-- key is not usable, but when this is applied, prefer a Worker endpoint
-- that returns connection metadata only, and consider revoking the
-- authenticated SELECT grant above if the client never queries it directly.

commit;
