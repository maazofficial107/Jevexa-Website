import { BOOST_PACKS, PLANS_TRUTH, SITE_URL } from "./studio-truth.mjs";
import { recordServerTelemetryEvent } from "./telemetry.mjs";
import { isSupportedCurrency, isPaymentSupportedCurrency } from "./currency.mjs";

const VERSION = "2026-10";
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const utf8 = new TextEncoder();
const plans = Object.values(PLANS_TRUTH).filter(p => p.monthlyPrice > 0);
const events = new Set(["order.paid", "order.refunded", "chargeback.created", "dispute.created",
  "dispute.updated", "checkout.updated", "subscription.created", "subscription.updated", "subscription.canceled",
  "subscription.revoked", "subscription.uncanceled", "subscription.past_due", "subscription.active"]);
// Polar computes order amounts in integer cents; allow one cent of rounding
// slack when cross-checking list - discount = net and net + tax = total.
const AMOUNT_TOLERANCE_CENTS = 1;
const MAX_CATALOG_PAGES = 20;

// The billing-alert webhook URL is a secret: https only, no embedded
// credentials, never logged or returned. Returns the parsed URL or null.
function validAlertWebhookUrl(env) {
  const raw = String(env?.BILLING_ALERT_WEBHOOK_URL || "").trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return url;
  } catch { return null; }
}

// Queue a billing/operator alert in the DB (deduped on category+event_id),
// then optionally post it to BILLING_ALERT_WEBHOOK_URL. Observability
// contract (B-04): always returns { queued, duplicate, external } and logs
// one structured line with category/event_id/status only — never the URL,
// never the payload. A duplicate queue result skips the external POST, so
// Polar redelivery cannot spam the operator channel. If the queue call
// itself fails we still post once for this delivery and log
// alert_queue_failed; a later redelivery may post again because no dedupe
// record exists — that failure is now visible in logs instead of silent.
// Never throws: alerting must not block or fail the webhook response.
export async function enqueuePolarAlert(env, dbAdjust, alert) {
  let queued = null;
  let queueFailed = false;
  try {
    queued = await dbAdjust({ kind: "alert_only", ...alert });
  } catch { queueFailed = true; /* Non-fatal if migration not applied yet */ }
  const duplicate = queued?.duplicate === true;
  let external;
  if (duplicate) {
    external = "skipped_duplicate";
  } else {
    const hook = validAlertWebhookUrl(env);
    if (!hook) {
      external = String(env?.BILLING_ALERT_WEBHOOK_URL || "").trim()
        ? "failed" : "not_configured";
    } else {
      try {
        const res = await fetch(hook, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          redirect: "error",
          signal: AbortSignal.timeout(4000),
          body: JSON.stringify({ source: "jevexa-polar", timestamp: new Date().toISOString(), ...alert })
        });
        external = res.ok ? "sent" : "failed";
      } catch { external = "failed"; }
    }
  }
  console.info(JSON.stringify({
    type: "billing_alert",
    category: alert?.category || null,
    event_id: alert?.event_id || null,
    queued: queued !== null,
    duplicate,
    external,
    ...(queueFailed ? { alert_queue_failed: true } : {})
  }));
  return { queued: queued !== null, duplicate, external };
}

// Pack IDs must be unique, non-subscription products. A missing pin no longer
// silently disables the pack: checkout/webhook resolution falls back to an
// exact catalog match (see resolveBoostPack). Keep resolving paid deliveries
// while checkout is paused.
function packId(env, key) {
  const id = env["POLAR_PRODUCT_PACK_" + key.toUpperCase()]?.trim().toLowerCase();
  if (!UUID.test(id) || Object.values(env.POLAR_PRODUCTS || {}).some(pin => String(pin).toLowerCase() === id)) return null;
  return Object.keys(BOOST_PACKS).filter(k =>
    env["POLAR_PRODUCT_PACK_" + k.toUpperCase()]?.trim().toLowerCase() === id).length === 1 ? id : null;
}

// Packs resolved from the catalog during checkout/webhook handling, cached
// briefly so the synchronous enabledPacks() config surface can include them
// within the same isolate. Env pins always take priority and need no cache.
let resolvedPacksCache;
function cacheResolvedPack(env, pack, id) {
  if (!resolvedPacksCache || resolvedPacksCache.env !== env || resolvedPacksCache.until <= Date.now())
    resolvedPacksCache = { env, packs: {}, until: Date.now() + 60000 };
  resolvedPacksCache.packs[pack] = id;
}

// Synchronous config surface for Boost packs. A pack is listed only when it
// has a valid POLAR_PRODUCT_PACK_* pin (or was resolved from the catalog
// earlier in this isolate); the checkout UI treats an unlisted pack as
// honestly unavailable instead of sending the buyer to a dead checkout.
// The pins are intentionally absent from wrangler.jsonc: the owner must copy
// the three pack product IDs from the Polar dashboard (never invent them).
export function enabledPacks(env) {
  if (!polarEnabled(env)) return [];
  const cached = resolvedPacksCache?.env === env && resolvedPacksCache.until > Date.now()
    ? Object.keys(resolvedPacksCache.packs) : [];
  return Object.keys(BOOST_PACKS).filter(key => packId(env, key) || cached.includes(key));
}

// Async config surface (r98n earning fix + B-01): on a cold isolate with
// no env pins, enabledPacks() returned [] and the Boost CTAs dead-ended
// even though checkout resolves packs from the Polar catalog; conversely a
// pinned pack was listed even if archived/renamed/price-drifted in Polar.
// Verify every pack against the catalog here (cached 60s per isolate) so
// config lists only what checkout can actually sell. Bounded wait:
// config.js must never hang on Polar.
export async function enabledPacksAsync(env) {
  if (!polarEnabled(env)) return [];
  // Verify every pack against the live catalog, pins included: a pinned
  // product that was archived (absent from the is_archived=false catalog),
  // renamed or price-drifted in Polar must not be listed as sellable.
  // Catalog failure or the 2.5s bound falls back to the synchronous list
  // (pins + earlier catalog resolutions), because the pinned checkout path
  // re-verifies the product individually and config.js must never hang.
  const verifyAll = (async () => {
    const products = await packCatalog(env);
    return Object.keys(BOOST_PACKS).filter(key => {
      const pinned = packId(env, key);
      if (pinned) {
        const product = products.find(p => p?.id?.toLowerCase() === pinned);
        return !!product && verifyBoostProduct(product, key);
      }
      const matches = boostPackMatches(products, key, env);
      if (matches.length !== 1) return false;
      cacheResolvedPack(env, key, matches[0].id);
      return true;
    });
  })().catch(() => null);
  const timeout = new Promise(resolve => setTimeout(() => resolve(null), 2500));
  const resolved = await Promise.race([verifyAll, timeout]);
  return resolved ?? enabledPacks(env);
}

// Polar is fully configured only in production with the enable flag, all
// eight pinned subscription products, and the required secrets present.
function polarConfigured(env) {
  return env?.JEVEXA_ENVIRONMENT === "production" && env.POLAR_ENABLED === "true"
    && plans.every(p => ["monthly","annual"].every(c => UUID.test(env.POLAR_PRODUCTS?.[p.key + "_" + c])))
    && [env.POLAR_ACCESS_TOKEN, env.POLAR_WEBHOOK_SECRET, env.SUPABASE_SERVICE_ROLE_KEY]
      .every(value => typeof value === "string" && value.trim());
}

// Single payments switch shared by Polar checkout and the worker's legacy
// activation path (r98, audit M10). Previously unset meant "on" here and
// "paused" in worker.js. The one default now is:
//   "true"          -> active (explicit opt-in, incl. legacy activation)
//   any other value -> paused (explicit kill switch, e.g. "false")
//   unset / empty   -> active ONLY when Polar is fully configured above;
//                      otherwise paused, so an unconfigured deploy can
//                      never start selling by accident.
// Live behaviour is unchanged: production Polar is configured and the
// variable is unset there, so checkout stays active exactly as before,
// while /config.js paymentsPaused output is identical in every state.
export function paymentsActive(env) {
  const flag = String(env?.JEVEXA_PAYMENTS_ACTIVE ?? "").trim().toLowerCase();
  if (flag === "true") return true;
  if (flag) return false;
  return polarConfigured(env);
}

export function polarEnabled(env) {
  return polarConfigured(env) && paymentsActive(env);
}

// Operator health assertion for Polar config (B-01/B-15): booleans and
// counts only — never secrets, pin UUIDs or the alert URL. boostPacks
// "pin" = valid env pin, "catalog" = resolved from the catalog earlier in
// this isolate, "missing" = neither (on a cold isolate that means
// not-yet-resolved, not proof the pack is absent from Polar; checkout
// resolution remains authoritative). Wired into the admin billing-alerts
// response; deliberately not published on the public health endpoint.
export function polarConfigHealth(env = {}) {
  env = env || {};
  const subscriptionPins = new Set(plans.flatMap(p => ["monthly", "annual"]
    .map(c => env?.POLAR_PRODUCTS?.[p.key + "_" + c])
    .filter(pin => UUID.test(pin || ""))
    .map(pin => String(pin).toLowerCase()))).size;
  const cached = resolvedPacksCache?.env === env && resolvedPacksCache.until > Date.now()
    ? Object.keys(resolvedPacksCache.packs) : [];
  return {
    configured: polarConfigured(env),
    enabled: polarEnabled(env),
    paymentsActive: paymentsActive(env),
    subscriptionPins,
    boostPacks: Object.fromEntries(Object.keys(BOOST_PACKS).map(key => [
      key, packId(env, key) ? "pin" : cached.includes(key) ? "catalog" : "missing"
    ])),
    alertWebhookConfigured: validAlertWebhookUrl(env) !== null
  };
}

