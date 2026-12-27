-- 2026-12-28: Batch B security hardening (migration #33, Phases 4-9).
-- NOT applied by the authoring batch; coordinator/owner applies after a
-- verified backup, after #32 (20261228000200). Worker code is compatible
-- before and after (chat-session writes already go through the Worker
-- service role with a verified owner; CRM writes already go through the
-- Worker; the rate-limit RPC signature is unchanged; settle metadata
-- additions are ignored by the older function). No prices, credits,
-- tiers, multipliers or allowances change. Image flag untouched (OFF).
--
-- Contents:
--  14) Direct PostgREST writes revoked: authenticated loses
--      INSERT/UPDATE on crm_leads/crm_activities/outreach_sequences/
--      chat_sessions (SELECT/DELETE own rows remain for browser reads
--      and the outreach delete fallback). Owner-immutable triggers and
--      a CRM plan-cap trigger make caps unbypassable even via the
--      service-role Worker path; chat_sessions gets a count/size
--      backstop. Service role keeps full access for Worker paths.
--  13) Rate-limit boundary smoothing: weighted previous-window count
--      so 2x-limit bursts across a fixed-window boundary are blunted.
--  15) Newsletter double opt-in columns (status/confirmed_at/token
--      hash) prepared; existing rows stay 'subscribed'. Enabling
--      confirmation email is an owner step (sender configuration).
--  16) Image-generation settle floor 12/45 (was +2).
begin;
set local lock_timeout = '4s';
set local statement_timeout = '60s';

do $$
begin
  if pg_catalog.to_regclass('public.applied_migrations') is null then
    raise exception 'applied_migrations missing: apply the ledger migration first';
  end if;
  if not exists (select 1 from public.applied_migrations
                  where version = '20261228000200') then
    raise exception 'Prerequisite 20261228000200 (polar reconciliation) not applied';
  end if;
  if pg_catalog.to_regclass('public.crm_leads') is null
     or pg_catalog.to_regclass('public.crm_activities') is null
     or pg_catalog.to_regclass('public.outreach_sequences') is null
     or pg_catalog.to_regclass('public.chat_sessions') is null
     or pg_catalog.to_regclass('public.newsletter_subscribers') is null
     or pg_catalog.to_regclass('public.jevexa_rate_limits') is null
     or pg_catalog.to_regprocedure(
          'public.jevexa_credit_settle(uuid,uuid,integer,integer,jsonb)') is null
     or pg_catalog.to_regprocedure(
          'public.jevexa_rate_limit_check(text,integer,integer)') is null then
    raise exception 'Required Batch B prerequisite objects missing; apply earlier migrations first';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 14) Direct-write revocation + owner/cap triggers
-- ---------------------------------------------------------------------
revoke all on public.crm_leads, public.crm_activities,
  public.outreach_sequences, public.chat_sessions
  from public, anon, authenticated;
grant select, delete on public.crm_leads, public.crm_activities,
  public.outreach_sequences, public.chat_sessions to authenticated;
grant select, insert, update, delete on public.crm_leads,
  public.crm_activities, public.outreach_sequences,
  public.chat_sessions to service_role;

alter table public.crm_leads enable row level security;
alter table public.crm_activities enable row level security;
alter table public.outreach_sequences enable row level security;
alter table public.chat_sessions enable row level security;

-- Replace FOR ALL owner policies with SELECT/DELETE-only policies so
-- the policy layer matches the grant layer (defence in depth).
drop policy if exists "Users can manage own crm_leads" on public.crm_leads;
drop policy if exists "Users can manage own crm_activities" on public.crm_activities;
drop policy if exists "Users can manage own outreach_sequences" on public.outreach_sequences;
drop policy if exists "Users can view their own chat sessions" on public.chat_sessions;
drop policy if exists "Users can insert their own chat sessions" on public.chat_sessions;
drop policy if exists "Users can update their own chat sessions" on public.chat_sessions;
drop policy if exists "Users can delete their own chat sessions" on public.chat_sessions;
drop policy if exists "jevexa_crm_leads_select_own" on public.crm_leads;
drop policy if exists "jevexa_crm_leads_delete_own" on public.crm_leads;
drop policy if exists "jevexa_crm_activities_select_own" on public.crm_activities;
drop policy if exists "jevexa_crm_activities_delete_own" on public.crm_activities;
drop policy if exists "jevexa_outreach_sequences_select_own" on public.outreach_sequences;
drop policy if exists "jevexa_outreach_sequences_delete_own" on public.outreach_sequences;
drop policy if exists "jevexa_chat_sessions_select_own" on public.chat_sessions;
drop policy if exists "jevexa_chat_sessions_delete_own" on public.chat_sessions;

