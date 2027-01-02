import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import worker from "../worker.js";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFile(path.join(rootDir, rel), "utf8");

// Slice the self-contained OCR core out of both ocr.js (browser) and
// worker.js (server) and run identical fixtures against both, so the
// client and server parsers can never silently drift apart again.
async function loadParsers() {
  const ocrJs = await read("ocr.js");
  const workerJs = await read("worker.js");
  const clientCtx = { SAMPLE_DOCS: {}, SAMPLE_PARSED: {}, console };
  vm.createContext(clientCtx);
  vm.runInContext(
    ocrJs.slice(ocrJs.indexOf("function parseDelimitedRow"), ocrJs.indexOf("async function getSession"))
      + "\nthis.__parse = deterministicClientOcr; this.__sanitize = sanitizeOcrLlmResult;"
      + "\nthis.__exportBlock = getOcrExportBlockReason; this.__currency = ocrCurrencyChangeDecision;"
      + "\nthis.__summary = buildOcrSummaryText; this.__csvCell = csvOcrCell;"
      + "\nthis.__intentKey = ocrIntentKey; this.__requestId = getOrCreateOcrRequestId;"
      + "\nthis.__limitWarning = ocrTextLimitWarning; this.__amount = parseOcrAmount;",
    clientCtx
  );
  const serverCtx = { console };
  vm.createContext(serverCtx);
  vm.runInContext(
    workerJs.slice(workerJs.indexOf("function parseDelimitedRow"), workerJs.indexOf("async function handleOcrExtract"))
      + "\nthis.__parse = deterministicOcrExtract; this.__sanitize = sanitizeOcrLlmResult;",
    serverCtx
  );
  return { client: clientCtx, server: serverCtx, ocrJs, workerJs };
}