async function api(env, path, body) {
  const res = await fetch("https://api.polar.sh/v1/" + path, {
    method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(9000),
    headers: { Authorization: "Bearer " + env.POLAR_ACCESS_TOKEN,
      "Polar-Version": VERSION, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined
  });
  if (!res.ok) {
    const error = new Error("Polar API unavailable (" + res.status + ")");
    error.status = res.status;
    throw error;
  }
  return res.json();
}

// The pinned offer behind a product UUID, or null when the product is not one
// of the eight pinned subscription products.
export function offerForProduct(env, productId) {
  if (!UUID.test(productId || "")) return null;
  for (const plan of plans) {
    for (const cycle of ["monthly", "annual"]) {
      const key = plan.key + "_" + cycle;
      if (String(env?.POLAR_PRODUCTS?.[key] || "").toLowerCase() === productId.toLowerCase()) {
        return { key, plan: plan.key, planName: plan.name, cycle,
          interval: cycle === "annual" ? "year" : "month",
          cents: Math.round(plan[cycle + "Price"] * 100),
          monthlyCredits: plan.monthlyCredits, credits: plan[cycle + "Credits"] };
      }
    }
  }
  return null;
}

function pinsConfigured(env) {
  return Object.values(env?.POLAR_PRODUCTS || {}).some(pin => UUID.test(pin || ""));
}

// Validate a paid order's amounts against the list price. Polar fields:
// subtotal_amount = list before discount/tax, discount_amount, net_amount =
// after discount before tax, tax_amount, total_amount = net + tax. A
// discounted order is valid (and must grant) when the paid net amount is
// positive, no more than list, and the totals are mutually consistent.
// Returns the normalized amounts, or null when genuinely invalid/mismatched.
// C-14 zero-net policy (explicit): a 100%-discount order grants ONLY
// when the owner has opted in with POLAR_ALLOW_ZERO_NET_ORDERS=true
// (promo/test codes). Default OFF: zero-net orders are rejected and
// alerted, never silently granted or stranded without a trace. Even
// when opted in, amounts must be exactly consistent (discount == list,
// paid == 0, tax == 0, total == 0) and the grant is alerted.
export function zeroNetOrdersAllowed(env) {
  return String(env?.POLAR_ALLOW_ZERO_NET_ORDERS || "").trim().toLowerCase() === "true";
}

export function validatePaidOrderAmounts(order, listCents, { allowZeroNet = false } = {}) {
  if (!order || !Number.isInteger(listCents) || listCents <= 0) return null;
  const discount = order.discount_amount ?? 0;
  const tax = order.tax_amount ?? 0;
  if (!Number.isInteger(order.subtotal_amount) || order.subtotal_amount !== listCents) return null;
  if (!Number.isInteger(discount) || discount < 0 || discount > listCents) return null;
  if (!Number.isInteger(tax) || tax < 0) return null;
  const paid = order.net_amount ?? (listCents - discount);
  if (!Number.isInteger(paid) || paid < 0 || paid > listCents) return null;
  if (Math.abs(paid - (listCents - discount)) > AMOUNT_TOLERANCE_CENTS) return null;
  const total = order.total_amount ?? (paid + tax);
  if (!Number.isInteger(total) || total < 0) return null;
  if (Math.abs(total - (paid + tax)) > AMOUNT_TOLERANCE_CENTS) return null;
  const zeroNet = paid === 0 && total === 0;
  if (zeroNet && !allowZeroNet) return null;
  if (!zeroNet && (paid <= 0 || total <= 0)) return null;
  if (discount === listCents && !zeroNet) return null;
  return { listCents, discountCents: discount, paidCents: paid, taxCents: tax, totalCents: total, zeroNet };
}

// Active fixed catalog prices as { currency(lower): minorAmount }, or null
// when the product carries anything we cannot price exactly: a non-fixed
// active price, a duplicate currency, a non-integer/non-positive amount,
// or a currency Polar cannot present (KWD / outside the display set).
// Multi-currency catalogs (r136) are expected: USD stays mandatory and
// exact; extra currencies only become chargeable when present here.
export function catalogPrices(product) {
  const prices = product?.prices?.filter(price => !price.is_archived) || [];
  if (!prices.length) return null;
  const out = {};
  for (const price of prices) {
    const currency = String(price.price_currency || "").toLowerCase();
    // M1 (r136 audit): a non-chargeable extra price (unsupported currency,
    // non-fixed, bad amount) must never make the product unbuyable in USD;
    // ignore it. Duplicate chargeable currency is ambiguous -> disqualify.
    if (price.amount_type !== "fixed" || !isPaymentSupportedCurrency(currency)
      || !Number.isInteger(price.price_amount) || price.price_amount <= 0) continue;
    if (Object.hasOwn(out, currency)) return null;
    out[currency] = price.price_amount;
  }
  if (!Object.keys(out).length) return null;
  return out;
}

// Only a unique pinned subscription with an exact fixed USD price may
// back each offer. Pin by ID so similarly named products cannot be sold
// by accident. Extra active fixed prices in payment-supported currencies
// ride along in `prices` for exact-currency checkout (r136).
export function matchProducts(products, pins = {}) {
  const offers = {};
  for (const plan of plans) {
    for (const cycle of ["monthly", "annual"]) {
      const key = plan.key + "_" + cycle;
      const cents = Math.round(plan[cycle + "Price"] * 100);
      const matches = products.filter(p => {
        const prices = catalogPrices(p);
        return p.id === pins[key]
          && UUID.test(p.id) && !p.is_archived && p.is_recurring
          && p.recurring_interval === (cycle === "annual" ? "year" : "month")
          && p.recurring_interval_count === 1 && prices?.usd === cents;
      });
      if (matches.length === 1)
        offers[key] = { product_id: matches[0].id, cents, prices: catalogPrices(matches[0]) };
    }
  }
  if (new Set(Object.values(offers).map(o => o.product_id)).size !== Object.keys(offers).length)
    throw new Error("Duplicate product mapping");
  return offers;
}

// Fail-closed verification that a Polar product IS the named Boost pack:
// UUID id, exact product name, one-time (non-recurring), not archived, and
// an active fixed USD price at the pack's exact cents. Extra fixed prices
// in other currencies are the exact catalog charges for those
// currencies (r142, migration #41 stores the charge currency and the
// prepare snapshot is compared exactly in the webhook). Used for both
// the env-pin checkout path (a pin
// pointing at a different one-time product with the same price must
// never sell it) and catalog matching.
export function verifyBoostProduct(product, pack) {
  const spec = BOOST_PACKS[pack];
  if (!spec || !product || !UUID.test(product.id || "")) return false;
  return !product.is_archived && product.is_recurring === false
    && typeof product.name === "string" && product.name.trim() === spec.name
    && catalogPrices(product)?.usd === spec.cents;
}

// Exact catalog candidates for one Boost pack: verifyBoostProduct plus
// never a pinned subscription product or another pack's pinned product.
function boostPackMatches(products, pack, env = {}) {
  const reserved = new Set([
    ...Object.values(env.POLAR_PRODUCTS || {}),
    ...Object.keys(BOOST_PACKS).filter(k => k !== pack).map(k => packId(env, k))
  ].filter(Boolean).map(id => String(id).toLowerCase()));
  const seen = new Set();
  return products.filter(p => {
    if (!p || seen.has(p.id)) return false;
    seen.add(p.id);
    return verifyBoostProduct(p, pack) && !reserved.has(p.id.toLowerCase());
  });
}

// Unique exact catalog match per pack, for packs without an env pin.
export function matchBoostPacks(products, env = {}) {
  const out = {};
  for (const pack of Object.keys(BOOST_PACKS)) {
    const matches = boostPackMatches(products, pack, env);
    if (matches.length === 1) out[pack] = matches[0].id;
  }
  return out;
}

// Boost offers shaped like plan offers ({product_id, cents: USD list,
// prices: {currency: minor}}) so resolveCharge/buildChargeQuotes treat
// Boost exactly like plans (r142). Env pin wins when it verifies;
// otherwise a unique exact catalog match. Missing/ambiguous -> no
// offer (declaration falls back to the USD truth + acknowledgement).
export function matchBoostOffers(products, env = {}) {
  const out = {};
  for (const pack of Object.keys(BOOST_PACKS)) {
    const pinned = packId(env, pack);
    const matches = boostPackMatches(products, pack, env);
    const product = pinned
      ? matches.find(p => p.id === pinned)
      : (matches.length === 1 ? matches[0] : null);
    if (product)
      out[pack] = { product_id: product.id, cents: BOOST_PACKS[pack].cents,
        prices: catalogPrices(product) };
  }
  return out;
}

async function boostOffers(env) {
  return matchBoostOffers(await packCatalog(env), env);
}

// List minor amount a Boost order must validate against (r142): USD is
// the pinned exact cents; a non-USD order validates against the
// catalog fixed price for that currency when resolvable, else the
// order subtotal — either way the DB prepare snapshot (cents+currency,
// server-created from catalog truth) must match exactly before any
// grant, so a manipulated amount cannot credit. KWD/unknown -> null.
export function boostListMinor(pack, currency, subtotal, prices) {
  const spec = BOOST_PACKS[pack];
  const cur = String(currency || "").toLowerCase();
  if (!spec || !isPaymentSupportedCurrency(cur)) return null;
  if (cur === "usd") return spec.cents;
  const catalogMinor = prices?.[cur];
  if (Number.isInteger(catalogMinor) && catalogMinor > 0) return catalogMinor;
  return Number.isInteger(subtotal) && subtotal > 0 ? subtotal : null;
}

// Fetch the full product catalog, following pagination instead of failing
// when the organization has more than one page of products.
async function fetchProducts(env, recurringOnly) {
  const items = [];
  let page = 1;
  let maxPage = 1;
  do {
    const query = "products/?is_archived=false&limit=100&page=" + page
      + (recurringOnly ? "&is_recurring=true" : "");
    const data = await api(env, query);
    if (!Array.isArray(data.items)) throw new Error("Incomplete catalog");
    items.push(...data.items);
    maxPage = Number.isInteger(data.pagination?.max_page) ? data.pagination.max_page : page;
    if (maxPage > MAX_CATALOG_PAGES) throw new Error("Incomplete catalog");
    page++;
  } while (page <= maxPage);
  return items;
}

let cached;
async function catalog(env, fresh = false) {
  if (!fresh && cached?.env === env && cached.until > Date.now()) return cached.offers;
  const offers = matchProducts(await fetchProducts(env, true), env.POLAR_PRODUCTS);
  cached = { env, offers, until: Date.now() + 60000 };
  return offers;
}

let packCatalogCache;
async function packCatalog(env) {
  if (packCatalogCache?.env === env && packCatalogCache.until > Date.now()) return packCatalogCache.products;
  const products = await fetchProducts(env, false);
  packCatalogCache = { env, products, until: Date.now() + 60000 };
  return products;
}

// Resolve a Boost pack to a product: env pin first, otherwise a unique exact
// catalog match. Returns { id, source, product? }, or null when the pack is
// missing/ambiguous in the catalog. Throws when the catalog cannot be read,
// so callers can answer with a retryable unavailable error instead of
// silently disabling the pack.
export async function resolveBoostPack(env, pack) {
  const pinned = packId(env, pack);
  if (pinned) return { id: pinned, source: "pin" };
  const matches = boostPackMatches(await packCatalog(env), pack, env);
  if (matches.length !== 1) return null;
  cacheResolvedPack(env, pack, matches[0].id);
  return { id: matches[0].id, source: "catalog", product: matches[0] };
}

function bytes(base64) {
  return Uint8Array.from(atob(base64), c => c.charCodeAt(0));
}

async function verify(headers, raw, secret) {
  const id = headers.get("webhook-id");
  const ts = headers.get("webhook-timestamp");
  if (!id || !/^[\w-]{1,200}$/.test(id) || !/^\d{10}$/.test(ts)
      || Math.abs(Math.floor(Date.now() / 1000) - Number(ts)) > 300) return false;
  const prefix = utf8.encode(id + "." + ts + ".");
  const message = new Uint8Array(prefix.length + raw.length);
  message.set(prefix);
  message.set(raw, prefix.length);
  const signatures = (headers.get("webhook-signature") || "").split(/\s+/)
    .filter(s => /^v1,[A-Za-z0-9+/]{43}=$/.test(s)).slice(0, 8);
  if (!signatures.length) return false;
  // Polar supports Standard Webhooks and pre-September 2026 UTF-8 keys.
  const keys = [utf8.encode(secret)];
  if (secret.startsWith("whsec_")) {
    try { keys.unshift(bytes(secret.slice(6).replaceAll("-", "+").replaceAll("_", "/"))); } catch { /* legacy secret */ }
  }
  for (const material of keys) {
    if (!material.length) continue;
    const key = await crypto.subtle.importKey("raw", material, {name:"HMAC", hash:"SHA-256"}, false, ["verify"]);
    for (const signature of signatures) {
      if (await crypto.subtle.verify("HMAC", key, bytes(signature.slice(3)), message)) return true;
    }
  }
  return false;
}

// Normalize a verified webhook event for the billing RPC. The optional env
// enables pinned-product validation and plan/credit enrichment; without it
// the payload keeps its previous shape and the database snapshot checks
// remain authoritative. `cents` always stays the LIST price so the existing
// RPC snapshot comparison keeps working for discounted orders; the amount
// actually paid travels in paid_cents/discount_cents/total_cents.
export function normalizeEvent(event, id, env) {
  const { type, data: d } = event;
  const order = type === "order.paid";
  const checkout = type === "checkout.updated";
  const sub = order ? d.subscription : checkout ? null : d;
  const meta = { ...sub?.metadata, ...d.metadata };
  const user = d.customer?.external_id || d.external_customer_id || meta.user_id;
  const product = d.product_id || sub?.product_id;
  if (!UUID.test(user) || !UUID.test(product) || !UUID.test(d.id)
    || (meta.user_id && user !== meta.user_id) || !Number.isFinite(Date.parse(event.timestamp))
    || (!checkout && (!UUID.test(sub?.id) || (d.subscription_id && sub.id !== d.subscription_id)))) return null;
  const offer = offerForProduct(env, product);
  // Grant-affecting events must reference a pinned product when pins are
  // configured; lifecycle notices (canceled/revoked/...) for legacy products
  // still flow so access can end correctly.
  if (pinsConfigured(env) && !offer
    && (order || type === "subscription.updated" || type === "subscription.active")) return null;
  const out = {
    event_id: id, kind: type, occurred: event.timestamp, user_id: user, product_id: product,
    checkout_id: checkout ? d.id : d.checkout_id || sub?.checkout_id,
    attempt: meta.jevexa_attempt, subscription_id: sub?.id, status: checkout ? d.status : sub.status,
    cancel_at_end: sub?.cancel_at_period_end === true, ended_at: sub?.ended_at
  };
  // Charge currency (r136): USD path is unchanged and exact. A non-USD
  // subscription/order is only grantable in a Polar presentment currency
  // on a pinned product; anything else (incl. KWD) is rejected so the
  // webhook alerts instead of granting on an unvalidated amount. The DB
  // has no currency column yet: `cents` carries the list minor amount in
  // the charge currency and must match the prepare snapshot exactly.
  const subCurrency = typeof sub?.currency === "string" ? sub.currency.toLowerCase() : null;
  const orderCurrency = order && typeof d.currency === "string" ? d.currency.toLowerCase() : null;
  const eventCurrency = order ? orderCurrency : subCurrency;
  if (eventCurrency && !isPaymentSupportedCurrency(eventCurrency)) return null;
  if (eventCurrency && eventCurrency !== "usd" && !offer) return null;
  if (offer) {
    // Current-plan snapshot for the RPC: on a portal plan change this is the
    // NEW plan, so the RPC can move the checkout snapshot, plan field and
    // monthly allowance to it. event_id (plus dedupe_key) makes a duplicate
    // delivery a no-op in the RPC instead of a second grant.
    // Non-USD list amount: the subscription's own recurring amount (the
    // catalog price in that currency; discounted subs carry the
    // discounted amount, so a discounted non-USD plan change can still
    // mismatch the renewal subtotal and strand for operator review —
    // never a wrong grant). subscription.updated without a usable
    // non-USD amount is rejected rather than snapshotting USD cents.
    let listCents = offer.cents;
    if (eventCurrency && eventCurrency !== "usd" && order
        && Number.isInteger(d.subtotal_amount) && d.subtotal_amount > 0)
      listCents = d.subtotal_amount;
    if (eventCurrency && eventCurrency !== "usd" && !order) {
      if (!Number.isInteger(sub?.amount) || sub.amount <= 0) {
        if (type === "subscription.updated") return null;
      } else listCents = sub.amount;
    }
    Object.assign(out, {
      plan_id: offer.plan, billing_interval: offer.cycle, interval: offer.interval,
      monthly_credits: offer.monthlyCredits, credits: offer.credits, list_cents: listCents,
      ...(eventCurrency ? { currency: eventCurrency } : {})
    });
    const pending = offerForProduct(env, sub?.pending_update?.product_id);
    if (pending && pending.key !== offer.key) {
      let pendingCents = pending.cents;
      if (eventCurrency && eventCurrency !== "usd") {
        const pendingAmount = sub.pending_update?.amount;
        // Unknown non-USD pending amount: reject (alert) instead of
        // letting the RPC apply the change immediately or snapshot USD.
        if (!Number.isInteger(pendingAmount) || pendingAmount <= 0) return null;
        pendingCents = pendingAmount;
      }
      Object.assign(out, {
        pending_plan_id: pending.plan, pending_billing_interval: pending.cycle,
        pending_product_id: sub.pending_update.product_id,
        pending_monthly_credits: pending.monthlyCredits,
        pending_list_cents: pendingCents
      });
    }
  } else if (checkout && typeof d.currency === "string"
      && isPaymentSupportedCurrency(d.currency)) {
    out.currency = d.currency.toLowerCase();
  }
  if (!order && sub) {
    const start = sub.current_period_start;
    const end = sub.current_period_end;
    if (Date.parse(start) < Date.parse(end)) Object.assign(out, { start, end });
    if (type === "subscription.updated")
      out.dedupe_key = ["polar", "subscription.updated", sub.id, product,
        sub.current_period_start || "", sub.current_period_end || "",
        out.status || "", out.cancel_at_end ? "cancel" : "keep"].join(":");
  }
  if (order) {
    // Order and subscription currencies must agree exactly and be a
    // Polar presentment currency. USD validates against the pinned
    // offer's exact cents (unchanged); non-USD validates internal
    // consistency against the order subtotal (the catalog list amount
    // in that currency) and the DB prepare snapshot compare.
    if (d.paid !== true || !orderCurrency || sub.product_id !== product
      || subCurrency !== orderCurrency || sub.recurring_interval_count !== 1
      || !["month", "year"].includes(sub.recurring_interval)) return null;
    if (offer && sub.recurring_interval !== offer.interval) return null;
    const listCents = orderCurrency === "usd"
      ? (offer ? offer.cents : d.subtotal_amount) : d.subtotal_amount;
    const amounts = validatePaidOrderAmounts(d, listCents, { allowZeroNet: zeroNetOrdersAllowed(env) });
    if (!amounts) return null;
    // Subscription amount is the list price, or the discounted recurring
    // amount when a discount is attached; either must agree with the order.
    if (!Number.isInteger(sub.amount) || sub.amount < 0 || sub.amount > listCents
      || (sub.amount === 0 && !amounts.zeroNet)
      || (Math.abs(sub.amount - listCents) > AMOUNT_TOLERANCE_CENTS
        && Math.abs(sub.amount - amounts.paidCents) > AMOUNT_TOLERANCE_CENTS)) return null;
    const item = d.items?.find(i => !i.proration && i.start_timestamp && i.end_timestamp);
    const start = item?.start_timestamp || sub.current_period_start;
    const end = item?.end_timestamp || sub.current_period_end;
    if (!(Date.parse(start) < Date.parse(end))) return null;
    Object.assign(out, { order_id: d.id, cents: listCents, currency: orderCurrency, interval: sub.recurring_interval, start, end,
      paid_cents: amounts.paidCents, discount_cents: amounts.discountCents,
      tax_cents: amounts.taxCents, total_cents: amounts.totalCents,
      zero_net: amounts.zeroNet === true,
      refunded_cents: Number.isInteger(d.refunded_amount) && d.refunded_amount > 0
        ? d.refunded_amount : 0 });
  }
  return out;
}

// Current live subscription for plan-change responses. Needs the Polar token
// to carry subscriptions:read; callers fall back to a generic conflict when
// this lookup is unavailable.
async function lookupCurrentSubscription(env, userId) {
  const data = await api(env, "subscriptions/?external_customer_id="
    + encodeURIComponent(userId) + "&active=true&limit=100");
  const items = Array.isArray(data.items) ? data.items : [];
  const live = items.filter(s => s && UUID.test(s.id || "") && !s.ended_at
    && !["revoked", "incomplete_expired"].includes(s.status));
  const chosen = live.find(s => offerForProduct(env, s.product_id)) || live[0];
  if (!chosen) return null;
  return { subscription: chosen, offer: offerForProduct(env, chosen.product_id) };
}

// Phase 3 reconciliation (Batch A): alert/dead-letter only, never grants.
// Dead-letters stale pending adjustments in the DB, then (only when a
// Polar token is present) reads recent Polar orders and alerts on paid
// orders unknown to the JEVEXA ledger (off-site/stranded purchases).
// Guarded: absent token or unapplied #32 migration is a skip, not a crash.
export async function reconcilePolar(env, { config, rpc }) {
  const cfg = config(env);
  const call = async (payload) => {
    const res = await rpc(cfg, "jevexa_polar_reconcile", { p: payload });
    if (!res.ok) return null;
    return res.json().catch(() => null);
  };
  const dead = await call({ kind: "dead_letter" });
  if (!dead?.ok) return { ok: true, skipped: "reconciliation_unavailable" };
  if (!env?.POLAR_ACCESS_TOKEN?.trim())
    return { ok: true, deadLettered: dead.dead_lettered ?? 0, skipped: "polar_token_absent" };
  const orderIds = [];
  for (let page = 1; page <= 2; page++) {
    const data = await api(env, "orders/?limit=100&page=" + page);
    if (!Array.isArray(data.items)) throw new Error("Incomplete orders list");
    for (const order of data.items)
      if (order?.paid === true && UUID.test(order.id || "")) orderIds.push(order.id);
    const maxPage = Number.isInteger(data.pagination?.max_page) ? data.pagination.max_page : page;
    if (page >= maxPage) break;
  }
  const seen = await call({ kind: "seen_orders", order_ids: orderIds });
  if (!seen?.ok) return { ok: true, deadLettered: dead.dead_lettered ?? 0, skipped: "reconciliation_unavailable" };
  return { ok: true, deadLettered: dead.dead_lettered ?? 0,
    checkedOrders: orderIds.length, unknownOrders: seen.unknown_count ?? 0 };
}

// --- Guest checkout (r133, RapidGateway compliance) ---
// A guest pays through the same Polar checkout + verified webhook path as a
// registered user. The server creates an unconfirmed Supabase account for
// the guest email (no password, no login before payment); credits are only
// granted by the signature-verified Polar webhook to that account, and the
// buyer claims the account afterwards by proving email ownership
// (password-reset / magic link). An existing confirmed account can never be
// used through guest checkout.
export function validateGuestEmail(raw) {
  const email = String(raw || "").trim().toLowerCase();
  if (email.length < 5 || email.length > 254) return null;
  if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(email)) return null;
  return email;
}
// Selected display currency from a checkout body (r136): optional;
// absent/empty means USD. Anything present must be one of the 48
// display currencies or the request is a 400 — never silently coerced,
// so a manipulated client cannot smuggle an unvalidated charge code.
export function parseSelectedCurrency(raw) {
  if (raw === undefined || raw === null || raw === "") return { ok: true, currency: "USD" };
  if (typeof raw !== "string" || !isSupportedCurrency(raw.trim()))
    return { ok: false };
  return { ok: true, currency: raw.trim().toUpperCase() };
}

