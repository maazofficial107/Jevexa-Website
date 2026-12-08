# JEVEXA (`jevexaai.com`) Permanent Migration, Audit & Verification Summary

- **Updated:** 2026-12-09
- **Primary Permanent Domain:** `https://jevexaai.com` (`www.jevexaai.com` aliased to apex via Worker `301` redirect)
- **Official Support & Billing Email:** `support@jevexaai.com` (Cloudflare Email Routing -> `support.jevexaai@gmail.com`)
- **Repository:** `Jevexa-Website` (`fix/jevexa-audit-fixes-2026-12-08`)
- **Cloudflare Worker Deployment:** `https://jevexa-website.maazofficial107.workers.dev` (Version ID: `deafe91a-6ff7-4274-80a4-8bd124cab990`)

---

## 1. Permanent Domain Migration (`jevexa.net` → `jevexaai.com`)

- **Codebase & Assets (`f86adf9` + follow-up cleanup):**
  - Replaced all active domain references across HTML pages (`index.html`, `pricing.html`, `about.html`, `security.html`, `contact.html`, `checkout.html`, `admin.html`, `404.html`, `privacy-policy.html`, `terms.html`, `refund-policy.html`, `service-delivery-policy.html`, `blog.html`, and `blog/*.html`), JS controllers (`script.js`, `outreach.js`, `social.js`, `support.js`, `studio-truth.mjs`, and minified bundles in `assets/js/`), `worker.js`, SEO files (`sitemap.xml`, `robots.txt`), and docs (`SAAS_SETUP_AND_RELEASE.md`, `SAFEPAY_SANDBOX_SETUP.md`, `TEST_SUMMARY.md`).
  - Updated canonical links, OpenGraph (`og:url`, `og:image`), Twitter cards, JSON-LD `Organization` / `WebSite` / `SoftwareApplication` schemas, and `sitemap.xml` `<loc>` entries exclusively to `https://jevexaai.com`.
  - Updated Worker canonical redirect logic (`buildCanonicalHttpsRedirect` in `worker.js`) and frontend auth redirect logic (`getCanonicalAuthRedirectUrl` in `script.js`, `window.__JEVEXA_IS_HOSTED` in `index.html`) to use `jevexaai.com` and `www.jevexaai.com` only; retired `jevexa.net` from Worker routing (handled externally via Cloudflare `301` Bulk Redirect).
  - Added a regression test in `tests/codebase-integrity.test.mjs` asserting zero `jevexa.net` or legacy `@jevexa.*` email regressions across HTML, JS, CSS, SEO, and Worker config files.

---

## 2. Support Email Standardization (`support@jevexaai.com`)

- Standardized all customer-facing support, billing, cancellation, refund, legal, footer, checkout, contact, and Support AI references to **`support@jevexaai.com`** (`mailto:support@jevexaai.com`).
- Removed stale/legacy `hello@jevexa.net`, `billing@jevexa.net`, and `hello@jevexa.ai` references across HTML, JS, Worker prompts, and `TEST_SUMMARY.md`.
- Updated `handleSupportTicket` in `worker.js` to honor `env.CONTACT_TO_EMAIL` consistently with `handleContact` (falling back to the owner notification address when `CONTACT_TO_EMAIL` is unset).
- Retained isolated synthetic test fixtures (e.g. `@example.com` / `@partner.io`) only inside unit/integration test suites and sample CSV demo presets.

---

## 3. Cloudflare, Supabase, Auth, CORS/CSP & Safepay Audit

- **Supabase Auth & `/config.js`:**
  - Verified `/config.js` serves only the production `SUPABASE_URL` (`https://byopcuspgnhwsrmsxqvm.supabase.co`) and publishable `SUPABASE_ANON_KEY`, keeping `SUPABASE_SERVICE_ROLE_KEY` server-only.
  - Verified `getCanonicalAuthRedirectUrl()` in `script.js` returns `https://jevexaai.com` for `jevexaai.com` and `www.jevexaai.com` across `signInWithOAuth` (Google/GitHub), `signUp` (`emailRedirectTo`), and `resetPasswordForEmail` (`redirectTo`), matching Supabase Auth `Site URL` (`https://jevexaai.com`) and `Redirect URLs` (`https://jevexaai.com/`, `https://jevexaai.com/**`, `https://www.jevexaai.com/**`).
