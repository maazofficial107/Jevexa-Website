begin;

-- r55 earning-max: atomic feature-quota claims + welcome-wallet edge repair.
-- Additive/backward-compatible. Owner applies in Supabase SQL Editor after
-- 20261224000100. Until applied, the worker falls back to count-based quota
-- checks (previous behaviour, no regression).

-- 1) Feature quota claims -----------------------------------------------------
-- A claim is inserted atomically (advisory lock per user+service) BEFORE
-- inference, closing the parallel-burst bypass where many requests passed
-- the count check before any reservation/transaction existed. Claims count
-- for 5 minutes; after that the settled usage transaction counts instead,
-- so a completed run is never double-counted for long.
create table if not exists public.jevexa_feature_quota_claims (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  service text not null check (char_length(service) between 1 and 80),
  window_start timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists jevexa_feature_quota_claims_lookup_idx
  on public.jevexa_feature_quota_claims (user_id, service, window_start, created_at);
alter table public.jevexa_feature_quota_claims enable row level security;
revoke all on public.jevexa_feature_quota_claims from public, anon, authenticated;
grant select, insert, update, delete on public.jevexa_feature_quota_claims to service_role;

create or replace function public.jevexa_feature_quota_claim(
  p_user_id uuid,
  p_service text,
  p_limit integer,
  p_window_start timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_used integer := 0;
  v_claim_id uuid;
begin
  if p_user_id is null or p_service is null or char_length(btrim(p_service)) = 0
     or p_limit is null or p_limit <= 0 or p_window_start is null then
    raise exception 'Invalid quota claim arguments';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('quota:' || p_user_id::text || ':' || p_service, 0));

  select
    (select count(*) from public.credit_transactions
      where user_id = p_user_id and type = 'usage' and service = p_service
        and created_at >= p_window_start)
    + (select count(*) from public.jevexa_feature_quota_claims c
      where c.user_id = p_user_id and c.service = p_service
        and c.window_start = p_window_start
        and c.created_at >= pg_catalog.now() - interval '5 minutes'
        and not exists (select 1 from public.credit_transactions t
          where t.user_id = p_user_id and t.type = 'usage' and t.service = p_service
            and t.created_at >= c.created_at))
  into v_used;

  if v_used >= p_limit then
    return pg_catalog.jsonb_build_object(
      'allowed', false, 'used', v_used, 'limit', p_limit);
  end if;

  insert into public.jevexa_feature_quota_claims (user_id, service, window_start)
  values (p_user_id, p_service, p_window_start)
  returning id into v_claim_id;

  -- Opportunistic prune of stale claims for this user/service.
  delete from public.jevexa_feature_quota_claims
   where user_id = p_user_id and service = p_service
     and created_at < pg_catalog.now() - interval '2 days';

  return pg_catalog.jsonb_build_object(
    'allowed', true, 'used', v_used, 'limit', p_limit, 'claim_id', v_claim_id);
end;
$$;
revoke all on function public.jevexa_feature_quota_claim(uuid, text, integer, timestamptz) from public, anon, authenticated;
grant execute on function public.jevexa_feature_quota_claim(uuid, text, integer, timestamptz) to service_role;

-- 2) Welcome wallet edge repair ----------------------------------------------
-- Previous RPC: if a wallet row already existed with balance 0 and no
-- welcome ledger (e.g. trigger created the row but not the grant), it
-- returned 0 forever. Now: grant exactly 100 once when the account is a
-- free wallet with balance <= 0, no welcome ledger, and no credit
-- transactions at all (so a user who already spent credits can never be
-- re-granted).
create or replace function public.jevexa_provision_welcome_wallet(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.user_credits%rowtype;
  v_created boolean := false;
  v_has_ledger boolean := false;
  v_has_any_tx boolean := false;
begin
  if p_user_id is null then
    raise exception 'User ID is required';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('welcome:' || p_user_id::text, 0));

  select * into v_row from public.user_credits where user_id = p_user_id for update;
  if not found then
    insert into public.user_credits (user_id, balance, monthly_allowance, plan, updated_at)
    values (p_user_id, 100, 0, 'free', pg_catalog.now())
    on conflict (user_id) do nothing
    returning * into v_row;

    if found then
      v_created := true;
      insert into public.credit_transactions (user_id, amount, description, type, reference)
      values (p_user_id, 100, 'Welcome credits', 'welcome', 'signup:' || p_user_id::text)
      on conflict do nothing;
    else
      select * into v_row from public.user_credits where user_id = p_user_id;
    end if;
  else
    select exists (
      select 1 from public.credit_transactions
       where user_id = p_user_id and reference = 'signup:' || p_user_id::text
    ) into v_has_ledger;
    select exists (
      select 1 from public.credit_transactions where user_id = p_user_id
    ) into v_has_any_tx;

    if not v_has_ledger and not v_has_any_tx
       and coalesce(v_row.balance, 0) <= 0
       and coalesce(v_row.plan, 'free') = 'free' then
      update public.user_credits
         set balance = 100, updated_at = pg_catalog.now()
       where user_id = p_user_id
      returning * into v_row;
      insert into public.credit_transactions (user_id, amount, description, type, reference)
      values (p_user_id, 100, 'Welcome credits', 'welcome', 'signup:' || p_user_id::text)
      on conflict do nothing;
      v_created := true;
    end if;
  end if;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'provisioned', v_created,
    'balance', v_row.balance,
    'monthly_allowance', v_row.monthly_allowance,
    'plan', v_row.plan
  );
