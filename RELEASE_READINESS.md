# JEVEXA AI release readiness

**12 December 2026 · Production readiness 7/10 · Ready for staging**

The candidate addresses the highest-impact failures found in the existing release: conflicting wallet updates, cloud saves that could report success during an outage, and workspace records that relied on application code alone to enforce ownership. The local suite, browser checks and Workers packaging pass. A production decision still requires a credentialed staging run, native Workers execution and verification of the deployed database permissions.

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
| Combined size of those files | 613,324 bytes | 349,257 bytes |
| Combined gzip size | 182,788 bytes | 100,297 bytes |
| Wrangler Worker upload estimate | 517.14 KiB | 496.33 KiB |
| Wrangler Worker gzip estimate | 112.01 KiB | 106.85 KiB |
| npm advisories | 3 high, 1 moderate | 0 |

The homepage gzip figure fell **45.1%**. Measurements use unique local script URLs in the HTML and gzip each file separately at level 6. The comparison excludes dynamic configuration, third-party downloads and modules fetched after opening a tool. Field LCP, INP and CLS require measurements on the deployed candidate.

## Verification

| Status | Check | Result and scope |
| --- | --- | --- |
| Verified | Clean dependency installation | `npm.cmd ci` completed with Node 24.22.0 and npm 11.19.1. Wrangler resolved to 4.173.1. npm printed install-script policy warnings for esbuild and workerd. |
| Verified | Repository tests | Baseline had 388 passes and one skip. Candidate had **390 passes, zero failures and one skip** across 391 tests. The skipped test concerns a removed scroll indicator. The suite rebuilds assets and syntax-checks the application. Coverage includes source assertions, mocked Worker integrations and real Edge browser interactions. |
| Verified | Responsive browser tests | The repository suite exercised mocked authenticated navigation at ten viewport sizes from 320 px through 1920 px. Added regression cases cover team-directory outages and GET/HEAD cache behavior on transformed pages. |
| Verified within scan scope | Accessibility | Headless Edge with axe-core 4.14.1 scanned 34 routes at 390 and 1280 px. Zero automated WCAG A/AA findings and zero horizontal overflows in 68 samples. Coverage includes ten tool entry points, eight guides, all four auth routes, the admin login and public pages. External resources were blocked, private workspaces showed their public or sign-in state, and reduced motion was enabled. Screen-reader journeys and authenticated dialogs still need manual verification. |
| Verified in an isolated database | Workspace migration | PostgreSQL via PGlite applied the existing CRM and team schemas and the new migration twice. A repeated outreach acknowledgment produced one activity. A full free roster rejected the next member. The fixture checked a revoked table privilege. It used local Auth-role fixtures and built-in UUID generation. Hosted Auth, PostgREST and multi-connection locking still need staging verification. |
| Verified | Dependency and release checks | `npm.cmd audit` returned zero vulnerabilities. `npm.cmd run build` staged 49 public files plus deployment metadata and completed the Wrangler dry-run. The repo defines no independent formatter, linter or TypeScript command. |
| Verified on the existing deployment | Public diagnostics | `node tests/verify-live.mjs` passed 80 checks covering routes, assets, redirects, headers and unauthenticated behavior. The secondary domain redirected to the primary site's successful response. These results describe the previously deployed version. |
| Blocked | Hosted staging | `node tests/staging-credit.integration.mjs` stopped at its configuration guard because a valid staging `SUPABASE_URL` was unavailable. No remote data was changed. Hosted signup, recovery, session persistence, RLS, email delivery, provider responses, actual usage receipts and concurrent writes require staging. |
| Blocked on this host | Native Workers runtime | Windows Application Control blocked the pinned workerd executable. Browser checks ran the actual Worker fetch handler in Node with a local static-asset binding. Run Wrangler on an approved native runner before rollout. |

## Database rollout

1. Obtain the staging project owner's approval and a verified staging backup. Inspect current tables, constraints, RLS, table grants and RPC signatures. The prerequisites are the existing credit wallet, `crm_and_outreach.sql` and `team_management.sql`. A working credit setup includes reserve, release and settle RPCs. Chat surcharges require the extended settlement signature with `p_extra_credits` and `p_metadata`. Review historical SQL individually before considering any changes to an existing database.
2. Review and apply **only** `supabase/migrations/workspace_integrity.sql` for this release in the approved staging project. It uses one transaction. The owner/lead foreign keys initially use `NOT VALID` to preserve historical rows while protecting new writes. The index and trigger installation can take locks. Review table sizes and expected lock duration with the database owner.
3. Use two disposable staging accounts to verify private chat, CRM and outreach isolation. Submit concurrent requests for the last team seat using separate database connections. Repeat a linked outreach acknowledgment and check the activity count. Inspect historical ownership mismatches with read-only queries, then validate each foreign key only after the historical records have been reviewed.
4. Verify reserve, settle, release, replay and held-credit paths against the staging ledger. The staging integration script is pinned to its designated staging project and creates or reuses marked test accounts. After confirming that destination and supplying matching staging credentials locally, run:

   ```powershell
   $env:JEVEXA_STAGING_CONFIRM = 'jevexa-staging'
   node tests/staging-credit.integration.mjs
   ```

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

