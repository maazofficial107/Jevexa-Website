// JEVEXA Currency Converter (r136).
// Server-side proxy + cache for free, no-key exchange-rate sources so no
// API key ever reaches the browser and rates are validated before display.
// Both providers publish DAILY rates: never label these real-time. A
// converted amount is a display estimate unless checkout explicitly
// charges a catalog price in that currency (see polar.mjs); otherwise
// the charge is the exact USD catalog price.
export const CURRENCY_CODES = Object.freeze([
  "USD", "PKR", "EUR", "GBP", "INR", "AED", "SAR", "QAR", "KWD", "BDT",
  "LKR", "NPR", "CNY", "JPY", "AUD", "CAD", "CHF", "SGD", "MYR", "TRY",
  "ZAR", "NGN", "KES", "EGP",
  "BRL", "MXN", "PLN", "SEK", "NOK", "DKK", "NZD", "HKD", "TWD", "KRW",
  "IDR", "THB", "PHP", "VND", "ILS", "CZK", "HUF", "RON", "UAH", "KZT",
  "ARS", "CLP", "COP", "PEN", "UYU"
]);
// Polar presentment currencies among the display set: all except KWD,
// which Polar does not support. KWD stays display-convertible only; a
// KWD selection always charges USD with estimate disclosure.
export const PAYMENT_SUPPORTED = Object.freeze(
  CURRENCY_CODES.filter(code => code !== "KWD"));
export const PAYMENT_SUPPORTED_CURRENCIES = PAYMENT_SUPPORTED;
// ISO 4217 minor-unit exponents for the display set. PKR/INR may be
// displayed at 0dp for estimates, but the engine minor unit stays 2.
export const MINOR_UNITS = Object.freeze(Object.fromEntries(
  CURRENCY_CODES.map(code => [code,
    ["JPY", "KRW", "VND", "CLP"].includes(code) ? 0
      : code === "KWD" ? 3 : 2])));
// Edge country (ISO 3166-1 alpha-2) -> display currency. Unmapped,
// unknown, T1/XX and anything malformed fall back to USD.
export const COUNTRY_CURRENCY = Object.freeze({
  PK: "PKR", US: "USD", GB: "GBP", AE: "AED", SA: "SAR", QA: "QAR",
  KW: "KWD", IN: "INR", BD: "BDT", LK: "LKR", NP: "NPR", CN: "CNY",
  JP: "JPY", AU: "AUD", CA: "CAD", CH: "CHF", SG: "SGD", MY: "MYR",
  TR: "TRY", ZA: "ZAR", NG: "NGN", KE: "KES", EG: "EGP", BR: "BRL",
  MX: "MXN", PL: "PLN", SE: "SEK", NO: "NOK", DK: "DKK", NZ: "NZD",
  HK: "HKD", TW: "TWD", KR: "KRW", ID: "IDR", TH: "THB", PH: "PHP",
  VN: "VND", IL: "ILS", CZ: "CZK", HU: "HUF", RO: "RON", UA: "UAH",
  KZ: "KZT", AR: "ARS", CL: "CLP", CO: "COP", PE: "PEN", UY: "UYU",
  // Eurozone (incl. microstates / unilateral adopters listed in spec).
  AT: "EUR", BE: "EUR", HR: "EUR", CY: "EUR", EE: "EUR", FI: "EUR",
  FR: "EUR", DE: "EUR", GR: "EUR", IE: "EUR", IT: "EUR", LV: "EUR",
  LT: "EUR", LU: "EUR", MT: "EUR", NL: "EUR", PT: "EUR", SK: "EUR",
  SI: "EUR", ES: "EUR", AD: "EUR", MC: "EUR", SM: "EUR", VA: "EUR",
  ME: "EUR", XK: "EUR"
});
const CODE_SET = new Set(CURRENCY_CODES);
const PAYMENT_SET = new Set(PAYMENT_SUPPORTED);
const CACHE_TTL_MS = 60 * 60 * 1000; // rates update daily upstream; 1h cache
const STALE_MAX_MS = 48 * 60 * 60 * 1000; // stale-serve cache at most 48h
const MAX_UPDATED_AGE_MS = 72 * 60 * 60 * 1000; // provider stamp older: unusable
const FUTURE_SKEW_MS = 60 * 60 * 1000; // provider stamp >1h ahead: unusable
const MAX_BODY_BYTES = 256 * 1024; // provider payloads are a few KB
let cache = null; // { rates, source, updatedAt, fetchedAt, validation }
let inflight = null; // in-flight refresh promise (dedupe concurrent misses)

export function isSupportedCurrency(code) {
  return typeof code === "string" && CODE_SET.has(code.toUpperCase());
}