end;
$$;
revoke all on function public.jevexa_provision_welcome_wallet(uuid) from public, anon, authenticated;
grant execute on function public.jevexa_provision_welcome_wallet(uuid) to service_role;

-- 3) Atomic web-search daily claim -------------------------------------------
-- Settled searches live in credit_transactions.metadata.search_count, so the
-- generic feature claim cannot count them. This variant counts settled
-- searches + fresh claims under the same advisory lock.
create or replace function public.jevexa_web_search_claim(
  p_user_id uuid,
  p_limit integer,
  p_window_start timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_used integer := 0;
  v_claim_id uuid;
begin
  if p_user_id is null or p_limit is null or p_limit <= 0 or p_window_start is null then
    raise exception 'Invalid web search claim arguments';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('quota:' || p_user_id::text || ':web_search', 0));

  select
    coalesce((select sum(coalesce(case when coalesce(metadata->>'search_count','') ~ '^[0-9]+$' then (metadata->>'search_count')::integer end,
                case when metadata->>'web_search' = 'true' then 1 else 0 end))
       from public.credit_transactions
      where user_id = p_user_id and type = 'usage'
        and created_at >= p_window_start), 0)
    + (select count(*) from public.jevexa_feature_quota_claims c
        where c.user_id = p_user_id and c.service = 'web_search'
          and c.window_start = p_window_start
          and c.created_at >= pg_catalog.now() - interval '5 minutes'
          and not exists (select 1 from public.credit_transactions t
            where t.user_id = p_user_id and t.type = 'usage'
              and t.created_at >= c.created_at
              and (coalesce(t.metadata->>'search_count', '') ~ '^[0-9]+$'
                   or t.metadata->>'web_search' = 'true')))
  into v_used;

  if v_used >= p_limit then
    return pg_catalog.jsonb_build_object(
      'allowed', false, 'used', v_used, 'limit', p_limit);
  end if;

  insert into public.jevexa_feature_quota_claims (user_id, service, window_start)
  values (p_user_id, 'web_search', p_window_start)
  returning id into v_claim_id;

  return pg_catalog.jsonb_build_object(
    'allowed', true, 'used', v_used, 'limit', p_limit, 'claim_id', v_claim_id);
end;
$$;
revoke all on function public.jevexa_web_search_claim(uuid, integer, timestamptz) from public, anon, authenticated;
grant execute on function public.jevexa_web_search_claim(uuid, integer, timestamptz) to service_role;


-- 4) Newsletter / contact tables referenced by worker code ------------------
-- Owner RLS evidence 2026-12-24: these tables were absent live while worker
-- inserts/deletes newsletter_subscribers and inserts contact_messages.
create table if not exists public.newsletter_subscribers (
  id uuid primary key default gen_random_uuid(),
  email text not null unique check (char_length(email) between 3 and 254),
  source text,
  created_at timestamptz not null default now()
);
alter table public.newsletter_subscribers enable row level security;
revoke all on public.newsletter_subscribers from public, anon, authenticated;
grant select, insert, update, delete on public.newsletter_subscribers to service_role;

create table if not exists public.contact_messages (
  id uuid primary key default gen_random_uuid(),
  name text,
  email text,
  subject text,
  message text,
  source text,
  created_at timestamptz not null default now()
);
alter table public.contact_messages enable row level security;
revoke all on public.contact_messages from public, anon, authenticated;
grant select, insert, update, delete on public.contact_messages to service_role;

insert into public.applied_migrations (version, filename, notes)
values (
  '20261224000200',
  'supabase/migrations/20261224000200_earning_max_quota_welcome.sql',
  'r55 atomic quota/search claims, welcome wallet repair, newsletter/contact tables'
)
on conflict (version) do nothing;

notify pgrst, 'reload schema';
commit;
