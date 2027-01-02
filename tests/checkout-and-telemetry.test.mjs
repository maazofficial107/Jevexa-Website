import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import worker from "../worker.js";
import { BILLING_COPY, JEVEXA_TRUTH, PLANS_TRUTH, BOOST_PACKS } from "../studio-truth.mjs";
import {
  DEMOGRAPHICS_DISCLOSURE,
  isLikelyBot,
  hasPrivacyOptOut,
  normalizeTelemetryPath,
  normalizeReferrerHost,
  validateTelemetryPayload,
  computeDailySessionHash
} from "../telemetry.mjs";

const CANCEL_LINE = "Cancel anytime; support: support@jevexaai.com.";
const RESET_LINE = "Monthly credits reset each billing cycle; unused credits do not roll over.";

function createCheckoutHarness({ search = "", boostPacks = ["mini", "standard", "power"], paymentsPaused = false, polar = true } = {}) {
  const script = readFileSync("checkout.js", "utf8"); // externalised r53
  let url = new URL("https://jevexaai.com/checkout" + search);
  const events = [];
  const makeEl = (id, tag = "div") => {
    const listeners = {};
    const attrs = {};
    const classes = new Set();
    const el = {
      id,
      tagName: tag.toUpperCase(),
      hidden: false,
      disabled: false,
      value: tag === "select" ? "pro" : "",
      textContent: "",
      innerHTML: "",
      style: {},
      dataset: {},
      focused: false,
      options: id === "summaryPlanSelect"
        ? ["free", "lite", "pro", "max", "ultra"].map(v => ({ value: v, textContent: v }))
        : id === "summaryCycleSelect"
          ? ["monthly", "annual"].map(v => ({ value: v, textContent: v }))
          : [],
      classList: {
        toggle(name, force) {
          if (force === undefined) force = !classes.has(name);
          if (force) classes.add(name); else classes.delete(name);
          return force;
        },
        contains(name) { return classes.has(name); }
      },
      setAttribute(name, val) { attrs[name] = String(val); },
      getAttribute(name) { return attrs[name]; },
      addEventListener(name, fn) { (listeners[name] ??= []).push(fn); },
      dispatch(name, ev = {}) { for (const fn of listeners[name] || []) fn(ev); },
      focus() { this.focused = true; },
      querySelector() { return this._span ??= { textContent: "" }; }
    };
    return el;
  };
  const nodes = {};
  const byId = id => (nodes[id] ??= makeEl(id, id.endsWith("Select") ? "select" : "div"));
  const selectorMap = {
    ".page-title": makeEl("pageTitle", "h1"),
    ".page-subtitle": makeEl("pageSubtitle", "p"),
    ".checkout-plan-tabs": makeEl("planTabs", "div"),
    "aside.checkout-panel": byId("checkoutSummaryPanel")
  };
  selectorMap[".page-title"].innerHTML = 'Plan Summary &amp; <span class="gradient-text">Checkout</span>';
  const tabs = ["free", "lite", "pro", "max", "ultra"].map(plan => {
    const el = makeEl("tab-" + plan, "button");
    el.dataset.checkoutPlan = plan;
    return el;
  });
  const cycles = ["monthly", "annual"].map(cycle => {
    const el = makeEl("cycle-" + cycle, "button");
    el.dataset.checkoutCycle = cycle;
    return el;
  });
  const context = {
    window: {
      JEVEXA_TRUTH: { ...JEVEXA_TRUTH, plans: PLANS_TRUTH, packs: BOOST_PACKS, billingCopy: BILLING_COPY },
      JEVEXA_SUPABASE_CONFIG: { url: "", anonKey: "", paymentsPaused, paymentProviders: { polar }, boostPacks },
      JEVEXA_TELEMETRY: { track: (ev, detail) => events.push({ ev, detail }) },
      addEventListener() {}
    },
    URLSearchParams,
    AbortSignal,
    document: {
      getElementById: byId,
      querySelector: sel => selectorMap[sel] || null,
      querySelectorAll: sel => sel.includes("data-checkout-plan") ? [...tabs, ...cycles] : []
    },
    history: { replaceState: (_, __, next) => { url = new URL(next, url); } },
    location: {
      get search() { return url.search; },
      assign(next) { url = new URL(next, url); },
      replace(next) { url = new URL(next, url); }
    },
    fetch: async () => Response.json({}),
    setTimeout,
    clearTimeout
  };
  vm.runInNewContext(script, context);
  return { nodes, selectorMap, tabs, cycles, events, getUrl: () => url };
}

