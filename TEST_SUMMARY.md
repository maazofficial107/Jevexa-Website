# JEVEXA (`jevexaai.com`) Permanent Migration, Audit & Verification Summary

- **Updated:** 2026-12-09
- **Primary Permanent Domain:** `https://jevexaai.com` (`www.jevexaai.com` aliased to apex via Worker `301` redirect)
- **Official Support & Billing Email:** `support@jevexaai.com` (Cloudflare Email Routing -> `support.jevexaai@gmail.com`)
- **Repository:** `Jevexa-Website` (`fix/jevexa-audit-fixes-2026-12-08`)
- **Cloudflare Worker Deployment:** `https://jevexa-website.maazofficial107.workers.dev` (Version ID: `219d2abf-b8cf-4a31-b1bb-ff32b7523f15`)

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

## 5. Automated Tests & Live Verification Matrix

### Automated Checks (Post-Edit)

| Check | Command | Result | Notes |
| --- | --- | --- | --- |
| Asset Bundle & Syntax | `npm run build:assets && npm run check` | **PASS** | `assets/bundle.min.css` (`291.0 KB`), 14 minified JS modules, 15/15 files valid |
| Full Automated Test Suite | `npm test` | **PASS (339/339)** | 0 failures, 0 skipped; includes new `jevexaai.com` & `support@jevexaai.com` hygiene regression check |
| Wrangler Dry-Run Build | `npm run build` | **PASS** | `502.46 KiB` total / `107.68 KiB` gzip |
| Cloudflare Production Deploy | `npm run deploy` | **PASS** | Version ID `219d2abf-b8cf-4a31-b1bb-ff32b7523f15` (`https://jevexa-website.maazofficial107.workers.dev`) |

### Live Verification Checks (Post-Deploy)

| Probe Target | Result | Observed Output |
| --- | --- | --- |
| `https://jevexaai.com/` & core routes (`/pricing`, `/checkout`, `/contact`, `/about`, `/security`, `/privacy-policy`, `/terms`, `/refund-policy`, `/service-delivery-policy`) | **PASS (`200`)** | Canonical `https://jevexaai.com/`, `support@jevexaai.com` present, zero `jevexa.net` references in live HTML |
| `https://jevexaai.com/blog` & 3 `/blog/*` guides | **PASS (`200`)** | All blog routes live |
| `https://jevexaai.com/tools/ai-chatbot`, `/tools/ocr-extractor` | **PASS (`200`)** | SSR tool metadata & workspace shell active |
| `https://jevexaai.com/sitemap.xml`, `/robots.txt`, `/site.webmanifest` | **PASS (`200`)** | `Sitemap: https://jevexaai.com/sitemap.xml` confirmed |
| `https://jevexaai.com/config.js` | **PASS (`200`)** | Production Supabase URL (`byopcuspgnhwsrmsxqvm.supabase.co`), anon key, `paymentsPaused: true` |
| `https://jevexaai.com/api/health` | **PASS (`200`)** | `{"ok":true,"service":"jevexa-worker","database":"ok","pricing":"active"}` |
| `https://jevexa-website.maazofficial107.workers.dev/api/health` | **PASS (`200`)** | `{"ok":true,"service":"jevexa-worker","database":"ok","pricing":"active"}` |
| `POST https://jevexaai.com/api/auth/bootstrap` (unauthenticated) | **PASS (`401`)** | Auth gate enforced |
| `POST https://jevexaai.com/api/safepay/webhook` (paused) | **PASS (`503`)** | Safepay webhook route intact and gated while `PAYMENTS_PAUSED` is active |
| `GET https://jevexaai.com/non-existent-audit-route-404` | **PASS (`404`)** | Branded 404 served |
| `https://www.jevexa.net/` & `http://www.jevexa.net/` | **PASS (`301`)** | Redirects `301 Moved Permanently` -> `Location: https://jevexaai.com/` (`server: cloudflare`) |
| `https://jevexa.net/` (apex DNS check) | **DNS GAP (`ENOTFOUND`)** | No A/AAAA record on `jevexa.net` apex; Cloudflare Bulk Redirect requires a proxied DNS record (e.g. `A 192.0.2.1` or `AAAA 100::`) on `@` to fire |
| `https://www.jevexaai.com/` (DNS check) | **DNS GAP (`NXDOMAIN`)** | Worker `301` redirect to `https://jevexaai.com` is ready in `worker.js`, awaiting `www.jevexaai.com` custom domain / proxied DNS record in Cloudflare |

---

## 6. Owner DNS & Configuration Follow-Ups

1. **Cloudflare DNS for `www.jevexaai.com`:** Add `www.jevexaai.com` as a Custom Domain on the `jevexa-website` Worker (or a proxied `CNAME` to `jevexaai.com`) so `https://www.jevexaai.com` resolves and executes the Worker's `301` redirect to `https://jevexaai.com`.
2. **Cloudflare DNS for `jevexa.net` Apex Bulk Redirect:** Ensure `jevexa.net` (`@`) has a proxied placeholder DNS record (`A 192.0.2.1` or `AAAA 100::`) in the `jevexa.net` Cloudflare zone so Cloudflare's `301` Bulk Redirect executes on `https://jevexa.net` as well as `https://www.jevexa.net`.
3. **Resend Sender/Recipient Secrets:** Ensure `CONTACT_FROM_EMAIL` (e.g. `support@jevexaai.com` once domain-verified in Resend) and `CONTACT_TO_EMAIL` (`support@jevexaai.com` or `support.jevexaai@gmail.com`) are configured in Cloudflare Worker Secrets.
4. **Payment Gateway Activation:** Configure verified Safepay/PayFast production secrets before toggling `PAYMENTS_PAUSED="false"`.