// Decide the exact charge for a subscription offer: the selected
// currency's active fixed catalog price when Polar can present it and
// the catalog carries it; otherwise the exact USD price (the selected
// amount is then a display estimate only). Plans and Boost packs
// (r142) share this helper and the same display=charge rule.
export function resolveCharge(offer, selectedCurrency) {
  const selected = String(selectedCurrency || "USD").toUpperCase();
  const minor = selected !== "USD" && isPaymentSupportedCurrency(selected)
    ? offer?.prices?.[selected.toLowerCase()] : null;
  if (Number.isInteger(minor) && minor > 0)
    return { chargeCurrency: selected, chargeAmountMinor: minor, selectedCurrency: selected, estimateOnly: false };
  return { chargeCurrency: "USD", chargeAmountMinor: offer.cents, selectedCurrency: selected, estimateOnly: selected !== "USD" };
}

// r138 M2 charge declaration: the authoritative exact charge for every
// plan/cycle and Boost pack at a selected display currency, derived
// ONLY from Polar catalog truth (matchProducts offers carry the active
// fixed prices; USD is mandatory and exact there). The checkout UI
// renders banner/button/ack/summary from this declaration BEFORE any
// session is created, so adding a non-USD catalog price later needs no
// frontend change: the declaration flips to that exact catalog amount
// (never an FX estimate) and the USD acknowledgement drops away.
// Boost declares its exact catalog charge the same way (r142,
// migration #41); a missing Boost offer falls back to the USD truth +
// acknowledgement. A missing plan offer declares nothing for that
// plan (null) — the UI must fall back to the USD truth + ack and the
// session-mismatch guard, never invent a charge.
export function buildChargeQuotes(offers, selectedCurrency, boost = null) {
  const selected = String(selectedCurrency || "USD").toUpperCase();
  const charges = {};
  for (const plan of plans) {
    for (const cycle of ["monthly", "annual"]) {
      const key = plan.key + "_" + cycle;
      const offer = offers?.[key];
      charges[key] = offer && Number.isInteger(offer.cents)
        ? { ...resolveCharge(offer, selected), usdAmountMinor: offer.cents }
        : null;
    }
  }
  for (const [pack, spec] of Object.entries(BOOST_PACKS)) {
    const offer = boost?.[pack];
    charges["boost_" + pack] = offer && Number.isInteger(offer.cents)
      ? { ...resolveCharge(offer, selected), usdAmountMinor: spec.cents }
      : {
          chargeCurrency: "USD", chargeAmountMinor: spec.cents,
          selectedCurrency: selected, estimateOnly: selected !== "USD",
          usdAmountMinor: spec.cents
        };
  }
  return charges;
}

