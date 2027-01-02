/**
 * JEVEXA webhook engine — Phase 1 (local, flag-gated, NOT live until the
 * owner applies supabase/migrations/20261227000100_webhook_engine.sql and
 * sets JEVEXA_WEBHOOKS_ENABLED=true).
 *
 * Honesty rules enforced here:
 *  - Flag OFF (default)  -> every /api/webhooks/* route answers
 *    503 { ok:false, error:"webhooks_not_enabled" }. Nothing is faked.
 *  - Flag ON but migration not applied -> 503 "webhooks_not_ready".
 *  - Secrets are shown exactly once (create/rotate). List/read APIs only
 *    ever return a masked hint.
 *
 * Secret storage design (documented choice):
 *  Inbound HMAC verification and outbound signing both need the RAW secret;
 *  a stored hash of the secret cannot verify an HMAC of an arbitrary body.
 *  Raw secrets therefore live only where the service role can read them:
 *   - inbound:  public.webhook_secrets (RLS enabled, NO client policies,
 *               all privileges revoked from anon/authenticated);
 *   - outbound: public.webhook_outbound.secret, protected by column
 *               privileges (client roles may select/insert/update every
 *               column EXCEPT secret/secret_hash).
 *  webhook_endpoints/webhook_outbound also carry secret_hash (SHA-256, for
 *  integrity/compare) and secret_hint (masked, for display). At-rest
 *  encryption is Supabase disk encryption; application-level envelope
 *  encryption would need a KMS-held key in the Worker environment and is a
 *  documented future hardening step, not silently claimed here.
 *
 * This module never imports worker.js (no cycles). worker.js injects its
 * existing helpers via `deps`: { json, getSupabaseConfig,
 * getAuthenticatedUser, sbRequest, readJsonResponse, allowRateLimit, ctx }.
 * sbRequest is the worker's service-role Supabase REST helper.
 */

export const EVENT_TYPES = Object.freeze([
  "lead.created",
  "lead.updated",
  "form.submitted",
  "workflow.completed",
  "test.ping"
]);

export const MAX_PAYLOAD_BYTES = 64 * 1024;
export const MAX_DELIVERY_ATTEMPTS = 8;
export const MAX_CONSECUTIVE_FAILURES = 10;
export const OUTBOUND_TIMEOUT_MS = 5000;
const MAX_ENDPOINTS_PER_USER = 10;
const MAX_OUTBOUND_PER_USER = 10;

/**
 * Credit Rule A (owner-approved 2026-12-27): outbound webhooks are included
 * in the plan as a monthly quota of SUCCESSFUL deliveries. Failed attempts
 * never count, inbound events are free, and no credits are ever deducted.
 * Quota exhausted = deliveries pause honestly until the next UTC month.
 */
export const OUTBOUND_MONTHLY_QUOTAS = Object.freeze({
  free: 100,
  lite: 1000,
  pro: 5000,
  max: 20000,
  ultra: 100000
});
const PLAN_ALIASES = Object.freeze({ guest: "free", starter: "lite", business: "max" });

export function canonicalWebhookPlan(plan) {
  const key = String(plan || "free").trim().toLowerCase();
  const canonical = PLAN_ALIASES[key] || key;
  return Object.hasOwn(OUTBOUND_MONTHLY_QUOTAS, canonical) ? canonical : "free";
}

export function outboundQuotaForPlan(plan) {
  return OUTBOUND_MONTHLY_QUOTAS[canonicalWebhookPlan(plan)];
}

/** UTC calendar-month window: { start, resetsAt } as ISO strings. */
export function quotaMonthWindow(now = new Date()) {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const resetsAt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return { start: start.toISOString(), resetsAt: resetsAt.toISOString() };
}
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Env flag, same pattern as IMAGE_GENERATION_ENABLED. Default OFF. */
// B-12 (2027-01-02): flag intent guard. The engine is enabled ONLY by
// the exact string "true" (no trim/case coercion, so "TRUE"/"1"/"yes"
// typos stay OFF). Live audit found the flag ON in production via a
// dashboard var (keep_vars) — that is treated as owner intent, but the
// owner should confirm it explicitly; turning it off is a one-var
// change and every route then answers 503 webhooks_not_enabled.
// Enabling also requires migration 20261227000100 applied; without it
// routes answer 503 webhooks_not_ready instead of faking success.
export function webhooksEnabled(env) {
  return env?.JEVEXA_WEBHOOKS_ENABLED === "true";
}

export function webhookFlagState(env) {
  const raw = env?.JEVEXA_WEBHOOKS_ENABLED;
  return {
    enabled: webhooksEnabled(env),
    configured: raw !== undefined && raw !== null && String(raw) !== "",
    exactTrueOnly: true,
    requiresMigration: "20261227000100_webhook_engine.sql"
  };
}

// ---------------------------------------------------------------------------
// Signing / secrets (pure, unit-testable)
// ---------------------------------------------------------------------------

const encoder = new TextEncoder();

function toHex(buffer) {
  return Array.from(new Uint8Array(buffer), b => b.toString(16).padStart(2, "0")).join("");
}

/** HMAC-SHA256 hex of `${timestamp}.${body}`. Timestamp is Unix seconds. */
export async function signPayload(secret, timestamp, body) {
  const key = await crypto.subtle.importKey(
    "raw", encoder.encode(String(secret)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(`${timestamp}.${body}`));
  return toHex(mac);
}

function timingSafeEqualHex(a, b) {
  const left = String(a || "").toLowerCase();
  const right = String(b || "").toLowerCase();
  // Length is not secret (hex SHA-256 is always 64 chars); still compare in
  // constant time over the longer input so prefix matches leak nothing.
  const len = Math.max(left.length, right.length);
  let diff = left.length ^ right.length;
  for (let i = 0; i < len; i++) {
    diff |= (left.charCodeAt(i) || 0) ^ (right.charCodeAt(i) || 0);
  }
  return diff === 0 && left.length > 0;
}

/**
 * Verify an inbound signature. Accepts the raw hex digest or the prefixed
 * form "sha256=<hex>". Rejects timestamps outside the replay window.
 * Returns { ok:true } or { ok:false, reason:"timestamp"|"signature" }.
 */
export async function verifySignature(secret, timestamp, body, signature, nowSec, toleranceSec = 300) {
  const ts = Number(timestamp);
  const now = Number.isFinite(Number(nowSec)) ? Number(nowSec) : Math.floor(Date.now() / 1000);
  if (!Number.isFinite(ts) || Math.abs(now - ts) > toleranceSec) {
    return { ok: false, reason: "timestamp" };
  }
  const provided = String(signature || "").trim().replace(/^sha256=/i, "");
  if (!/^[0-9a-f]{64}$/i.test(provided)) return { ok: false, reason: "signature" };
  const expected = await signPayload(secret, ts, body);
  return timingSafeEqualHex(expected, provided)
    ? { ok: true }
    : { ok: false, reason: "signature" };
}

/** 32 crypto-random bytes, base64url, prefixed whsec_ (shown once). */
export function generateWebhookSecret() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  const encoded = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `whsec_${encoded}`;
}

/** Display-safe hint, e.g. "whsec_…a1b2". Never reversible. */
export function maskSecret(secret) {
  const value = String(secret || "");
  if (value.length <= 8) return "whsec_…";
  return `${value.slice(0, 6)}…${value.slice(-4)}`;
}

/** SHA-256 hex of the secret, stored for integrity/compare only. */
export async function hashSecret(secret) {
  return toHex(await crypto.subtle.digest("SHA-256", encoder.encode(String(secret))));
}

/**
 * Exponential backoff for outbound retries: attempt 1 -> 30s, doubling,
 * capped at 1 hour. Deterministic (no jitter) so schedules are testable;
 * the per-minute cron adds natural spread.
 */
export function retryDelayMs(attempt) {
  const n = Math.max(1, Math.floor(Number(attempt) || 1));
  return Math.min(30_000 * 2 ** (n - 1), 3_600_000);
}

// ---------------------------------------------------------------------------
// SSRF guard for outbound URLs
// ---------------------------------------------------------------------------

