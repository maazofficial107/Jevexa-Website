/**
 * worker-reliability.mjs — quality-preserving reliability primitives for
 * the JEVEXA Worker chat path.
 *
 * Scope / non-goals:
 * - Nothing here charges customers or changes prices/credits rates.
 *   The r150 partial-settlement / search-cap planners below only bound
 *   a settlement the Worker performs through the existing atomic
 *   jevexa_credit_settle RPC (owner-authorised 2026-12-31): delivered
 *   streamed output is charged token-based capped at the reserve,
 *   nothing delivered or a provider failure settles 0 (full release).
 * - Retry budget + circuit breaker only stop *additional* provider
 *   attempts that are very likely to fail the same way (or that exceed a
 *   generous per-request attempt cap). They never downgrade the model,
 *   reasoning level, or search capability of an attempt that does run;
 *   existing fallback/degraded-capability disclosure stays authoritative.
 * - Telemetry sequencing makes log loss *detectable* (sequence gaps per
 *   isolate in an export). It does not make log-only telemetry durable;
 *   that still needs the finance-ledger write path (migration #26).
 * - The in-flight guard is a same-isolate duplicate suppressor only.
 *   The authoritative duplicate protection remains the credit
 *   reservation RPC + unique (user_id, request_id) in Postgres.
 *
 * No dependencies, no Node APIs, no I/O. Safe to import from the Worker.
 */

/* ------------------------------------------------------------------ */
/* Retry budget                                                        */
/* ------------------------------------------------------------------ */

/**
 * Per-request provider-attempt budget. One unit = one dispatched
 * provider HTTP attempt (including search/thinking-strip retries and
 * model failovers). The default chat budget is deliberately generous:
 * a healthy cascade uses 1-3 attempts; the cap only bites pathological
 * failover chains that would otherwise burn provider cost across every
 * model of every provider for a single user message.
 */
export const CHAT_RETRY_BUDGET = 8;
export const GUEST_RETRY_BUDGET = 6;

export const TOOL_RETRY_BUDGET = 8;
export const SUPPORT_RETRY_BUDGET = 6;

export function createRetryBudget(maxAttempts = CHAT_RETRY_BUDGET, { circuitBreakerManaged = false, circuitProviders = null } = {}) {
  const max = Number.isSafeInteger(maxAttempts) && maxAttempts > 0
    ? maxAttempts : CHAT_RETRY_BUDGET;
  let used = 0;
  const byProvider = {};
  return Object.freeze({
    max,
    /**
     * True for tool/guest/support cascades: the provider execute wrappers
     * apply circuit-breaker allow/record discipline for these budgets.
     * Chat leaves it false because runProviderCascade manages the breaker
     * itself (fallback disclosure); double-managing would consume the
     * half-open probe twice and double-count failures.
     */
    circuitBreakerManaged: circuitBreakerManaged === true,
    /**
     * Providers this cascade can actually run (null = every keyed
     * provider). Fail-open checks this list: a cascade that can only
     * run one provider (e.g. OCR with an attached file is Gemini-only)
     * must still try it when its breaker is open.
     */
    circuitProviders: Array.isArray(circuitProviders) && circuitProviders.length
      ? Object.freeze(circuitProviders.map(name => String(name).toLowerCase()))
      : null,
    /** Consume one attempt; false when the budget is exhausted. */
    consume(provider = "unknown") {
      if (used >= max) return false;
      used += 1;
      const key = String(provider || "unknown").toLowerCase().slice(0, 32);
      byProvider[key] = (byProvider[key] || 0) + 1;
      return true;
    },
    get used() { return used; },
    get remaining() { return Math.max(0, max - used); },
    get exhausted() { return used >= max; },
    snapshot() {
      return { max, used, remaining: Math.max(0, max - used), byProvider: { ...byProvider } };
    }
  });
}

/* ------------------------------------------------------------------ */
/* Bounded Retry-After / backoff / cascade deadline (B34)              */
/* ------------------------------------------------------------------ */

/**
 * Hard bounds so a provider header can never stall a request: a parsed
 * Retry-After is capped at 60s for observability, and the actual
 * in-request wait before another attempt is capped far lower. When a
 * provider asks for a wait longer than the in-request cap, callers must
 * NOT wait the cap and then hammer the same provider anyway — they stop
 * intra-provider failover and let the cross-provider cascade proceed.
 */
