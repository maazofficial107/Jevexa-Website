# Flexa-complete worker/security batch (2026-12-28)

Scope: `worker.js`, `_headers`, `nav-auth.js` only. Prices/credits
unchanged, Polar only, RapidGateway code untouched (410 preserved),
image generation still OFF, admin MFA enforcement still OFF/log-only,
Turnstile unchanged, no migration.

## 1. Overlay deep links — done

`/app`, `/dashboard`, `/account`, `/profile`, `/settings` no longer 404.
The worker serves the app shell at the deep-link URL (canonicalising
case / trailing slash / `.html` via self-mapping aliases; existing
`/support`, `/faq`, `/features`, `/sign-in`, `/chat` redirects intact)
with `X-Robots-Tag: noindex, follow` and no-cache headers (worker +
`_headers`).

Auth handling is client-side by necessity: the session lives in
`localStorage` (Supabase JS), so the worker cannot see sign-in state.
`nav-auth.js` therefore, on those paths:

- signed-in → opens the profile/settings overlay through the shell's
  existing controls (drawer actions / `JEVEXA_SETTINGS.open`), retrying
  while `script.js` restores the session; `/app` and `/dashboard` land
  on the shell home; `/account` opens Profile;
- signed-out → stores the target in `sessionStorage`
  (`jevexa_return_to`, this tab only) and redirects to
  `/login?next=<path>`. After sign-in completes in the tab, the user is
  sent back to the deep link once. `next` is allowlisted to the five
  overlay paths only — it can never become an open redirect.

## 2. CSP / headers — tightened where provably safe

- `img-src` / `connect-src`: `*.supabase.co` narrowed to the exact
  production + staging project hosts already named as constants in
  `worker.js` (mirrored literally in `_headers`, worker policy ==
  `_headers` policy). The browser only ever talks to the configured
  project; both hosts are listed because one static `_headers` serves
  both environments.
- `script-src-attr`: already `'unsafe-hashes'` + the three fixed
  handler hashes, no `'unsafe-inline'` — kept, asserted in tests.
- `style-src-attr`: **kept `'unsafe-inline'` (gated)**. Shipped HTML
  carries hundreds of `style=""` attributes and JS sets element styles
  pervasively; enforcing the report-only `'none'` would break layout
  site-wide. Unlock: remove/migrate inline style attributes to classes
  page by page until `/api/csp-report` shows zero `style-src-attr`
  violations, then flip enforcing policy to `'none'` and delete the
  report-only twin.
- COEP: **not added (gated)** — would break Turnstile, Google Fonts
  and Supabase embeds (existing decision, kept).
- CORP: `Cross-Origin-Resource-Policy: same-origin` added on HTML
  documents only (worker). Static assets and media-kit files stay
  embeddable/shareable; documents were already `frame-ancestors 'self'`.
- HSTS preload: **documented only (gated)**. Current
  `max-age=31536000; includeSubDomains` already meets the technical bar,
  but preload is near-irreversible (removal takes months and requires
  every subdomain to be HTTPS forever). Unlock: explicit owner decision,
  verify all subdomains serve HTTPS, add `preload` to the header in
  `worker.js` + `_headers`, submit at hstspreload.org.

Existing tests that pin the old wildcard and need a one-line update by
the integrator: `tests/r98-worker-headers.test.mjs` (img-src assertion)
and `tests/worker.test.mjs` (connect-src assertion).

## 3. OPTIONS accuracy + error shape — done

Every routed `/api/*` path (exact + prefix families: CRM contacts/leads,
outreach sequences, team members, files, webhooks) now advertises its
real methods in the CORS preflight `Access-Control-Allow-Methods` and
`Allow`, audited against each handler's method checks. Unknown
`/api/*` paths keep the broad default and still 404 on the real
request. RapidGateway paths are deliberately left unmapped to preserve
that code zero-diff.

Error-shape audit: all JSON errors already funnel through `json()` /
`normalizeApiErrorPayload` (`{ok:false, code, error}`). Fixed the three
admin-MFA 405s that lacked an `Allow` header. Deliberate non-JSON
exceptions kept: CSP-report sink (empty 204/405/429 for browsers),
newsletter unsubscribe HTML page, degraded `/api/health` minimal
payload, RapidGateway 410 (untouched).

## 4. Public `/api/billing/plans` — minimised

The listing previously exposed each offer's Polar `product_id`. No
frontend code reads this endpoint (grep: only worker routing + tests),
and checkout resolves products server-side from plan+cycle, so the
worker now strips `product_id` and returns only
`{products: {<plan>_<cycle>: {available: true, cents}}, ready}`.
`polar.mjs` itself is unchanged.

## 5. Email notification sender — code path behind OFF flag

Settings notification preferences are saved to the account but had no
sender. Now in `worker.js`:

- `sendEmailNotification(env, {to, subject, html, text})` — provider
  abstraction (Resend wired, same account as contact/support mail).
  Returns `{ok:false, sent:false, code:"email_notifications_not_enabled"}`
  and contacts no provider unless `EMAIL_NOTIFICATIONS_ENABLED=true`;
  with the flag on but no `RESEND_API_KEY` it returns
  `email_provider_not_configured`. Never a fake success.
- `GET /api/notifications/email-status` — honest public contract:
  `{emailNotifications: {enabled, providerConfigured, sendsEmail,
  status}}` (`not_enabled` by default). Settings UI can display this
  truthfully; wiring that display is a `script.js` follow-up.
- `POST /api/notifications/test-email` — while OFF: 503
  `email_notifications_not_enabled`, nothing sent. When ON: auth
  required, sends only to the signed-in user's own address.

Contact-form and support-ticket mail to the support mailbox is a
separate live flow and is **not** gated by this flag. Turning
notifications on is an owner decision (provider spend + sending-domain
reputation); no bulk/product-update sending exists yet — that needs
preference enforcement per user at send time plus unsubscribe handling
before any campaign use.

## 6. Session-token risk — residual documented, no auth breakage

Current model: Supabase JS stores the session (access + refresh token)
in `localStorage` (`sb-*-auth-token`). `nav-auth.js` reads it directly
because marketing pages have no Supabase SDK: it needs the access token
for the wallet balance, Polar portal and logout calls, and the refresh
token to revive a recently-expired session. Mitigations already in
place and kept: expiry/staleness validation, `getSessionHint()` exposes
only signed-in presence + user id (never tokens) to page code, the
persisted-session hint stores user profile only (no token), tokens are
never exported on `window`, and the deep-link handler uses the hint
only. Removing the direct reads would break wallet/portal/logout on
marketing pages, so they stay.

Residual risk: any XSS on the origin can read `localStorage` and
exfiltrate the refresh token (long-lived session hijack). The CSP
hash-allowlist (no `unsafe-inline` scripts) is the main compensating
control today.

Exact architecture unlock (future round, needs `script.js` + Supabase
config + owner approval): move to httpOnly, Secure, SameSite cookies
set by the worker (BFF pattern) — worker exchanges/refreshes tokens
server-side, browser JS never sees access or refresh tokens, API calls
authenticate by cookie + CSRF token (or `SameSite=Strict` + Origin
check). That also makes deep links truly server-auth-aware (worker
could redirect signed-out visitors before serving the shell). Until
then: keep CSP strict, keep dependencies pinned, and treat any new
inline-script/hash addition as a security review point.
