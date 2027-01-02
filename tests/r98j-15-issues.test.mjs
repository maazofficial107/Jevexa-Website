import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import crypto from "node:crypto";
import worker, { getGeminiImageModelsForTier, getOpenRouterImageModelsForTier } from "../worker.js";
import { isSafeOutboundUrl } from "../webhooks.mjs";

const read = p => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const hash = s => "sha256-" + crypto.createHash("sha256").update(s).digest("base64");

const baseEnv = {
  JEVEXA_ENVIRONMENT: "production",
  SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
  JEVEXA_ADMIN_EMAIL: "admin@example.com",
  JEVEXA_ADMIN_REQUIRE_AAL2: "log" // explicit: r176 prod-unset enforces
};

function stubAdmin(t, handler) {
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    const parsed = new URL(String(url));
    if (parsed.pathname === "/rest/v1/rpc/jevexa_rate_limit_check") {
      return Response.json({ allowed: true });
    }
    if (parsed.pathname === "/auth/v1/user") {
      return Response.json({ id: "admin-1", email: "admin@example.com", email_confirmed_at: "2026-01-01T00:00:00Z" });
    }
    return handler(parsed, init);
  });
}
const adminReq = path => new Request("https://jevexaai.com" + path, {
  headers: { Authorization: "Bearer unit-admin-token" }
});

// #1 docs copy: webhooks live, no stale "not connected" claims in docs pages.
test("r98j #1: docs state signed webhooks live with included quota", () => {
  for (const f of ["blog/ai-workflow-automation-practical-guide-small-teams.html",
    "blog/ai-automation-tools-small-businesses-pakistan.html", "about.html",
    "studio-truth.mjs", "media-kit.html", "media-kit.json", "index.html"]) {
    const src = read(f);
    assert.doesNotMatch(src, /webhooks? (are|is) not (yet )?connected/i, f);
    assert.doesNotMatch(src, /external webhooks not yet connected/i, f);
  }
  assert.match(read("about.html"), /signed inbound\/outbound webhooks live/);
  assert.match(read("studio-truth.mjs"), /signed inbound\/outbound webhooks and an included monthly quota/);
  const data = JSON.parse(read("media-kit.json"));
  assert.equal(data.word_counts.detailed_overview_400_500_words,
    data.descriptions.detailed_overview_400_500_words.split(/\s+/).length);
});

// #2 auth Turnstile: exact env var, fail-safe when off, honest error when on+blocked.
test("r98j #2: TURNSTILE_AUTH_ENABLED gates auth check; off = skipped, on+no token = 403", async t => {
  // auth_turnstile is a fail-closed rate bucket (audit 13): stub the
  // distributed limiter as allowing, and siteverify as rejecting.
  t.mock.method(globalThis, "fetch", async url => {
    const parsed = new URL(String(url));
    if (parsed.pathname === "/rest/v1/rpc/jevexa_rate_limit_check") {
      return Response.json({ allowed: true });
    }
    if (parsed.hostname === "challenges.cloudflare.com") {
      return Response.json({ success: false, "error-codes": ["missing-input-response"] });
    }
    throw new Error("unexpected fetch " + parsed.pathname);
  });
  const workerSrc = read("worker.js");
  assert.match(workerSrc, /env\.TURNSTILE_AUTH_ENABLED === "true"/);
  const off = await worker.fetch(new Request("https://jevexaai.com/api/auth/turnstile", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: "{}"
  }), { ...baseEnv, TURNSTILE_PRODUCTION_ENABLED: "true", TURNSTILE_ENABLED: "true" });
  assert.equal(off.status, 200);
  assert.deepEqual(await off.json(), { ok: true, skipped: true });

  const on = await worker.fetch(new Request("https://jevexaai.com/api/auth/turnstile", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: "{}"
  }), {
    ...baseEnv, TURNSTILE_PRODUCTION_ENABLED: "true", TURNSTILE_ENABLED: "true",
    TURNSTILE_AUTH_ENABLED: "true", TURNSTILE_SITE_KEY: "unit-site-key",
    TURNSTILE_SECRET_KEY: "unit-secret"
  });
  assert.equal(on.status, 403);
  const onBody = await on.json();
  assert.equal(onBody.ok, false);
  assert.match(onBody.error, /Security verification failed/);
});