export const RETRY_AFTER_PARSE_CAP_MS = 60_000;
export const MAX_RETRY_WAIT_MS = 1_500;
export const RETRY_BACKOFF_BASE_MS = 60;
export const CHAT_CASCADE_DEADLINE_MS = 120_000;
export const GUEST_CASCADE_DEADLINE_MS = 60_000;
export const TOOL_CASCADE_DEADLINE_MS = 90_000;
/**
 * Server cascade deadlines (CG-M1). Client abort timers for these
 * surfaces MUST exceed the matching server deadline, otherwise a
 * slow-but-successful generation is aborted client-side first and the
 * guest try / credit hold is consumed with no output delivered.
 * Signed-in Content Generation uses the tool deadline (90s); guest
 * chat/content use the guest deadline (60s). Responses surface
 * `serverDeadlineMs` so the client can stay coherent.
 */
export const SERVER_DEADLINES_MS = Object.freeze({
  chat: CHAT_CASCADE_DEADLINE_MS,
  guest: GUEST_CASCADE_DEADLINE_MS,
  guestContent: GUEST_CASCADE_DEADLINE_MS,
  tool: TOOL_CASCADE_DEADLINE_MS,
  content: TOOL_CASCADE_DEADLINE_MS
});

/** Parse a Retry-After header (delta-seconds or HTTP-date). Null if invalid. */
export function parseRetryAfterMs(value, { nowMs = Date.now(), capMs = RETRY_AFTER_PARSE_CAP_MS } = {}) {
  if (value === null || value === undefined) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  const cap = Number.isFinite(capMs) && capMs > 0 ? capMs : RETRY_AFTER_PARSE_CAP_MS;
  if (/^\d+$/.test(raw)) {
    return Math.min(cap, Number(raw) * 1000);
  }
  if (/^[+-]?[\d.]+$/.test(raw)) return null; // negative/fractional seconds invalid
  const when = Date.parse(raw);
  if (!Number.isFinite(when)) return null;
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  return Math.min(cap, Math.max(0, when - now));
}

/**
 * Wait before the next intra-provider attempt: exponential backoff
 * (base * 2^attempt) plus jitter up to the base, floored by a parsed
 * Retry-After, always within [0, MAX_RETRY_WAIT_MS].
 */
export function retryBackoffMs({
  attempt = 0,
  retryAfterMs = null,
  baseMs = RETRY_BACKOFF_BASE_MS,
  capMs = MAX_RETRY_WAIT_MS,
  random = Math.random
} = {}) {
  const base = Number.isFinite(baseMs) && baseMs > 0 ? baseMs : RETRY_BACKOFF_BASE_MS;
  const cap = Number.isFinite(capMs) && capMs > 0 ? capMs : MAX_RETRY_WAIT_MS;
  const step = Number.isSafeInteger(attempt) && attempt > 0 ? Math.min(attempt, 10) : 0;
  const jitter = Math.floor(base * Math.min(0.999, Math.max(0, Number(random()) || 0)));
  const backoff = base * (2 ** step) + jitter;
  const floor = Number.isFinite(retryAfterMs) && retryAfterMs > 0 ? retryAfterMs : 0;
  return Math.min(cap, Math.max(backoff, floor));
}

/**
 * Global cascade deadline shared across providers for one request. It
 * only gates *starting* a new provider attempt; an attempt already in
 * flight keeps its own provider timeout profile and is never cut off
 * mid-generation by this deadline.
 */
export function createCascadeDeadline({ budgetMs = CHAT_CASCADE_DEADLINE_MS, now = () => Date.now() } = {}) {
  const budget = Number.isFinite(budgetMs) && budgetMs > 0 ? budgetMs : CHAT_CASCADE_DEADLINE_MS;
  const startedAt = now();
  return Object.freeze({
    budgetMs: budget,
    remainingMs() { return Math.max(0, budget - (now() - startedAt)); },
    expired() { return now() - startedAt >= budget; },
    snapshot() {
      return { budgetMs: budget, elapsedMs: Math.max(0, now() - startedAt), remainingMs: this.remainingMs() };
    }
  });
}