test("Checkout summary exposes Switch Plan, Remove Boost Pack, exact billing copy, and no cart bloat", () => {
  assert.equal(BILLING_COPY.cancelAnytime, CANCEL_LINE);
  assert.equal(BILLING_COPY.monthlyCreditReset, RESET_LINE);
  assert.equal(JEVEXA_TRUTH.billingCopy.cancelAnytime, CANCEL_LINE);
  assert.equal(JEVEXA_TRUTH.billingCopy.monthlyCreditReset, RESET_LINE);

  const html = readFileSync("checkout.html", "utf8");
  assert.ok(html.includes(CANCEL_LINE), "checkout.html must include cancel-anytime support line");
  assert.ok(html.includes(RESET_LINE), "checkout.html must include monthly reset no-rollover line");
  assert.match(html, /id="summarySwitchPlanBtn"[^>]*aria-expanded="false"[^>]*aria-controls="summaryPlanSwitcher"/);
  assert.match(html, /id="summaryRemovePackBtn"[^>]*hidden/);
  assert.match(html, /<label for="summaryPlanSelect">Plan<\/label>/);
  assert.match(html, /<label for="summaryCycleSelect">Billing Cycle<\/label>/);
  assert.doesNotMatch(html, /add-to-cart|shopping-cart|cart-count|cartItems/i, "checkout must stay free of full e-commerce cart bloat");
});

test("Checkout Switch Plan and Remove Boost Pack controls transition cleanly between Boost and subscription states", () => {
  const h = createCheckoutHarness({ search: "?plan=max&cycle=annual&pack=mini", boostPacks: [] });
  assert.equal(h.nodes.summaryRemovePackBtn.hidden, false);
  assert.equal(h.nodes.summaryPlanName.textContent, "Mini Boost");
  assert.equal(h.nodes.summaryBillingTermsItem.hidden, true);
  assert.equal(h.nodes.summaryResetPolicyItem.hidden, true);
  assert.equal(h.nodes.summaryBoostRulesItem.hidden, false);
  assert.match(h.nodes.summaryBoostRulesText.textContent, /One-time payment.*no auto-renewal.*spent after plan credits/i);
  // r98n: unlisted pack (cold isolate) no longer dead-ends; backend resolves catalog
  assert.equal(h.nodes.checkoutProceedBtn.disabled, false);
  assert.equal(h.nodes.checkoutProceedBtn.textContent, "Continue as guest to Polar — USD $5.00");

  // Toggle Switch Plan open & close with Escape
  h.nodes.summarySwitchPlanBtn.dispatch("click");
  assert.equal(h.nodes.summaryPlanSwitcher.hidden, false);
  assert.equal(h.nodes.summarySwitchPlanBtn.getAttribute("aria-expanded"), "true");
  h.nodes.summaryPlanSwitcher.dispatch("keydown", { key: "Escape" });
  assert.equal(h.nodes.summaryPlanSwitcher.hidden, true);
  assert.equal(h.nodes.summarySwitchPlanBtn.focused, true);

  // Remove Boost Pack -> restores saved plan=max&cycle=annual and unlocks Polar button
  h.nodes.summaryRemovePackBtn.dispatch("click");
  assert.equal(h.nodes.summaryRemovePackBtn.hidden, true);
  assert.equal(h.nodes.summaryPlanName.textContent, "JEVEXA Max Plan");
  assert.equal(h.nodes.summaryCycle.textContent, "Annual (save 20%)");
  assert.equal(h.nodes.summaryBillingTermsItem.hidden, false);
  assert.equal(h.nodes.summaryResetPolicyItem.hidden, false);
  assert.equal(h.nodes.summaryBoostRulesItem.hidden, true);
  assert.ok(h.nodes.summaryBillingTermsText.textContent.includes(CANCEL_LINE));
  assert.equal(h.nodes.summaryResetPolicyText.textContent, RESET_LINE);
  assert.equal(h.nodes.checkoutProceedBtn.disabled, false);
  assert.equal(h.nodes.checkoutProceedBtn.textContent, "Continue as guest to Polar — USD $278.00");
  assert.equal(h.getUrl().search, "?plan=max&cycle=annual");
  assert.ok(h.events.some(e => e.ev === "checkout_pack_removed" && e.detail.pack === "mini" && e.detail.plan === "max"));

  // Switch Plan via inline summary selector to Lite Monthly
  h.nodes.summarySwitchPlanBtn.dispatch("click");
  h.nodes.summaryPlanSelect.value = "lite";
  h.nodes.summaryPlanSelect.dispatch("change");
  h.nodes.summaryCycleSelect.value = "monthly";
  h.nodes.summaryCycleSelect.dispatch("change");
  assert.equal(h.nodes.summaryPlanName.textContent, "JEVEXA Lite Plan");
  assert.equal(h.getUrl().search, "?plan=lite&cycle=monthly");

  // Switching directly to a plan while a Boost pack is active also removes the pack cleanly
  const h2 = createCheckoutHarness({ search: "?pack=power", boostPacks: ["power"] });
  assert.equal(h2.nodes.summaryRemovePackBtn.hidden, false);
  h2.nodes.summaryPlanSelect.value = "ultra";
  h2.nodes.summaryPlanSelect.dispatch("change");
  assert.equal(h2.nodes.summaryRemovePackBtn.hidden, true);
  assert.equal(h2.nodes.summaryPlanName.textContent, "JEVEXA Ultra Plan");
  assert.equal(h2.getUrl().search, "?plan=ultra&cycle=monthly");

  // Invalid pack leaves plan switcher usable instead of trapping the user
  const h3 = createCheckoutHarness({ search: "?pack=does-not-exist" });
  assert.match(h3.nodes.checkoutActionStatus.textContent, /valid Boost pack/i);
  h3.nodes.summaryPlanSelect.value = "lite";
  h3.nodes.summaryPlanSelect.dispatch("change");
  assert.equal(h3.nodes.summaryPlanName.textContent, "JEVEXA Lite Plan");
});