function isBlockedIPv4(octets) {
  const [a, b] = octets;
  if (octets.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  if (a === 0 || a === 10 || a === 127) return true;              // this-host, private, loopback
  if (a === 100 && b >= 64 && b <= 127) return true;              // CGNAT 100.64/10
  if (a === 169 && b === 254) return true;                        // link-local + cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;               // private 172.16/12
  if (a === 192 && (b === 168 || b === 0)) return true;           // private + 192.0.0/24
  if (a === 198 && (b === 18 || b === 19)) return true;           // benchmarking 198.18/15
  if (a >= 224) return true;                                      // multicast + reserved + broadcast
  return false;
}

function expandIPv6Groups(host) {
  let h = host.toLowerCase();
  // Dotted IPv4 tail (::ffff:127.0.0.1) -> two hex groups.
  const dotted = h.match(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (dotted) {
    const o = dotted.slice(1).map(Number);
    if (o.some(n => n > 255)) return null;
    h = h.slice(0, dotted.index)
      + ((o[0] << 8) | o[1]).toString(16) + ":" + ((o[2] << 8) | o[3]).toString(16);
  }
  const halves = h.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  if (halves.length === 1 && head.length !== 8) return null;
  if (head.length + tail.length > 8) return null;
  const groups = [...head, ...Array(8 - head.length - tail.length).fill("0"), ...tail]
    .map(g => parseInt(g || "0", 16));
  return groups.length === 8 && groups.every(g => Number.isInteger(g) && g >= 0 && g <= 0xffff)
    ? groups : null;
}

function isBlockedIPv6(host) {
  const g = expandIPv6Groups(host);
  if (!g) return true; // unparseable literal: fail closed
  const [g0, g1, g2] = g;
  if (g.slice(0, 6).every(x => x === 0)) return true;              // ::/96 unspecified, loopback, v4-compatible
  if ((g0 & 0xffc0) === 0xfe80) return true;                       // link-local fe80::/10
  if ((g0 & 0xffc0) === 0xfec0) return true;                       // site-local fec0::/10 (deprecated)
  if ((g0 & 0xfe00) === 0xfc00) return true;                       // unique-local fc00::/7
  if ((g0 & 0xff00) === 0xff00) return true;                       // multicast ff00::/8
  if (g0 === 0x2001 && g1 === 0x0db8) return true;                 // documentation 2001:db8::/32
  if (g0 === 0x2002) return true;                                  // 6to4 2002::/16 (embeds an IPv4 target)
  if (g0 === 0x2001 && g1 === 0x0000) return true;                 // Teredo 2001:0000::/32 (embeds an IPv4 target)
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0x0001) return true; // NAT64 local-use 64:ff9b:1::/48
  if (g0 === 0x0064 && g1 === 0xff9b && g.slice(2, 6).every(x => x === 0)) return true; // NAT64 64:ff9b::/96
  // IPv4-translated ::ffff:0:a.b.c.d (RFC 2765) — embeds an IPv4 target.
  if (g.slice(0, 4).every(x => x === 0) && g[4] === 0xffff && g[5] === 0) return true;
  // IPv4-mapped ::ffff:a.b.c.d — decode and apply the IPv4 rules.
  if (g.slice(0, 5).every(x => x === 0) && g[5] === 0xffff) {
    return isBlockedIPv4([g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255]);
  }
  return false;
}

/**
 * Validate an outbound webhook URL. https only, port 443 only, no embedded
 * credentials, no localhost/private/link-local/metadata targets.
 * Residual limit (honest): a public hostname that DNS-resolves to a private
 * address cannot be detected from the Worker without a resolver; literal-IP
 * and known-internal-name targets are blocked here and re-checked at send
 * time, and redirects are never followed.
 */
export function validateOutboundUrl(rawUrl) {
  let url;
  try {
    url = new URL(String(rawUrl || "").trim());
  } catch {
    return { ok: false, reason: "invalid_url" };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "https_required" };
  if (url.username || url.password) return { ok: false, reason: "credentials_not_allowed" };
  if (url.port && url.port !== "443") return { ok: false, reason: "port_not_allowed" };
  let host = url.hostname.toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  // Trailing-dot FQDN form (localhost. / 127.0.0.1. /
  // metadata.google.internal.) resolves to the same host; strip trailing
  // dots BEFORE every block check so it cannot bypass them (W12).
  host = host.replace(/\.+$/, "");
  if (!host) return { ok: false, reason: "invalid_url" };
  // Non-canonical numeric host forms (single integer, hex, dotted parts
  // that are not a valid dotted quad) are resolver-dependent: fail closed.
  if (/^0x[0-9a-f]+$/.test(host) || /^\d+$/.test(host)
      || (/^[\d.]+$/.test(host) && !/^\d+\.\d+\.\d+\.\d+$/.test(host))) {
    return { ok: false, reason: "blocked_host" };
  }
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")
      || host.endsWith(".internal") || host.endsWith(".arpa")
      || host === "metadata.google.internal" || host === "metadata") {
    return { ok: false, reason: "blocked_host" };
  }
  const normalizedUrl = () => {
    try { url.hostname = host.includes(":") ? `[${host}]` : host; } catch { /* keep href */ }
    return url.href;
  };
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    if (isBlockedIPv4(host.split(".").map(Number))) return { ok: false, reason: "blocked_host" };
    return { ok: true, url: normalizedUrl() };
  }
  if (host.includes(":")) {
    if (isBlockedIPv6(host)) return { ok: false, reason: "blocked_host" };
    return { ok: true, url: normalizedUrl() };
  }
  // Public webhook receivers have a dotted hostname; single-label names are
  // intranet-style targets.
  if (!host.includes(".")) return { ok: false, reason: "blocked_host" };
  return { ok: true, url: normalizedUrl() };
}

export function isSafeOutboundUrl(url) {
  return validateOutboundUrl(url).ok;
}

// ---------------------------------------------------------------------------
// Inbound payload validation
// ---------------------------------------------------------------------------

/**
 * Validate a raw inbound body: <=64KB, JSON object, allowlisted event type.
 * Accepted shapes: { "type": "lead.created", "data": { ... } } or
 * { "event": "lead.created", ...fields }. Returns
 * { ok:true, eventType, data, payload } | { ok:false, status, error, code }.
 */
export function validateInboundPayload(bodyText) {
  const text = typeof bodyText === "string" ? bodyText : "";
  if (encoder.encode(text).length > MAX_PAYLOAD_BYTES) {
    return { ok: false, status: 413, code: "payload_too_large", error: "Webhook payload exceeds 64KB." };
  }
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    return { ok: false, status: 400, code: "invalid_json", error: "Webhook body must be valid JSON." };
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { ok: false, status: 400, code: "invalid_payload", error: "Webhook body must be a JSON object." };
  }
  const eventType = typeof payload.type === "string" ? payload.type
    : typeof payload.event === "string" ? payload.event : "";
  if (!EVENT_TYPES.includes(eventType)) {
    return {
      ok: false, status: 400, code: "unknown_event_type",
      error: `Event type must be one of: ${EVENT_TYPES.join(", ")}.`
    };
  }
  const data = payload.data && typeof payload.data === "object" && !Array.isArray(payload.data)
    ? payload.data
    : payload;
  return { ok: true, eventType, data, payload };
}

// ---------------------------------------------------------------------------
// Supabase REST helpers (service role, via injected worker helpers)
// ---------------------------------------------------------------------------

async function readBody(deps, response) {
  if (deps?.readJsonResponse) return deps.readJsonResponse(response);
  return response.json().catch(() => ({}));
}

/** True when PostgREST says the webhook tables do not exist yet. */
function isMissingTable(status, body) {
  if (status !== 404 && status !== 400) return false;
  const text = `${body?.code || ""} ${body?.message || ""}`;
  return /PGRST202|PGRST205|42P01|does not exist|could not find the (table|function)/i.test(text);
}

class WebhooksNotReady extends Error {}

async function sb(deps, cfg, path, options = {}) {
  const response = await deps.sbRequest(cfg, path, options);
  const body = await readBody(deps, response);
  if (!response.ok && isMissingTable(response.status, body)) throw new WebhooksNotReady();
  return { ok: response.ok, status: response.status, body };
}

const ENDPOINT_COLUMNS = "id,user_id,name,secret_hint,event_types,enabled,email_draft_enabled,created_at,updated_at,rotated_at";
const OUTBOUND_COLUMNS = "id,user_id,name,url,secret_hint,event_types,enabled,consecutive_failures,created_at,updated_at,rotated_at";
const DELIVERY_COLUMNS = "id,user_id,direction,endpoint_id,outbound_id,event_id,event_type,status,attempts,next_attempt_at,response_status,last_error,created_at,updated_at";

function publicEndpoint(row, request) {
  if (!row) return null;
  const origin = request ? new URL(request.url).origin : "";
  return {
    id: row.id,
    name: row.name,
    secretHint: row.secret_hint || null,
    eventTypes: row.event_types || [],
    enabled: row.enabled !== false,
    emailDraftEnabled: row.email_draft_enabled === true,
    inboundUrl: `${origin}/api/webhooks/inbound/${row.id}`,
    createdAt: row.created_at,
    rotatedAt: row.rotated_at || null
  };
}

function publicOutbound(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    secretHint: row.secret_hint || null,
    eventTypes: row.event_types || [],
    enabled: row.enabled !== false,
    consecutiveFailures: row.consecutive_failures || 0,
    createdAt: row.created_at,
    rotatedAt: row.rotated_at || null
  };
}

function cleanName(value) {
  const name = typeof value === "string" ? value.trim().slice(0, 80) : "";
  return name || null;
}

function cleanEventTypes(value) {
  if (!Array.isArray(value)) return null;
  const types = [...new Set(value.filter(t => EVENT_TYPES.includes(t)))];
  return types.length ? types : null;
}

