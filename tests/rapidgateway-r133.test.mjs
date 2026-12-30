// r133 RapidGateway compliance: guest checkout, currency converter, footer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import worker from "../worker.js";
import { validateGuestEmail, sanitizeGuestName } from "../polar.mjs";
import { convertAmount, handleCurrencyRates, __resetCurrencyCache, CURRENCY_CODES } from "../currency.mjs";

const offers = [
  ["lite", 500, 4800], ["pro", 1500, 14400], ["max", 2900, 27800], ["ultra", 4900, 47000]
].flatMap(([plan, m, y]) => ["monthly", "annual"].map((cycle, i) => ({
  plan, cycle, cents: i ? y : m,
  product: { id: randomUUID(), name: "Jevexa " + plan + " " + cycle, recurring_interval: i ? "year" : "month",
    recurring_interval_count: 1, is_archived: false, is_recurring: true,
    prices: [{ amount_type: "fixed", price_currency: "usd", price_amount: i ? y : m }] }
})));
const products = offers.map(o => o.product);
const env = {
  SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co", SUPABASE_ANON_KEY: "fixture",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_" + randomUUID(), JEVEXA_ENVIRONMENT: "production",
  POLAR_ENABLED: "true", POLAR_ACCESS_TOKEN: randomUUID(),
  TURNSTILE_PRODUCTION_ENABLED: "true", TURNSTILE_ENABLED: "true", TURNSTILE_AUTH_ENABLED: "true",
  TURNSTILE_SITE_KEY: "test-site-key", TURNSTILE_SECRET_KEY: "test-secret",
  POLAR_WEBHOOK_SECRET: "whsec_" + randomBytes(24).toString("base64"),
  POLAR_PRODUCTS: Object.fromEntries(offers.map(o => [o.plan + "_" + o.cycle, o.product.id]))
};
const post = (path, body) => worker.fetch(new Request("https://jevexaai.com/api/" + path, {
  method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" }
}), env);

function mockGuestFetch(t, { createStatus = 200, existing = null } = {}) {
  const guestId = randomUUID();
  const calls = { order: null, created: 0 };
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    const u = String(url);
    if (u.includes("/rpc/jevexa_rate_limit_check")) return Response.json({ allowed: true });
    if (u.includes("challenges.cloudflare.com")) return Response.json({ success: true, hostname: "jevexaai.com", action: "auth" });
    if (u.endsWith("/auth/v1/admin/users") && options.method === "POST") {
      calls.created++;
      return createStatus === 200
        ? Response.json({ id: guestId, email: "guest@example.test" })
        : Response.json({ code: "email_exists", msg: "already registered" }, { status: createStatus });
    }
    if (u.includes("/rest/v1/profiles") && options.method === "POST") return Response.json([]);
    if (u.includes("/rest/v1/profiles")) return Response.json(existing ? [{ id: existing.id, email: existing.email }] : []);
    if (u.includes("/auth/v1/admin/users/")) return Response.json(existing);
    if (u.includes("/rpc/jevexa_provision_welcome_wallet")) return Response.json({ ok: true, balance: 100 });
    if (u.includes("/rpc/jevexa_polar")) return Response.json({ ok: true });
    if (u.includes("/products/")) return Response.json({ items: products });
    if (u === "https://api.polar.sh/v1/checkouts/") {
      calls.order = JSON.parse(options.body);
      const product = products.find(p => p.id === calls.order.products[0]);
      return Response.json({ id: randomUUID(), url: "https://polar.sh/checkout/fixture", currency: "usd",
        amount: product.prices[0].price_amount, product_id: product.id });
    }
    throw new Error("unexpected fetch " + u);
  });
  return { guestId, calls };
}

test("guest checkout: email-only purchase reaches Polar with server-side price, no login", async t => {
  const { guestId, calls } = mockGuestFetch(t);
  // Client tries to tamper amount/credits/user — all must be ignored.
  const res = await post("billing/guest-checkout",
    { plan: "lite", cycle: "monthly", email: "Guest@Example.Test", name: "Guest Buyer", turnstileToken: "test-token", amount: 1, cents: 1, credits: 99999, user_id: randomUUID() });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.provider, "polar");
  assert.equal(data.guest, true);
  assert.match(data.checkoutUrl, /^https:\/\/polar\.sh\//);
  assert.equal(calls.order.external_customer_id, guestId);
  assert.equal(calls.order.customer_email, "guest@example.test");
  assert.equal(calls.order.metadata.guest_checkout, "true");
  assert.equal(calls.order.metadata.plan_id, "lite");
  assert.equal(calls.order.metadata.credits, 1000);
  assert.match(calls.order.success_url, /guest=1/);
  assert.equal(calls.order.currency, "usd");
});

test("guest checkout: invalid email/plan rejected before any account creation", async t => {
  const { calls } = mockGuestFetch(t);
  assert.equal((await post("billing/guest-checkout", { plan: "lite", cycle: "monthly", email: "not-an-email", turnstileToken: "t" })).status, 400);
  assert.equal((await post("billing/guest-checkout", { plan: "free", cycle: "monthly", email: "a@b.co", turnstileToken: "t" })).status, 400);
  assert.equal((await post("billing/guest-checkout", { plan: "lite", cycle: "weekly", email: "a@b.co", turnstileToken: "t" })).status, 400);
  assert.equal((await post("billing/guest-checkout", { pack: "nope", email: "a@b.co", turnstileToken: "t" })).status, 400);
  assert.equal(calls.created, 0);
});

