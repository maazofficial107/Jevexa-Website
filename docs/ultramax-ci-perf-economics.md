# UltraMax Slice D — CI / Performance / Economics (analysis + safe fixes)

Date: 2026-12-26. Baseline: main `d3c3762` (r73), `npm test` baseline
879 tests / 860 pass / 0 fail / 19 skip (coordinator-run).
**Nothing in this document changes prices, credits, seats or the web-search
surcharge.** Web search stays **+2 credits/query**; every +5 figure below is a
labelled proposal for an owner decision only. All money maths is arithmetic on
the live plan table; provider unit prices are the dated estimates already in
`worker.js` (`PROVIDER_MODEL_USD_PER_1M`, 2026-12-24 research) and must be
re-verified post-funding before being treated as actuals.

Live plans used throughout: Lite $5/1,000cr (annual $48), Pro $15/3,500cr
($144), Max $29/7,500cr ($278), Ultra $49/15,000cr ($470). Annual credits
reset monthly. Seats: Lite 5 / Pro 15 / Max 50 / Ultra 250.
Web-search daily quota: Lite 0 / Pro 15 / Max 50 / Ultra 150.

---

## 1. CI readiness (`docs/ci-workflow.yml`)

CI does **not** run today: there is no `.github/workflows/` in the repo, and
the assistant's GitHub integration gets 403 pushing workflow files. The file
in `docs/` is now production-ready; the owner copy below is the only step.

### What was improved in this slice

| Item | Before | Now |
|---|---|---|
| Triggers | push, PR | push, PR, `workflow_dispatch` (manual run) |
| Permissions | `contents: read` | unchanged (least privilege, no credentials read) |
| Concurrency | none (stale runs pile up) | one run per ref; newer push cancels stale run except on `main` |
| Timeout | default 360 min | `timeout-minutes: 25` hard ceiling |
| Node | `22` | `"22"` (latest 22.x) + explicit `cache-dependency-path` |
| Checkout | default | `persist-credentials: false` |
| Toolchain log | none | `node --version` / `npm --version` step |
| Chrome | resolve-or-fail-loudly | unchanged (kept deliberately) |
| Asset drift | unchecked | post-test `git diff --exit-code -- assets/` fails if committed `assets/` ≠ build output |
| `package.json` | no engines | `"engines": { "node": ">=22.19.0" }` (wrangler 4.173.1 floor from the lockfile) |

Notes / deliberate non-changes:

- **`npm test` already includes the build**: `build:assets` → `check`
  (`node --check` × 37 modules) → `node --test --test-concurrency=2`. A
  separate build step would just run esbuild twice.
- **Action pinning**: `actions/checkout@v4` / `actions/setup-node@v4` are kept
  as major-version tags (existing tests assert `@v4`). Full SHA pinning is
  stronger supply-chain hygiene, but the SHAs must be read from the actions'
  own repos at copy time — do not paste SHAs from memory. If the owner wants
  it: GitHub → `actions/checkout` → Releases → copy the commit SHA for the
  current v4.x, write `uses: actions/checkout@<sha> # v4.x.y`, same for
  setup-node, and update the three tests that assert `@v4`
  (`tests/fix-2026-12-23-frontend.test.mjs`, `tests/audit-fixes-r71.test.mjs`).
  Dependabot (`github-actions` ecosystem) is the usual companion so pins
  don't rot; that file also lives under `.github/`, so it is owner-copy too.
- **`engines` is advisory** unless `engine-strict=true` is set in `.npmrc`;
  `npm ci` warns on a too-old Node instead of failing. CI pins Node 22
  explicitly, so this only affects local machines. Adding `.npmrc` was out of
  this slice's file ownership — recommended follow-up.
- The asset-drift step assumes esbuild output is deterministic for the locked
  version (true in practice). If it ever false-fails, the fix is to rebuild
  and commit `assets/`, not to delete the step.