function cleanText(value, max) {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;
}

// ---------------------------------------------------------------------------
// Outbound delivery
// ---------------------------------------------------------------------------

async function patchDelivery(deps, cfg, id, fields) {
  return sb(deps, cfg, `/rest/v1/webhook_deliveries?id=eq.${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify({ ...fields, updated_at: new Date().toISOString() })
  });
}

/** Successful outbound deliveries this UTC month (RPC count, migration #30). */
export async function outboundUsage(deps, cfg, userId, now = new Date()) {
  const { start, resetsAt } = quotaMonthWindow(now);
  const res = await sb(deps, cfg, "/rest/v1/rpc/webhook_outbound_usage", {
    method: "POST",
    body: JSON.stringify({ p_user_id: userId, p_since: start })
  });
  const used = typeof res.body === "number" ? res.body
    : Array.isArray(res.body) ? Number(res.body[0]?.webhook_outbound_usage ?? res.body[0]?.count)
    : Number(res.body?.webhook_outbound_usage ?? res.body?.count);
  if (!res.ok || !Number.isFinite(used) || used < 0) {
    throw new Error("quota_usage_unavailable");
  }
  let plan = "free";
  if (deps.getUserPlan) {
    // A failed plan lookup must pause (quota_check_unavailable), never
    // silently downgrade a paid user to the Free quota.
    plan = await deps.getUserPlan(userId, cfg);
  }
  const canonical = canonicalWebhookPlan(plan);
  const quota = OUTBOUND_MONTHLY_QUOTAS[canonical];
  return {
    plan: canonical,
    quota,
    used: Math.floor(used),
    remaining: Math.max(0, quota - Math.floor(used)),
    resetsAt,
    inboundFree: true,
    failedNeverCounted: true
  };
}

/** Atomic quota reservation (advisory-locked RPC): true = slot claimed. */
export async function claimQuotaSlot(deps, cfg, userId, deliveryId, quota, now = new Date()) {
  const { start } = quotaMonthWindow(now);
  const res = await sb(deps, cfg, "/rest/v1/rpc/webhook_quota_claim", {
    method: "POST",
    body: JSON.stringify({ p_user_id: userId, p_delivery_id: deliveryId, p_quota: quota, p_since: start })
  });
  const claimed = res.body === true || res.body?.webhook_quota_claim === true
    || (Array.isArray(res.body) && res.body[0]?.webhook_quota_claim === true);
  if (!res.ok) throw new Error("quota_claim_unavailable");
  return claimed;
}

/**
 * Attempt one outbound delivery. Claims the row first (pending/retrying, or
 * a 'sending' row stuck >10 minutes) so the per-minute cron and an immediate
 * attempt can never double-send the same delivery. SSRF is re-checked at
 * send time; redirects are not followed; 5s timeout; response body drained
 * and discarded (never stored). Returns a result summary, never throws for
 * receiver failures.
 */
export async function attemptOutboundDelivery(deps, cfg, delivery) {
  const stuckBefore = new Date(Date.now() - 10 * 60_000).toISOString();
  const claim = await sb(deps, cfg,
    `/rest/v1/webhook_deliveries?id=eq.${encodeURIComponent(delivery.id)}`
    + `&or=(status.in.(pending,retrying),and(status.eq.sending,updated_at.lt.${encodeURIComponent(stuckBefore)}))`,
    {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({ status: "sending", updated_at: new Date().toISOString() })
    });
  if (!claim.ok || !Array.isArray(claim.body) || claim.body.length === 0) {
    return { id: delivery.id, status: "skipped", reason: "already_claimed" };
  }
  const row = claim.body[0];

  const outboundRes = await sb(deps, cfg,
    `/rest/v1/webhook_outbound?select=id,user_id,url,secret,enabled,consecutive_failures&id=eq.${encodeURIComponent(row.outbound_id)}&limit=1`);
  const outbound = Array.isArray(outboundRes.body) ? outboundRes.body[0] : null;

  const fail = async (error, responseStatus = null) => {
    const attempts = (row.attempts || 0) + 1;
    const dead = attempts >= MAX_DELIVERY_ATTEMPTS;
    await patchDelivery(deps, cfg, row.id, {
      status: dead ? "dead" : "retrying",
      quota_claimed_at: null,
      attempts,
      response_status: responseStatus,
      last_error: String(error).slice(0, 300),
      next_attempt_at: dead ? null : new Date(Date.now() + retryDelayMs(attempts)).toISOString()
    }).catch(() => {});
    if (outbound) {
      const failures = (outbound.consecutive_failures || 0) + 1;
      await sb(deps, cfg, `/rest/v1/webhook_outbound?id=eq.${encodeURIComponent(outbound.id)}`, {
        method: "PATCH",
        body: JSON.stringify({
          consecutive_failures: failures,
          // Auto-disable after 10 consecutive failures; owner re-enables
          // manually (which resets the counter) from the UI/API.
          ...(failures >= MAX_CONSECUTIVE_FAILURES ? { enabled: false } : {}),
          updated_at: new Date().toISOString()
        })
      }).catch(() => {});
    }
    return { id: row.id, status: dead ? "dead" : "retrying", attempts, error: String(error).slice(0, 300) };
  };

  if (!outbound) return fail("outbound_not_found");
  if (outbound.enabled === false) {
    await patchDelivery(deps, cfg, row.id, {
      status: "dead", last_error: "outbound_disabled", next_attempt_at: null
    }).catch(() => {});
    return { id: row.id, status: "dead", error: "outbound_disabled" };
  }
  if (!outbound.secret) return fail("outbound_secret_missing");

  const target = validateOutboundUrl(outbound.url);
  if (!target.ok) return fail(`blocked_url:${target.reason}`);

  // Credit Rule A quota gate: only successful deliveries count. Exhausted
  // quota pauses this delivery until next month — attempts and the failure
  // counter are NOT incremented, and no credits are deducted.
  let usage;
  try {
    usage = await outboundUsage(deps, cfg, row.user_id);
  } catch (err) {
    if (err instanceof WebhooksNotReady) throw err;
    await patchDelivery(deps, cfg, row.id, {
      status: "retrying",
      last_error: "quota_check_unavailable",
      next_attempt_at: new Date(Date.now() + retryDelayMs(1)).toISOString()
    }).catch(() => {});
    return { id: row.id, status: "retrying", error: "quota_check_unavailable" };
  }
  let claimed = false;
  try {
    claimed = await claimQuotaSlot(deps, cfg, row.user_id, row.id, usage.quota);
  } catch (err) {
    if (err instanceof WebhooksNotReady) throw err;
    await patchDelivery(deps, cfg, row.id, {
      status: "retrying", last_error: "quota_check_unavailable",
      next_attempt_at: new Date(Date.now() + retryDelayMs(1)).toISOString()
    }).catch(() => {});
    return { id: row.id, status: "retrying", error: "quota_check_unavailable" };
  }
  if (!claimed) {
    await patchDelivery(deps, cfg, row.id, {
      status: "retrying",
      last_error: "quota_exceeded",
      next_attempt_at: usage.resetsAt
    }).catch(() => {});
    return {
      id: row.id, status: "quota_paused", error: "quota_exceeded",
      plan: usage.plan, quota: usage.quota, used: usage.used, resetsAt: usage.resetsAt
    };
  }

  const bodyText = JSON.stringify(row.payload ?? { type: row.event_type, data: {} });
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = await signPayload(outbound.secret, timestamp, bodyText);

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), OUTBOUND_TIMEOUT_MS);
  let response;
  try {
    response = await fetch(target.url, {
      method: "POST",
      redirect: "manual",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "JEVEXA-Webhooks/1.0",
        "X-Jevexa-Event": row.event_type,
        "X-Jevexa-Delivery": row.id,
        "X-Jevexa-Timestamp": String(timestamp),
        "X-Jevexa-Signature": `sha256=${signature}`
      },
      body: bodyText
    });
    // Drain/cancel so the connection is released; body is never stored.
    try { await response.body?.cancel(); } catch { /* already closed */ }
  } catch (err) {
    return fail(err?.name === "AbortError" ? "timeout_5s" : "network_error");
  } finally {
    clearTimeout(timeoutId);
  }

  if (response.status >= 200 && response.status < 300) {
    const deliveredFields = {
      status: "delivered",
      attempts: (row.attempts || 0) + 1,
      response_status: response.status,
      last_error: null,
      next_attempt_at: null,
      delivered_at: new Date().toISOString()
    };
    let recorded = await patchDelivery(deps, cfg, row.id, deliveredFields).catch(() => null);
    if (!recorded?.ok) {
      recorded = await patchDelivery(deps, cfg, row.id, deliveredFields).catch(() => null);
    }
    if (!recorded?.ok) {
      // Sent but unrecorded: the quota claim still counts this delivery,
      // so quota cannot be escaped; log for operator visibility.
      console.error(JSON.stringify({ type: "webhook_delivered_unrecorded", delivery: row.id }));
    }
    if ((outbound.consecutive_failures || 0) !== 0) {
      await sb(deps, cfg, `/rest/v1/webhook_outbound?id=eq.${encodeURIComponent(outbound.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ consecutive_failures: 0, updated_at: new Date().toISOString() })
      }).catch(() => {});
    }
    return { id: row.id, status: "delivered", attempts: (row.attempts || 0) + 1, responseStatus: response.status };
  }
  // 3xx lands here too: redirects are deliberately not followed (SSRF).
  return fail(`http_${response.status}`, response.status);
}

