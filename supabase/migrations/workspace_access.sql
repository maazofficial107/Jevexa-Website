-- Candidate only. Review catalog, RLS and application roles before any hosted use.
-- Use after chat_sessions_migration.sql and user_memories_migration.sql.
-- Do not rely on project-wide default grants. No table or record changes.
begin;
do $$
begin
  if (select count(*) from pg_class where oid in
    ('public.chat_sessions'::regclass, 'public.user_memories'::regclass)
    and relkind='r' and relrowsecurity) <> 2 then
    raise exception 'Review chat and memory RLS first';
  end if;
end $$;
revoke all on public.chat_sessions, public.user_memories from public, anon, authenticated;
-- Browser session upserts use the signed-in JWT. Reads and deletes are owner-filtered.
grant select, insert, update on public.chat_sessions to authenticated;
grant select, delete on public.chat_sessions to service_role;
-- Writes go through the Worker for plan and length validation.
grant select on public.user_memories to authenticated;
grant select, insert, update, delete on public.user_memories to service_role;
commit;
