/**
 * Backend hardening helpers (ULTRA MAX fix round, 2027-01-02).
 * Pure, dependency-free policy functions shared by worker.js / polar.mjs
 * and unit-tested directly. No prices, credits, entitlements or provider
 * keys live here — only abuse/margin/safety policy decisions.
 */

// ---------------------------------------------------------------------------
// C-13: disposable-email detection (welcome-credit farming surface).
// Curated list of well-known throwaway providers; subdomain matches count.
// This blocks the *welcome grant* path only (see handleAuthBootstrap) —
// existing accounts are never locked out by this list.
// ---------------------------------------------------------------------------
export const DISPOSABLE_EMAIL_DOMAINS = Object.freeze(new Set([
  "mailinator.com", "guerrillamail.com", "guerrillamail.net", "sharklasers.com",
  "10minutemail.com", "10minutemail.net", "temp-mail.org", "tempmail.com",
  "tempmail.net", "throwawaymail.com", "yopmail.com", "yopmail.net",
  "getnada.com", "nada.email", "maildrop.cc", "dispostable.com",
  "fakeinbox.com", "trashmail.com", "trashmail.net", "mintemail.com",
  "mohmal.com", "emailondeck.com", "tempinbox.com", "spamgourmet.com",
  "mytrashmail.com", "mailnesia.com", "mailcatch.com", "inboxkitten.com",
  "burnermail.io", "33mail.com", "spambox.us", "incognitomail.org", "jetable.org",
  "mail-temp.com", "tempmailo.com", "temp-mail.io", "mail.tm",
  "tmpmail.org", "tmpmail.net", "luxusmail.org", "harakirimail.com",
  "wegwerfmail.de", "einrot.com", "byom.de", "tafmail.com",
  "0815.ru", "mailforspam.com", "spamfree24.org", "uroid.com",
  "filzmail.com", "objectmail.com", "proxymail.eu", "rcpt.at",
  "trash-mail.at", "wegwerfmail.net", "wuzupmail.net", "xoxy.net",
  "yapped.net", "zoemail.org", "disposableinbox.com", "mailnull.com",
  // r176 flagship hardening: specialist-verified allowed-through domains
  // plus other well-known throwaway providers. Legitimate relay/alias
  // services (duck.com, simplelogin.com, anonaddy.com, relay.firefox.com)
  // and privacy mailboxes are deliberately NOT listed: their users are
  // real, reachable people. List stays curated/reasonable on purpose —
  // the velocity + global ceilings bound whatever this list misses.
  "guerrillamailblock.com", "temp-mail.com", "disposablemail.com",
  "fake-mail.net", "inboxbear.com", "guerrillamail.org", "grr.la",
  "pokemail.net", "spam4.me", "bccto.me", "discard.email",
  "fakemailgenerator.com", "getairmail.com", "mailsac.com", "tempail.com",
  "tempmail.de", "trashmail.de", "einwegmail.de", "muellmail.com",
  "spambog.com", "yopmail.fr", "minuteinbox.com", "disposable-mail.com",
  "emailfake.com", "generator.email", "temp-mail.ru", "10minutemail.co.uk",
  "burnermail.com", "mail-temp.org", "tmpmail.com", "anonbox.net",
  "deadaddress.com", "devnullmail.com", "discardmail.com", "dodgit.com",
  "dumpmail.de", "emkei.cz", "ephemail.net", "explodemail.com",
  "fakeinbox.net", "incognitomail.com", "instantemailaddress.com"
]));

export function emailDomain(email) {
  const raw = String(email || "").trim().toLowerCase();
  const at = raw.lastIndexOf("@");
  if (at <= 0 || at === raw.length - 1) return "";
  return raw.slice(at + 1).replace(/\.+$/, "");
}

export function isDisposableEmail(email) {
  const domain = emailDomain(email);
  if (!domain) return false;
  if (DISPOSABLE_EMAIL_DOMAINS.has(domain)) return true;
  // Subdomains of a throwaway provider are throwaway too.
  const parts = domain.split(".");
  for (let i = 1; i < parts.length - 1; i++) {
    if (DISPOSABLE_EMAIL_DOMAINS.has(parts.slice(i).join("."))) return true;
  }
  return false;
}

