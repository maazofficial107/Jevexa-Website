/**
 * JEVEXA First-Party Privacy-Safe Telemetry Foundation
 *
 * Scope & Privacy Guarantees:
 * - Zero PII: never stores emails, names, phone numbers, raw IP addresses,
 *   query strings, OAuth tokens, cookies, or persistent cross-day identifiers.
 * - Zero demographic inference: explicitly does NOT collect, infer, or claim
 *   age, gender, ethnicity, or income on anonymous traffic.
 * - Bot-aware & prefetch-aware: filters crawlers, headless probes, monitors,
 *   and speculative browser prefetches before counting or hashing.
 * - Respects DNT (DNT: 1) and Global Privacy Control (Sec-GPC: 1): skips daily
 *   session uniqueness hashing when either privacy signal is enabled.
 * - Daily rotating SHA-256 hash: session deduplication is UTC day-scoped only
 *   and uses a server-side secret salt; raw hashes are stored only in an
 *   ephemeral dedup table and pruned after 2 days.
 */

import {
  hasD1Binding,
  logTelemetryToD1,
  logActivityToD1,
  queryD1TelemetrySummary
} from "./d1-archive.mjs";

// Server-origin-only events (audit 15): a browser client must never be
// able to record a purchase/upgrade/signup completion — those are only
// trustworthy from the payment/auth server path. They stay in the
// allowlist for server-side recording but the public ingest endpoint
// rejects them from clients.
export const TELEMETRY_SERVER_ONLY_EVENTS = Object.freeze(new Set([
  "signup_completed",
  "upgrade_completed",
  "purchase_completed"
]));

export const TELEMETRY_EVENTS = Object.freeze(new Set([
  "page_view",
  "route_impression",
  "pricing_view",
  "checkout_view",
  "checkout_plan_selected",
  "checkout_pack_selected",
  "checkout_pack_removed",
  "checkout_submit",
  "checkout_redirect",
  "checkout_returned",
  // r98n earning funnel (privacy-safe: plan/cycle/pack/outcome only, no PII)
  "signup_completed",
  "upgrade_completed",
  "purchase_completed"
]));

export const TELEMETRY_ALLOWED_PLANS = Object.freeze(new Set([
  "free", "lite", "pro", "max", "ultra"
]));

export const TELEMETRY_ALLOWED_CYCLES = Object.freeze(new Set([
  "monthly", "annual"
]));

export const TELEMETRY_ALLOWED_PACKS = Object.freeze(new Set([
  "mini", "standard", "power"
]));

export const TELEMETRY_ALLOWED_OUTCOMES = Object.freeze(new Set([
  "success", "cancelled", "unavailable", "auth_redirect", "error"
]));

export const TELEMETRY_ALLOWED_SOURCES = Object.freeze(new Set([
  "tabs", "cycle", "summary_switcher", "pricing", "server", "direct"
]));

const ALLOWED_BODY_KEYS = Object.freeze(new Set([
  "event", "path", "referrer", "plan", "cycle", "pack", "outcome", "source"
]));

export const DEMOGRAPHICS_DISCLOSURE = Object.freeze({
  collected: false,
  inferred: false,
  note: "First-party telemetry does not collect or infer exact age, gender, or personal identity from anonymous traffic."
});

const KNOWN_EXACT_PATHS = Object.freeze(new Set([
  "/",
  "/pricing",
  "/checkout",
  "/about",
  "/security",
  "/contact",
  "/blog",
  "/privacy-policy",
  "/terms",
  "/disclaimer",
  "/refund-policy",
  "/service-delivery-policy",
  "/login",
  "/signup",
  "/forgot-password",
  "/reset-password"
]));

