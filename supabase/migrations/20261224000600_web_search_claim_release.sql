-- Migration 20261224000600 (#27): web-search daily claim release (additive).
-- PREPARED FOR OWNER APPROVAL — apply manually in Supabase SQL Editor
-- only after backup + ledger prerequisite checks (see README), after #26.
-- Worker is backward-compatible before/after: it calls
-- jevexa_web_search_release only with the exact claim_id its own
-- jevexa_web_search_claim returned, and treats a missing RPC
-- (404 / PGRST202) as "release unavailable" without failing the request.
--
-- Problem fixed: a web-search claim inserted before inference counted
-- against the daily allowance for 5 minutes even when the request then
-- definitively failed (provider error, safety block, stored-media
-- failure, client disconnect) or succeeded via a non-grounded fallback
-- with no search delivered and no search surcharge. The user lost a
-- daily search slot for a search that never happened.
--
-- Safety properties:
-- - Deletes at most one row: the exact claim id, scoped to the same
--   user, service='web_search', and the same UTC-day window_start the
--   claim was made in. It can never free another request's slot.
-- - Idempotent: releasing twice (or after the claim already aged out /
--   was pruned) returns released=false and changes nothing.
-- - Refuses to release once a settled usage row with search evidence
--   exists at/after the claim: that search was delivered and charged,
--   and the settled row is the quota record.
-- - Same advisory lock key as jevexa_web_search_claim, so a release
--   cannot race a concurrent claim count for the same user.
-- - No balances, prices, credits, quotas, or plan values are touched.
begin;
set local lock_timeout = '10s';
set local statement_timeout = '120s';

do $$
begin
  if pg_catalog.to_regclass('public.applied_migrations') is null then
    raise exception 'applied_migrations missing: apply 20261221000000 first';
  end if;
  if not exists (select 1 from public.applied_migrations where version = '20261224000500') then
    raise exception 'prerequisite missing: apply 20261224000500 first';
  end if;
  if pg_catalog.to_regclass('public.jevexa_feature_quota_claims') is null then
    raise exception 'jevexa_feature_quota_claims missing: apply 20261224000200 first';
  end if;
end $$;

create or replace function public.jevexa_web_search_release(
  p_user_id uuid,
  p_claim_id uuid,
  p_window_start timestamptz,
  p_request_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_claim public.jevexa_feature_quota_claims%rowtype;
  v_deleted integer := 0;
begin
  if p_user_id is null or p_claim_id is null or p_window_start is null or p_request_id is null then
    raise exception 'Invalid web search release arguments';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('quota:' || p_user_id::text || ':web_search', 0));

  select * into v_claim
    from public.jevexa_feature_quota_claims
   where id = p_claim_id
     and user_id = p_user_id
     and service = 'web_search'
     and window_start = p_window_start
   for update;

  if not found then
    return pg_catalog.jsonb_build_object(
      'ok', true, 'released', false, 'reason', 'claim_not_found');
  end if;

  -- A settled search for THIS request means the search was delivered
  -- (and surcharged); the claim row is already excluded from quota
  -- counts by jevexa_web_search_claim, and must not be "released" into
  -- a second free slot. Scoped by request_id so a concurrent request's
  -- settled search never blocks a legitimate release.
  if exists (
    select 1 from public.credit_transactions t
     where t.user_id = p_user_id
       and t.request_id = p_request_id
       and t.type = 'usage'
       and (coalesce(t.metadata->>'search_count', '') ~ '^[1-9][0-9]*$'
            or t.metadata->>'web_search' = 'true')
  ) then
    return pg_catalog.jsonb_build_object(
      'ok', true, 'released', false, 'reason', 'search_already_settled');
  end if;

  delete from public.jevexa_feature_quota_claims
   where id = p_claim_id
     and user_id = p_user_id
     and service = 'web_search'
     and window_start = p_window_start;
  get diagnostics v_deleted = row_count;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'released', v_deleted = 1,
    'reason', case when v_deleted = 1 then 'released' else 'claim_not_found' end);
end;
$$;
revoke all on function public.jevexa_web_search_release(uuid, uuid, timestamptz, uuid)
  from public, anon, authenticated;
grant execute on function public.jevexa_web_search_release(uuid, uuid, timestamptz, uuid)
  to service_role;

insert into public.applied_migrations (version, filename, notes)
values (
  '20261224000600',
  'supabase/migrations/20261224000600_web_search_claim_release.sql',
  'Web-search daily claim release RPC (exact claim id, settled-search guard, service_role only); worker backward-compatible before/after'
)
on conflict (version) do nothing;

notify pgrst, 'reload schema';
commit;