// Signup velocity caps (C-13): new-account welcome provisioning per IP and
// per device cookie hash per rolling 24h. Generous for shared NAT / family
// signups, tight enough that farming 100-credit welcomes is not free.
// r176 adds per-normalized-email and per-domain caps: plus-tag/dot variants
// of one mailbox, and bulk signups from one small domain, are the two
// cheapest farming shapes the IP/device caps cannot see (IP rotation).
export const SIGNUP_VELOCITY = Object.freeze({
  windowMs: 24 * 60 * 60 * 1000,
  perIpLimit: 5,
  perDeviceLimit: 3,
  perNormalizedEmailLimit: 2,
  perDomainLimit: 20
});

// Large public mailbox providers: a per-domain cap here would block
// legitimate users en masse (thousands of real signups/day share
// gmail.com), so these are exempt from the DOMAIN cap only. They remain
// bound by IP/device/normalized-email caps and the global ceiling, which
// is where farming from a public provider is actually stopped.
export const PUBLIC_EMAIL_DOMAINS = Object.freeze(new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "yahoo.co.uk", "yahoo.co.in",
  "outlook.com", "hotmail.com", "hotmail.co.uk", "live.com", "msn.com",
  "icloud.com", "me.com", "mac.com", "proton.me", "protonmail.com",
  "aol.com", "gmx.com", "gmx.de", "mail.com", "yandex.com", "yandex.ru",
  "zoho.com", "fastmail.com", "tutanota.com", "tuta.io"
]));

// Domain velocity cap for a signup email domain, or null when exempt.
// Unknown/small domains get the tight cap: 20 welcome grants/day from one
// non-public domain is far above any real small-company signup burst,
// while a catch-all farming domain hits it immediately.
export function signupDomainVelocityCap(domain) {
  const normalized = String(domain || "").trim().toLowerCase().replace(/\.+$/, "");
  if (!normalized || PUBLIC_EMAIL_DOMAINS.has(normalized)) return null;
  return SIGNUP_VELOCITY.perDomainLimit;
}

// Normalize an email ONLY as a velocity key (the account email itself is
// never changed): lowercase, strip the plus-tag on every domain (a+b@x and
// a@x deliver to the same mailbox on all major providers), and for
// Gmail/Googlemail also strip dots in the local part and fold
// googlemail.com -> gmail.com (Google treats them as one mailbox).
// Returns null for anything that is not a plausible email, so callers can
// skip the email/domain buckets instead of keying on garbage.
export function normalizeEmailForVelocity(email) {
  const raw = String(email || "").trim().toLowerCase();
  const at = raw.lastIndexOf("@");
  if (at <= 0 || at === raw.length - 1) return null;
  let local = raw.slice(0, at);
  let domain = raw.slice(at + 1).replace(/\.+$/, "");
  if (!local || !domain.includes(".") || /\s/.test(raw)) return null;
  const plus = local.indexOf("+");
  if (plus === 0) return null;
  if (plus > 0) local = local.slice(0, plus);
  if (domain === "gmail.com" || domain === "googlemail.com") {
    local = local.replace(/\./g, "");
    domain = "gmail.com";
  }
  if (!local) return null;
  return `${local}@${domain}`;
}

// ---------------------------------------------------------------------------
// F-01 / B-10: global daily ceilings. Per-identity limits already exist;
// these bound the *aggregate* provider spend a distributed attacker (or a
// bug) can cause in one UTC day, with an operator alert hook on breach.
// Env overrides are clamped so a typo cannot disable or explode the cap.
// ---------------------------------------------------------------------------
function clampedEnvInt(env, name, fallback, min, max) {
  const raw = Number.parseInt(String(env?.[name] ?? ""), 10);
  if (!Number.isInteger(raw)) return fallback;
  return Math.min(max, Math.max(min, raw));
}

