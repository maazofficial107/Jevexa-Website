// JEVEXA welcome-credit queue: pure logic shared by the Worker bootstrap,
// the allocation cron and the pending banner. No I/O, no imports: every
// function is deterministic from its arguments so it is unit-testable and
// safe to import from worker.js / script.js bundles.
//
// Owner truth mirrored from migration #51
// (supabase/migrations/20270102000400_welcome_credit_queue.sql):
//   * welcome grant = exactly 100 credits, once per user
//   * hard ceiling = 500 grants per UTC day (cap clamped, never raised)
//   * signup still succeeds past the ceiling: status 'pending' with a
//     reset_at the UI renders in local time with a countdown
//   * allocation day is ALWAYS the UTC day; the viewer's timezone only
//     changes how reset_at is displayed, never who gets allocated
//   * allocated-after-queue notification title is exact (below)

export const WELCOME_CREDITS = 100;
export const WELCOME_DAILY_CAP = 500;
export const WELCOME_NOTIFICATION_TYPE = "welcome_credits_added";
export const WELCOME_NOTIFICATION_TITLE_KEY = "welcome_credits_added";
export const WELCOME_NOTIFICATION_TITLE =
  "Your 100 Welcome Credits Have Been Added!";
export const WELCOME_PENDING_MESSAGE_KEY = "welcome_credits_pending";

// Hard clamp: a caller/config can lower the ceiling, never raise it past
// the owner ceiling of 500 grants per UTC day.
export function clampWelcomeCap(cap) {
  const n = Number(cap);
  if (!Number.isFinite(n)) return WELCOME_DAILY_CAP;
  return Math.min(Math.max(Math.trunc(n), 0), WELCOME_DAILY_CAP);
}

export function welcomeLedgerReference(userId) {
  return `signup:${userId}`;
}

export function welcomeNotificationDedupeKey(userId) {
  return `welcome_allocated:${userId}`;
}