export function isPaymentSupportedCurrency(code) {
  return typeof code === "string" && PAYMENT_SET.has(code.toUpperCase());
}

// Normalize an edge country code: 2 letters, never the CF placeholders
// (XX unknown, T1 Tor, A1/A2 anonymous proxies). Returns null otherwise.
// The value is used transiently for the response only — never stored
// or logged by this module.
export function normalizeCountryCode(raw) {
  const code = String(raw || "").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code) || ["XX", "T1", "A1", "A2"].includes(code))
    return null;
  return code;
}

export function currencyForCountry(raw) {
  const code = normalizeCountryCode(raw);
  return (code && COUNTRY_CURRENCY[code]) || "USD";
}

// Pure provider-timestamp validation, exported for tests. Daily
// providers: a stamp more than 1h in the future or older than 72h is
// not servable (the caller answers an honest 503 / tries the fallback
// source instead of showing a rate of unknown vintage).
export function validateRateTimestamp(updatedAt, now = Date.now()) {
  const stamp = updatedAt instanceof Date ? updatedAt.getTime()
    : typeof updatedAt === "number" ? updatedAt
    : Date.parse(String(updatedAt || ""));
  const nowMs = now instanceof Date ? now.getTime()
    : typeof now === "number" ? now : Date.parse(String(now || ""));
  if (!Number.isFinite(stamp) || !Number.isFinite(nowMs))
    return { ok: false, reason: "invalid_timestamp", ageSeconds: null };
  const ageMs = nowMs - stamp;
  const ageSeconds = Math.floor(ageMs / 1000);
  if (ageMs < -FUTURE_SKEW_MS)
    return { ok: false, reason: "future_timestamp", ageSeconds };
  if (ageMs > MAX_UPDATED_AGE_MS)
    return { ok: false, reason: "stale_timestamp", ageSeconds };
  return { ok: true, reason: null, ageSeconds: Math.max(0, ageSeconds) };
}

// Pure conversion math, shared by tests. Returns null on any invalid input
// (non-finite, negative, unknown currency, missing/non-positive rate).
export function convertAmount(amount, from, to, rates) {
  const value = typeof amount === "number" ? amount : Number(amount);
  if (!Number.isFinite(value) || value < 0 || value > 1e12) return null;
  const f = String(from || "").toUpperCase();
  const t = String(to || "").toUpperCase();
  if (!CODE_SET.has(f) || !CODE_SET.has(t) || !rates || typeof rates !== "object") return null;
  const rf = f === "USD" ? 1 : rates[f];
  const rt = t === "USD" ? 1 : rates[t];
  if (!Number.isFinite(rf) || rf <= 0 || !Number.isFinite(rt) || rt <= 0) return null;
  const rate = rt / rf;
  return { amount: value, from: f, to: t, rate, converted: value * rate };
}

// Plausibility bands (units per 1 USD), deliberately wide around the
// prevailing rate so normal moves pass but a corrupted / unit-shifted
// payload (e.g. per-100 quoting, inverted pair) is dropped per
// currency instead of displayed. Volatile currencies get wider bands.
const RATE_BANDS = Object.freeze({
  PKR: [100, 600], EUR: [0.5, 2], GBP: [0.4, 1.6], INR: [40, 200],
  AED: [2, 6], SAR: [2, 6], QAR: [2, 6], KWD: [0.1, 1], BDT: [50, 300],
  LKR: [100, 800], NPR: [70, 350], CNY: [3, 15], JPY: [60, 400],
  AUD: [0.7, 3.5], CAD: [0.7, 3], CHF: [0.4, 2], SGD: [0.7, 3],
  MYR: [2, 10], TRY: [10, 200], ZAR: [7, 45], NGN: [400, 6000],
  KES: [60, 300], EGP: [15, 200], BRL: [2.5, 15], MXN: [8, 50],
  PLN: [2, 10], SEK: [5, 25], NOK: [5, 25], DKK: [3.5, 15],
  NZD: [0.8, 4], HKD: [4, 16], TWD: [15, 80], KRW: [600, 3500],
  IDR: [6000, 45000], THB: [15, 90], PHP: [25, 140],
  VND: [10000, 65000], ILS: [1.8, 9], CZK: [12, 60], HUF: [180, 1000],
  RON: [2.2, 12], UAH: [15, 150], KZT: [200, 1400], ARS: [250, 6000],
  CLP: [400, 2500], COP: [1800, 11000], PEN: [1.8, 9], UYU: [18, 110]
});