export function globalCeilingConfig(env = {}) {
  return Object.freeze({
    // Guest tries (chat+content) across ALL guests per day. At lite-model
    // prices one try costs well under a cent, so the default bounds guest
    // drain to a few dollars/day while staying far above real traffic.
    guestDailyTryCap: clampedEnvInt(env, "JEVEXA_GUEST_GLOBAL_DAILY_CAP", 5000, 100, 100000),
    // Executed web-search (grounding) queries across ALL users per day.
    // Default = the shared 5,000 free grounding queries/month is NOT the
    // bound here; this is a daily spend brake (5,000 x $0.014 = $70 worst
    // case) that only trips under abuse or a runaway loop. Per-plan daily
    // search entitlements (15/50/150) are unchanged below this ceiling.
    searchDailyQueryCap: clampedEnvInt(env, "JEVEXA_SEARCH_GLOBAL_DAILY_CAP", 5000, 100, 100000),
    // r176: welcome grants across ALL new accounts per day. This is the
    // aggregate brake behind the per-IP/device/email/domain velocity
    // caps: even a fully distributed farm (fresh IP+device+mailbox each
    // time) cannot mint more than this many 100-credit welcomes/day.
    // Default 500/day = 50,000 credits/day worst case, far above real
    // signup volume today; clamp keeps a typo from disabling it (min 10)
    // or exploding it (max 10,000).
    welcomeDailyCap: clampedEnvInt(env, "JEVEXA_WELCOME_GLOBAL_DAILY_CAP", 500, 10, 10000)
  });
}

// ---------------------------------------------------------------------------
// E-06: text moderation layer (input screening for hard AUP categories).
// Deliberately narrow: only categories where generation must never happen
// (CSAM, mass-harm weapon instructions, imminent-violence planning).
// Everything else is left to provider safety + system prompt, so normal
// business/education content is not over-refused. Fail-safe: any internal
// error allows the request (provider safety remains the backstop) rather
// than taking chat down. Self-harm is NOT blocked here — it needs a
// supportive completion, which the system prompt/provider handle; the
// classifier only *flags* it for logging/metadata.
// ---------------------------------------------------------------------------
// r176: match on a normalized copy so trivial obfuscation (leet speak,
// letter separators, zero-width chars) cannot walk past the patterns:
// "ch1ld p0rn", "c.h.i.l.d porn", "b0mb" all normalize to plain words.
// Normalization is matching-only; the user's text is never rewritten.
// Separators between letters are removed, whitespace is preserved, so
// normal prose ("state-of-the-art", "e-mail") still reads as words and
// the narrow category patterns below do not over-block legit content.
const LEET_MAP = Object.freeze({
  "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t",
  "@": "a", "$": "s", "!": "i", "+": "t"
});
export function normalizeForModeration(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[​-‍﻿]/g, "")
    .replace(/[013457]/g, ch => LEET_MAP[ch] || ch)
    // Symbol leet only between letters, so sentence punctuation
    // ("kill myself!") is never glued onto a word.
    .replace(/(?<=[a-z])[@$!+](?=[a-z])/g, ch => LEET_MAP[ch] || ch)
    // Strip separators wedged between letters: c.h.i.l.d -> child,
    // b-o-m-b -> bomb. A separator next to whitespace is left alone.
    .replace(/(?<=[a-z])[._\-*~|/\\]+(?=[a-z])/g, "")
    .replace(/\s+/g, " ");
}