test("Telemetry validation enforces zero PII, zero demographic inference, path/referrer minimization, and bot filtering", async () => {
  assert.equal(DEMOGRAPHICS_DISCLOSURE.collected, false);
  assert.equal(DEMOGRAPHICS_DISCLOSURE.inferred, false);

  assert.equal(normalizeTelemetryPath("/pricing.html?email=secret@test.com#hash"), "/pricing");
  assert.equal(normalizeTelemetryPath("/checkout/?plan=pro&attempt=1234"), "/checkout");
  assert.equal(normalizeTelemetryPath("/tools/ocr-extractor/?token=abc"), "/tools/ocr-extractor");
  assert.equal(normalizeTelemetryPath("/users/john-doe-private/settings"), "/other");

  assert.equal(normalizeReferrerHost("https://www.google.com/search?q=private+query"), "google.com");
  assert.equal(normalizeReferrerHost("https://jevexaai.com/pricing?x=1"), "internal");
  assert.equal(normalizeReferrerHost("http://192.168.1.5/admin"), "direct");
  assert.equal(normalizeReferrerHost(""), "direct");

  const browserReq = new Request("https://jevexaai.com/api/telemetry/event", {
    headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36" }
  });
  assert.equal(isLikelyBot(browserReq), false);
  for (const ua of [
    "Googlebot/2.1", "curl/8.4.0", "HeadlessChrome/130", "",
    // r143: own verification + scanner/automation UAs seen in production
    "JevexaLiveVerification/2.0",
    "http://jevexaai.com/wp-admin/install.php?step=1",
    "node", "deno/1.40.0", "python-requests/2.31", "zgrab/0.x",
    "Mozilla/5.0 (compatible; CensysInspect/1.1)",
    "PostmanRuntime/7.32.3", "okhttp/4.12.0"
  ]) {
    assert.equal(isLikelyBot(new Request("https://jevexaai.com/", { headers: { "User-Agent": ua } })), true, ua);
  }
  // Real browsers must still count as human
  for (const ua of [
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
    "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
    "Mozilla/5.0 (X11; Linux x86_64; rv:131.0) Gecko/20100101 Firefox/131.0"
  ]) {
    assert.equal(isLikelyBot(new Request("https://jevexaai.com/", { headers: { "User-Agent": ua } })), false, ua);
  }
  assert.equal(isLikelyBot(new Request("https://jevexaai.com/", {
    headers: { "User-Agent": "Mozilla/5.0 Windows NT 10.0", "Sec-Purpose": "prefetch" }
  })), true);

  for (const forbidden of [
    { event: "page_view", path: "/", email: "a@b.com" },
    { event: "page_view", path: "/", age: 29 },
    { event: "page_view", path: "/", gender: "female" },
    { event: "page_view", path: "/", ip: "1.2.3.4" },
    { event: "page_view", path: "/", userId: "11111111-1111-4111-8111-111111111111" },
    { event: "route_impression", path: "/" },
    { event: "unknown_event", path: "/" }
  ]) {
    assert.ok(validateTelemetryPayload(forbidden, browserReq).error, JSON.stringify(forbidden));
  }

  const ok = validateTelemetryPayload({ event: "checkout_plan_selected", path: "/checkout?foo=bar", plan: "pro", cycle: "annual", source: "summary_switcher" }, browserReq);
  assert.equal(ok.error, undefined);
  assert.equal(ok.record.path, "/checkout");
  assert.equal(ok.record.plan, "pro");
  assert.equal(ok.record.cycle, "annual");
  assert.equal(ok.record.device_class, "desktop");

  // Privacy signals suppress daily session hashing
  const dntReq = new Request("https://jevexaai.com/", { headers: { "CF-Connecting-IP": "203.0.113.10", "User-Agent": "Mozilla/5.0 Windows NT 10.0", DNT: "1" } });
  const gpcReq = new Request("https://jevexaai.com/", { headers: { "CF-Connecting-IP": "203.0.113.10", "User-Agent": "Mozilla/5.0 Windows NT 10.0", "Sec-GPC": "1" } });
  const stdReq = new Request("https://jevexaai.com/", { headers: { "CF-Connecting-IP": "203.0.113.10", "User-Agent": "Mozilla/5.0 Windows NT 10.0" } });
  const saltEnv = { TELEMETRY_HASH_SALT: "test-salt-value-123456" };
  assert.equal(hasPrivacyOptOut(dntReq), true);
  assert.equal(hasPrivacyOptOut(gpcReq), true);
  assert.equal(await computeDailySessionHash(dntReq, saltEnv, "2026-12-20"), null);
  assert.equal(await computeDailySessionHash(gpcReq, saltEnv, "2026-12-20"), null);
  const hDay1 = await computeDailySessionHash(stdReq, saltEnv, "2026-12-20");
  const hDay2 = await computeDailySessionHash(stdReq, saltEnv, "2026-12-21");
  assert.match(hDay1, /^[0-9a-f]{32}$/);
  assert.notEqual(hDay1, hDay2, "session hash must rotate daily");
  assert.ok(!hDay1.includes("203.0.113.10"));
});

