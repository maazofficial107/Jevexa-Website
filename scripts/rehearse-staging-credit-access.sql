-- Review in isolation. Only the three missing server SELECT permissions.
-- No client grants, write grants, changes to RLS, wallet values or transactions.
begin;
do $$
begin
  if (select count(*) from pg_class where oid in (
      'public.user_credits'::regclass, 'public.credit_transactions'::regclass,
      'public.credit_reservations'::regclass) and relkind = 'r' and relrowsecurity) <> 3 then
    raise exception 'Verify wallet tables and row security first';
  end if;
end $$;
grant select on public.user_credits, public.credit_transactions,
  public.credit_reservations to service_role;
select bool_and(has_table_privilege('service_role', oid, 'SELECT')) as server_reads
from pg_class where oid in ('public.user_credits'::regclass,
  'public.credit_transactions'::regclass, 'public.credit_reservations'::regclass);
rollback;
