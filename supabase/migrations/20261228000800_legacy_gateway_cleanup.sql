-- Migration 38 (2026-12-28): legacy gateway cleanup. Polar is the only
-- active payment gateway; the retired legacy gateway webhook routes were
-- removed from the Worker in the same cleanup round.
--
-- DRAFT — DO NOT APPLY to production yet. Prepared in the repo only;
-- nothing was applied by its authoring round. Apply gate, in order:
-- (1) verified backup, (2) disposable-database run, (3) confirm no caller
-- references public.jevexa_apply_safepay_payment, (4) owner approval.
--
-- Scope: drops only the dead legacy payment-application RPC. It does NOT
-- drop public.billing_orders or any billing record, and it changes no
-- Polar table, function, price, credit, or subscription data.
-- Rollback: recreate the function from the historical scripts
-- (supabase/safepay_billing_migration.sql) if ever needed.
begin;
set local lock_timeout = '4s';
set local statement_timeout = '60s';

do $$
begin
  if pg_catalog.to_regclass('public.applied_migrations') is null then
    raise exception 'applied_migrations missing';
  end if;
  if not exists (select 1 from public.applied_migrations
                 where version = '20261228000700') then
    raise exception 'apply 20261228000700 (#37) first';
  end if;
end $$;

drop function if exists public.jevexa_apply_safepay_payment(text, bigint, text);

insert into public.applied_migrations (version, filename, notes)
values ('20261228000800',
        'supabase/migrations/20261228000800_legacy_gateway_cleanup.sql',
        'Legacy gateway cleanup draft: drop dead jevexa_apply_safepay_payment RPC; billing_orders preserved')
on conflict (version) do nothing;

commit;
