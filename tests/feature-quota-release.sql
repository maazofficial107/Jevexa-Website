-- Disposable-database regression suite for migration #29
-- (public.jevexa_feature_quota_release). NEVER run on production:
-- it inserts fixture claims (rolled back at the end, but still).
--
-- Prerequisites on the disposable DB: fresh-install sequence through at
-- least #23 (claims table) + #29 applied, with anon/authenticated/
-- service_role roles present (Supabase-shaped), e.g.:
--   psql "$DISPOSABLE_DATABASE_URL" -v ON_ERROR_STOP=1 \
--     -f tests/feature-quota-release.sql
-- Success prints feature_quota_release_ok and rolls back all fixtures.

begin;

do $$
declare
  v_user_a uuid := '11111111-1111-4111-8111-111111111111';
  v_user_b uuid := '22222222-2222-4222-8222-222222222222';
  v_claim_a uuid;
  v_claim_b uuid;
  v_result jsonb;
begin
  if pg_catalog.to_regprocedure(
       'public.jevexa_feature_quota_release(uuid, uuid)') is null then
    raise exception 'jevexa_feature_quota_release missing: apply #29 first';
  end if;

  insert into public.jevexa_feature_quota_claims (user_id, service, window_start)
  values (v_user_a, 'document_ocr', pg_catalog.date_trunc('day', pg_catalog.now()))
  returning id into v_claim_a;
  insert into public.jevexa_feature_quota_claims (user_id, service, window_start)
  values (v_user_b, 'document_ocr', pg_catalog.date_trunc('day', pg_catalog.now()))
  returning id into v_claim_b;

  -- Wrong owner cannot release another user's claim.
  v_result := public.jevexa_feature_quota_release(v_user_b, v_claim_a);
  if v_result ->> 'released' <> 'false' then
    raise exception 'cross-user release must be false, got %', v_result;
  end if;
  if not exists (select 1 from public.jevexa_feature_quota_claims
                 where id = v_claim_a) then
    raise exception 'cross-user release deleted the claim';
  end if;

  -- Exact owner + claim releases exactly that row.
  v_result := public.jevexa_feature_quota_release(v_user_a, v_claim_a);
  if v_result ->> 'released' <> 'true' then
    raise exception 'owner release must be true, got %', v_result;
  end if;
  if exists (select 1 from public.jevexa_feature_quota_claims
             where id = v_claim_a) then
    raise exception 'released claim still present';
  end if;
  if not exists (select 1 from public.jevexa_feature_quota_claims
                 where id = v_claim_b) then
    raise exception 'release deleted another claim';
  end if;

  -- Idempotent: second release and null inputs are false, never errors.
  v_result := public.jevexa_feature_quota_release(v_user_a, v_claim_a);
  if v_result ->> 'released' <> 'false' then
    raise exception 'repeat release must be false, got %', v_result;
  end if;
  v_result := public.jevexa_feature_quota_release(null, null);
  if v_result ->> 'released' <> 'false' then
    raise exception 'null release must be false, got %', v_result;
  end if;

  -- Grants: service_role only.
  if not has_function_privilege('service_role',
       'public.jevexa_feature_quota_release(uuid, uuid)', 'execute') then
    raise exception 'service_role must be able to execute release RPC';
  end if;
  if has_function_privilege('anon',
       'public.jevexa_feature_quota_release(uuid, uuid)', 'execute')
     or has_function_privilege('authenticated',
       'public.jevexa_feature_quota_release(uuid, uuid)', 'execute') then
    raise exception 'anon/authenticated must not execute release RPC';
  end if;

  raise notice 'feature_quota_release_ok';
end $$;

rollback;