- **Cloudflare Worker, CORS & CSP:**
  - Verified `wrangler.jsonc` (`run_worker_first: true`), `JSON_HEADERS` / `SSE_HEADERS` CORS preflight (`OPTIONS` -> `204`, `Access-Control-Allow-Origin: *`), and CSP in `worker.js` / `_headers` allow Supabase (`https://*.supabase.co`, `wss://*.supabase.co`), Cloudflare Turnstile, Safepay (`https://api.getsafepay.com`, `https://sandbox.api.getsafepay.com`), and PayFast origins cleanly.
- **Safepay & Checkout:**
  - Confirmed `/api/billing/checkout`, `/api/safepay/webhook`, and `/api/billing/status` remain intact in `worker.js`, with `createSafepayCheckout` normalizing `www.jevexaai.com` callback origins to `https://jevexaai.com` and paid checkout remaining honestly paused (`paymentsPaused: true`) until live gateway credentials are activated.

---

## 4. Core Audit Fixes Summary (Fixes 1–11)

- **Single Source of Truth (`studio-truth.mjs`):** Canonical pricing (`Free $0 / 100 welcome credits`, `Lite $5/mo`, `Pro $15/mo`, `Max $29/mo`, `Ultra $49/mo`), zero overall daily spend cap, per-feature quotas (`Live Web Search`: 15/50/150 per day), and 6 guest-accessible vs. 4 free sign-in required tools.
- **Tool Accuracy (`ocr.js`, `social.js`, `analytics.js`, `data-mgmt.js`, `worker.js`):** Zero fabricated subtotal/tax in OCR + arithmetic mismatch flagging; strict fact preservation in Content & Social; loss-aware KPI formulas in Business Analytics; `+92 3xx xxxxxxx` mobile formatting, `DD/MM/YYYY` date normalization, and explicit anomaly reasons in Data Management.
- **UX, SEO & Form Integrity (`index.html`, `blog.html`, `blog/*.html`, `script.js`, `styles.css`, `worker.js`):** 8-character password minimum, `returnToStudio()` title/meta reset, `/blog` guides + `sitemap.xml`, `404.html` handling, mobile/tablet nav drawer reliability, and honest `/api/newsletter` persistence error handling.

---

## 5. Quick Workspace Launcher UI Fix (`01`–`10` Cards & Filter Tabs)

- **Root Cause Diagnosed on Live `https://jevexaai.com`:**
  - `.tools-launcher-grid-compact` switched `#toolsLauncherGrid` to a 3-column grid (`~213px` card width inside `.hero-content`), while `.tool-launcher-card` still inherited `flex-direction: row`, `padding: 16px 22px`, `gap: 16px`, and `overflow: hidden` from the earlier full-width 1-column stack.
  - Because `.tool-card-top` (`01` badge + `TRY FREE — NO SIGN-IN` / `FREE SIGN-IN REQUIRED` pill with `white-space: nowrap; flex-shrink: 0;`) occupied `200px+` horizontally, `.tool-card-content` (holding `<h3 class="tool-card-title">`) was pushed past the card's right edge (`titleW: 0`) and clipped completely by `overflow: hidden`.
  - Additionally, `.tool-card-icon`, `.tool-card-desc`, and `.tool-card-footer` had been omitted from `#toolsLauncherGrid` in `index.html`, `.tool-launcher-card.tool-live { order: -1; }` reordered `08` before `06`/`07`, and the `Guest Open (6)` tab (`data-tool-filter="live"`) in `script.js` checked `card.dataset.status === 'live'` (which matched all 10 cards instead of the 6 `data-guest-access="true"` cards).