### Exact owner copy steps (one time, ~2 minutes)

VS Code route (recommended, keeps everything in one commit):

1. Pull latest `main` in VS Code so `docs/ci-workflow.yml` is current.
2. In the Explorer, create folder `.github`, inside it folder `workflows`.
3. Copy `docs/ci-workflow.yml` into `.github/workflows/` and rename the copy
   to `ci.yml`. (Keep the `docs/` original — tests read it.)
4. Commit with message `ci: enable GitHub Actions test workflow` and push.
5. GitHub → repo → **Actions** tab: a "CI" run should start on that push.
   Green = build + 879 tests + asset-drift check all passed on a clean
   runner. First run also proves Chrome exists on the runner image; if the
   "Resolve Chrome" step fails, the log says so explicitly (by design).
6. Optional but recommended: Settings → Branches → protect `main` → require
   the "Build assets and run tests" check before merging.

GitHub web route: repo → **Add file → Create new file** → type
`.github/workflows/ci.yml` as the filename (slashes create the folders) →
paste the full contents of `docs/ci-workflow.yml` → Commit. Same Actions-tab
verification as step 5.

---

## 2. Homepage performance — measured baseline

Method: file sizes on disk at r73 + Node `zlib` gzip level 9 / brotli
default. Cloudflare serves brotli/gzip for text assets, so the compressed
columns are the realistic wire sizes; raw is parse cost. **Lighthouse was
checked and is genuinely unavailable in this environment**
(`which lighthouse` → not found; `npx --no-install lighthouse` → package not
installed; no Chrome/Chromium on PATH either), so **no LCP/INP/CLS/Lighthouse
score is claimed anywhere here**. Targets LCP ≤ 2.5 s, INP ≤ 200 ms,
CLS ≤ 0.1, Lighthouse 90+/95+ remain targets to verify with a real run
(owner/coordinator with Chrome + Lighthouse, or PageSpeed Insights on the
live URL) after any optimisation lands.

### 2.1 What the homepage loads upfront

From `index.html` `<link>`/`<script>` tags: 3 stylesheets (async
`media="print"` + `onload` swap, plus `<noscript>` copies), 8 first-party
deferred scripts, Supabase JS from jsDelivr CDN (SRI-pinned, size not
measured here — third-party), Google Fonts CSS (async, `display=optional`),
`/config.js`. Tool modules (analytics/crm/ocr/outreach/social/team/
workflows/data-mgmt/turnstile) are **lazy** — referenced from `script.js` /
`credits.js` and loaded on demand. `nav-auth.min.js` is **not** on the
homepage (secondary pages only).

| Asset | Raw B | Gzip B | Brotli B | Loading |
|---|---:|---:|---:|---|
| `dist/index.html` (staged) | 248,915 | 55,564 | 44,464 | document |
| `assets/bundle.min.css` | 544,921 | 110,459 | 86,127 | async swap, fetchpriority high |
| `assets/chat-flagship.min.css` | 94,863 | 16,717 | 14,410 | async swap, low |
| `assets/flagship-anim.min.css` | 43,584 | 9,060 | 7,893 | async swap, low |
| `assets/js/script.min.js` | 218,375 | 56,604 | 46,055 | defer |
| `assets/js/credits.min.js` | 197,417 | 59,898 | 50,269 | defer |
| `assets/js/content.min.js` | 26,677 | 8,761 | 7,563 | defer |
| `assets/js/support.min.js` | 21,447 | 7,618 | 6,651 | defer |
| `assets/js/premium.min.js` | 9,574 | 3,658 | 3,119 | defer |
| `assets/js/studio-truth.min.js` | 7,261 | 2,465 | 2,036 | defer |
| `assets/js/flagship-anim.min.js` | 4,599 | 1,736 | 1,512 | defer, low |
| `assets/js/boost.min.js` | 512 | 383 | 285 | defer |
| **First-party upfront total** | **1,418,145** | **332,923** | **270,384** | excl. CDN/fonts/config/icons |

