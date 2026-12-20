# JEVEXA AI Production Free-Launch Migration & Rollout Package

**Target Supabase Project:** `byopcuspgnhwsrmsxqvm` (`jevexa-ai` production, PostgreSQL 17.11)  
**Target Cloudflare Worker:** `jevexa-website` (`https://jevexaai.com`)  
**Baseline Live Worker Version:** `7a49b100-0042-41cc-93dd-fe15941bbd1f`  
**Verified Snapshot Baseline:** `production-20261213-152705Z` (18/33 catalog checks passing, 15 open findings)

---

## 1. Summary of 15 Production Findings Resolved

| # | Category | Production Gap | Resolution in `02_apply_production_free_repair.sql` |
| --- | --- | --- | --- |
| 1–4 | Excessive Grants | `chat_sessions`, `crm_leads`, `crm_activities`, `outreach_sequences` grant `TRUNCATE`, `REFERENCES`, `TRIGGER`, `MAINTAIN` to `anon`/`authenticated`; `chat_sessions` lacks `authenticated` `SELECT/INSERT/UPDATE` and `service_role` `SELECT/DELETE`; CRM/Outreach allow unnecessary client DML. | Revokes all grants from `public, anon`; revokes `TRUNCATE, REFERENCES, TRIGGER, MAINTAIN` across all 4 tables; sets `chat_sessions` (`authenticated`: `SELECT, INSERT, UPDATE`; `service_role`: `SELECT, DELETE`), `crm_leads`/`crm_activities` (`authenticated`: `SELECT`; `service_role`: CRUD), `outreach_sequences` (`authenticated`: `SELECT, DELETE`; `service_role`: CRUD). |
| 5–6 | Missing Table + Access | `user_memories` table and access contract absent. | Creates `public.user_memories` (`OWNER TO postgres`), indexes, RLS enabled, owner `SELECT` policy (`auth.uid() = user_id`), `authenticated` `SELECT`, `service_role` CRUD, `anon` none. |
| 7–8 | Missing Table + Access | `team_members` table and access contract absent. | Creates `public.team_members` (`OWNER TO postgres`), index, RLS enabled, owner `SELECT` policy (`auth.uid() = workspace_user_id`), `authenticated` `SELECT`, `service_role` CRUD, `anon` none. |
| 9 | Missing Columns | `chat_sessions` lacks `pinned`, `language_override`, `created_at`. | Adds columns preserving existing rows (null `created_at` on historical rows, `DEFAULT now()` set afterwards). |
| 10 | Missing Columns | `support_tickets` lacks `subject`, `updated_at`. | Adds nullable `subject` (`CHECK (char_length(subject) BETWEEN 1 AND 120)`) and `updated_at` (`DEFAULT now()` set afterwards) preserving historical rows. |
| 11–12 | Ownership Integrity | Missing composite FKs `activity_owned_lead` and `sequence_owned_lead`. | Aborts on any pre-existing ownership mismatch; creates `crm_leads_owner_id_idx (user_id, id)` and validated `DEFERRABLE INITIALLY DEFERRED` FKs. |
| 13 | RPC Privilege | `jevexa_credit_quote(text,integer)` executable by `authenticated`. | Revokes `EXECUTE` from `public, anon, authenticated`; grants to `service_role` only. |
| 14 | Missing RPC | `jevexa_mark_outreach_sent(uuid,uuid,uuid)` absent. | Creates `SECURITY INVOKER SET search_path = ''` idempotent outreach RPC (`service_role` execute only). |
| 15 | Missing Trigger | `jevexa_team_seat_limit` trigger absent. | Creates `jevexa_check_team_seats()` (`SECURITY DEFINER SET search_path = ''`, locks owner `auth.users` row, enforces 3/5/15/50/250 seat limits) + `BEFORE INSERT` trigger on `team_members`. |

---

## 2. Pre-Migration Backup & Drift Gate (Mandatory Before Any Production Write)

1. Confirm maintenance window, active write pause, and named rollback operator.
2. Obtain explicit owner approval for a **fresh production logical backup** immediately prior to migration (since `production-20261213-152705Z` was captured at 2026-12-13 15:27 UTC and PITR is disabled on Supabase Free/unconfigured).
3. Verify the fresh backup SHA-256 manifest and restore it into an isolated local PG17 cluster (`rehearse-restored-free.py` pattern) to confirm zero drift.
4. Run `01_preflight_readonly.sql` in the **production Supabase SQL Editor** (`byopcuspgnhwsrmsxqvm`).
   - **Abort immediately** if:
     - `precondition/open_reservations` is not `ok`
     - `precondition/crm_activity_ownership_conflicts` or `outreach_ownership_conflicts` is not `ok`
     - `precondition/chat_sessions_pk` is not `ok`
     - `precondition/settlement_contract` is not `ok`
     - Any of the 12 pricing rates is not `ok`
     - Any unexpected table/column drift appears outside the 15 known findings
   - Record the `digest/non_pii_counts` line.

---

## 3. Database Migration Sequence (Only After Explicit DB Approval)

1. Confirm live Worker is still serving baseline `7a49b100-0042-41cc-93dd-fe15941bbd1f` (new outreach RPC is additive; existing endpoints remain compatible).
2. Execute `02_apply_production_free_repair.sql` in a **single run** in the production Supabase SQL Editor (`postgres` role) — or use `powershell -ExecutionPolicy Bypass -File scripts/production-free-migration/Run-Production-Step.ps1 -Step 01|02|03` (verifies `SHA256SUMS.txt` before copying to clipboard).
   - If any guard or inline `$postcheck$` fails, PostgreSQL rolls back the entire transaction automatically with zero persisted changes.