/* ------------------------------------------------------------------ */
/* Provider failure classification (B33 safety, B07 invalid model)     */
/* ------------------------------------------------------------------ */

const SAFETY_TEXT = /content[_ ]?filter|content[_ ]?policy|moderation|safety[_ ]?(blocked|block|filter|violation|rejection)|blocked by (our |the )?(safety|moderation)|policy violation|harmful content/i;
const INVALID_MODEL_TEXT = /model[_ ]?not[_ ]?found|invalid model|no endpoints found|unknown model|model .* does not exist|not a valid model/i;
const ZERO_QUOTA_TEXT = /quota.*(limit[: ]*0|exceeded)|limit[: ]*0\b|free tier.*exhausted/i;

// Gemini safety finish reasons (streaming and non-streaming) plus the
// OpenAI-compatible content_filter. RECITATION/LANGUAGE/OTHER are not
// safety blocks and stay failover-eligible.
const SAFETY_FINISH_REASONS = new Set([
  "content_filter", "safety", "blocklist", "prohibited_content", "spii",
  "image_safety", "image_prohibited_content"
]);

/**
 * One consistent failure taxonomy for Gemini/Groq/OpenRouter:
 * - safety: explicit classification, NO failover anywhere (another
 *   provider must not be used to route around a safety rejection),
 *   never trips the circuit breaker.
 * - payment_required (402) / auth (401/403): the account, not the
 *   model, is the problem — stop intra-provider model failover, allow
 *   the cross-provider cascade.
 * - invalid_model: traced as such (B07 observability), failover allowed.
 * - rate_limit / provider_unavailable / bad_request: failover allowed
 *   within budget + deadline.
 */
export function classifyProviderFailure({ status = 0, finishReason = "", blockReason = "", errorText = "" } = {}) {
  const code = Number(status) || 0;
  const reason = String(finishReason || "").toLowerCase();
  const text = String(errorText || "").slice(0, 500);
  const base = {
    kind: "provider_error", safetyBlocked: false, invalidModel: false,
    paymentRequired: false, authError: false, rateLimit: false, zeroQuota: false,
    intraProviderFailover: true, crossProviderFailover: true
  };
  // A Gemini promptFeedback.blockReason means the prompt itself was
  // blocked before generation: safety, never fail over around it.
  const block = String(blockReason || "").trim().toLowerCase();
  if (SAFETY_FINISH_REASONS.has(reason)
    || (block !== "" && block !== "block_reason_unspecified")
    || SAFETY_TEXT.test(text)) {
    return { ...base, kind: "safety", safetyBlocked: true,
      intraProviderFailover: false, crossProviderFailover: false };
  }
  if (code === 402) {
    return { ...base, kind: "payment_required", paymentRequired: true, intraProviderFailover: false };
  }
  if (code === 401 || code === 403) {
    return { ...base, kind: "auth", authError: true, intraProviderFailover: false };
  }
  if (INVALID_MODEL_TEXT.test(text) || (code === 404 && /model/i.test(text))) {
    return { ...base, kind: "invalid_model", invalidModel: true };
  }
  if (code === 429) {
    return { ...base, kind: "rate_limit", rateLimit: true, zeroQuota: ZERO_QUOTA_TEXT.test(text) };
  }
  if (code === 404) return { ...base, kind: "invalid_model", invalidModel: true };
  if (code >= 500) return { ...base, kind: "provider_unavailable" };
  if (code === 400 || code === 422) return { ...base, kind: "bad_request" };
  return base;
}

/**
 * Mid-stream SSE error chunk (F8): providers can return HTTP 200 and then
 * carry an `error` object in the stream (OpenRouter/Groq style, Gemini
 * `error.code/message/status`). Parsing it as "empty" loses the
 * classification — a safety rejection could be retried on another
 * provider and a 402 could burn the whole model chain. Returns
 * { status, errorText, classification } or null when the chunk carries
 * no error. Error text is for classification only, never echoed to users.
 */
