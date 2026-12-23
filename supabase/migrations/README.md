# JEVEXA Ordered Supabase Migrations Ledger

Run migrations in **strict version order** and verify each entry in `public.applied_migrations`.
Do NOT skip versions or run legacy root-level SQL scripts out of order.

## Baseline (already applied on live / staging before Phase 1)
1. `supabase/jevexa_saas_setup.sql` (`20261001000100`)
2. `supabase/credit_system_migration.sql` (`20261001000200`)
3. `supabase/chat_sessions_migration.sql` (`20261001000300`)
4. `supabase/user_memories_migration.sql` (`20261001000400`)
5. `supabase/support_tickets_migration.sql` (`20261001000500`)
6. `supabase/migrations/crm_and_outreach.sql` (`20261101000100`)
7. `supabase/migrations/team_management.sql` (`20261101000200`)
8. `supabase/migrations/workspace_access.sql` (`20261115000100`)
9. `supabase/migrations/workspace_integrity.sql` (`20261115000200`)
10. `supabase/migrations/polar_billing.sql` (`20261201000100`)
11. `supabase/migrations/fractional_credits.sql` (`20261205000100`)
12. `supabase/migrations/boost_credits.sql` (`20261208000100`)
13. `supabase/migrations/security_invoker_views.sql` (`20261210000100`)
14. `supabase/migrations/user_files.sql` (`20261215000100`)
15. `supabase/migrations/first_party_telemetry.sql` (`20261218000100`)

## Phase 1 Migrations (run in exact order on staging first, then production)
16. `supabase/migrations/20261221000000_migration_ledger.sql`
17. `supabase/migrations/20261221000100_phase1_rls_and_storage_integrity.sql`
18. `supabase/migrations/20261221000200_phase1_atomic_credits_and_quotas.sql`
19. `supabase/migrations/20261221000300_phase1_polar_hardening_and_alerts.sql`
20. `supabase/migrations/20261221000400_phase1_rounding_refunds_disputes_and_hygiene.sql`
21. `supabase/migrations/20261223000100_polar_plan_change.sql`

> **Fresh / restored environments note:** Legacy baseline #2 (`supabase/credit_system_migration.sql`) only seeds legacy keys; migration #20 (`20261221000400_phase1_rounding_refunds_disputes_and_hygiene.sql`) idempotently upserts all 12 canonical `public.jevexa_service_pricing` keys expected by `worker.js` (`ai_chat`, `ai_chat_pro`, `ai_chat_max`, `ai_chat_ultra`, `content_generation`, `email_outreach`, `mini_crm`, `document_ocr`, `social_assistant`, `business_analytics`, `workflow_automation`, `data_management`).

## Supabase SQL Editor / CLI Checklist
Apply migrations 16 → 21 in exact order, then run these read-only checks:
```sql
select version, filename, applied_at, notes
from public.applied_migrations
order by version asc;

select service_key, fixed_credits, credits_per_1000_tokens, integration_status, enabled
from public.jevexa_service_pricing
order by service_key asc;

select public.jevexa_check_workspace_fk_integrity();
```
