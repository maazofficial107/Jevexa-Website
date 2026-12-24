begin;
set local lock_timeout = '4s';
set local statement_timeout = '60s';

-- Four-engine activation (2026-12-25, explicit owner instruction):
-- Jevexa Core 1.0x (all plans) / Jevexa Pro 2.5x (Lite+) /
-- Jevexa Max 5.0x (Pro+) / Jevexa Ultra 8.0x (Max+).
-- The only DB rate change is ai_chat_max 8.00 -> 5.00 (it is now the
-- Jevexa Max engine); ai_chat_ultra stays 8.00. Plan prices/credits,
-- add-ons (search +2, image +2, document +1) and reasoning gates are
-- unchanged. Rollback: set ai_chat_max back to 8.00, restore the
-- platform-config row below, and revert the r69 code commit.
-- Owner applies manually in Supabase SQL Editor after 20261224000600.
-- Idempotent; re-running after a newer migration raises.

do $$
begin
  if pg_catalog.to_regclass('public.applied_migrations') is null then
    raise exception 'applied_migrations missing: apply 20261221000000 first';
  end if;
  if not exists (select 1 from public.applied_migrations where version = '20261224000600') then
    raise exception 'Prerequisite 20261224000600 not applied';
  end if;
  if exists (select 1 from public.applied_migrations where version > '20261225000100') then
    raise exception 'A newer migration is applied; do not re-run 20261225000100';
  end if;
end $$;

-- 1) Service pricing: Jevexa Max engine rate 5.00 --------------------------
update public.jevexa_service_pricing
set display_name = 'AI Chat — Jevexa Max (5.0x)',
    credits_per_1000_tokens = 5.00,
    enabled = true
where service_key = 'ai_chat_max';

update public.jevexa_service_pricing
set display_name = case service_key
      when 'ai_chat' then 'AI Chat — Jevexa Core (1.0x)'
      when 'ai_chat_pro' then 'AI Chat — Jevexa Pro (2.5x)'
      when 'ai_chat_ultra' then 'AI Chat — Jevexa Ultra (8.0x)'
    end
where service_key in ('ai_chat', 'ai_chat_pro', 'ai_chat_ultra');

do $$
begin
  if exists (
    select 1 from public.jevexa_service_pricing
    where service_key in ('ai_chat','ai_chat_pro','ai_chat_max','ai_chat_ultra')
      and (fixed_credits is not null
        or enabled <> true
        or credits_per_1000_tokens is distinct from case service_key
             when 'ai_chat' then 1.00 when 'ai_chat_pro' then 2.50
             when 'ai_chat_max' then 5.00 when 'ai_chat_ultra' then 8.00 end)
  ) then
    raise exception 'jevexa_service_pricing diverges from four-engine rates 1.00/2.50/5.00/8.00; manual review required';
  end if;
  if (select count(*) from public.jevexa_service_pricing
      where service_key in ('ai_chat','ai_chat_pro','ai_chat_max','ai_chat_ultra')) <> 4 then
    raise exception 'Expected 4 ai_chat pricing rows';
  end if;
end $$;

-- 2) Platform config registry ---------------------------------------------
update public.jevexa_platform_config
set active_version = '2026-12-25.four-engine-v1',
    target_architecture_enabled = true,
    updated_at = now()
where id = 1;

insert into public.applied_migrations (version, filename, notes)
values (
  '20261225000100',
  'supabase/migrations/20261225000100_four_engine_activation.sql',
  'Four-engine activation: ai_chat_max rate 8.00 -> 5.00 (Jevexa Max, Pro+), Jevexa Ultra 8.00 (Max+), platform config four-engine-v1 enabled'
)
on conflict (version) do nothing;

notify pgrst, 'reload schema';
commit;
