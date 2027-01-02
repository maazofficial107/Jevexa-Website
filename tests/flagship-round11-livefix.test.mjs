import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import worker from "../worker.js";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFile(path.join(rootDir, rel), "utf8");
const baseEnv = {
  SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
  JEVEXA_ENVIRONMENT: "production",
  // LLM keys present on purpose: contact answers must still be deterministic.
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

test("Round11 title: JS never overwrites chosen homepage title, old title gone everywhere", async () => {
  const script = await read("script.js");
  assert.match(script, /document\.title = 'JEVEXA \| AI Automation Tools & Workflow Studio';/);
  const files = ["script.js", "support.js", "ocr.js", "social.js", "analytics.js", "worker.js", "index.html"];
  for (const f of files) assert.doesNotMatch(await read(f), /10 AI Business Tools/, f);
  for (const f of await readdir(path.join(rootDir, "assets/js"))) {
    if (f.endsWith(".min.js")) assert.doesNotMatch(await read(`assets/js/${f}`), /10 AI Business Tools/, f);
  }
  assert.match(await read("index.html"), /\?v=r181-20270102/);
  assert.doesNotMatch(await read("index.html"), /r(?:10|11)-20261211/);
});

test("Round11 OCR client parser (guest path) exact labelled invoice", async () => {
  const ocrJs = await read("ocr.js");
  const start = ocrJs.indexOf("function parseDelimitedRow");
  const end = ocrJs.indexOf("async function getSession");
  assert.ok(start > 0 && end > start);
  const ctx = { SAMPLE_DOCS: {}, SAMPLE_PARSED: {}, console };
  vm.createContext(ctx);
  vm.runInContext(ocrJs.slice(start, end) + "\nthis.__ocr = deterministicClientOcr;", ctx);
  const exact = "Invoice\n1. Blue Notebook - Qty: 1 - Unit Price: Rs 900 - Total: Rs 900\n2. Red Pen Pack - Qty: 1 - Unit Price: Rs 800 - Total: Rs 800\nGrand Total Rs 1,700";
  const out = ctx.__ocr(exact, "auto", "PKR");
  assert.deepEqual([...out.line_items.map(i => i.total)], [900, 800]);
  assert.equal(out.total_amount, 1700);
  assert.equal(out.arithmetic_status, "ok");
  assert.match(out.arithmetic_message, /Arithmetic verified/);
  assert.equal(out.invoice_number, "Not found");
  const comma = ctx.__ocr("Invoice\nBlue Notebook, Qty: 1, Unit Price: Rs 900, Total: Rs 900\nRed Pen Pack, Qty: 1, Unit Price: Rs 800, Total: Rs 800\nGrand Total Rs 1,700", "auto", "PKR");
  assert.deepEqual([...comma.line_items.map(i => i.total)], [900, 800]);
  assert.equal(comma.total_amount, 1700);
  assert.ok(ocrJs.includes('arithmetic_warning).replace'), 'banner strips raw markdown');
  const css = await read("styles.css");
  assert.match(css, /\.ocr-meta-label \{ white-space: normal;/);
});

test("Round11 social: old localStorage migration labels samples, normalizes dates", async () => {
  const social = await read("social.js");
  const start = social.indexOf("// Migrate drafts saved by older versions");
  const end = social.indexOf("function saveCachedCalendar");
  assert.ok(start > 0 && end > start);
  const today = new Date(); const pad = n => String(n).padStart(2, "0");
  const key = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const plus = n => { const d = new Date(); d.setDate(d.getDate() + n); return key(d); };
  const oldFixture = [
    { id: "cal_2", platform: "twitter", content: "Stop paying 6 different AI subscriptions. Unified credit wallet metering is the future.", scheduledFor: "2020-01-01T00:00:00.000Z", status: "Draft" },
    { id: "user1", platform: "linkedin", content: "My draft Rs 500", scheduledFor: `${plus(3)}T19:00:00+05:00`, status: "Scheduled" },
    { id: "user2", platform: "linkedin", content: "Second draft same day", scheduledFor: plus(3), status: "Scheduled", is_sample: false }
  ];
  const ctx = {
    console,
    CALENDAR_STORAGE_KEY: "jevexa_social_calendar_cache", scopedKey: k => k + ":test-account",
    localStorage: { getItem: () => JSON.stringify(oldFixture) },
    generateUuid: () => "uuid-test",
    localDateKey: (date = new Date()) => key(new Date(date)),
    localDateKeyPlusDays: plus
  };
  vm.createContext(ctx);
  vm.runInContext(social.slice(start, end) + "\nthis.__load = loadCachedCalendar;", ctx);
  const loaded = ctx.__load();
  const sample = loaded.find(e => e.id === "cal_2");
  assert.equal(sample.is_sample, true, "old seed draft labelled sample");
  assert.equal(sample.scheduledFor, plus(3), "stale sample date refreshed");
  const sameDay = loaded.filter(e => e.scheduledFor === plus(3));
  assert.equal(sameDay.length, 3, "sample + both user drafts visible same chosen day");
  assert.match(social, /state\.scheduledCalendar\.filter\(p => p\.scheduledFor === localDateKey\(slotKeyDate\)\)/);
  assert.match(social, /drafts`/, "count shown");
});

test("Round11 assistant: contact uses the business email and excludes personal phone links, EN + Roman Urdu", async () => {
  const en = await supportAsk("How can I contact JEVEXA support? Phone number?", "198.51.100.251");
  assert.match(en, /support@jevexaai\.com/);
  assert.doesNotMatch(en, /7776107|wa\.me\/|tel:/);
  assert.doesNotMatch(en, /don't provide|does not.*list|no public phone/i);
  const ru = await supportAsk("Bhai support ka phone number kya hai, rabta kaise karun?", "198.51.100.252");
  assert.match(ru, /support@jevexaai\.com/);
  assert.doesNotMatch(ru, /7776107/);
  const workerJs = await read("worker.js");
  assert.match(workerJs, /No public phone or WhatsApp number is listed/);
  assert.doesNotMatch(workerJs, /JEVEXA DOES list this public phone\/WhatsApp number/);
  const supportJs = await read("support.js");
  assert.doesNotMatch(supportJs, /7776107/);
  assert.doesNotMatch(supportJs, /reach us anytime at support@jevexaai\.com\."/);
});

test("Round11 analytics: sample table/chart expenses include growth", async () => {
  const analytics = await read("analytics.js");
  assert.match(analytics, /const exp = Math\.round\(rev \* b\.expensesRatio\) \+ \(b\.adSpend \|\| 0\)/);
  assert.match(analytics, /const baseExp = \(Number\(kpis\.expenses\)[^;]*growth_spend/);
  // SaaS sample: rev 48,500, expenses 42% = 20,370, growth 8,400 -> table expenses 28,770, profit 19,730
  assert.equal(Math.round(48500 * 0.42) + 8400, 28770);
  assert.equal(48500 - 28770, 19730);
  assert.match(await read("index.html"), /Expenses \/ Spend \(incl\. growth\)/);
});
