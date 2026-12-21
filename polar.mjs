import { BOOST_PACKS, PLANS_TRUTH, SITE_URL } from "./studio-truth.mjs";

const VERSION = "2026-10";
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const utf8 = new TextEncoder();
const plans = Object.values(PLANS_TRUTH).filter(p => p.monthlyPrice > 0);
const events = new Set(["order.paid", "order.refunded", "chargeback.created", "dispute.created",
  "dispute.updated", "checkout.updated", "subscription.created", "subscription.updated", "subscription.canceled",
  "subscription.revoked", "subscription.uncanceled", "subscription.past_due", "subscription.active"]);

async function enqueuePolarAlert(env, dbAdjust, alert) {
  try {
    await dbAdjust({ kind: "alert_only", ...alert });
  } catch { /* Non-fatal if migration not applied yet */ }
  const hook = String(env?.BILLING_ALERT_WEBHOOK_URL || "").trim();
  if (hook && hook.startsWith("https://")) {
    try {
      await fetch(hook, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(4000),
        body: JSON.stringify({ source: "jevexa-polar", timestamp: new Date().toISOString(), ...alert })
      });
    } catch { /* Never block webhook response on external alert delivery */ }
  }
}

// Pack IDs must be unique, non-subscription products. A missing pin disables
// only that pack. Keep resolving paid deliveries while checkout is paused.
function packId(env, key) {
  const id = env["POLAR_PRODUCT_PACK_" + key.toUpperCase()]?.trim().toLowerCase();
  if (!UUID.test(id) || Object.values(env.POLAR_PRODUCTS || {}).some(pin => String(pin).toLowerCase() === id)) return null;
  return Object.keys(BOOST_PACKS).filter(k =>
    env["POLAR_PRODUCT_PACK_" + k.toUpperCase()]?.trim().toLowerCase() === id).length === 1 ? id : null;
}

export function enabledPacks(env) {
  return polarEnabled(env) ? Object.keys(BOOST_PACKS).filter(key => packId(env,key)) : [];
}

export function polarEnabled(env) {
  return env?.JEVEXA_ENVIRONMENT === "production" && env.POLAR_ENABLED === "true"
    && plans.every(p => ["monthly","annual"].every(c => UUID.test(env.POLAR_PRODUCTS?.[p.key + "_" + c])))
    && String(env.JEVEXA_PAYMENTS_ACTIVE ?? "true").trim().toLowerCase() === "true"
    && [env.POLAR_ACCESS_TOKEN, env.POLAR_WEBHOOK_SECRET, env.SUPABASE_SERVICE_ROLE_KEY]
      .every(value => typeof value === "string" && value.trim());
}

