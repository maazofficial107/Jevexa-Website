-- Migration 39 (2026-12-28): Admin MFA recovery codes.
-- Supabase native TOTP MFA has no backup codes. This additive migration
-- stores ONLY HMAC-SHA-256 hashes of high-entropy recovery codes
-- (pepper derived server-side in the Worker; plaintext shown once to the
-- admin at generation and never stored or logged).
--
-- Scope: one new table + three service-role-only RPCs. No existing table,
-- billing record, Polar data, price, or credit is touched.
-- Rollback: drop the three functions and the table; MFA TOTP factors in
-- Supabase Auth are unaffected.
-- Apply gate: verified backup, disposable-database run, owner approval.
begin;
set local lock_timeout = '4s';
set local statement_timeout = '60s';

do $$
begin
  if pg_catalog.to_regclass('public.applied_migrations') is null then
    raise exception 'applied_migrations missing';
  end if;
  if not exists (select 1 from public.applied_migrations
                 where version = '20261228000800') then
    raise exception 'apply 20261228000800 (#38) first';
  end if;
end $$;

create table if not exists public.admin_mfa_recovery_codes (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  user_id uuid not null,
  code_hash text not null check (code_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default pg_catalog.now(),
  used_at timestamptz,
  unique (user_id, code_hash)
);

create index if not exists admin_mfa_recovery_codes_user_idx
  on public.admin_mfa_recovery_codes (user_id) where used_at is null;

alter table public.admin_mfa_recovery_codes enable row level security;
revoke all on table public.admin_mfa_recovery_codes
  from public, anon, authenticated;
grant select, insert, update, delete
  on table public.admin_mfa_recovery_codes to service_role;

-- Replace the full set atomically: regenerating invalidates every old code.
create or replace function public.jevexa_admin_recovery_replace(
  p_user_id uuid, p_hashes text[])
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if p_user_id is null or p_hashes is null
     or pg_catalog.array_length(p_hashes, 1) is null
     or pg_catalog.array_length(p_hashes, 1) > 20 then
    raise exception 'invalid recovery code set';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('jevexa_admin_recovery:' || p_user_id::text, 0));
  delete from public.admin_mfa_recovery_codes where user_id = p_user_id;
  insert into public.admin_mfa_recovery_codes (user_id, code_hash)
  select p_user_id, h from pg_catalog.unnest(p_hashes) as h;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Single-use redemption: the row lock in this UPDATE makes concurrent
-- reuse lose; exactly one caller sees true.
create or replace function public.jevexa_admin_recovery_redeem(
  p_user_id uuid, p_hash text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_user_id is null or p_hash is null or p_hash !~ '^[0-9a-f]{64}$' then
    return false;
  end if;
  update public.admin_mfa_recovery_codes
     set used_at = pg_catalog.now()
   where user_id = p_user_id and code_hash = p_hash and used_at is null
  returning id into v_id;
  return v_id is not null;
end;
$$;

create or replace function public.jevexa_admin_recovery_status(
  p_user_id uuid)
returns integer
language sql
security definer
set search_path = ''
as $$
  select pg_catalog.count(*)::integer
    from public.admin_mfa_recovery_codes
   where user_id = p_user_id and used_at is null;
$$;

revoke all on function public.jevexa_admin_recovery_replace(uuid, text[])
  from public, anon, authenticated;
revoke all on function public.jevexa_admin_recovery_redeem(uuid, text)
  from public, anon, authenticated;
revoke all on function public.jevexa_admin_recovery_status(uuid)
  from public, anon, authenticated;
grant execute on function public.jevexa_admin_recovery_replace(uuid, text[])
  to service_role;
grant execute on function public.jevexa_admin_recovery_redeem(uuid, text)
  to service_role;
grant execute on function public.jevexa_admin_recovery_status(uuid)
  to service_role;

insert into public.applied_migrations (version, filename, notes)
values ('20261228000900',
        'supabase/migrations/20261228000900_admin_mfa_recovery_codes.sql',
        'Admin MFA recovery codes: hash-only table + service-role RPCs; no billing/Polar data touched')
on conflict (version) do nothing;

commit;