- **Fixes Applied:**
  - **`index.html`:** Restored `.tool-card-icon`, concise `.tool-card-desc` summaries, and `.tool-card-footer` action cues (`Open Tool` / `Sign in free`) across all 10 Quick Workspace Launcher cards (`01`–`10`).
  - **`styles.css` (and rebuilt `assets/bundle.min.css`):** Scoped `.tools-launcher-grid-compact` to a balanced 2-column desktop/tablet layout (`1` column at `<=640px`), set `.tools-launcher-grid-compact .tool-launcher-card` to `flex-direction: column; align-items: stretch; justify-content: space-between; order: 0;` with crisp spacing/typography and wrapped `.pricing-catalog-item strong` labels cleanly (`flex-wrap: wrap`).
  - **`script.js` (and rebuilt `assets/js/script.min.js`):** Updated `.launcher-tab` filtering so `Guest Open (6)` filters strictly by `data-guest-access="true"` (`01, 02, 03, 04, 05, 08`) while `All (10)` shows all 10 cards.
  - **`tests/audit-2026-12-08.test.mjs` (`Test L`):** Added automated headless browser E2E checks verifying unclipped visibility of badge, title, description, and CTA on every card (`01`–`10`) across Desktop (`1440x900`) and Mobile (`390x844`), sequential `01`–`10` ordering, and `Guest Open (6)` filtering.

---

## 6. Flagship Luxury AI Studio Visual & Motion Upgrade (`jevexaai.com`)

- **Custom Bespoke SVG "J / Neural Prism" Brand Emblem:**
  - Replaced the generic square robot icon across navbar and footer on `index.html` and all 14 public/blog subpages with a custom geometric hexagonal neural prism + sculptural `J` vector emblem (`class="jevexa-brand-mark"`), paired with tracked `JEVEXA` / `AI STUDIO` wordmark typography.
  - Added GPU-composited rotating conic aurora rim (`jevexaRimSpin`), subtle neural node pulse (`emblem-node`), and diagonal hover sheen while maintaining compact `63px` navbar height and zero CLS.
  - Updated `assets/logo.svg`, `assets/favicon.svg`, and `site.webmanifest` to match the flagship emblem.
- **Flagship Hero & Multi-Layered AI Studio Stage:**
  - Upgraded the above-the-fold hero with an animated GPU dot/grid mesh (`.hero-grid-lines`), volumetric aurora mesh backdrop (`.hero-ambient-aurora`), shimmering eyebrow pill, and dual flagship CTAs (`Launch Free Workspace`, `Explore Live Tools`).
  - Elevated `.hero-visual` into a multi-layered glassmorphic stage with a circular obsidian stage backdrop (`.hero-stage-backdrop`), rotating telemetry ring (`.orb-telemetry`), crystalline core facet grid (`.sphere-prism-grid`), floating obsidian capability cards (`.hero-orbit-card`), and live telemetry bar (`.hero-stage-telemetry`).
- **Obsidian Frosted Glass Quick Workspace Launcher (`01`–`10`):**
  - Upgraded `.tools-launcher-grid-compact .tool-launcher-card` to frosted obsidian glass with hairline borders, top specular highlights, interactive cursor spotlight tracking (`--mouse-x`, `--mouse-y` in `premium.js`), distinct emerald/cyan vs. warm amber/violet frosted lock hierarchy, icon glow, arrow translation, and tactile active press state.
- **Site-Wide Luxury Polish, Scroll Choreography & CSP Hygiene:**
  - Applied unified obsidian-and-aurora glass surfaces across navbar (`backdrop-filter: blur(18px)`), features, steps, pricing, showcase, FAQ, contact, and footer.
  - Added fail-open `IntersectionObserver` scroll-reveal choreography in `premium.js` plus full `@media (prefers-reduced-motion: reduce)` pause rules in `premium.css`.
  - Fixed a session-revalidation race condition in `syncAuthNavigation` (`script.js`) so background session checks no longer close an open mobile drawer when auth state hasn't changed.
  - Added `https://static.cloudflareinsights.com` (`script-src`) and `https://cloudflareinsights.com` (`connect-src`) to CSP in `worker.js` and `_headers` so Cloudflare's automatic Web Analytics beacon runs with zero console errors.

---

## 7. Floating Support Button Placement & 10-Card Flagship Animations (`5858002`)

