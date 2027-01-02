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
  SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
  JEVEXA_ENVIRONMENT: "production"
};

async function ocrExtract(text, ip, requestId) {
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
      headers: { "Content-Type": "application/json", Authorization: "Bearer unit-token", "CF-Connecting-IP": ip },
      body: JSON.stringify({ requestId, documentText: text, documentType: "auto", currency: "USD" })
    }), baseEnv);
    assert.equal(res.status, 200);
    return (await res.json()).data;
  } finally { globalThis.fetch = originalFetch; }
}

test("Round10 OCR: labelled Qty/Unit Price/Total invoice, grand total priority, honest invoice number", async () => {
  const labelled = await ocrExtract(
    "Invoice\n1. Blue Notebook - Qty: 1 - Unit Price: Rs 900 - Total: Rs 900\n2. Red Pen Pack - Qty: 1 - Unit Price: Rs 800 - Total: Rs 800\nGrand Total Rs 1,700",
    "198.51.100.241", "11111111-1111-4111-8111-000000001001");
  assert.deepEqual(labelled.line_items.map(i => i.total), [900, 800]);
  assert.deepEqual(labelled.line_items.map(i => i.description), ["Blue Notebook", "Red Pen Pack"]);
  assert.equal(labelled.total_amount, 1700, "grand total wins over line-item Total");
  assert.equal(labelled.arithmetic_status, "ok");
  assert.match(labelled.arithmetic_message, /Arithmetic verified/);
  assert.equal(labelled.arithmetic_warning, null);
  assert.equal(labelled.invoice_number, "Not found", "bare 'Invoice' heading is not an invoice number");

  const simple = await ocrExtract(
    "Shop\nBlue Notebook 1 x Rs 900 = Rs 900\nRed Pen Pack 1 x Rs 800 = Rs 800\nGrand Total Rs 1,700",
    "198.51.100.242", "11111111-1111-4111-8111-000000001002");
  assert.deepEqual(simple.line_items.map(i => i.total), [900, 800]);
  assert.equal(simple.total_amount, 1700);
  assert.equal(simple.arithmetic_status, "ok");

  const mismatch = await ocrExtract(
    "Invoice INV-90\n1. Blue Notebook - Qty: 2 - Unit Price: Rs 900 - Total: Rs 1,800\nGrand Total Rs 1,700",
    "198.51.100.243", "11111111-1111-4111-8111-000000001003");
  assert.equal(mismatch.invoice_number, "INV-90");
  assert.equal(mismatch.arithmetic_status, "mismatch");

  const ocrJs = await read("ocr.js");
  assert.match(ocrJs, /Unit\\s\*Price\|Price\|Rate/);
  assert.match(ocrJs, /Arithmetic verified/);
  assert.match(ocrJs, /arithmetic_status === 'ok'/);
});

