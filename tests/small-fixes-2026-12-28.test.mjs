import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import worker from "../worker.js";
import { PLANS_TRUTH } from "../studio-truth.mjs";

const read = f => readFileSync(new URL("../" + f, import.meta.url), "utf8");
const count = (s, re) => (s.match(re) || []).length;
const htmlFiles = [
  ...readdirSync(new URL("../", import.meta.url)).filter(f => f.endsWith(".html")),
  ...readdirSync(new URL("../blog/", import.meta.url)).filter(f => f.endsWith(".html")).map(f => "blog/" + f)
];
// The async media="print" + <noscript> stylesheet pair is intentional:
// with JS on the noscript copy is inert, with JS off it is the only styling.
const headOf = html => html.slice(0, html.indexOf("</head>"))
  .replace(/<noscript>[\s\S]*?<\/noscript>/g, "");

test("small-fixes: no duplicate stylesheet/font links in any head (outside noscript)", () => {
  for (const file of htmlFiles) {
    const head = headOf(read(file));
    const hrefs = [...head.matchAll(/<link[^>]+rel="stylesheet"[^>]*href="([^"]+)"|<link[^>]+href="([^"]+)"[^>]*rel="stylesheet"/g)]
      .map(m => m[1] || m[2]);
    assert.equal(new Set(hrefs).size, hrefs.length, `${file} duplicate CSS: ${hrefs.join(", ")}`);
    assert.ok(count(head, /fonts\.googleapis\.com\/css2/g) <= 1, `${file} font CSS loaded more than once`);
  }
});

test("small-fixes: natural URLs 301 to real surfaces, query preserved, no asset fetch", async () => {
  const cases = [
    ["/support", "/contact"],
    ["/faq", "/#faq"],
    ["/features", "/#features"],
    ["/sign-in", "/login"],
    ["/chat", "/tools/ai-chatbot"]
  ];
  for (const [from, to] of cases) {
    let assetCalled = false;
    const env = { ASSETS: { fetch: async () => { assetCalled = true; return new Response("x"); } } };
    const res = await worker.fetch(new Request(`https://jevexaai.com${from}?utm_source=t`), env);
    assert.equal(res.status, 301, from);
    const expected = to.includes("#")
      ? `https://jevexaai.com${to.split("#")[0]}?utm_source=t#${to.split("#")[1]}`
      : `https://jevexaai.com${to}?utm_source=t`;
    assert.equal(res.headers.get("Location"), expected, from);
    assert.equal(assetCalled, false, `${from} must redirect at edge`);
  }
});

test("small-fixes: overlay-only paths stay 404 (no fake deep link)", async () => {
  const env = { ASSETS: { fetch: async () => new Response("not found", { status: 404 }) } };
  for (const path of ["/app", "/dashboard", "/account", "/profile", "/settings"]) {
    const res = await worker.fetch(new Request(`https://jevexaai.com${path}`), env);
    assert.equal(res.status, 404, path);
  }
});

test("small-fixes: changed legal pages dated Jan 2 2027 (UltraMax); privacy refund wording matches policy", () => {
  for (const f of ["privacy-policy.html", "terms.html", "refund-policy.html"]) {
    assert.match(read(f), /(Last Updated|Effective Date): January 2, 2027/, f);
  }
  const privacy = read("privacy-policy.html");
  assert.doesNotMatch(privacy, /refund inquiries[^<]*can be requested anytime/i);
  assert.match(privacy, /within 7 calendar days of purchase with less than 10% of the monthly allowance used/);
  assert.match(privacy, /Boost packs are non-refundable once delivered, except billing errors or where law requires/);
  assert.match(privacy, /href="\/refund-policy"/);
});

