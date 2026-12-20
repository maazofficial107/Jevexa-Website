# JEVEXA staging checklist

## Free launch candidate staging results

**Free-user staging checks passed.** Production preflight and approval are separate. The current Turnstile guard is staging-only. This section supersedes earlier provider and credential snapshots. The existing 33 schema checks, 18 hosted groups, 16 local preflight checks and 10 browser workspace checks are reused. No production access, new project or DNS update.

- Supabase staging now uses the exact staging origin and preserves earlier allowlist entries. A generated link returned to staging. Resend SMTP configuration was read back successfully. Signup reached the approved inbox and Supabase confirmed the account. Recovery was accepted by Auth. The owner confirmed saving the new password and receiving a chat reply. The isolated recovery test also verified login with the changed password.
- The owner confirmed the separate staging sample reached Gmail at 4:49 PM. Delivery is verified. Do not resend.
- The staging Worker now uses the verified Gemini credential. Both guest endpoints and authenticated content returned 200 with Gemini attribution. OpenRouter returned the expected free-model answer at zero reported cost. A separate signed-in Worker integration using only OpenRouter generated the expected answer and settled once with no open hold. Free-only routing prevents a paid text fallback and excludes OpenRouter image generation. Both targeted regression tests passed.
- The Cloudflare Managed widget and secret matched the single staging host. Missing-proof signed-in chat and invalid Siteverify proof returned 403. The automated challenge timed out. A signed-in staging chat passed the real challenge, returned HTTP 200 and settled once. The live browser also rendered the widget and preserved the draft on cancellation without sending a chat. No live token was captured for replay testing. The staging Auth CAPTCHA switch and Supabase enforcement remain off pending validation. Production Turnstile is gated off in source.
- The Worker uploaded to staging matches the release source. The final local Wrangler dry run passed with fetch_redirect_error and OPENROUTER_FREE_ONLY enabled. Keep release credentials external. No production migration or deployment is authorized.

## Remaining checks

Recovery and the owner password update are verified. The signed-in chat verification is complete. Do not repeat it. Avoid enabling Supabase CAPTCHA until an administrator recovery path and a valid real challenge are established.

## Historical staging reference

The owner resumed `jevexa-staging`. Local DNS and two independent resolvers confirmed connectivity. The existing staging Worker points to this project. All four local database settings now pass offline checks. Auth, pricing, service API metadata and scoped credit RPCs responded. No additional Supabase project or key is needed.

**Owner inspection received.** No repeat export is needed now. [The staging repair plan](./STAGING_REPAIR_PLAN.md) maps all 33 results to the application and migrations. No hosted SQL or staging changes are authorized until the owner approves.