test("Worker telemetry endpoints enforce origin, rate limits, bot filtering, admin auth, and RLS migration contracts", async t => {
  const baseEnv = {
    JEVEXA_ENVIRONMENT: "production",
    SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
    SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
    SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
    JEVEXA_ADMIN_EMAIL: "maazofficial107@gmail.com",
  JEVEXA_ADMIN_REQUIRE_AAL2: "log", // explicit: r176 prod-unset enforces
    TELEMETRY_HASH_SALT: "secret-salt-must-never-leak"
  };

  // /config.js exposes telemetryEnabled and never leaks salt
  const cfgText = await (await worker.fetch(new Request("https://jevexaai.com/config.js"), baseEnv)).text();
  assert.match(cfgText, /"telemetryEnabled":false/);
  assert.ok(!cfgText.includes(baseEnv.TELEMETRY_HASH_SALT));

  // Cross-origin POST rejected
  const foreign = await worker.fetch(new Request("https://jevexaai.com/api/telemetry/event", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://evil.example", "CF-Connecting-IP": "198.51.100.1", "User-Agent": "Mozilla/5.0 Windows NT 10.0" },
    body: JSON.stringify({ event: "page_view", path: "/" })
  }), baseEnv);
  assert.equal(foreign.status, 403);

  // Bot filtered without RPC call
  const botRes = await worker.fetch(new Request("https://jevexaai.com/api/telemetry/event", {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.2", "User-Agent": "Googlebot/2.1" },
    body: JSON.stringify({ event: "page_view", path: "/" })
  }), { ...baseEnv, JEVEXA_TELEMETRY_ENABLED: "true" });
  assert.equal(botRes.status, 202);
  assert.equal((await botRes.json()).reason, "bot_filtered");

  // Demographic field rejected with 400
  const demoRes = await worker.fetch(new Request("https://jevexaai.com/api/telemetry/event", {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.3", "User-Agent": "Mozilla/5.0 Windows NT 10.0" },
    body: JSON.stringify({ event: "page_view", path: "/", age: 25, gender: "male" })
  }), baseEnv);
  assert.equal(demoRes.status, 400);

  // Enabled mode sends RPC with hashed session (and null hash on Sec-GPC: 1)
  const rpcCalls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (String(url).includes("/rpc/jevexa_rate_limit_check")) return Response.json({ allowed: true });
    const u = String(url);
    if (u.endsWith("/rpc/jevexa_telemetry_record")) {
      rpcCalls.push(JSON.parse(init.body).p);
      return Response.json({ ok: true, unique: true });
    }
    if (u.endsWith("/rpc/jevexa_telemetry_summary")) {
      return Response.json({
        windowDays: 30,
        totals: { pageViews: 12, routeImpressions: 20, uniqueDailySessions: 5 }
      });
    }
    if (u.endsWith("/auth/v1/user")) {
      const auth = init?.headers instanceof Headers
        ? init.headers.get("Authorization") || ""
        : init?.headers?.Authorization || "";
      if (auth === "Bearer admin-tok") return Response.json({ id: "11111111-1111-4111-8111-111111111111", email: "maazofficial107@gmail.com", email_confirmed_at: "2026-01-01T00:00:00Z" });
      if (auth === "Bearer user-tok") return Response.json({ id: "22222222-2222-4222-8222-222222222222", email: "other@example.com", email_confirmed_at: "2026-01-01T00:00:00Z" });
      return new Response("unauthorized", { status: 401 });
    }
    return new Response("unexpected", { status: 500 });
  });

  const enabledEnv = { ...baseEnv, JEVEXA_TELEMETRY_ENABLED: "true" };
  const okEvent = await worker.fetch(new Request("https://jevexaai.com/api/telemetry/event", {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.4", "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
    body: JSON.stringify({ event: "checkout_view", path: "/checkout?plan=pro&attempt=secret", plan: "pro", cycle: "monthly" })
  }), enabledEnv);
  assert.equal(okEvent.status, 202);
  assert.equal((await okEvent.json()).recorded, true);
  assert.equal(rpcCalls[0].path, "/checkout");
  assert.match(rpcCalls[0].session_hash, /^[0-9a-f]{32}$/);

  const gpcEvent = await worker.fetch(new Request("https://jevexaai.com/api/telemetry/event", {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.5", "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", "Sec-GPC": "1" },
    body: JSON.stringify({ event: "page_view", path: "/pricing" })
  }), enabledEnv);
  assert.equal(gpcEvent.status, 202);
  assert.equal((await gpcEvent.json()).privacySignalRespected, true);
  assert.equal(rpcCalls[1].session_hash, null);

  // Admin telemetry endpoint auth checks
  assert.equal((await worker.fetch(new Request("https://jevexaai.com/api/admin/telemetry"), { ...enabledEnv, JEVEXA_ADMIN_EMAIL: "" })).status, 503);
  assert.equal((await worker.fetch(new Request("https://jevexaai.com/api/admin/telemetry"), enabledEnv)).status, 401);
  assert.equal((await worker.fetch(new Request("https://jevexaai.com/api/admin/telemetry", { headers: { Authorization: "Bearer user-tok" } }), enabledEnv)).status, 403);
  const adminRes = await worker.fetch(new Request("https://jevexaai.com/api/admin/telemetry?days=30", { headers: { Authorization: "Bearer admin-tok" } }), enabledEnv);
  assert.equal(adminRes.status, 200);
  const adminJson = await adminRes.json();
  assert.equal(adminJson.available, true);
  assert.equal(adminJson.totals.pageViews, 12);
  assert.equal(adminJson.demographics.collected, false);
  assert.equal(adminJson.demographics.inferred, false);

  // Rate limit triggers 429 on 31st request from same IP
  let lastStatus = 0;
  for (let i = 0; i < 31; i++) {
    const r = await worker.fetch(new Request("https://jevexaai.com/api/telemetry/event", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.99", "User-Agent": "Mozilla/5.0 Windows NT 10.0" },
      body: JSON.stringify({ event: "page_view", path: "/" })
    }), baseEnv);
    lastStatus = r.status;
  }
  assert.equal(lastStatus, 429);

  // Verify SQL migration locks down RLS and excludes PII / demographic columns in DDL
  const sql = readFileSync("supabase/migrations/first_party_telemetry.sql", "utf8");
  assert.match(sql, /alter table public\.site_telemetry_daily enable row level security;/);
  assert.match(sql, /alter table public\.site_telemetry_daily_sessions enable row level security;/);
  assert.match(sql, /revoke all on public\.site_telemetry_daily, public\.site_telemetry_daily_sessions\s+from public, anon, authenticated;/);
  assert.match(sql, /grant execute on function public\.jevexa_telemetry_record\(jsonb\) to service_role;/);
  assert.match(sql, /grant execute on function public\.jevexa_telemetry_summary\(integer\) to service_role;/);
  const tableBlocks = [...sql.matchAll(/create table if not exists[\s\S]*?\);/gi)].map(m => m[0]).join("\n");
  assert.ok(tableBlocks.length > 0);
  assert.doesNotMatch(tableBlocks, /\b(raw_ip|email_address|user_id|age|gender|ethnicity|birth_date)\b/i);

  // Verify non-blocking edge route impression fires only when enabled and not a bot/admin route
  const beforeImpressions = rpcCalls.length;
  const tasks = [];
  const ctx = { waitUntil: p => tasks.push(p) };
  const assetsEnv = {
    ...enabledEnv,
    ASSETS: { fetch: async () => new Response("<html><head><title>Pricing</title></head><body>ok</body></html>", { status: 200, headers: { "Content-Type": "text/html" } }) }
  };
  await worker.fetch(new Request("https://jevexaai.com/pricing", { headers: { "CF-Connecting-IP": "198.51.100.7", "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" } }), assetsEnv, ctx);
  await worker.fetch(new Request("https://jevexaai.com/admin", { headers: { "CF-Connecting-IP": "198.51.100.7", "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" } }), assetsEnv, ctx);
  await worker.fetch(new Request("https://jevexaai.com/pricing", { headers: { "CF-Connecting-IP": "198.51.100.7", "User-Agent": "Googlebot/2.1" } }), assetsEnv, ctx);
  await Promise.all(tasks);
  assert.equal(rpcCalls.length - beforeImpressions, 1);
  assert.equal(rpcCalls.at(-1).event, "route_impression");
  assert.equal(rpcCalls.at(-1).path, "/pricing");
});