// Bot / automation user-agents that must never count as a human visitor.
// Includes JEVEXA's own live-verification traffic (JevexaLiveVerification,
// ~1,260 Cloudflare visits) and common scanner / HTTP-library tokens seen
// in production logs (wp-admin install.php scanner UA, curl, node).
const BOT_UA_PATTERN = /(?:bot|crawl|spider|slurp|mediapartners|facebookexternalhit|facebot|twitterbot|linkedinbot|whatsapp|telegrambot|discordbot|pinterest|bingpreview|lighthouse|pagespeed|gtmetrix|headlesschrome|headless|phantomjs|puppeteer|playwright|selenium|webdriver|cypress|chrome-lighthouse|curl\/|wget\/|python-requests|python-urllib|python\/|aiohttp|httpx|scrapy|mechanize|axios\/|node-fetch|undici|go-http-client|java\/|ruby\/|php\/|okhttp|apache-httpclient|libwww|postmanruntime|postman\/|insomnia|httpie|uptime|pingdom|statuscake|datadog|newrelic|monitoring|ahrefs|semrush|mj12bot|dotbot|bytespider|gptbot|claudebot|anthropic-ai|ccbot|applebot|amazonbot|petalbot|yandex|baidu|duckduckbot|sogou|exabot|ia_archiver|archive\.org|jevexaliveverification|zgrab|masscan|nmap|nikto|sqlmap|dirbuster|gobuster|wfuzz|hydra|nuclei|wpscan|acunetix|nessus|qualys|censys|shodan|binaryedge|onyphe|leakix|securitytrails|internetmeasurement|expanse|synthetic|webpagetest|speedcurve|feedfetcher|iframely|embedly)/i;
// Bare automation runtimes send a token-only UA (e.g. "node", "deno/1.x").
const AUTOMATION_RUNTIME_UA_PATTERN = /^(?:node|deno|bun|python|java|curl|wget|go-http-client|okhttp|axios|undici|postman|insomnia|httpie|scrapy|zgrab)(?:\/|\s|$)/i;

const TELEMETRY_RATE_WINDOW_MS = 60_000;
const TELEMETRY_RATE_LIMIT = 30;
const telemetryRateStore = new Map();

export function isTelemetryEnabled(env) {
  return String(env?.JEVEXA_TELEMETRY_ENABLED || "").trim().toLowerCase() === "true";
}

export function hasPrivacyOptOut(request) {
  const dnt = String(request?.headers?.get("DNT") || "").trim();
  const gpc = String(request?.headers?.get("Sec-GPC") || "").trim();
  return dnt === "1" || gpc === "1";
}

export function isLikelyBot(request) {
  const ua = String(request?.headers?.get("User-Agent") || "").trim();
  if (ua.length < 8 || BOT_UA_PATTERN.test(ua)) return true;
  if (AUTOMATION_RUNTIME_UA_PATTERN.test(ua)) return true;
  // Scanner probes sometimes send a bare URL as the user-agent
  // (e.g. "http://jevexaai.com/wp-admin/install.php?step=1").
  if (/^https?:\/\//i.test(ua) || ua.includes("://")) return true;
  const purpose = [
    request?.headers?.get("Purpose") || "",
    request?.headers?.get("Sec-Purpose") || "",
    request?.headers?.get("X-Purpose") || ""
  ].join(" ").toLowerCase();
  if (/\b(?:prefetch|preview|prerender)\b/.test(purpose)) return true;
  const botMgmt = request?.cf?.botManagement;
  if (botMgmt?.verifiedBot === true) return true;
  if (typeof botMgmt?.score === "number" && botMgmt.score > 0 && botMgmt.score < 30) return true;
  return false;
}

export function detectDeviceClass(userAgent = "") {
  const ua = String(userAgent || "").toLowerCase();
  if (!ua) return "unknown";
  if (/(ipad|tablet|playbook|silk)|(android(?!.*mobi))/i.test(ua)) return "tablet";
  if (/(mobi|iphone|ipod|android|blackberry|iemobile|opera mini)/i.test(ua)) return "mobile";
  if (/(windows nt|macintosh|linux x86_64|cros)/i.test(ua)) return "desktop";
  return "unknown";
}

export function normalizeTelemetryPath(rawPath = "/") {
  const raw = String(rawPath || "/").trim();
  if (!raw) return "/";
  let pathname = raw;
  try {
    pathname = new URL(raw, "https://jevexaai.com").pathname;
  } catch {
    pathname = raw.split("?")[0].split("#")[0];
  }
  pathname = pathname.toLowerCase().replace(/\/{2,}/g, "/");
  if (pathname.length > 1) pathname = pathname.replace(/\/+$/, "") || "/";
  if (pathname.endsWith(".html")) pathname = pathname.slice(0, -5) || "/";
  if (pathname === "/index") pathname = "/";
  if (KNOWN_EXACT_PATHS.has(pathname)) return pathname;
  if (/^\/tools\/[a-z0-9-]{2,64}$/.test(pathname)) return pathname;
  if (/^\/blog\/[a-z0-9-]{2,80}$/.test(pathname)) return pathname;
  return "/other";
}

export function normalizeReferrerHost(rawReferrer = "", siteHost = "jevexaai.com") {
  const raw = String(rawReferrer || "").trim();
  if (!raw) return "direct";
  let host = "";
  try {
    host = new URL(raw).hostname.toLowerCase();
  } catch {
    return "direct";
  }
  if (!host || host === "localhost" || host === "127.0.0.1" || host === "::1") return "internal";
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(":")) return "direct";
  const canonicalSite = String(siteHost || "jevexaai.com").toLowerCase().replace(/^www\./, "");
  const clean = host.replace(/^www\./, "");
  if (clean === canonicalSite || clean.endsWith("." + canonicalSite)) return "internal";
  if (!/^[a-z0-9.-]{1,100}$/.test(clean)) return "direct";
  return clean;
}