test("guest checkout: existing confirmed account is never usable as guest", async t => {
  const existing = { id: randomUUID(), email: "owner@example.test", email_confirmed_at: "2026-12-01T00:00:00Z", user_metadata: {} };
  mockGuestFetch(t, { createStatus: 422, existing });
  const res = await post("billing/guest-checkout", { plan: "pro", cycle: "monthly", email: "owner@example.test", turnstileToken: "t" });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, "account_exists");
});

test("guest checkout: abandoned unconfirmed guest account can retry", async t => {
  const existing = { id: randomUUID(), email: "retry@example.test", email_confirmed_at: null, app_metadata: { guest_checkout: true }, user_metadata: {} };
  const { calls } = mockGuestFetch(t, { createStatus: 422, existing });
  const res = await post("billing/guest-checkout", { plan: "max", cycle: "annual", email: "retry@example.test", turnstileToken: "t" });
  assert.equal(res.status, 200);
  assert.equal(calls.order.external_customer_id, existing.id);
  assert.equal(calls.order.metadata.credits, 90000);
});

test("guest email/name validation", () => {
  assert.equal(validateGuestEmail("  A@B.CO "), "a@b.co");
  assert.equal(validateGuestEmail("a@b"), null);
  assert.equal(validateGuestEmail("a b@c.co"), null);
  assert.equal(validateGuestEmail(""), null);
  assert.equal(sanitizeGuestName("<script>Maaz</script>"), "scriptMaaz/script");
});

test("currency converter math: pairs, zero, invalid, precision", () => {
  const rates = { PKR: 276.48, EUR: 0.938888, GBP: 0.783694 };
  assert.equal(convertAmount(5, "USD", "PKR", rates).converted, 5 * 276.48);
  assert.equal(convertAmount(0, "USD", "PKR", rates).converted, 0);
  assert.ok(Math.abs(convertAmount(276.48, "PKR", "USD", rates).converted - 1) < 1e-9);
  assert.ok(Math.abs(convertAmount(100, "EUR", "GBP", rates).rate - 0.783694 / 0.938888) < 1e-12);
  assert.equal(convertAmount(-1, "USD", "PKR", rates), null);
  assert.equal(convertAmount("abc", "USD", "PKR", rates), null);
  assert.equal(convertAmount(5, "USD", "XXX", rates), null);
  assert.equal(convertAmount(5, "USD", "PKR", {}), null);
  assert.ok(CURRENCY_CODES.includes("PKR") && CURRENCY_CODES.length >= 20);
});

test("currency rates endpoint: live source, validation, failure honesty", async t => {
  const json = (body, status = 200) => Response.json(body, { status });
  __resetCurrencyCache();
  t.mock.method(globalThis, "fetch", async url => {
    assert.match(String(url), /open\.er-api\.com/);
    return Response.json({ result: "success", time_last_update_utc: "Wed, 30 Dec 2026 00:02:32 +0000",
      rates: { PKR: 276.48071, EUR: 0.938888, GBP: 0.783694, INR: 93.63, AED: 3.6725, SAR: 3.75,
        QAR: 3.64, KWD: 0.31, BDT: 122.5, LKR: 300.1, NPR: 149.8, CNY: 7.1 } });
  });
  const ok = await handleCurrencyRates(new Request("https://jevexaai.com/api/currency/rates?from=USD&to=PKR"), json);
  assert.equal(ok.status, 200);
  const data = await ok.json();
  assert.equal(data.ok, true);
  assert.equal(data.rate, 276.48071);
  assert.match(data.source, /ExchangeRate-API/);
  assert.match(data.note, /charged in USD/);
  const bad = await handleCurrencyRates(new Request("https://jevexaai.com/api/currency/rates?from=USD&to=XXX"), json);
  assert.equal(bad.status, 400);
  // Both sources down + no cache => honest 503, never a fabricated rate.
  __resetCurrencyCache();
  t.mock.method(globalThis, "fetch", async () => { throw new Error("down"); });
  const down = await handleCurrencyRates(new Request("https://jevexaai.com/api/currency/rates"), json);
  assert.equal(down.status, 503);
  __resetCurrencyCache();
});

test("footer: approved address exact on every public page, no village/Chak line", () => {
  const pages = readdirSync(".").filter(f => f.endsWith(".html") && f !== "admin.html");
  const blog = readdirSync("blog").filter(f => f.endsWith(".html")).map(f => "blog/" + f);
  for (const page of [...pages, ...blog]) {
    const html = readFileSync(page, "utf8");
    assert.ok(html.includes("Yazman, Punjab, Pakistan"), page + " missing approved footer address");
    assert.ok(!/chak/i.test(html), page + " contains Chak address detail");
  }
});

test("guest checkout + converter are discoverable on pricing and checkout", () => {
  const checkout = readFileSync("checkout.html", "utf8");
  const pricing = readFileSync("pricing.html", "utf8");
  for (const html of [checkout, pricing]) {
    assert.match(html, /data-currency-converter/);
    assert.match(html, /Currency Converter/);
    assert.match(html, /guest checkout/i);
    assert.match(html, /Yazman, Punjab, Pakistan/);
  }
  assert.match(checkout, /id="guestCheckoutEmail"/);
  assert.match(checkout, /id="guestClaimPanel"/);
  const js = readFileSync("checkout.js", "utf8");
  assert.match(js, /\/api\/billing\/guest-checkout/);
  assert.match(js, /resetPasswordForEmail/);
});
