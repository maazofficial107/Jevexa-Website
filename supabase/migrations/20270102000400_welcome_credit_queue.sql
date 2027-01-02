-- =============================================================================
-- JEVEXA welcome-credit queue (#51, 2027-01-02). Global Intelligence r179.
--
-- Owner truth implemented here:
--   * Welcome grant stays exactly 100 credits, once per user.
--   * Hard ceiling: at most 500 welcome grants per UTC day. p_cap is
--     clamped to [0, 500] in SQL, so no caller can raise it.
--   * Signup/bootstrap still succeeds after the ceiling is reached: the
--     user is queued (status 'pending') instead of erroring, and the
--     bootstrap response carries reset_at (next UTC midnight) so the UI
--     can show the local reset time + countdown.
--   * After the UTC reset the queue is allocated automatically by
--     jevexa_welcome_queue_process() (Worker cron), FIFO, in idempotent
--     batches, whether or not the user is online.
--   * A queued user who is allocated gets exactly one notification row
--     (dedupe_key 'welcome_allocated:<user_id>') whose payload title is
--     exactly: Your 100 Welcome Credits Have Been Added!
--   * Existing users and paid accounts are unaffected: eligibility is
--     rechecked in SQL on every claim/process (free plan, balance <= 0,
--     zero credit_transactions, no welcome ledger row, email confirmed).
--
-- Production numbering truth (verified by coordinator 2027-01-02):
--   * The balance=0 signup-trigger guard effect is ALREADY LIVE in
--     production (handle_new_jevexa_user() creates an empty free wallet).
--   * The repo file #50 (20270102000300_welcome_grant_guard.sql) is
--     therefore SUPERSEDED/DUPLICATE for production: do NOT apply it
--     there. The custom ledger top stays #49 (20270102000200) until this
--     migration #51 (20270102000400) is applied after a fresh verified
--     logical backup. On a FRESH install the sequence is unchanged:
--     #50 runs (it is what creates the balance=0 trigger there), then #51.
--   * This migration only requires #49 in the ledger, so both paths work.
--
-- Apply ONLY after a fresh verified logical backup (Supabase Free has no
-- automatic backups/PITR; see supabase/BACKUP-AND-RECOVERY.md) and a
-- rolled-back rehearsal. Forward-only; never re-apply #1-#49. No prices,
-- plan credits, allowances or existing balances change.
--
-- Rollback notes (emergency only, verified backup first, forward-fix
-- preferred):
--   * Code rollback: point the Worker bootstrap back at
--     jevexa_provision_welcome_wallet and stop the queue cron. Queued
--     users then simply stay pending; nobody loses granted credits.
--   * Schema rollback (new forward migration, never edit this file):
--     export public.welcome_credit_queue where status='pending' first
--     (those are promised grants), then drop functions
--     jevexa_welcome_claim_or_queue(uuid,integer,text),
--     jevexa_welcome_queue_process(integer,integer),
--     jevexa_welcome_status(uuid),
--     jevexa_welcome_notification_ack(uuid),
--     jevexa_welcome_eligibility(uuid,text),
--     jevexa_welcome_grant(uuid,date), tables welcome_credit_queue,
--     welcome_daily_counter, notifications, and index
--     credit_transactions_user_reference_uidx.
--   * Granted welcome credits and their 'signup:<user_id>' ledger rows
--     are NEVER clawed back or deleted by a rollback; the ledger is
--     immutable. The applied_migrations row for #51 is never hand-deleted:
--     a rollback is recorded by its own forward migration.
-- =============================================================================
begin;
set local lock_timeout = '4s';
set local statement_timeout = '120s';

do $$
begin
  if pg_catalog.to_regclass('public.applied_migrations') is null then
    raise exception 'applied_migrations missing: apply the ledger migration first';
  end if;
  if not exists (select 1 from public.applied_migrations
                  where version = '20270102000200') then
    raise exception 'migration #49 (20270102000200) not applied: apply it before #51';
  end if;
  -- Duplicate precheck for the unique ledger index below. If duplicates
  -- exist the migration STOPS here for manual reconciliation; it never
  -- deletes or rewrites ledger rows to make the index fit.
  if exists (
    select 1
      from public.credit_transactions
     where reference is not null
     group by user_id, reference
    having pg_catalog.count(*) > 1
  ) then
    raise exception 'duplicate credit_transactions (user_id, reference) rows exist; reconcile manually before #51 (no rows were deleted)';
  end if;
end $$;

-- One ledger row per (user, reference): makes 'signup:<user_id>' welcome
-- grants structurally idempotent under retries/concurrency. NULL
-- references stay distinct (Postgres default), as before.
create unique index if not exists credit_transactions_user_reference_uidx
  on public.credit_transactions (user_id, reference);

-- Queue: one row per user, ever. Terminal rows (allocated/rejected/
-- cancelled) are kept as the audit record and block re-queueing.
create table if not exists public.welcome_credit_queue (
  user_id uuid primary key references auth.users(id) on delete cascade,
  status text not null default 'pending'
    check (status in ('pending', 'allocated', 'rejected', 'cancelled')),
  reason text,
  queued_at timestamptz not null default pg_catalog.now(),
  eligible_after timestamptz not null default pg_catalog.now(),
  allocated_at timestamptz,
  allocation_day date,
  attempts integer not null default 0 check (attempts >= 0),
  last_error text,
  guard_domain text,
  notified_at timestamptz,
  notification_seen_at timestamptz
);
create index if not exists welcome_credit_queue_pending_fifo_idx
  on public.welcome_credit_queue (queued_at, user_id)
  where status = 'pending';

-- Hard daily ceiling counter, one row per UTC grant day.
create table if not exists public.welcome_daily_counter (
  grant_day date primary key,
  granted_count integer not null default 0 check (granted_count >= 0)
);

-- In-app notifications (service-role only; the Worker reads/acks for the
-- signed-in user). payload carries locale keys plus the exact English
-- fallback title; the UI localises by title_key.
create table if not exists public.notifications (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  type text not null,
  dedupe_key text not null,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default pg_catalog.now(),
  read_at timestamptz,
  unique (user_id, dedupe_key)
);
create index if not exists notifications_unread_idx
  on public.notifications (user_id, created_at)
  where read_at is null;

-- RLS on with NO client policies; client grants revoked. Only the
-- service_role (Worker) and the security-definer RPCs below touch these.
alter table public.welcome_credit_queue enable row level security;
alter table public.welcome_daily_counter enable row level security;
alter table public.notifications enable row level security;
revoke all on public.welcome_credit_queue,
              public.welcome_daily_counter,
              public.notifications
  from public, anon, authenticated;
grant all on public.welcome_credit_queue,
             public.welcome_daily_counter,
             public.notifications
  to service_role;

comment on table public.welcome_credit_queue is
  'Welcome-credit FIFO queue (#51): one row per user; pending users are allocated 100 credits after the UTC daily ceiling resets. Service-role only.';
comment on table public.welcome_daily_counter is
  'Welcome grants per UTC day (#51); hard ceiling 500 enforced in the claim/process RPCs. Service-role only.';
comment on table public.notifications is
  'In-app notifications (#51), deduped by (user_id, dedupe_key); payload carries locale title_key + exact English title. Service-role only.';

-- Eligibility recheck, shared by claim + process. Returns one of:
-- eligible / already_granted / user_not_found / email_unconfirmed /
-- domain_changed / paid_plan / has_balance / has_transactions.
-- Internal only: EXECUTE is revoked from every API role below.
create or replace function public.jevexa_welcome_eligibility(
  p_user_id uuid,
  p_guard_domain text default null
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text;
  v_confirmed timestamptz;
  v_plan text;
  v_balance numeric;
begin
  select u.email, u.email_confirmed_at
    into v_email, v_confirmed
    from auth.users u
   where u.id = p_user_id;
  if not found then
    return 'user_not_found';
  end if;
  -- The domain that passed the Worker farming guard at queue time must
  -- still be the account email domain at allocation time.
  if p_guard_domain is not null and pg_catalog.btrim(p_guard_domain) <> ''
     and pg_catalog.lower(pg_catalog.split_part(coalesce(v_email, ''), '@', 2))
         <> pg_catalog.lower(pg_catalog.btrim(p_guard_domain)) then
    return 'domain_changed';
  end if;
  if exists (select 1 from public.credit_transactions t
              where t.user_id = p_user_id
                and t.reference = 'signup:' || p_user_id::text) then
    return 'already_granted';
  end if;
  select w.plan, w.balance into v_plan, v_balance
    from public.user_credits w
   where w.user_id = p_user_id;
  if found and coalesce(v_plan, 'free') <> 'free' then
    return 'paid_plan';
  end if;
  if exists (select 1 from public.credit_transactions t
              where t.user_id = p_user_id) then
    return 'has_transactions';
  end if;
  if found and coalesce(v_balance, 0) > 0 then
    return 'has_balance';
  end if;
  if v_confirmed is null then
    return 'email_unconfirmed';
  end if;
  return 'eligible';
end;
$$;

-- Atomic grant: ledger row first (unique index makes retries no-ops);
-- wallet +100 and the daily counter move ONLY if the ledger row was
-- actually inserted, all in the caller's transaction. Caller must have
-- checked eligibility and a free counter slot. Returns true when this
-- call granted. Internal only.
create or replace function public.jevexa_welcome_grant(
  p_user_id uuid,
  p_grant_day date
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_inserted integer;
begin
  insert into public.user_credits (user_id, balance, monthly_allowance, plan, updated_at)
  values (p_user_id, 0, 0, 'free', pg_catalog.now())
  on conflict (user_id) do nothing;

  insert into public.credit_transactions
    (user_id, amount, transaction_type, description, reference, type,
     service, status, metadata)
  values
    (p_user_id, 100, null, 'Welcome credits',
     'signup:' || p_user_id::text, 'welcome', null, 'settled',
     pg_catalog.jsonb_build_object(
       'welcome_queue', true, 'grant_day', p_grant_day::text,
       'migration', '20270102000400'))
  on conflict (user_id, reference) do nothing;
  get diagnostics v_inserted = row_count;
  if v_inserted = 0 then
    return false; -- already granted by a concurrent/replayed call
  end if;

  update public.user_credits
     set balance = balance + 100, updated_at = pg_catalog.now()
   where user_id = p_user_id;

  insert into public.welcome_daily_counter (grant_day, granted_count)
  values (p_grant_day, 1)
  on conflict (grant_day) do update
    set granted_count = public.welcome_daily_counter.granted_count + 1;
  return true;
end;
$$;

-- Bootstrap claim: grant now if a slot is free AND nobody eligible is
-- already queued ahead (FIFO fairness); otherwise queue and return
-- pending + reset_at. Signup never fails because of the ceiling.
-- p_guard_domain is the email domain that passed the Worker farming
-- guard; it is pinned on the queue row and rechecked at allocation.
create or replace function public.jevexa_welcome_claim_or_queue(
  p_user_id uuid,
  p_cap integer default 500,
  p_guard_domain text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cap integer := least(greatest(coalesce(p_cap, 500), 0), 500);
  v_now timestamptz := pg_catalog.now();
  v_day date := (pg_catalog.now() at time zone 'utc')::date;
  v_reset timestamptz := ((v_day + 1)::timestamp at time zone 'utc');
  v_queue public.welcome_credit_queue%rowtype;
  v_has_queue boolean := false;
  v_eligibility text;
  v_granted_today integer := 0;
  v_pending_ahead boolean := false;
  v_balance numeric := 0;
  v_plan text := 'free';
  v_allowance numeric := 0;
  v_position integer;
begin
  if p_user_id is null then
    raise exception 'User ID is required';
  end if;
  -- One global lock serialises claim vs process, so the FIFO check, the
  -- counter slot and the grant are decided atomically. Signup volume
  -- makes this cheap; correctness beats parallelism here.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('jevexa_welcome_queue', 0));

  select * into v_queue from public.welcome_credit_queue
   where user_id = p_user_id for update;
  v_has_queue := found;
  if v_has_queue and v_queue.status in ('rejected', 'cancelled') then
    -- Terminal: never silently re-queue (farming retry). Support path.
    -- Report the real wallet (a cancelled row may be a paid account);
    -- never hardcode balance 0 over a funded wallet.
    select w.balance, w.monthly_allowance, w.plan
      into v_balance, v_allowance, v_plan
      from public.user_credits w where w.user_id = p_user_id;
    return pg_catalog.jsonb_build_object(
      'ok', true, 'status', v_queue.status, 'provisioned', false,
      'reason', v_queue.reason, 'credits', 100,
      'balance', coalesce(v_balance, 0),
      'monthly_allowance', coalesce(v_allowance, 0),
      'plan', coalesce(v_plan, 'free'),
      'reset_at', v_reset, 'cap', v_cap);
  end if;
  if v_has_queue and v_queue.status = 'allocated' then
    select w.balance, w.monthly_allowance, w.plan
      into v_balance, v_allowance, v_plan
      from public.user_credits w where w.user_id = p_user_id;
    return pg_catalog.jsonb_build_object(
      'ok', true, 'status', 'already_granted', 'provisioned', false,
      'credits', 100, 'balance', coalesce(v_balance, 0),
      'monthly_allowance', coalesce(v_allowance, 0),
      'plan', coalesce(v_plan, 'free'),
      'allocated_at', v_queue.allocated_at, 'reset_at', v_reset,
      'cap', v_cap);
  end if;

  v_eligibility := public.jevexa_welcome_eligibility(
    p_user_id,
    coalesce(v_queue.guard_domain, p_guard_domain));

  if v_eligibility = 'already_granted' then
    if v_has_queue then
      update public.welcome_credit_queue
         set status = 'allocated', allocated_at = v_now,
             allocation_day = v_day, reason = null, last_error = null
       where user_id = p_user_id;
    end if;
    select w.balance, w.monthly_allowance, w.plan
      into v_balance, v_allowance, v_plan
      from public.user_credits w where w.user_id = p_user_id;
    return pg_catalog.jsonb_build_object(
      'ok', true, 'status', 'already_granted', 'provisioned', false,
      'credits', 100, 'balance', coalesce(v_balance, 0),
      'monthly_allowance', coalesce(v_allowance, 0),
      'plan', coalesce(v_plan, 'free'), 'reset_at', v_reset,
      'cap', v_cap);
  end if;

  if v_eligibility = 'domain_changed' then
    insert into public.welcome_credit_queue
      (user_id, status, reason, guard_domain, attempts, last_error)
    values (p_user_id, 'rejected', 'domain_changed',
            pg_catalog.lower(pg_catalog.btrim(coalesce(p_guard_domain, ''))),
            1, 'domain_changed')
    on conflict (user_id) do update
      set status = 'rejected', reason = 'domain_changed',
          attempts = public.welcome_credit_queue.attempts + 1,
          last_error = 'domain_changed'
      where public.welcome_credit_queue.status = 'pending';
    select w.balance, w.monthly_allowance, w.plan
      into v_balance, v_allowance, v_plan
      from public.user_credits w where w.user_id = p_user_id;
    return pg_catalog.jsonb_build_object(
      'ok', true, 'status', 'rejected', 'provisioned', false,
      'reason', 'domain_changed', 'credits', 100,
      'balance', coalesce(v_balance, 0),
      'monthly_allowance', coalesce(v_allowance, 0),
      'plan', coalesce(v_plan, 'free'),
      'reset_at', v_reset, 'cap', v_cap);
  end if;

  if v_eligibility in ('paid_plan', 'has_transactions', 'has_balance',
                       'user_not_found') then
    -- Existing/paid accounts are unaffected; a queued row is cancelled
    -- so it can never grant on top of a paid/funded wallet later.
    if v_has_queue then
      update public.welcome_credit_queue
         set status = 'cancelled', reason = v_eligibility,
             attempts = attempts + 1, last_error = v_eligibility
       where user_id = p_user_id and status = 'pending';
    end if;
    select w.balance, w.monthly_allowance, w.plan
      into v_balance, v_allowance, v_plan
      from public.user_credits w where w.user_id = p_user_id;
    return pg_catalog.jsonb_build_object(
      'ok', true,
      'status', case when v_has_queue then 'cancelled'
                     else 'not_eligible' end,
      'provisioned', false, 'reason', v_eligibility, 'credits', 100,
      'balance', coalesce(v_balance, 0),
      'monthly_allowance', coalesce(v_allowance, 0),
      'plan', coalesce(v_plan, 'free'), 'reset_at', v_reset,
      'cap', v_cap);
  end if;

  -- eligible or email_unconfirmed: FIFO fairness + counter slot decide.
  -- Unconfirmed-email rows do not block the line (signup not completed);
  -- every other pending row ahead of this user does.
  select exists (
    select 1 from public.welcome_credit_queue q
     where q.status = 'pending'
       and q.user_id <> p_user_id
       and coalesce(q.reason, '') <> 'email_unconfirmed'
       and (not v_has_queue
            or q.queued_at < v_queue.queued_at
            or (q.queued_at = v_queue.queued_at
                and q.user_id < p_user_id))
  ) into v_pending_ahead;

  insert into public.welcome_daily_counter (grant_day, granted_count)
  values (v_day, 0) on conflict (grant_day) do nothing;
  select c.granted_count into v_granted_today
    from public.welcome_daily_counter c
   where c.grant_day = v_day for update;

  if v_eligibility = 'eligible'
     and not v_pending_ahead
     and v_granted_today < v_cap then
    if public.jevexa_welcome_grant(p_user_id, v_day) then
      insert into public.welcome_credit_queue
        (user_id, status, reason, eligible_after, allocated_at,
         allocation_day, guard_domain,
         notified_at)
      values (p_user_id, 'allocated', null, v_now, v_now, v_day,
              pg_catalog.lower(pg_catalog.btrim(coalesce(p_guard_domain, ''))),
              case when v_has_queue then v_now else null end)
      on conflict (user_id) do update
        set status = 'allocated', reason = null, last_error = null,
            allocated_at = v_now, allocation_day = v_day,
            notified_at = case when v_has_queue then v_now
                               else public.welcome_credit_queue.notified_at end
        where public.welcome_credit_queue.status = 'pending';
      if v_has_queue then
        -- Was queued, now allocated: same one deduped notification the
        -- cron path creates, so the banner shows exactly once.
        insert into public.notifications (user_id, type, dedupe_key, payload)
        values (p_user_id, 'welcome_credits_added',
                'welcome_allocated:' || p_user_id::text,
                pg_catalog.jsonb_build_object(
                  'title_key', 'welcome_credits_added',
                  'title', 'Your 100 Welcome Credits Have Been Added!',
                  'credits', 100))
        on conflict (user_id, dedupe_key) do nothing;
      end if;
      select w.balance, w.monthly_allowance, w.plan
        into v_balance, v_allowance, v_plan
        from public.user_credits w where w.user_id = p_user_id;
      return pg_catalog.jsonb_build_object(
        'ok', true, 'status', 'granted', 'provisioned', true,
        'credits', 100, 'balance', coalesce(v_balance, 100),
        'monthly_allowance', coalesce(v_allowance, 0),
        'plan', coalesce(v_plan, 'free'),
        'grant_day', v_day, 'granted_today', v_granted_today + 1,
        'reset_at', v_reset, 'cap', v_cap);
    end if;
    -- Ledger already existed despite the recheck (replay): fall through
    -- to already_granted semantics without double-granting.
    select w.balance, w.monthly_allowance, w.plan
      into v_balance, v_allowance, v_plan
      from public.user_credits w where w.user_id = p_user_id;
    return pg_catalog.jsonb_build_object(
      'ok', true, 'status', 'already_granted', 'provisioned', false,
      'credits', 100, 'balance', coalesce(v_balance, 0),
      'monthly_allowance', coalesce(v_allowance, 0),
      'plan', coalesce(v_plan, 'free'), 'reset_at', v_reset,
      'cap', v_cap);
  end if;

  -- Queue (or stay queued). Signup succeeds; reset_at drives the UI
  -- local-time + countdown message.
  insert into public.welcome_credit_queue
    (user_id, status, reason, eligible_after, guard_domain)
  values (p_user_id, 'pending',
          case when v_eligibility = 'email_unconfirmed'
               then 'email_unconfirmed' else 'daily_cap_reached' end,
          v_reset,
          nullif(pg_catalog.lower(pg_catalog.btrim(coalesce(p_guard_domain, ''))), ''))
  on conflict (user_id) do update
    set reason = excluded.reason,
        eligible_after = excluded.eligible_after,
        guard_domain = coalesce(public.welcome_credit_queue.guard_domain,
                                excluded.guard_domain)
    where public.welcome_credit_queue.status = 'pending'
  returning * into v_queue;

  select pg_catalog.count(*) + 1 into v_position
    from public.welcome_credit_queue q
   where q.status = 'pending'
     and coalesce(q.reason, '') <> 'email_unconfirmed'
     and (q.queued_at < v_queue.queued_at
          or (q.queued_at = v_queue.queued_at
              and q.user_id < p_user_id));

  return pg_catalog.jsonb_build_object(
    'ok', true, 'status', 'pending', 'provisioned', false,
    'reason', v_queue.reason, 'credits', 100,
    'balance', 0, 'monthly_allowance', 0, 'plan', 'free',
    'queued_at', v_queue.queued_at,
    'eligible_after', v_queue.eligible_after,
    'reset_at', v_reset, 'position', v_position,
    'granted_today', v_granted_today, 'cap', v_cap);
end;
$$;

-- Cron allocation: FIFO batch, eligibility rechecked per user, terminal
-- rows cleaned even when the counter is full, eligible overflow carried
-- to the next UTC midnight. Idempotent: re-running grants nobody twice
-- (unique ledger reference + allocated status + deduped notification).
create or replace function public.jevexa_welcome_queue_process(
  p_limit integer default 100,
  p_cap integer default 500
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cap integer := least(greatest(coalesce(p_cap, 500), 0), 500);
  v_limit integer := least(greatest(coalesce(p_limit, 100), 1), 500);
  v_now timestamptz := pg_catalog.now();
  v_day date := (pg_catalog.now() at time zone 'utc')::date;
  v_reset timestamptz := ((v_day + 1)::timestamp at time zone 'utc');
  v_granted_today integer := 0;
  v_processed integer := 0;
  v_allocated integer := 0;
  v_rejected integer := 0;
  v_cancelled integer := 0;
  v_skipped integer := 0;
  v_carry_over integer := 0;
  v_remaining integer := 0;
  v_row public.welcome_credit_queue%rowtype;
  v_eligibility text;
begin
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('jevexa_welcome_queue', 0));

  insert into public.welcome_daily_counter (grant_day, granted_count)
  values (v_day, 0) on conflict (grant_day) do nothing;
  select c.granted_count into v_granted_today
    from public.welcome_daily_counter c
   where c.grant_day = v_day for update;

  for v_row in
    select * from public.welcome_credit_queue q
     where q.status = 'pending' and q.eligible_after <= v_now
     order by q.queued_at asc, q.user_id asc
     limit v_limit
     for update skip locked
  loop
    v_processed := v_processed + 1;
    v_eligibility := public.jevexa_welcome_eligibility(
      v_row.user_id, v_row.guard_domain);

    if v_eligibility = 'domain_changed' then
      update public.welcome_credit_queue
         set status = 'rejected', reason = 'domain_changed',
             attempts = attempts + 1, last_error = 'domain_changed'
       where user_id = v_row.user_id;
      v_rejected := v_rejected + 1;
    elsif v_eligibility in ('paid_plan', 'has_transactions',
                            'has_balance', 'user_not_found') then
      update public.welcome_credit_queue
         set status = 'cancelled', reason = v_eligibility,
             attempts = attempts + 1, last_error = v_eligibility
       where user_id = v_row.user_id;
      v_cancelled := v_cancelled + 1;
    elsif v_eligibility = 'already_granted' then
      update public.welcome_credit_queue
         set status = 'allocated', reason = null, last_error = null,
             attempts = attempts + 1,
             allocated_at = coalesce(allocated_at, v_now),
             allocation_day = coalesce(allocation_day, v_day)
       where user_id = v_row.user_id;
      v_allocated := v_allocated + 1;
    elsif v_eligibility = 'email_unconfirmed' then
      -- Transient: stays pending, does not consume a slot, and does not
      -- block eligible users behind it.
      update public.welcome_credit_queue
         set reason = 'email_unconfirmed',
             attempts = attempts + 1, last_error = 'email_unconfirmed'
       where user_id = v_row.user_id;
      v_skipped := v_skipped + 1;
    elsif v_granted_today >= v_cap then
      -- Counter full: carry every currently-eligible pending row to the
      -- next UTC midnight in one update, then stop this batch.
      update public.welcome_credit_queue
         set eligible_after = v_reset,
             reason = 'daily_cap_reached'
       where status = 'pending' and eligible_after <= v_now
         and coalesce(reason, '') <> 'email_unconfirmed';
      get diagnostics v_carry_over = row_count;
      exit;
    else
      if public.jevexa_welcome_grant(v_row.user_id, v_day) then
        v_granted_today := v_granted_today + 1;
      end if;
      update public.welcome_credit_queue
         set status = 'allocated', reason = null, last_error = null,
             attempts = attempts + 1, allocated_at = v_now,
             allocation_day = v_day, notified_at = v_now
       where user_id = v_row.user_id;
      insert into public.notifications (user_id, type, dedupe_key, payload)
      values (v_row.user_id, 'welcome_credits_added',
              'welcome_allocated:' || v_row.user_id::text,
              pg_catalog.jsonb_build_object(
                'title_key', 'welcome_credits_added',
                'title', 'Your 100 Welcome Credits Have Been Added!',
                'credits', 100))
      on conflict (user_id, dedupe_key) do nothing;
      v_allocated := v_allocated + 1;
    end if;
  end loop;

  select pg_catalog.count(*) into v_remaining
    from public.welcome_credit_queue where status = 'pending';

  return pg_catalog.jsonb_build_object(
    'ok', true, 'grant_day', v_day, 'cap', v_cap,
    'granted_today', v_granted_today, 'processed', v_processed,
    'allocated', v_allocated, 'rejected', v_rejected,
    'cancelled', v_cancelled, 'skipped_unconfirmed', v_skipped,
    'carry_over', v_carry_over, 'remaining_pending', v_remaining,
    'reset_at', v_reset);
end;
$$;

-- Banner/status read for the signed-in user (Worker service-role call):
-- queue state + the one unread welcome notification, if any.
create or replace function public.jevexa_welcome_status(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_day date := (pg_catalog.now() at time zone 'utc')::date;
  v_reset timestamptz := ((v_day + 1)::timestamp at time zone 'utc');
  v_queue public.welcome_credit_queue%rowtype;
  v_has_queue boolean := false;
  v_notification jsonb;
  v_balance numeric := 0;
  v_plan text := 'free';
begin
  if p_user_id is null then
    raise exception 'User ID is required';
  end if;
  select * into v_queue from public.welcome_credit_queue
   where user_id = p_user_id;
  v_has_queue := found;
  select pg_catalog.jsonb_build_object(
           'id', n.id, 'type', n.type, 'payload', n.payload,
           'created_at', n.created_at)
    into v_notification
    from public.notifications n
   where n.user_id = p_user_id and n.read_at is null
   order by n.created_at asc
   limit 1;
  select w.balance, w.plan into v_balance, v_plan
    from public.user_credits w where w.user_id = p_user_id;
  return pg_catalog.jsonb_build_object(
    'ok', true,
    'status', case when v_has_queue then v_queue.status else 'none' end,
    'reason', case when v_has_queue then v_queue.reason else null end,
    'credits', 100,
    'balance', coalesce(v_balance, 0),
    'plan', coalesce(v_plan, 'free'),
    'queued_at', case when v_has_queue then v_queue.queued_at else null end,
    'eligible_after',
      case when v_has_queue then v_queue.eligible_after else null end,
    'allocated_at',
      case when v_has_queue then v_queue.allocated_at else null end,
    'reset_at', v_reset,
    'notification', v_notification);
end;
$$;

-- Notification ack: marks the welcome notification read and stamps the
-- queue row seen. Idempotent; safe to call with nothing unread.
create or replace function public.jevexa_welcome_notification_ack(
  p_user_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_acked integer := 0;
begin
  if p_user_id is null then
    raise exception 'User ID is required';
  end if;
  update public.notifications
     set read_at = pg_catalog.now()
   where user_id = p_user_id
     and dedupe_key = 'welcome_allocated:' || p_user_id::text
     and read_at is null;
  get diagnostics v_acked = row_count;
  update public.welcome_credit_queue
     set notification_seen_at = coalesce(notification_seen_at,
                                         pg_catalog.now())
   where user_id = p_user_id and status = 'allocated';
  return pg_catalog.jsonb_build_object('ok', true, 'acked', v_acked);
end;
$$;

-- Grants: internal helpers are callable by nobody via the API; the four
-- Worker RPCs are service_role only.
revoke all on function public.jevexa_welcome_eligibility(uuid, text)
  from public, anon, authenticated, service_role;
revoke all on function public.jevexa_welcome_grant(uuid, date)
  from public, anon, authenticated, service_role;
revoke all on function public.jevexa_welcome_claim_or_queue(uuid, integer, text)
  from public, anon, authenticated;
revoke all on function public.jevexa_welcome_queue_process(integer, integer)
  from public, anon, authenticated;
revoke all on function public.jevexa_welcome_status(uuid)
  from public, anon, authenticated;
revoke all on function public.jevexa_welcome_notification_ack(uuid)
  from public, anon, authenticated;
grant execute on function public.jevexa_welcome_claim_or_queue(uuid, integer, text)
  to service_role;
grant execute on function public.jevexa_welcome_queue_process(integer, integer)
  to service_role;
grant execute on function public.jevexa_welcome_status(uuid)
  to service_role;
grant execute on function public.jevexa_welcome_notification_ack(uuid)
  to service_role;

insert into public.applied_migrations (version, filename, notes)
values (
  '20270102000400',
  'supabase/migrations/20270102000400_welcome_credit_queue.sql',
  'Welcome-credit queue #51: hard 500 grants/UTC day (SQL cap clamp), FIFO welcome_credit_queue + welcome_daily_counter + deduped notifications, claim-or-queue/process/status/ack RPCs service-role only, unique credit_transactions(user_id,reference) after duplicate precheck; #50 file superseded for production (balance=0 guard already live, ledger top was #49); welcome stays 100 once, existing/paid unaffected'
)
on conflict (version) do nothing;

notify pgrst, 'reload schema';
commit;
