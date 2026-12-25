-- r72: release a feature-quota claim when the run fails before settlement,
-- so a failed OCR/Social/Analytics/Workflow request does not burn quota.
-- Safe to apply any time; worker calls are best-effort until this exists.
create or replace function public.jevexa_feature_quota_release(
  p_user_id uuid,
  p_claim_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_deleted integer := 0;
begin
  if p_user_id is null or p_claim_id is null then
    return pg_catalog.jsonb_build_object('released', false);
  end if;
  delete from public.jevexa_feature_quota_claims
   where id = p_claim_id and user_id = p_user_id;
  get diagnostics v_deleted = row_count;
  return pg_catalog.jsonb_build_object('released', v_deleted > 0);
end;
$$;
revoke all on function public.jevexa_feature_quota_release(uuid, uuid) from public, anon, authenticated;
grant execute on function public.jevexa_feature_quota_release(uuid, uuid) to service_role;

insert into public.applied_migrations (version, filename, notes)
values (
  '20261225000200',
  'supabase/migrations/20261225000200_feature_quota_release.sql',
  'r72 feature-quota claim release RPC so failed runs do not burn quota'
)
on conflict (version) do nothing;

notify pgrst, 'reload schema';