function sanitizeRates(raw) {
  if (!raw || typeof raw !== "object") return null;
  const rates = {};
  for (const code of CURRENCY_CODES) {
    if (code === "USD") continue;
    const v = Number(raw[code] ?? raw[code.toLowerCase()]);
    const band = RATE_BANDS[code];
    if (Number.isFinite(v) && band && v >= band[0] && v <= band[1])
      rates[code] = v;
  }
  // PKR is the home-market currency; a payload without a plausible PKR
  // rate is not usable at all (fall through to the fallback source).
  if (!rates.PKR || Object.keys(rates).length < 10) return null;
  return rates;
}

// Fetch + parse JSON with a hard body cap: a misbehaving/compromised
// upstream must not be able to stream an unbounded body into the Worker.
async function fetchJson(url, timeoutMs = 6000) {
  const res = await fetch(url, {
    headers: { Accept: "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) throw new Error("rate source HTTP " + res.status);
  const declared = Number(res.headers?.get?.("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES)
    throw new Error("rate source body too large");
  let text;
  if (res.body && typeof res.body.getReader === "function") {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        try { await reader.cancel(); } catch { /* already closing */ }
        throw new Error("rate source body too large");
      }
      chunks.push(value);
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.byteLength; }
    text = new TextDecoder().decode(merged);
  } else {
    text = await res.text();
    if (text.length > MAX_BODY_BYTES) throw new Error("rate source body too large");
  }
  return JSON.parse(text);
}

// Primary: ExchangeRate-API open endpoint (no key, daily, includes PKR).
// Fallback: fawazahmed0 currency-api via jsDelivr CDN (no key, daily).
const SOURCES = [
  {
    name: "ExchangeRate-API (open.er-api.com)",
    url: "https://open.er-api.com/v6/latest/USD",
    parse: data => data?.result === "success"
      ? { rates: sanitizeRates(data.rates), updatedAt: data.time_last_update_utc || null }
      : null
  },
  {
    name: "currency-api (jsDelivr CDN)",
    url: "https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json",
    parse: data => ({ rates: sanitizeRates(data?.usd), updatedAt: data?.date || null })
  }
];

async function fetchSource(source, timeoutMs) {
  const parsed = source.parse(await fetchJson(source.url, timeoutMs));
  if (!parsed?.rates) return null;
  // Freshness gate: future (>1h) or >72h-old provider stamps are
  // rejected as unusable, never served as current rates.
  if (!validateRateTimestamp(parsed.updatedAt).ok) return null;
  return { ...parsed, source: source.name };
}

// Secondary validation on cache refresh only: best-effort compare the
// primary's PKR/EUR/GBP against the fallback source. Disagreement >3%
// is flagged (primary still preferred, display estimate never blocked;
// checkout charges USD/catalog prices, so no charge risk). Category-
// only log: no rate values.
async function validateAgainstFallback(primary) {
  try {
    const fallback = await fetchSource(SOURCES[1], 4000);
    if (!fallback) return "unavailable";
    for (const code of ["PKR", "EUR", "GBP"]) {
      const a = primary.rates[code];
      const b = fallback.rates[code];
      if (!Number.isFinite(a) || !Number.isFinite(b) || b <= 0) continue;
      if (Math.abs(a - b) / b > 0.03) {
        console.warn(JSON.stringify({ type: "currency_rate_validation_disagreement" }));
        return "disagreement";
      }
    }
    return "agreed";
  } catch { return "unavailable"; }
}

async function refreshRates() {
  const now = Date.now();
  for (let i = 0; i < SOURCES.length; i++) {
    try {
      const parsed = await fetchSource(SOURCES[i]);
      if (parsed) {
        const validation = i === 0
          ? await validateAgainstFallback(parsed) : "single_source";
        cache = { rates: parsed.rates, source: parsed.source,
          updatedAt: parsed.updatedAt, fetchedAt: now, validation };
        return { ...cache, stale: false };
      }
    } catch { /* try next source */ }
  }
  // Both sources down/unusable: serve the cache only within 48h of
  // fetch AND with a provider stamp still inside the 72h gate,
  // labelled stale with its age in the response.
  if (cache && now - cache.fetchedAt < STALE_MAX_MS
      && validateRateTimestamp(cache.updatedAt, now).ok)
    return { ...cache, stale: true };
  return null;
}

export async function getUsdRates({ force = false } = {}) {
  const now = Date.now();
  if (!force && cache && now - cache.fetchedAt < CACHE_TTL_MS)
    return { ...cache, stale: false };
  // In-flight dedupe: concurrent cache misses share one refresh
  // (one upstream fetch pair) instead of stampeding the providers.
  if (!inflight) {
    inflight = refreshRates().finally(() => { inflight = null; });
  }
  return inflight;
}

// Test hook: reset module cache between unit tests.
export function __resetCurrencyCache() { cache = null; inflight = null; }

// detectedCountryInput: the CF edge country code passed by the Worker
// dispatcher (string), or { country }. Falls back to request.cf.country
// when the caller did not pass one. Used transiently in this response
// only — never stored or logged.
export async function handleCurrencyRates(request, json, detectedCountryInput) {
  if (request.method !== "GET" && request.method !== "HEAD")
    return json({ ok: false, error: "Method not allowed." }, 405);
  const url = new URL(request.url);
  const from = (url.searchParams.get("from") || "USD").toUpperCase();
  const to = (url.searchParams.get("to") || "PKR").toUpperCase();
  if (!isSupportedCurrency(from) || !isSupportedCurrency(to))
    return json({ ok: false, code: "unsupported_currency", error: "Unsupported currency code." }, 400);
  const rawCountry = typeof detectedCountryInput === "string"
    ? detectedCountryInput
    : detectedCountryInput?.country ?? request?.cf?.country;
  const detectedCountry = normalizeCountryCode(rawCountry);
  const detectedCurrency = currencyForCountry(detectedCountry);
  const data = await getUsdRates();
  if (!data)
    return json({ ok: false, code: "rates_unavailable", error: "Exchange rates are temporarily unavailable. Prices are charged in USD unless checkout shows an exact charge in another currency." }, 503);
  const pair = convertAmount(1, from, to, data.rates);
  if (!pair)
    return json({ ok: false, code: "rates_unavailable", error: "Exchange rate for this pair is temporarily unavailable." }, 503);
  const freshness = validateRateTimestamp(data.updatedAt);
  return json({
    ok: true,
    base: "USD",
    from, to,
    rate: pair.rate,
    rates: { USD: 1, ...data.rates },
    currencies: CURRENCY_CODES,
    paymentSupported: PAYMENT_SUPPORTED,
    minorUnits: MINOR_UNITS,
    detectedCountry,
    detectedCurrency,
    source: data.source,
    // Daily providers — explicitly not real-time.
    providerUpdateFrequency: "daily",
    updatedAt: data.updatedAt,
    fetchedAt: new Date(data.fetchedAt).toISOString(),
    ageSeconds: freshness.ageSeconds,
    maxAgeSeconds: Math.floor(MAX_UPDATED_AGE_MS / 1000),
    cacheTtlSeconds: Math.floor(CACHE_TTL_MS / 1000),
    quoteExpiresAt: new Date(data.fetchedAt + CACHE_TTL_MS).toISOString(),
    stale: data.stale,
    validation: data.validation || "unavailable",
    note: "Display estimate only, based on daily exchange rates (not real-time). JEVEXA prices are charged in USD unless checkout explicitly shows an exact charge in another currency; your bank's final converted amount may differ."
  });
}

// r179 shared exact minor-unit formatter (email/server rendering;
// mirrors formatMinor in currency.js). Exact ISO precision — JPY 0dp,
// KWD 3dp — with a zero fraction trimmed for whole non-USD amounts
// (still the exact charge). USD keeps "USD $5.00"; PKR is always
// code-prefixed (Intl "Rs" is ambiguous); a bare "$" symbol for a
// non-USD currency is replaced by the ISO code prefix. Latin digits
// always. Returns null on invalid input — never an invented amount.
export function formatMinorAmount(minor, code, locale = "en-US") {
  const cur = String(code || "").toUpperCase();
  if (!CODE_SET.has(cur) || !Number.isInteger(minor)) return null;
  const minorDigits = MINOR_UNITS[cur];
  let digits = minorDigits;
  if (cur !== "USD" && digits > 0 && minor % 10 ** digits === 0) digits = 0;
  const value = minor / 10 ** minorDigits;
  if (!Number.isFinite(value)) return null;
  if (cur === "USD") return "USD $" + value.toFixed(2);
  let tag = typeof locale === "string" && locale ? locale : "en-US";
  if (!tag.includes("nu-")) tag += tag.includes("-u-") ? "-nu-latn" : "-u-nu-latn";
  try {
    if (cur === "PKR") {
      return "PKR " + new Intl.NumberFormat(tag, {
        minimumFractionDigits: digits, maximumFractionDigits: digits
      }).format(value);
    }
    const fmt = new Intl.NumberFormat(tag, {
      style: "currency", currency: cur, currencyDisplay: "symbol",
      minimumFractionDigits: digits, maximumFractionDigits: digits
    });
    const symbol = fmt.formatToParts(value)
      .find(part => part.type === "currency")?.value;
    if (symbol === "$") {
      return cur + " " + new Intl.NumberFormat(tag, {
        minimumFractionDigits: digits, maximumFractionDigits: digits
      }).format(value);
    }
    return fmt.format(value);
  } catch {
    return cur + " " + value.toFixed(digits);
  }
}