const FIXTURES = [
  ["labelled invoice (historical 900+800=1700)",
    "Invoice\n1. Blue Notebook - Qty: 1 - Unit Price: Rs 900 - Total: Rs 900\n2. Red Pen Pack - Qty: 1 - Unit Price: Rs 800 - Total: Rs 800\nGrand Total Rs 1,700", "PKR",
    (o) => { assert.deepEqual([...o.line_items.map(i => i.total)], [900, 800]); assert.equal(o.total_amount, 1700); assert.equal(o.arithmetic_status, "ok"); }],
  ["discount is a summary field, never a +line item",
    "Shop\nItem A Rs 1000\nSubtotal: Rs 1000\nDiscount: Rs 100\nGrand Total: Rs 900", "PKR",
    (o) => { assert.equal(o.line_items.length, 1); assert.equal(o.discount, 100); assert.equal(o.total_amount, 900); assert.equal(o.arithmetic_status, "ok"); }],
  ["shipping + tax + customer + due date",
    "Shop\nCustomer: Ali Raza\nItem A Rs 1000\nSubtotal: Rs 1000\nTax: Rs 50\nShipping: Rs 200\nGrand Total: Rs 1250\nDue Date: 2027-01-15", "PKR",
    (o) => { assert.equal(o.customer_name, "Ali Raza"); assert.equal(o.shipping, 200); assert.equal(o.tax_amount, 50); assert.equal(o.due_date, "2027-01-15"); assert.equal(o.arithmetic_status, "ok"); }],
  ["amount paid / balance due, partial status",
    "Shop\nItem A Rs 1000\nGrand Total: Rs 1000\nAmount Paid: Rs 400\nBalance Due: Rs 600", "PKR",
    (o) => { assert.equal(o.amount_paid, 400); assert.equal(o.balance_due, 600); assert.equal(o.payment_status, "Partially Paid"); assert.equal(o.arithmetic_status, "ok"); }],
  ["column-table invoice",
    "Acme Traders\nDescription Qty Unit Price Total\nBlue Notebook 2 450.00 900.00\nRed Pen 1 800.00 800.00\nGrand Total 1700.00", "USD",
    (o) => { assert.equal(o.vendor_name, "Acme Traders"); assert.deepEqual([...o.line_items.map(i => [i.quantity, i.unit_price, i.total])], [[2, 450, 900], [1, 800, 800]]); assert.equal(o.total_amount, 1700); assert.equal(o.arithmetic_status, "ok"); }],
  ["European numbers 1.234,56",
    "Beratung GmbH\nBeratung 1.234,56 €\nGrand Total: 1.234,56 €", "EUR",
    (o) => { assert.equal(o.line_items[0].total, 1234.56); assert.equal(o.total_amount, 1234.56); assert.equal(o.currency, "EUR"); assert.equal(o.arithmetic_status, "ok"); }],
  ["Roman Urdu rupay lines",
    "Aata 900 rupay\nCheeni 800 rupay\nTotal 1700 rupay", "PKR",
    (o) => { assert.deepEqual([...o.line_items.map(i => i.total)], [900, 800]); assert.equal(o.total_amount, 1700); assert.equal(o.currency, "PKR"); assert.equal(o.arithmetic_status, "ok"); }],
  ["Urdu script + kul raqam",
    "رسید\nآٹا 900 روپے\nچینی 800 روپے\nکل رقم: 1700 روپے", "PKR",
    (o) => { assert.deepEqual([...o.line_items.map(i => i.total)], [900, 800]); assert.equal(o.total_amount, 1700); assert.equal(o.arithmetic_status, "ok"); }],
  ["Arabic-Indic digits + Arabic total keyword",
    "فاتورة\nقلم ٩٠٠ ريال\nدفتر ٨٠٠ ريال\nالإجمالي: ١٧٠٠ ريال", "SAR",
    (o) => { assert.deepEqual([...o.line_items.map(i => i.total)], [900, 800]); assert.equal(o.total_amount, 1700); assert.equal(o.currency, "SAR"); assert.equal(o.arithmetic_status, "ok"); }],
  ["Urdu (Eastern Arabic) digits",
    "آٹا ۹۰۰ روپے\nچینی ۸۰۰ روپے\nکل رقم: ۱۷۰۰ روپے", "PKR",
    (o) => { assert.equal(o.total_amount, 1700); assert.equal(o.arithmetic_status, "ok"); }],
  ["CSV with discount row (server parity, M-8)",
    "Description,Qty,Unit Price,Total\nNotebook,2,450,900\nDiscount,,,100\nGrand Total,,,800", "USD",
    (o) => { assert.equal(o.line_items.length, 1); assert.equal(o.discount, 100); assert.equal(o.total_amount, 800); assert.equal(o.arithmetic_status, "ok"); }],
  ["JSON with customer, missing qty stays null (no invented 1)",
    JSON.stringify({ vendor_name: "Acme", customer_name: "Ali", line_items: [{ description: "Pen", total: 500 }], total_amount: 500 }), "USD",
    (o) => { assert.equal(o.customer_name, "Ali"); assert.equal(o.line_items[0].quantity, null); assert.equal(o.total_amount, 500); }],
  ["plain amount line qty/unit stay null (no fabrication)",
    "Shop\nItem A Rs 900\nGrand Total Rs 900", "PKR",
    (o) => { assert.equal(o.line_items[0].quantity, null); assert.equal(o.line_items[0].unit_price, null); assert.equal(o.line_items[0].total, 900); }],
  ["mismatch stays mismatch",
    "Shop\nInvoice INV-78\nItem A Rs 900\nItem B Rs 800\nGrand Total Rs 2,000", "PKR",
    (o) => { assert.equal(o.total_amount, 2000); assert.equal(o.arithmetic_status, "mismatch"); }],
  ["raw_text preserved verbatim",
    "Shop\nItem A Rs 900\nGrand Total Rs 900", "PKR",
    (o) => { assert.equal(o.raw_text, "Shop\nItem A Rs 900\nGrand Total Rs 900"); }]
];

test("r150 OCR parser parity: identical fixtures pass on client and server", async () => {
  const { client, server } = await loadParsers();
  for (const [name, text, currency, check] of FIXTURES) {
    check(client.__parse(text, "auto", currency));
    check(server.__parse(text, "auto", currency));
    void name;
  }
});

test("r150 OCR amount parsing locales", async () => {
  const { client } = await loadParsers();
  assert.equal(client.__amount("1,234.56"), 1234.56);
  assert.equal(client.__amount("1.234,56"), 1234.56);
  assert.equal(client.__amount("1.234"), 1234);
  assert.equal(client.__amount("1234,56"), 1234.56);
  assert.equal(client.__amount("Rs 1,700"), 1700);
  assert.equal(client.__amount("٩٠٠"), 900);
});

