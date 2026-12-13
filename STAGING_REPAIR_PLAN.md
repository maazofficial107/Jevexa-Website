# JEVEXA staging repair plan

**13 December 2026 · jevexa-staging only · Awaiting owner approval · No hosted changes**

The owner export has **11 passing checks and 22 findings**. Seven tables really are absent from the expected `public` schema. Their seven access checks also returned “missing”. Three existing credit tables need server read access. Two function signatures, two ownership constraints and one seat-limit trigger are missing. The local PostgreSQL rehearsal reproduced all 33 original results and returned 33 passes after the proposed changes. Hosted staging still has the original findings.

## What the evidence establishes

The input was `Supabase Snippet Untitled query.csv`, SHA-256 `F2794691522AD9DDFDAE0896C41FBC98E504FFE9219460CFF947702753FFAB7C`. The file contains 33 unique pairs of check type and object. The [inspection query](scripts/verify-staging-schema.sql) looks up schema-qualified objects in PostgreSQL. The failures therefore cannot be resolved by refreshing the API cache alone. The prior service API returned 404 for the same seven objects and 403 with PostgreSQL code 42501 for the three server reads.

This pattern is consistent with a credit-only setup, an earlier settlement function and absent workspace migrations. The export establishes the immediate database causes. It contains no migration log, SQL history, project identifier or object deletion history. It cannot distinguish a migration that never ran from a failed, reverted or partial migration. The target identity relies on the owner's export and the earlier pinned API checks. Do not infer historical events from this file.

## All 33 results in CSV order

Numbers are data rows, excluding the header. “OK” means the specific catalog check passed. For table checks that includes required column names and RLS enabled. It does not validate every data type, policy predicate, trigger body or price value.