/**
 * Cron entry point (worker scheduled handler, every minute): attempt due
 * outbound deliveries. Flag OFF or migration missing = honest no-op result.
 */
export async function processDueDeliveries(env, deps, { limit = 20 } = {}) {
  if (!webhooksEnabled(env)) return { ok: false, skipped: "webhooks_not_enabled", attempted: 0 };
  let cfg;
  try {
    cfg = deps.getSupabaseConfig(env);
  } catch {
    return { ok: false, skipped: "webhooks_not_ready", attempted: 0 };
  }
  const nowIso = new Date().toISOString();
  const stuckBefore = new Date(Date.now() - 10 * 60_000).toISOString();
  let due;
  try {
    due = await sb(deps, cfg,
      `/rest/v1/webhook_deliveries?select=id,attempts,status,updated_at&direction=eq.outbound`
      + `&or=(and(status.in.(pending,retrying),next_attempt_at.lte.${encodeURIComponent(nowIso)}),and(status.eq.sending,updated_at.lt.${encodeURIComponent(stuckBefore)}))`
      + `&order=next_attempt_at.asc.nullsfirst&limit=${Math.min(50, Math.max(1, limit))}`);
  } catch (err) {
    if (err instanceof WebhooksNotReady) return { ok: false, skipped: "webhooks_not_ready", attempted: 0 };
    throw err;
  }
  if (!due.ok || !Array.isArray(due.body)) return { ok: false, skipped: "query_failed", attempted: 0 };
  const results = [];
  for (const delivery of due.body) {
    results.push(await attemptOutboundDelivery(deps, cfg, delivery));
  }
  return { ok: true, attempted: results.length, results };
}

// ---------------------------------------------------------------------------
// Product event emission (workflow.completed / lead.created / ...)
// ---------------------------------------------------------------------------

/**
 * Emit a genuine product event to the owner's enabled outbound
 * subscriptions. Queues one delivery per matching subscription and kicks
 * an immediate attempt (cron retries anything unfinished). Credit Rule A
 * is untouched: quota is claimed inside attemptOutboundDelivery and only
 * successful deliveries count. Never throws for missing tables / disabled
 * webhooks — returns { ok:false, queued:0, error } so product actions
 * (workflow runs, CRM creates) are never failed by event fan-out.
 * idempotencyKey dedupes via webhook_events unique (endpoint_id, key);
 * product events have no endpoint, so callers that need dedupe pass a key
 * and we check for an existing event row with that key + user first
 * (best-effort; the delivery rows remain the record).
 */
export async function emitEvent(deps, cfg, { userId, eventType, data = {}, idempotencyKey = null } = {}) {
  if (!userId || !EVENT_TYPES.includes(eventType)) {
    return { ok: false, queued: 0, error: "unknown_event_type" };
  }
  const payload = {
    type: eventType,
    data: { ...(data && typeof data === "object" ? data : {}), emittedAt: new Date().toISOString() }
  };
  if (encoder.encode(JSON.stringify(payload)).length > MAX_PAYLOAD_BYTES) {
    return { ok: false, queued: 0, error: "payload_too_large" };
  }
  try {
    if (idempotencyKey) {
      const existing = await sb(deps, cfg,
        `/rest/v1/webhook_events?select=id&user_id=eq.${encodeURIComponent(userId)}`
        + `&event_type=eq.${encodeURIComponent(eventType)}`
        + `&idempotency_key=eq.${encodeURIComponent(idempotencyKey)}&limit=1`);
      if (existing.ok && Array.isArray(existing.body) && existing.body[0]) {
        return { ok: true, queued: 0, duplicate: true, eventId: existing.body[0].id };
      }
    }
    const eventInsert = await sb(deps, cfg, "/rest/v1/webhook_events", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({
        endpoint_id: null, user_id: userId, event_type: eventType,
        payload, idempotency_key: idempotencyKey
      })
    });
    const eventRow = Array.isArray(eventInsert.body) ? eventInsert.body[0] : null;
    const subs = await sb(deps, cfg,
      `/rest/v1/webhook_outbound?select=id,event_types&user_id=eq.${encodeURIComponent(userId)}&enabled=eq.true&limit=50`);
    const targets = (Array.isArray(subs.body) ? subs.body : [])
      .filter(o => Array.isArray(o.event_types) && o.event_types.includes(eventType));
    let queued = 0;
    const deliveryIds = [];
    for (const target of targets) {
      const row = await sb(deps, cfg, "/rest/v1/webhook_deliveries", {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({
          user_id: userId, direction: "outbound", outbound_id: target.id,
          event_id: eventRow?.id || null, event_type: eventType,
          status: "pending", payload, next_attempt_at: new Date().toISOString()
        })
      });
      if (row.ok && Array.isArray(row.body) && row.body[0]) {
        queued += 1;
        deliveryIds.push(row.body[0].id);
        const attempt = attemptOutboundDelivery(deps, cfg, row.body[0]).catch(() => {});
        if (deps.ctx?.waitUntil) deps.ctx.waitUntil(attempt);
      }
    }
    return { ok: true, queued, deliveryIds, eventId: eventRow?.id || null };
  } catch (err) {
    if (err instanceof WebhooksNotReady) return { ok: false, queued: 0, error: "webhooks_not_ready" };
    return { ok: false, queued: 0, error: "emit_failed" };
  }
}

const WEBHOOK_ERROR_MESSAGES = Object.freeze({
  webhooks_not_enabled: "Webhooks are not enabled yet.",
  webhooks_not_ready: "Webhooks are not set up yet. Please try again later.",
  webhooks_unavailable: "Webhooks are temporarily unavailable. Please try again shortly.",
  sign_in_required: "Please sign in to manage webhooks.",
  auth_unavailable: "Could not verify your session. Please sign in again.",
  not_found: "That webhook resource was not found.",
  endpoint_not_found: "That inbound endpoint was not found.",
  outbound_not_found: "That outbound subscription was not found.",
  delivery_not_found: "That delivery was not found.",
  name_required: "A name is required.",
  event_types_required: "Choose at least one event type.",
  unsafe_url: "That URL is not allowed. Use a public https:// URL on port 443.",
  endpoint_limit_reached: "You have reached the inbound endpoint limit for your account.",
  outbound_limit_reached: "You have reached the outbound subscription limit for your account.",
  endpoint_disabled: "That endpoint is disabled.",
  outbound_disabled: "That subscription is disabled. Re-enable it before testing or retrying.",
  rate_limited: "Too many requests. Please wait a minute and try again.",
  payload_too_large: "That payload is too large.",
  invalid_json: "The request body must be valid JSON.",
  invalid_payload: "The request payload is not valid.",
  method_not_allowed: "That method is not allowed here.",
  usage_unavailable: "Webhook usage is temporarily unavailable.",
  deliveries_unavailable: "The delivery log is temporarily unavailable.",
  delivery_not_retryable: "Only pending, retrying or dead outbound deliveries can be retried."
});

/** Keep the stable machine code in `error`, add `code` + friendly `message`. */
function enrichWebhookError(data) {
  if (!data || typeof data !== "object" || data.ok !== false) return data;
  const code = typeof data.error === "string" ? data.error : "webhooks_unavailable";
  return {
    ...data,
    code,
    message: data.message || WEBHOOK_ERROR_MESSAGES[code]
      || "Something went wrong with webhooks. Please try again shortly."
  };
}

// ---------------------------------------------------------------------------
// Inbound integration hooks (best-effort; the stored event is the record)
// ---------------------------------------------------------------------------