export function validateTelemetryPayload(body, request, siteHost = "jevexaai.com") {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { error: "Invalid telemetry payload." };
  }
  for (const key of Object.keys(body)) {
    if (!ALLOWED_BODY_KEYS.has(key)) {
      return { error: "Unsupported telemetry field." };
    }
  }
  const event = typeof body.event === "string" ? body.event.trim() : "";
  if (!TELEMETRY_EVENTS.has(event) || event === "route_impression") {
    return { error: "Unsupported telemetry event." };
  }
  const path = normalizeTelemetryPath(body.path || "/");
  const referrer = normalizeReferrerHost(
    body.referrer ?? request?.headers?.get("Referer") ?? "",
    siteHost
  );
  const plan = body.plan === undefined || body.plan === "" ? "" : String(body.plan).trim().toLowerCase();
  if (plan && !TELEMETRY_ALLOWED_PLANS.has(plan)) return { error: "Invalid plan value." };
  const cycle = body.cycle === undefined || body.cycle === "" ? "" : String(body.cycle).trim().toLowerCase();
  if (cycle && !TELEMETRY_ALLOWED_CYCLES.has(cycle)) return { error: "Invalid cycle value." };
  const pack = body.pack === undefined || body.pack === "" ? "" : String(body.pack).trim().toLowerCase();
  if (pack && !TELEMETRY_ALLOWED_PACKS.has(pack)) return { error: "Invalid pack value." };
  const outcome = body.outcome === undefined || body.outcome === "" ? "" : String(body.outcome).trim().toLowerCase();
  if (outcome && !TELEMETRY_ALLOWED_OUTCOMES.has(outcome)) return { error: "Invalid outcome value." };
  const source = body.source === undefined || body.source === "" ? "" : String(body.source).trim().toLowerCase();
  if (source && !TELEMETRY_ALLOWED_SOURCES.has(source)) return { error: "Invalid source value." };
  const deviceClass = detectDeviceClass(request?.headers?.get("User-Agent") || "");
  return {
    record: {
      event,
      path,
      plan,
      cycle,
      pack,
      outcome,
      referrer_host: referrer,
      device_class: deviceClass
    }
  };
}

export function getTelemetrySalt(env) {
  const candidates = [
    env?.TELEMETRY_HASH_SALT,
    env?.TURNSTILE_SECRET_KEY,
    env?.SUPABASE_SERVICE_ROLE_KEY
  ];
  for (const val of candidates) {
    if (typeof val === "string" && val.trim().length >= 8) return val.trim();
  }
  return "";
}