// #3 CSP stage 2: every inline script/style hash allowlisted, no unsafe-inline
// in script-src/style-src, worker policy == _headers policy.
test("r98j #3: CSP hash-allowlist covers every inline block; worker == _headers", async () => {
  const headers = read("_headers");
  const csp = [...headers.matchAll(/^\s+Content-Security-Policy: (.+)$/gm)].map((m) => m[1]).join("; ");
  const scriptSrc = csp.match(/script-src ([^;]+);/)[1];
  const styleSrc = csp.match(/style-src ([^;]+);/)[1];
  assert.doesNotMatch(scriptSrc, /unsafe-inline/);
  assert.doesNotMatch(styleSrc, /unsafe-inline/);
  assert.match(csp, /script-src-attr 'unsafe-hashes'( 'sha256-[^']+')+;/);
  assert.doesNotMatch(csp, /script-src-attr 'unsafe-inline'/);
  assert.match(csp, /style-src-attr 'unsafe-inline'/);
  assert.match(csp, /report-to jevexa-csp; report-uri \/api\/csp-report/);
  // Every inline handler body in shipped HTML is hash-allowlisted.
  const handlerBodies = new Set();
  for (const f of [...readdirSync(new URL("..", import.meta.url)).filter(x => x.endsWith(".html")),
      ...readdirSync(new URL("../blog", import.meta.url)).filter(x => x.endsWith(".html")).map(x => "blog/" + x)]) {
    for (const m of read(f).matchAll(/\bon(?:click|change|submit|load|error|input)="([^"]*)"/g)) {
      handlerBodies.add(m[1]);
    }
  }
  assert.ok(handlerBodies.size > 0);
  for (const body of handlerBodies) {
    assert.ok(csp.includes(`'${hash(body)}'`), `inline handler hash missing: ${body}`);
  }
  assert.match(csp, /object-src 'none'; base-uri 'self'; form-action 'self'/);
  assert.doesNotMatch(csp, /cdnjs/);

  const files = [...readdirSync(new URL("..", import.meta.url)).filter(f => f.endsWith(".html")),
    ...readdirSync(new URL("../blog", import.meta.url)).filter(f => f.endsWith(".html")).map(f => "blog/" + f)];
  for (const f of files) {
    const html = read(f);
    for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      if (m[1].includes("src=")) continue;
      const type = m[1].match(/type="([^"]+)"/);
      if (type && !type[1].includes("javascript") && !type[1].includes("module")) continue;
      assert.ok(scriptSrc.includes(`'${hash(m[2])}'`), `${f} inline script hash missing from CSP`);
    }
    for (const m of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
      assert.ok(styleSrc.includes(`'${hash(m[1])}'`), `${f} inline style hash missing from CSP`);
    }
  }
  // Worker-injected tool-shell + JS-injected settings style.
  const workerSrc = read("worker.js");
  for (const name of ["TOOL_ROUTE_SHELL_STYLE", "TOOL_ROUTE_SHELL_SCRIPT"]) {
    const start = workerSrc.indexOf("const " + name);
    const end = workerSrc.indexOf("`;", start) + 2;
    const val = eval(workerSrc.slice(start, end).replace("const " + name + " =", ""));
    const inner = val.replace(/^<(?:style|script)[^>]*>/, "").replace(/<\/(?:style|script)>$/, "");
    assert.ok(csp.includes(`'${hash(inner)}'`), `${name} hash missing from CSP`);
  }
  const settingsStyle = read("script.js").match(/style\.textContent = `([\s\S]*?)`;/)[1];
  assert.ok(styleSrc.includes(`'${hash(settingsStyle)}'`), "settings style hash missing");

  // Worker sends the identical enforcing policy on HTML.
  const env = { ASSETS: { fetch: async () => new Response("<html></html>", { headers: { "Content-Type": "text/html" } }) } };
  const res = await worker.fetch(new Request("https://jevexaai.com/pricing"), env);
  assert.equal(res.headers.get("Content-Security-Policy"), csp);
  const reportOnly = res.headers.get("Content-Security-Policy-Report-Only");
  assert.match(reportOnly, /script-src-attr 'unsafe-hashes'/);
  assert.match(reportOnly, /style-src-attr 'none'/);
  assert.equal(res.headers.get("Reporting-Endpoints"), 'jevexa-csp="/api/csp-report"');
});