// CF-Connecting-IP for Polar tax/country determination. Passed through
// transiently only — never logged or stored by us. Basic shape check so
// a spoofed/garbage header is dropped instead of forwarded.
function customerIpAddress(request) {
  const ip = String(request.headers.get("CF-Connecting-IP") || "").trim();
  if (ip.length > 45) return null;
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(ip)
    && ip.split(".").every(part => Number(part) <= 255)) return ip;
  if (/^[0-9a-f:]+$/i.test(ip) && ip.includes(":")) return ip;
  return null;
}

export function sanitizeGuestName(raw) {
  return String(raw || "").replace(/[<>"'\\\u0000-\u001f\u007f]/g, "").trim().slice(0, 80);
}
async function sbAdmin(cfg, path, options = {}) {
  const headers = new Headers(options.headers || {});
  headers.set("apikey", cfg.service);
  if (!/^sb_(?:publishable|secret)_/.test(cfg.service))
    headers.set("Authorization", "Bearer " + cfg.service);
  if (options.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  return fetch(cfg.url + path, { ...options, headers, redirect: "error", signal: AbortSignal.timeout(10000) });
}
// Resolve the account a guest checkout may pay into. Returns
// { user } | { conflict: true } | { unavailable: true }.
async function resolveGuestUser(cfg, email, name, rpc) {
  const create = await sbAdmin(cfg, "/auth/v1/admin/users", {
    method: "POST",
    body: JSON.stringify({
      email, email_confirm: false,
      app_metadata: { guest_checkout: true },
      user_metadata: { full_name: name || email.split("@")[0] }
    })
  });
  const created = await create.json().catch(() => null);
  if (create.ok && UUID.test(created?.id)) {
    // Profile row (best effort) so a later guest retry can find this
    // unconfirmed guest account by email; welcome wallet like a normal
    // signup (idempotent RPC; auth bootstrap re-provisions on claim).
    try {
      await sbAdmin(cfg, "/rest/v1/profiles?on_conflict=id", {
        method: "POST", headers: { Prefer: "resolution=ignore-duplicates" },
        body: JSON.stringify([{ id: created.id, email, full_name: name || email.split("@")[0], plan: "free", credits: 0 }])
      });
    } catch { /* best effort */ }
    // r179: welcome goes through the claim-or-queue RPC only (500/UTC-day
    // counter, email-confirmed gate). A guest-checkout account is
    // unconfirmed, so it queues as email_unconfirmed and is cancelled
    // once paid — welcome never stacks on a paid plan and the daily
    // ceiling cannot be bypassed here.
    try {
      await rpc(cfg, "jevexa_welcome_claim_or_queue", {
        p_user_id: created.id, p_cap: 500,
        p_guard_domain: String(email).split("@")[1]?.toLowerCase() || null
      });
    } catch { /* bootstrap covers it */ }
    return { user: { id: created.id, email }, created: true };
  }
  const exists = create.status === 422 || create.status === 400;
  if (!exists) return { unavailable: true };
  // Email already registered. Reuse ONLY an unconfirmed guest-checkout
  // account (abandoned earlier guest attempt): claiming it still requires
  // proving email ownership, so a payer cannot steal its credits.
  try {
    const pattern = email.replace(/([\\%_])/g, "\\$1");
    const lookup = await sbAdmin(cfg,
      "/rest/v1/profiles?select=id,email&email=ilike." + encodeURIComponent(pattern) + "&limit=1");
    const rows = await lookup.json().catch(() => null);
    const id = Array.isArray(rows) && UUID.test(rows[0]?.id) ? rows[0].id : null;
    if (!id) return { conflict: true };
    const got = await sbAdmin(cfg, "/auth/v1/admin/users/" + encodeURIComponent(id));
    const existing = await got.json().catch(() => null);
    if (got.ok && (existing?.app_metadata?.guest_checkout === true || existing?.user_metadata?.guest_checkout === true)
      && !existing.email_confirmed_at
      && String(existing.email || "").toLowerCase() === email)
      return { user: { id, email }, created: false };
    return { conflict: true };
  } catch { return { conflict: true }; }
}

export async function handlePolar(request, env, { config, auth, authorizeAdmin, rpc, read, json, verifyGuest }) {
  const url = new URL(request.url);
  const webhook = url.pathname === "/api/webhooks/polar";
  const listing = url.pathname === "/api/billing/plans";
  const chargeQuote = url.pathname === "/api/billing/charge-quote";
  const status = url.pathname === "/api/billing/polar/status";
  const portal = url.pathname === "/api/billing/polar/portal";
  const alertsEndpoint = url.pathname === "/api/admin/billing-alerts";
  // Explicit route table (B-02 companion): checkout is only ever these two
  // paths. An unknown path is a 404, never an implicit checkout fallthrough,
  // so a future dispatcher mistake cannot turn an arbitrary route into one.
  const checkoutPaths = new Set(["/api/billing/checkout", "/api/billing/polar/checkout", "/api/billing/guest-checkout"]);
  const guestCheckout = url.pathname === "/api/billing/guest-checkout";
  const isCheckoutPath = checkoutPaths.has(url.pathname);
  if (!webhook && !listing && !chargeQuote && !status && !portal && !alertsEndpoint && !isCheckoutPath)
    return json({ok:false, code:"not_found", error:"Not found."}, 404);
  const allowedMethod = (listing || chargeQuote || status || alertsEndpoint) ? "GET" : "POST";
  if (request.method !== allowedMethod) {
    const res = json({ok:false, code:"method_not_allowed", error:"Method not allowed."}, 405);
    try { res.headers.set("Allow", allowedMethod); } catch { /* header is best-effort */ }
    return res;
  }
  const unavailable = () => json({ok:false, code:"checkout_unavailable", error:"Checkout unavailable. Please try again later or contact support@jevexaai.com."}, 503);
  // r117: portal failures must never claim checkout is unavailable —
  // checkout was never attempted. A manual/test paid plan with no Polar
  // customer behind it gets its own code so the frontend can offer the
  // safe upgrade checkout instead of stranding the user.
  const portalUnavailable = () => json({ok:false, code:"portal_unavailable",
    error:"Billing portal is unavailable right now. Please try again later or contact support@jevexaai.com."}, 503);
  const noPolarSubscription = () => json({ok:false, code:"no_polar_subscription",
    error:"You don't have an active paid subscription yet."}, 404);
  // The checkout switch must never strand a paid order or stop renewals.
  if (webhook ? !env?.POLAR_WEBHOOK_SECRET?.trim() : (!status && !alertsEndpoint && !portal && !polarEnabled(env))) return unavailable();
  if (portal && (!env?.POLAR_ACCESS_TOKEN?.trim() || env?.JEVEXA_ENVIRONMENT !== "production")) return portalUnavailable();
  // Set only after signature verification (webhook) or auth (checkout), so
  // the outer catch can alert the operator about a stranded paid order
  // without ever alerting on unverified requests.
  let alertCtx = null;
  let checkoutClaim = null;
  try {
    const cfg = config(env);
    const db = async (payload, boost = false) => {
      const name = boost ? "jevexa_boost" : "jevexa_polar";
      const res = await rpc(cfg, name, {p:payload});
      if (!res.ok) throw new Error(name + " RPC failed (" + res.status + ")");
      return res.json();
    };
    const dbAdjust = async (payload) => {
      const res = await rpc(cfg, "jevexa_polar_adjust", {p:payload});
      if (!res.ok) throw new Error("jevexa_polar_adjust RPC failed (" + res.status + ")");
      return res.json();
    };
    if (alertsEndpoint) {
      if (typeof authorizeAdmin !== "function") return json({error:"Unauthorized."}, 401);
      const adminAuth = await authorizeAdmin(request, cfg, env);
      if (!adminAuth?.ok) return json({error: adminAuth?.error || "Forbidden."}, adminAuth?.status || 403);
      const rawLimit = Number.parseInt(url.searchParams.get("limit") || "50", 10);
      const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 200) : 50;
      const alerts = await dbAdjust({kind:"list_open_alerts", limit});
      // B-01/B-04 observability for the operator: config health booleans/
      // counts and whether the external alert webhook is configured
      // (boolean only, never the URL). Admin-gated above.
      const health = polarConfigHealth(env);
      return json(alerts && typeof alerts === "object" && !Array.isArray(alerts)
        ? { ...alerts, polarConfig: health,
            alertWebhookConfigured: health.alertWebhookConfigured }
        : alerts);
    }
    if (webhook) {
      const parsed = await read(request, 524288, true);
      if (parsed.error) return json({error:parsed.error}, parsed.status || 400);
      if (!await verify(request.headers, parsed.raw, env.POLAR_WEBHOOK_SECRET))
        return json({error:"Invalid signature."}, 403);
      let event;
      try { event = JSON.parse(new TextDecoder("utf-8", {fatal:true}).decode(parsed.raw)); }
      catch { return json({error:"Malformed event."}, 400); }
      if (!events.has(event?.type)) return json({ignored:true}, 202);
      if (event.api_version !== VERSION || !event.data) return json({error:"Unexpected event version or data."}, 400);
      const eventId = request.headers.get("webhook-id");
      const d = event.data;
      alertCtx = {
        event_id: eventId, kind: event.type,
        order_id: UUID.test(d.id) ? d.id
          : (UUID.test(d.order_id) ? d.order_id : null),
        subscription_id: UUID.test(d.subscription_id) ? d.subscription_id
          : (UUID.test(d.subscription?.id) ? d.subscription.id : null),
        user_id: UUID.test(d.customer?.external_id) ? d.customer.external_id
          : (UUID.test(d.external_customer_id) ? d.external_customer_id : null)
      };
      if (["order.refunded", "chargeback.created", "dispute.created", "dispute.updated"].includes(event.type)) {
        const orderId = event.type === "order.refunded" ? d.id : (d.order_id || d.order?.id || null);
        const subId = d.subscription_id || d.subscription?.id || d.order?.subscription_id || null;
        const userId = d.customer?.external_id || d.external_customer_id || d.metadata?.user_id || null;
        const refundedAmount = Number.isInteger(d.refunded_amount) ? d.refunded_amount
          : (Number.isInteger(d.amount) ? d.amount : 0);
        const disputeStatus = typeof d.status === "string" ? d.status.trim().toLowerCase().slice(0, 40) : "";
        const orderAmounts = d.subtotal_amount !== undefined ? d : (d.order || {});
        const checkoutId = d.checkout_id || d.order?.checkout_id || null;
        const adjusted = await dbAdjust({
          kind: event.type,
          event_id: eventId,
          order_id: UUID.test(orderId) ? orderId : "",
          subscription_id: UUID.test(subId) ? subId : "",
          checkout_id: UUID.test(checkoutId) ? checkoutId : "",
          user_id: UUID.test(userId) ? userId : "",
          refunded_amount: refundedAmount,
          subtotal_amount: Number.isInteger(orderAmounts.subtotal_amount) ? orderAmounts.subtotal_amount : null,
          net_amount: Number.isInteger(orderAmounts.net_amount) ? orderAmounts.net_amount : null,
          discount_amount: Number.isInteger(orderAmounts.discount_amount) ? orderAmounts.discount_amount : null,
          total_amount: Number.isInteger(orderAmounts.total_amount) ? orderAmounts.total_amount : null,
          // Charge currency when Polar reports a presentment currency;
          // the DB has no currency column yet, so adjustment matching
          // stays amount-based (documented r136 residual).
          currency: isPaymentSupportedCurrency(orderAmounts.currency || d.currency)
            ? String(orderAmounts.currency || d.currency).toLowerCase() : null,
          dispute_status: disputeStatus,
          occurred: event.timestamp
        });
        // P1: an unmatched refund/dispute (arrived before order.paid) must
        // be redelivered by Polar, never acknowledged and dropped. The
        // #31 migration parks it as pending instead (pending:true, 200).
        // Alert once (queue dedupes on category+event_id across
        // redeliveries) so a permanently unmatched adjustment is visible.
        if (adjusted?.unmatched) {
          await enqueuePolarAlert(env, dbAdjust, {
            severity: "warning", category: "unmatched_billing_adjustment",
            event_id: eventId,
            user_id: UUID.test(userId) ? userId : null,
            subscription_id: UUID.test(subId) ? subId : null,
            order_id: UUID.test(orderId) ? orderId : null,
            summary: `Polar ${event.type} arrived before its order was recorded; awaiting redelivery`
          });
          return json(adjusted, 503);
        }
        const netBasis = Number.isInteger(orderAmounts.net_amount) && orderAmounts.net_amount > 0
          ? orderAmounts.net_amount : orderAmounts.subtotal_amount;
        const isPartialRefund = event.type === "order.refunded"
          && Number.isInteger(netBasis) && netBasis > 0
          && refundedAmount > 0 && refundedAmount < netBasis;
        if (!adjusted?.duplicate
          && (event.type !== "order.refunded" || isPartialRefund || refundedAmount >= (netBasis || 1))) {
          await enqueuePolarAlert(env, dbAdjust, {
            severity: (event.type === "order.refunded" || (event.type === "dispute.updated" && ["won", "closed_won", "dismissed"].includes(disputeStatus))) ? "warning" : "critical",
            category: event.type,
            event_id: eventId,
            user_id: UUID.test(userId) ? userId : null,
            subscription_id: UUID.test(subId) ? subId : null,
            order_id: UUID.test(orderId) ? orderId : null,
            summary: `Polar ${event.type} received (refunded=${refundedAmount}${disputeStatus ? `, status=${disputeStatus}` : ""}${isPartialRefund ? ", partial" : ""})`
          });
        }
        return json(adjusted, adjusted.ok ? 200 : 409);
      }
      // Boost pack orders: pinned product, metadata naming the pack, or a
      // one-time purchase whose product resolves from the catalog fallback.
      const metaPack = typeof d.metadata?.jevexa_pack === "string" ? d.metadata.jevexa_pack : null;
      let pack = Object.keys(BOOST_PACKS).find(key => d.product_id && packId(env,key) === d.product_id) || null;
      if ((pack || metaPack) && event.type !== "order.paid") return json({ignored:true}, 202);
      if (event.type === "order.paid" && (pack || metaPack
        || (d.billing_reason === "purchase" && !offerForProduct(env, d.product_id)))) {
        const meta = d.metadata || {};
        const userId = d.customer?.external_id || d.external_customer_id || meta.user_id;
        if (metaPack && !Object.hasOwn(BOOST_PACKS, metaPack))
          return json({error:"Invalid pack order."}, 422);
        if (!pack) {
          // Resolve through the env pin or the exact catalog fallback. A
          // catalog read failure is retryable (503) so a paid order is not
          // stranded; a missing/ambiguous/mismatched product needs operator
          // mapping, then Polar redelivery.
          let resolved = null;
          let resolutionFailed = false;
          try {
            if (metaPack) {
              resolved = await resolveBoostPack(env, metaPack);
              if (resolved?.id === d.product_id) pack = metaPack;
            } else {
              const products = await packCatalog(env);
              pack = Object.keys(BOOST_PACKS).find(key =>
                boostPackMatches(products, key, env).some(p => p.id === d.product_id)) || null;
            }
          } catch { resolutionFailed = true; }
          if (!pack) {
            await enqueuePolarAlert(env, dbAdjust, {
              severity: "warning", category: "pack_mapping_missing", event_id: eventId,
              user_id: UUID.test(userId) ? userId : null, order_id: UUID.test(d.id) ? d.id : null,
              summary: resolutionFailed
                ? "Boost pack order could not be resolved (catalog unavailable)"
                : "Boost pack order arrived with unmapped product_id"
            });
            return json({error:"Pack mapping unavailable."}, 503);
          }
        }
        // r142: exact charge currency. USD validates against the
        // pinned cents; non-USD against the catalog fixed price (or
        // subtotal) plus the DB prepare snapshot compare. KWD or any
        // non-presentment currency is rejected + alerted, never granted.
        const boostCurrency = typeof d.currency === "string" ? d.currency.toLowerCase() : "";
        let boostPrices = null;
        if (boostCurrency && boostCurrency !== "usd") {
          try {
            const products = await packCatalog(env);
            const product = products.find(p => p.id === d.product_id
              && verifyBoostProduct(p, pack));
            boostPrices = product ? catalogPrices(product) : null;
          } catch { boostPrices = null; }
        }
        const listMinor = boostListMinor(pack, boostCurrency, d.subtotal_amount, boostPrices);
        const amounts = listMinor ? validatePaidOrderAmounts(d, listMinor, { allowZeroNet: zeroNetOrdersAllowed(env) }) : null;
        if (d.paid !== true || d.subscription || d.subscription_id || d.product?.is_recurring
          || (d.billing_reason && d.billing_reason !== "purchase")
          || !listMinor || !amounts
          || !UUID.test(d.id) || !UUID.test(d.checkout_id) || !UUID.test(userId)
          || (meta.user_id && userId !== meta.user_id) || (metaPack && metaPack !== pack)) {
          await enqueuePolarAlert(env, dbAdjust, {
            severity: "critical", category: "stranded_paid_order", event_id: eventId,
            user_id: UUID.test(userId) ? userId : null, order_id: UUID.test(d.id) ? d.id : null,
            summary: (Number.isInteger(d.discount_amount) && Number.isInteger(d.subtotal_amount)
                && d.discount_amount >= d.subtotal_amount && d.subtotal_amount > 0)
              ? "Rejected ZERO-NET (100% discount) Boost order: POLAR_ALLOW_ZERO_NET_ORDERS is not enabled (C-14 policy)"
              : `Rejected invalid Boost pack order (discount=${d.discount_amount || 0}); paid order may be stranded`
          });
          return json({error:"Invalid pack order."}, 422);
        }
        // cents stays the list price for the existing RPC snapshot check;
        // the discounted amount actually paid rides along for the ledger.
        const result = await db({kind:"order.paid", event_id:eventId,
          order_id:d.id, checkout_id:d.checkout_id, product_id:d.product_id, user_id:userId,
          pack, cents:listMinor, currency:boostCurrency, paid_cents:amounts.paidCents,
          discount_cents:amounts.discountCents, tax_cents:amounts.taxCents,
          total_cents:amounts.totalCents,
          refunded_cents: Number.isInteger(d.refunded_amount) && d.refunded_amount > 0
            ? d.refunded_amount : 0}, true);
        // P1: a Boost order already refunded when order.paid arrives must
        // not keep its credits. Deterministic sync event, idempotent.
        if (result.ok && Number.isInteger(d.refunded_amount) && d.refunded_amount > 0) {
          const sync = await dbAdjust({kind:"order.refunded",
            event_id: eventId + ":refund-sync:" + d.refunded_amount,
            order_id:d.id, subscription_id:"", checkout_id:d.checkout_id,
            user_id:userId, refunded_amount:d.refunded_amount,
            subtotal_amount:d.subtotal_amount ?? null, net_amount:d.net_amount ?? null,
            discount_amount:d.discount_amount ?? null, total_amount:d.total_amount ?? null,
            currency:boostCurrency, dispute_status:"", occurred:event.timestamp});
          if (!sync?.ok || sync.unmatched || sync.pending) throw new Error("refund sync unconfirmed");
        }
        if (result.ok && !result.duplicate && amounts.discountCents > 0) {
          await enqueuePolarAlert(env, dbAdjust, {
            severity: "warning", category: "discounted_pack_granted", event_id: eventId,
            user_id: UUID.test(userId) ? userId : null, order_id: UUID.test(d.id) ? d.id : null,
            summary: amounts.zeroNet
              ? `Granted ZERO-NET (100% discount) Boost pack order under owner opt-in (list=${amounts.listCents})`
              : `Granted discounted Boost pack order (list=${amounts.listCents}, discount=${amounts.discountCents}, paid=${amounts.paidCents})`
          });
        }
        // Batch C funnel: server-recorded purchase, only on the first
        // (non-duplicate) grant so Polar redelivery never double-counts.
        // No PII: pack/outcome only. Never blocks/fails the webhook.
        if (result.ok && !result.duplicate) {
          await recordServerTelemetryEvent(env, "purchase_completed",
            { pack, outcome: "success", path: "/checkout" }, { config, rpc });
        }
        if (!result.ok) {
          await enqueuePolarAlert(env, dbAdjust, {
            severity: "warning", category: "pack_order_conflict", event_id: eventId,
            user_id: UUID.test(userId) ? userId : null, order_id: UUID.test(d.id) ? d.id : null,
            summary: "Boost pack order rejected by billing ledger (possible double-order or mismatch)"
          });
        }
        return json(result, result.ok ? 200 : 409);
      }
      if (event.type === "order.paid" && d.billing_reason === "subscription_update") {
        // Proration invoice for a portal plan change: its amount is the
        // prorated difference, not a plan price, so it grants nothing by
        // itself. The subscription.updated event carries the new plan.
        await enqueuePolarAlert(env, dbAdjust, {
          severity: "info", category: "subscription_update_order", event_id: eventId,
          order_id: UUID.test(d.id) ? d.id : null,
          summary: "Polar plan-change proration order received; plan sync via subscription.updated"
        });
        return json({ignored:true}, 202);
      }
      if (event.type === "order.paid" && !["subscription_create", "subscription_cycle"].includes(event.data.billing_reason)) {
        // Paid but not a grantable subscription cycle (e.g. off-site
        // purchase): never acknowledge silently.
        if (d.paid === true) await enqueuePolarAlert(env, dbAdjust, {
          severity: "critical", category: "stranded_paid_order", event_id: eventId,
          user_id: UUID.test(d.customer?.external_id) ? d.customer.external_id : null,
          order_id: UUID.test(d.id) ? d.id : null,
          summary: `Paid order with ungrantable billing_reason=${String(d.billing_reason || "none").slice(0, 40)}; possible off-site purchase`
        });
        return json({ignored:true}, 202);
      }
      const payload = normalizeEvent(event, eventId, env);
      if (!payload) {
        if (event.type === "order.paid") {
          await enqueuePolarAlert(env, dbAdjust, {
            severity: "critical", category: "stranded_paid_order", event_id: eventId,
            order_id: UUID.test(d.id) ? d.id : null,
            summary: (Number.isInteger(d.discount_amount) && Number.isInteger(d.subtotal_amount)
                && d.discount_amount >= d.subtotal_amount && d.subtotal_amount > 0)
              ? "Rejected ZERO-NET (100% discount) subscription order: POLAR_ALLOW_ZERO_NET_ORDERS is not enabled (C-14 policy)"
              : `Rejected invalid subscription order (discount=${d.discount_amount || 0}); paid order may be stranded`
          });
        }
        if (["subscription.active", "subscription.revoked", "subscription.canceled"].includes(event.type)) {
          await enqueuePolarAlert(env, dbAdjust, {
            severity: "warning", category: "subscription_lifecycle_unmapped", event_id: eventId,
            subscription_id: UUID.test(d.id) ? d.id : null,
            summary: `Polar ${event.type} could not be mapped; access state may drift`
          });
        }
        if (event.type === "subscription.updated") {
          await enqueuePolarAlert(env, dbAdjust, {
            severity: "critical", category: "subscription_update_unmapped", event_id: eventId,
            subscription_id: UUID.test(d.id) ? d.id : null,
            summary: "Polar subscription.updated could not be mapped to a pinned plan"
          });
        }
        return json({error:"Invalid billing event."}, 422);
      }
      const result = await db(payload);
      // P1: order.paid that already carries a refund must reverse in the
      // same delivery. Deterministic sync event id makes redelivery a
      // no-op in the adjust RPC.
      if (result.ok && event.type === "order.paid" && payload.refunded_cents > 0) {
        const sync = await dbAdjust({kind:"order.refunded",
          event_id: eventId + ":refund-sync:" + payload.refunded_cents,
          order_id:payload.order_id, subscription_id:payload.subscription_id,
          checkout_id: UUID.test(payload.checkout_id) ? payload.checkout_id : "",
          user_id:payload.user_id, refunded_amount:payload.refunded_cents,
          subtotal_amount:d.subtotal_amount ?? null, net_amount:d.net_amount ?? null,
          discount_amount:d.discount_amount ?? null, total_amount:d.total_amount ?? null,
          currency:payload.currency || null, dispute_status:"", occurred:event.timestamp});
          if (!sync?.ok || sync.unmatched || sync.pending) throw new Error("refund sync unconfirmed");
      }
      if (result.ok && !result.duplicate && payload.discount_cents > 0) {
        await enqueuePolarAlert(env, dbAdjust, {
          severity: "warning", category: "discounted_order_granted", event_id: eventId,
          user_id: UUID.test(payload.user_id) ? payload.user_id : null,
          subscription_id: UUID.test(payload.subscription_id) ? payload.subscription_id : null,
          order_id: UUID.test(payload.order_id) ? payload.order_id : null,
          summary: payload.zero_net
            ? `Granted ZERO-NET (100% discount) subscription order under owner opt-in (list=${payload.cents})`
            : `Granted discounted subscription order (list=${payload.cents}, discount=${payload.discount_cents}, paid=${payload.paid_cents})`
        });
      }
      // Batch C funnel: first non-duplicate paid subscription order is a
      // purchase; a subscription_create (not a renewal cycle) is also the
      // upgrade completion. Plan/cycle only, no PII, never fails webhook.
      if (result.ok && !result.duplicate && event.type === "order.paid" && payload.plan_id) {
        await recordServerTelemetryEvent(env, "purchase_completed",
          { plan: payload.plan_id, cycle: payload.billing_interval, outcome: "success", path: "/checkout" },
          { config, rpc });
        if (d.billing_reason === "subscription_create") {
          await recordServerTelemetryEvent(env, "upgrade_completed",
            { plan: payload.plan_id, cycle: payload.billing_interval, outcome: "success", path: "/checkout" },
            { config, rpc });
        }
      }
      if (result.stranded_revoked) {
        await enqueuePolarAlert(env, dbAdjust, {
          severity: "critical", category: "stranded_revoked_order", event_id: eventId,
          user_id: UUID.test(payload.user_id) ? payload.user_id : null,
          subscription_id: UUID.test(payload.subscription_id) ? payload.subscription_id : null,
          order_id: UUID.test(payload.order_id) ? payload.order_id : null,
          summary: "Paid order for revoked subscription requires operator review"
        });
      }
      if (!result.ok) {
        await enqueuePolarAlert(env, dbAdjust, {
          severity: "critical", category: "polar_order_conflict", event_id: eventId,
          user_id: UUID.test(payload.user_id) ? payload.user_id : null,
          subscription_id: UUID.test(payload.subscription_id) ? payload.subscription_id : null,
          order_id: UUID.test(payload.order_id) ? payload.order_id : null,
          summary: `Polar ${event.type} rejected by billing RPC (review for double-order or plan change)`
        });
      }
      if (event.type === "subscription.past_due" || event.type === "subscription.revoked") {
        await enqueuePolarAlert(env, dbAdjust, {
          severity: event.type === "subscription.revoked" ? "warning" : "info",
          category: event.type, event_id: eventId,
          user_id: UUID.test(payload.user_id) ? payload.user_id : null,
          subscription_id: UUID.test(payload.subscription_id) ? payload.subscription_id : null,
          summary: `Polar subscription state changed to ${event.type}`
        });
      }
      return json(result, result.ok ? 200 : 409);
    }
    if (listing) {
      const products = await catalog(env);
      return json({products, ready:Object.keys(products).length === 8});
    }
    if (chargeQuote) {
      // r138 M2: public, account-free exact-charge declaration for the
      // checkout UI (guest and signed-in alike). Prices only — no
      // product IDs, no account data. Derived from the same catalog
      // offers checkout charges from, so declaration and session can
      // only differ if the catalog changed in between (the frontend
      // then stops and re-confirms instead of redirecting).
      const selected = parseSelectedCurrency(url.searchParams.get("currency") || undefined);
      if (!selected.ok)
        return json({ok:false, code:"unsupported_currency", error:"Unsupported currency code."}, 400);
      const quotePack = url.searchParams.get("pack");
      const quotePlan = plans.find(p => p.key === url.searchParams.get("plan")
        || p.dbKey === url.searchParams.get("plan"));
      const quoteCycleRaw = url.searchParams.get("cycle");
      const quoteCycle = quoteCycleRaw === "yearly" ? "annual" : quoteCycleRaw;
      if (quotePack !== null
        ? (!Object.hasOwn(BOOST_PACKS, quotePack) || url.searchParams.has("plan") || quoteCycleRaw)
        : (url.searchParams.has("plan") || quoteCycleRaw)
          && (!quotePlan || !["monthly", "annual"].includes(quoteCycle)))
        return json({ok:false, code:"invalid_selection", error:"Choose a valid plan or Boost pack."}, 400);
      const [offers, boost] = await Promise.all([
        catalog(env), boostOffers(env).catch(() => null)]);
      const charges = buildChargeQuotes(offers, selected.currency, boost);
      const charge = quotePack !== null ? charges["boost_" + quotePack]
        : quotePlan ? charges[quotePlan.key + "_" + quoteCycle] : null;
      if ((quotePack !== null || quotePlan) && !charge) return unavailable();
      const res = json({ ok: true, selectedCurrency: selected.currency,
        paymentSupported: isPaymentSupportedCurrency(selected.currency),
        charges, charge });
      // B-07: the quote is country/currency-context dependent, so it
      // must never be shared-cached across visitors (wrong-currency
      // price display). Private/no-store; catalog reads stay cached
      // server-side inside catalog()/boostOffers().
      try {
        res.headers.set("Cache-Control", "private, no-store");
        res.headers.set("Vary", "Origin");
      } catch { /* best-effort */ }
      return res;
    }
    let user = null;
    let guestBody = null;
    if (guestCheckout) {
      const parsedGuest = await read(request, 4096);
      if (parsedGuest.error) return json({error:parsedGuest.error}, parsedGuest.status || 400);
      guestBody = parsedGuest.body || {};
      // Bot check + rate limit are enforced by the Worker dispatcher
      // (Turnstile 'auth' action, per-IP limit) before any account work.
      if (typeof verifyGuest === "function") {
        const gate = await verifyGuest(request, guestBody.turnstileToken, guestBody.email);
        if (!gate?.ok) return json({ok:false, code:gate?.code || "security_check_failed",
          error:gate?.error || "Security verification failed. Please retry."}, gate?.status || 403);
      }
      // Validate the purchase intent BEFORE creating any guest account,
      // so invalid requests cannot spam account creation.
      const guestPack = guestBody.pack;
      const guestPlan = plans.find(p => p.key === guestBody.plan || p.dbKey === guestBody.plan);
      const guestCycle = guestBody.cycle === "yearly" ? "annual" : guestBody.cycle;
      if (guestPack !== undefined
        ? (typeof guestPack !== "string" || !Object.hasOwn(BOOST_PACKS, guestPack) || guestBody.plan || guestCycle)
        : (!guestPlan || !["monthly", "annual"].includes(guestCycle)))
        return json({ok:false, code:"invalid_selection", error:"Choose a valid plan or Boost pack to continue."}, 400);
      if (!parseSelectedCurrency(guestBody.currency).ok)
        return json({ok:false, code:"unsupported_currency", error:"Unsupported currency code."}, 400);
      const email = validateGuestEmail(guestBody.email);
      if (!email) return json({ok:false, code:"invalid_email",
        error:"Enter a valid email address for guest checkout. Your receipt and account access link go to this email."}, 400);
      const resolved = await resolveGuestUser(cfg, email, sanitizeGuestName(guestBody.name), rpc);
      // r138 L5: never confirm that an email is registered (enumeration
      // oracle). The guidance stays useful for a genuine buyer who
      // already has an account without stating that this email does.
      if (resolved.conflict) return json({ok:false, code:"guest_checkout_unavailable",
        error:"Guest checkout could not be started with this email. If you already have a JEVEXA account, sign in to continue, or use a different email for guest checkout."}, 409);
      if (!resolved.user) return unavailable();
      user = resolved.user;
    } else {
      user = await auth(request, cfg);
      if (!user?.email || !UUID.test(user.id)) return json({error:"Sign in to continue."}, 401);
    }
    if (portal) {
      let session;
      try {
        session = await api(env, "customer-sessions/", {
          external_customer_id: user.id
        });
      } catch (error) {
        // Polar has no customer for this external id (manual/test paid
        // plan, never bought through Polar): distinguish that from a
        // genuine outage, but only after confirming no live Polar
        // subscription exists — an existing subscriber must never be
        // routed into a duplicate checkout.
        if (error?.status === 404 || error?.status === 422) {
          const current = await lookupCurrentSubscription(env, user.id).catch((lookupError) => {
            if (lookupError?.status === 404) return null;
            throw lookupError;
          }).catch(() => undefined);
          if (current === null) return noPolarSubscription();
        }
        return portalUnavailable();
      }
      const portalUrl = session?.customer_portal_url;
      if (typeof portalUrl !== "string") return portalUnavailable();
      let target;
      try { target = new URL(portalUrl); } catch { return portalUnavailable(); }
      if (target.protocol !== "https:" || !["polar.sh", "checkout.polar.sh", "portal.polar.sh"].includes(target.host)) {
        return portalUnavailable();
      }
      return json({ ok: true, provider: "polar", portalUrl: target.href });
    }
    if (status) {
      const attempt = url.searchParams.get("attempt");
      if (!UUID.test(attempt)) return json({error:"Invalid reference."}, 400);
      return json(await db({kind:"status", user_id:user.id, attempt}, url.searchParams.has("pack")));
    }
    const parsed = guestBody ? { body: guestBody } : await read(request, 4096);
    if (parsed.error) return json({error:parsed.error}, parsed.status || 400);
    const selected = parseSelectedCurrency(parsed.body?.currency);
    if (!selected.ok)
      return json({ok:false, code:"unsupported_currency", error:"Unsupported currency code."}, 400);
    const plan = plans.find(p => p.key === parsed.body?.plan || p.dbKey === parsed.body?.plan);
    const cycle = parsed.body?.cycle === "yearly" ? "annual" : parsed.body?.cycle;
    const pack = parsed.body?.pack;
    const attempt = crypto.randomUUID();
    let offer, metadata, back, charge;
    if (pack !== undefined) {
      if (typeof pack !== "string" || !Object.hasOwn(BOOST_PACKS, pack) || parsed.body.plan || cycle)
        return json({error:"Choose one credit pack."}, 400);
      let resolved;
      try {
        resolved = await resolveBoostPack(env, pack);
      } catch {
        return json({code:"pack_unavailable", pack,
          error:"This Boost pack is temporarily unavailable. Please try again later or contact support@jevexaai.com."}, 503);
      }
      if (!resolved)
        return json({code:"pack_unavailable", pack,
          error:"This Boost pack is currently unavailable. Please try again later or contact support@jevexaai.com."}, 409);
      const id = resolved.id;
      const product = resolved.product || await api(env, "products/" + id);
      const { cents, credits } = BOOST_PACKS[pack];
      // Both pin and catalog paths: exact name/price/one-time/not-archived.
      if (product.id !== id || !verifyBoostProduct(product, pack)) return unavailable();
      // r142 display=charge: Boost charges the exact fixed catalog
      // price in the selected currency when Polar carries it (KWD /
      // missing price -> exact USD + estimate disclosure + ack).
      charge = resolveCharge({ cents, prices: catalogPrices(product) }, selected.currency);
      offer = {product_id:id, cents: charge.chargeAmountMinor};
      metadata = {user_id:user.id, jevexa_pack:pack, credits, jevexa_attempt:attempt,
        jevexa_currency: charge.chargeCurrency.toLowerCase(),
        ...(guestCheckout ? {guest_checkout:"true"} : {})};
      back = SITE_URL + "/checkout?pack=" + pack;
    } else {
      if (!plan || !["monthly","annual"].includes(cycle)) return json({error:"Choose a plan and billing interval."}, 400);
      // 60s catalog cache (r136) instead of a fresh Polar fetch per
      // checkout: prices are owner-controlled and the session amount
      // is verified below, so a stale catalog cannot mischarge.
      const products = await catalog(env);
      const catalogOffer = products[plan.key + "_" + cycle];
      if (!catalogOffer) return unavailable();
      charge = resolveCharge(catalogOffer, selected.currency);
      // Prepare snapshot `cents` = expected list minor amount in the
      // charge currency; the webhook compares against it exactly.
      offer = { product_id: catalogOffer.product_id, cents: charge.chargeAmountMinor };
      metadata = {user_id:user.id, plan_id:plan.key, billing_interval:cycle,
        monthly_credits:plan.monthlyCredits, credits:plan[cycle + "Credits"], jevexa_attempt:attempt,
        ...(guestCheckout ? {guest_checkout:"true"} : {})};
      back = SITE_URL + "/checkout?plan=" + plan.key + "&cycle=" + cycle;
    }
    const claim = await db({...metadata, kind:"prepare", pack, attempt, ...offer,
      ...(pack ? {currency: charge.chargeCurrency.toLowerCase()} : {})}, !!pack);
    if (claim.ok) checkoutClaim = { attempt, pack: pack || null, user_id: user.id };
    if (!claim.ok) {
      if (!pack && claim.reason === "recent_checkout") {
        return json({code:"subscription_or_checkout_exists",
          error:"A checkout is already open for your account. Finish or abandon it and retry in up to 30 minutes, or contact support@jevexaai.com."}, 409);
      }
      if (pack)
        return json({code:"checkout_in_progress",
          error:"A checkout is already open for your account. Finish or abandon it and retry in up to 30 minutes, or contact support@jevexaai.com."}, 409);
      // An existing subscription blocks a second checkout (no double
      // charge). A different requested plan is a plan change, which Polar
      // handles with proration in the customer portal; the same plan is
      // already active. The frontend wires both codes to
      // POST /api/billing/polar/portal.
      const current = await lookupCurrentSubscription(env, user.id).catch(() => null);
      if (current) {
        const currentPlan = current.offer?.plan || null;
        const currentCycle = current.offer?.cycle || null;
        const base = { currentPlan, currentCycle,
          currentPlanName: current.offer?.planName || null,
          requestedPlan: plan.key, requestedCycle: cycle,
          portalEndpoint: "/api/billing/polar/portal" };
        if (current.offer && current.offer.key === plan.key + "_" + cycle) {
          const message = `You already have an active JEVEXA ${current.offer.planName} ${currentCycle} subscription. Manage it in the Polar customer portal instead of buying it again.`;
          return json({code:"subscription_already_active", ...base, error:message, message}, 409);
        }
        const currentLabel = current.offer
          ? `JEVEXA ${current.offer.planName} ${currentCycle}` : "a JEVEXA subscription";
        const message = `You already have ${currentLabel}. To change to JEVEXA ${plan.name} ${cycle}, use the plan change option in the Polar customer portal so proration is handled correctly.`;
        return json({code:"plan_change_via_portal", ...base, error:message, message}, 409);
      }
      return json({code:"subscription_or_checkout_exists",
        error:"A subscription or checkout already exists. Check your account or retry in a minute."}, 409);
    }
    const customerIp = customerIpAddress(request);
    const checkout = await api(env, "checkouts/", {
      products:[offer.product_id], customer_email:user.email, external_customer_id:user.id, metadata,
      currency:charge.chargeCurrency.toLowerCase(), allow_discount_codes:false, allow_trial:false,
      ...(customerIp ? { customer_ip_address: customerIp } : {}),
      success_url:back + "&payment=success&attempt=" + attempt + (guestCheckout ? "&guest=1" : ""), return_url:back + "&payment=cancelled" + (guestCheckout ? "&guest=1" : "")
    });
    const target = new URL(checkout.url);
    // Session must be for the exact product, amount and charge currency
    // we prepared — any drift fails closed before the buyer sees it.
    if (!UUID.test(checkout.id) || checkout.product_id !== offer.product_id
      || checkout.amount !== charge.chargeAmountMinor
      || checkout.currency !== charge.chargeCurrency.toLowerCase() || target.protocol !== "https:"
      || !["polar.sh","checkout.polar.sh"].includes(target.host) || target.username || target.password) return unavailable();
    const saved = await db({kind:"link", user_id:user.id, attempt, checkout_id:checkout.id}, !!pack);
    if (!saved.ok) {
      await enqueuePolarAlert(env, dbAdjust, {
        severity: "warning", category: "checkout_link_failed",
        event_id: "checkout-link:" + checkout.id,
        user_id: user.id, order_id: null,
        summary: "Polar checkout " + checkout.id + " was created but could not be linked to attempt " + attempt
      });
      return unavailable();
    }
    return json({provider:"polar", checkoutUrl:target.href, ...(guestCheckout ? {guest:true} : {}),
      chargeCurrency: charge.chargeCurrency, chargeAmountMinor: charge.chargeAmountMinor,
      selectedCurrency: charge.selectedCurrency, estimateOnly: charge.estimateOnly});
  } catch (error) {
    console.error("Polar request failed", webhook ? "delivery" : "checkout",
      /^(Polar API unavailable|jevexa_(polar|boost)(_adjust)? RPC failed) \(\d{3}\)$/.test(error?.message)
        ? error.message : "configuration or upstream error");
    // P1: a verified money event that throws (e.g. the SQL
    // 'Existing subscription requires review' on a second paid
    // subscription) strands a paid order. Alert the operator once per
    // event (queue dedups on category+event_id); Polar keeps retrying
    // on the 503 below.
    if (webhook && alertCtx && ["order.paid", "order.refunded", "chargeback.created",
        "dispute.created", "dispute.updated", "subscription.updated",
        "subscription.revoked", "subscription.active"].includes(alertCtx.kind)) {
      try {
        const cfg2 = config(env);
        await enqueuePolarAlert(env, async (payload) => {
          const res = await rpc(cfg2, "jevexa_polar_adjust", {p:payload});
          if (!res.ok) throw new Error("alert enqueue failed");
          return res.json();
        }, {
          severity: "critical", category: "stranded_paid_order",
          event_id: alertCtx.event_id, user_id: alertCtx.user_id,
          subscription_id: alertCtx.subscription_id, order_id: alertCtx.order_id,
          summary: "Polar " + alertCtx.kind + " could not be processed ("
            + (/RPC failed \(\d{3}\)/.test(error?.message) ? error.message : "upstream error")
            + "); paid order may be stranded"
        });
      } catch { /* Alerting must never mask the retryable 503. */ }
    }
    if (!webhook && checkoutClaim) {
      // A prepared checkout whose Polar creation/link threw strands the
      // attempt behind the 30-minute guard; alert the operator once.
      try {
        const cfg2 = config(env);
        await enqueuePolarAlert(env, async (payload) => {
          const res = await rpc(cfg2, "jevexa_polar_adjust", {p:payload});
          if (!res.ok) throw new Error("alert enqueue failed");
          return res.json();
        }, {
          severity: "warning", category: "checkout_create_failed",
          event_id: "checkout-create:" + checkoutClaim.attempt,
          user_id: checkoutClaim.user_id, order_id: null,
          summary: "Checkout attempt " + checkoutClaim.attempt
            + (checkoutClaim.pack ? " (Boost " + checkoutClaim.pack + ")" : "")
            + " was prepared but Polar checkout creation failed"
        });
      } catch { /* Alerting must never mask the unavailable response. */ }
    }
    if (webhook) return json({error:"Delivery could not be processed."}, 503);
    return portal ? portalUnavailable() : unavailable();
  }
}
