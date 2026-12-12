# JEVEXA AI release readiness

**12 December 2026 · Production readiness 7.5/10 · Ready for staging · Production on hold**

The candidate has passed the repository suite, local concurrency checks and production packaging. Six release gates remain open. The score is an engineering judgment. Six areas earned full credit for the local evidence available (regression, workspace journeys, automated accessibility, database integrity, authorization tests and packaging). Static analysis, provider and mail integration, and runtime verification each earned half credit. Hosted staging remains unverified. Release approval requires the outstanding checks below.

## Architecture and scope

The site uses static HTML, CSS and browser JavaScript. The public marketing, policy and guide pages have their own HTML. Auth routes and ten tool routes share the studio shell. The Worker handles canonical routes, tool metadata, API authorization, support, provider requests and credit accounting. esbuild produces the CSS and browser modules. Wrangler packages the Worker and its static assets together.

Supabase Auth supplies user sessions. PostgREST exposes the application tables and PostgreSQL functions. Row-level security protects user-scoped reads and writes. Some Worker operations require the service role, so those handlers must check the authenticated owner explicitly. Browser storage holds local drafts, preferences and selected workspace caches. Gemini, Groq and OpenRouter provide configured model paths. Contact and support notifications can use Resend. Turnstile can protect form submissions. [Supabase row-level security](https://supabase.com/docs/guides/database/postgres/row-level-security)

The Round 12 baseline already included all ten workspaces, local OCR and analytics, public tool routes, account settings and responsive tests. This release builds on them. Checkout HTML and the payment, webhook, activation and public configuration handler regions matched the checkpoint. The staged checkout copy matched its source. No payment configuration, gateway integration, DNS, hosted secret, production record or live deployment was changed.

## Changes by workspace

| Workspace | Changes and user-visible behavior |
| --- | --- |
| AI Chat | The ledger confirms charges. A failed settlement keeps the reply and request ID available for reconciliation. Cloud history writes use the signed-in user's bearer token and database row policies. Per-account save and delete queues preserve order and local drafts. The history divider supports keyboard resizing. |
| Content Generation | A generated result survives an ambiguous credit response. Reopening the workspace reads the recorded reservation state. A live hold is visible to the user and support staff. Generated output has a named region. |
| Document OCR | Local extraction retains text and file inputs. The browse button is the keyboard target inside the drop area. Result tables support keyboard scrolling. Cloud extraction surfaces unconfirmed usage. |
| Social Media Assistant | Draft and calendar storage follows the active account. The controller loads when opened. Cloud operations surface settlement errors. Publishing to social networks remains outside the available integrations. |
| Business Analytics | Local KPI and CSV/JSON analysis remains available. Results tables support keyboard scrolling. Cloud summaries surface unconfirmed credit usage. |
| Team Admin | The owner sees the recorded directory, plan seat count and activity history. Pending-member creation uses the server roster. The migration enforces the cap during insertion. Role and status edits distinguish database outages from legacy entries. Directory roles are labels. Saving a colleague's email records a seat and does not send an invitation or grant access to the owner's data. |
| Workflow Automation | Runs use the supplied note and report step outputs and measured execution time. Unsupported or external steps produce a partial run. Local previews are labeled and empty history is shown accurately. External webhooks require a separate integration. |
| Data Management | The browser limits file size to 15 MB before reading, validates incoming records and protects spreadsheet-bound TSV output against formula-like values. Result tabs and tables support keyboard navigation. |
| Mini CRM | Scoring and timeline writes verify lead ownership. A failed notes read reports an error. New database constraints bind an activity to a lead belonging to the same owner. |
| Email & Outreach AI | Sequence and lead ownership are verified. A single database operation records a linked sequence as sent, updates the lead and appends activity. Retrying the operation preserves one activity. The UI waits for database confirmation. Delivery is still the user's action in their email client. |

## Cross-cutting fixes

- **Credit integrity.** Replaced application-level balance patches, supplementary debits and inferred refunds with ledger RPCs. A profile balance cannot overwrite the wallet. Bootstrap stops on a failed wallet read. Reconciliation reads the authenticated user's reservation and reports the recorded outcome. Ambiguous settlement returns a request ID for investigation. Support should check both the reservation and usage ledger before taking action on a hold.
- **Authorization and isolation.** Chat-session upserts use the user's RLS context, closing the gap between a prior ownership check and a privileged write. CRM and outreach check referenced owners. The migration removes unnecessary whole-table privileges on four workspace tables and limits team writes and the outreach RPC to the service role. Team, social, workflow and outreach caches are scoped to the active account.
- **Verification and dependency security.** With Turnstile configured, verifier failures reject the protected request. The lockfile updates Wrangler and its transitive dependencies within the existing declared range. The final npm audit reported zero findings. The asset build allowlists public outputs and copies Cloudflare's header rules as deployment metadata. A targeted credential-pattern scan of changes and staged assets found no matches. All 13 distinct explicitly linked local static resources in the packaged HTML resolved. [Turnstile server validation](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/) · [Workers static asset headers](https://developers.cloudflare.com/workers/static-assets/headers/)
- **Navigation and accessibility.** Eight workspace controllers load on demand. A failed load has a retry control. The responsive drawer stays inside the 1024 px viewport. Inline links, pricing and admin sign-in text have clearer contrast. OCR and data controls have named tab panels, keyboard navigation and focusable results. The admin sign-in screen respects reduced motion.
- **SEO and caching.** Canonical tool pages emit server-rendered breadcrumb structured data. Auth pages retain their route-specific metadata and indexing directives. A conditional request or byte range for the homepage can no longer return a stale or partial representation of a tool or auth page. The live diagnostics now use the actual packaged JS and CSS URLs. Sitemap, robots, redirects, 404 handling, canonical URLs and social metadata have coverage in the repository checks.

## Measurements

| Metric | Round 12 checkpoint | Local candidate |
| --- | ---: | ---: |
| First-party JS files referenced directly by the homepage | 13 | 5 |
| Combined size of those files | 613,324 bytes | 349,711 bytes |
| Combined gzip size | 182,788 bytes | 100,490 bytes |
| Wrangler Worker upload estimate | 517.14 KiB | 495.82 KiB |
| Wrangler Worker gzip estimate | 112.01 KiB | 106.86 KiB |
| npm advisories | 3 high, 1 moderate | 0 |

The homepage gzip figure fell **45.0%**. Measurements use unique local script URLs in the HTML and gzip each file separately at level 6. The comparison excludes dynamic configuration, third-party downloads and modules fetched after opening a tool. Field LCP, INP and CLS require measurements on the deployed candidate.

## Verification

**12 completed checks and engineering tasks** are listed below. These results describe the local candidate unless a row names another target. The repository has no dedicated formatter, ESLint or TypeScript configuration.

| # | Task | Evidence and limits |
| --- | --- | --- |
| 1 | Dependency and security review | `npm.cmd ci` completed with Node 24.22.0, npm 11.19.1 and Wrangler 4.173.1. The installation printed policy warnings for esbuild and workerd. `npm.cmd audit` returned zero known vulnerabilities. A targeted scan of changed files and built assets found no credential matches. This was a scoped review. |
| 2 | Regression tests and syntax | `npm.cmd test` completed with **392 passed, 0 failed, 1 skipped, 0 cancelled** out of 393. The existing skip covers the removed scroll indicator. The suite rebuilt assets, ran the repository’s 15 JavaScript syntax checks and ran the Node tests. The three new or revised verification modules also passed `node --check`. |
| 3 | Browser reliability and responsiveness | Isolated the affected browser fixtures from remote HTTPS resources and required the current document and controls to finish loading. The 11 targeted tests passed before the full suite. Signed-in navigation with fixture sessions ran at 10 viewport widths from 320 to 1920 px. |
| 4 | All ten workspaces | The A-to-Z browser test exercised chat, content, OCR, social, analytics, team, workflows, data, CRM and outreach with local account, API and usage fixtures. It checked usage receipts, the included team service, logout and the Personalization shortcut. Live sessions and hosted results remain open. |
| 5 | Accessibility | Edge scanned 34 public routes at 390 and 1280 px. Chrome scanned 10 open workspaces plus chat settings at both widths with simulated sign-in. **90 samples, zero automated violations and zero horizontal overflows** using axe-core 4.14.1 with WCAG 2.0 and 2.1 A/AA tags, reduced motion and external resources blocked. The account fixtures use synthetic data. The browser test also checked Shift+Tab inside settings and focus restoration. |
| 6 | Migration compatibility | In isolated PGlite, the existing CRM and team schemas accepted the workspace migration twice. A repeated outreach acknowledgment produced one activity. A full free roster rejected the next member. The fixture checked a revoked whole-table privilege. |
| 7 | Concurrent writes | On a fresh PostgreSQL 17.12 cluster, independent sessions waited on real locks at READ COMMITTED. Three last-seat attempts yielded one insert and two rejections. Three outreach acknowledgments produced one activity and one follow-up. Exactly two of three 50-credit holds on a 100-credit account succeeded. Duplicate reserve, settle, release and refund calls each applied once. The balance was 99 after one usage debit and 100 after the test refund, matching the ledger. |
| 8 | Authorization and integrity | PostgreSQL verified one signup wallet and welcome grant, service-only execution of five credit RPCs, immutable ledger entries and denied client wallet updates. Two identities saw only their own wallet, ledger, reservation, chat, CRM and outreach rows. Chat takeover, client outreach execution and two cross-owner CRM lead references failed as expected. Deferred constraints were forced before fixture rollback. |
| 9 | Worker behavior | Both the in-process mode and the HTTP mode against a temporary Node loopback server passed. Coverage includes the health response, all 10 canonical tool URLs with distinct titles, breadcrumbs and security headers, HEAD, alias redirect, built OCR module and unknown tool 404. Both used a local asset fixture. Health response shape alone cannot establish database availability. |
| 10 | Provider and notification checks | The actual guest Worker path returned HTTP 200 with nonempty text, measured tokens and no wallet charge using the configured Gemini key. Both the new default and the fallback model were exercised. Resend tests with intercepted fetch verified sender, destination, reply-to, escaping, rejection handling, ticket persistence and notification attempts. No real email was sent. |
| 11 | Production package | `npm.cmd run build` staged 49 public files plus metadata, built 14 minified JS modules and completed `wrangler deploy --dry-run`. Wrangler read 54 files and reported 495.82 KiB upload, 106.86 KiB gzip. Checkout source, staged HTML and the reviewed payment handler regions matched the checkpoint. |
| 12 | Existing public deployment | `node tests/verify-live.mjs` passed 80 checks covering routes, assets, redirects, headers and unauthenticated behavior. The secondary domain redirected to the primary site. These results describe the version already online. |

### Static analysis and defects found

The PostgreSQL harness passed Pyflakes and Pyright with zero findings after adding an explicit check for the coordinator’s input and output pipes. Windows Application Control blocked a compiled dependency of mypy. Pyright supplied the independent Python type check. The final database run passed all eight groups of assertions.

The additional tools ran from a temporary directory without changes to project dependencies. ESLint 9.39.4 with recommended rules and browser, worker and Node globals reported **368 findings**, down from 375 on `607fb32`. TypeScript 5.9.3 with `--allowJs --checkJs --noEmit --skipLibCheck --target es2023 --module nodenext` reported **1,055 diagnostics**, down from 1,068. Both checks returned nonzero. The comparison covers the 16 changed, non-generated JS and MJS files in this follow-up, including the new helpers. Neither new JS helper nor the revised staging script had a reported lint or type issue.

The remaining ESLint findings include 211 unused bindings, 126 empty blocks, 18 redundant escapes, 12 cross-file global references and a control-character regex. The unconfigured JS type check reports many missing browser globals and DOM properties as well as argument and inference issues. The totals include multiple diagnostics per issue and require runtime triage. Review these separately before adopting a blocking lint or type policy.

- Fixed a reproducible failure opening chat settings from account Personalization. The shortcut now uses the public launcher. Removed a delayed focus override, restored the modal’s accessible state, kept Tab navigation inside settings and returned focus on close. Corrected the chat history menu’s out-of-scope fallback reference.
- Separated the CRM contact button from its stage selector, labeled three scrollable table regions, fixed low-contrast states and aligned accessible names with visible text on tool cards, upload and account controls.
- The prior Gemini defaults returned HTTP 404 on generation. The replacement model rejected the old thinking-budget format with HTTP 400. The Worker now uses model-appropriate thinking levels, Gemini 3.5 Flash-Lite and 3.1 Flash-Lite fallback. Explicit 2.5 overrides retain their legacy format. [Gemini model lifecycle](https://aistudio.google.com/docs/deprecations) and [thinking controls](https://aistudio.google.com/docs/thinking) describe these settings.
- Updated OpenRouter and Groq defaults and stopped treating reasoning metadata as a final answer in streaming and JSON results. A regression test rejects metadata-only responses without consuming a guest try. The [OpenRouter catalog](https://openrouter.ai/api/v1/models) listed the selected models. Groq selection was reviewed against [model retirements](https://console.groq.com/docs/deprecations) and [vision support](https://console.groq.com/docs/vision). Account access, quality, pricing and rate limits require destination checks.

### Remaining release gates

1. **Hosted staging and data integrity.** Missing from the ignored `.dev.vars` and the process environment are `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` and `JEVEXA_ENVIRONMENT`. The separate process-only confirmation `JEVEXA_STAGING_CONFIRM` is also unset. Both the configuration check and guarded preflight stopped before network access. No hosted rows, accounts or schema were changed. Follow the database rollout below.
2. **Native Workers execution.** Windows Code Integrity logged blocking event 3077 for the installed workerd binary (1.20261208.1). No configured WSL distribution, Docker or Podman runner was available. Host controls were left intact. Use the native runner procedure below. See [Microsoft App Control events](https://learn.microsoft.com/en-us/windows/security/application-security/application-control/app-control-for-business/operations/event-id-explanations) and [Cloudflare local development](https://developers.cloudflare.com/workers/local-development/).
3. **AI paths and cost controls.** `GEMINI_API_KEY` is present locally. `GROQ_API_KEY` and `OPENROUTER_API_KEY` are absent. Test the intended providers and model overrides with authorized staging inputs, including streaming, vision, generation, failover, refusal, usage receipts and reconciliation. Exercise each workspace with actual Auth. Confirm quotas, account entitlements and edge or provider spending controls. Guest limits include cookies and per-instance throttling.
4. **Mail and abuse prevention.** `RESEND_API_KEY`, `CONTACT_FROM_EMAIL`, `CONTACT_TO_EMAIL`, `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` are absent locally. Configure an approved sender and test inbox before sending. After explicit authorization, test contact and support with synthetic inputs, check [Resend delivery evidence](https://resend.com/guides/email/users-never-got-login-code) and confirm inbox receipt. A 201 on support confirms a saved ticket. Notification is best effort. Test valid, failed and unavailable Turnstile verification on staging. Auth recovery mail requires a separate Supabase check.
5. **Quality sign-off.** Review the outstanding static analysis, run keyboard and screen-reader journeys with real sessions, test recovery and account switching and measure deployed LCP, INP and CLS. No production field-performance gains are claimed.
6. **Release controls.** Confirm staging backup, rollback owner, account, existing routes, deployment triggers, bindings and the previous Worker version. Publishing, production SQL, deployment and DNS changes each require appropriate authorization. No push, deployment or DNS change was made.

### Reproducing the isolated checks

Run `python scripts/verify-postgres-concurrency.py --pg-bin "<PostgreSQL bin directory>"` using a non-administrator account with `initdb`, `pg_ctl` and `psql`. The verified run used [EDB PostgreSQL binaries](https://www.enterprisedb.com/download-postgresql-binaries). The script ignores inherited PostgreSQL destinations and creates a fresh SCRAM-protected loopback cluster with a temporary data directory. It uses selected wallet schema, RPC and signup definitions, an Auth fixture and workspace SQL. It excludes legacy cleanup and payment setup. It cannot verify Supabase Auth, PostgREST or existing hosted grants.

For native verification, use a clean checkout on an approved Linux runner without local secrets. Run the following from the repository root.

```sh
npm ci
npm run build
npx --no-install wrangler dev --local --ip 127.0.0.1 --port 8788
```

In another terminal run `node scripts/verify-local-worker.mjs`. Stop the local server after verification. This uses Wrangler’s configured `./dist` binding. The Windows fallback is `node scripts/verify-local-worker.mjs --in-process` after the asset build.

## Database rollout

1. Obtain the staging project owner's approval and a verified staging backup. Inspect current tables, constraints, RLS, table grants and RPC signatures. The prerequisites are the existing credit wallet, `crm_and_outreach.sql` and `team_management.sql`. A working credit setup includes reserve, release and settle RPCs. Chat surcharges require the extended settlement signature with `p_extra_credits` and `p_metadata`. Review historical SQL individually before considering any changes to an existing database.
2. Review and apply **only** `supabase/migrations/workspace_integrity.sql` for this release in the approved staging project. It uses one transaction. The owner/lead foreign keys initially use `NOT VALID` to preserve historical rows while protecting new writes. The index and trigger installation can take locks. Review table sizes and expected lock duration with the database owner.
3. Use two disposable staging accounts to verify private chat, CRM and outreach isolation. Submit concurrent requests for the last team seat using separate database connections. Repeat a linked outreach acknowledgment and check the activity count. Inspect historical ownership mismatches with read-only queries, then validate each foreign key only after the historical records have been reviewed.
4. Verify reserve, settle, release, replay and held-credit paths against the staging ledger. The script reads the four staging settings from the ignored `.dev.vars` and checks the pinned HTTPS destination. Start with the offline command below. Check the exit status after each step.

   ```powershell
   node tests/staging-credit.integration.mjs --config-only
   ```

   Once the project owner has confirmed the destination, set the process guard `JEVEXA_STAGING_CONFIRM` as specified in the script, then run `node tests/staging-credit.integration.mjs --preflight-only`. This checks Auth settings and the current service prices using read-only requests. Resolve any failure before continuing.

   With staging write approval, run `node tests/staging-credit.integration.mjs`. The full mode creates two fresh accounts, checks isolation and RPC restrictions, and exercises credit operations. It retains the accounts and audit rows and attempts to release outstanding test holds. It never resets an existing account. Supplying `OPENROUTER_API_KEY` enables a real provider request in full mode. Verify public signup, session persistence, password reset and access after logout separately.

5. Production SQL requires separate approval, an appropriate change window and a tested recovery point. Stage the migration before the Worker so the linked-outreach RPC is present. If verification fails, keep the current Worker serving traffic and inspect the failing step before retrying.

## Configuration and deployment

The configured target is the Cloudflare **Worker** `jevexa-website`. The entry point is `worker.js`, the compatibility date is `2026-10-05`, and `keep_vars` is enabled. Wrangler uses `./dist`, binds it as `ASSETS`, and runs the Worker first. Development uses port 8788. Cloudflare account ownership, active routes, Workers Builds settings and remote bindings are dashboard or account state that the local config does not establish. [Static assets binding](https://developers.cloudflare.com/workers/static-assets/binding/) · [Wrangler deployment commands](https://developers.cloudflare.com/workers/wrangler/commands/workers/)

| Purpose | Non-payment binding names |
| --- | --- |
| Identity and database | `JEVEXA_ENVIRONMENT`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `JEVEXA_ADMIN_EMAIL` |
| AI providers | `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`, `AI_PRIMARY_PROVIDER` |
| Model overrides | `GEMINI_MODEL`, `GROQ_MODEL`, `GEMINI_IMAGE_MODEL`, `OPENROUTER_IMAGE_MODEL`, `OPENROUTER_MODEL_LITE`, `OPENROUTER_MODEL_PRO`, `OPENROUTER_MODEL_MAX`, `OPENROUTER_MODEL_ULTRA` |
| Form verification and mail | `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`, `RESEND_API_KEY`, `CONTACT_FROM_EMAIL`, `CONTACT_TO_EMAIL` |
| Static site | `ASSETS` is supplied by Wrangler. |

Use provider and capability bindings for the features enabled in the destination. The service-role key and provider secrets belong in the server environment. The local setup instructions use an ignored `.dev.vars` for staging. Payment and checkout settings are outside this release.

### GitHub and Cloudflare release procedure

1. Confirm the Cloudflare account, existing Worker name, routes, domain, bindings and Workers Builds triggers. Record the previous version, recovery point and reconciliation owner. A Git push can trigger deployments. Stop before pushing if the trigger would publish without approval.
2. Review the two local commits on `main` relative to the inspected `origin/main` at `2e4abd5`. The checkpoint is `checkpoint/flagship-20261211`. The first hardening commit is `607fb32`. The follow-up contains the gate verification tools, provider and accessibility fixes, tests and report. The configured remote is `https://github.com/maazofficial107/Jevexa-Website.git`.

   ```powershell
   git status --short --branch
   git log --oneline origin/main..HEAD
   git diff --check origin/main..HEAD
   git diff --stat origin/main..HEAD
   ```

3. **Only after GitHub approval**, refresh the remote tracking branch with `git fetch origin`. Verify `git merge-base --is-ancestor origin/main HEAD` exits zero. If it fails, reconcile the divergence before publishing. To publish a review branch, use `git push origin HEAD:refs/heads/review/flagship-readiness`. For an explicitly approved direct update to main, use `git push origin main`. Choose one path. Never force-push.
4. Complete staging, native runtime and manual checks before rollout. Check historical table and function permissions in the target project. Team activity in account metadata is owner-editable directory history. Verify the migration with a database owner before deploying code that calls the linked-outreach RPC.
5. **Only after production approval**, use the configured pipeline or the following manual Worker procedure in the confirmed account. Avoid a second publish if a Git-triggered deployment already ran. Use an authenticated local Wrangler session. Confirm the account and current deployment before the final command. Stop on any failed check.

   ```powershell
   npm.cmd ci
   npm.cmd test
   npm.cmd audit
   npm.cmd run build
   npx.cmd --no-install wrangler whoami
   npx.cmd --no-install wrangler deployments list
   npm.cmd run deploy
   ```

6. Confirm the resulting version, run `node tests/verify-live.mjs`, then repeat the authenticated smoke tests. Monitor Worker exceptions, unresolved credit holds, delivery failures and site performance. Review compatibility with the database owner before restoring an earlier Worker version.

## Files changed

The inventory below is relative to the repository root. Generated minified assets are committed because the application and existing checks consume them.

- **Application sources** — `analytics.js`, `content.js`, `credits.js`, `crm.js`, `data-mgmt.js`, `ocr.js`, `outreach.js`, `premium.js`, `script.js`, `social.js`, `support.js`, `team.js`, `worker.js`, `workflows.js`.
- **Article pages** — `blog/ai-automation-tools-small-businesses-pakistan.html`, `blog/ai-workflow-automation-practical-guide-small-teams.html`, `blog/fact-preserving-content-generation-workflow.html`, `blog/invoice-ocr-without-invented-totals.html`, `blog/loss-aware-kpi-analytics-csv.html`, `blog/pakistan-csv-data-cleanup-phone-dates.html`, `blog/small-business-social-content-workflow.html`, `blog/understanding-jevexa-credits.html`.
- **Build and configuration** — `.assetsignore`, `.gitignore`, `package-lock.json`, `package.json`, `scripts/build-assets.mjs`, `wrangler.jsonc`.
- **Database** — `supabase/migrations/workspace_integrity.sql`.
- **Documentation** — `README.md`, `RELEASE_READINESS.md`.
- **Generated browser assets** — `assets/bundle.min.css`, `assets/js/analytics.min.js`, `assets/js/content.min.js`, `assets/js/credits.min.js`, `assets/js/crm.min.js`, `assets/js/data-mgmt.min.js`, `assets/js/ocr.min.js`, `assets/js/outreach.min.js`, `assets/js/premium.min.js`, `assets/js/script.min.js`, `assets/js/social.min.js`, `assets/js/support.min.js`, `assets/js/team.min.js`, `assets/js/workflows.min.js`.
- **Stylesheets** — `premium.css`, `styles.css`.
- **Verification tools and follow-up coverage** — `scripts/verify-local-worker.mjs`, `scripts/verify-postgres-concurrency.py`, `tests/local-browser.mjs`, `tests/staging-credit.integration.mjs`, `tests/chatbot-image-generation.test.mjs`, `tests/chatbot-no-auto-open.test.mjs`, `tests/chatbot-overhaul.test.mjs`.
- **Regression and live checks** — `tests/a-to-z-stabilization.test.mjs`, `tests/auth-and-responsive-e2e.test.mjs`, `tests/experience-fixes.test.mjs`, `tests/finops-seo-hardening.test.mjs`, `tests/flagship-round10.test.mjs`, `tests/flagship-round11-livefix.test.mjs`, `tests/flagship-round12-rootfix.test.mjs`, `tests/flagship-round3.test.mjs`, `tests/flagship-round4.test.mjs`, `tests/flagship-round5.test.mjs`, `tests/flagship-round6.test.mjs`, `tests/flagship-round7.test.mjs`, `tests/flagship-upgrade.test.mjs`, `tests/verify-live.mjs`, `tests/worker.test.mjs`.
- **Site and studio pages** — `404.html`, `about.html`, `admin.html`, `blog.html`, `contact.html`, `index.html`, `pricing.html`, `privacy-policy.html`, `refund-policy.html`, `security.html`, `service-delivery-policy.html`, `terms.html`.
