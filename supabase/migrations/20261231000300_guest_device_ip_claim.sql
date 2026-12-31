-- Migration 20261231000300 (#43): guest device+IP allowance claim (CB-M5).
-- PREPARED FOR OWNER APPROVAL — apply manually in Supabase SQL Editor
-- only after a verified backup, after #42. NOT applied by this round.
-- Worker is backward-compatible before/after: it calls
-- jevexa_guest_limit_v2 / jevexa_guest_release_v2 and falls back to
-- the existing IP-only jevexa_guest_limit / jevexa_guest_release when
-- the v2 RPCs are missing (404 / PGRST202), so shipping the Worker
-- first is safe and never a bypass.
--
-- Problem fixed: guest tries were IP-only — shared NAT/office users
-- shared 3 tries, and IP rotation reset the allowance. The Worker
-- now sends a hashed signed-device-cookie id plus the hashed IP.
-- This claim atomically enforces BOTH: device <= p_device_limit
-- (3/tool/24h, per-device allowance on shared NAT) and IP <=
-- p_ip_limit (30/tool/24h, cookie-clearing/IP-rotation bound).
-- Rows reuse public.jevexa_guest_limits (hash-keyed); device and IP
-- rows are distinct hashes. No raw IP, device id, or fingerprint is
-- stored. No balances, prices, credits, or plan values are touched.
begin;
set local lock_timeout = '10s';
set local statement_timeout = '120s';

do $$
begin
  if pg_catalog.to_regclass('public.applied_migrations') is null then
    raise exception 'applied_migrations missing: apply 20261221000000 first';
  end if;
  if not exists (select 1 from public.applied_migrations where version = '20261231000200') then
    raise exception 'prerequisite missing: apply 20261231000200 first';
  end if;
  if pg_catalog.to_regclass('public.jevexa_guest_limits') is null then
    raise exception 'jevexa_guest_limits missing: apply fractional_credits (#11) first';
  end if;
end $$;

create or replace function public.jevexa_guest_limit_v2(
  p_device_hash text,
  p_ip_hash text,
  p_tool text,
  p_device_limit integer default 3,
  p_ip_limit integer default 30
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  d public.jevexa_guest_limits%rowtype;
  i public.jevexa_guest_limits%rowtype;
  v_same boolean := (p_device_hash = p_ip_hash);
begin
  if p_device_hash !~ '^[a-f0-9]{64}$' or p_ip_hash !~ '^[a-f0-9]{64}$'
     or p_tool not in ('chat', 'content', 'status')
     or p_device_limit is null or p_device_limit < 1 or p_device_limit > 10
     or p_ip_limit is null or p_ip_limit < p_device_limit or p_ip_limit > 100 then
    raise exception 'Invalid guest request';
  end if;

  if p_tool = 'status' then
    select * into d from public.jevexa_guest_limits
     where ip_hash = p_device_hash and started_at > now() - interval '24 hours';
    return jsonb_build_object(
      'chat', coalesce(d.chat, 0),
      'content', coalesce(d.content, 0),
      'startedAt', coalesce(extract(epoch from d.started_at) * 1000, 0));
  end if;

  insert into public.jevexa_guest_limits(ip_hash) values (p_device_hash)
    on conflict do nothing;
  if not v_same then
    insert into public.jevexa_guest_limits(ip_hash) values (p_ip_hash)
      on conflict do nothing;
  end if;

  -- Lock both rows in hash order so concurrent claims cannot deadlock.
  if v_same or p_device_hash < p_ip_hash then
    select * into d from public.jevexa_guest_limits
     where ip_hash = p_device_hash for update;
    if not v_same then
      select * into i from public.jevexa_guest_limits
       where ip_hash = p_ip_hash for update;
    end if;
  else
    select * into i from public.jevexa_guest_limits
     where ip_hash = p_ip_hash for update;
    select * into d from public.jevexa_guest_limits
     where ip_hash = p_device_hash for update;
  end if;
  if v_same then i := d; end if;

  if d.started_at <= now() - interval '24 hours' then
    d.chat := 0; d.content := 0; d.started_at := now();
  end if;
  if not v_same and i.started_at <= now() - interval '24 hours' then
    i.chat := 0; i.content := 0; i.started_at := now();
  end if;

  if (p_tool = 'chat' and (d.chat >= p_device_limit
        or (not v_same and i.chat >= p_ip_limit)))
     or (p_tool = 'content' and (d.content >= p_device_limit
        or (not v_same and i.content >= p_ip_limit))) then
    -- Persist any window reset so startedAt stays truthful.
    update public.jevexa_guest_limits
       set chat = d.chat, content = d.content, started_at = d.started_at
     where ip_hash = p_device_hash;
    if not v_same then
      update public.jevexa_guest_limits
         set chat = i.chat, content = i.content, started_at = i.started_at
       where ip_hash = p_ip_hash;
    end if;
    return jsonb_build_object(
      'denied', true,
      'startedAt', extract(epoch from d.started_at) * 1000);
  end if;

  update public.jevexa_guest_limits
     set chat = d.chat + (p_tool = 'chat')::int,
         content = d.content + (p_tool = 'content')::int,
         started_at = d.started_at
   where ip_hash = p_device_hash
   returning * into d;
  if not v_same then
    update public.jevexa_guest_limits
       set chat = i.chat + (p_tool = 'chat')::int,
           content = i.content + (p_tool = 'content')::int,
           started_at = i.started_at
     where ip_hash = p_ip_hash;
  end if;

  return jsonb_build_object(
    'chat', d.chat,
    'content', d.content,
    'startedAt', extract(epoch from d.started_at) * 1000);
end;
$$;
revoke all on function public.jevexa_guest_limit_v2(text, text, text, integer, integer)
  from public, anon, authenticated;
grant execute on function public.jevexa_guest_limit_v2(text, text, text, integer, integer)
  to service_role;

-- Release one claimed try from both rows (provider failed before any
-- answer). Row-locked in hash order, never below zero, only inside
-- the active 24h window. Idempotent.
create or replace function public.jevexa_guest_release_v2(
  p_device_hash text,
  p_ip_hash text,
  p_tool text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_released boolean := false;
begin
  if p_tool not in ('chat', 'content')
     or p_device_hash !~ '^[a-f0-9]{64}$'
     or p_ip_hash !~ '^[a-f0-9]{64}$' then
    return '{"ok":false}'::jsonb;
  end if;
  -- Lock in hash order, then decrement each distinct fresh row once.
  perform 1 from public.jevexa_guest_limits
   where ip_hash in (p_device_hash, p_ip_hash)
   order by ip_hash
   for update;
  update public.jevexa_guest_limits
     set chat = greatest(0, chat - (p_tool = 'chat')::int),
         content = greatest(0, content - (p_tool = 'content')::int)
   where ip_hash = p_device_hash
     and started_at > now() - interval '24 hours';
  v_released := found;
  if p_ip_hash <> p_device_hash then
    update public.jevexa_guest_limits
       set chat = greatest(0, chat - (p_tool = 'chat')::int),
           content = greatest(0, content - (p_tool = 'content')::int)
     where ip_hash = p_ip_hash
       and started_at > now() - interval '24 hours';
  end if;
  return jsonb_build_object('ok', true, 'released', v_released);
end;
$$;
revoke all on function public.jevexa_guest_release_v2(text, text, text)
  from public, anon, authenticated;
grant execute on function public.jevexa_guest_release_v2(text, text, text)
  to service_role;

insert into public.applied_migrations (version, filename, notes)
values (
  '20261231000300',
  'supabase/migrations/20261231000300_guest_device_ip_claim.sql',
  'Guest device+IP allowance claim/release v2 (device 3/tool/24h, IP cap 30/tool/24h, hashed ids only); worker backward-compatible before/after via IP-only fallback'
)
on conflict (version) do nothing;

notify pgrst, 'reload schema';
commit;
