# Config & Retention Decisions — r120 (S-12 / S-14 / S-15)

Date: 2026-12-30. Scope: documentation of decisions already in code plus
owner decisions still pending. No behaviour change in this file.

## S-12 — Support sender override (documented decision, keep)

`supportMailbox()` in `worker.js` forces any `CONTACT_FROM_EMAIL` /
`CONTACT_TO_EMAIL` value on a jevexa domain to the canonical support
mailbox on jevexaai.com; a non-jevexa address passes through unchanged.
Input is env-only (dashboard), never user-controlled, so this is not a
vulnerability — it is a config footgun: setting a different jevexa-domain
sender (e.g. a future notifications mailbox) will be silently replaced.
Decision: keep the behaviour, document it here and in `.env.example` /
`.dev.vars.example`. Revisit only if a second jevexa-domain sender is
ever genuinely needed; then validate format and log the override instead
of silently forcing.

## S-14 — Telemetry retention (policy aligned r120) + pending items

Facts in code at r119/r120:

- Supabase `site_telemetry_daily_sessions` hashes: cron prunes
  **unconditionally** (even when collection is disabled), checks/logs
  the RPC result, and calls `jevexa_telemetry_prune(p_keep_days: 1)`
  so hashes are gone by day+2 (r120, Specialist A).
- Cloudflare D1 `activity_logs` + `telemetry_archive` rows: pruned at
  90 days by `pruneD1Archive`; the pseudonymous rotating
  `session_hash` inside archive rows is nulled after ~2 days (r120).
- Privacy policy wording aligned r120: Supabase daily-session hashes
  purged after 2 days; D1 archive rows retained up to 90 days with
  their session hash removed after 2 days. No other legal meaning
  changed. Professional legal review remains separately pending.

## S-14 — Chat attachment cleanup (OWNER DECISION PENDING)

Facts: chat attachment access expires after 24 hours
(`CHAT_ATTACHMENT_RETENTION_MS`, then 410), but the stored bytes are
**not deleted**. Cron runs `sweepExpiredChatAttachments` hourly in
dry-run only (`dryRun: true, deleteEnabled: false`); it logs counts and
deletes nothing. The privacy policy currently says nothing specific
about chat-attachment byte retention.

Owner must decide one of:

1. **Enable deletion** of expired chat attachments (flip the sweep to
   delete after reviewing dry-run counts), and add matching privacy
   wording ("attachment files are deleted after expiry").
2. **Keep bytes** (e.g. for support/recovery), and add privacy wording
   disclosing that expired attachments may be retained until account
   or chat deletion.

Until the owner decides: do not enable deletion, do not claim in any
copy that attachments are deleted, and expired attachments will keep
accumulating storage. This note is the decision record; the code and
policy must be changed together with whichever option is chosen.

## S-15 — Repo vs dashboard config (summary)

`keep_vars: true` in `wrangler.jsonc` means dashboard values silently
win over repo vars. Repo now pins only non-secret intent:
`POLAR_ENABLED`, `POLAR_PRODUCTS`, `OPENROUTER_FREE_ONLY`,
`OPENROUTER_PAID_TIERS_ENABLED`, and (r120) `JEVEXA_ADMIN_REQUIRE_AAL2
= enforce`. Image generation stays OFF: `IMAGE_GENERATION_ENABLED` is
absent from wrangler vars and code requires exactly `"true"`.
`.env.example` / `.dev.vars.example` inventory all 50 runtime names
(4 bindings + 12 secrets + 21 vars + 13 dashboard-only), secrets blank,
local defaults fail-closed. Everything dashboard-set (secrets, Turnstile
flags/keys, admin email, model overrides, sample rates) remains
unverifiable from the repo and must be checked in the dashboard, never
assumed from these files.