// #4 admin pagination + revenue UUID chunking.
test("r98j #4: admin contacts/tickets honour bounded limit/offset", async t => {
  const seen = [];
  stubAdmin(t, parsed => { seen.push(parsed.pathname + parsed.search); return Response.json([{ id: 1 }]); });
  const contacts = await worker.fetch(adminReq("/api/admin/contacts?limit=9999&offset=40"), baseEnv);
  assert.equal(contacts.status, 200);
  assert.deepEqual((await contacts.json()).pagination, { limit: 500, offset: 40, returned: 1, hasMore: false });
  const tickets = await worker.fetch(adminReq("/api/admin/support-tickets"), baseEnv);
  assert.deepEqual((await tickets.json()).pagination, { limit: 100, offset: 0, returned: 1, hasMore: false });
  assert.match(seen[0], /limit=500&offset=40/);
  assert.match(seen[1], /limit=100&offset=0/);
});

test("r98j #4: admin revenue chunks checkout UUIDs 100 per request", async t => {
  const subs = Array.from({ length: 250 }, (_, i) => ({
    attempt: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    status: "active", revoked: false, paid_end: "2999-01-01T00:00:00Z", cancel_at_end: false
  }));
  const checkoutUrls = [];
  stubAdmin(t, parsed => {
    if (parsed.pathname === "/rest/v1/polar_subscriptions") return Response.json(subs);
    if (parsed.pathname === "/rest/v1/polar_boost_checkouts") return Response.json([]);
    if (parsed.pathname === "/rest/v1/polar_checkouts") {
      checkoutUrls.push(parsed.search);
      const attempts = decodeURIComponent(parsed.search.match(/attempt=in\.\(([^)]*)\)/)[1]).split(",");
      return Response.json(attempts.map(a => ({ attempt: a, plan: "lite", billing_interval: "monthly", cents: 500 })));
    }
    return assert.fail("unexpected " + parsed.pathname);
  });
  const res = await worker.fetch(adminReq("/api/admin/revenue"), baseEnv);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.activeSubscriptions, 250);
  assert.equal(body.mrrCents, 250 * 500);
  assert.equal(body.unmatchedSubscriptions, 0);
  assert.equal(checkoutUrls.length, 3);
  for (const u of checkoutUrls) assert.ok(u.length < 4200, `chunk URL bounded: ${u.length}`);
});

// #5 CSS bundle budget after dead-code removal.
test("r98j #5: bundle.min.css under budget, dead rules gone", () => {
  const size = statSync(new URL("../assets/bundle.min.css", import.meta.url)).size;
  // r147: icons split out; bundle 490047 actual. Same ceiling in
  // technical-seo/batch-c.
  assert.ok(size < 495000, `bundle ${size} bytes`);
  const bundle = read("assets/bundle.min.css");
  for (const dead of [".status-card{", ".fa-paperclip", ".blob-4{", ".coming-soon-modal{"]) {
    assert.ok(!bundle.includes(dead), `${dead} pruned`);
  }
});

// #8/#9 media-kit WebP previews + title.
test("r98j #8/#9: media-kit WebP previews with PNG fallback, short title", () => {
  const html = read("media-kit.html");
  const title = html.match(/<title>([^<]*)<\/title>/)[1].replace(/&amp;/g, "&");
  assert.ok(title.length <= 55, `title ${title.length} chars`);
  const pictures = html.match(/<picture><source srcset="\/media-kit\/assets\/(?:logos|icons)\/[^"]+\.webp" type="image\/webp"><img src="\/media-kit\/assets\/(?:logos|icons)\/[^"]+\.png"/g) || [];
  assert.equal(pictures.length, 28);
  for (const m of html.matchAll(/<source srcset="\/media-kit\/(assets\/(?:logos|icons)\/[^"]+\.webp)"/g)) {
    assert.ok(existsSync(new URL(`../media-kit-src/${m[1]}.b64`, import.meta.url)), `${m[1]}.b64 staged`);
  }
  // PNG downloads remain linked.
  assert.match(html, /href="\/media-kit\/assets\/logos\/jevexa-logo-512\.png"/);
});