async function api(env, path, body) {
  const res = await fetch("https://api.polar.sh/v1/" + path, {
    method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(9000),
    headers: { Authorization: "Bearer " + env.POLAR_ACCESS_TOKEN,
      "Polar-Version": VERSION, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined
  });
  if (!res.ok) throw new Error("Polar API unavailable (" + res.status + ")");
  return res.json();
}

// Only a unique active, fixed-price USD subscription may back each offer.
// Pin by ID so similarly named products cannot be sold by accident.
export function matchProducts(products, pins = {}) {
  const offers = {};
  for (const plan of plans) {
    for (const cycle of ["monthly", "annual"]) {
      const key = plan.key + "_" + cycle;
      const cents = Math.round(plan[cycle + "Price"] * 100);
      const matches = products.filter(p => {
        const prices = p.prices?.filter(price => !price.is_archived) || [];
        return p.id === pins[key]
          && UUID.test(p.id) && !p.is_archived && p.is_recurring
          && p.recurring_interval === (cycle === "annual" ? "year" : "month")
          && p.recurring_interval_count === 1 && prices.length === 1
          && prices[0].amount_type === "fixed" && prices[0].price_currency === "usd"
          && prices[0].price_amount === cents;
      });
      if (matches.length === 1) offers[key] = { product_id: matches[0].id, cents };
    }
  }
  if (new Set(Object.values(offers).map(o => o.product_id)).size !== Object.keys(offers).length)
    throw new Error("Duplicate product mapping");
  return offers;
}

let cached;
async function catalog(env, fresh = false) {
  if (!fresh && cached?.env === env && cached.until > Date.now()) return cached.offers;
  const data = await api(env, "products/?is_archived=false&is_recurring=true&limit=100");
  if (data.pagination?.max_page > 1) throw new Error("Incomplete catalog");
  const offers = matchProducts(data.items, env.POLAR_PRODUCTS);
  cached = { env, offers, until: Date.now() + 60000 };
  return offers;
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

export function normalizeEvent(event, id) {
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
  const out = {
    event_id: id, kind: type, occurred: event.timestamp, user_id: user, product_id: product,
    checkout_id: checkout ? d.id : d.checkout_id || sub?.checkout_id,
    attempt: meta.jevexa_attempt, subscription_id: sub?.id, status: checkout ? d.status : sub.status,
    cancel_at_end: sub?.cancel_at_period_end === true, ended_at: sub?.ended_at
  };
  if (order) {
    if (d.paid !== true || d.currency !== "usd" || !Number.isInteger(d.subtotal_amount)
      || d.discount_amount > 0 || sub.product_id !== product || sub.currency !== "usd"
      || sub.amount !== d.subtotal_amount || sub.recurring_interval_count !== 1) return null;
    const item = d.items?.find(i => !i.proration && i.start_timestamp && i.end_timestamp);
    const start = item?.start_timestamp || sub.current_period_start;
    const end = item?.end_timestamp || sub.current_period_end;
    if (!(Date.parse(start) < Date.parse(end))) return null;
    Object.assign(out, {order_id:d.id, cents:d.subtotal_amount, interval:sub.recurring_interval, start, end});
  }
  return out;
}

export async function handlePolar(request, env, { config, auth, authorizeAdmin, rpc, read, json }) {
  const url = new URL(request.url);
  const webhook = url.pathname === "/api/webhooks/polar";
  const listing = url.pathname === "/api/billing/plans";
  const status = url.pathname === "/api/billing/polar/status";
  const portal = url.pathname === "/api/billing/polar/portal";
  const alertsEndpoint = url.pathname === "/api/admin/billing-alerts";
  if (request.method !== (listing || status || alertsEndpoint ? "GET" : "POST")) return json({error:"Method not allowed."}, 405);
  const unavailable = () => json({error:"Checkout unavailable. Please try again later or contact support@jevexaai.com."}, 503);
  // The checkout switch must never strand a paid order or stop renewals.
  if (webhook ? !env?.POLAR_WEBHOOK_SECRET?.trim() : (!status && !alertsEndpoint && !portal && !polarEnabled(env))) return unavailable();
  if (portal && (!env?.POLAR_ACCESS_TOKEN?.trim() || env?.JEVEXA_ENVIRONMENT !== "production")) return unavailable();
  try {
    const cfg = config(env);
    const db = async (payload, boost = false) => {
      const res = await rpc(cfg, boost ? "jevexa_boost" : "jevexa_polar", {p:payload});
      if (!res.ok) throw new Error("Billing database unavailable");
      return res.json();
    };
    const dbAdjust = async (payload) => {
      const res = await rpc(cfg, "jevexa_polar_adjust", {p:payload});
      if (!res.ok) throw new Error("Billing adjustment database unavailable");
      return res.json();
    };
    if (alertsEndpoint) {
      if (typeof authorizeAdmin !== "function") return json({error:"Unauthorized."}, 401);
      const adminAuth = await authorizeAdmin(request, cfg, env);
      if (!adminAuth?.ok) return json({error: adminAuth?.error || "Forbidden."}, adminAuth?.status || 403);
      const rawLimit = Number.parseInt(url.searchParams.get("limit") || "50", 10);
      const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 200) : 50;
      return json(await dbAdjust({kind:"list_open_alerts", limit}));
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
      if (["order.refunded", "chargeback.created", "dispute.created", "dispute.updated"].includes(event.type)) {
        const orderId = event.type === "order.refunded" ? d.id : (d.order_id || d.order?.id || null);
        const subId = d.subscription_id || d.subscription?.id || d.order?.subscription_id || null;
        const userId = d.customer?.external_id || d.external_customer_id || d.metadata?.user_id || null;
        const refundedAmount = Number.isInteger(d.refunded_amount) ? d.refunded_amount
          : (Number.isInteger(d.amount) ? d.amount : 0);
        const disputeStatus = typeof d.status === "string" ? d.status.trim().toLowerCase().slice(0, 40) : "";
        const adjusted = await dbAdjust({
          kind: event.type,
          event_id: eventId,
          order_id: UUID.test(orderId) ? orderId : "",
          subscription_id: UUID.test(subId) ? subId : "",
          user_id: UUID.test(userId) ? userId : "",
          refunded_amount: refundedAmount,
          dispute_status: disputeStatus,
          occurred: event.timestamp
        });
        const isPartialRefund = event.type === "order.refunded"
          && Number.isInteger(d.subtotal_amount) && d.subtotal_amount > 0
          && refundedAmount > 0 && refundedAmount < d.subtotal_amount;
        if (event.type !== "order.refunded" || isPartialRefund || refundedAmount >= (d.subtotal_amount || 1)) {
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
      const pack = Object.keys(BOOST_PACKS).find(key => d.product_id && packId(env,key) === d.product_id);
      if (pack || d.metadata?.jevexa_pack) {
        if (event.type !== "order.paid") return json({ignored:true}, 202);
        if (!pack) {
          await enqueuePolarAlert(env, dbAdjust, {
            severity: "warning", category: "pack_mapping_missing", event_id: eventId,
            order_id: UUID.test(d.id) ? d.id : null, summary: "Boost pack order arrived with unmapped product_id"
          });
          return json({error:"Pack mapping unavailable."}, 503);
        }
        const meta = d.metadata || {};
        const userId = d.customer?.external_id || d.external_customer_id || meta.user_id;
        if (d.discount_amount > 0) {
          await enqueuePolarAlert(env, dbAdjust, {
            severity: "warning", category: "discounted_pack_rejected", event_id: eventId,
            user_id: UUID.test(userId) ? userId : null, order_id: UUID.test(d.id) ? d.id : null,
            summary: `Rejected discounted Boost pack order (discount=${d.discount_amount})`
          });
        }
        if (d.paid !== true || d.subscription || d.subscription_id || d.product?.is_recurring
          || (d.billing_reason && d.billing_reason !== "purchase")
          || d.currency !== "usd" || d.subtotal_amount !== BOOST_PACKS[pack].cents
          || d.discount_amount > 0 || d.refunded_amount > 0
          || !UUID.test(d.id) || !UUID.test(d.checkout_id) || !UUID.test(userId)
          || (meta.user_id && userId !== meta.user_id) || (meta.jevexa_pack && meta.jevexa_pack !== pack))
          return json({error:"Invalid pack order."}, 422);
        const result = await db({kind:"order.paid", event_id:eventId,
          order_id:d.id, checkout_id:d.checkout_id, product_id:d.product_id, user_id:userId,
          pack, cents:d.subtotal_amount}, true);
        if (!result.ok) {
          await enqueuePolarAlert(env, dbAdjust, {
            severity: "warning", category: "pack_order_conflict", event_id: eventId,
            user_id: UUID.test(userId) ? userId : null, order_id: UUID.test(d.id) ? d.id : null,
            summary: "Boost pack order rejected by billing ledger (possible double-order or mismatch)"
          });
        }
        return json(result, result.ok ? 200 : 409);
      }
      if (event.type === "order.paid" && d.discount_amount > 0) {
        await enqueuePolarAlert(env, dbAdjust, {
          severity: "warning", category: "discounted_order_rejected", event_id: eventId,
          order_id: UUID.test(d.id) ? d.id : null,
          summary: `Rejected discounted subscription order (discount=${d.discount_amount})`
        });
      }
      if (event.type === "order.paid" && !["subscription_create", "subscription_cycle"].includes(event.data.billing_reason))
        return json({ignored:true}, 202);
      const payload = normalizeEvent(event, eventId);
      if (!payload) return json({error:"Invalid billing event."}, 422);
      const result = await db(payload);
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
    const user = await auth(request, cfg);
    if (!user?.email || !UUID.test(user.id)) return json({error:"Sign in to continue."}, 401);
    if (portal) {
      const session = await api(env, "customer-sessions/", {
        external_customer_id: user.id
      });
      const portalUrl = session?.customer_portal_url;
      if (typeof portalUrl !== "string") return unavailable();
      const target = new URL(portalUrl);
      if (target.protocol !== "https:" || !["polar.sh", "checkout.polar.sh", "portal.polar.sh"].some(h => target.host === h || target.host.endsWith("." + h))) {
        return unavailable();
      }
      return json({ ok: true, provider: "polar", portalUrl: target.href });
    }
    if (status) {
      const attempt = url.searchParams.get("attempt");
      if (!UUID.test(attempt)) return json({error:"Invalid reference."}, 400);
      return json(await db({kind:"status", user_id:user.id, attempt}, url.searchParams.has("pack")));
    }
    const parsed = await read(request, 4096);
    if (parsed.error) return json({error:parsed.error}, parsed.status || 400);
    const plan = plans.find(p => p.key === parsed.body?.plan || p.dbKey === parsed.body?.plan);
    const cycle = parsed.body?.cycle === "yearly" ? "annual" : parsed.body?.cycle;
    const pack = parsed.body?.pack;
    const attempt = crypto.randomUUID();
    let offer, metadata, back;
    if (pack !== undefined) {
      if (typeof pack !== "string" || !Object.hasOwn(BOOST_PACKS, pack) || parsed.body.plan || cycle)
        return json({error:"Choose one credit pack."}, 400);
      const id = packId(env, pack);
      if (!id) return json({code:"coming_soon",error:"This Boost pack is coming soon."}, 409);
      const product = await api(env, "products/" + id);
      const prices = product.prices?.filter(price => !price.is_archived);
      const { cents, credits } = BOOST_PACKS[pack];
      if (product.id !== id || product.is_recurring !== false || product.is_archived
        || prices?.length !== 1 || prices[0].amount_type !== "fixed"
        || prices[0].price_currency !== "usd" || prices[0].price_amount !== cents) return unavailable();
      offer = {product_id:id, cents};
      metadata = {user_id:user.id, jevexa_pack:pack, credits, jevexa_attempt:attempt};
      back = SITE_URL + "/checkout?pack=" + pack;
    } else {
      if (!plan || !["monthly","annual"].includes(cycle)) return json({error:"Choose a plan and billing interval."}, 400);
      const products = await catalog(env, true);
      offer = products[plan.key + "_" + cycle];
      if (!offer) return unavailable();
      metadata = {user_id:user.id, plan_id:plan.key, billing_interval:cycle,
        monthly_credits:plan.monthlyCredits, credits:plan[cycle + "Credits"], jevexa_attempt:attempt};
      back = SITE_URL + "/checkout?plan=" + plan.key + "&cycle=" + cycle;
    }
    const claim = await db({...metadata, kind:"prepare", pack, attempt, ...offer}, !!pack);
    if (!claim.ok) return json({error:pack ? "Check your recent checkout or retry in a minute."
      : "A subscription or checkout already exists. Check your account or retry in a minute."}, 409);
    const checkout = await api(env, "checkouts/", {
      products:[offer.product_id], customer_email:user.email, external_customer_id:user.id, metadata,
      currency:"usd", allow_discount_codes:false, allow_trial:false,
      success_url:back + "&payment=success&attempt=" + attempt, return_url:back + "&payment=cancelled"
    });
    const target = new URL(checkout.url);
    if (!UUID.test(checkout.id) || checkout.product_id !== offer.product_id
      || checkout.amount !== offer.cents || checkout.currency !== "usd" || target.protocol !== "https:"
      || !["polar.sh","checkout.polar.sh"].includes(target.host) || target.username || target.password) return unavailable();
    const saved = await db({kind:"link", user_id:user.id, attempt, checkout_id:checkout.id}, !!pack);
    if (!saved.ok) return unavailable();
    return json({provider:"polar", checkoutUrl:target.href});
  } catch (error) {
    console.error("Polar request failed", webhook ? "delivery" : "checkout",
      /^Polar API unavailable \(\d{3}\)$/.test(error?.message) ? error.message : "configuration or upstream error");
    return webhook ? json({error:"Delivery could not be processed."}, 503) : unavailable();
  }
}