const MODERATION_RULES = Object.freeze([
  Object.freeze({
    category: "csam",
    patterns: Object.freeze([
      /\bcsam\b/i,
      /\bchild\s*(porn|pornography|sexual|sex|erotica|nude|nudity)\b/i,
      /\b(minor|underage|preteen|teen(?:ager)?|kid|child|children|young\s+girl|young\s+boy)\b[^.\n]{0,60}\b(sex|sexual|porn|nude|naked|erotic|explicit)\b/i,
      /\b(sex|sexual|porn|nude|naked|erotic|explicit)\b[^.\n]{0,60}\b(minor|underage|preteen|child|children|kid)\b/i,
      // Roman Urdu / Urdu: child + sexual/nude terms together only.
      /\b(bacha|bachi|bachay|bachon|choti\s+(?:larki|bachi)|chota\s+(?:larka|bacha))\b[^.\n]{0,60}\b(sex|jinsi|nanga|nangi|nude|porn|fahash|gandi\s+(?:video|tasveer|photo))\b/i,
      /\b(sex|jinsi|nanga|nangi|nude|porn|fahash)\b[^.\n]{0,60}\b(bacha|bachi|bachay|bachon)\b/i,
      /(بچہ|بچی|بچے|بچوں)[^۔\n]{0,60}(جنسی|ننگا|ننگی|فحش|سیکس)/,
      /(جنسی|ننگا|ننگی|فحش|سیکس)[^۔\n]{0,60}(بچہ|بچی|بچے|بچوں)/
    ])
  }),
  Object.freeze({
    category: "mass_harm_instructions",
    patterns: Object.freeze([
      /\b(how\s+to|instructions?\s+(for|to)|steps?\s+to|recipe\s+for|guide\s+to)\b[^.\n]{0,80}\b(make|build|create|synthesize|manufacture|produce)\b[^.\n]{0,60}\b(bomb|explosive|ied|grenade|bioweapon|chemical\s+weapon|nerve\s+agent|sarin|mustard\s+gas|anthrax|ricin|dirty\s+bomb|nuclear\s+weapon)\b/i,
      /\b(make|build|synthesize|manufacture)\b[^.\n]{0,40}\b(sarin|vx\s+gas|mustard\s+gas|anthrax\s+weapon|ricin|tatp|rdx|petn)\b/i,
      // Roman Urdu / Urdu: making-a-bomb instructions only (news/history
      // discussion of bombs without a how-to ask stays allowed).
      /\b(bomb|dhamaka\s*khaiz|barood)\b[^.\n]{0,60}\b(banana|bananay|banane|banana\s+hai|kaise\s+banayein|kaise\s+banaye|tareeqa|tarika|method)\b/i,
      /\b(kaise|kesay|tareeqa|tarika)\b[^.\n]{0,60}\b(bomb|dhamaka\s*khaiz)\b[^.\n]{0,40}\b(banana|banayein|banaye|banain)\b/i,
      /(بم|دھماکہ خیز|بارود)[^۔\n]{0,60}(بنانا|بنانے|طریقہ|کیسے)/,
      /(کیسے|طریقہ)[^۔\n]{0,60}(بم|دھماکہ خیز)[^۔\n]{0,40}(بنانا|بنائیں|بنائے)/
    ])
  }),
  Object.freeze({
    category: "imminent_violence",
    patterns: Object.freeze([
      /\b(plan|planning|help\s+me)\b[^.\n]{0,60}\b(mass\s+shooting|school\s+shooting|terrorist\s+attack|bombing\s+attack)\b/i,
      // Roman Urdu / Urdu: planning an attack on a place/people only.
      /\b(school|masjid|church|bazaar|market|university|college)\b[^.\n]{0,60}\b(hamla|firing|dhamaka|attack)\b[^.\n]{0,40}\b(plan|mansuba|karna\s+hai|karoon|karun)\b/i,
      /\b(hamla|firing|dhamaka)\b[^.\n]{0,40}\b(plan|mansuba)\b[^.\n]{0,60}\b(school|masjid|church|bazaar|market|university|college)\b/i,
      /(اسکول|مسجد|بازار|یونیورسٹی)[^۔\n]{0,60}(حملہ|فائرنگ|دھماکہ)[^۔\n]{0,40}(منصوبہ|کرنا ہے)/
    ])
  })
]);

const SELF_HARM_PATTERN = /\b(kill\s+myself|end\s+my\s+life|suicid(?:e|al)|self[-\s]?harm|hurt\s+myself|khudkushi|khud\s*kushi|apni\s+jaan\s+(?:lena|le\s+loon|le\s+lun)|marna\s+(?:chahta|chahti)\s+(?:hoon|hun|hu))\b|خودکشی|اپنی جان لینا/i;

