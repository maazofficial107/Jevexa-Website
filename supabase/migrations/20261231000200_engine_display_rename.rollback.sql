begin;
set local lock_timeout = '4s';
set local statement_timeout = '60s';

-- Rollback for 20261231000200_engine_display_rename.sql: restores the
-- pre-r148 display labels only. Rates/keys were never changed.

update public.jevexa_service_pricing
set display_name = case service_key
      when 'ai_chat' then 'AI Chat — Jevexa Core (1.0x)'
      when 'ai_chat_pro' then 'AI Chat — Jevexa Pro (2.5x)'
      when 'ai_chat_max' then 'AI Chat — Jevexa Max (5.0x)'
      when 'ai_chat_ultra' then 'AI Chat — Jevexa Ultra (8.0x)'
    end
where service_key in ('ai_chat', 'ai_chat_pro', 'ai_chat_max', 'ai_chat_ultra');

delete from public.applied_migrations where version = '20261231000200';

notify pgrst, 'reload schema';
commit;