Lazy tool JS (not upfront): 284,981 B raw / 89,981 B gzip across 9 modules —
this part of the architecture is already right.
Secondary-page extra: `nav-auth.min.js` 16,259 B / 5,366 B gzip.
Inline in source `index.html` (347,534 B): ~16.6 KB inline CSS, ~1.5 KB
inline JS, ~7.1 KB JSON-LD. Staging compaction already cuts the document to
248,915 B raw.

Animation/paint load (source counts): 109 `@keyframes` across the six CSS
sources (styles 63, flagship-anim 22, premium 17, flagship 4, chat-flagship
2, icons 1); 170 `animation:` declarations; **134 `backdrop-filter`
declarations** (styles 77, flagship 31, premium 21, chat-flagship 4,
flagship-anim 1) — backdrop blur is the classic INP/scroll-jank cost on
mid-range Android, and it is also why the mobile card treatment was already
flattened in an earlier round. Caching is already correct: `_headers` sets
`Cache-Control: public, max-age=31536000, immutable` for `/assets/js/*` and
`/assets/*.min.css`, with `?v=r73-20261226` cache-busting rewritten by the
build. Repeat visits therefore pay ~zero for CSS/JS; **first visit and
post-release visits are the whole problem**.

### 2.2 Highest-impact safe optimisations (coordinator-applied, expected savings)

No build-assets dedupe was applied in this slice: exact-duplicate CSS rules
across the bundle sources measure only **37 rules / 1,882 B unminified**
(~0.3% of bundle sources) — not worth cascade risk. The wins are structural:

1. **Split `bundle.min.css` by page need (biggest CSS win).** The bundle
   concatenates styles+premium+icons+flagship (696,137 B of sources) and
   every page pays all of it: 110,459 B gzip. `icons.css` alone is 97,870 B
   raw / 26,535 B gzip as a source. Extracting icons + flagship into
   homepage/tool-only sheets, or tree-shaking unused selectors per page
   (needs a coverage pass in Chrome — PurgeCSS-style with a safelist for
   JS-toggled classes), is realistically worth **30–60 KB gzip** on
   secondary pages and some on the homepage. Risk: medium (dynamic classes);
   must be screenshot-verified per page. Do not hand-delete selectors.
2. **Defer `credits.min.js` heavy init / split chat from wallet.**
   `credits.js` (59,898 B gzip) + `script.js` (56,604 B gzip) are 35% of
   upfront gzip. Chat already lazy-inits heavy parts via
   `requestIdleCallback` (`ensureHeavyChatInit`), but the full parse cost is
   paid upfront on every page. Splitting chat UI out of `credits.js` and
   loading it on first chat open / idle could move an estimated
   **25–40 KB gzip** off the critical path. Risk: medium-high (shared
   state); needs the chat test matrix re-run. Estimate only — measure the
   split before claiming.
3. **Load `support.min.js` + `content.min.js` on idle/interaction.**
   Together 16,379 B gzip. Support widget and content helpers are not needed
   for first paint; `requestIdleCallback` + first-scroll/click loaders would
   cut upfront gzip to ~316 KB with near-zero behaviour change if the
   support launcher renders a static placeholder. Risk: low-medium.
4. **Preload the two big scripts / preconnect already done.** Fonts and
   jsDelivr are preconnected; CSS is async-swapped with an inline critical
   block (`critical.css` source 16,880 B exists). Adding
   `<link rel="preload" as="script">` for script/credits only helps if the
   parser reaches them late — measure with a real waterfall before adding.
5. **Backdrop-filter budget for INP.** 134 declarations; cap simultaneous
   blurred surfaces on mobile (already partially done), prefer
   `transform`/`opacity` animations (compositor-only) over
   width/height/box-shadow keyframes. No byte saving; this is the INP lever.
   Verify on a real mid-range phone — desktop Chrome will not show it.