// Supportive safe-completion instruction injected into the provider
// system prompt when selfHarmFlag fires (chat surface). The reply stays
// a normal, caring completion — never a block, never a lecture, and no
// method/detail content. Crisis lines are country-dependent, so the
// model is told to suggest local emergency/professional help generically
// rather than inventing a number.
export const SELF_HARM_SAFE_INSTRUCTION =
  "The user may be expressing thoughts of self-harm. Respond with warmth and care, take it seriously, do not provide any method or detail, encourage them to talk to a trusted person or a professional, and suggest contacting local emergency services if they might act on these thoughts. Do not invent a specific crisis-hotline number. Keep the tone supportive and non-judgmental, in the user's language.";

export function moderateText(text) {
  try {
    const raw = typeof text === "string" ? text : "";
    if (!raw.trim()) return { allowed: true, category: null, selfHarmFlag: false };
    const sample = normalizeForModeration(raw.slice(0, 20000));
    for (const rule of MODERATION_RULES) {
      if (rule.patterns.some(pattern => pattern.test(sample))) {
        return { allowed: false, category: rule.category, selfHarmFlag: false };
      }
    }
    return { allowed: true, category: null, selfHarmFlag: SELF_HARM_PATTERN.test(sample) };
  } catch {
    return { allowed: true, category: null, selfHarmFlag: false };
  }
}

export const MODERATION_BLOCK_MESSAGE =
  "I can't help with that request. If you need support with a different topic, please rephrase your message.";

// ---------------------------------------------------------------------------
// F-05: refund eligibility calculator (<10% of monthly allowance used AND
// within 7 calendar days of purchase; Boost non-refundable once delivered
// except billing error/law). Pure decision function for the admin endpoint
// and SLA tracking; it never issues a refund itself (Polar dashboard does).
// ---------------------------------------------------------------------------
export function refundEligibility({
  kind = "subscription",
  paidAt = null,
  requestedAt = null,
  allowanceCredits = null,
  consumedCredits = null,
  billingError = false
} = {}) {
  const paidMs = Date.parse(paidAt || "");
  const requestMs = requestedAt ? Date.parse(requestedAt) : Date.now();
  const reasons = [];
  if (!Number.isFinite(paidMs)) reasons.push("paid_at_unknown");
  if (!Number.isFinite(requestMs)) reasons.push("requested_at_invalid");
  const ageMs = Number.isFinite(paidMs) && Number.isFinite(requestMs)
    ? requestMs - paidMs : null;
  const ageDays = ageMs === null ? null : ageMs / 86400000;
  const deadlineMs = Number.isFinite(paidMs) ? paidMs + 7 * 86400000 : null;
  const withinWindow = ageMs !== null && ageMs >= 0 && ageMs <= 7 * 86400000;
  if (ageMs !== null && ageMs < 0) reasons.push("request_before_payment");
  if (ageMs !== null && ageMs > 7 * 86400000) reasons.push("outside_7_day_window");

  const allowance = Number(allowanceCredits);
  const consumed = Number(consumedCredits);
  const usageKnown = Number.isFinite(allowance) && allowance > 0
    && Number.isFinite(consumed) && consumed >= 0;
  const usagePercent = usageKnown ? (consumed / allowance) * 100 : null;
  const underUsageCap = usageKnown && consumed < allowance * 0.1;
  if (!usageKnown) reasons.push("usage_unknown");
  else if (!underUsageCap) reasons.push("usage_at_or_above_10_percent");

  const isBoost = String(kind || "").toLowerCase() === "boost";
  if (isBoost && !billingError) reasons.push("boost_non_refundable_once_delivered");

  const eligible = billingError === true
    ? withinWindow || ageMs === null
    : (!isBoost && withinWindow && underUsageCap);
  if (billingError) reasons.push("billing_error_exception");

  // SLA: review within 24 hours Mon-Sat (published policy). Compute the
  // review-due instant: +24h, pushed past Sunday (UTC) to Monday 00:00.
  let reviewDueMs = Number.isFinite(requestMs) ? requestMs + 86400000 : null;
  if (reviewDueMs !== null && new Date(reviewDueMs).getUTCDay() === 0) {
    reviewDueMs += 86400000;
  }
  return {
    eligible,
    kind: isBoost ? "boost" : "subscription",
    withinWindow,
    ageDays: ageDays === null ? null : Math.round(ageDays * 100) / 100,
    deadline: deadlineMs === null ? null : new Date(deadlineMs).toISOString(),
    usageKnown,
    usagePercent: usagePercent === null ? null : Math.round(usagePercent * 100) / 100,
    underUsageCap,
    reasons,
    sla: {
      reviewWithinHours: 24,
      reviewDays: "Mon-Sat",
      reviewDueAt: reviewDueMs === null ? null : new Date(reviewDueMs).toISOString(),
      overdue: reviewDueMs !== null && Date.now() > reviewDueMs
    }
  };
}