function asDate(value) {
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

// UTC grant-day key, e.g. "2027-01-02". Timezone of the viewer is
// irrelevant by construction (getUTC* only).
export function utcDayKey(now = new Date()) {
  const d = asDate(now);
  if (!d) return null;
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  return `${d.getUTCFullYear()}-${mm}-${dd}`;
}

// Next UTC midnight strictly after `now` (the reset moment). At exactly
// midnight UTC the new day has already started, so the reset is the
// following midnight.
export function nextUtcMidnight(now = new Date()) {
  const d = asDate(now);
  if (!d) return null;
  return new Date(Date.UTC(
    d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0, 0));
}

export function welcomeResetAtIso(now = new Date()) {
  const reset = nextUtcMidnight(now);
  return reset ? reset.toISOString() : null;
}

// Countdown to reset_at for the pending banner. Expired/zero when the
// reset has passed (the cron allocation is due; UI shows "adding soon"
// rather than a negative timer).
export function welcomeCountdown(now = new Date(), resetAt = null) {
  const start = asDate(now);
  const reset = resetAt ? asDate(resetAt) : nextUtcMidnight(start);
  if (!start || !reset) {
    return { totalSeconds: 0, hours: 0, minutes: 0, seconds: 0, expired: true };
  }
  const totalSeconds = Math.max(
    0, Math.floor((reset.getTime() - start.getTime()) / 1000));
  return {
    totalSeconds,
    hours: Math.floor(totalSeconds / 3600),
    minutes: Math.floor((totalSeconds % 3600) / 60),
    seconds: totalSeconds % 60,
    expired: totalSeconds === 0,
  };
}

export function formatWelcomeCountdown(countdown) {
  if (!countdown || countdown.expired) return "00:00:00";
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(countdown.hours)}:${pad(countdown.minutes)}:${pad(countdown.seconds)}`;
}

// Local display of the UTC reset moment. Display only: passing a fake or
// different timeZone changes this label, never the allocation day.
export function localResetLabel(resetAt, locale = "en", timeZone = undefined) {
  const reset = asDate(resetAt);
  if (!reset) return "";
  try {
    return new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeStyle: "short",
      ...(timeZone ? { timeZone } : {}),
    }).format(reset);
  } catch {
    return reset.toISOString();
  }
}

// Bootstrap/banner pending shape. Field names match the SQL RPC
// jevexa_welcome_claim_or_queue pending response exactly, so the Worker
// can pass the RPC row through or synthesise this shape pre-migration.
export function welcomePendingResponse({
  now = new Date(),
  position = null,
  reason = "daily_cap_reached",
  grantedToday = null,
  cap = WELCOME_DAILY_CAP,
} = {}) {
  const resetAt = welcomeResetAtIso(now);
  return {
    ok: true,
    status: "pending",
    provisioned: false,
    reason,
    credits: WELCOME_CREDITS,
    balance: 0,
    monthly_allowance: 0,
    plan: "free",
    queued_at: asDate(now)?.toISOString() ?? null,
    eligible_after: resetAt,
    reset_at: resetAt,
    position,
    granted_today: grantedToday,
    cap: clampWelcomeCap(cap),
    message_key: WELCOME_PENDING_MESSAGE_KEY,
  };
}

const TERMINAL_REASONS = new Map([
  ["domain_changed", "rejected"],
  ["paid_plan", "cancelled"],
  ["has_transactions", "cancelled"],
  ["has_balance", "cancelled"],
  ["user_not_found", "cancelled"],
]);

function fifoSort(queue) {
  return [...queue].sort((a, b) => {
    const ta = asDate(a.queued_at)?.getTime() ?? 0;
    const tb = asDate(b.queued_at)?.getTime() ?? 0;
    if (ta !== tb) return ta - tb;
    return String(a.user_id).localeCompare(String(b.user_id));
  });
}

// Would a brand-new claim be granted now, or queued behind the line?
// FIFO fairness: any blocking pending row ahead queues the newcomer,
// even if a counter slot is free. email_unconfirmed rows do not block
// (signup not completed yet). Mirrors jevexa_welcome_claim_or_queue.
export function welcomeClaimDecision({
  eligibility = "eligible",
  pendingQueue = [],
  grantedToday = 0,
  cap = WELCOME_DAILY_CAP,
  now = new Date(),
} = {}) {
  const clampedCap = clampWelcomeCap(cap);
  if (eligibility === "already_granted") {
    return { status: "already_granted", provisioned: false, credits: WELCOME_CREDITS };
  }
  if (TERMINAL_REASONS.has(eligibility)) {
    return {
      status: TERMINAL_REASONS.get(eligibility) === "rejected"
        ? "rejected" : "not_eligible",
      provisioned: false,
      reason: eligibility,
      credits: WELCOME_CREDITS,
    };
  }
  const blockingAhead = pendingQueue.some(
    (row) => row && row.status !== "allocated"
      && (row.reason ?? null) !== "email_unconfirmed");
  if (eligibility === "eligible" && !blockingAhead
      && Number(grantedToday) < clampedCap) {
    return {
      status: "granted",
      provisioned: true,
      credits: WELCOME_CREDITS,
      granted_today: Number(grantedToday) + 1,
      cap: clampedCap,
      reset_at: welcomeResetAtIso(now),
    };
  }
  return welcomePendingResponse({
    now,
    reason: eligibility === "email_unconfirmed"
      ? "email_unconfirmed" : "daily_cap_reached",
    grantedToday: Number(grantedToday),
    cap: clampedCap,
  });
}

// Plan one cron allocation batch over the pending queue (pure mirror of
// jevexa_welcome_queue_process). Input rows:
//   { user_id, queued_at, eligible_after, reason, eligibility }
// where eligibility is the SQL recheck result for that user
// ('eligible' default). Duplicate user_ids keep only their first FIFO
// row, so a replayed/duplicated plan can never double-grant.
// Returns user_id lists: allocate / carryOver / deferred / skipped /
// terminal, plus the counter state after the batch.
export function planWelcomeAllocations({
  queue = [],
  grantedToday = 0,
  cap = WELCOME_DAILY_CAP,
  limit = 100,
  now = new Date(),
} = {}) {
  const clampedCap = clampWelcomeCap(cap);
  const clampedLimit = Math.min(
    Math.max(Math.trunc(Number(limit)) || 100, 1), 500);
  const nowDate = asDate(now) ?? new Date();
  const resetAt = welcomeResetAtIso(nowDate);
  let granted = Math.max(0, Math.trunc(Number(grantedToday)) || 0);

  const seen = new Set();
  const rows = fifoSort(queue.filter((row) => row && row.user_id))
    .filter((row) => {
      if (seen.has(row.user_id)) return false;
      seen.add(row.user_id);
      return true;
    });

  const allocate = [];
  const carryOver = [];
  const deferred = [];
  const skipped = [];
  const terminal = [];
  let processed = 0;
  let counterFull = false;

  for (const row of rows) {
    const eligibleAfter = row.eligible_after ? asDate(row.eligible_after) : null;
    if (eligibleAfter && eligibleAfter.getTime() > nowDate.getTime()) {
      deferred.push(row.user_id); // not due yet (carry-over from before)
      continue;
    }
    const eligibility = row.eligibility ?? "eligible";
    if (eligibility === "eligible" && granted >= clampedCap) {
      // Cap full: SQL carries every due eligible row to next UTC
      // midnight in bulk, including rows past this batch's limit.
      counterFull = true;
      carryOver.push(row.user_id);
      continue;
    }
    if (processed >= clampedLimit) {
      deferred.push(row.user_id); // batch limit; next cron run takes it
      continue;
    }
    processed += 1;
    if (TERMINAL_REASONS.has(eligibility)) {
      terminal.push({
        user_id: row.user_id,
        status: TERMINAL_REASONS.get(eligibility),
        reason: eligibility,
      });
    } else if (eligibility === "already_granted") {
      terminal.push({
        user_id: row.user_id, status: "allocated", reason: "already_granted",
      });
    } else if (eligibility === "email_unconfirmed") {
      skipped.push({ user_id: row.user_id, reason: "email_unconfirmed" });
    } else if (granted >= clampedCap) {
      counterFull = true;
      carryOver.push(row.user_id);
    } else {
      allocate.push(row.user_id);
      granted += 1;
    }
  }

  return {
    allocate,
    carryOver,
    deferred,
    skipped,
    terminal,
    processed,
    granted_today: granted,
    cap: clampedCap,
    grant_day: utcDayKey(nowDate),
    reset_at: resetAt,
    remaining_pending: carryOver.length + deferred.length + skipped.length,
  };
}