- **Floating Support Button & Scroll-to-Top Separation (`styles.css`, `premium.css`):**
  - Consolidated and compacted `#jevexaSupportBtn` into a sleek `40px`-high pill (`padding: 0 14px; font-size: 12.5px; right: max(18px, env(safe-area-inset-right)); bottom: max(18px, env(safe-area-inset-bottom)); z-index: 9980`) on desktop/tablet and a `42x42` circular icon button (`right: max(14px, env(safe-area-inset-right)); bottom: max(14px, env(safe-area-inset-bottom))`) at `<=480px`.
  - Aligned `#backToTop` (`width: 40px; height: 40px; border-radius: 12px; z-index: 9990`, `42x42` on `<=480px`) directly above `#jevexaSupportBtn` with a `12px` vertical clearance (`bottom: calc(max(18px, env(safe-area-inset-bottom)) + 52px)` on desktop/tablet, `+ 54px` on `<=480px`) and `pointer-events: none` while hidden.
  - Added short-height desktop stage sizing (`@media (min-width: 1025px) and (max-height: 760px)`) and `.footer` bottom padding (`56px`) so `.hero-stage-telemetry` (`100 Free Credits`) and footer social links stay well clear of `#backToTop` and `#jevexaSupportBtn` across all viewports.
- **Flagship Motion on All 10 Quick Workspace Launcher Cards (`01`–`10`) (`index.html`, `premium.css`, `premium.js`):**
  - Added staggered entrance (`@keyframes toolCardEntrance`, `--card-enter-delay: calc(var(--card-idx) * 48ms)`, `animation-fill-mode: backwards`) and phase-offset GPU-composited continuous animations (`--card-phase: calc(var(--card-idx) * -0.52s)`) across all 10 cards: `toolCardBorderShimmer` (`::after` masked `1px` gradient rim), `toolCardIconFloat` (`.tool-card-icon`), and `toolCardBeaconPulse` (`.tool-status-badge::before`).
  - Upgraded `:hover` and `:focus-visible` states with crisp `translate3d(0, -4px, 0)` lift, `--mouse-x` / `--mouse-y` pointer spotlight glow (`premium.js`), icon lift/tilt/glow, and horizontal arrow shift (`translate3d(4px, 0, 0)`) on both `Open Tool →` and `Sign in free →` CTAs (`index.html`), while preserving `All (10)` / `Guest Open (6)` filtering and disabling all continuous/hover motion under `@media (prefers-reduced-motion: reduce)` and `html.jevexa-reduce-motion`.
  - Added `Test N` in `tests/audit-2026-12-08.test.mjs` covering Support/Back-to-Top/Hero Telemetry non-overlap across `1440x900`, `1280x720`, `1280x620`, `768x1024`, and `390x844`, `#supportModal` click trigger, staggered `--card-phase` offsets across `01`–`10`, and reduced-motion compliance.

---

## 7b. Above-the-Fold "10 AI Tools" Visibility & 10-Card Continuous Motion Polish

- **Flagship Hero Eyebrow & Launcher Header (`index.html`, `styles.css`, `premium.css`):**
  - Updated `.hero-badge` to display **`10 AI Tools • 6 Guest Open + 4 Free Sign-In`** with distinct typographic contrast (`.hero-badge-total` + `.hero-badge-split`) and responsive flex wrapping without crowding or clipping (`top <= 115px` preserved).
  - Updated `.launcher-live-pill` in `#toolsLauncherHub` to **`10 AI TOOLS • 6 GUEST OPEN + 4 FREE SIGN-IN`**, keeping `All (10)` and `Guest Open (6)` (`data-guest-access="true"`) filter tabs intact.
- **10-Card Continuous & Interactive GPU Motion (`index.html`, `premium.css`, `premium.js`):**
  - Added continuous staggered card float (`@keyframes toolCardFloat` animating `translate: 0 0` ↔ `0 -2px` phase-offset via `--card-phase`, keeping `transform` free for `toolCardEntrance` and hover/focus `translate3d(0, -4px, 0)` lift without text blur) and diagonal sheen sweeps (`@keyframes toolCardSheenSweep` on `.tool-card-sheen`, `transform` + `opacity` only) across all 10 cards (`01`–`10`).
  - Preserved `toolCardBorderShimmer`, `toolCardIconFloat`, `toolCardBeaconPulse`, `--mouse-x`/`--mouse-y` pointer spotlight tracking (`premium.js` with scroll rect invalidation), and zero-reflow `translate3d(5px, 0, 0)` CTA arrow glide on `Open Tool →` / `Sign in free →`, all disabled cleanly under `@media (prefers-reduced-motion: reduce)` and `html.jevexa-reduce-motion`.
  - Updated `tests/worker.test.mjs` and `tests/audit-2026-12-08.test.mjs` (`Test N`) to assert the updated `10 AI Tools` hero/launcher copy, `toolCardFloat` + `toolCardSheenSweep` across all 10 cards, and reduced-motion compliance.