create policy "jevexa_crm_leads_select_own" on public.crm_leads
  for select using (auth.uid() = user_id);
create policy "jevexa_crm_leads_delete_own" on public.crm_leads
  for delete using (auth.uid() = user_id);
create policy "jevexa_crm_activities_select_own" on public.crm_activities
  for select using (auth.uid() = user_id);
create policy "jevexa_crm_activities_delete_own" on public.crm_activities
  for delete using (auth.uid() = user_id);
create policy "jevexa_outreach_sequences_select_own" on public.outreach_sequences
  for select using (auth.uid() = user_id);
create policy "jevexa_outreach_sequences_delete_own" on public.outreach_sequences
  for delete using (auth.uid() = user_id);
create policy "jevexa_chat_sessions_select_own" on public.chat_sessions
  for select using (auth.uid() = user_id);
create policy "jevexa_chat_sessions_delete_own" on public.chat_sessions
  for delete using (auth.uid() = user_id);

-- Owner is immutable: no update (even service-role) may move a row to
-- another user. This closes the chat-session upsert race at DB level.
create or replace function public.jevexa_owner_immutable()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.user_id is distinct from old.user_id then
    raise exception 'user_id is immutable';
  end if;
  return new;
end;
$$;
revoke all on function public.jevexa_owner_immutable() from public, anon, authenticated;

drop trigger if exists trg_crm_leads_owner_immutable on public.crm_leads;
create trigger trg_crm_leads_owner_immutable
  before update of user_id on public.crm_leads
  for each row execute function public.jevexa_owner_immutable();
drop trigger if exists trg_crm_activities_owner_immutable on public.crm_activities;
create trigger trg_crm_activities_owner_immutable
  before update of user_id on public.crm_activities
  for each row execute function public.jevexa_owner_immutable();
drop trigger if exists trg_outreach_sequences_owner_immutable on public.outreach_sequences;
create trigger trg_outreach_sequences_owner_immutable
  before update of user_id on public.outreach_sequences
  for each row execute function public.jevexa_owner_immutable();
drop trigger if exists trg_chat_sessions_owner_immutable on public.chat_sessions;
create trigger trg_chat_sessions_owner_immutable
  before update of user_id on public.chat_sessions
  for each row execute function public.jevexa_owner_immutable();

-- CRM plan cap as a DB backstop (same caps the Worker enforces:
-- Free 50 / Lite 250 / Pro 1,000 / Max 5,000 / Ultra 25,000; DB
-- aliases starter=Lite, business=Max; unknown/missing plan = Free).
-- A per-user advisory lock serialises concurrent inserts so parallel
-- requests cannot both pass the count check.
create or replace function public.jevexa_crm_leads_cap()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_plan text;
  v_cap integer;
  v_count integer;
begin
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('jevexa_crm_cap:' || new.user_id::text, 0));
  select lower(coalesce(plan, 'free')) into v_plan
  from public.user_credits where user_id = new.user_id;
  v_cap := case coalesce(v_plan, 'free')
    when 'lite' then 250
    when 'starter' then 250
    when 'pro' then 1000
    when 'max' then 5000
    when 'business' then 5000
    when 'ultra' then 25000
    else 50
  end;
  select count(*) into v_count
  from public.crm_leads where user_id = new.user_id;
  if v_count >= v_cap then
    raise exception 'crm_contact_limit_reached' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
revoke all on function public.jevexa_crm_leads_cap() from public, anon, authenticated;

drop trigger if exists trg_crm_leads_cap on public.crm_leads;
create trigger trg_crm_leads_cap
  before insert on public.crm_leads
  for each row execute function public.jevexa_crm_leads_cap();

-- Chat-session backstops: at most 200 stored sessions per user and a
-- 2 MiB messages payload (Worker sanitisation is tighter; this only
-- bounds abuse if a future write path forgets to check).
create or replace function public.jevexa_chat_sessions_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if pg_catalog.pg_column_size(new.messages) > 2097152 then
    raise exception 'chat_session_messages_too_large' using errcode = 'P0001';
  end if;
  if tg_op = 'INSERT' then
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('jevexa_chat_sessions:' || new.user_id::text, 0));
    select count(*) into v_count
    from public.chat_sessions
    where user_id = new.user_id and id is distinct from new.id;
    if v_count >= 200 then
      raise exception 'chat_session_limit_reached' using errcode = 'P0001';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.jevexa_chat_sessions_guard() from public, anon, authenticated;