test("r150 OCR sanitize: parser overrides AI only when arithmetic verifies", async () => {
  const { client, server } = await loadParsers();
  const exact = FIXTURES[0][1];
  for (const ctx of [client, server]) {
    // Parser verifies -> deterministic amounts win over wrong AI total.
    const overridden = ctx.__sanitize(
      { vendor_name: "Acme Traders", line_items: [], total_amount: 900, currency: "PKR" }, exact, "PKR");
    assert.equal(overridden.total_amount, 1700);
    assert.deepEqual([...overridden.line_items.map(i => i.total)], [900, 800]);
    // Parser arithmetic does NOT verify -> correct AI amounts stand.
    const mismatchText = "Shop\nItem A Rs 900\nItem B Rs 800\nGrand Total Rs 2,000";
    const kept = ctx.__sanitize({
      vendor_name: "Shop", currency: "PKR", total_amount: 1700, raw_text: "RAW TEXT",
      line_items: [
        { description: "A", quantity: 1, unit_price: 900, total: 900 },
        { description: "B", quantity: 1, unit_price: 800, total: 800 }
      ]
    }, mismatchText, "PKR");
    assert.equal(kept.total_amount, 1700, "AI total not overridden by unverified parser");
    assert.equal(kept.raw_text, "RAW TEXT", "raw_text passes through sanitizer");
    // Missing qty/description are never invented.
    const sparse = ctx.__sanitize(
      { vendor_name: "Acme", currency: "USD", total_amount: 500, line_items: [{ total: 500 }] }, "", "USD");
    assert.equal(sparse.line_items[0].quantity, null);
    assert.equal(sparse.line_items[0].description, null);
  }
});

test("r150 OCR sample/stale export block + currency no-relabel (unit)", async () => {
  const { client } = await loadParsers();
  assert.equal(client.__exportBlock(null, {}), "no-result");
  assert.equal(client.__exportBlock({ is_sample: true }, {}), "sample");
  assert.equal(client.__exportBlock({ is_sample: false }, { isStale: true }), "stale");
  assert.equal(client.__exportBlock({ is_sample: false }, { isStale: false }), null);
  const result = { currency: "USD", total_amount: 450 };
  const blocked = client.__currency(result, "PKR", { isStale: false });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.keepCurrency, "USD");
  assert.equal(client.__currency(result, "USD", {}).allowed, true);
  assert.equal(client.__currency(result, "PKR", { isStale: true }).allowed, true, "stale result: selector applies to next extraction");
  assert.equal(client.__currency(null, "PKR", {}).allowed, true);
});

test("r150 OCR summary includes line items; CSV cells formula-guarded", async () => {
  const { client } = await loadParsers();
  const summary = client.__summary({
    vendor_name: "Shop", customer_name: "Ali", invoice_number: "INV-1", date: "2026-12-31",
    due_date: "2027-01-15", currency: "PKR",
    line_items: [{ description: "Notebook", quantity: 2, unit_price: 450, total: 900 }],
    subtotal: 900, tax_amount: null, discount: 100, shipping: null,
    total_amount: 800, amount_paid: null, balance_due: null, payment_status: "Pending"
  }, "PKR ");
  assert.match(summary, /Customer: Ali/);
  assert.match(summary, /- Notebook × 2 @ PKR 450\.00 = PKR 900\.00/);
  assert.match(summary, /Discount: PKR 100\.00/);
  assert.equal(client.__csvCell("=2+5"), "\"'=2+5\"");
  assert.equal(client.__csvCell("@SUM(A1)"), "\"'@SUM(A1)\"");
  assert.equal(client.__csvCell('a"b'), '"a""b"');
  assert.equal(client.__csvCell(900), "900");
  assert.equal(client.__csvCell(null), '""');
});