async function runInboundHooks(deps, cfg, endpoint, eventRow, eventType, data, payload) {
  const actions = { crm: "skipped", emailDraft: "skipped_disabled", outboundQueued: 0 };
  const name = cleanText(data?.name, 120);
  const email = cleanText(data?.email, 200);
  const phone = cleanText(data?.phone, 40);
  const validEmail = email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
  let leadId = null;

  // Mini CRM lead (public.crm_leads) for lead/form events with contact data.
  if (["lead.created", "lead.updated", "form.submitted"].includes(eventType)) {
    if (!name && !validEmail && !phone) {
      actions.crm = "skipped_no_contact";
    } else {
      try {
        if (validEmail) {
          const existing = await sb(deps, cfg,
            `/rest/v1/crm_leads?select=id&user_id=eq.${encodeURIComponent(endpoint.user_id)}&email=ilike.${encodeURIComponent(validEmail)}&order=created_at.desc&limit=1`);
          const found = Array.isArray(existing.body) ? existing.body[0] : null;
          if (found) {
            const patched = await sb(deps, cfg,
              `/rest/v1/crm_leads?id=eq.${encodeURIComponent(found.id)}&user_id=eq.${encodeURIComponent(endpoint.user_id)}`,
              {
                method: "PATCH",
                headers: { Prefer: "return=representation" },
                body: JSON.stringify({
                  ...(name ? { name } : {}),
                  ...(phone ? { phone } : {}),
                  ...(cleanText(data?.company, 120) ? { company: cleanText(data.company, 120) } : {}),
                  ...(cleanText(data?.role, 120) ? { role: cleanText(data.role, 120) } : {}),
                  updated_at: new Date().toISOString()
                })
              });
            if (patched.ok) { leadId = found.id; actions.crm = "updated"; }
          }
        }
        if (!leadId) {
          const inserted = await sb(deps, cfg, "/rest/v1/crm_leads", {
            method: "POST",
            headers: { Prefer: "return=representation" },
            body: JSON.stringify({
              user_id: endpoint.user_id,
              name: name || validEmail || phone,
              email: validEmail,
              phone,
              company: cleanText(data?.company, 120),
              role: cleanText(data?.role, 120),
              website: cleanText(data?.website, 300),
              deal_value: Number.isFinite(Number(data?.budget ?? data?.deal_value)) ? Math.max(0, Number(data?.budget ?? data?.deal_value)) : 0,
              notes: cleanText(data?.message || data?.notes, 1000)
                || `Created via webhook (${eventType})`,
              stage: "New"
            })
          });
          if (inserted.ok && Array.isArray(inserted.body) && inserted.body[0]) {
            leadId = inserted.body[0].id;
            actions.crm = "created";
            await sb(deps, cfg, "/rest/v1/crm_activities", {
              method: "POST",
              body: JSON.stringify({
                user_id: endpoint.user_id, lead_id: leadId, type: "note",
                description: `Lead captured via webhook (${eventType}).`
              })
            }).catch(() => {});
          } else {
            actions.crm = "failed";
          }
        }
      } catch {
        actions.crm = "failed";
      }
    }
  }

  // Email draft: ONLY when the owner enabled it on this endpoint (default
  // off). Creates a Draft outreach sequence; never sends anything.
  if (endpoint.email_draft_enabled === true && eventType === "lead.created") {
    if (!validEmail) {
      actions.emailDraft = "skipped_no_email";
    } else if (leadId && await (async () => {
      try {
        const existingDraft = await sb(deps, cfg,
          `/rest/v1/outreach_sequences?select=id&user_id=eq.${encodeURIComponent(endpoint.user_id)}&lead_id=eq.${encodeURIComponent(leadId)}&goal=eq.webhook_lead_followup&status=eq.Draft&limit=1`);
        return existingDraft.ok && Array.isArray(existingDraft.body) && existingDraft.body.length > 0;
      } catch { return false; }
    })()) {
      actions.emailDraft = "skipped_duplicate";
    } else {
      try {
        const draft = await sb(deps, cfg, "/rest/v1/outreach_sequences", {
          method: "POST",
          body: JSON.stringify({
            user_id: endpoint.user_id,
            lead_id: leadId,
            recipient_name: name,
            recipient_email: validEmail,
            company: cleanText(data?.company, 120),
            goal: "webhook_lead_followup",
            tone: "professional",
            initial_subject: `Thanks for reaching out${name ? `, ${name}` : ""}`,
            initial_body: "Thanks for contacting us. We received your details and will reply shortly. (Draft created by a JEVEXA webhook — review and edit before sending.)",
            status: "Draft"
          })
        });
        actions.emailDraft = draft.ok ? "created" : "failed";
      } catch {
        actions.emailDraft = "failed";
      }
    }
  }

  // Fan out to the owner's outbound subscriptions for this event type.
  // The inbound event row already exists, so emitEvent's own event row is
  // skipped via a shared idempotency key check: we queue deliveries
  // directly through emitEvent with the stored payload.
  try {
    const emitted = await emitEvent(deps, cfg, {
      userId: endpoint.user_id, eventType, data: payload?.data ?? data,
      idempotencyKey: eventRow?.id ? `inbound:${eventRow.id}` : null
    });
    actions.outboundQueued = emitted.queued || 0;
  } catch {
    // Fan-out failure never un-acks a stored inbound event; cron retries
    // anything that was queued, and the event row remains the record.
  }
  // A lead genuinely created from a form submission emits lead.created
  // (inbound lead.created already fanned out above as itself).
  if (actions.crm === "created" && leadId && eventType === "form.submitted") {
    const leadEvent = await emitEvent(deps, cfg, {
      userId: endpoint.user_id, eventType: "lead.created",
      data: { leadId, name: name || null, email: validEmail, phone: phone || null, source: "webhook_form" },
      idempotencyKey: eventRow?.id ? `lead:${eventRow.id}` : null
    }).catch(() => null);
    actions.leadEventQueued = leadEvent?.queued || 0;
  }
  // Workflow trigger hook (worker.js): runs saved workflows whose trigger
  // matches this event. Best-effort; never un-acks the stored event and
  // never blocks CRM capture above.
  if (typeof deps.onInboundEvent === "function") {
    try {
      actions.workflow = await deps.onInboundEvent({
        userId: endpoint.user_id, eventType, data, payload,
        eventId: eventRow?.id || null
      });
    } catch {
      actions.workflow = { ok: false, error: "workflow_trigger_failed" };
    }
  }
  return actions;
}

async function readBodyCapped(request, maxBytes) {
  const declared = Number(request.headers.get("Content-Length") || 0);
  if (declared > maxBytes) return { tooLarge: true };
  if (request.body && typeof request.body.getReader === "function") {
    const reader = request.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch { /* ignore */ }
        return { tooLarge: true };
      }
      chunks.push(value);
    }
    const buf = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { buf.set(chunk, offset); offset += chunk.byteLength; }
    return { text: new TextDecoder().decode(buf) };
  }
  const text = await request.text();
  return encoder.encode(text).length > maxBytes ? { tooLarge: true } : { text };
}