3. Immediately run `03_post_migration_verify.sql` (read-only).
   - Require `SUMMARY` = `48 checks | ALL OK` (33 catalog + 12 rates + 3 contract/trigger checks).
   - Require `digest/non_pii_counts` (`users`, `wallets`, `balance_sum`, `ledger`, `ledger_sum`, `reservations`, `chats`, `tickets`, `leads`, `activities`, `outreach`) to match `01_preflight_readonly.sql` 100%.

---

## 4. Production Configuration & Worker Deployment Sequence (Separate Approval)

Do **not** run `wrangler secret put` standalone if it would deploy incomplete configuration immediately; update/verify bindings cleanly with Worker deployment:

1. **Worker Secrets & Environment (`jevexa-website`):**
   - Confirm `JEVEXA_ENVIRONMENT=production`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `JEVEXA_ADMIN_EMAIL=maazofficial107@gmail.com` (single canonical verified admin email, managed in Cloudflare Dashboard — do not add to `wrangler.jsonc` `vars` if stored as a Secret), `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`, `RESEND_API_KEY`.
   - Set **`CONTACT_FROM_EMAIL`** to a verified Resend sender on the verified domain (`@jevexaai.com` or confirmed verified domain).
   - Set **`CONTACT_TO_EMAIL`** to the owner-approved support/contact destination inbox.
   - Dedicated Cloudflare **Managed Turnstile widget** already created: `JEVEXA-Production`, site key **`0x4AAAAAAGttazVeoL1QXHNp`**, domain strictly **`jevexaai.com`** (`region=world`), secret encrypted locally via Windows DPAPI at `%LOCALAPPDATA%\Jevexa\StagingBackup\prod-turnstile.dpapi`. Bind `TURNSTILE_SITE_KEY=0x4AAAAAAGttazVeoL1QXHNp`, `TURNSTILE_SECRET_KEY`, `TURNSTILE_ENABLED=true`, `TURNSTILE_PRODUCTION_ENABLED=true`. Keep `TURNSTILE_AUTH_ENABLED=false` until Supabase Auth CAPTCHA + admin recovery path are separately tested.
   - Preserve `OPENROUTER_FREE_ONLY="true"` (`wrangler.jsonc`) and keep `IMAGE_GENERATION_ENABLED` unset (`false`) and `PAYMENTS_PAUSED` enabled.
2. **Supabase Auth & Redirects (`byopcuspgnhwsrmsxqvm`):**
   - Verify Site URL = `https://jevexaai.com` and Redirect URLs cover `https://jevexaai.com/**` (review/remove any `localhost` legacy entries only after verification).
   - Verify Resend SMTP sender matches verified Resend domain and test one signup confirmation + one password recovery email on an authorized inbox.
3. **Worker Build & Deploy:**
   - Clean release checkout (no `.dev.vars`), `npm ci`, `npm test`, `npm audit`, `npm run build`, `npx wrangler deployments list`.
   - Use `powershell -ExecutionPolicy Bypass -File scripts/Deploy-Production-Approved.ps1 -ConfirmApprovedDeploy` (loads DPAPI Turnstile secret, prompts securely for `CONTACT_FROM_EMAIL` / `CONTACT_TO_EMAIL`, runs `wrangler versions upload --secrets-file ...`) and promote with `wrangler versions deploy <VERSION-ID>@100 --config wrangler.jsonc`.
4. **Restricted Canary Verification Before Public Promotion:**
   - Run `node scripts/verify-production-canary.mjs --confirm-canary` with restricted canary test accounts (`JEVEXA_CANARY_TOKEN_A`, `JEVEXA_CANARY_TOKEN_B`, `JEVEXA_CANARY_TURNSTILE`) to verify `/api/health`, `/config.js`, `401` unauthenticated gates, `403` missing/invalid Turnstile, `200` human-verified chat + 1-credit settlement, and cross-account reconciliation isolation.
   - `GET /api/health` -> `200`, `database: "ok"`, `pricing: "active"`.
   - `GET /config.js` -> `paymentsPaused: true`, `turnstileEnabled: true`, `turnstileSiteKey: "0x4AAAAAAGttazVeoL1QXHNp"`, `imageGenerationEnabled: false`.
   - Protected `/api/chat` -> `403` without Turnstile / invalid proof (zero balance change), `200` with valid human Turnstile proof + 1 credit settled + matching `credit_reservations` and `credit_transactions` rows.
   - Sign up / confirm / password reset / sign-in / sign-out / account switching isolation across two controlled test accounts.
   - All 10 workspaces navigation + free generation + ledger reconciliation (`POST /api/credits/reconcile`).
   - One `/api/contact` / `/api/support-ticket` Resend delivery test to approved inbox + `Contacts` / `support_tickets` persistence check.

---

## 5. Rollback Procedure

- **Worker Rollback:** In Cloudflare Dashboard or `npx wrangler rollback <version-id>` targeting recorded prior version `7a49b100-0042-41cc-93dd-fe15941bbd1f` (or last known good version). Re-verify `/api/health`, `/config.js`, and routes.
- **Database Rollback:**
  - Before `COMMIT`: transaction rolls back automatically.
  - After `COMMIT` (emergency only, before customer traffic writes to `user_memories` / `team_members`): run `04_rollback_production_free.sql` with explicit approval. It will automatically abort if live customer rows exist in `user_memories` or `team_members` so no data is ever lost.
  - If customer rows already exist, leave additive schema in place, roll back Worker version, and prepare a separate isolated restore & corrective migration.
