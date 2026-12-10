-- Security fix (2026-12-10): compatibility views must respect the caller's
-- Row Level Security policies. Without security_invoker, a view runs with
-- the view owner's rights and any authenticated user granted SELECT on the
-- view could read every row of the underlying table, bypassing RLS.
-- Run this once in the Supabase SQL editor on the live project.
-- It is safe to re-run; views that do not exist are skipped.

do $$
declare
  v text;
begin
  foreach v in array array[
    'jevexa_credit_reservations',
    'jevexa_credit_ledger',
    'jevexa_user_credits',
    'jevexa_billing_orders',
    'jevexa_support_tickets'
  ]
  loop
    if exists (
      select 1 from pg_views where schemaname = 'public' and viewname = v
    ) then
      execute format('alter view public.%I set (security_invoker = true)', v);
    end if;
  end loop;
end $$;