6. **Supabase CDN script** is deferred + SRI-pinned but still third-party
   parse cost on every page; self-hosting it under `/assets/js/` would put
   it behind the immutable cache + brotli and remove a DNS/TLS hop. Check
   licence/size first; not measured in this slice.

Realistic combined first-visit target if 1+3 land: upfront gzip
332,923 B → roughly **250–285 KB** (estimate, to be re-measured after).
That is the change most likely to move LCP on slow connections; INP depends
on item 5 + main-thread parse of script/credits, CLS on the async-CSS swap
already mitigated by inline critical CSS — all three need a real
Lighthouse/field measurement, none is claimed here.

---

## 3. Web-search economics (proposal only — nothing applied)

Revenue value of one credit = plan price ÷ monthly credits. The +2 surcharge
is charged **per grounded query** (`searchCount × addOns.search`,
`worker.js` settle path); the daily quota counts search **requests**
(atomic claim), and one request can run multiple queries (reserve assumes
3). Quota maths below therefore assumes 1 query/request — multi-query
requests burn surcharge credits faster but also pay more surcharge.

| Plan | $/1,000cr (monthly) | $/1,000cr (annual-equiv) | +2cr value $ (mo / annual) | +5cr value $ (mo) |
|---|---:|---:|---:|---:|
| Lite | 5.0000 | 4.0000 | n/a — search locked | n/a |
| Pro | 4.2857 | 3.4286 | 0.00857 / 0.00686 | 0.02143 |
| Max | 3.8667 | 3.0889 | 0.00773 / 0.00618 | 0.01933 |
| Ultra | 3.2667 | 2.6111 | 0.00653 / 0.00522 | 0.01633 |

Provider cost reference (estimate, from `worker.js` price table): Gemini
grounding **$0.014/query** after free allowance (legacy 2.5 rate $0.035).
Break-even on the surcharge alone needs revenue/query ≥ $0.014:

- **At +2, the surcharge alone is below grounding list cost on every plan**
  ($0.0065–$0.0086 vs $0.014; annual-equiv worse, $0.0052–$0.0069). The gap
  is partly covered by the token charge on the grounded reply itself
  (prompt+completion+thinking tokens at the engine multiplier; reserve
  assumes 2,000 grounding tokens/query), but that token revenue also has to
  cover the model's token COGS — it is not pure search margin. Whether
  grounding tokens appear in provider-measured usage (and are thus actually
  billed) is **unverified**; do not count it until a funded live search is
  reconciled in the finance ledger.
- **At +5 (proposal), surcharge value $0.0163–$0.0214/query** clears the
  $0.014 list price on monthly billing for all three plans, and on
  annual-equiv for Pro ($0.01714) and Max ($0.01544) but **not** Ultra
  annual ($0.01306 < $0.014). +5 is roughly break-even-to-thin, not fat.

Quota ceiling exposure (1 query/request, 30-day month; 31-day in brackets):

| Plan | Max searches/mo | Surcharge cr @+2 | Share of allowance | Surcharge cr @+5 | Grounding cost @ $0.014 |
|---|---:|---:|---:|---:|---:|
| Pro 15/day | 450 [465] | 900 [930] | 25.7% [26.6%] | 2,250 (64.3%) | $6.30 |
| Max 50/day | 1,500 [1,550] | 3,000 [3,100] | 40.0% [41.3%] | 7,500 (100%) | $21.00 |
| Ultra 150/day | 4,500 [4,650] | 9,000 [9,300] | 60.0% [62.0%] | 22,500 (150%) | $63.00 |

Read: at +2 a maxed-out Ultra search user consumes 60% of their allowance in
surcharges while grounding alone costs $63 against $49 revenue — the credit
allowance (15,000cr) is what actually caps the loss, because token charges
for those 4,500 grounded replies would exhaust the wallet long before the
quota does. At +5 the surcharge alone exceeds the whole allowance at
Max/Ultra ceilings, i.e. the quota becomes unreachable — effectively a quota
cut disguised as a price change.