See [verified results](./RELEASE_READINESS.md#verification). The rest of this checklist is for the operator.

## Before enabling hosted staging

- Cloudflare already lists `jevexa-website-staging`. Its public configuration is distinct from production. Its bindings include the four Supabase settings, `GEMINI_API_KEY` and `ASSETS`. Their names alone cannot establish validity. [`wrangler.jsonc`](./wrangler.jsonc) targets `jevexa-website` and defines no named staging environment. Do not assume `--env staging` or `JEVEXA_ENVIRONMENT` selects the existing staging Worker. Keep remote settings unchanged pending explicit approval.
- The [Worker](./worker.js) and [browser module](./turnstile.js) now support two independent staging switches. Both are off by default and production ignores both. Keep them off on shared systems. The existing deployed source may behave differently. Never add secrets to a deployed version as a test.

## 1. Collect the minimum configuration

**Local** means a restricted, ignored `.dev.vars` in the repository root beside `wrangler.jsonc`. **Secret** and **variable** below describe the existing isolated staging Worker under **Workers & Pages → selected staging Worker → Settings → Variables and Secrets**. These are placement instructions only. Cloudflare documents that [`wrangler secret put` deploys immediately](https://developers.cloudflare.com/workers/configuration/secrets/). Do not use it or save remote changes without explicit approval.

| Setting | What the owner supplies and where to find it | Placement | Local review |
| --- | --- | --- | --- |
| `SUPABASE_URL` | Existing staging origin verified against the project pins and Worker. | Local + variable, public in `/config.js` | Configured |
| `SUPABASE_ANON_KEY` | Existing staging publishable key verified by Auth. | Local + variable, public in `/config.js` | Configured |
| `SUPABASE_SERVICE_ROLE_KEY` | Existing staging server credential configured privately through the local helper. Leave it in the protected file. | Server only. Do not copy into frontend configuration or chat. | Verified against staging Auth, pricing, API metadata and wallet functions. Direct server reads of three tables still denied. |
| `JEVEXA_ENVIRONMENT` | Non-secret mode set to `staging`. | Local + variable | Configured |
| `JEVEXA_STAGING_CONFIRM` | Non-secret safety switch for approved network runs only. Step 3 scopes and clears it. | Test process only, never a Worker binding | Unset |
| `GEMINI_API_KEY` | Existing [Google AI Studio project](https://aistudio.google.com/apikey). Check image quota before retrying. | Local + secret | Text passed. All three Lite image models returned HTTP 429 |
| `GROQ_API_KEY` | [Groq Console](https://console.groq.com/keys). Reuse an approved key with limited staging spend. | Local + secret if testing the candidate with Groq | Missing locally. Existing live guest text passed |
| `OPENROUTER_API_KEY` | [OpenRouter keys](https://openrouter.ai/settings/keys). Set a low [credit limit](https://openrouter.ai/docs/api/reference/authentication). A real request needs an explicit `--with-openrouter` opt-in. | Local + secret, omit from database-only test copy | Missing |
| `RESEND_API_KEY` | [Resend API Keys](https://resend.com/docs/api-reference/api-keys/create-api-key). Use sending access restricted to the verified sending domain. | Local + secret | Missing |
| `CONTACT_FROM_EMAIL` | Sender on an already [verified Resend domain](https://resend.com/docs/dashboard/domains/introduction). Pause for separate approval if DNS work would be needed. | Local + server variable | Missing |
| `CONTACT_TO_EMAIL` | The owner approved one private inbox for one synthetic test. Set it explicitly and confirm the exact match privately. | Local + secret if private | Missing. The live default recipient is different |
| `TURNSTILE_SITE_KEY` | Existing Cloudflare widget with [approved staging hostnames](https://developers.cloudflare.com/turnstile/additional-configuration/hostname-management/). | Local + variable. Public in `/config.js` when selected | Missing |
| `TURNSTILE_SECRET_KEY` | Matching private widget key for chat. Native Auth also requires the matching CAPTCHA setup in the isolated Supabase project. | Local + Worker secret for chat. Never in browser assets | Missing |
| `TURNSTILE_ENABLED` | Only `true` on a staging candidate selects authenticated chat and the diagnostic endpoint. | Local + variable | Off |
| `TURNSTILE_AUTH_ENABLED` | Only `true` on a staging candidate selects Supabase email forms, including admin. | Local + variable | Off |

**Supabase key compatibility.** The Worker and integration script now send [opaque Supabase project keys](https://supabase.com/docs/guides/getting-started/api-keys) only in the `apikey` header. User sessions keep their own Bearer JWT. The legacy project JWT path remains supported. A staging key must belong to the resumed project. Leave the public and elevated slots separate. Public widgets and client settings cannot replace the server credential.

**Optional controls.** Use `JEVEXA_ADMIN_EMAIL` only for an approved staging administrator if testing admin contacts (production canonical value is `maazofficial107@gmail.com`, configured in Cloudflare Dashboard). Leave `AI_PRIMARY_PROVIDER` and model overrides unset for baseline tests. Defaults and optional model binding names are in the [release report](./RELEASE_READINESS.md#configuration-and-deployment). Confirm per-provider model access and spending limits. No GitHub token, Cloudflare account token or direct database password is needed for the local checklist.

### Secure entry and storage

- [x] The existing `.dev.vars` is restricted to the current Windows user, local administrators and SYSTEM. The local [setup helper](./scripts/Configure-Staging.ps1) passed `-CheckOnly`. It requires an ignored, private, owner-controlled staging file. It refuses to replace an existing server key. The save path checks the key against the pinned staging pricing endpoint with no redirects and `limit=0`. The owner saved the key successfully. Authenticated calls subsequently confirmed access. The file remains plaintext on disk. Keep it out of cloud sync, screenshots, logs and source control.
- [x] `git check-ignore .dev.vars` matched. `git ls-files -- .dev.vars` printed nothing. Recheck on a different runner.
- [ ] The staging script reads the root `.dev.vars` directly. Process variables, `.env` and `.dev.vars.staging` do not populate its four required fields. `.dev.vars.example` includes Groq and the Turnstile settings. Its entries are examples only. Do not overwrite an existing working file with the template. Keep secrets out of `dist`, source files, Wrangler config and plaintext CI logs.
- [ ] Install dependencies before introducing credentials. Run only the database check for a database-only test. Provider keys alone cannot opt the staging CLI into AI requests. Local Worker development can still contact external services. Use a dedicated profile and synthetic data.

## 2. Offline configuration and native Worker

- [x] `node tests/staging-credit.integration.mjs --config-only` passed with zero network requests. The existing credential is valid and requires no re-entry.
- [ ] On an approved native Linux runner, use a separate **credential-free** checkout of the candidate. Windows Application Control blocked the local workerd executable. Leave controls intact. With dependencies installed and the package built as in the [native runner procedure](./RELEASE_READINESS.md#reproducing-the-isolated-checks), start the local runtime in one terminal.

```sh
npx --no-install wrangler dev --local --ip 127.0.0.1 --port 8788
```

- [ ] In a second terminal run `node scripts/verify-local-worker.mjs`. Confirm the listening process is Wrangler and all probes pass for health, ten canonical tool pages, HEAD, alias, packaged JS and 404. Stop the server. The previously passed Node fixture and HTTP bridge tests do not verify native workerd. Use local mode only. No remote preview or deploy is required.

## 3. Read-only hosted preflight

- [x] Public preflight used the process guard below and `node tests/staging-credit.integration.mjs --public-read-only`. Auth settings returned 200. Four credit tables rejected anonymous reads. Seven workspace tables returned PGRST205. The command exited 1 to keep this discrepancy visible. All database queries used `limit=0`.
- [x] The owner supplied all 33 rows from [the read-only catalog check](./scripts/verify-staging-schema.sql). Eleven passed. Nineteen were missing and three specifically lacked server reads. The isolated model matched every starting row, then passed 33/33 after the proposed changes and rolled back.
- [ ] Compare the results with [the database rollout](./RELEASE_READINESS.md#database-rollout). Resolve missing migrations or API exposure issues before testing the affected workspace. Do not relax anonymous access to make these checks pass.

- [ ] Confirm the [Supabase Auth URL configuration](https://supabase.com/docs/guides/auth/redirect-urls) for the approved staging origin and any approved loopback callback. Auth reported email enabled, signup enabled and automatic confirmation off. Google and GitHub were off on staging. Verify templates, redirect URLs and [SMTP](https://supabase.com/docs/guides/auth/auth-smtp) separately from Worker mail. Use controlled test identities and a mail sink or separately authorized inbox for actual signup and password recovery.
- [ ] In a dedicated PowerShell session run the block below only after offline validation succeeds. The literal confirmation is a public guard string. No credentials belong in this command.

```powershell
try {
    $env:JEVEXA_STAGING_CONFIRM = 'jevexa-staging'
    node tests/staging-credit.integration.mjs --preflight-only
    if ($LASTEXITCODE -ne 0) { throw 'Staging preflight failed. Stop here.' }
} finally {
    Remove-Item Env:\JEVEXA_STAGING_CONFIRM -ErrorAction SilentlyContinue
}
```

- [ ] Require `READ_ONLY_PREFLIGHT=passed` before candidate fixture writes. Current result is **blocked** with 10 table issues, two API function issues and 12 pricing differences. The script now reports all categories together and checks the six RPC parameter sets before any writes. Offline tests also reject duplicate local settings, unsafe flags, missing tables, old settlement arguments and mismatched prices.
- [ ] Have the database owner review a verified staging backup, current RLS policies, table privileges, signup trigger, wallet and RPC signatures, and the [workspace migration prerequisites](./RELEASE_READINESS.md#database-rollout). Stop on drift. Do not replay historical setup SQL or change the schema as part of preflight.

### Seven staging tables under review

Both public and server requests returned HTTP 404 with PGRST205 for the seven tables below. The owner CSV confirms all seven are missing in the public schema. Access checks on those absent relations cannot establish their eventual grants.

| Relation | Source in `supabase/` | Required behavior |
| --- | --- | --- |
| `chat_sessions` | `chat_sessions_migration.sql` | Signed-in owner can upsert a session by ID under RLS. Worker reads and deletes by owner. |
| `user_memories` | `user_memories_migration.sql` | Stable UUIDs, content and enabled state. Worker validates changes and filters by owner. |
| `support_tickets` | `support_tickets_migration.sql` | Server creates tickets. Clients can only read their own. |
| `crm_leads` | `migrations/crm_and_outreach.sql` | Owner, stage, score, activity dates and unique owner/ID pair. |
| `crm_activities` | Same CRM prerequisite | The owner and lead must agree. Verify `activity_owned_lead`. |
| `outreach_sequences` | Same CRM prerequisite | Verify `sequence_owned_lead` and service-only acknowledgment RPC. |
| `team_members` | `migrations/team_management.sql` | Unique workspace/email, seat-limit trigger and service-only writes. |

The 404 results now agree with the owner catalog. Do not try to fix absent tables by granting anonymous access or refreshing the schema cache. Review [grants and exposed schemas](https://supabase.com/docs/guides/api/securing-your-api) after the proposed repair. Verify owner-predicate behavior through both authenticated and server paths.

A clean local database reproduced missing grants for chat and memory. [workspace_access.sql](./supabase/migrations/workspace_access.sql) is a **local candidate only**. It restricts client rights, including direct memory writes. Verify existing client dependencies and RLS policies first. Review [workspace_integrity.sql](./supabase/migrations/workspace_integrity.sql) only after the CRM and team prerequisites. No hosted SQL was applied.

### Separate credit and permissions issues

- [x] Service requests for `user_credits`, `credit_transactions` and `credit_reservations` returned 403 / 42501 even with just `user_id` and zero rows requested. The server API lists all three. The [grant rehearsal](./scripts/rehearse-staging-credit-access.sql) reproduced and resolved these denials within an isolated PostgreSQL transaction, then rolled back. Do not grant clients server privileges.
- [x] Server API metadata shows five credit functions, including only the three-argument settlement signature. The candidate also requires `p_extra_credits` and `p_metadata`. The linked outreach RPC was absent. Check for overload ambiguity and verify server-only grants before changing anything.
- [x] Current `ai_chat` pricing is one credit per 1,000 tokens. Pro, Max and Ultra keys are missing. Content, outreach and workflows are disabled. CRM, OCR, social, analytics and data keys are missing. Compare the 12 rows in the current pricing seed, excluding cleanup and unrelated setup. Never replay the entire master file.
- [x] The [seven-table rehearsal](./scripts/rehearse-staging-workspaces.sql) passed 33 metadata checks locally and rolled back. It refuses a pre-existing workspace table and uses no replacement functions. The [rate and settlement rehearsal](./scripts/rehearse-staging-rates.sql) tested 12 active prices in isolation. A three-argument signature fixture remained callable separately from the proposed five-argument function. One base credit plus two extra debited three once across retries. This does not verify the remote legacy function body or PostgREST selection. All three rehearsal scripts end in rollback. None was executed on Supabase. Only use the read-only owner check for diagnosis.
- [ ] Wait for explicit approval. Reconfirm target and backup, compare the current catalog against the supplied export, inspect actual policy and function definitions, and follow the staged repair order. After any approved repair rerun the server preflight and candidate authorization tests.

## 4. Isolated staging writes and authorization

- [x] A separate, limited hosted test used the verified legacy credit contract and two new marked, admin-confirmed synthetic users. Password login, refresh, bearer identity, a [no-mail recovery link](https://supabase.com/docs/reference/javascript/auth-admin-generatelink) and token exchange, and local session signout succeeded. No confirmation, recovery or Resend email was sent.
- [x] Each account received exactly one 100-credit welcome grant. Cross-owner wallet, ledger and reservation queries returned no rows. A client quote RPC and no-op wallet update were denied. Three simultaneous 50-credit holds yielded two accepts and one insufficient balance. Reserve replay, simultaneous settlement, release and refund retries each applied once. Account A reached 99 and returned to 100 with three ledger entries. Account B stayed at 100 with one entry. Both had zero active holds. Test identities and audit rows were retained.
- [ ] The current candidate still needs the guarded full run after schema repair. The narrow hosted test did not exercise the new rates, extended settlement, all client RPC denials, public signup or browser workspace isolation.

- [ ] Use the resumed project only after the target, backup, server credential, catalog and preflight are verified. `--write-fixtures` creates two confirmed synthetic identities and retains their audit rows. Confirmation and recovery mail are separate. A real Lite request requires explicitly adding `--with-openrouter` after `--write-fixtures` and providing `OPENROUTER_API_KEY`. Do this only with provider usage authorization. The default database run sends no AI request.
- [ ] Run the following only after step 3 passes. Do not enable any legacy probes.

```powershell
try {
    $env:JEVEXA_STAGING_CONFIRM = 'jevexa-staging'
    node tests/staging-credit.integration.mjs --write-fixtures
    if ($LASTEXITCODE -ne 0) { throw 'Inspect the test holds and audit rows before any retry.' }
} finally {
    Remove-Item Env:\JEVEXA_STAGING_CONFIRM -ErrorAction SilentlyContinue
}
```

- [ ] Require one 100-credit wallet and one welcome entry per user, no duplicate signup grant, private balances and ledgers, a denied client wallet update and denial of all five privileged credit RPCs. Require two successful 50-credit reservations out of three, one insufficient outcome and exactly one effect per replayed reserve, settlement, release or adjustment. Require the candidate to reconcile one settled debit, one release and a missing result for the other owner. Check the 99-credit balance after the test debit and 100 after its adjustment. A skipped OpenRouter check remains pending even when the database run passes.
- [ ] For browser testing, restart local Wrangler with the approved staging bindings on the trusted runner. Require `GET /api/health` to report `database=ok` and `pricing=active`. HTTP 200 alone is insufficient. Confirm `/config.js` contains only the intended public settings and feature flags without copying its body.
- [ ] Obtain explicit permission before triggering Auth mail. Use two approved test identities and separate browser profiles for manual checks because the script does not export passwords. Verify signup, confirmation, refresh, recovery, account switching and logout. Confirm unauthenticated reconciliation returns 401. Verify account B cannot read or overwrite A’s chat, CRM, outreach or wallet data. For `GET /api/admin/contacts`, expect 403 for a non-admin when an admin is configured. A 503 for missing admin configuration leaves the authorization test pending.
- [ ] In an isolated staging roster with one seat left, submit three simultaneous `POST /api/team/invite` requests with distinct synthetic addresses. Expect one new member and two HTTP 402 responses carrying `seat_limit_reached`. Require persistence in `team_members`. A metadata-only result cannot verify database locking.
- [ ] From independent sessions for the same owner, send three simultaneous `PATCH /api/outreach/sequences` requests for the same test sequence and owned lead. Use the same `id` and `lead_id`, with `status` set to `Sent` and `sync_crm` set to true. Verify one activity and one scheduled follow-up using approved read-only queries. This records a fixture acknowledgment. Do not send outreach or delete records.

## 5. Real AI and credit reconciliation

- [ ] Agree on provider budget, request ceiling and synthetic inputs. Use a private copy with the four staging settings plus one approved provider key at a time. Restart local Wrangler between providers. This prevents silent fallback from masking a failed integration. Verify Turnstile separately in the isolated setup. Never weaken an existing hosted control.
- [ ] Run one signed-in `POST /api/chat` per provider with a fresh UUID `Idempotency-Key`, a short harmless text prompt and Lite tier. Disable web search and omit attachments. Count the optional OpenRouter test in step 4 if its debit and usage checks passed. For each new request confirm a nonempty answer, intended `providerUsed`, measured `totalTokens`, `usageEstimated=false` and one debit for the expected charge. A short Lite request normally costs one credit. Compare any surcharge against the recorded usage and pricing. Gemini text and image analysis streamed successfully with one measured settlement each using isolated local fixtures. Verify provider-side usage privately. A tier display name alone does not identify the provider.
- [ ] Match the request ID to one row in `credit_reservations`, one debit in `credit_transactions` and the corresponding `user_credits` balance change. As the same owner, `POST /api/credits/reconcile` with the `requestId` field should return `settled` and a `chargedCredits` total equal to the base charge plus recorded extra credits. With the other user, an ID that only the first user has used should return `missing`. Reconciliation is read-only. If the reply is ambiguous, reconcile before retrying. Stop on a pending hold, duplicate entry or unexplained balance. Do not patch wallets, edit ledger rows or manually refund.
- [ ] Within the approved budget, test streaming, intended image and vision paths, and provider fallback. Use controlled local failure fixtures for outages. Verify failure before usage leaves no duplicate debit and an applicable hold is released. Confirm all ten workspaces with real staging sessions. Compare actual tool receipts with configured pricing. Keep estimated usage distinct from measured usage.

## 6. Delivery and Turnstile

- [ ] **One message is authorized.** Confirm the verified sender in the existing [Resend account](https://resend.com/domains), verify the one approved inbox privately and use a restricted sending key. Never invoke the live contact or ticket form. The configured default would route to another inbox. Use a local isolated Worker with the contact database call intercepted by a fixture, or one direct provider send. Use a stable [Resend idempotency key](https://resend.com/docs/dashboard/emails/idempotency-keys) for a direct send. Record API acceptance, the delivery event and actual inbox receipt separately. If the outcome is unknown, inspect the dashboard before any further action. No additional message, ticket notification or recovery email is authorized by this approval.
- [x] An official [Cloudflare test widget](https://developers.cloudflare.com/turnstile/troubleshooting/testing/) returned a token from the packaged browser on loopback. Siteverify returned success with its dummy hostname and no action. The Worker correctly returned 403 before any wallet or AI operation. Local fixtures separately covered matching and mismatched contexts. The accessible Cloudflare account returned zero existing widgets.
- [ ] On the approved isolated hostname, use the matching real pair with the candidate only. For `TURNSTILE_ENABLED`, check fresh `chat` proofs on signed-in chat. The optional `/api/auth/turnstile` diagnostic accepts its own fresh `auth` proof when that switch is on. Require `skipped=false`. Never reuse that proof for login. [Siteverify tokens](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/) expire after five minutes and are single-use.
- [ ] Verify rejection of missing, expired, wrong-host, wrong-action and reused proofs with 403 before any debit. A verifier outage or missing configuration must return 503. Simulate outages locally. Test cancellation, drafts, retries, user switching and credit history. The contact, support and guest routes are outside this chat guard.
- [ ] For `TURNSTILE_AUTH_ENABLED`, coordinate [Supabase CAPTCHA enforcement](https://supabase.com/docs/guides/auth/auth-captcha) in the isolated project. The browser sends a fresh `captchaToken` directly to Supabase for email sign-in, signup, password recovery and admin sign-in. Test missing and valid tokens and preserve a recovery path for administrators. Coordinate any recovery or signup email separately. Keep shared flags off and require a separate reviewed change before production activation.

## 7. Evidence and stop conditions

Record the date, candidate, runner, environment label, provider, pass/fail/skip, HTTP status, aggregate counts and credit deltas in [RELEASE_READINESS.md](./RELEASE_READINESS.md). Keep detailed request IDs and provider references in restricted evidence. Never attach keys, cookies, JWTs, raw headers, personal addresses, message bodies or full logs. Stop local servers and clear temporary access when finished. Keep test data under the staging owner’s retention policy.

Production remains on hold until the separate hosted target, authorization, integration evidence, quality review, backup, rollback plan and release approvals are confirmed. No Git push, remote secret update, deployment, DNS change, payment operation or destructive database action belongs to this checklist.
