import { PLANS_TRUTH, SITE_URL } from "./studio-truth.mjs";

const VERSION = "2026-10";
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const utf8 = new TextEncoder();
const plans = Object.values(PLANS_TRUTH).filter(p => p.monthlyPrice > 0);
const events = new Set(["order.paid", "checkout.updated", "subscription.created",
  "subscription.updated", "subscription.canceled", "subscription.revoked",
  "subscription.uncanceled", "subscription.past_due", "subscription.active"]);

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

export async function handlePolar(request, env, { config, auth, rpc, read, json }) {
  const url = new URL(request.url);
  const webhook = url.pathname === "/api/webhooks/polar";
  const listing = url.pathname === "/api/billing/plans";
  const status = url.pathname === "/api/billing/polar/status";
  if (request.method !== (listing || status ? "GET" : "POST")) return json({error:"Method not allowed."}, 405);
  const unavailable = () => json({error:"Checkout unavailable. Please try again later or contact support@jevexaai.com."}, 503);
  // The checkout switch must never strand a paid order or stop renewals.
  if (webhook ? !env?.POLAR_WEBHOOK_SECRET?.trim() : !status && !polarEnabled(env)) return unavailable();
  try {
    const cfg = config(env);
    const db = async payload => {
      const res = await rpc(cfg, "jevexa_polar", {p:payload});
      if (!res.ok) throw new Error("Billing database unavailable");
      return res.json();
    };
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
      if (event.type === "order.paid" && !["subscription_create", "subscription_cycle"].includes(event.data.billing_reason))
        return json({ignored:true}, 202);
      const payload = normalizeEvent(event, request.headers.get("webhook-id"));
      if (!payload) return json({error:"Invalid billing event."}, 422);
      const result = await db(payload);
      return json(result, result.ok ? 200 : 409);
    }
    if (listing) {
      const products = await catalog(env);
      return json({products, ready:Object.keys(products).length === 8});
    }
    const user = await auth(request, cfg);
    if (!user?.email || !UUID.test(user.id)) return json({error:"Sign in to continue."}, 401);
    if (status) {
      const attempt = url.searchParams.get("attempt");
      if (!UUID.test(attempt)) return json({error:"Invalid reference."}, 400);
      return json(await db({kind:"status", user_id:user.id, attempt}));
    }
    const parsed = await read(request, 4096);
    if (parsed.error) return json({error:parsed.error}, parsed.status || 400);
    const plan = plans.find(p => p.key === parsed.body?.plan || p.dbKey === parsed.body?.plan);
    const cycle = parsed.body?.cycle === "yearly" ? "annual" : parsed.body?.cycle;
    if (!plan || !["monthly","annual"].includes(cycle)) return json({error:"Choose a plan and billing interval."}, 400);
    const products = await catalog(env, true);
    const offer = products[plan.key + "_" + cycle];
    if (!offer || Object.keys(products).length !== 8) return unavailable();
    const attempt = crypto.randomUUID();
    const metadata = {user_id:user.id, plan_id:plan.key, billing_interval:cycle,
      monthly_credits:plan.monthlyCredits, credits:plan[cycle + "Credits"], jevexa_attempt:attempt};
    const claim = await db({...metadata, kind:"prepare", attempt, ...offer});
    if (!claim.ok) return json({error:"A subscription or checkout already exists. Check your account or retry in a minute."}, 409);
    const back = SITE_URL + "/checkout?plan=" + plan.key + "&cycle=" + cycle;
    const checkout = await api(env, "checkouts/", {
      products:[offer.product_id], customer_email:user.email, external_customer_id:user.id, metadata,
      currency:"usd", allow_discount_codes:false, allow_trial:false,
      success_url:back + "&payment=success&attempt=" + attempt, return_url:back + "&payment=cancelled"
    });
    const target = new URL(checkout.url);
    if (!UUID.test(checkout.id) || checkout.product_id !== offer.product_id
      || checkout.amount !== offer.cents || checkout.currency !== "usd" || target.protocol !== "https:"
      || !["polar.sh","checkout.polar.sh"].includes(target.host) || target.username || target.password) return unavailable();
    const saved = await db({kind:"link", user_id:user.id, attempt, checkout_id:checkout.id});
    if (!saved.ok) return unavailable();
    return json({provider:"polar", checkoutUrl:target.href});
  } catch (error) {
    console.error("Polar request failed", webhook ? "delivery" : "checkout",
      /^Polar API unavailable \(\d{3}\)$/.test(error?.message) ? error.message : "configuration or upstream error");
    return webhook ? json({error:"Delivery could not be processed."}, 503) : unavailable();
  }
}