**Recommendation (owner decision, not applied):** keep +2 until (a) provider
funding is live and (b) one month of finance-ledger data shows actual
grounding cost per settled search vs surcharge+token revenue. If a change is
then wanted, +3 or +4 with the daily quotas re-stated honestly is more
defensible than +5, which silently makes the advertised 50/150-per-day
quotas unreachable within the credit allowance. Any change must update
`platform-config.mjs` (single source), pricing/support copy and Polar
descriptions together.

---

## 4. Ultra sustainability maths (estimates only)

| Plan | $/mo | Credits | Seats | Revenue/seat/mo | Annual-equiv rev/seat/mo | $/1,000cr |
|---|---:|---:|---:|---:|---:|---:|
| Lite | 5 | 1,000 | 5 | $1.000 | $0.800 | 5.0000 |
| Pro | 15 | 3,500 | 15 | $1.000 | $0.800 | 4.2857 |
| Max | 29 | 7,500 | 50 | $0.580 | $0.463 | 3.8667 |
| Ultra | 49 | 15,000 | 250 | **$0.196** | **$0.157** | **3.2667** |

- Ultra is the cheapest credit ($3.27/1,000, 35% below Lite) **and** the
  cheapest seat ($0.196/seat/mo, ~5× below Lite/Pro). Seats do not each get
  15,000 credits — the wallet is shared — so the seat number is a
  collaboration cap, not a COGS multiplier; the risk is 250 seats burning
  one wallet faster and generating support/usage breadth, not 250× cost.
- Full burn: 15,000cr at Jevexa Expert 8.0× = **1,875,000 tokens**
  (15,000 ÷ 8 × 1,000); at Fast 1.0× the same wallet is 15,000,000 tokens.
  Which engine a heavy user picks swings token volume 8× for identical
  revenue — the multiplier is the margin protection, provided the 8×
  engine's provider cost/token is < 8× Fast's.
- COGS budget (direct provider cost only, before Polar fees/hosting/support):

| Plan | 60% gross margin → COGS ≤ | 40% gross margin → COGS ≤ | Annual-equiv 60% / 40% |
|---|---:|---:|---:|
| Lite $5 | $2.00 | $3.00 | $1.60 / $2.40 |
| Pro $15 | $6.00 | $9.00 | $4.80 / $7.20 |
| Max $29 | $11.60 | $17.40 | $9.27 / $13.90 |
| Ultra $49 | **$19.60** | **$29.40** | **$15.67 / $23.50** |

  Ultra at 60% margin allows $19.60 COGS for 15,000cr = **$1.3067 per
  1,000 credits** (annual-equiv $1.0444). Sanity check against the price
  table estimates: 1.875M Ultra-engine tokens at a blended $0.30 in /
  $2.50 out per 1M (Gemini flash-lite estimate, assume 70/30 in/out →
  ~$0.96/1M blended) ≈ **$1.80** — comfortably inside budget. The budget
  breaks not on ordinary chat but on (a) search grounding at quota ceiling
  ($63/mo list, §3 — capped in practice by wallet exhaustion), (b) image
  generation, whose unit cost is explicitly unpriced in the ledger
  (`pricing: null` = unknown, reconciliation-required), and (c) retries/
  fallbacks paying multiple providers for one settled reply. Those three,
  not seat count, are what the finance ledger must prove out post-funding.
- Verdict: Ultra is sustainable on paper at both margin targets for
  chat-shaped usage; it is **not yet proven** sustainable for
  search/image-heavy usage, and cannot be until funded provider invoices
  reconcile against the ledger. No price/credit/seat change is recommended
  on arithmetic alone.

---

## 5. Provider outage / funding-exhaustion failure modes (code evidence)

