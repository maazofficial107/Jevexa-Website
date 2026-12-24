# Security hardening staged plan (r68, 2026-12-25)

Two audit findings were investigated and deliberately **not** applied blindly
in r68 because each can break production if rushed. Exact staged steps:

## 1. DMARC (`_dmarc.jevexaai.com` is `v=DMARC1; p=none;`, no `rua`)

Why not tightened yet: outbound mail as `support@jevexaai.com` is not
configured/verified, and inbound send/receive has not been owner-tested.
Moving straight to `p=quarantine`/`p=reject` before every legitimate sender
(Cloudflare Email Routing forwards, Resend transactional mail, Polar receipts
sent from Polar's own domain) is confirmed aligned can silently drop real
mail.

Staged sequence (owner DNS step, one change at a time, screenshot-verified):

1. First add reporting only, policy unchanged:
   `v=DMARC1; p=none; rua=mailto:support@jevexaai.com; fo=1`
   (requires the support mailbox to actually receive mail — test that first).
2. Watch aggregate reports for at least 1–2 weeks; confirm every legitimate
   source passes SPF or DKIM alignment. Ensure Resend DKIM records are
   published for the sending domain/subdomain actually used.
3. Then `p=quarantine; pct=25`, monitor, raise to `pct=100`.
4. Only after a clean quarantine period: `p=reject`.

UPDATE r69 (2026-12-25, owner authorised all-to-all fixes): step 1 applied
via Cloudflare API and verified live by DNS-over-HTTPS:
`_dmarc.jevexaai.com` is now
`v=DMARC1; p=none; rua=mailto:support@jevexaai.com; fo=1`.
Policy is unchanged (p=none), so no mail flow can break; aggregate reports
now arrive at support@ (Cloudflare Email Routing MX). Policy tightening
(steps 2-4) still waits for report review + Resend DKIM publication —
no `resend._domainkey` or `send.` records exist yet, so quarantine/reject
today could drop legitimate Resend-sent mail.

## 2. CSP `unsafe-inline` (script-src and style-src)

Why not removed yet: pages still ship inline scripts (e.g. pricing toggle,
JSON-LD is exempt as data, but executable inline blocks exist) and many
inline `style` attributes / a critical inline `<style>` block. Removing
`'unsafe-inline'` today would break the pricing toggle and page styling.

Safe path:

1. Move executable inline scripts into versioned `/assets/js/*.min.js`
   bundles (pricing toggle first), keeping behaviour identical.
2. Move the critical inline `<style>` block into `critical.css` (already
   bundled) and replace inline `style=` attributes with classes page by page.
3. DONE in r69: `Content-Security-Policy-Report-Only` without
   `'unsafe-inline'` is served by the worker and `_headers` (report-only
   cannot break pages). Inline executable scripts confirmed on index (2),
   pricing, contact, media-kit and admin (41KB) — enforcing removal waits
   for steps 1-2.
4. Then drop `'unsafe-inline'` from the enforcing policy in `_headers`
   (and the worker header mirror, if any), retest every page + checkout.

Until then the current CSP still restricts sources to self + named CDNs,
blocks framing (`frame-ancestors 'self'`), objects and base-tag injection.
