begin;
set local lock_timeout = '4s';
set local statement_timeout = '60s';

-- Engine display rename (2026-12-31, explicit owner instruction, r148):
-- Jevexa Core -> Jevexa Fast (1.0x), Jevexa Pro -> Jevexa Smart (2.5x),
-- Jevexa Max -> Jevexa Deep (5.0x), Jevexa Ultra -> Jevexa Expert (8.0x),
-- so engine names no longer clash with plan names (Pro/Max/Ultra plans
-- unchanged). DISPLAY LABELS ONLY: service_key, credits_per_1000_tokens,
-- fixed_credits, enabled and integration_status are untouched; plan
-- prices/credits, multipliers and access rules are unchanged.
-- Rollback: supabase/migrations/20261231000200_engine_display_rename.rollback.sql
-- Idempotent; re-running after a newer migration raises.

do $$
begin
  if pg_catalog.to_regclass('public.applied_migrations') is null then
    raise exception 'applied_migrations missing: apply 20261221000000 first';
  end if;
  if not exists (select 1 from public.applied_migrations where version = '20261231000100') then
    raise exception 'Prerequisite 20261231000100 not applied';
  end if;
  if exists (select 1 from public.applied_migrations where version > '20261231000200') then
    raise exception 'A newer migration is applied; do not re-run 20261231000200';
  end if;
  if (select count(*) from public.jevexa_service_pricing
      where service_key in ('ai_chat','ai_chat_pro','ai_chat_max','ai_chat_ultra')) <> 4 then
    raise exception 'Expected 4 ai_chat pricing rows';
  end if;
  if exists (
    select 1 from public.jevexa_service_pricing
    where service_key in ('ai_chat','ai_chat_pro','ai_chat_max','ai_chat_ultra')
      and (fixed_credits is not null
        or enabled <> true
        or credits_per_1000_tokens is distinct from case service_key
             when 'ai_chat' then 1.00 when 'ai_chat_pro' then 2.50
             when 'ai_chat_max' then 5.00 when 'ai_chat_ultra' then 8.00 end)
  ) then
    raise exception 'jevexa_service_pricing diverges from rates 1.00/2.50/5.00/8.00; manual review required, nothing overwritten';
  end if;
end $$;

update public.jevexa_service_pricing
set display_name = case service_key
      when 'ai_chat' then 'AI Chat — Jevexa Fast (1.0x)'
      when 'ai_chat_pro' then 'AI Chat — Jevexa Smart (2.5x)'
      when 'ai_chat_max' then 'AI Chat — Jevexa Deep (5.0x)'
      when 'ai_chat_ultra' then 'AI Chat — Jevexa Expert (8.0x)'
    end
where service_key in ('ai_chat', 'ai_chat_pro', 'ai_chat_max', 'ai_chat_ultra');

do $$
begin
  if exists (
    select 1 from public.jevexa_service_pricing
    where service_key in ('ai_chat','ai_chat_pro','ai_chat_max','ai_chat_ultra')
      and (fixed_credits is not null
        or enabled <> true
        or credits_per_1000_tokens is distinct from case service_key
             when 'ai_chat' then 1.00 when 'ai_chat_pro' then 2.50
             when 'ai_chat_max' then 5.00 when 'ai_chat_ultra' then 8.00 end
        or display_name is distinct from case service_key
             when 'ai_chat' then 'AI Chat — Jevexa Fast (1.0x)'
             when 'ai_chat_pro' then 'AI Chat — Jevexa Smart (2.5x)'
             when 'ai_chat_max' then 'AI Chat — Jevexa Deep (5.0x)'
             when 'ai_chat_ultra' then 'AI Chat — Jevexa Expert (8.0x)' end)
  ) then
    raise exception 'Engine display rename verification failed; transaction rolled back';
  end if;
end $$;

insert into public.applied_migrations (version, filename, notes)
values (
  '20261231000200',
  'supabase/migrations/20261231000200_engine_display_rename.sql',
  'Engine display rename Core/Pro/Max/Ultra -> Fast/Smart/Deep/Expert in jevexa_service_pricing.display_name only; rates/keys unchanged'
)
on conflict (version) do nothing;

notify pgrst, 'reload schema';
commit;