export async function computeDailySessionHash(request, env, dayUtc = new Date().toISOString().slice(0, 10)) {
  if (hasPrivacyOptOut(request)) return null;
  const salt = getTelemetrySalt(env);
  if (!salt) return null;
  const ip = String(request?.headers?.get("CF-Connecting-IP") || "").trim();
  if (!ip) return null;
  const ua = String(request?.headers?.get("User-Agent") || "");
  const deviceClass = detectDeviceClass(ua);
  const input = `${salt}:telemetry:${dayUtc}:${ip}:${deviceClass}`;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

function isAllowedTelemetryOrigin(request, siteUrl) {
  const origin = String(request?.headers?.get("Origin") || "").trim();
  if (!origin) return true;
  try {
    const originUrl = new URL(origin);
    const reqUrl = new URL(request.url);
    const siteHostname = new URL(siteUrl).hostname.toLowerCase();
    const host = originUrl.hostname.toLowerCase();
    if (host === reqUrl.hostname.toLowerCase()) return true;
    if (host === siteHostname || host === "www." + siteHostname) return true;
    if (host === "localhost" || host === "127.0.0.1") return true;
    return false;
  } catch {
    return false;
  }
}

export async function handleTelemetryIngest(request, env, { config, rpc, read, allowRateLimit, json, siteUrl = "https://jevexaai.com", ctx = null }) {
  if (request.method !== "POST") return json({ ok: false, code: "method_not_allowed", error: "Method not allowed." }, 405, { Allow: "POST, OPTIONS" });
  if (!isAllowedTelemetryOrigin(request, siteUrl)) return json({ error: "Forbidden origin." }, 403);

  const ip = String(request.headers.get("CF-Connecting-IP") || "unknown").trim();
  if (!allowRateLimit(telemetryRateStore, ip, TELEMETRY_RATE_WINDOW_MS, TELEMETRY_RATE_LIMIT)) {
    return json({ ok: false, error: "Too many telemetry events." }, 429);
  }

  const parsed = await read(request, 1024);
  if (parsed.error) return json({ error: parsed.error }, parsed.status || 400);

  const siteHost = new URL(siteUrl).hostname;
  const validated = validateTelemetryPayload(parsed.body, request, siteHost);
  if (validated.error) return json({ ok: false, error: validated.error }, 400);
  if (TELEMETRY_SERVER_ONLY_EVENTS.has(validated.record.event)) {
    return json({ ok: false, error: "Event is server-recorded only." }, 403);
  }

  const privacySignalRespected = hasPrivacyOptOut(request);
  if (isLikelyBot(request)) {
    return json({ ok: true, accepted: false, recorded: false, reason: "bot_filtered", privacySignalRespected }, 202);
  }

  if (!isTelemetryEnabled(env)) {
    return json({ ok: true, accepted: true, recorded: false, reason: "telemetry_disabled", privacySignalRespected }, 202);
  }

  const dayUtc = new Date().toISOString().slice(0, 10);
  const sessionHash = await computeDailySessionHash(request, env, dayUtc);

  // Route high-volume telemetry writes to Cloudflare D1 (`env.DB`) when bound,
  // with sampling, batching, and safe non-blocking fallback to Supabase RPC.
  if (hasD1Binding(env)) {
    const d1Res = await logTelemetryToD1(env, {
      day: dayUtc,
      ...validated.record,
      session_hash: sessionHash
    }, { flushImmediately: true });

    const activityTask = logActivityToD1(env, {
      eventType: validated.record.event,
      source: "telemetry",
      path: validated.record.path,
      status: d1Res.ok ? "ok" : (d1Res.reason || "fallback"),
      metadata: {
        plan: validated.record.plan,
        cycle: validated.record.cycle,
        pack: validated.record.pack,
        outcome: validated.record.outcome,
        device_class: validated.record.device_class
      }
    }, { flushImmediately: true });
    if (ctx?.waitUntil) ctx.waitUntil(activityTask);
    else await activityTask;

    if (d1Res.ok) {
      return json({
        ok: true,
        accepted: true,
        recorded: d1Res.sampled !== false,
        sampled: d1Res.sampled !== false,
        backend: "d1",
        privacySignalRespected
      }, 202);
    }

    // Safe non-blocking fallback to Supabase when D1 is unavailable or quota-limited
    try {
      const cfg = config(env);
      const res = await rpc(cfg, "jevexa_telemetry_record", {
        p: {
          day: dayUtc,
          ...validated.record,
          session_hash: sessionHash
        }
      });
      if (res.ok) {
        return json({ ok: true, accepted: true, recorded: true, backend: "supabase_fallback", reason: d1Res.reason, privacySignalRespected }, 202);
      }
    } catch {
      // Non-blocking: never fail telemetry endpoint when both D1 and fallback are unavailable
    }
    return json({ ok: true, accepted: true, recorded: false, reason: d1Res.reason || "d1_unavailable", privacySignalRespected }, 202);
  }

  try {
    const cfg = config(env);
    const res = await rpc(cfg, "jevexa_telemetry_record", {
      p: {
        day: dayUtc,
        ...validated.record,
        session_hash: sessionHash
      }
    });
    if (!res.ok) {
      return json({ ok: true, accepted: true, recorded: false, reason: "storage_pending", privacySignalRespected }, 202);
    }
    return json({ ok: true, accepted: true, recorded: true, privacySignalRespected }, 202);
  } catch {
    return json({ ok: true, accepted: true, recorded: false, reason: "storage_pending", privacySignalRespected }, 202);
  }
}

// Server-origin recording for TELEMETRY_SERVER_ONLY_EVENTS. Only Worker
// code that has itself verified the underlying fact (e.g. the welcome
// wallet was provisioned for a brand-new account) may call this; the
// public ingest endpoint rejects these events from browsers. No PII,
// no session hash (server events are not tied to a browsing session).
export async function recordServerTelemetryEvent(env, event, fields = {}, { config, rpc } = {}) {
  try {
    if (!isTelemetryEnabled(env)) return { recorded: false, reason: "telemetry_disabled" };
    if (!TELEMETRY_SERVER_ONLY_EVENTS.has(event)) return { recorded: false, reason: "not_server_event" };
    const plan = TELEMETRY_ALLOWED_PLANS.has(fields.plan) ? fields.plan : "";
    const cycle = TELEMETRY_ALLOWED_CYCLES.has(fields.cycle) ? fields.cycle : "";
    const pack = TELEMETRY_ALLOWED_PACKS.has(fields.pack) ? fields.pack : "";
    const outcome = TELEMETRY_ALLOWED_OUTCOMES.has(fields.outcome) ? fields.outcome : "success";
    const record = {
      day: new Date().toISOString().slice(0, 10),
      event,
      path: normalizeTelemetryPath(fields.path || "/"),
      plan, cycle, pack, outcome,
      referrer_host: "direct",
      device_class: "unknown",
      session_hash: null
    };
    if (hasD1Binding(env)) {
      const d1Res = await logTelemetryToD1(env, record, { flushImmediately: true });
      if (d1Res.ok) return { recorded: true, backend: "d1" };
    }
    const cfg = config(env);
    const res = await rpc(cfg, "jevexa_telemetry_record", { p: record });
    return { recorded: Boolean(res?.ok), backend: "supabase" };
  } catch {
    return { recorded: false, reason: "storage_unavailable" };
  }
}

export async function recordRouteImpression(request, env, pathname, { config, rpc, siteUrl = "https://jevexaai.com" }) {
  if (!isTelemetryEnabled(env)) return;
  if (request.method !== "GET") return;
  if (isLikelyBot(request)) return;
  try {
    const dayUtc = new Date().toISOString().slice(0, 10);
    const sessionHash = await computeDailySessionHash(request, env, dayUtc);
    const siteHost = new URL(siteUrl).hostname;
    const record = {
      day: dayUtc,
      event: "route_impression",
      path: normalizeTelemetryPath(pathname),
      plan: "",
      cycle: "",
      pack: "",
      outcome: "",
      referrer_host: normalizeReferrerHost(request.headers.get("Referer") || "", siteHost),
      device_class: detectDeviceClass(request.headers.get("User-Agent") || ""),
      session_hash: sessionHash
    };

    // Route high-volume edge impressions to Cloudflare D1 (sampled).
    // Flush immediately inside waitUntil so rows survive isolate eviction
    // without blocking page serving.
    if (hasD1Binding(env)) {
      await logTelemetryToD1(env, record, { flushImmediately: true });
      return;
    }

    const cfg = config(env);
    await rpc(cfg, "jevexa_telemetry_record", { p: record });
  } catch {
    // Non-blocking best-effort impression counter; never disrupt page serving.
  }
}

const ADMIN_NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "X-Content-Type-Options": "nosniff"
};

