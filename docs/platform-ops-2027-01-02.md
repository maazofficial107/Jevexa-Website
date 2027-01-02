# Platform ops — Polar / Cloudflare / Email / Ops fix record (2027-01-02)

ULTRA MAX fix round, specialist 4 (platforms). Owner approved fix-all.
Scope honoured: platform config + these docs/scripts only — no HTML/CSS/
worker/SQL edits, no push/deploy, zero spend, no payments/refunds, no secrets
recorded. Every config change was verified immediately after with:
homepage/health/pricing = 200, Polar UA (`Polar/1.0 (+https://polar.sh)`) =
200, RapidGateway legacy = 410. All passed after every step.

## Before → after (live config)

| Area | Before | After | State |
|---|---|---|---|
| Polar product descriptions (C-06) | Pro "Core & Pro engines", Max "Deep Reasoning engine, high thinking mode", Ultra "Deep Reasoning with Max Thinking"; Lite no engines | All 8 subscription descriptions rewritten Fast/Smart/Deep/Expert (+High thinking Max, Extended Ultra), exact credits unchanged; 3 Boost descriptions already exact, untouched. All 11 products' prices (48 currencies) + metadata verified byte-identical before/after | DONE, live-verified |
| Polar org profile (C-15) | bio/company/location empty; website + support email set | Unchanged — API write rejected 403 `insufficient_scope` (needs `organizations:write`); exact paste-ready values in `docs/polar-owner-checklists.md` | OWNER-ACTION |
| Currency drift (C-08) | No review cadence; PKR +3.2–3.5% vs spot | `scripts/check-currency-drift.mjs` + `docs/currency-drift-review.md` (±3% threshold, monthly); first run: 20/47 currencies >+3% (PKR +3.30%, EGP +4.11% worst), none negative; **no prices changed** | DONE (review), repricing = owner decision |
| Polar due diligence (C-10) | No prepared answers | `docs/polar-due-diligence-pack.md` (identity, exact catalog, draft-only outreach, no fake proof) | DONE |
| C-04/C-09 checklists | Earning unproven, webhook/identity/payout NOT TESTED | `docs/polar-owner-checklists.md` exact owner steps | OWNER-ACTION, earning still unproven |
| SSL mode (B-04) | Full (both zones) | **Full (Strict)** both zones (edge certs active; origin is the Worker custom domain). .net tested first (301 intact), then apex 200s | DONE, live-verified |
| Edge rate limit (B-05) | No custom rules; all limiting in-Worker; Bot Fight Mode OFF | One free-plan zone rule on jevexaai.com: block >30 req/10s per IP+colo on POST `/api/auth/*`, POST `/api/guest/*`, `/api/billing/*`, **skipping** `/api/webhooks/*` and any `checkout` path; 429 JSON. Free plan rejects `http.user_agent` in expressions, so Polar-UA skip is by path scope (Polar hits homepage + webhook, neither matched — both verified 200/403-app after). **Bot Fight Mode stays OFF** (verified) | DONE, live-verified |
| HSTS (B-11) | jevexaai.com on (31536000, includeSubDomains, no preload); jevexa.net off | jevexa.net HSTS on, same values, **preload false, no preload submission**; header verified on the .net 301 | DONE, live-verified |
| Workers Logs (B-06) | observability null, logpush false, no tail | Workers Logs **enabled** on `jevexa-website` (invocation logs, sampling 1, persist true; traces off), read back via API | DONE — see deploy warning below |
| CF alert emails (B-06) | Only auto budget alert ($1/$2/$5/$10) to the existing account email | Added 3 enabled policies to that same existing destination: Universal SSL events, HTTP DDoS attack, Workers issue detected | DONE |
| Email alignment (B-01) | From `support@jevexaai.com`, no Resend DKIM/SPF on jevexaai.com; Resend records only on jevexa.net; DMARC p=none | Unchanged — exact Resend values for jevexaai.com are **not discoverable** from authorised config (key is a Worker secret, name only; no Resend connector), and inventing DNS values is forbidden. Owner steps below | OWNER-ACTION |
| App notifications (B-02) | `enabled:false, providerConfigured:true, sendsEmail:false` | Unchanged — enabling before B-01 alignment + own-inbox test would send misaligned mail. Staged steps below | OWNER-ACTION (after B-01) |

## ⚠️ Deploy warning (Workers Logs)

Logs were enabled via the Cloudflare API, but `wrangler.jsonc` has no
`observability` block, so a future deploy may turn it back off. The code
round should add (and keep) in `wrangler.jsonc`:

```jsonc
"observability": { "enabled": true, "logs": { "invocation_logs": true, "head_sampling_rate": 1 } }
```

## B-06 remaining owner steps (free, ~15 min)

1. **Uptime monitor** (Cloudflare Health Checks are a paid add-on; use a free
   external monitor instead — e.g. UptimeRobot free or cron-job.org):
   - Monitor 1: `GET https://jevexaai.com/api/health` every 5 min, alert on
     non-200 (health returns 503 when the DB ping degrades, by design).
   - Monitor 2: `GET https://jevexaai.com/` every 5 min, alert on non-200.
   - Alert destination: owner's own email (the one already receiving
     Cloudflare budget alerts). Send a test alert and confirm arrival.
2. **Billing alert webhook**: `BILLING_ALERT_WEBHOOK_URL` is not bound on the
   Worker and no existing destination is discoverable in the repo (only
   `example.test` in tests). Owner picks a destination they control (e.g. a
   private Discord/Slack webhook or an email-forwarding webhook), then it is
   bound as a Worker secret in an approved deploy round — never pasted in
   chat/screenshots. Until bound, billing alerts exist only in admin/logs.
3. Weekly: glance at Workers Logs (Observability) for cron/webhook errors;
   the new "Workers issue detected" email covers new issues automatically.

## B-01 owner steps — align jevexaai.com email (Resend + DNS + Supabase)

Facts verified 2027-01-02: Worker forces From `support@jevexaai.com`
(`supportMailbox`, worker.js:91) via Resend API (`RESEND_API_KEY`,
`CONTACT_FROM_EMAIL`, `CONTACT_TO_EMAIL` — names only). DNS jevexaai.com:
MX = Cloudflare Email Routing, SPF `v=spf1 include:_spf.mx.cloudflare.net
~all`, DMARC `p=none; rua=mailto:support@jevexaai.com; fo=1`, a Cloudflare
`cf2024-1._domainkey` DKIM (Email Routing, **not** Resend), **no**
`resend._domainkey`, **no** `send.` subdomain. jevexa.net holds the Resend
DKIM + `send.`/`resend.` records for the retired sender domain. Historical
repo docs record Supabase Auth custom SMTP `smtp.resend.com:465`, sender
`support@jevexaai.com` (Dec) — current dashboard state NOT TESTED.

1. Resend dashboard → Domains → Add `jevexaai.com` (region: same as existing
   jevexa.net domain if shown). Resend will display the exact records —
   typically DKIM TXT `resend._domainkey`, SPF TXT + MX on `send`, and a
   DMARC suggestion. **Copy values only from that screen; never guess.**
2. Publish exactly those records in Cloudflare DNS for jevexaai.com
   (DNS-only/grey cloud, TTL auto). Do not delete the Email Routing MX/SPF
   or the `cf2024-1` DKIM. If Resend's SPF would collide with the existing
   apex SPF, follow Resend's `send.` subdomain form (it does not replace the
   apex record).
3. Back in Resend, click Verify; wait until DKIM + SPF show Verified
   (minutes to a few hours). Screenshot the verified domain (no API key).
4. Supabase dashboard → Auth → SMTP: confirm custom SMTP enabled, host
   `smtp.resend.com`, port 465, sender `support@jevexaai.com`, sender name
   JEVEXA. Screenshot settings with the password field empty/hidden.
5. Arrival test on owner's own inbox: signup confirmation + password reset +
   contact form + support ticket. Open each message's authentication results
   (Gmail: Show original) — require SPF pass, DKIM pass (d=jevexaai.com),
   DMARC pass. Screenshot the pass lines.
6. Only after a week of DMARC aggregate reports with no legitimate failures:
   consider `p=none` → `p=quarantine` (owner decision, reversible).

## B-02 staged enable (only after B-01 passes)

1. Bind `EMAIL_NOTIFICATIONS_ENABLED=true` in an approved deploy round
   (flag name verified in worker.js; currently unbound → disabled).
2. `GET /api/notifications/email-status` must show `enabled:true`.
3. Signed in as owner, send the own-inbox test
   (`POST /api/notifications/test-email`, rate-limited, own inbox only) and
   confirm arrival + SPF/DKIM/DMARC pass as in B-01 step 5.
4. If anything fails: unbind the flag (instant rollback), fix alignment,
   retest. Polar's own receipt emails are unaffected either way.