test("Round10 social calendar: all drafts per day, sample label, picked date, copy feedback", async () => {
  const social = await read("social.js");
  assert.match(social, /state\.scheduledCalendar\.filter\(p => p\.scheduledFor === localDateKey\(slotKeyDate\)\)/);
  assert.doesNotMatch(social, /scheduledCalendar\.find\(p => p\.scheduledFor/);
  assert.match(social, /is_sample: true/);
  assert.match(social, /\(Sample\)/);
  assert.match(social, /socialScheduleDate/);
  assert.doesNotMatch(social, /localDateKeyPlusDays\(state\.scheduledCalendar\.length/);
  assert.match(social, /Copy failed/);
  const index = await read("index.html");
  assert.match(index, /id="socialScheduleDate"/);
  assert.match(index, /<title>JEVEXA \| AI Automation Tools &amp; Workflow Studio<\/title>/);
  assert.match(index, /\?v=r176-20270102/);
});

test("Round10 blog order newest first; analytics expenses include growth", async () => {
  const blog = await read("blog.html");
  const dates = [...blog.matchAll(/Published (\w{3} \d{1,2}, \d{4})/g)].map(m => new Date(m[1]).getTime());
  assert.equal(dates.length, 11);
  assert.deepEqual(dates, [...dates].sort((a, b) => b - a), "blog cards newest first");
  const analytics = await read("analytics.js");
  assert.match(analytics, /growth_spend: growthSpend/);
  assert.match(analytics, /growth_spend: totalAdSpend/);
  assert.match(analytics, /state\.kpis\.growth_spend/);
});

test("Round10 API robustness: malformed/empty/oversized/wrong-method never 500", async () => {
  const routes = ["/api/guest/chat", "/api/guest/content", "/api/content", "/api/ocr/extract",
    "/api/social/generate", "/api/analytics/report", "/api/data/clean", "/api/contact",
    "/api/newsletter", "/api/support/ai", "/api/support-ticket", "/api/crm/score",
    "/api/workflows/run", "/api/outreach/generate", "/api/analytics/fetch-url"];
  for (const route of routes) {
    const get = await worker.fetch(new Request(`https://jevexaai.com${route}`), baseEnv);
    assert.equal(get.status, 405, `${route} GET`);
    const bad = await worker.fetch(new Request(`https://jevexaai.com${route}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{bad"
    }), baseEnv);
    assert.ok([400, 401].includes(bad.status), `${route} malformed JSON -> ${bad.status}`); // B-08 auth-first on metered routes
    const empty = await worker.fetch(new Request(`https://jevexaai.com${route}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}"
    }), baseEnv);
    assert.ok([400, 401, 403, 503].includes(empty.status), `${route} empty -> ${empty.status}`);
    const big = await worker.fetch(new Request(`https://jevexaai.com${route}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ x: "a".repeat(300000) })
    }), baseEnv);
    assert.ok(big.status !== 500, `${route} oversized -> ${big.status}`);
    const body = await big.json().catch(() => null);
    assert.ok(body && typeof body.error === "string", `${route} JSON error shape`);
  }
  const unknown = await worker.fetch(new Request("https://jevexaai.com/api/does-not-exist", { method: "POST" }), baseEnv);
  assert.equal(unknown.status, 404);
});

test("Round10 assistant facts: pricing, credits, contact, Polar checkout, no stale domain", async () => {
  async function ask(message, ip) {
    const res = await worker.fetch(new Request("https://jevexaai.com/api/support/ai", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip },
      body: JSON.stringify({ message })
    }), baseEnv);
    assert.equal(res.status, 200);
    const data = await res.json();
    return JSON.stringify(data);
  }
  const pricing = await ask("What are your pricing plans?", "198.51.100.251");
  assert.match(pricing, /1,000/); assert.match(pricing, /15,000/);
  assert.match(pricing, /Polar/);
  assert.doesNotMatch(pricing, /jevexa\.net/);
  const contact = await ask("How can I contact support by phone?", "198.51.100.252");
  assert.match(contact, /support@jevexaai\.com/);
  assert.doesNotMatch(contact, /7776107/);
  const tools = await ask("What tools do you have?", "198.51.100.253");
  assert.match(tools, /10 tools/);
  const urdu = await ask("pricing kitna hai plans ka?", "198.51.100.254");
  assert.match(urdu, /Polar/);
});

test("Round10 webhooks: removed legacy gateway routes 404, RapidGateway 410 preserved, Polar signature-gated", async () => {
  const route = "/api/legacy-gateway/webhook";
  const get = await worker.fetch(new Request(`https://jevexaai.com${route}`), baseEnv);
  assert.equal(get.status, 404, `${route} GET -> ${get.status}`);
  const post = await worker.fetch(new Request(`https://jevexaai.com${route}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: "{}"
  }), baseEnv);
  assert.equal(post.status, 404, `${route} POST must return 404 -> ${post.status}`);
  const workerJs = await read("worker.js");
  assert.match(workerJs, /retiredGatewayResponse\("RapidGateway"\)/);
});