async function handleInbound(request, env, deps, endpointId) {
  const { json } = deps;
  if (request.method !== "POST") return json({ ok: false, code: "method_not_allowed", error: "method_not_allowed" }, 405, { Allow: "POST, OPTIONS" });
  if (!UUID_PATTERN.test(endpointId)) return json({ ok: false, error: "endpoint_not_found" }, 404);

  // Per-endpoint AND per-IP rate limits before any signature work
  // (flood blunting; audit 15/18 — one source must not be able to burn
  // another endpoint's budget or spray many endpoints from one IP).
  if (deps.allowRateLimit
      && !await deps.allowRateLimit(env, "webhook_inbound", endpointId, 60_000, 60)) {
    return json({ ok: false, error: "rate_limited" }, 429);
  }
  const inboundIp = String(request.headers.get("CF-Connecting-IP") || "unknown").slice(0, 100);
  if (deps.allowRateLimit
      && !await deps.allowRateLimit(env, "webhook_inbound_ip", inboundIp, 60_000, 120)) {
    return json({ ok: false, error: "rate_limited" }, 429);
  }

  const raw = await readBodyCapped(request, MAX_PAYLOAD_BYTES);
  if (raw.tooLarge) return json({ ok: false, error: "payload_too_large" }, 413);
  const validated = validateInboundPayload(raw.text);
  if (!validated.ok) return json({ ok: false, error: validated.code }, validated.status);

  const signature = request.headers.get("x-jevexa-signature") || "";
  const timestamp = request.headers.get("x-jevexa-timestamp") || "";
  if (!signature || !timestamp) return json({ ok: false, error: "missing_signature" }, 401);

  // Idempotency is never optional (audit 15/18): a caller-supplied key
  // is honoured when well-formed; otherwise a deterministic key is
  // derived AFTER signature verification from endpoint + signature +
  // body hash, so a retried/replayed delivery of the same signed
  // payload dedupes instead of re-running hooks (no double CRM leads),
  // while a genuinely new delivery (new timestamp => new signature)
  // is a new event.
  const suppliedIdempotencyKey = (request.headers.get("idempotency-key") || "").trim();
  let idempotencyKey = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(suppliedIdempotencyKey)
    ? suppliedIdempotencyKey : "";

  let cfg;
  try {
    cfg = deps.getSupabaseConfig(env);
  } catch {
    return json({ ok: false, error: "webhooks_not_ready" }, 503);
  }

  const endpointRes = await sb(deps, cfg,
    `/rest/v1/webhook_endpoints?select=id,user_id,event_types,enabled,email_draft_enabled&id=eq.${encodeURIComponent(endpointId)}&limit=1`);
  const endpoint = Array.isArray(endpointRes.body) ? endpointRes.body[0] : null;
  if (!endpointRes.ok) return json({ ok: false, error: "webhooks_not_ready" }, 503);
  if (!endpoint) return json({ ok: false, error: "endpoint_not_found" }, 404);
  if (endpoint.enabled === false) return json({ ok: false, error: "endpoint_disabled" }, 403);

  const secretRes = await sb(deps, cfg,
    `/rest/v1/webhook_secrets?select=secret&endpoint_id=eq.${encodeURIComponent(endpointId)}&limit=1`);
  const secret = Array.isArray(secretRes.body) ? secretRes.body[0]?.secret : null;
  if (!secret) return json({ ok: false, error: "webhooks_not_ready" }, 503);

  const verdict = await verifySignature(
    secret, timestamp, raw.text, signature, Math.floor(Date.now() / 1000)
  );
  if (!verdict.ok) {
    return json({
      ok: false,
      error: verdict.reason === "timestamp" ? "timestamp_out_of_range" : "invalid_signature"
    }, 401);
  }
  if (!idempotencyKey) {
    const bodyHash = toHex(await crypto.subtle.digest("SHA-256", encoder.encode(raw.text)));
    const derived = toHex(await crypto.subtle.digest(
      "SHA-256", encoder.encode(`${endpointId}:${signature.trim().toLowerCase()}:${bodyHash}`)));
    idempotencyKey = `derived:${derived}`;
  }

  const subscribed = Array.isArray(endpoint.event_types)
    && endpoint.event_types.includes(validated.eventType);
  if (!subscribed) {
    await sb(deps, cfg, "/rest/v1/webhook_deliveries", {
      method: "POST",
      body: JSON.stringify({
        user_id: endpoint.user_id, direction: "inbound", endpoint_id: endpoint.id,
        event_type: validated.eventType, status: "ignored",
        last_error: "event_not_subscribed"
      })
    }).catch(() => {});
    return json({ ok: true, ignored: true, reason: "event_not_subscribed" }, 202);
  }

  const eventInsert = await sb(deps, cfg, "/rest/v1/webhook_events", {
    method: "POST",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify({
      endpoint_id: endpoint.id,
      user_id: endpoint.user_id,
      event_type: validated.eventType,
      payload: validated.payload,
      idempotency_key: idempotencyKey
    })
  });
  if (!eventInsert.ok) {
    // Unique (endpoint_id, idempotency_key) -> duplicate delivery, ack it
    // without re-running hooks (no double CRM leads).
    if (eventInsert.status === 409) {
      const existing = await sb(deps, cfg,
        `/rest/v1/webhook_events?select=id&endpoint_id=eq.${encodeURIComponent(endpoint.id)}&idempotency_key=eq.${encodeURIComponent(idempotencyKey)}&limit=1`);
      const existingId = Array.isArray(existing.body) ? existing.body[0]?.id : null;
      return json({ ok: true, duplicate: true, eventId: existingId }, 200);
    }
    return json({ ok: false, error: "event_store_failed" }, 502);
  }
  const eventRow = Array.isArray(eventInsert.body) ? eventInsert.body[0] : null;

  await sb(deps, cfg, "/rest/v1/webhook_deliveries", {
    method: "POST",
    body: JSON.stringify({
      user_id: endpoint.user_id, direction: "inbound", endpoint_id: endpoint.id,
      event_id: eventRow?.id || null, event_type: validated.eventType,
      status: "received", attempts: 1
    })
  }).catch(() => {});

  const actions = await runInboundHooks(
    deps, cfg, endpoint, eventRow, validated.eventType, validated.data, validated.payload
  );
  if (actions.crm === "failed") {
    // Do not ack a lost lead: remove the stored event so the sender's
    // retry is not swallowed by idempotency dedupe, and ask for retry.
    if (eventRow?.id) {
      await sb(deps, cfg, `/rest/v1/webhook_events?id=eq.${encodeURIComponent(eventRow.id)}`,
        { method: "DELETE" }).catch(() => {});
    }
    return json({ ok: false, error: "crm_lead_store_failed", retry: true, actions }, 503);
  }
  return json({ ok: true, eventId: eventRow?.id || null, eventType: validated.eventType, actions }, 202);
}

// ---------------------------------------------------------------------------
// Signed-in CRUD API (owner-scoped on every query)
// ---------------------------------------------------------------------------

async function readJsonBody(request) {
  const raw = await readBodyCapped(request, 8192);
  if (raw.tooLarge) return { error: "payload_too_large", status: 413 };
  try {
    const body = JSON.parse(raw.text || "{}");
    return body && typeof body === "object" && !Array.isArray(body)
      ? { body }
      : { error: "invalid_payload", status: 400 };
  } catch {
    return { error: "invalid_json", status: 400 };
  }
}

async function handleEndpoints(request, env, deps, cfg, user, id, action) {
  const { json } = deps;
  const owner = encodeURIComponent(user.id);

  if (!id && request.method === "GET") {
    const res = await sb(deps, cfg,
      `/rest/v1/webhook_endpoints?select=${ENDPOINT_COLUMNS}&user_id=eq.${owner}&order=created_at.desc&limit=50`);
    if (!res.ok || !Array.isArray(res.body)) return json({ ok: false, error: "endpoints_unavailable" }, 502);
    return json({ ok: true, endpoints: res.body.map(row => publicEndpoint(row, request)) });
  }

  if (!id && request.method === "POST") {
    const parsed = await readJsonBody(request);
    if (parsed.error) return json({ ok: false, error: parsed.error }, parsed.status);
    const name = cleanName(parsed.body.name);
    const eventTypes = cleanEventTypes(parsed.body.eventTypes ?? parsed.body.event_types);
    if (!name) return json({ ok: false, error: "name_required" }, 400);
    if (!eventTypes) return json({ ok: false, error: "event_types_required" }, 400);
    const count = await sb(deps, cfg,
      `/rest/v1/webhook_endpoints?select=id&user_id=eq.${owner}&limit=${MAX_ENDPOINTS_PER_USER + 1}`);
    if (Array.isArray(count.body) && count.body.length >= MAX_ENDPOINTS_PER_USER) {
      return json({ ok: false, error: "endpoint_limit_reached", limit: MAX_ENDPOINTS_PER_USER }, 403);
    }
    const secret = generateWebhookSecret();
    const inserted = await sb(deps, cfg, "/rest/v1/webhook_endpoints", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({
        user_id: user.id,
        name,
        secret_hash: await hashSecret(secret),
        secret_hint: maskSecret(secret),
        event_types: eventTypes,
        enabled: true,
        email_draft_enabled: parsed.body.emailDraftEnabled === true
      })
    });
    const row = Array.isArray(inserted.body) ? inserted.body[0] : null;
    if (!inserted.ok || !row) return json({ ok: false, error: "endpoint_create_failed" }, 502);
    // Best-effort concurrent-limit enforcement: recount after insert; if a
    // parallel create pushed us over the cap, roll back our own row.
    // Residual: a brief overshoot window exists between insert and recount
    // (PostgREST has no advisory-lock insert); the cap is eventually exact.
    const recount = await sb(deps, cfg,
      `/rest/v1/webhook_endpoints?select=id&user_id=eq.${owner}&order=created_at.asc&limit=${MAX_ENDPOINTS_PER_USER + 5}`);
    if (Array.isArray(recount.body) && recount.body.length > MAX_ENDPOINTS_PER_USER
        && recount.body.slice(MAX_ENDPOINTS_PER_USER).some(r => r.id === row.id)) {
      await sb(deps, cfg,
        `/rest/v1/webhook_endpoints?id=eq.${encodeURIComponent(row.id)}&user_id=eq.${owner}`,
        { method: "DELETE" }).catch(() => {});
      return json({ ok: false, error: "endpoint_limit_reached", limit: MAX_ENDPOINTS_PER_USER }, 403);
    }
    const secretInsert = await sb(deps, cfg, "/rest/v1/webhook_secrets", {
      method: "POST",
      body: JSON.stringify({ endpoint_id: row.id, user_id: user.id, secret })
    });
    if (!secretInsert.ok) {
      // Roll back so a secretless endpoint is never left behind.
      await sb(deps, cfg,
        `/rest/v1/webhook_endpoints?id=eq.${encodeURIComponent(row.id)}&user_id=eq.${owner}`,
        { method: "DELETE" }).catch(() => {});
      return json({ ok: false, error: "endpoint_create_failed" }, 502);
    }
    return json({
      ok: true,
      endpoint: publicEndpoint(row, request),
      secret,
      secretShownOnce: true
    }, 201);
  }

  if (id && action === "rotate" && request.method === "POST") {
    const secret = generateWebhookSecret();
    const patched = await sb(deps, cfg,
      `/rest/v1/webhook_endpoints?id=eq.${encodeURIComponent(id)}&user_id=eq.${owner}`,
      {
        method: "PATCH",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({
          secret_hash: await hashSecret(secret),
          secret_hint: maskSecret(secret),
          rotated_at: new Date().toISOString(),
          updated_at: new Date().toISOString()
        })
      });
    const row = Array.isArray(patched.body) ? patched.body[0] : null;
    if (!patched.ok) return json({ ok: false, error: "rotate_failed" }, 502);
    if (!row) return json({ ok: false, error: "endpoint_not_found" }, 404);
    const upserted = await sb(deps, cfg, "/rest/v1/webhook_secrets?on_conflict=endpoint_id", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates" },
      body: JSON.stringify({ endpoint_id: row.id, user_id: user.id, secret, updated_at: new Date().toISOString() })
    });
    if (!upserted.ok) return json({ ok: false, error: "rotate_failed" }, 502);
    // Old secret stops working immediately (no grace window in Phase 1).
    return json({ ok: true, endpoint: publicEndpoint(row, request), secret, secretShownOnce: true });
  }

  if (id && request.method === "PATCH") {
    const parsed = await readJsonBody(request);
    if (parsed.error) return json({ ok: false, error: parsed.error }, parsed.status);
    const updates = { updated_at: new Date().toISOString() };
    if (parsed.body.name !== undefined) {
      const name = cleanName(parsed.body.name);
      if (!name) return json({ ok: false, error: "name_required" }, 400);
      updates.name = name;
    }
    if (parsed.body.eventTypes !== undefined || parsed.body.event_types !== undefined) {
      const eventTypes = cleanEventTypes(parsed.body.eventTypes ?? parsed.body.event_types);
      if (!eventTypes) return json({ ok: false, error: "event_types_required" }, 400);
      updates.event_types = eventTypes;
    }
    if (typeof parsed.body.enabled === "boolean") updates.enabled = parsed.body.enabled;
    if (typeof parsed.body.emailDraftEnabled === "boolean") {
      updates.email_draft_enabled = parsed.body.emailDraftEnabled;
    }
    const patched = await sb(deps, cfg,
      `/rest/v1/webhook_endpoints?select=${ENDPOINT_COLUMNS}&id=eq.${encodeURIComponent(id)}&user_id=eq.${owner}`,
      {
        method: "PATCH",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify(updates)
      });
    const row = Array.isArray(patched.body) ? patched.body[0] : null;
    if (!patched.ok) return json({ ok: false, error: "endpoint_update_failed" }, 502);
    if (!row) return json({ ok: false, error: "endpoint_not_found" }, 404);
    return json({ ok: true, endpoint: publicEndpoint(row, request) });
  }

  if (id && request.method === "DELETE") {
    const deleted = await sb(deps, cfg,
      `/rest/v1/webhook_endpoints?id=eq.${encodeURIComponent(id)}&user_id=eq.${owner}`,
      { method: "DELETE", headers: { Prefer: "return=representation" } });
    if (!deleted.ok) return json({ ok: false, error: "endpoint_delete_failed" }, 502);
    if (!Array.isArray(deleted.body) || deleted.body.length === 0) {
      return json({ ok: false, error: "endpoint_not_found" }, 404);
    }
    return json({ ok: true });
  }

  return json(
    { ok: false, code: "method_not_allowed", error: "method_not_allowed" },
    405,
    { Allow: action === "rotate" ? "POST, OPTIONS" : id ? "PATCH, DELETE, OPTIONS" : "GET, POST, OPTIONS" }
  );
}