const TELEMETRY_TOTAL_KEYS = [
  "pageViews",
  "routeImpressions",
  "pricingViews",
  "checkoutViews",
  "checkoutPlanSelections",
  "checkoutPackSelections",
  "checkoutPackRemovals",
  "checkoutSubmits",
  "checkoutRedirects",
  "checkoutReturned",
  "signupsCompleted",
  "upgradesCompleted",
  "purchasesCompleted",
  "uniqueDailySessions"
];

// D1 is the primary telemetry store since 2026-12-20; Supabase
// site_telemetry_daily is fallback-only and holds overlapping 20 Dec rows.
// Adding the two totals double-counts that overlap, so when a D1 summary
// is available the headline totals come from D1 alone and the Supabase
// figures are exposed separately (supabaseTotals) for transparency.
// Non-headline funnel keys that only the Supabase RPC reports (e.g.
// checkoutReturnedSuccess) still pass through.
function mergeTelemetryTotals(primaryTotals, d1Totals) {
  const base = primaryTotals && typeof primaryTotals === "object" ? primaryTotals : {};
  if (!d1Totals || typeof d1Totals !== "object") {
    const merged = { ...base };
    for (const key of TELEMETRY_TOTAL_KEYS) {
      merged[key] = Number(base[key]) || 0;
    }
    return merged;
  }
  // Empty/partial D1 (e.g. fresh database) must not hide events that
  // were recorded through the Supabase fallback during a D1 outage.
  const d1HasData = TELEMETRY_TOTAL_KEYS.some(key => (Number(d1Totals[key]) || 0) > 0);
  const merged = { ...base };
  for (const key of TELEMETRY_TOTAL_KEYS) {
    merged[key] = d1HasData ? (Number(d1Totals[key]) || 0) : (Number(base[key]) || 0);
  }
  return merged;
}