---

## 7c. "Scroll to explore" Hero Spacing & Reduced-Motion Fix

- **Root Cause:** `.scroll-indicator` was `position: absolute; bottom: 30px; left: 50%; transform: translateX(-50%);` inside `.hero` (`padding-bottom: 52px` on desktop, `44px` on `<=1024px`), causing its `~73px` box to overlap the right-most `Unified Credit Wallet` stat card on desktop (`1440x900`, `1280x720`) and crowd `.hero-stage-telemetry` on smaller viewports.
- **Fixes Applied (`styles.css`, `premium.css`, `assets/bundle.min.css`):**
  - Switched `.scroll-indicator` to normal document flow (`position: relative; width: fit-content; margin: 44px auto 0; clear: both;`) and updated `@keyframes scrollBounce` to vertical-only `translate3d(0, 6px, 0)`.
  - Upgraded desktop `@media (min-width: 1025px)` `.hero` to a 2-column CSS Grid (`minmax(0, 1.25fr) minmax(0, 0.85fr)`, `column-gap: 40px; row-gap: 0;`) with `.scroll-indicator` spanning `grid-column: 1 / -1; justify-self: center; margin: 52px auto 0;` (`52px` clearance below `.hero-stats` / `Unified Credit Wallet` and `52px` bottom padding above `#features`), and preserved `row-gap: 0` in `@media (max-width: 1180px)` (`column-gap: 28px`).
  - Added clean flow spacing (`margin: 24px auto 0; align-self: center;` + `.hero { padding-bottom: 48px; }`) for `@media (max-width: 1024px)` tablet/mobile layouts.
  - Disabled `.scroll-indicator` (`scrollBounce`) and `.scroll-indicator .wheel` (`wheelScroll`) animations under `@media (prefers-reduced-motion: reduce)` (`styles.css`, `premium.css`) and `html.jevexa-reduce-motion` (`premium.css`).
- **Regression Test (`tests/audit-2026-12-08.test.mjs`, `Test O`):** Verifies zero overlap and `>= 32px` clearance below `Unified Credit Wallet` and above `#features` across `1440x900`, `1280x720`, `768x1024`, and `390x844`, plus reduced-motion compliance.

---

## 8. Automated Tests & Live Verification Matrix

### Automated Checks (Post-Edit)

| Check | Command | Result | Notes |
| --- | --- | --- | --- |
| Asset Bundle & Syntax | `npm run build:assets && npm run check` | **PASS** | `assets/bundle.min.css` (`319.2 KB`), 14 minified JS modules, 15/15 files valid |
| Full Automated Test Suite | `npm test` | **PASS (343/343)** | 0 failures, 0 skipped; includes `Test L` launcher E2E, `Test M` flagship emblem/spotlight, `Test N` Support/Back-to-Top non-overlap & 10-card GPU motion, and `Test O` Scroll-to-explore spacing across viewports |
| Cloudflare Production Deploy | `npm run deploy` | **PASS** | Version ID `deafe91a-6ff7-4274-80a4-8bd124cab990` (`https://jevexa-website.maazofficial107.workers.dev`) |

### Live Verification Checks (Post-Deploy)

