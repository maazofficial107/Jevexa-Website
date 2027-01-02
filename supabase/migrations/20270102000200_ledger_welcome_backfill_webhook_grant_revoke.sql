-- =============================================================================
-- JEVEXA ledger truth + webhook grant hygiene (#49, 2027-01-02, r176).
-- Apply ONLY after a fresh verified logical backup (Supabase Free has no
-- automatic backups/PITR; see supabase/BACKUP-AND-RECOVERY.md). Forward-only:
-- never re-apply #1-#48. No prices, credits, allowances, plan values or
-- wallet balances change in this migration.
--
-- I-01 (ledger != balance): 16 of 29 wallets carried a welcome grant that
--      was credited to user_credits.balance without a credit_transactions
--      row (15 x +100.00 free, 1 x +94.00 starter; total +1,594.00;
--      verified live and in the pre-#49 backup 2027-01-02). The other 13
--      wallets already reconcile exactly and have a 'welcome' ledger row.
--      This inserts ONE settled 'welcome' backfill row per affected wallet
--      for exactly balance - sum(ledger), so afterwards the ledger alone
--      explains every wallet balance. Wallet rows are NOT touched: the
--      jevexa_deduct_credits trigger fires only on negative inserts, and
--      these rows are positive. Idempotent: the per-wallet reference
--      'welcome-backfill-20270102:<user_id>' is checked before insert, and
--      a wallet that already reconciles (diff 0) gets no row, so a second
--      run inserts 0 rows. Guard: any wallet whose unexplained diff is
--      negative or not exactly 94/100 aborts the whole migration for
--      manual reconciliation instead of guessing.
--      I-02 is deliberately NOT touched: the single starter wallet's plan,
--      allowance and balance stay exactly as they are (owner confirmation
--      only); only its missing +94 ledger explanation is backfilled.
-- I-03 (dead client write grants): webhook_endpoints + webhook_outbound
--      gave authenticated INSERT/UPDATE column grants while RLS policies
--      cover SELECT/DELETE only, so writes were denied by RLS but
--      grant != policy. Revoke INSERT/UPDATE (table + column level) from
--      anon/authenticated/public; own-row SELECT/DELETE stay, service_role
--      (the Worker) keeps full access. Direct client writes were never
--      intended (pattern of #33/#47).
--
-- Forward recovery (no rollback of ledger rows: the ledger is immutable by
-- trigger): if a backfill row were ever found wrong, correct it with a new
-- forward migration inserting an offsetting settled row with its own
-- reference -- never UPDATE/DELETE credit_transactions, never hand-edit
-- applied_migrations. If the webhook revoke ever needs reversing, re-grant
-- in a new forward migration together with matching own-row INSERT/UPDATE
-- policies. Full-project recovery = pre-#49 logical backup data restore +
-- forward-fix migration (BACKUP-AND-RECOVERY.md).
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
                  where version = '20270102000100') then
    raise exception 'Prerequisite #48 (20270102000100) not applied';
  end if;
  -- I-01 guard: unexplained diffs must be exactly the known welcome gap.
  if exists (
    select 1
      from public.user_credits w
      left join (select user_id, sum(amount) as s
                   from public.credit_transactions group by user_id) l
        on l.user_id = w.user_id
     where round(w.balance - coalesce(l.s, 0), 2) not in (0, 94, 100)
  ) then
    raise exception 'Unexpected ledger/balance diff exists; reconcile manually before #49';
  end if;
end $$;

-- I-01: welcome-grant ledger backfill (balances untouched) ------------------
insert into public.credit_transactions
  (user_id, amount, transaction_type, description, reference, type, service,
   status, metadata)
select w.user_id,
       round(w.balance - coalesce(l.s, 0), 2),
       null,
       'Welcome credits',
       'welcome-backfill-20270102:' || w.user_id::text,
       'welcome',
       null,
       'settled',
       '{"backfill":"welcome-backfill-20270102","migration":"20270102000200"}'::jsonb
  from public.user_credits w
  left join (select user_id, sum(amount) as s
               from public.credit_transactions group by user_id) l
    on l.user_id = w.user_id
 where round(w.balance - coalesce(l.s, 0), 2) in (94, 100)
   and not exists (select 1 from public.credit_transactions t
                    where t.reference =
                          'welcome-backfill-20270102:' || w.user_id::text);

-- I-03: revoke dead client write grants on webhook tables -------------------
revoke insert, update on public.webhook_endpoints
  from public, anon, authenticated;
revoke insert, update on public.webhook_outbound
  from public, anon, authenticated;

-- Postconditions: ledger explains every wallet; no client write grants ------
do $$
begin
  if exists (
    select 1
      from public.user_credits w
      left join (select user_id, sum(amount) as s
                   from public.credit_transactions group by user_id) l
        on l.user_id = w.user_id
     where round(w.balance - coalesce(l.s, 0), 2) <> 0
  ) then
    raise exception 'Post-#49 ledger still does not explain every wallet';
  end if;
  if exists (
    select 1
      from pg_catalog.pg_class c
      cross join lateral pg_catalog.aclexplode(c.relacl) a
      join pg_catalog.pg_roles r on r.oid = a.grantee
     where c.oid in ('public.webhook_endpoints'::regclass,
                     'public.webhook_outbound'::regclass)
       and r.rolname in ('anon', 'authenticated')
       and a.privilege_type in ('INSERT', 'UPDATE')
  ) or exists (
    select 1
      from pg_catalog.pg_attribute at
      cross join lateral pg_catalog.aclexplode(at.attacl) a
      join pg_catalog.pg_roles r on r.oid = a.grantee
     where at.attrelid in ('public.webhook_endpoints'::regclass,
                           'public.webhook_outbound'::regclass)
       and at.attnum > 0
       and r.rolname in ('anon', 'authenticated')
       and a.privilege_type in ('INSERT', 'UPDATE')
  ) then
    raise exception 'Post-#49 webhook client INSERT/UPDATE grants remain';
  end if;
end $$;

insert into public.applied_migrations (version, filename, notes)
values (
  '20270102000200',
  'supabase/migrations/20270102000200_ledger_welcome_backfill_webhook_grant_revoke.sql',
  'Ledger truth + webhook grant hygiene #49 (I-01 welcome-grant ledger backfill +1594 across 16 wallets, balances untouched, starter wallet plan/allowance untouched per I-02; I-03 authenticated INSERT/UPDATE column grants revoked on webhook_endpoints/webhook_outbound, SELECT/DELETE kept); no prices/credits/balances changed'
)
on conflict (version) do nothing;

notify pgrst, 'reload schema';
commit;