test("Client-side page_view telemetry is emitted on both index.html (SPA) and standalone pages", () => {
  const indexHtml = readFileSync("index.html", "utf8");
  const pricingHtml = readFileSync("pricing.html", "utf8");
  const scriptJs = readFileSync("script.js", "utf8");
  const navAuthJs = readFileSync("nav-auth.js", "utf8");

  assert.match(indexHtml, /\/config\.js/);
  assert.match(indexHtml, /\/assets\/js\/script\.min\.js/);
  assert.match(scriptJs, /initSpaTelemetry/);
  assert.match(scriptJs, /trackTelemetryEvent\('page_view'\)/);
  assert.match(scriptJs, /window\.JEVEXA_SUPABASE_CONFIG\?\.telemetryEnabled !== true/);
  assert.match(scriptJs, /navigator\.globalPrivacyControl === true/);
  assert.match(scriptJs, /sendBeacon\('\/api\/telemetry\/event'/);

  assert.match(pricingHtml, /\/config\.js/);
  assert.match(pricingHtml, /\/assets\/js\/nav-auth\.min\.js/);
  assert.match(navAuthJs, /trackTelemetryEvent\('page_view'\)/);
  assert.match(navAuthJs, /if \(path === '\/pricing'\) trackTelemetryEvent\('pricing_view'\)/);
});