export function parseProviderStreamError(chunk) {
  const err = chunk?.error;
  if (!err || (typeof err !== "object" && typeof err !== "string")) return null;
  const parts = [
    typeof err?.code === "string" ? err.code : "",
    typeof err?.type === "string" ? err.type : "",
    typeof err?.status === "string" ? err.status : "",
    typeof err?.message === "string" ? err.message : "",
    typeof err === "string" ? err : ""
  ].filter(Boolean);
  const errorText = parts.join(" ").slice(0, 500);
  const numericCode = Number(err?.code);
  const status = Number.isInteger(numericCode) && numericCode >= 400 && numericCode <= 599
    ? numericCode : 502;
  if (!errorText && status === 502 && err?.code === undefined) return null;
  return {
    status,
    errorText,
    classification: classifyProviderFailure({ status, errorText })
  };
}

/**
 * Stream delta content as text (F7): OpenAI-compatible providers usually
 * send a string, but some send a parts array
 * ([{type:"text",text:"..."}]). Ignoring the array form silently drops
 * the reply and bills on a char estimate of an empty answer.
 */
export function deltaContentText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map(part => (typeof part?.text === "string"
        && (!part.type || part.type === "text" || part.type === "output_text")
        ? part.text : ""))
      .join("");
  }
  return "";
}

/**
 * Deterministic credit reconciliation state (B31/B36). "No charge" may
 * only be claimed when a release is proven; a timeout/settlement whose
 * ledger outcome is unknown stays held_unconfirmed with chargedCredits
 * null so the UI can say "reconciling" instead of guessing.
 */
export function creditReconciliationState({ outcome = "", released = false, chargedCredits = null, status = "" } = {}) {
  const o = String(outcome || "");
  if (o === "settled" && Number.isFinite(chargedCredits)) {
    return { state: "settled", chargedCredits, noChargeProven: chargedCredits === 0, reconciliationRequired: false };
  }
  if (released === true || o === "released") {
    return { state: "released", chargedCredits: 0, noChargeProven: true, reconciliationRequired: false };
  }
  if (o === "duplicate") {
    return {
      state: status === "settled" ? "duplicate_settled"
        : status === "released" ? "duplicate_released" : "duplicate_reserved",
      chargedCredits: null,
      noChargeProven: status === "released",
      reconciliationRequired: status !== "released"
    };
  }
  return { state: "held_unconfirmed", chargedCredits: null, noChargeProven: false, reconciliationRequired: true };
}

/* ------------------------------------------------------------------ */
/* Circuit breaker (per provider, per isolate)                         */
/* ------------------------------------------------------------------ */

/**
 * Consecutive-failure circuit breaker. Only provider-side failure
 * classes count (429 / 5xx / timeout / network); client aborts, safety
 * blocks and 4xx request errors never trip it, and any success resets
 * the streak. While open, callers skip to the next provider (existing
 * fallback disclosure applies). After the cooldown a single half-open
 * probe is allowed; probe success closes, probe failure re-opens.
 *
 * Callers must fail open when every provider is open: the breaker is a
 * cost/latency optimisation, never a reason to refuse a request that
 * might succeed.
 */
export function isCircuitFailure(result) {
  if (!result || result.ok) return false;
  if (result.aborted || result.safetyBlocked) return false;
  if (result.timedOut || result.networkError) return true;
  const status = Number(result.status) || 0;
  return status === 429 || status >= 500;
}

export function createCircuitBreaker({
  threshold = 10,
  cooldownMs = 20_000,
  now = () => Date.now()
} = {}) {
  const states = new Map(); // provider -> {streak, openUntil, probeInFlight}
  const stateFor = (provider) => {
    const key = String(provider || "unknown").toLowerCase();
    let s = states.get(key);
    if (!s) {
      s = { streak: 0, openUntil: 0, probeInFlight: false };
      states.set(key, s);
    }
    return s;
  };
  return Object.freeze({
    /** True when an attempt to this provider may proceed now. */
    allow(provider) {
      const s = stateFor(provider);
      if (!s.openUntil) return true;
      if (now() < s.openUntil) return false;
      if (s.probeInFlight) return false;
      s.probeInFlight = true; // half-open: exactly one probe
      return true;
    },
    recordSuccess(provider) {
      const s = stateFor(provider);
      s.streak = 0;
      s.openUntil = 0;
      s.probeInFlight = false;
    },
    recordFailure(provider, result) {
      const s = stateFor(provider);
      s.probeInFlight = false;
      if (!isCircuitFailure(result)) return;
      s.streak += 1;
      if (s.streak >= threshold) {
        s.openUntil = now() + cooldownMs;
      }
    },
    /**
     * Neutral exit (B35 probe leak): the admitted attempt ended without
     * provider-health evidence — missing API key, safety block, client
     * abort, partial stream, or a thrown runner. Always frees the
     * half-open probe slot; streak and open state are untouched, so a
     * neutral exit neither trips nor closes the breaker.
     */
    recordNeutral(provider) {
      const s = stateFor(provider);
      s.probeInFlight = false;
    },
    isOpen(provider) {
      const s = stateFor(provider);
      return Boolean(s.openUntil) && now() < s.openUntil;
    },
    snapshot() {
      const out = {};
      for (const [key, s] of states) {
        out[key] = {
          streak: s.streak,
          open: Boolean(s.openUntil) && now() < s.openUntil,
          openUntil: s.openUntil || null,
          probeInFlight: Boolean(s.probeInFlight)
        };
      }
      return out;
    },
    reset() { states.clear(); }
  });
}

