-- Read-only catalog supplement. No function is invoked.
-- Production has one RPC with two optional parameters instead of staging's two RPCs.
begin transaction read only;
with candidates as (
  select * from pg_proc where pronamespace = 'public'::regnamespace
    and proname = 'jevexa_credit_settle'
), contract as (
  select count(*) = 1 and bool_and(
    oid = to_regprocedure('public.jevexa_credit_settle(uuid,uuid,integer,integer,jsonb)')
    and proargnames = array['p_user_id','p_request_id','p_usage_tokens','p_extra_credits','p_metadata']
    and pronargdefaults = 2
    and pg_get_expr(proargdefaults,0) = '0, ''{}''::jsonb'
    and prorettype = 'jsonb'::regtype and prokind = 'f'
    and has_function_privilege('service_role',oid,'EXECUTE')
    and not has_function_privilege('anon',oid,'EXECUTE')
    and not has_function_privilege('authenticated',oid,'EXECUTE')
  ) as compatible from candidates
)
select compatible is true as supports_both_argument_lists from contract;
rollback;