test("r150 OCR idempotent requestId reuse + truncation warning (unit)", async () => {
  const { client } = await loadParsers();
  const keyA = client.__intentKey(["receipt.png", 1234, "", "auto", "USD"]);
  const keyB = client.__intentKey(["other.png", 1234, "", "auto", "USD"]);
  let counter = 0;
  const generate = () => `req-${++counter}`;
  const first = client.__requestId(keyA, null, generate);
  const retry = client.__requestId(keyA, first, generate);
  assert.equal(retry.requestId, first.requestId, "retry reuses the same request ID");
  assert.equal(retry.reused, true);
  const changed = client.__requestId(keyB, first, generate);
  assert.notEqual(changed.requestId, first.requestId, "new intent gets a new request ID");
  assert.equal(client.__limitWarning("x".repeat(50000)), null);
  assert.match(client.__limitWarning("x".repeat(50001)), /over the 50,000 character limit/);
});

const baseEnv = {
  SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
  JEVEXA_ENVIRONMENT: "production"
};

function mockSupabase({ plan = "free", onRpc = null } = {}) {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input);
    calls.push(url.pathname);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: "11111111-1111-4111-8111-111111111111", email: "qa@jevexaai.com" });
    if (url.pathname === "/rest/v1/user_credits") return Response.json([{ plan, balance: 100 }]);
    if (url.pathname.startsWith("/rest/v1/rpc/")) {
      if (onRpc) return onRpc(url.pathname, options);
      return Response.json({ ok: true, status: "reserved", reserved_credits: 10, balance: 99 });
    }
    return Response.json([]);
  };
  return { calls, restore: () => { globalThis.fetch = originalFetch; } };
}

test("r150 OCR API: signed-in text extraction is local-first, 0 credits, no quota/reserve", async () => {
  const mock = mockSupabase();
  try {
    const res = await worker.fetch(new Request("https://jevexaai.com/api/ocr/extract", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer test", "CF-Connecting-IP": "198.51.100.150" },
      body: JSON.stringify({
        requestId: "11111111-1111-4111-8111-000000001501",
        documentText: "Shop\nCustomer: Ali Raza\nItem A Rs 1000\nSubtotal: Rs 1000\nDiscount: Rs 100\nGrand Total: Rs 900",
        documentType: "auto", currency: "PKR"
      })
    }), baseEnv);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.charged_credits, 0);
    assert.equal(body.local_extraction, true);
    assert.equal(body.data.customer_name, "Ali Raza");
    assert.equal(body.data.discount, 100);
    assert.equal(body.data.total_amount, 900);
    assert.ok(!mock.calls.some(p => p.includes("jevexa_credit_reserve")), "no credit reservation for text");
    assert.ok(!mock.calls.some(p => p.includes("feature_quota") || p.includes("quota_claim")), "no daily quota claim for text");
  } finally { mock.restore(); }
});

test("r150 OCR API: invalid file rejected even when text present; oversized text rejected, not cut", async () => {
  const mock = mockSupabase();
  try {
    const badFile = await worker.fetch(new Request("https://jevexaai.com/api/ocr/extract", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer test", "CF-Connecting-IP": "198.51.100.151" },
      body: JSON.stringify({
        requestId: "11111111-1111-4111-8111-000000001502",
        documentText: "Shop\nItem A Rs 900\nGrand Total Rs 900",
        fileData: "data:image/heic;base64,AAAA",
        fileName: "photo.heic"
      })
    }), baseEnv);
    assert.equal(badFile.status, 400);
    assert.match((await badFile.json()).error, /Unsupported or invalid file/);

    const longText = await worker.fetch(new Request("https://jevexaai.com/api/ocr/extract", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer test", "CF-Connecting-IP": "198.51.100.152" },
      body: JSON.stringify({
        requestId: "11111111-1111-4111-8111-000000001503",
        documentText: "x".repeat(50001)
      })
    }), baseEnv);
    assert.equal(longText.status, 400);
    assert.match((await longText.json()).error, /50,000 character limit/);
  } finally { mock.restore(); }
});

