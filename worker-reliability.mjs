/**
 * worker-reliability.mjs — quality-preserving reliability primitives for
 * the JEVEXA Worker chat path.
 *
 * Scope / non-goals:
 * - Nothing here charges customers, changes prices/credits, or alters
 *   settlement amounts. Partial-generation accounting is metadata only;
 *   charging for a partial reply remains an owner/billing decision.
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

export function createRetryBudget(maxAttempts = CHAT_RETRY_BUDGET) {
  const max = Number.isSafeInteger(maxAttempts) && maxAttempts > 0
    ? maxAttempts : CHAT_RETRY_BUDGET;
  let used = 0;
  const byProvider = {};
  return Object.freeze({
    max,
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
          openUntil: s.openUntil || null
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
 * did not complete (client disconnect, provider failure after tokens).
 * Current behaviour — full reservation release, 0 credits charged — is
 * preserved and stated explicitly. `estimatedPartialCredits` is what a
 * partial-settle policy *would* have charged for the emitted output
 * under the existing credit formula; it is recorded so the owner can
 * decide with real numbers. Charging it requires explicit billing
 * approval and a settlement-path change; nothing here does that.
 */
export function partialGenerationAccounting({
  emittedChars = 0,
  tokenEvents = 0,
  estimatedPartialCredits = null,
  providerCostUsd = null,
  outcome = "partial_failed"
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
    chargedCredits: 0,
    reservationReleased: true,
    billingChangeRequiresApproval: true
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