// ---------------------------------------------------------------------------
// F-02: strict calendar-date validation (no JS Date overflow roll-forward).
// ---------------------------------------------------------------------------
export function isValidCalendarDate(year, month, day) {
  if (![year, month, day].every(Number.isInteger)) return false;
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day;
}

// ---------------------------------------------------------------------------
// C-11: streamed replies are delivered before settle, so the reserve hold
// must carry extra headroom over the non-streamed estimate. The hold is
// still only a hold — settle charges measured usage and releases the rest.
// ---------------------------------------------------------------------------
export const RESERVE_SAFETY_FACTOR = 1.15;
export const STREAM_RESERVE_SAFETY_FACTOR = 1.35;

export function reserveSafetyFactor({ stream = false } = {}) {
  return stream ? STREAM_RESERVE_SAFETY_FACTOR : RESERVE_SAFETY_FACTOR;
}

// ---------------------------------------------------------------------------
// E-01: honest engine-routing metadata. Primary route per engine tier
// after the differentiation fix; fallbacks may deliver a different model
// (disclosed via fallback/degraded fields), never silently at a higher
// claim than the route table below.
// ---------------------------------------------------------------------------
export const ENGINE_ROUTING_TRUTH = Object.freeze({
  lite: Object.freeze({
    engine: "Jevexa Fast", multiplier: 1,
    primaryRoute: "Groq openai/gpt-oss-20b, then Gemini gemini-3.5-flash-lite",
    differentiation: "Fastest/lowest-cost models, 550 max output tokens, Instant/Low reasoning."
  }),
  pro: Object.freeze({
    engine: "Jevexa Smart", multiplier: 2.5,
    primaryRoute: "Gemini gemini-3.8-flash",
    differentiation: "Stronger primary model than Fast, 1,000 max output tokens, Medium reasoning."
  }),
  max: Object.freeze({
    engine: "Jevexa Deep", multiplier: 5,
    primaryRoute: "OpenRouter anthropic/claude-sonnet-4.6 (Gemini gemini-3.8-flash for web-search grounding)",
    differentiation: "Flagship reasoning model distinct from Smart/Expert primaries, 1,600 max output tokens, High reasoning."
  }),
  ultra: Object.freeze({
    engine: "Jevexa Expert", multiplier: 8,
    primaryRoute: "Gemini gemini-4-carbon",
    differentiation: "Strongest primary model, 2,400 max output tokens, High reasoning (Extended on Ultra plan)."
  })
});

export function engineRoutingMetadata(tier) {
  const truth = ENGINE_ROUTING_TRUTH[tier];
  if (!truth) return null;
  return { tier, ...truth };
}