drop trigger if exists trg_chat_sessions_guard on public.chat_sessions;
create trigger trg_chat_sessions_guard
  before insert or update on public.chat_sessions
  for each row execute function public.jevexa_chat_sessions_guard();

-- ---------------------------------------------------------------------
-- 15) Newsletter double opt-in columns (prepared, not yet enforced)
-- ---------------------------------------------------------------------
alter table public.newsletter_subscribers
  add column if not exists status text not null default 'subscribed',
  add column if not exists confirmed_at timestamptz,
  add column if not exists confirm_token_hash text,
  add column if not exists confirm_expires_at timestamptz;
do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conrelid = 'public.newsletter_subscribers'::regclass
      and conname = 'newsletter_subscribers_status_check'
  ) then
    alter table public.newsletter_subscribers
      add constraint newsletter_subscribers_status_check
      check (status in ('pending', 'subscribed', 'unsubscribed'));
  end if;
end $$;
create index if not exists newsletter_subscribers_status_idx
  on public.newsletter_subscribers (status);

-- ---------------------------------------------------------------------
-- 13) Rate-limit boundary smoothing (weighted sliding window)
-- ---------------------------------------------------------------------
alter table public.jevexa_rate_limits
  add column if not exists prev_hit_count integer not null default 0
    check (prev_hit_count >= 0);

create or replace function public.jevexa_rate_limit_check(
  p_key text,
  p_window_seconds integer,
  p_max_hits integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := pg_catalog.now();
  v_window interval := make_interval(secs => least(greatest(coalesce(p_window_seconds, 60), 1), 86400));
  v_max integer := least(greatest(coalesce(p_max_hits, 10), 1), 10000);
  v_row public.jevexa_rate_limits%rowtype;
  v_elapsed_ratio numeric;
  v_weighted numeric;
begin
  if p_key is null or char_length(btrim(p_key)) = 0 or char_length(p_key) > 180 then
    raise exception 'Invalid rate limit key';
  end if;

  -- Window rollover keeps the previous window's count (decayed by the
  -- elapsed fraction below) instead of resetting to zero, so a burst
  -- straddling the boundary cannot reach 2x the limit. Rollovers of
  -- two or more windows decay the previous count to zero.
  insert into public.jevexa_rate_limits
    (bucket_key, window_start, hit_count, prev_hit_count, expires_at)
  values (p_key, v_now, 1, 0, v_now + v_window)
  on conflict (bucket_key) do update set
    prev_hit_count = case
      when public.jevexa_rate_limits.expires_at > v_now
        then public.jevexa_rate_limits.prev_hit_count
      when public.jevexa_rate_limits.expires_at + v_window > v_now
        then public.jevexa_rate_limits.hit_count
      else 0 end,
    window_start = case
      when public.jevexa_rate_limits.expires_at > v_now
        then public.jevexa_rate_limits.window_start
      when public.jevexa_rate_limits.expires_at + v_window > v_now
        then public.jevexa_rate_limits.expires_at
      else v_now end,
    hit_count = case
      when public.jevexa_rate_limits.expires_at <= v_now then 1
      else public.jevexa_rate_limits.hit_count + 1 end,
    expires_at = case
      when public.jevexa_rate_limits.expires_at > v_now
        then public.jevexa_rate_limits.expires_at
      when public.jevexa_rate_limits.expires_at + v_window > v_now
        then public.jevexa_rate_limits.expires_at + v_window
      else v_now + v_window end
  returning * into v_row;

  v_elapsed_ratio := least(1, greatest(0,
    extract(epoch from (v_now - v_row.window_start))
    / greatest(1, extract(epoch from v_window))));
  v_weighted := v_row.hit_count
    + v_row.prev_hit_count * (1 - v_elapsed_ratio);

  if v_weighted > v_max then
    return pg_catalog.jsonb_build_object(
      'allowed', false,
      'count', v_row.hit_count,
      'weighted_count', round(v_weighted, 2),
      'limit', v_max,
      'retry_after', greatest(1, ceil(extract(epoch from (v_row.expires_at - v_now)))::integer)
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'allowed', true,
    'count', v_row.hit_count,
    'weighted_count', round(v_weighted, 2),
    'limit', v_max,
    'remaining', greatest(0, floor(v_max - v_weighted)::integer)
  );