async function handleOutbound(request, env, deps, cfg, user, id, action) {
  const { json } = deps;
  const owner = encodeURIComponent(user.id);

  if (!id && request.method === "GET") {
    const res = await sb(deps, cfg,
      `/rest/v1/webhook_outbound?select=${OUTBOUND_COLUMNS}&user_id=eq.${owner}&order=created_at.desc&limit=50`);
    if (!res.ok || !Array.isArray(res.body)) return json({ ok: false, error: "outbound_unavailable" }, 502);
    return json({ ok: true, outbound: res.body.map(publicOutbound) });
  }

  if (!id && request.method === "POST") {
    const parsed = await readJsonBody(request);
    if (parsed.error) return json({ ok: false, error: parsed.error }, parsed.status);
    const name = cleanName(parsed.body.name);
    const eventTypes = cleanEventTypes(parsed.body.eventTypes ?? parsed.body.event_types);
    const target = validateOutboundUrl(parsed.body.url);
    if (!name) return json({ ok: false, error: "name_required" }, 400);
    if (!eventTypes) return json({ ok: false, error: "event_types_required" }, 400);
    if (!target.ok) return json({ ok: false, error: "unsafe_url", reason: target.reason }, 400);
    const count = await sb(deps, cfg,
      `/rest/v1/webhook_outbound?select=id&user_id=eq.${owner}&limit=${MAX_OUTBOUND_PER_USER + 1}`);
    if (Array.isArray(count.body) && count.body.length >= MAX_OUTBOUND_PER_USER) {
      return json({ ok: false, error: "outbound_limit_reached", limit: MAX_OUTBOUND_PER_USER }, 403);
    }
    const secret = generateWebhookSecret();
    const inserted = await sb(deps, cfg, "/rest/v1/webhook_outbound", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({
        user_id: user.id,
        name,
        url: target.url,
        secret,
        secret_hash: await hashSecret(secret),
        secret_hint: maskSecret(secret),
        event_types: eventTypes,
        enabled: true,
        consecutive_failures: 0
      })
    });
    const row = Array.isArray(inserted.body) ? inserted.body[0] : null;
    if (!inserted.ok || !row) return json({ ok: false, error: "outbound_create_failed" }, 502);
    // Same best-effort concurrent-limit compensation as endpoints (see
    // residual note there): newest rows beyond the cap roll themselves back.
    const recount = await sb(deps, cfg,
      `/rest/v1/webhook_outbound?select=id&user_id=eq.${owner}&order=created_at.asc&limit=${MAX_OUTBOUND_PER_USER + 5}`);
    if (Array.isArray(recount.body) && recount.body.length > MAX_OUTBOUND_PER_USER
        && recount.body.slice(MAX_OUTBOUND_PER_USER).some(r => r.id === row.id)) {
      await sb(deps, cfg,
        `/rest/v1/webhook_outbound?id=eq.${encodeURIComponent(row.id)}&user_id=eq.${owner}`,
        { method: "DELETE" }).catch(() => {});
      return json({ ok: false, error: "outbound_limit_reached", limit: MAX_OUTBOUND_PER_USER }, 403);
    }
    return json({
      ok: true,
      outbound: publicOutbound(row),
      secret,
      secretShownOnce: true
    }, 201);
  }

  if (id && action === "rotate" && request.method === "POST") {
    const secret = generateWebhookSecret();
    const patched = await sb(deps, cfg,
      `/rest/v1/webhook_outbound?id=eq.${encodeURIComponent(id)}&user_id=eq.${owner}`,
      {
        method: "PATCH",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({
          secret,
          secret_hash: await hashSecret(secret),
          secret_hint: maskSecret(secret),
          rotated_at: new Date().toISOString(),
          updated_at: new Date().toISOString()
        })
      });
    const row = Array.isArray(patched.body) ? patched.body[0] : null;
    if (!patched.ok) return json({ ok: false, error: "rotate_failed" }, 502);
    if (!row) return json({ ok: false, error: "outbound_not_found" }, 404);
    return json({ ok: true, outbound: publicOutbound(row), secret, secretShownOnce: true });
  }

  if (id && action === "test" && request.method === "POST") {
    if (deps.allowRateLimit
        && !await deps.allowRateLimit(env, "webhook_test", user.id, 60_000, 10)) {
      return json({ ok: false, error: "rate_limited" }, 429);
    }
    const found = await sb(deps, cfg,
      `/rest/v1/webhook_outbound?select=id,enabled&id=eq.${encodeURIComponent(id)}&user_id=eq.${owner}&limit=1`);
    const outbound = Array.isArray(found.body) ? found.body[0] : null;
    if (!outbound) return json({ ok: false, error: "outbound_not_found" }, 404);
    if (outbound.enabled === false) return json({ ok: false, error: "outbound_disabled" }, 403);
    const queued = await sb(deps, cfg, "/rest/v1/webhook_deliveries", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({
        user_id: user.id,
        direction: "outbound",
        outbound_id: id,
        event_type: "test.ping",
        status: "pending",
        payload: {
          type: "test.ping",
          data: { message: "JEVEXA webhook test", sentAt: new Date().toISOString() }
        },
        next_attempt_at: new Date().toISOString()
      })
    });
    const delivery = Array.isArray(queued.body) ? queued.body[0] : null;
    if (!queued.ok || !delivery) return json({ ok: false, error: "test_queue_failed" }, 502);
    const result = await attemptOutboundDelivery(deps, cfg, delivery);
    return json({ ok: result.status === "delivered", delivery: result });
  }

  if (id && request.method === "PATCH") {
    const parsed = await readJsonBody(request);
    if (parsed.error) return json({ ok: false, error: parsed.error }, parsed.status);
    const updates = { updated_at: new Date().toISOString() };
    if (parsed.body.name !== undefined) {
      const name = cleanName(parsed.body.name);
      if (!name) return json({ ok: false, error: "name_required" }, 400);
      updates.name = name;
    }
    if (parsed.body.url !== undefined) {
      const target = validateOutboundUrl(parsed.body.url);
      if (!target.ok) return json({ ok: false, error: "unsafe_url", reason: target.reason }, 400);
      updates.url = target.url;
    }
    if (parsed.body.eventTypes !== undefined || parsed.body.event_types !== undefined) {
      const eventTypes = cleanEventTypes(parsed.body.eventTypes ?? parsed.body.event_types);
      if (!eventTypes) return json({ ok: false, error: "event_types_required" }, 400);
      updates.event_types = eventTypes;
    }
    if (typeof parsed.body.enabled === "boolean") {
      updates.enabled = parsed.body.enabled;
      // Manual re-enable after auto-disable starts with a clean counter.
      if (parsed.body.enabled) updates.consecutive_failures = 0;
    }
    const patched = await sb(deps, cfg,
      `/rest/v1/webhook_outbound?select=${OUTBOUND_COLUMNS}&id=eq.${encodeURIComponent(id)}&user_id=eq.${owner}`,
      {
        method: "PATCH",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify(updates)
      });
    const row = Array.isArray(patched.body) ? patched.body[0] : null;
    if (!patched.ok) return json({ ok: false, error: "outbound_update_failed" }, 502);
    if (!row) return json({ ok: false, error: "outbound_not_found" }, 404);
    return json({ ok: true, outbound: publicOutbound(row) });
  }

  if (id && request.method === "DELETE") {
    const deleted = await sb(deps, cfg,
      `/rest/v1/webhook_outbound?id=eq.${encodeURIComponent(id)}&user_id=eq.${owner}`,
      { method: "DELETE", headers: { Prefer: "return=representation" } });
    if (!deleted.ok) return json({ ok: false, error: "outbound_delete_failed" }, 502);
    if (!Array.isArray(deleted.body) || deleted.body.length === 0) {
      return json({ ok: false, error: "outbound_not_found" }, 404);
    }
    return json({ ok: true });
  }

  return json(
    { ok: false, code: "method_not_allowed", error: "method_not_allowed" },
    405,
    { Allow: action === "rotate" || action === "test" ? "POST, OPTIONS" : id ? "PATCH, DELETE, OPTIONS" : "GET, POST, OPTIONS" }
  );
}