export async function handleAdminTelemetrySummary(request, env, { authorizeAdmin, config, rpc, json }) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return json({ ok: false, code: "method_not_allowed", error: "Method not allowed." }, 405, { Allow: "GET, HEAD" });
  }
  const authResult = await authorizeAdmin(request, env);
  if (authResult.errorResponse) return authResult.errorResponse;

  // r163 D1 hardening: HEAD must not run the D1 summary scans or the
  // Supabase summary RPC just to discard the body. Auth still runs
  // first; headers/status match the GET response.
  if (request.method === "HEAD") return new Response(null, { status: 200, headers: ADMIN_NO_STORE_HEADERS });

  const url = new URL(request.url);
  const rawDays = Number.parseInt(url.searchParams.get("days") || "30", 10);
  const days = Number.isFinite(rawDays) ? Math.min(Math.max(rawDays, 1), 90) : 30;
  const enabled = isTelemetryEnabled(env);

  if (!enabled) {
    if (request.method === "HEAD") return new Response(null, { status: 200, headers: ADMIN_NO_STORE_HEADERS });
    return json({
      ok: true,
      enabled: false,
      available: false,
      windowDays: days,
      reason: "telemetry_disabled",
      demographics: DEMOGRAPHICS_DISCLOSURE
    });
  }

  const d1Archive = hasD1Binding(env) ? await queryD1TelemetrySummary(env.DB, days) : null;

  try {
    const cfg = config(env);
    const res = await rpc(cfg, "jevexa_telemetry_summary", { p_days: days });
    if (!res.ok) {
      if (d1Archive?.available) {
        if (request.method === "HEAD") return new Response(null, { status: 200, headers: ADMIN_NO_STORE_HEADERS });
        return json({
          ok: true,
          enabled: true,
          available: true,
          backend: "d1",
          windowDays: days,
          totals: d1Archive.totals || {},
          d1Archive,
          demographics: DEMOGRAPHICS_DISCLOSURE
        });
      }
      return json({
        ok: true,
        enabled: true,
        available: false,
        windowDays: days,
        reason: "storage_pending",
        ...(d1Archive ? { d1Archive } : {}),
        demographics: DEMOGRAPHICS_DISCLOSURE
      });
    }
    const summary = await res.json();
    if (request.method === "HEAD") return new Response(null, { status: 200, headers: ADMIN_NO_STORE_HEADERS });
    const hasD1Summary = Boolean(d1Archive?.available && d1Archive?.totals);
    return json({
      ok: true,
      enabled: true,
      available: true,
      windowDays: days,
      ...summary,
      // Batch C funnel: totals always carry every funnel key (values only
      // from the summary/D1 sources; absent sources contribute 0, never
      // invented data). Supabase RPC keys beyond TELEMETRY_TOTAL_KEYS
      // (e.g. checkoutReturnedSuccess) pass through via the merge spread.
      totals: mergeTelemetryTotals(summary?.totals, hasD1Summary ? d1Archive.totals : null),
      ...(hasD1Summary ? {
        backend: TELEMETRY_TOTAL_KEYS.some(key => (Number(d1Archive.totals[key]) || 0) > 0)
          ? "d1"
          : "supabase_fallback",
        supabaseTotals: summary?.totals || {}
      } : {}),
      ...(d1Archive ? { d1Archive } : {}),
      demographics: DEMOGRAPHICS_DISCLOSURE
    });
  } catch {
    if (d1Archive?.available) {
      if (request.method === "HEAD") return new Response(null, { status: 200, headers: ADMIN_NO_STORE_HEADERS });
      return json({
        ok: true,
        enabled: true,
        available: true,
        backend: "d1",
        windowDays: days,
        totals: d1Archive.totals || {},
        d1Archive,
        demographics: DEMOGRAPHICS_DISCLOSURE
      });
    }
    return json({
      ok: true,
      enabled: true,
      available: false,
      windowDays: days,
      reason: "storage_unavailable",
      ...(d1Archive ? { d1Archive } : {}),
      demographics: DEMOGRAPHICS_DISCLOSURE
    });
  }
}