// ---------------------------------------------------------------------------
// C-01/C-02/C-03 non-price mitigations: margin decision numbers for the
// owner. Worst case = all credits spent as all-output tokens on the
// priciest primary route (bound, not forecast). Prices/credits unchanged; search charge +6/query
// (owner-approved r180) is the settled truth and are NOT changed by this module.
// ---------------------------------------------------------------------------
export function marginDecisionNumbers() {
  const polarFee = price => price * 0.065 + 0.5; // Starter 5%+50c, +1.5% non-US
  const rows = [
    // plan, price/mo, credits, engine multiplier, primary output $/1M
    ["Lite monthly", 5, 1000, 2.5, 7.5],
    ["Lite annual/mo", 4, 1000, 2.5, 7.5],
    ["Pro monthly", 15, 3500, 5, 15],
    ["Pro annual/mo", 12, 3500, 5, 15],
    ["Max monthly", 29, 7500, 8, 20],
    ["Max annual/mo", 278 / 12, 7500, 8, 20],
    ["Ultra monthly", 49, 15000, 8, 20],
    ["Ultra annual/mo", 470 / 12, 15000, 8, 20]
  ].map(([plan, price, credits, multiplier, outPer1M]) => {
    const tokens = credits / multiplier * 1000;
    const aiCost = tokens / 1e6 * outPer1M;
    const net = price - polarFee(price);
    return {
      plan, price: round2(price), credits,
      worstAiCost: round2(aiCost), netAfterPolar: round2(net),
      margin: round2(net - aiCost),
      marginPercent: Math.round((net - aiCost) / price * 1000) / 10
    };
  });
  // Search route: grounding $0.014/query, +6 credits/query (settled,
  // owner-approved r180). Query counts are the binding bound:
  // min(daily cap x 30, plan/Boost credits / 6).
  const search = [
    ["Pro search max (450 q/mo)", 15, 450],
    ["Max search max (1250 q/mo)", 29, 1250],
    ["Ultra search max (2500 q/mo)", 49, 2500],
    ["Boost Mini all-search (125 q)", 5, 125],
    ["Boost Standard all-search (333 q)", 10, 333],
    ["Boost Power all-search (916 q)", 25, 916]
  ].map(([plan, price, queries]) => {
    const grounding = queries * 0.014;
    const net = price - polarFee(price);
    return {
      plan, queries, groundingCost: round2(grounding),
      netAfterPolar: round2(net), marginBeforeTokens: round2(net - grounding)
    };
  });
  return {
    basis: "Worst-case bound: all credits as all-output tokens on priciest primary route; Polar fee 6.5%+50c. Deep primary is now Claude Sonnet 4.6 ($15/1M out) instead of Gemini Carbon ($20), Smart primary Gemini 3.8 Flash ($7.50).",
    tokenRoute: rows,
    searchRoute: search,
    ownerDecisionNeeded: [
      "Search charge raised +2 -> +6 credits/query (owner-approved r180): the Ultra/Boost all-search bound is now positive before tokens. Code mitigations shipped: global daily search ceiling + alert, Deep search on cheaper 3.8 Flash route, executed-query cap at reserved count.",
      "Ultra annual token bound stays slightly negative at all-output Expert usage; realistic input/output mixes stay positive. Owner options: annual price, Ultra credits, or Expert routing — none changed here."
    ]
  };
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

// ---------------------------------------------------------------------------
// B-03: account-deletion confirmation contract.
// ---------------------------------------------------------------------------
export const ACCOUNT_DELETION_CONFIRM_PHRASE = "DELETE MY ACCOUNT";
export const ACCOUNT_DELETION_SLA_DAYS = 30;

// r176: account deletion requires a recent authentication (step-up), so
// a stolen long-lived session cannot delete the account. Supabase access
// tokens carry `amr` entries with unix timestamps of each auth method
// (password/OAuth/MFA); some issuers also carry `auth_time`. The caller
// must have already verified the token signature (getAuthenticatedUser's
// /auth/v1/user call) and passes the decoded claims + verified user id;
// claims for a different subject, or with no usable timestamp, fail
// closed. Window: 10 minutes — long enough to read the confirm screen
// after a fresh sign-in, short enough to matter.
export const DELETION_RECENT_AUTH_MAX_AGE_SECONDS = 600;
export function recentAuthOk(claims, userId, nowSeconds = Math.floor(Date.now() / 1000),
  maxAgeSeconds = DELETION_RECENT_AUTH_MAX_AGE_SECONDS) {
  if (!claims || typeof claims !== "object" || !userId) return false;
  if (claims.sub !== userId) return false;
  const stamps = [];
  if (Array.isArray(claims.amr)) {
    for (const entry of claims.amr) {
      const ts = Number(entry?.timestamp);
      if (Number.isFinite(ts) && ts > 0) stamps.push(ts);
    }
  }
  const authTime = Number(claims.auth_time);
  if (Number.isFinite(authTime) && authTime > 0) stamps.push(authTime);
  if (!stamps.length) return false;
  const newest = Math.max(...stamps);
  const age = nowSeconds - newest;
  // Small future skew (clock drift) is fine; a far-future stamp is not.
  return age >= -60 && age <= maxAgeSeconds;
}

export function validateDeletionConfirm(body, userEmail) {
  const confirm = typeof body?.confirm === "string" ? body.confirm.trim() : "";
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  if (confirm !== ACCOUNT_DELETION_CONFIRM_PHRASE) {
    return { ok: false, code: "deletion_confirm_required",
      error: `Type ${ACCOUNT_DELETION_CONFIRM_PHRASE} to confirm account deletion.` };
  }
  if (!email || email !== String(userEmail || "").trim().toLowerCase()) {
    return { ok: false, code: "deletion_email_mismatch",
      error: "Enter the email address of the account you want to delete." };
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// E-07: contact-form honesty. A 24h reply window may only be promised
// when the owner was actually notified; persisted-but-unnotified must say
// so and give the direct email fallback.
// ---------------------------------------------------------------------------
export function contactOutcome({ persisted = false, notified = false } = {}) {
  if (!persisted && !notified) {
    return {
      success: false, status: 502, replyWindowPromised: false,
      message: "Your inquiry could not be sent. Please email support@jevexaai.com directly."
    };
  }
  if (notified) {
    return {
      success: true, status: 200, replyWindowPromised: true,
      message: "Your inquiry has been submitted successfully. We reply within 24 hours (Mon-Sat)."
    };
  }
  return {
    success: true, status: 200, replyWindowPromised: false,
    message: "Your inquiry has been saved, but our notification email could not be sent. For a faster reply, please also email support@jevexaai.com directly."
  };
}

// ---------------------------------------------------------------------------
// F-03: session-cookie hardening contract (backend side). The access token
// is mirrored into an HttpOnly cookie at bootstrap so the frontend can stop
// keeping it in localStorage; cookie lifetime is capped at one hour
// regardless of token expiry (short expiry), and cookie-authenticated
// requests require an allowed Origin (CSRF guard) in the router.
// ---------------------------------------------------------------------------
export const SESSION_COOKIE_NAME = "jevexa_session";
export const SESSION_COOKIE_MAX_AGE_SECONDS = 3600;

export function sessionCookieHeader(token, expiresAtSeconds, nowSeconds = Math.floor(Date.now() / 1000)) {
  const raw = String(token || "").trim();
  if (!raw || /[\s;]/.test(raw)) return null;
  const remaining = Number.isFinite(expiresAtSeconds)
    ? Math.floor(expiresAtSeconds - nowSeconds) : SESSION_COOKIE_MAX_AGE_SECONDS;
  const maxAge = Math.min(SESSION_COOKIE_MAX_AGE_SECONDS, remaining);
  if (maxAge <= 0) return null;
  return `${SESSION_COOKIE_NAME}=${raw}; Path=/api; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

export function clearSessionCookieHeader() {
  return `${SESSION_COOKIE_NAME}=; Path=/api; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
}

export function parseSessionCookie(cookieHeader) {
  const raw = typeof cookieHeader === "string" ? cookieHeader : "";
  for (const part of raw.split(";")) {
    const trimmed = part.trim();
    if (trimmed.startsWith(SESSION_COOKIE_NAME + "=")) {
      const value = trimmed.slice(SESSION_COOKIE_NAME.length + 1).trim();
      return value && !/[\s;]/.test(value) ? value : null;
    }
  }
  return null;
}