test("small-fixes/r164: team-seats label per tier, Ultra roster qualifier kept", () => {
  for (const f of ["index.html", "pricing.html"]) {
    const html = read(f);
    for (const plan of Object.values(PLANS_TRUTH)) {
      if (plan.key === "ultra") {
        assert.match(html, /250(<\/strong>)? roster entries \(not 250 login accounts/, `${f} ultra`);
      } else {
        assert.match(html, new RegExp(`${plan.teamSeats}(</strong>)? team seats \\(owner included\\)`), `${f} ${plan.key || plan.name}`);
      }
    }
    assert.doesNotMatch(html, /250\s*(team|Team Admin) seats/i, f);
    assert.match(html, /Members join by copy-link invite \(no email sent\) with their own account/i, f);
  }
  assert.match(read("checkout.html"), /Team Seats/);
  assert.match(read("checkout.js"), /plan\.teamSeats \+ ' team seats \(owner included\)'/);
  assert.match(read("checkout.js"), /250 roster entries \(not 250 login accounts/);
});

test("small-fixes: brand line exactly once on homepage", () => {
  assert.equal(count(read("index.html"), /ONE WORKSPACE\. TEN AI TOOLS\. SMARTER WORK\./g), 1);
});

test("small-fixes: request-activation gone (404), Polar routes intact", async () => {
  const env = { JEVEXA_ENVIRONMENT: "production" };
  for (const method of ["GET", "POST"]) {
    const res = await worker.fetch(new Request("https://jevexaai.com/api/billing/request-activation", {
      method,
      headers: { "Content-Type": "application/json" },
      body: method === "POST" ? "{}" : undefined
    }), env);
    assert.equal(res.status, 404, method);
    assert.equal((await res.json()).code, "not_found", method);
  }
  assert.doesNotMatch(read("worker.js") + read("script.js"), /request-activation/);
  for (const [method, path] of [["POST", "/api/billing/checkout"], ["POST", "/api/webhooks/polar"],
                                ["GET", "/api/billing/plans"], ["GET", "/api/billing/status"]]) {
    const res = await worker.fetch(new Request(`https://jevexaai.com${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: method === "POST" ? "{}" : undefined
    }), env);
    assert.notEqual(res.status, 404, `${method} ${path} must stay routed`);
    assert.notEqual(res.status, 410, `${method} ${path} must never be retired-gateway 410`);
  }
});

test("small-fixes: RapidGateway doc corrected, 410 preserved", async () => {
  const doc = read("RAPIDGATEWAY_SETUP.md");
  assert.match(doc, /RETIRED/);
  assert.match(doc, /410/);
  assert.match(doc, /Polar is the only active payment gateway/);
  assert.match(doc, /Safepay and PayFast routes return \*\*HTTP 404\*\*/);
  assert.doesNotMatch(doc, /pending_provider_documentation|integration in progress|shown on the pricing/i);
  for (const path of ["/api/rapidgateway/status", "/api/rapidgateway/checkout", "/api/rapidgateway/webhook"]) {
    const res = await worker.fetch(new Request(`https://jevexaai.com${path}`), {});
    assert.equal(res.status, 410, path);
  }
});

test("small-fixes: media-kit updated Dec 31 and logo alt text tells the truth", () => {
  const kit = read("media-kit.html");
  const data = JSON.parse(read("media-kit.json"));
  assert.equal(data.last_updated, "2026-12-31");
  assert.match(kit, /Updated 2026-12-31/);
  assert.doesNotMatch(kit, /2026-12-26/);
  assert.match(kit, /captured 2026-12-24/); // screenshot date stays honest
  for (const img of kit.match(/<img\b[^>]*>/gi) || []) {
    const src = img.match(/src="([^"]+)"/)?.[1] || "";
    const alt = img.match(/alt="([^"]*)"/)?.[1];
    assert.ok(alt && alt.length > 0, img.slice(0, 100));
    // Alt may mention the download format only when it also says it is a preview of it.
    if (/\.png($|\?)/.test(src) && /\bSVG\b/.test(alt)) {
      assert.match(alt, /PNG preview; download is the .*SVG/, img.slice(0, 140));
    }
  }
});

test("small-fixes: og:locale + twitter:site once per public page, no meta keywords", () => {
  const publicPages = htmlFiles.filter(f => f !== "admin.html" && !["acceptable-use.html", "cookies.html", "data-deletion.html", "offline.html"].includes(f)); // noindex stubs carry no OG/Twitter meta
  for (const f of publicPages) {
    const head = headOf(read(f));
    assert.equal(count(head, /property="og:locale" content="en_US"/g), 1, `${f} og:locale`);
    assert.equal(count(head, /name="twitter:site" content="@jevexaai"/g), 1, `${f} twitter:site`);
  }
  for (const f of htmlFiles) {
    assert.doesNotMatch(read(f), /<meta name="keywords"/, `${f} meta keywords must be removed`);
  }
});

test("small-fixes: OPTIONS Allow accuracy for mapped routes; health header parity", async () => {
  const env = { JEVEXA_ENVIRONMENT: "production" };
  const pre = await worker.fetch(new Request("https://jevexaai.com/api/health", { method: "OPTIONS" }), env);
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get("Allow"), "GET, HEAD, OPTIONS");
  assert.equal(pre.headers.get("Access-Control-Allow-Methods"), "GET, HEAD, OPTIONS");
  const preCheckout = await worker.fetch(new Request("https://jevexaai.com/api/billing/checkout", { method: "OPTIONS" }), env);
  assert.equal(preCheckout.headers.get("Allow"), "POST, OPTIONS");
  const health = await worker.fetch(new Request("https://jevexaai.com/api/health"), env);
  assert.equal(health.headers.get("X-Frame-Options"), "SAMEORIGIN");
  assert.match(health.headers.get("Permissions-Policy") || "", /geolocation=\(\)/);
  assert.match(health.headers.get("Content-Security-Policy") || "", /default-src 'none'/);
});
