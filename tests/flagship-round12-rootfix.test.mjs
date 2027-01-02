import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import worker from "../worker.js";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFile(path.join(rootDir, rel), "utf8");
const EXACT = "Invoice\n1. Blue Notebook - Qty: 1 - Unit Price: Rs 900 - Total: Rs 900\n2. Red Pen Pack - Qty: 1 - Unit Price: Rs 800 - Total: Rs 800\nGrand Total Rs 1,700";
const baseEnv = {
  SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
  JEVEXA_ENVIRONMENT: "production",
  GROQ_API_KEY: "unit-groq",
  GEMINI_API_KEY: "unit-gemini"
};
async function supportAsk(message, ip) {
  const res = await worker.fetch(new Request("https://jevexaai.com/api/support/ai", {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip },
    body: JSON.stringify({ message })
  }), baseEnv);
  assert.equal(res.status, 200);
  return (await res.json()).reply;
}

test("Round12 root cause: lazy workspace loader uses current asset version, no stale r7/r11", async () => {
  const script = await read("script.js");
  assert.match(script, /ocr: \{ src: '\/assets\/js\/ocr\.min\.js\?v=r181-20270102'/);
  assert.match(script, /social: \{ src: '\/assets\/js\/social\.min\.js\?v=r181-20270102'/);
  for (const f of ["script.js", "index.html", "ocr.js", "social.js", "support.js", "worker.js"]) {
    assert.doesNotMatch(await read(f), /v=r(?:7|11)-20261211/, f);
  }
  for (const f of await readdir(path.join(rootDir, "assets/js"))) {
    if (f.endsWith(".min.js")) assert.doesNotMatch(await read(`assets/js/${f}`), /v=r(?:7|11)-20261211/, f);
  }
  assert.match(await read("index.html"), /\?v=r181-20270102/);
});

test("Round12 OCR client: mocked wrong API result cannot override deterministic amounts", async () => {
  const ocrJs = await read("ocr.js");
  const start = ocrJs.indexOf("function parseDelimitedRow");
  const end = ocrJs.indexOf("async function extractDocument");
  assert.ok(start > 0 && end > start);
  const ctx = { SAMPLE_DOCS: {}, SAMPLE_PARSED: {}, console };
  vm.createContext(ctx);
  vm.runInContext(ocrJs.slice(start, end) + "\nthis.__merge = mergeAuthoritativeOcr;", ctx);
  const wrongApi = {
    vendor_name: "Acme Traders", invoice_number: "INV-9", date: "2026-12-11",
    currency: "PKR", line_items: [], subtotal: null, tax_amount: null, tax_rate: null,
    total_amount: 900, extraction_source: "Cloud AI", confidence: 95
  };
  const out = ctx.__merge(wrongApi, EXACT, "auto", "PKR");
  assert.deepEqual([...out.line_items.map(i => i.total)], [900, 800]);
  assert.equal(out.total_amount, 1700);
  assert.equal(out.arithmetic_status, "ok");
  assert.match(out.arithmetic_message, /Arithmetic verified/);
  assert.equal(out.vendor_name, "Acme Traders", "AI vendor fill preserved");
  assert.match(ocrJs, /data = mergeAuthoritativeOcr\(data, rawText\);/, "render path applies merge");
  assert.match(ocrJs, /if \(window\.JEVEXA_OCR\) return;/, "duplicate module guard");
});

test("Round12 OCR worker: sanitizeOcrLlmResult deterministic amounts authoritative", async () => {
  const workerJs = await read("worker.js");
  const start = workerJs.indexOf("function cleanOcrNum");
  const end = workerJs.indexOf("async function handleOcrExtract");
  assert.ok(start > 0 && end > start);
  const ctx = { console };
  vm.createContext(ctx);
  vm.runInContext(workerJs.slice(start, end) + "\nthis.__sanitize = sanitizeOcrLlmResult;", ctx);
  const out = ctx.__sanitize(
    { vendor_name: "Acme Traders", line_items: [], total_amount: 900, currency: "PKR" },
    EXACT, "PKR"
  );
  assert.deepEqual([...out.line_items.map(i => i.total)], [900, 800]);
  assert.equal(out.total_amount, 1700);
  assert.equal(out.arithmetic_status, "ok");
});

test("Round12 social: old seeds labelled, chosen date honoured, no occupied increment", async () => {
  const social = await read("social.js");
  const start = social.indexOf("// Migrate drafts saved by older versions");
  const end = social.indexOf("function saveCachedCalendar");
  const pad = n => String(n).padStart(2, "0");
  const key = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const plus = n => { const d = new Date(); d.setDate(d.getDate() + n); return key(d); };
  const fixture = [
    { id: "cal_9", platform: "twitter", content: "Product launch teaser for JEVEXA", scheduledFor: plus(3), status: "Draft" },
    { id: "u1", platform: "instagram", content: "Notebook Rs 500", scheduledFor: plus(3), status: "Scheduled", is_sample: false },
    { id: "u2", platform: "instagram", content: "Second draft", scheduledFor: plus(3), status: "Scheduled", is_sample: false }
  ];
  const ctx = {
    console, CALENDAR_STORAGE_KEY: "jevexa_social_calendar_cache", scopedKey: k => k + ":test-account",
    localStorage: { getItem: () => JSON.stringify(fixture) },
    generateUuid: () => "uuid-test",
    localDateKey: (date = new Date()) => key(new Date(date)),
    localDateKeyPlusDays: plus
  };
  vm.createContext(ctx);
  vm.runInContext(social.slice(start, end) + "\nthis.__load = loadCachedCalendar;", ctx);
  const loaded = ctx.__load();
  assert.equal(loaded.find(e => e.id === "cal_9").is_sample, true);
  assert.equal(loaded.filter(e => e.scheduledFor === plus(3)).length, 3, "all drafts same day");
  assert.match(social, /const scheduledFor = \/\^\\d\{4\}-\\d\{2\}-\\d\{2\}\$\/\.test\(picked\) \? picked/);
  assert.doesNotMatch(social, /scheduledCalendar\.length\s*\+\s*1|occupied|nextFree|while.*scheduledFor/);
  assert.match(social, /if \(window\.JEVEXA_SOCIAL\) return;/);
});

test("Round12 assistant: contact+email and general pricing deterministic complete", async () => {
  const contact = await supportAsk("What is your contact phone number and email address?", "198.51.100.1");
  assert.match(contact, /support@jevexaai\.com/);
  assert.doesNotMatch(contact, /7776107/);
  assert.doesNotMatch(contact, /10 tools|Guest-Accessible/);
  const pricing = await supportAsk("What are your pricing plans?", "198.51.100.2");
  for (const s of ["Free", "Lite", "Pro", "Max", "Ultra", "15,000", "Polar"]) {
    assert.ok(pricing.includes(s), `pricing includes ${s}`);
  }
  const ru = await supportAsk("Pricing plans kitne ke hain, qimat batao?", "198.51.100.3");
  assert.match(ru, /Ultra/);
  assert.match(ru, /Polar/);
  // Client fallback same routing
  const support = await read("support.js");
  const start = support.indexOf("function generateClientSupportReply");
  const end = support.indexOf("function isCurrentlyOffline");
  const ctx = { console };
  vm.createContext(ctx);
  vm.runInContext(support.slice(start, end) + "\nthis.__reply = generateClientSupportReply;", ctx);
  const clientContact = ctx.__reply("What is your contact phone number and email address?");
  assert.doesNotMatch(clientContact, /7776107/);
  assert.doesNotMatch(clientContact, /10 tools|Guest-Accessible/);
  const clientPricing = ctx.__reply("What are your pricing plans?");
  assert.match(clientPricing, /Ultra/);
  assert.match(clientPricing, /Polar/);
});

test("Round12 duplicate-handler audit guards", async () => {
  assert.match(await read("content.js"), /__JEVEXA_CONTENT_BOUND/);
  assert.match(await read("support.js"), /__JEVEXA_SUPPORT_BOUND/);
  for (const f of ["ocr.js", "social.js", "analytics.js", "data-mgmt.js", "team.js", "workflows.js"]) {
    assert.match(await read(f), /let initialized = false;/, f);
  }
});
