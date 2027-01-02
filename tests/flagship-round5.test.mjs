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
  GROQ_API_KEY: "",
  GEMINI_API_KEY: "",
  SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
  JEVEXA_ENVIRONMENT: "production"
};

const guestCookie = (obj) => `jevexa_guest_tries=${encodeURIComponent(JSON.stringify(obj))}`;

test("Guest status uses the server allowance even with a forged cookie", async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  for (const used of [0, 2, 3]) {
    globalThis.fetch = async (url, options) => {
      if (String(url).includes("/rpc/jevexa_rate_limit_check")) {
        return Response.json({ allowed: true });
      }
      // Migration #43 not applied: v2 is missing, status falls back to v1.
      if (String(url).endsWith("/jevexa_guest_limit_v2")) {
        assert.equal(JSON.parse(options.body).p_tool, "status");
        return Response.json({ code: "PGRST202",
          message: "Could not find the function in the schema cache" }, { status: 404 });
      }
      assert.match(String(url), /jevexa_guest_limit$/);
      assert.equal(JSON.parse(options.body).p_tool, "status");
      return Response.json({chat: used, content: 0, startedAt: used ? Date.now() : 0});
    };
    const res = await worker.fetch(new Request("https://jevexaai.com/api/guest/status", {
      headers: {"CF-Connecting-IP": "203.0.113.77", Cookie: guestCookie({chat: 1, content: 3})}
    }), baseEnv);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    const body = await res.json();
    assert.equal(body.chat.remainingTries, 3 - used);
    assert.equal(body.content.remainingTries, 3);
    assert.equal(Boolean(body.resetAt), used > 0);
  }
  // Clients actually sync from the endpoint.
  const contentJs = await read("content.js");
  const creditsJs = await read("credits.js");
  assert.match(contentJs, /fetch\('\/api\/guest\/status'/);
  assert.match(creditsJs, /fetch\('\/api\/guest\/status'/);
  // Stuck processing placeholder is removed on clear.
  assert.match(contentJs, /querySelector\('\.content-processing-container'\)/);
});

test("Round5 sitemap/robots: public max-age=3600 (r98j)", async () => {
  const env = {
    ...baseEnv,
    ASSETS: { fetch: async () => new Response("<urlset></urlset>", { status: 200, headers: { "Content-Type": "application/xml" } }) }
  };
  for (const p of ["/sitemap.xml", "/robots.txt"]) {
    const res = await worker.fetch(new Request(`https://jevexaai.com${p}`), env);
    assert.equal(res.status, 200, p);
    assert.equal(res.headers.get("Cache-Control"), "public, max-age=3600, must-revalidate", p);
  }
  const headers = await read("_headers");
  assert.match(headers, /\/sitemap\.xml\s*\n\s*Cache-Control: public, max-age=3600, must-revalidate/);
  const sitemap = await read("sitemap.xml");
  assert.equal((sitemap.match(/<url>/g) || []).length, 33); // +/media-kit (2026-12-24)
  assert.equal((sitemap.match(/\/blog\//g) || []).length, 11);
});

test("Round5 OCR: single-line Vendor: label extracts clean vendor", async () => {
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
  try {
    const res = await worker.fetch(new Request("https://jevexaai.com/api/ocr/extract", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer unit", "CF-Connecting-IP": "198.51.100.230" },
      body: JSON.stringify({
        requestId: "11111111-1111-4111-8111-000000000501",
        documentText: "Invoice INV-9 Vendor: Yazman Bakery Date 10/12/2026 Total: Rs 1,250",
        documentType: "auto", currency: "USD"
      })
    }), baseEnv);
    assert.equal(res.status, 200);
    const ext = (await res.json()).data;
    assert.equal(ext.vendor_name, "Yazman Bakery");
    assert.equal(ext.total_amount, 1250);
    assert.equal(ext.currency, "PKR");
  } finally {
    globalThis.fetch = originalFetch;
  }
  const ocrJs = await read("ocr.js");
  // r150: vendor label alternatives extended (dukaandaar/dukandar) for Roman Urdu.
  assert.match(ocrJs, /\\b\(\?:from\|vendor\|company\|merchant\|seller\|dukaandaar\|dukandar\)\\s\*:\\s\*/);
});

test("Round5 social: snippet never dangles currency, calendar starts today", async () => {
  const socialJs = await read("social.js");
  const workerJs = await read("worker.js");
  // Repeated strip loop in both snippet formatters.
  assert.match(socialJs, /while \(snippet !== prev\)/);
  // r150: the server snippet formatter moved into the shared
  // social-copy.mjs generator (one implementation, frontend + server).
  assert.match(await read("social-copy.mjs"), /while \(snippet !== prev\)/);
  assert.match(workerJs, /buildLocalSocialDraft/);
  // Calendar first slot is today.
  assert.match(socialJs, /slotDate\.setDate\(slotDate\.getDate\(\) \+ index\);/);
  assert.match(socialJs, /index === 0 \? 'Today'/);
  // No redundant pair hashtag when both single tags already exist.
  assert.match(await read("social-copy.mjs"), /seen\.has\(words\[i\]\.toLowerCase\(\)\) && seen\.has\(words\[i \+ 1\]\.toLowerCase\(\)\)/);
});

test("Round5 polish: neutral placeholder, aria labels, r6 assets, scroll spacing", async () => {
  const contact = await read("contact.html");
  assert.doesNotMatch(contact, /Alex Mercer/);
  assert.match(contact, /placeholder="Your full name"/);
  const index = await read("index.html");
  assert.match(index, /id="crmDrawerEditBtn"[^>]*aria-label="Edit Contact"/);
  assert.match(index, /id="crmDrawerDeleteBtn"[^>]*aria-label="Delete Contact"/);
  assert.match(index, /\?v=r180-20270102/);
  assert.doesNotMatch(index, /\?v=r4-20261210/);
  const styles = await read("styles.css");
  assert.match(styles, /\.scroll-indicator \{\s*grid-column: 1 \/ -1;\s*justify-self: center;\s*margin: 72px auto 0;/);
});
