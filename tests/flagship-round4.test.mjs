import { settledUsage } from "./credit-fixtures.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import worker from "../worker.js";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFile(path.join(rootDir, rel), "utf8");
const baseEnv = {
  GROQ_API_KEY: "unit-groq",
  GEMINI_API_KEY: "unit-gemini",
  SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
  JEVEXA_ENVIRONMENT: "production"
};

test("Round4 www: worker redirects www to apex (DNS permitting)", async () => {
  const env = { ...baseEnv, ASSETS: { fetch: async () => new Response("asset", { status: 200 }) } };
  const res = await worker.fetch(new Request("https://www.jevexaai.com/pricing?x=1"), env);
  assert.equal(res.status, 301);
  assert.equal(res.headers.get("Location"), "https://jevexaai.com/pricing?x=1");
});

test("Round4 OCR: Rs/PKR totals extract, vendor clean, missing stays Not found", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: "11111111-1111-4111-8111-111111111111", email: "qa@jevexaai.com" });
    if (url.pathname === "/rest/v1/user_credits") return Response.json([{ plan: "free", balance: 100 }]);
    if (url.pathname === "/rest/v1/credit_transactions" || url.pathname === "/rest/v1/credit_reservations") return Response.json([]);
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_reserve") return Response.json({ ok: true, status: "reserved", reserved_credits: 1000, balance: 99 });
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_release") return Response.json({ok: true, balance: 100});
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_settle") return settledUsage(options);
    return Response.json({});
  };
  const cases = [
    ["Invoice INV-9 Vendor Yazman Bakery Date 10/12/2026 Total Rs 1,250", "Yazman Bakery", 1250],
    ["Vendor: Yazman Bakery, Invoice: INV-9, Date: 10/12/2026, Total: Rs 1,250", "Yazman Bakery", 1250],
    ["Vendor: Yazman Bakery, Invoice: INV-9, Date: 10/12/2026, Grand Total: PKR 1250", "Yazman Bakery", 1250]
  ];
  try {
    let i = 0;
    for (const [text, vendor, total] of cases) {
      i += 1;
      const res = await worker.fetch(new Request("https://jevexaai.com/api/ocr/extract", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer unit-token", "CF-Connecting-IP": `198.51.100.${210 + i}` },
        body: JSON.stringify({
          requestId: `11111111-1111-4111-8111-00000000040${i}`,
          documentText: text, documentType: "auto", currency: "USD"
        })
      }), baseEnv);
      assert.equal(res.status, 200, text);
      const ext = (await res.json()).data;
      assert.equal(ext.vendor_name, vendor, text);
      assert.equal(ext.total_amount, total, text);
      assert.equal(ext.currency, "PKR", text);
      assert.equal(ext.subtotal, null, text);
      assert.equal(ext.tax_amount, null, text);
    }
  } finally { globalThis.fetch = originalFetch; }
});

test("Round4 social/guest/analytics/forms markers", async () => {
  const [social, content, credits, analytics, script, headers, sitemap, index] = await Promise.all([
    read("social.js"), read("content.js"), read("credits.js"), read("analytics.js"),
    read("script.js"), read("_headers"), read("sitemap.xml"), read("index.html")
  ]);
  // Calendar uses real dates, not fixed Mon-Sun labels.
  assert.match(social, /slotDate\.getDay\(\)/);
  assert.doesNotMatch(social, /dayNames\[index % 7\]/);
  // Weak hashtags are stopwords; preset promo CTA is not prefilled.
  assert.match(await read('social-copy.mjs'), /'opens', 'open', 'opening'/);
  assert.match(social, /Do not prefill a preset topic\/CTA/);
  // Guest tries expire after 24h; legacy values reset.
  assert.match(content, /GUEST_CONTENT_WINDOW_MS/);
  assert.match(credits, /GUEST_CHAT_WINDOW_MS/);
  // C6: guest drafts are never stored; the sign-in prompt says so honestly.
  assert.match(credits, /never store a guest draft/);
  // Analytics labels.
  assert.match(analytics, /Run-rate at a loss/);
  assert.match(analytics, /Not provided/);
  // Hero counters never flash wrong values.
  assert.match(script, /never flash a wrong number/);
  // Sitemap/robots revalidate; 6 blog posts; asset version bumped.
  assert.match(headers, /\/sitemap\.xml[\s\S]*?max-age=0, must-revalidate/);
  assert.match(headers, /\/robots\.txt[\s\S]*?max-age=0, must-revalidate/);
  assert.equal([...sitemap.matchAll(/<loc>https:\/\/jevexaai\.com\/blog\/[^<]+<\/loc>/g)].length, 11);
  assert.match(index, /\?v=r181-20270102/);
  assert.doesNotMatch(index, /r3-20261210/);
  // Contact placeholders are clearly examples.
  assert.doesNotMatch(index, /alex@company\.com|Acme Corp/);
});