end;
$$;
revoke all on function public.jevexa_rate_limit_check(text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.jevexa_rate_limit_check(text, integer, integer)
  to service_role;

-- ---------------------------------------------------------------------
-- 16) Image-generation settle floor 12/45 (function from #31 with
-- only the floor block changed; see inline comment)
-- ---------------------------------------------------------------------
create or replace function public.jevexa_credit_settle(
  p_user_id uuid,
  p_request_id uuid,
  p_usage_tokens integer,
  p_extra_credits integer default 0,
  p_metadata jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set timezone = 'UTC'
as $$
declare
  v_balance numeric;
  v_plan text;
  v_charge numeric;
  v_min_expected numeric;
  v_search_count integer := 0;
  v_daily_limit integer;
  v_used_today integer := 0;
  v_applied_extra numeric := 0;
  v_attachment_surcharge numeric := 0;
  v_extra_surcharge numeric := 0;
  v_metadata jsonb;
  v_reservation public.credit_reservations%rowtype;
  v_tokens integer;
  v_description text;
  v_hold numeric := 0;
begin
  v_tokens := p_usage_tokens;
  if v_tokens is null or v_tokens < 0 then raise exception 'Invalid usage'; end if;

  select balance, plan into v_balance, v_plan from public.user_credits
  where user_id = p_user_id for update;
  if not found then raise exception 'Credit account is not provisioned'; end if;

  select * into v_reservation from public.credit_reservations
  where user_id = p_user_id and request_id = p_request_id for update;
  if not found then raise exception 'Credit reservation was not found'; end if;

  if v_reservation.status = 'settled' then
    v_applied_extra := coalesce((v_reservation.provider_usage->>'extra_credits')::numeric, 0);
    return pg_catalog.jsonb_build_object(
      'ok', true,
      'duplicate', true,
      'charged_credits', v_reservation.charged_credits,
      'extra_credits_charged', v_applied_extra,
      'total_charged_credits', v_reservation.charged_credits + v_applied_extra,
      'balance', v_balance
    );
  end if;

  -- P1: a hold swept as expired_timeout after output was produced may
  -- still settle against the (already refunded) balance, so delivered
  -- work is charged exactly once instead of becoming free. Any other
  -- release (cancel/failure) stays terminal.
  if v_reservation.status = 'reserved' then
    v_hold := v_reservation.reserved_credits;
  elsif v_reservation.status = 'released'
      and v_reservation.release_reason = 'expired_timeout' then
    v_hold := 0;
  else
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'reservation_released');
  end if;

  v_charge := (p_metadata->>'charged_credits')::numeric;
  if v_charge is null or v_charge < 0.10 or v_charge > 2147483647
      or round(v_charge, 2) <> v_charge or coalesce(p_extra_credits, 0) <> 0 then
    raise exception 'Invalid measured charge';
  end if;

  v_search_count := greatest(
    coalesce(nullif(p_metadata->>'search_count', '')::integer, 0),
    case when (p_metadata->>'web_search')::boolean is true then 1 else 0 end
  );

  -- Phase A+B: SQL floor now includes attachment/document surcharges and
  -- other extra surcharges (generated images), not only web search.
  -- extra_surcharge includes search/image credits when present; SQL floors
  -- it independently below so it can never understate them (no double count:
  -- greatest(), not addition).
  if coalesce(p_metadata->>'attachment_surcharge', '') <> ''
     and (p_metadata->>'attachment_surcharge') !~ '^[0-9]+(\.[0-9]{1,2})?$' then
    raise exception 'Invalid surcharge metadata';
  end if;
  if coalesce(p_metadata->>'extra_surcharge', '') <> ''
     and (p_metadata->>'extra_surcharge') !~ '^[0-9]+(\.[0-9]{1,2})?$' then
    raise exception 'Invalid surcharge metadata';
  end if;
  v_attachment_surcharge := greatest(
    coalesce(nullif(p_metadata->>'attachment_surcharge', '')::numeric, 0), 0);
  -- Independent floor: an under-reported extra_surcharge aggregate can
  -- never suppress the search (search_count x 2) or generated-image (12/45)
  -- minimums verified here in SQL.
  -- Batch B (audit 16): generated-image floor is the owner-approved
  -- flat charge — Standard 12 / Quality 45 — never the +2 attachment
  -- surcharge. Quality is read from metadata; an explicit
  -- image_generation_credits must be exactly 12 or 45 and can only
  -- raise the floor. Attachment surcharge (+2 vision input) stays in
  -- v_attachment_surcharge, separate from generation.
  if coalesce(p_metadata->>'image_generation_credits', '') <> ''
     and (p_metadata->>'image_generation_credits') not in ('12', '45', '12.0', '45.0', '12.00', '45.00') then
    raise exception 'Invalid image generation credits';
  end if;
  v_extra_surcharge := greatest(
    coalesce(nullif(p_metadata->>'extra_surcharge', '')::numeric, 0),
    (v_search_count * 2)::numeric,
    case when coalesce(p_metadata->>'image_generation', '') in ('true','t','yes','on','1')
         then case when coalesce(p_metadata->>'image_quality', '') = 'quality'
                   then 45::numeric else 12::numeric end
         else 0 end,
    coalesce(nullif(p_metadata->>'image_generation_credits', '')::numeric, 0),
    0);
  if v_attachment_surcharge > 10000 or v_extra_surcharge > 10000 then
    raise exception 'Invalid surcharge metadata';
  end if;
  v_min_expected := public.jevexa_calc_credits(
    v_tokens,
    coalesce(v_reservation.credits_per_1000_tokens, 1)::numeric,
    v_attachment_surcharge + v_extra_surcharge
  );
  if v_charge < v_min_expected then
    raise exception 'Charge below SQL-verified usage floor';
  end if;

  if v_search_count > 0 then
    v_daily_limit := public.jevexa_web_search_daily_limit(v_plan);
    select coalesce(sum(
      coalesce(nullif(metadata->>'search_count', '')::integer,
        case when (metadata->>'web_search')::boolean is true then 1 else 0 end)
    ), 0) into v_used_today
    from public.credit_transactions
    where user_id = p_user_id
      and type = 'usage'
      and created_at >= pg_catalog.date_trunc('day', pg_catalog.now() at time zone 'UTC') at time zone 'UTC';
    if v_daily_limit <= 0 or (v_used_today + v_search_count) > v_daily_limit then
      perform public.jevexa_credit_release(p_user_id, p_request_id, 'search_quota_exceeded');
      return pg_catalog.jsonb_build_object('ok', false, 'error', 'web_search_daily_limit');
    end if;
  end if;

  if v_charge > v_balance + v_hold then
    perform public.jevexa_credit_release(p_user_id, p_request_id, 'insufficient_credits_at_settle');
    return pg_catalog.jsonb_build_object('ok', false, 'error', 'insufficient_credits');
  end if;

  v_metadata := (p_metadata - 'extra_credits') || pg_catalog.jsonb_build_object(
    'total_tokens', v_tokens,
    'search_count', v_search_count,
    'sql_verified_floor', v_min_expected,
    'attachment_surcharge', v_attachment_surcharge,
    'extra_surcharge', v_extra_surcharge
  );

  update public.user_credits
  set balance = v_balance + v_hold - v_charge,
      updated_at = pg_catalog.now()
  where user_id = p_user_id
  returning balance into v_balance;

  update public.credit_reservations
  set status = 'settled',
      charged_credits = v_charge,
      search_count = v_search_count,
      provider_usage = v_metadata,
      completed_at = pg_catalog.now(),
      settled_at = pg_catalog.now(),
      release_reason = null,
      released_at = null
  where id = v_reservation.id;

  if v_reservation.service = 'content_generation' then
    v_description := 'Content generation usage';
  elsif v_reservation.service like 'ai_chat%' then
    v_description := 'AI chat usage';
  else
    v_description := 'AI service usage';
  end if;

  insert into public.credit_transactions (
    user_id, amount, description, type, reference, service, status, request_id, metadata
  ) values (
    p_user_id,
    -v_charge,
    v_description,
    'usage',
    'usage:' || p_request_id::text,
    v_reservation.service,
    'settled',
    p_request_id,
    v_metadata
  );

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'duplicate', false,
    'charged_credits', v_charge,
    'extra_credits_charged', v_applied_extra,
    'total_charged_credits', v_charge,
    'balance', v_balance,
    'total_tokens', v_tokens
  );
end;
$$;
revoke all on function public.jevexa_credit_settle(uuid, uuid, integer, integer, jsonb) from public, anon, authenticated;
grant execute on function public.jevexa_credit_settle(uuid, uuid, integer, integer, jsonb) to service_role;

insert into public.applied_migrations (version, filename, notes)
values (
  '20261228000300',
  'supabase/migrations/20261228000300_security_hardening.sql',
  'Batch B security: direct PostgREST write revocation + owner/cap triggers, rate-limit boundary smoothing, newsletter double opt-in columns, image settle floor 12/45'
)
on conflict (version) do nothing;

notify pgrst, 'reload schema';
commit;