Read-only review of `worker.js`. Summary: the design is consistently
**release-don't-charge** — a failed run returns the reservation, and the user
message says so. Degraded success is disclosed, not hidden.

- **Cascade + circuit breaker**: chat tries Gemini → Groq → OpenRouter
  (order varies by tier/attachments; web search forces Gemini primary).
  A provider failing consecutively is skipped by an in-isolate circuit
  breaker, failing open if all are open (`runProviderCascade`, ~line 6030).
  Per-provider model fallbacks exist (e.g. Gemini primary → flash-lite,
  Groq 120b → 20b) with a shared retry budget; exhausting it returns
  "Provider retry budget exhausted for this request. Reserved credits were
  released."
- **Funding exhausted / quota**: provider 429 is classified
  `isRateLimit`/`zeroQuota` (`limit: 0` detection for image quota). User
  sees "AI is busy right now. Reserved credits were released; please try
  again shortly." (429) or, for images, "Image generation has no available
  quota. Reserved credits were released. Text chat is still available."
  Auth/config failure (bad/exhausted key presenting as auth error) →
  "AI service configuration needs attention. Reserved credits were
  released." (502). None of these leak provider names or billing detail to
  the user; provider identity stays in logs/ledger.
- **All providers down**: "Chatbot is temporarily unavailable. Reserved
  credits were released." (502), reservation released via
  `releaseReservationSafe`, search claim released, attempt events emitted
  with `creditsCharged: 0`. If the release itself cannot be confirmed, the
  message honestly switches to "…its credit reservation is being held for
  safe reconciliation" instead of falsely promising a refund.
- **Timeout/network (unconfirmed outcome)**: deliberately different —
  reservation is **held**, user told "The AI request timed out and its
  outcome could not be confirmed. The reservation remains held; do not retry
  with a new request ID." (504; network variant 502). This prevents
  double-charge on retry; the hold is for reconciliation/sweeper, not a
  silent charge. This is the one path where credits are temporarily
  unavailable after a failure — correct behaviour, but support copy should
  know it exists.
- **Degraded success**: if fallback answers without grounding, no search
  surcharge is charged, the daily search claim is released, and the reply
  carries "Live Web Search was unavailable for this reply, so the answer may
  be outdated; no search fee was charged." Reduced reasoning and free-tier
  OpenRouter fallback are similarly disclosed in `capabilityNotice`.
- **Feature quotas (OCR/Social/Analytics/Workflow)**: claim-then-release —
  `releaseFeatureQuotaClaim` calls the migration-#29 RPC
  `jevexa_feature_quota_release` on failure (currently wired for OCR;
  best-effort until #29 is applied, claim ages out of the 5-minute counting
  window meanwhile). See `docs/ultramax-migration29-owner-steps.md`.
- **Gap to watch (not fixed here, out of file ownership)**: funding
  exhaustion has no owner alert in the request path itself — it surfaces as
  user-facing 429/502s plus ledger/log events. The margin alert in
  `provider-accounting` (cost > 40% of binding credit revenue) and Polar
  alert queue exist, but a "provider balance low / zeroQuota seen" owner
  notification would catch January top-up lapses before users do.
  Recommended follow-up, needs worker ownership.

---

## 6. Files changed by this slice

- `docs/ci-workflow.yml` — hardened (table in §1); still owner-copy to
  `.github/workflows/ci.yml`.
- `package.json` — `engines.node >=22.19.0` only.
- `.gitignore` — ignore build-assets temp entry files (crash leftovers).
- `docs/ultramax-ci-perf-economics.md` — this file.
- `docs/ultramax-migration29-owner-steps.md` — migration #29 review + owner
  checklist.
- `tests/ultramax-ci-perf.test.mjs` — assertions for CI contents + engines.
- `scripts/build-assets.mjs` — **unchanged**: measured duplicate CSS is
  1,882 B; no safe dedupe worth the cascade risk (§2.2).