| # | Check and object | CSV | Diagnosis and disposition |
| ---: | --- | --- | --- |
| 1 | Access · `chat_sessions` | Missing | No relation to grant on. After row 20, allow authenticated owner SELECT, INSERT and UPDATE for the upsert in [worker.js](worker.js#L10842). The Worker reads and removes by owner. |
| 2 | Access · `credit_reservations` | Missing server access | Missing effective service SELECT. Needed by [reconciliation](worker.js#L10560). Preserve client owner reads. |
| 3 | Access · `credit_transactions` | Missing server access | Missing effective service SELECT. Needed for [daily usage](worker.js#L961) and signup checks. Keep ledger immutability. |
| 4 | Access · `crm_activities` | Missing | Depends on row 23. Allow owner reads and server SELECT/INSERT for the timeline and acknowledgment. |
| 5 | Access · `crm_leads` | Missing | Depends on row 24. Owner reads include the [outreach fallback](outreach.js#L147). Server manages leads, filtered by owner. |
| 6 | Access · `jevexa_service_pricing` | OK | Service SELECT is available. Retain the grant. Price contents are separate. |
| 7 | Access · `outreach_sequences` | Missing | Depends on row 26. Owner SELECT and owner-only DELETE cover [saved sequences](outreach.js#L277) and [fallback removal](outreach.js#L386). Worker handles creation and status changes. |
| 8 | Access · `support_tickets` | Missing | Depends on row 27. Owner SELECT and server SELECT/INSERT support [ticket creation](worker.js#L9285). No client writes. |
| 9 | Access · `team_members` | Missing | Depends on row 28. Owner reads use workspace_user_id. Only the server manages seats. |
| 10 | Access · `user_credits` | Missing server access | Missing effective service SELECT. [Wallet bootstrap](worker.js#L9792) and tier checks depend on it. Preserve owner reads. |
| 11 | Access · `user_memories` | Missing | Depends on row 30. Owner SELECT, server reads and writes subject to [memory checks](worker.js#L10580). |
| 12 | Foreign key · `activity_owned_lead` | Missing | Both CRM tables absent. Add (user_id, lead_id) → crm_leads(user_id, id) after the unique parent index. |
| 13 | Foreign key · `sequence_owned_lead` | Missing | Sequences and leads absent. Add the same owner pair for non-null lead links. Preserve unlinked drafts. |
| 14 | Function · `jevexa_credit_adjust(uuid,uuid,integer,text,text,text)` | OK | Required signature and service-only execution checks passed. Keep. Earlier isolated hosted refunds were idempotent. |
| 15 | Function · `jevexa_credit_quote(text,integer)` | OK | Keep the callable function. Pricing caused the earlier 50-credit quote for 50,000 units. |
| 16 | Function · `jevexa_credit_release(uuid,uuid)` | OK | Keep. Earlier duplicate release testing passed. |
| 17 | Function · `jevexa_credit_reserve(uuid,uuid,text,integer)` | OK | Keep. Earlier simultaneous holds respected the available balance. |
| 18 | Function · `jevexa_credit_settle(uuid,uuid,integer,integer,jsonb)` | Missing | Only three arguments appeared in the earlier API specification. [Chat](worker.js#L4480) requires extra credits and metadata. Add an explicit five-argument overload without defaults. Retain the original function. |
| 19 | Function · `jevexa_mark_outreach_sent(uuid,uuid,uuid)` | Missing | [Integrity migration](supabase/migrations/workspace_integrity.sql#L53) requires the CRM and outreach tables. [Worker acknowledgment](worker.js#L6684) needs service-only execution and a single activity on retries. It sends no email. |
| 20 | Table · `chat_sessions` | Missing | [Chat migration](supabase/chat_sessions_migration.sql) defines the text session ID, owner, messages, pinned state, language and time fields. Required for cloud history. |
| 21 | Table · `credit_reservations` | OK | Preserve all rows, hold states and existing ownership controls. Only row 2 needs repair. |
| 22 | Table · `credit_transactions` | OK | Preserve immutable history, request references and usage metadata. Only row 3 needs repair. |
| 23 | Table · `crm_activities` | Missing | [CRM migration](supabase/migrations/crm_and_outreach.sql#L35) requires leads first. Add the timeline and per-owner lead index. |
| 24 | Table · `crm_leads` | Missing | [CRM migration](supabase/migrations/crm_and_outreach.sql#L12) defines the parent lead, stage, score, notes and follow-up dates. Include its updated-at trigger. |
| 25 | Table · `jevexa_service_pricing` | OK | Retain the table. Its rate values are outside the 33 inspection checks. |
| 26 | Table · `outreach_sequences` | Missing | [CRM migration](supabase/migrations/crm_and_outreach.sql#L47) defines owner, optional lead, draft content, follow-ups and status. |
| 27 | Table · `support_tickets` | Missing | [Ticket schema](supabase/support_tickets_migration.sql#L4) defines owner, name, email, subject, body and status. Create only the missing definition and index. |
| 28 | Table · `team_members` | Missing | [Team schema](supabase/migrations/team_management.sql) defines the directory and unique workspace/email pair. Preserve existing metadata-only members. |
| 29 | Table · `user_credits` | OK | Preserve all wallet balances, plans, allowances and owner policies. Only row 10 needs repair. |
| 30 | Table · `user_memories` | Missing | [Memory migration](supabase/user_memories_migration.sql) defines UUID, owner, text constraints, enabled flag and indexes. |
| 31 | Trigger · `jevexa_credit_ledger_immutable` | OK | Trigger present and enabled on credit_transactions. Keep it intact. |
| 32 | Trigger · `jevexa_team_seat_limit` | Missing | Cannot attach without team_members. [Integrity migration](supabase/migrations/workspace_integrity.sql#L23) locks the workspace owner before counting stored and legacy seats. |
| 33 | Trigger · `on_auth_user_created_jevexa` | OK | Trigger present and enabled. Two hosted test users previously received exactly one welcome credit entry each. No backfill. |

## Repair order after explicit approval

**Stop before hosted execution.** The three SQL files are local rehearsal artifacts ending in `rollback`. They are not deployment files. Do not run them on either hosted database or remove a rollback in isolation. No full historical setup script is appropriate here.

1. **Confirm target and recovery.** Verify the existing project by name and pinned staging reference. Confirm a restorable staging backup, responsible operator and isolated maintenance window. Pause staging writes for the change. Export the current rate rows, function definitions, trigger bindings, table and column grants, owner policies and relevant index definitions privately. Capture aggregate balances, ledger totals, reservation counts and account counts. Do not copy customer records into tests.
2. **Check drift before any change.** Repeat the read-only catalog check against staging. Stop on any unexplained difference, existing workspace helper function, conflicting index or view, alternate workspace schema, pending reservation, incompatible type or unexpected grants. Check the existing three-argument settlement parameters and implementation, search path and execution rights. Review the actual RLS predicates and policies on the four existing tables. The CSV checks for presence of qualifying policies, not their full expressions. The two helper functions for team seats and CRM timestamps were outside the 33 checks.
3. **Prepare one reviewed staging transaction.** Set short lock and statement timeouts. Apply the reviewed subsets below in order with one transaction boundary. Keep all unrelated objects untouched. Abort on an error rather than continuing with partial changes.
   - **Three server reads** — [Grant rehearsal](scripts/rehearse-staging-credit-access.sql). The [standalone credit migration](supabase/credit_system_migration.sql#L162) grants authenticated reads on the base tables and a server read on pricing. It does not explicitly supply all three server reads on a database without suitable defaults. The [full setup](supabase/complete_credit_and_saas_schema.sql#L265) is broader than needed. Grant only SELECT on the three base tables to service_role. No direct browser wallet writes. The rare bootstrap path for an absent wallet also attempts inserts. Confirm the active signup trigger provisions wallets and investigate any missing ones separately. Do not grant ledger write access or issue a mass backfill to address that path.
   - **Seven workspace tables** — [Workspace rehearsal](scripts/rehearse-staging-workspaces.sql). Create only absent objects. Require valid references to auth.users. Create leads before activities and sequences. Create the unique leads (user_id, id) index before both composite foreign keys. Validate both at creation on empty tables. Create the update trigger, seat trigger and linked acknowledgment function with restricted rights. Do not import legacy team metadata or send notifications. The original CRM script includes broad client grants. The candidate explicitly clears default rights on new tables and grants only those needed. No existing record is removed or transformed.
   - **Settlement and price alignment** — [Rates rehearsal](scripts/rehearse-staging-rates.sql). Require the legacy signature, absence of the proposed overload and zero active holds. Add the [extended implementation](supabase/credit_system_migration.sql#L318) without argument defaults to prevent three-argument SQL calls matching both functions. Only service_role should execute it. Review the 12 price changes separately before approving the upsert. Retain unrelated rows. No historical debit is recalculated.
4. **Verify before commit.** Recheck all 33 results, primary and foreign keys, RLS predicates, trigger targets, function arguments, search paths, client denial and server privileges within the transaction. Verify all 12 rates. Compare the captured account, wallet, ledger and reservation evidence. Require no change to existing data outside the agreed pricing configuration. Roll back the entire transaction if any condition fails. Only a separately approved staging run may commit.
5. **Verify after commit.** Run the server preflight in [the checklist](STAGING_CHECKLIST.md#3-read-only-hosted-preflight). Confirm schema-cache visibility. SQL overload resolution passed locally but the API may advertise only one overload. Test both argument sets through PostgREST with dedicated fixtures before certifying compatibility. Stop on ambiguity. Do not drop the original function. Check the candidate through two staging sessions for all seven tables, receipt reconciliation, owner isolation, concurrent holds, duplicate refunds, final seat and repeat acknowledgment. Do not trigger real mail or provider requests. Record aggregate outcomes only.
6. **Recovery.** If a post-commit check fails, keep staging isolated and production unchanged. Freeze staging writes, reconcile outstanding test holds and compare against the private snapshot. Prepare a reviewed reversal of the exact grants, prices or routines affected. Preserve newly written rows. A restore, deletion or destructive rollback needs separate explicit authorization.

## Pricing evidence outside the 33 checks

The earlier service API showed token-priced Lite, absent Pro/Max/Ultra keys, three disabled services and five missing current keys. The proposed [current rate seed](supabase/complete_credit_and_saas_schema.sql#L316) specifies fixed chat charges of 1, 3, 18 and 18 respectively. Content, email outreach and workflows would be enabled. CRM, OCR, social, analytics and data would receive missing entries. All eight use one credit per 1,000 metered units. Team Admin remains included. A passing pricing table check cannot establish these values.

## Local proof and limits

The [PostgreSQL verifier](scripts/verify-postgres-concurrency.py) ran against a new private loopback PostgreSQL 17.12 cluster. It compared CSV values as data only. The test used synthetic identities, existing wallet and ledger fixtures, a released reservation, an Auth stand-in and a legacy signature fixture. No hosted credentials or production rows were used.

- **21 groups passed.** All 33 starting results matched the CSV, including the three missing server grants. The combined transaction produced **33/33 OK**. Auth, wallet, ledger and reservation snapshots were identical before and after the proposed SQL. The transaction rolled back.
- New tables were exercised under permissive initial defaults. The owner saw one row per workspace table. A second authenticated identity saw zero across all seven. An initial test mistakenly reset the role before the second read. The corrected verifier requires both reads to identify the authenticated role. It also checked denied chat takeover, no anonymous grants, client write limits and both foreign keys.
- Running the acknowledgment twice produced one activity. A mismatched owner returned false. The browser outreach removal fallback was checked through privileges and the policy definition only. No deletion was attempted. The normal Worker path retains explicit owner filters. Elevated service access still requires application authorization.
- The 12-price and surcharge rehearsal proved a three-credit total for a one-credit base and two extra, debited once on retry. The original concurrency tests also passed. Pyflakes and Pyright reported zero findings.
- The snapshot cannot prove historical migration execution, unexported hosted policy text, live trigger bodies, complete API behavior or production readiness. These remain separate checks. The repair plan is **pending approval**.

Reproduce locally on the same Windows machine using the isolated PostgreSQL binaries and the supplied export.

```powershell
python scripts/verify-postgres-concurrency.py --pg-bin "$env:TEMP\jevexa-pg17-wp9aj0ru\pgsql\bin" --inspection-csv "$env:USERPROFILE\Downloads\Supabase Snippet Untitled query.csv"
```