/* ------------------------------------------------------------------ */
/* SSE heartbeat                                                       */
/* ------------------------------------------------------------------ */

/**
 * Periodic SSE comment heartbeat (`: heartbeat`). Comment lines are
 * ignored by the JEVEXA client parser (it only handles event:/data:)
 * and by spec-compliant EventSource, but they keep proxies/CDNs from
 * treating a long stored-media transfer or slow first token as a dead
 * connection. A failed heartbeat write means the client is gone:
 * onDisconnect fires once so the caller can abort provider work
 * instead of generating (and paying for) an answer nobody receives.
 */
export const SSE_HEARTBEAT_MS = 15_000;
export const SSE_HEARTBEAT_FRAME = ": heartbeat\n\n";

export function createSseHeartbeat({
  write,
  intervalMs = SSE_HEARTBEAT_MS,
  onDisconnect = null,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval
} = {}) {
  let timer = null;
  let stopped = false;
  let beats = 0;
  const stop = () => {
    stopped = true;
    if (timer !== null) {
      clearIntervalFn(timer);
      timer = null;
    }
  };
  const beat = async () => {
    if (stopped) return;
    try {
      await write(SSE_HEARTBEAT_FRAME);
      beats += 1;
    } catch {
      stop();
      try { onDisconnect?.(); } catch { /* caller cleanup must not throw */ }
    }
  };
  return Object.freeze({
    start() {
      if (timer !== null || stopped || typeof write !== "function") return;
      const ms = Number.isFinite(intervalMs) && intervalMs > 0
        ? intervalMs : SSE_HEARTBEAT_MS;
      timer = setIntervalFn(() => { void beat(); }, ms);
      // Node test processes must not be kept alive by a heartbeat;
      // Workers timers have no unref and ignore this.
      if (timer && typeof timer.unref === "function") timer.unref();
    },
    stop,
    beatNow: beat,
    get beats() { return beats; },
    get running() { return timer !== null && !stopped; }
  });
}

/* ------------------------------------------------------------------ */
/* Telemetry loss detection                                            */
/* ------------------------------------------------------------------ */

/**
 * Monotonic per-isolate sequence for finance/telemetry log events.
 * Every stamped event carries {telemetrySeq, telemetryIsolate}; an
 * offline export can then prove loss (missing sequence numbers for an
 * isolate) instead of silently under-counting provider cost. Counters
 * by event type ride along so a single surviving event also bounds how
 * many events of each type the isolate had emitted up to that point.
 */