// #10 robots/sitemap cache.
test("r98j #10: robots/sitemap public max-age=3600 in worker and _headers", async () => {
  const env = { ASSETS: { fetch: async () => new Response("ok", { headers: { "Content-Type": "text/plain" } }) } };
  for (const path of ["/robots.txt", "/sitemap.xml"]) {
    const res = await worker.fetch(new Request("https://jevexaai.com" + path), env);
    assert.equal(res.headers.get("Cache-Control"), "public, max-age=3600, must-revalidate", path);
  }
  const headers = read("_headers");
  assert.match(headers, /\/sitemap\.xml\n\s+Cache-Control: public, max-age=3600, must-revalidate/);
  assert.match(headers, /\/robots\.txt\n\s+Cache-Control: public, max-age=3600, must-revalidate/);
});

// #11 video loading attr removed.
test("r98j #11: proof video has no invalid loading attribute", () => {
  const video = read("index.html").match(/<video[^>]*jevexa-proof-poster\.webp[^>]*>/)[0];
  assert.doesNotMatch(video, /loading=/);
  assert.match(video, /preload="none"/);
});

// #12 retiring image model dropped from every chain.
test("r98j #12: gemini-2.5-flash-image absent from image chains", () => {
  for (const tier of ["lite", "pro", "max", "ultra"]) {
    assert.ok(!getGeminiImageModelsForTier(tier).some(m => m.includes("2.5-flash-image")), tier);
    assert.ok(!getOpenRouterImageModelsForTier(tier).some(m => m.includes("2.5-flash-image")), tier);
    assert.ok(getGeminiImageModelsForTier(tier).some(m => m.includes("gemini-3.1")), tier);
  }
});

// #13 minimal public health.
test("r98j #13: /api/health returns ok/status/time only", async t => {
  t.mock.method(globalThis, "fetch", async () => Response.json([{ service_key: "ai_chat" }]));
  const res = await worker.fetch(new Request("https://jevexaai.com/api/health"), baseEnv);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(Object.keys(body).sort(), ["ok", "status", "time"]);
  assert.equal(body.ok, true);
});

// #14 HSTS preload deliberately not enabled.
test("r98j #14: HSTS has no preload directive (owner decision pending)", () => {
  assert.doesNotMatch(read("_headers"), /Strict-Transport-Security:[^\n]*preload/);
  assert.doesNotMatch(read("worker.js"), /Strict-Transport-Security", "[^"]*preload/);
});

// #15 IPv6 SSRF prefixes.
test("r98j #15: SSRF guard blocks 6to4/Teredo/NAT64/v4-compatible/site-local", () => {
  for (const url of [
    "https://[2002:7f00:1::]/hook", "https://[2002:a9fe:a9fe::]/hook",
    "https://[2001:0:4136:e378:8000:63bf:3fff:fdd2]/hook",
    "https://[64:ff9b::7f00:1]/hook", "https://[64:ff9b:1::7f00:1]/hook",
    "https://[::7f00:1]/hook", "https://[::a9fe:a9fe]/hook",
    "https://[fec0::1]/hook", "https://[feff::1]/hook",
    "https://[::ffff:7f00:1]/hook", "https://[::ffff:0:7f00:1]/hook",
    "https://[::ffff:0:a9fe:a9fe]/hook", "https://[::1]/hook"
  ]) assert.equal(isSafeOutboundUrl(url), false, url);
  for (const url of [
    "https://[2606:4700:4700::1111]/hook", "https://[2001:4860:4860::8888]/hook",
    "https://example.com/hook"
  ]) assert.equal(isSafeOutboundUrl(url), true, url);
});

// Asset version bump.
test("r98j: asset version bumped", () => {
  assert.match(read("scripts/build-assets.mjs"), /ASSET_VERSION = "r179-20270102"/);
  assert.ok(read("index.html").includes("r179-20270102"));
});