test("r150 OCR code-level guards: attach-only, confirm, settlement honesty, quota release, plan models", async () => {
  const { ocrJs, workerJs } = await loadParsers();
  const index = await read("index.html");
  const styles = await read("styles.css");

  // Attach-only: file handlers never call extractDocument.
  const fileSection = ocrJs.slice(ocrJs.indexOf("function handleOcrFiles"), ocrJs.indexOf("let initialized"));
  assert.doesNotMatch(fileSection, /extractDocument\(\)/, "upload must not auto-extract");
  assert.match(ocrJs, /Confirm Vision extraction/, "explicit confirm step");
  assert.match(ocrJs, /est\. ~\{low\}–\{high\} credits/, "cost estimate before extraction");
  assert.match(ocrJs, /Settlement unconfirmed/, "honest unconfirmed settlement state");
  assert.doesNotMatch(ocrJs, /Local fallback engine/, "no false 0-credit fallback claim");
  assert.match(ocrJs, /getOrCreateOcrRequestId\(intentKey, state\.pendingIntent/, "stable request ID per intent");
  assert.match(ocrJs, /HEIC\/HEIF photos are not supported/, "HEIC clear message");
  assert.match(ocrJs, /extra files were not added/, "multi-file disclosure");
  assert.match(ocrJs, /ArrowRight/, "tab arrow-key support");
  assert.match(index, /id="ocrDropzone" role="button" tabindex="0"/, "dropzone keyboard focusable");
  assert.match(index, /<th scope="col">Description<\/th>/, "th scope");
  assert.match(index, /image\/gif/, "GIF in accept list");
  assert.match(index, /stored in your account files/, "storage disclosure");
  assert.match(index, /Vision OCR daily limits: Free 3, Lite 25, Pro 100, Max 300, Ultra 1,000/, "daily limits disclosed");
  assert.match(styles, /#ocrWorkspace \* \{\s*visibility: visible;/, "print shows OCR result");

  // Server: raw_text schema, documentType allowlist, quota release paths,
  // plan-tier models with unchanged billing tier.
  assert.match(workerJs, /"raw_text": "string \(the complete document text/, "raw_text in LLM schema");
  assert.match(workerJs, /\["auto", "invoice", "receipt", "contract", "expense"\]\.includes\(documentTypeRaw\)/, "documentType allowlist");
  assert.match(workerJs, /Deterministic fallback is a local parse: no daily quota may burn\./, "quota release on AI-down fallback");
  assert.match(workerJs, /if \(!unconfirmed\) await releaseFeatureQuotaClaim\(cfg, user\.id, ocrQuota\);/, "quota release on settlement error");
  assert.match(workerJs, /getGeminiModelsForTier\(ocrModelTier, env\)/, "plan-appropriate Gemini models");
  assert.match(workerJs, /DEFAULT_OPENROUTER_MODELS\[ocrModelTier\]/, "plan-appropriate OpenRouter model");
  assert.match(workerJs, /const usage = calculateUsageCredits\(\{\s*tier: "lite",/, "billing multiplier unchanged");
  assert.match(workerJs, /const estimatedTokens = \(inlineFilePart \? 2200 : estimateTokens\(documentText\)\) \+ 1600;/, "lowered reserve hold");
});

test("r150 OCR i18n parity: new OCR strings present in all 7 dictionaries", async () => {
  const dicts = ["i18n-roman-urdu.js", "i18n-urdu.js", "i18n-hindi.js", "i18n-es.js", "i18n-fr.js", "i18n-de.js", "i18n-ar.js"];
  const required = [
    "Extract Structured Data — 0 credits (local)",
    "Settlement unconfirmed — the extraction may still complete and charge credits. Check your balance before retrying; Retry reuses the same request and will not double-charge.",
    "This is sample data — copy/export is disabled. Paste your own text or attach a file and extract first.",
    "Customer", "Use file", "Use text"
  ];
  const counts = [];
  for (const dict of dicts) {
    const src = await read(dict);
    for (const key of required) {
      assert.ok(src.includes(JSON.stringify(key) + ":"), `${dict} missing ${key.slice(0, 40)}`);
    }
    // Unique keys: duplicate key lines re-declared by later round
    // blocks must not inflate the parity count.
    const keys = [...src.matchAll(/^\s*"((?:[^"\\]|\\.)*)"\s*:/gm)].map((m) => m[1]);
    counts.push(new Set(keys).size);
  }
  assert.ok(counts.every(c => c === counts[0]), `dictionary parity counts: ${counts.join(",")}`);
  assert.equal(counts[0], 1950, `dictionary parity counts: ${counts.join(",")}`);
});