export function createTelemetrySequencer(isolateId = "") {
  const isolate = typeof isolateId === "string" && isolateId
    ? isolateId.slice(0, 64)
    : (() => {
        try {
          if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
        } catch { /* fall through */ }
        return `iso-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      })();
  let seq = 0;
  let dropped = 0;
  const counts = {};
  return Object.freeze({
    isolate,
    stamp(type) {
      seq += 1;
      const key = String(type || "unknown").slice(0, 48);
      counts[key] = (counts[key] || 0) + 1;
      return {
        telemetrySeq: seq,
        telemetryIsolate: isolate,
        telemetryCounts: { ...counts },
        telemetryDropped: dropped
      };
    },
    /** Record an event that could not be emitted (e.g. log threw). */
    recordDropped(type) {
      dropped += 1;
      const key = String(type || "unknown").slice(0, 48);
      counts[`dropped:${key}`] = (counts[`dropped:${key}`] || 0) + 1;
      return dropped;
    },
    snapshot() {
      return { isolate, seq, dropped, counts: { ...counts } };
    }
  });
}

/**
 * Analyse stamped events from a log export for sequence loss.
 * Events without a stamp are counted separately (pre-sequencing logs);
 * gaps are only claimed within an isolate's observed [min, max] range,
 * so a partial export window is not misreported as loss at the edges.
 */
export function detectTelemetryGaps(events) {
  const byIsolate = new Map();
  let unstamped = 0;
  let stamped = 0;
  for (const event of Array.isArray(events) ? events : []) {
    const inner = event && typeof event === "object"
      ? (event.message && typeof event.message === "object" ? event.message
        : event.event && typeof event.event === "object" ? event.event : event)
      : null;
    const seq = inner?.telemetrySeq;
    const isolate = inner?.telemetryIsolate;
    if (!Number.isSafeInteger(seq) || seq <= 0 || typeof isolate !== "string" || !isolate) {
      unstamped += 1;
      continue;
    }
    stamped += 1;
    let seen = byIsolate.get(isolate);
    if (!seen) {
      seen = new Set();
      byIsolate.set(isolate, seen);
    }
    seen.add(seq);
  }
  let missingSequences = 0;
  const isolates = {};
  for (const [isolate, seen] of byIsolate) {
    const seqs = [...seen].sort((a, b) => a - b);
    const min = seqs[0];
    const max = seqs[seqs.length - 1];
    const missing = (max - min + 1) - seqs.length;
    missingSequences += missing;
    isolates[isolate] = { observed: seqs.length, min, max, missing };
  }
  return {
    stampedEvents: stamped,
    unstampedEvents: unstamped,
    isolateCount: byIsolate.size,
    missingSequences,
    lossDetected: missingSequences > 0,
    isolates
  };
}

/* ------------------------------------------------------------------ */
/* Partial-generation accounting (metadata only, no billing change)    */
/* ------------------------------------------------------------------ */

/**
 * Accurate accounting record for a generation that emitted tokens but
 * did not complete. r150 policy (owner-authorised): a client
 * disconnect after tokens were delivered partial-settles only the
 * delivered output (token-based, capped at the reserve); a provider
 * failure or nothing delivered releases in full and charges 0.
 */
export function partialGenerationAccounting({
  emittedChars = 0,
  tokenEvents = 0,
  estimatedPartialCredits = null,
  providerCostUsd = null,
  outcome = "partial_failed",
  chargedCredits = 0,
  reservationReleased = true
} = {}) {
  const chars = Number.isSafeInteger(emittedChars) && emittedChars > 0 ? emittedChars : 0;
  const events = Number.isSafeInteger(tokenEvents) && tokenEvents > 0 ? tokenEvents : 0;
  return Object.freeze({
    partialGeneration: chars > 0 || events > 0,
    outcome: String(outcome || "partial_failed").slice(0, 48),
    emittedChars: chars,
    tokenEvents: events,
    // Estimate only (chars/4), labelled as such; provider-measured
    // token counts for an aborted stream are usually unavailable.
    estimatedEmittedTokens: chars > 0 ? Math.ceil(chars / 4) : 0,
    estimatedPartialCredits:
      typeof estimatedPartialCredits === "number" && Number.isFinite(estimatedPartialCredits)
        ? estimatedPartialCredits : null,
    providerCostUsd:
      typeof providerCostUsd === "number" && Number.isFinite(providerCostUsd)
        ? providerCostUsd : null,
    chargedCredits:
      typeof chargedCredits === "number" && Number.isFinite(chargedCredits) && chargedCredits >= 0
        ? chargedCredits : 0,
    reservationReleased: reservationReleased === true,
    // r150 owner-authorised partial settlement: no further billing
    // approval gate; provider failures still charge 0.
    billingChangeRequiresApproval: false
  });
}

/* ------------------------------------------------------------------ */
/* Web-search claim release decision                                   */
/* ------------------------------------------------------------------ */

/**
 * A daily web-search claim may be released only when the search was
 * definitively not delivered as a grounded, settled search:
 * - provider/cascade failure, safety block, stored-media failure,
 *   abort/disconnect before settlement, or
 * - success via a non-grounded fallback (search degraded, no surcharge).
 * Never release after a grounded settled search (the settled usage row
 * is the quota record then) and never without the exact claim id this
 * request created (releasing "the latest claim" could free another
 * concurrent request's slot).
 */
export function shouldReleaseSearchClaim({ claimId = null, outcome = "", searchGrounded = false } = {}) {
  if (typeof claimId !== "string" || !claimId) return false;
  if (searchGrounded) return false;
  return [
    "failed", "partial_failed", "aborted", "disconnected",
    "safety_blocked", "chat_media_error", "degraded_success",
    "settlement_failed"
  ].includes(String(outcome || ""));
}

/** PostgREST response shapes that mean "RPC not applied yet". */
export function isMissingRpcResponse(status, body) {
  if (status === 404) return true;
  const code = typeof body?.code === "string" ? body.code : "";
  const message = typeof body?.message === "string" ? body.message : "";
  return code === "PGRST202"
    || /could not find the function|function .* does not exist|schema cache/i.test(message);
}

/* ------------------------------------------------------------------ */
/* Same-isolate in-flight duplicate guard                              */
/* ------------------------------------------------------------------ */

/**
 * Suppresses a concurrent duplicate of the same request id inside one
 * isolate (double-click / client retry racing itself). This is a
 * second layer only: cross-isolate duplicates are still caught by the
 * reservation RPC (signed-in) / atomic guest-try claim (guest), and a
 * guard entry always expires so a legitimate later retry is not
 * blocked forever by a crashed pump.
 */
export function createInFlightGuard({ ttlMs = 180_000, now = () => Date.now() } = {}) {
  const entries = new Map(); // key -> expiresAt
  const prune = () => {
    const t = now();
    for (const [key, expiresAt] of entries) {
      if (expiresAt <= t) entries.delete(key);
    }
  };
  return Object.freeze({
    /** Returns a release function, or null if already in flight. */
    acquire(key) {
      if (typeof key !== "string" || !key) return () => {};
      prune();
      if (entries.has(key)) return null;
      entries.set(key, now() + ttlMs);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        entries.delete(key);
      };
    },
    has(key) {
      prune();
      return entries.has(key);
    },
    get size() {
      prune();
      return entries.size;
    }
  });
}

/* ------------------------------------------------------------------ */
/* r150 Chatbot/Content backend planners (H1/H2/CB-M5/CB-M8)           */
/* ------------------------------------------------------------------ */

/**
 * Worst-case grounded queries one reply may run (reserve sizing).
 * The provider grounding tool exposes no max-queries parameter, so
 * billing/quota are capped to the reserved amount instead: queries
 * beyond the reserve are never charged and never counted, and the
 * settlement can therefore never reject into a free delivered reply.
 */
export const SEARCH_WORST_CASE_QUERIES = 3;

const nonNegInt = (value) =>
  Number.isSafeInteger(value) && value > 0 ? value : 0;

/**
 * H2: how many search queries to hold in the credit reservation
 * (p_search_count) BEFORE inference. Covers the worst case, capped
 * by the remaining daily quota headroom: Pro at 14/15 reserves 1
 * (the last search still works, settle caps to 1), 15/15 is not
 * allowed, 0/15 reserves the full worst case of 3. The reserve RPC
 * atomically re-checks used + in-flight + reserved <= daily limit,
 * so concurrent requests cannot over-claim the headroom.
 */
export function searchReservePlan({ dailyLimit = 0, usedToday = 0, worstCaseQueries = SEARCH_WORST_CASE_QUERIES } = {}) {
  const limit = nonNegInt(dailyLimit);
  const used = nonNegInt(usedToday);
  const worst = nonNegInt(worstCaseQueries) || SEARCH_WORST_CASE_QUERIES;
  const headroom = Math.max(0, limit - used);
  return Object.freeze({
    allowed: headroom > 0,
    headroom,
    reservedQueries: Math.min(worst, headroom)
  });
}

/**
 * H2/CB-M8: chargeable search queries at settlement — executed
 * queries (grounded or not, the provider cost was incurred and the
 * UI discloses +2 per query) capped to what was reserved/held, so
 * SQL settle quota/balance checks can never reject a delivered
 * reply into a free answer.
 */
export function capExecutedSearchQueries({ executedQueries = 0, reservedQueries = 0 } = {}) {
  return Math.min(nonNegInt(executedQueries), nonNegInt(reservedQueries));
}

/**
 * H1: partial settlement plan for a streamed reply the client
 * disconnected from after tokens were delivered.
 * - Nothing delivered => shouldSettle false (full release, 0).
 * - Otherwise settle only the delivered output: estimated output
 *   tokens (chars/4, provider counts are unavailable on abort) plus
 *   capped executed-search surcharge, with settleTokens reduced so
 *   the token charge can never exceed the reserved hold. The Worker
 *   computes exact credits via credit-policy and settles through the
 *   existing atomic/idempotent jevexa_credit_settle RPC.
 * Provider failures never reach this planner (full release, 0).
 */
export function partialSettlementPlan({
  deliveredChars = 0,
  tokenEvents = 0,
  rate = 1,
  reservedCredits = 0,
  executedSearchQueries = 0,
  reservedSearchQueries = 0,
  searchCreditPerQuery = 2
} = {}) {
  const chars = nonNegInt(deliveredChars);
  const events = nonNegInt(tokenEvents);
  const deliveredTokens = chars > 0 ? Math.ceil(chars / 4) : 0;
  const searchQueries = capExecutedSearchQueries({
    executedQueries: executedSearchQueries,
    reservedQueries: reservedSearchQueries
  });
  const safeRate = typeof rate === "number" && Number.isFinite(rate) && rate > 0 ? rate : 1;
  const cap = typeof reservedCredits === "number" && Number.isFinite(reservedCredits)
    ? Math.max(0, reservedCredits) : 0;
  const perQuery = typeof searchCreditPerQuery === "number"
    && Number.isFinite(searchCreditPerQuery) && searchCreditPerQuery >= 0
    ? searchCreditPerQuery : 2;
  if ((chars <= 0 && events <= 0) || cap < 0.1) {
    return Object.freeze({
      shouldSettle: false, deliveredTokens, settleTokens: 0,
      searchQueries: 0, capped: false
    });
  }
  // Search surcharge is held inside the reserve; if it alone would
  // exceed the cap, drop queries before touching delivered tokens.
  let queries = searchQueries;
  while (queries > 0 && queries * perQuery > cap - 0.1) queries -= 1;
  const tokenBudgetCredits = Math.max(0.1, cap - queries * perQuery);
  const maxTokensForCap = Math.floor((tokenBudgetCredits * 1000) / safeRate);
  const settleTokens = Math.max(1, Math.min(deliveredTokens || 1, maxTokensForCap || 1));
  return Object.freeze({
    shouldSettle: true,
    deliveredTokens,
    settleTokens,
    searchQueries: queries,
    capped: settleTokens < deliveredTokens || queries < searchQueries
  });
}

/**
 * Magic-byte image type detection for generated-image URL fetches
 * (and data URLs): the declared Content-Type / data-URL mime is
 * provider-controlled and must never be trusted. Returns the real
 * mime for PNG/JPEG/WebP signatures, else null (reject).
 */
export function detectImageMimeType(bytes) {
  if (!bytes || typeof bytes.length !== "number" || bytes.length < 3) return null;
  const b = bytes;
  if (b.length >= 8
    && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47
    && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) {
    return "image/png";
  }
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 12
    && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 // RIFF
    && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) { // WEBP
    return "image/webp";
  }
  return null;
}

/**
 * CB-M5 guest device cookie: `jevexa_guest_device=v1.<uuid>.<hmac-hex>`.
 * Parsing only validates shape; the Worker verifies the HMAC before
 * trusting the id. The id is a random pseudonymous allowance key —
 * no fingerprinting, no cross-site tracking, Path=/api/guest only.
 */
export const GUEST_DEVICE_COOKIE = "jevexa_guest_device";
export function parseGuestDeviceCookie(cookieHeader) {
  if (typeof cookieHeader !== "string" || !cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() !== GUEST_DEVICE_COOKIE) continue;
    const value = part.slice(eq + 1).trim();
    const match = value.match(
      /^v1\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([0-9a-f]{64})$/i);
    if (!match) return null;
    return { id: match[1].toLowerCase(), signature: match[2].toLowerCase() };
  }
  return null;
}
