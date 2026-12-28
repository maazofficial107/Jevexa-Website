-- Migration 36 (2026-12-28): drop public INSERT surface on Contacts/support_tickets.
-- Verified before applying: contact form (contact.html, script.js) posts to
-- /api/contact and support form (support.js) posts to /api/support-ticket;
-- both Worker handlers insert with the service_role key (RLS-bypassing), so
-- no legitimate client path uses anon/public INSERT. Direct PostgREST spam
-- with the public anon key bypassed Worker rate limits/Turnstile/validation.
-- Rollback (if ever needed): recreate the two policies exactly as dropped:
--   create policy "Allow public contact form submissions" on public."Contacts"
--     for insert to anon with check (true);
--   create policy "Anyone can insert support tickets" on public.support_tickets
--     for insert to public with check (true);
-- No data is deleted or altered by this migration.

drop policy if exists "Allow public contact form submissions" on public."Contacts";
drop policy if exists "Anyone can insert support tickets" on public.support_tickets;

-- Contacts is admin/Worker-only: no client role needs any table privilege.
revoke all on table public."Contacts" from anon;
revoke all on table public."Contacts" from authenticated;
-- support_tickets: authenticated SELECT stays (own-tickets policy); no insert.
revoke insert on table public.support_tickets from anon;
revoke insert on table public.support_tickets from authenticated;
revoke insert on table public.support_tickets from public;
