// JEVEXA Currency Converter (r133, RapidGateway compliance).
// Server-side proxy + cache for free, no-key exchange-rate sources so no
// API key ever reaches the browser and rates are validated before display.
// Prices are always charged in USD; conversion is display-only.
export const CURRENCY_CODES = Object.freeze([
  "USD", "PKR", "EUR", "GBP", "INR", "AED", "SAR", "QAR", "KWD", "BDT",
  "LKR", "NPR", "CNY", "JPY", "AUD", "CAD", "CHF", "SGD", "MYR", "TRY",
  "ZAR", "NGN", "KES", "EGP"
]);
const CODE_SET = new Set(CURRENCY_CODES);
const CACHE_TTL_MS = 60 * 60 * 1000; // rates update daily upstream; 1h cache
const STALE_MAX_MS = 48 * 60 * 60 * 1000; // never serve older than 48h as "rates"
let cache = null; // { rates, source, updatedAt, fetchedAt }

export function isSupportedCurrency(code) {
  return typeof code === "string" && CODE_SET.has(code.toUpperCase());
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

function sanitizeRates(raw) {
  if (!raw || typeof raw !== "object") return null;
  const rates = {};
  for (const code of CURRENCY_CODES) {
    if (code === "USD") continue;
    const v = Number(raw[code] ?? raw[code.toLowerCase()]);
    if (Number.isFinite(v) && v > 0 && v < 1e9) rates[code] = v;
  }
  // PKR is the home-market currency; a payload without it, or with a
  // wildly implausible PKR rate, is not usable (fall through to fallback).
  if (!rates.PKR || rates.PKR < 100 || rates.PKR > 600 || Object.keys(rates).length < 10) return null;
  return rates;
}

async function fetchJson(url) {
  const res = await fetch(url, {
    headers: { Accept: "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(6000)
  });
  if (!res.ok) throw new Error("rate source HTTP " + res.status);
  return res.json();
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

export async function getUsdRates({ force = false } = {}) {
  const now = Date.now();
  if (!force && cache && now - cache.fetchedAt < CACHE_TTL_MS)
    return { ...cache, stale: false };
  for (const source of SOURCES) {
    try {
      const parsed = source.parse(await fetchJson(source.url));
      if (parsed?.rates) {
        cache = { rates: parsed.rates, source: source.name, updatedAt: parsed.updatedAt, fetchedAt: now };
        return { ...cache, stale: false };
      }
    } catch { /* try next source */ }
  }
  if (cache && now - cache.fetchedAt < STALE_MAX_MS)
    return { ...cache, stale: true };
  return null;
}

// Test hook: reset module cache between unit tests.
export function __resetCurrencyCache() { cache = null; }

export async function handleCurrencyRates(request, json) {
  if (request.method !== "GET" && request.method !== "HEAD")
    return json({ ok: false, error: "Method not allowed." }, 405);
  const url = new URL(request.url);
  const from = (url.searchParams.get("from") || "USD").toUpperCase();
  const to = (url.searchParams.get("to") || "PKR").toUpperCase();
  if (!isSupportedCurrency(from) || !isSupportedCurrency(to))
    return json({ ok: false, code: "unsupported_currency", error: "Unsupported currency code." }, 400);
  const data = await getUsdRates();
  if (!data)
    return json({ ok: false, code: "rates_unavailable", error: "Exchange rates are temporarily unavailable. Prices are charged in USD." }, 503);
  const pair = convertAmount(1, from, to, data.rates);
  if (!pair)
    return json({ ok: false, code: "rates_unavailable", error: "Exchange rate for this pair is temporarily unavailable." }, 503);
  return json({
    ok: true,
    base: "USD",
    from, to,
    rate: pair.rate,
    rates: { USD: 1, ...data.rates },
    currencies: CURRENCY_CODES,
    source: data.source,
    updatedAt: data.updatedAt,
    fetchedAt: new Date(data.fetchedAt).toISOString(),
    stale: data.stale,
    note: "Display estimate only. JEVEXA prices are charged in USD; your bank's final converted amount may differ."
  });
}