**Release checklist**

1. Verify the Cloudflare account, existing Worker routes, domain ownership and Git-triggered builds before publishing a branch. Capture the current Worker version for rollback. Verify existing bindings by name in the destination account.
2. Run the local release commands on a native Workers-capable runner:

   ```powershell
   npm.cmd ci
   npm.cmd test
   npm.cmd audit
   npm.cmd run build
   ```

3. Complete the database and credentialed staging checks above. Exercise each tool with a real staging session, verify provider and support-email delivery on designated test inputs, and record rollback and reconciliation owners. Guest limits use a cookie and per-instance IP throttling. Confirm edge or provider-side cost controls suitable for public traffic. Check the effective grants on historical profile and credit tables. Team activity stored in account metadata can be edited by its owner. Treat it as directory history.
4. The Git remote is `origin` at `https://github.com/maazofficial107/Jevexa-Website.git`. The release consists of one local commit on `main`, one ahead of the inspected `origin/main`, with the pre-change checkpoint `checkpoint/flagship-20261211` at `2e4abd5`. Inspect the local commit with `git show --stat HEAD`. Publishing needs approval. For a review branch use `git push origin HEAD:refs/heads/review/flagship-readiness`. For an explicitly approved update to the tracked release branch use `git push origin main`. Check the matching Cloudflare build trigger before either push.
5. Once production deployment is approved, use the configured pipeline or run `npm.cmd run deploy` from the reviewed release commit in the confirmed account. That command rebuilds the public directory and invokes a real deployment. Run `node tests/verify-live.mjs` against the resulting version and check authenticated smoke tests, Worker errors, failed settlement counts and site performance. Rollback requires the prior Worker version and a database-owner review of compatibility.

## Files changed

The inventory below is relative to the repository root. Generated minified assets are committed because the application and existing checks consume them.

- **Application sources** — `analytics.js`, `content.js`, `credits.js`, `crm.js`, `data-mgmt.js`, `ocr.js`, `outreach.js`, `script.js`, `social.js`, `support.js`, `team.js`, `worker.js`, `workflows.js`.
- **Article pages** — `blog/ai-automation-tools-small-businesses-pakistan.html`, `blog/ai-workflow-automation-practical-guide-small-teams.html`, `blog/fact-preserving-content-generation-workflow.html`, `blog/invoice-ocr-without-invented-totals.html`, `blog/loss-aware-kpi-analytics-csv.html`, `blog/pakistan-csv-data-cleanup-phone-dates.html`, `blog/small-business-social-content-workflow.html`, `blog/understanding-jevexa-credits.html`.
- **Build and configuration** — `.assetsignore`, `.gitignore`, `package-lock.json`, `package.json`, `scripts/build-assets.mjs`, `wrangler.jsonc`.
- **Database** — `supabase/migrations/workspace_integrity.sql`.
- **Documentation** — `README.md`, `RELEASE_READINESS.md`.
- **Generated browser assets** — `assets/bundle.min.css`, `assets/js/analytics.min.js`, `assets/js/content.min.js`, `assets/js/credits.min.js`, `assets/js/crm.min.js`, `assets/js/data-mgmt.min.js`, `assets/js/ocr.min.js`, `assets/js/outreach.min.js`, `assets/js/script.min.js`, `assets/js/social.min.js`, `assets/js/support.min.js`, `assets/js/team.min.js`, `assets/js/workflows.min.js`.
- **Stylesheets** — `premium.css`, `styles.css`.
- **Regression and live checks** — `tests/a-to-z-stabilization.test.mjs`, `tests/auth-and-responsive-e2e.test.mjs`, `tests/experience-fixes.test.mjs`, `tests/finops-seo-hardening.test.mjs`, `tests/flagship-round10.test.mjs`, `tests/flagship-round11-livefix.test.mjs`, `tests/flagship-round12-rootfix.test.mjs`, `tests/flagship-round3.test.mjs`, `tests/flagship-round4.test.mjs`, `tests/flagship-round5.test.mjs`, `tests/flagship-round6.test.mjs`, `tests/flagship-round7.test.mjs`, `tests/flagship-upgrade.test.mjs`, `tests/verify-live.mjs`, `tests/worker.test.mjs`.
- **Site and studio pages** — `404.html`, `about.html`, `admin.html`, `blog.html`, `contact.html`, `index.html`, `pricing.html`, `privacy-policy.html`, `refund-policy.html`, `security.html`, `service-delivery-policy.html`, `terms.html`.