| Probe Target | Result | Observed Output |
| --- | --- | --- |
| `https://jevexaai.com/` (Live Headless Browser — `1440x900`, `1280x620`, `390x844`) | **PASS** | `overflowX: false`, `support` compact (`40px` desktop / `42x42` mobile), `overlapTelemetry: false`, `overlapBackTop: false`, `cardsCount: 10`, `shimmerCount: 10`, `iconFloatCount: 10`, `CONSOLE_ERRORS: []` |
| `https://jevexaai.com/assets/bundle.min.css`, `/assets/js/script.min.js`, `/assets/js/premium.min.js` | **PASS (`200`)** | Updated bundles (`324,054` chars CSS, `174,755` chars `script.min.js`, `8,493` chars `premium.min.js`) live on edge |
| `https://jevexaai.com/` & core routes (`/pricing`, `/checkout`, `/contact`, `/about`, `/security`, `/privacy-policy`, `/terms`, `/refund-policy`, `/service-delivery-policy`) | **PASS (`200`)** | Canonical `https://jevexaai.com/`, `support@jevexaai.com` present, zero `jevexa.net` references in live HTML |
| `https://jevexaai.com/blog` & 3 `/blog/*` guides | **PASS (`200`)** | All blog routes live |
| `https://jevexaai.com/tools/ai-chatbot`, `/tools/ocr-extractor` | **PASS (`200`)** | SSR tool metadata & workspace shell active |
| `https://jevexaai.com/sitemap.xml`, `/robots.txt`, `/site.webmanifest` | **PASS (`200`)** | `Sitemap: https://jevexaai.com/sitemap.xml` confirmed |
| `https://jevexaai.com/config.js` | **PASS (`200`)** | Production Supabase URL (`byopcuspgnhwsrmsxqvm.supabase.co`), anon key, `paymentsPaused: true` |
| `https://jevexaai.com/api/health` | **PASS (`200`)** | `{"ok":true,"service":"jevexa-worker","database":"ok","pricing":"active","time":"2026-12-08T21:39:05.947Z"}` |
| `https://jevexa-website.maazofficial107.workers.dev/api/health` | **PASS (`200`)** | `{"ok":true,"service":"jevexa-worker","database":"ok","pricing":"active"}` |
| `POST https://jevexaai.com/api/auth/bootstrap` (unauthenticated) | **PASS (`401`)** | Auth gate enforced |
| `POST https://jevexaai.com/api/safepay/webhook` (paused) | **PASS (`503`)** | Safepay webhook route intact and gated while `PAYMENTS_PAUSED` is active |
| `GET https://jevexaai.com/non-existent-audit-route-404` | **PASS (`404`)** | Branded 404 served |
| `https://www.jevexa.net/` & `http://www.jevexa.net/` | **PASS (`301`)** | Redirects `301 Moved Permanently` -> `Location: https://jevexaai.com/` (`server: cloudflare`) |
| `https://jevexa.net/` (apex DNS check) | **DNS GAP (`ENOTFOUND`)** | No A/AAAA record on `jevexa.net` apex; Cloudflare Bulk Redirect requires a proxied DNS record (e.g. `A 192.0.2.1` or `AAAA 100::`) on `@` to fire |
| `https://www.jevexaai.com/` (DNS check) | **DNS GAP (`NXDOMAIN`)** | Worker `301` redirect to `https://jevexaai.com` is ready in `worker.js`, awaiting `www.jevexaai.com` custom domain / proxied DNS record in Cloudflare |

---

## 9. Owner DNS & Configuration Follow-Ups

1. **Cloudflare DNS for `www.jevexaai.com`:** Add `www.jevexaai.com` as a Custom Domain on the `jevexa-website` Worker (or a proxied `CNAME` to `jevexaai.com`) so `https://www.jevexaai.com` resolves and executes the Worker's `301` redirect to `https://jevexaai.com`.
2. **Cloudflare DNS for `jevexa.net` Apex Bulk Redirect:** Ensure `jevexa.net` (`@`) has a proxied placeholder DNS record (`A 192.0.2.1` or `AAAA 100::`) in the `jevexa.net` Cloudflare zone so Cloudflare's `301` Bulk Redirect executes on `https://jevexa.net` as well as `https://www.jevexa.net`.
3. **Resend Sender/Recipient Secrets:** Ensure `CONTACT_FROM_EMAIL` (e.g. `support@jevexaai.com` once domain-verified in Resend) and `CONTACT_TO_EMAIL` (`support@jevexaai.com` or `support.jevexaai@gmail.com`) are configured in Cloudflare Worker Secrets.
4. **Payment Gateway Activation:** Configure verified Safepay/PayFast production secrets before toggling `PAYMENTS_PAUSED="false"`.