// ---------------------------------------------------------------------------
// Structured worker-error telemetry (lightweight error monitoring).
// Emits one JSON line per incident to Workers Logs — no external account,
// no PII/secrets: only an allowlisted category, a normalized route (no query
// string, no IDs), an HTTP status, and the error *name* (never its message,
// which can embed user data or credentials). Repeat incidents with the same
// category+route are throttled so an outage cannot flood the log.
// ---------------------------------------------------------------------------
export const WORKER_ERROR_CATEGORIES = Object.freeze(new Set([
  "unhandled_worker_error",
  "provider_outage",
  "billing_webhook_failure",
  "database_degraded",
  "cron_task_failure"
]));

const workerErrorThrottle = new Map();
const WORKER_ERROR_THROTTLE_MS = 60_000;

export function normalizeErrorRoute(rawPath = "") {
  const path = String(rawPath || "").split("?")[0].split("#")[0];
  if (!path.startsWith("/")) return "/";
  // Collapse ID-like segments (uuids, long tokens, numbers) so routes never
  // carry identifiers into logs.
  return path.split("/").map(seg =>
    /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(seg) || /^\d+$/.test(seg) || seg.length > 40
      ? ":id" : seg
  ).join("/").slice(0, 120) || "/";
}

export function recordWorkerError({ category, route = "", status = null, error = null, task = null } = {}) {
  const safeCategory = WORKER_ERROR_CATEGORIES.has(category) ? category : "unhandled_worker_error";
  const safeRoute = normalizeErrorRoute(route);
  const key = `${safeCategory}:${safeRoute}:${task || ""}`;
  const now = Date.now();
  if (now - (workerErrorThrottle.get(key) || 0) < WORKER_ERROR_THROTTLE_MS) return false;
  workerErrorThrottle.set(key, now);
  if (workerErrorThrottle.size > 200) {
    for (const [k, at] of workerErrorThrottle) {
      if (now - at >= WORKER_ERROR_THROTTLE_MS) workerErrorThrottle.delete(k);
    }
  }
  console.error(JSON.stringify({
    type: "worker_error",
    category: safeCategory,
    route: safeRoute,
    ...(Number.isInteger(status) ? { status } : {}),
    ...(typeof task === "string" && /^[a-z0-9_]{1,60}$/.test(task) ? { task } : {}),
    ...(error && typeof error.name === "string" ? { errorName: error.name.slice(0, 60) } : {}),
    at: new Date(now).toISOString()
  }));
  return true;
}