async function handleDeliveries(request, env, deps, cfg, user, id, action) {
  const { json } = deps;
  const owner = encodeURIComponent(user.id);
  if (id && action === "retry" && request.method === "POST") {
    if (deps.allowRateLimit
        && !await deps.allowRateLimit(env, "webhook_test", user.id, 60_000, 10)) {
      return json({ ok: false, error: "rate_limited" }, 429);
    }
    const found = await sb(deps, cfg,
      `/rest/v1/webhook_deliveries?select=id,direction,status,attempts&id=eq.${encodeURIComponent(id)}&user_id=eq.${owner}&limit=1`);
    const delivery = Array.isArray(found.body) ? found.body[0] : null;
    if (!delivery) return json({ ok: false, error: "delivery_not_found" }, 404);
    if (delivery.direction !== "outbound"
        || !["pending", "retrying", "dead"].includes(delivery.status)) {
      return json({ ok: false, error: "delivery_not_retryable", status: delivery.status }, 409);
    }
    const reset = await sb(deps, cfg,
      `/rest/v1/webhook_deliveries?id=eq.${encodeURIComponent(id)}&user_id=eq.${owner}`,
      {
        method: "PATCH",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({
          status: "pending",
          // A dead delivery gets a fresh attempt budget; a retrying one
          // keeps its count so retry-now cannot loop forever.
          ...(delivery.status === "dead" ? { attempts: 0 } : {}),
          next_attempt_at: new Date().toISOString(),
          updated_at: new Date().toISOString()
        })
      });
    const row = Array.isArray(reset.body) ? reset.body[0] : null;
    if (!reset.ok || !row) return json({ ok: false, error: "deliveries_unavailable" }, 502);
    const result = await attemptOutboundDelivery(deps, cfg, row);
    return json({ ok: result.status === "delivered", delivery: result });
  }
  if (id || request.method !== "GET") {
    return json({ ok: false, code: "method_not_allowed", error: "method_not_allowed" }, 405,
      { Allow: id ? "POST, OPTIONS" : "GET, OPTIONS" });
  }
  const params = new URL(request.url).searchParams;
  const limit = Math.min(100, Math.max(1, Number(params.get("limit")) || 50));
  const offset = Math.min(10000, Math.max(0, Math.floor(Number(params.get("offset")) || 0)));
  let path = `/rest/v1/webhook_deliveries?select=${DELIVERY_COLUMNS}`
    + `&user_id=eq.${owner}&order=created_at.desc&limit=${limit + 1}&offset=${offset}`;
  const direction = params.get("direction");
  if (direction === "inbound" || direction === "outbound") path += `&direction=eq.${direction}`;
  const status = params.get("status");
  if (["pending", "sending", "retrying", "delivered", "received", "ignored", "dead"].includes(status)) {
    path += `&status=eq.${status}`;
  }
  const eventType = params.get("eventType") || params.get("event_type");
  if (EVENT_TYPES.includes(eventType)) path += `&event_type=eq.${encodeURIComponent(eventType)}`;
  const res = await sb(deps, cfg, path);
  if (!res.ok || !Array.isArray(res.body)) return json({ ok: false, error: "deliveries_unavailable" }, 502);
  const hasMore = res.body.length > limit;
  return json({
    ok: true,
    deliveries: res.body.slice(0, limit),
    pagination: { limit, offset, hasMore, nextOffset: hasMore ? offset + limit : null }
  });
}

async function handleUsage(request, deps, cfg, user) {
  const { json } = deps;
  if (request.method !== "GET") return json({ ok: false, code: "method_not_allowed", error: "method_not_allowed" }, 405, { Allow: "GET, OPTIONS" });
  try {
    const usage = await outboundUsage(deps, cfg, user.id);
    return json({ ok: true, usage });
  } catch (err) {
    if (err instanceof WebhooksNotReady) throw err;
    return json({ ok: false, error: "usage_unavailable" }, 502);
  }
}

/**
 * Router for /api/webhooks/* (except the existing /api/webhooks/polar,
 * which worker.js keeps routing to polar.mjs). Never throws: a webhook
 * failure must not break any other route.
 */
export async function handleWebhooks(request, env, rawDeps) {
  const json = (data, status, headers) => rawDeps.json(enrichWebhookError(data), status, headers);
  const deps = { ...rawDeps, json };
  try {
    if (!webhooksEnabled(env)) {
      return json({ ok: false, error: "webhooks_not_enabled" }, 503);
    }
    const pathname = new URL(request.url).pathname.replace(/\/+$/, "") || "/";
    const parts = pathname.split("/").filter(Boolean); // ["api","webhooks",...]
    const section = parts[2] || "";
    const id = parts[3] && UUID_PATTERN.test(parts[3]) ? parts[3] : null;
    const action = parts[4] || null;
    if (parts[3] && !id) return json({ ok: false, error: "not_found" }, 404);

    if (section === "inbound") {
      if (!id || action) return json({ ok: false, error: "endpoint_not_found" }, 404);
      return await handleInbound(request, env, deps, id);
    }
    if (!["endpoints", "outbound", "deliveries", "usage"].includes(section)) {
      return json({ ok: false, error: "not_found" }, 404);
    }
    if (section === "usage" && id) return json({ ok: false, error: "not_found" }, 404);
    if (section === "deliveries" && id && action !== "retry") return json({ ok: false, error: "not_found" }, 404);

    let cfg;
    try {
      cfg = deps.getSupabaseConfig(env);
    } catch {
      return json({ ok: false, error: "webhooks_not_ready" }, 503);
    }
    let user;
    try {
      user = await deps.getAuthenticatedUser(request, cfg);
    } catch {
      return json({ ok: false, error: "auth_unavailable" }, 503);
    }
    if (!user) return json({ ok: false, error: "sign_in_required" }, 401);

    if (section === "endpoints") return await handleEndpoints(request, env, deps, cfg, user, id, action);
    if (section === "outbound") return await handleOutbound(request, env, deps, cfg, user, id, action);
    if (section === "usage") return await handleUsage(request, deps, cfg, user);
    return await handleDeliveries(request, env, deps, cfg, user, id, action);
  } catch (err) {
    if (err instanceof WebhooksNotReady) {
      return json({ ok: false, error: "webhooks_not_ready" }, 503);
    }
    console.error(JSON.stringify({
      type: "webhook_error",
      reason: String(err?.message || "error").slice(0, 120)
    }));
    return json({ ok: false, error: "webhooks_unavailable" }, 502);
  }
}
