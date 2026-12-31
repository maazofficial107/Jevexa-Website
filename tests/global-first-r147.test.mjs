import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const index = read("index.html");
const worker = read("worker.js");
const dataMgmt = read("data-mgmt.js");

function localCleaner() {
  const start = dataMgmt.indexOf("function parseDelimitedRecords");
  const end = dataMgmt.indexOf("\n    const state = {", start);
  assert.ok(start > -1 && end > start);
  return new Function(`${dataMgmt.slice(start, end)}; return cleanDatasetLocally;`)();
}

test("r147 data: international E.164 default, regional presets explicit", () => {
  const clean = localCleaner();
  const csv = [
    "Name,Email,Phone,Created_Date",
    "Uk,uk@example.com,07123456789,2026-12-05",
    "Intl,intl@example.com,+44 7123 456789,15/12/2026",
    "Us,us@example.com,(415) 555-8902,12/15/2026"
  ].join("\n");
  const intl = clean(csv, {}, "Email");
  // Trunk-0 without a preset is flagged, never silently assumed Pakistani.
  assert.equal(intl.records[0].Phone, "07123456789");
  assert.ok(intl.anomalies.some((a) => /phone region preset/.test(a.reason)));
  assert.equal(intl.records[1].Phone, "+447123456789");
  assert.equal(intl.records[2].Phone, "+14155558902");
  // ISO date default: ISO stays ISO, unambiguous slash dates become ISO.
  assert.equal(intl.records[0].Created_Date, "2026-12-05");
  assert.equal(intl.records[1].Created_Date, "2026-12-15");
  assert.equal(intl.records[2].Created_Date, "2026-12-15");

  const uk = clean(csv, { phoneRegion: "uk", dateFormat: "eu" }, "Email");
  assert.equal(uk.records[0].Phone, "+447123456789");
  assert.equal(uk.records[0].Created_Date, "05/12/2026");

  const pk = clean("Name,Email,Phone,Created_Date\nAli,ali@example.com,03001234567,01/12/2026",
    { phoneRegion: "pk", dateFormat: "eu" }, "Email");
  assert.equal(pk.records[0].Phone, "+923001234567"); // strict E.164, no spaces (r150)
  assert.equal(pk.records[0].Created_Date, "01/12/2026");

  const uaeAu = clean([
    "Name,Email,Phone,Created_Date",
    "Uae,uae@example.com,0501234567,2026-01-02",
    "Au,au@example.com,0412345678,2026-01-02"
  ].join("\n"), { phoneRegion: "uae" }, "Email");
  assert.equal(uaeAu.records[0].Phone, "+971501234567");
  const au = clean("Name,Email,Phone,Created_Date\nAu,au@example.com,0412345678,2026-01-02",
    { phoneRegion: "au", dateFormat: "us" }, "Email");
  assert.equal(au.records[0].Phone, "+61412345678");
  assert.equal(au.records[0].Created_Date, "01/02/2026");

  // Ambiguous slash date under ISO default is flagged, not guessed.
  const amb = clean("Name,Email,Phone,Created_Date\nA,a@example.com,+14155558902,11/04/2026", {}, "Email");
  assert.equal(amb.records[0].Created_Date, "11/04/2026");
  assert.ok(amb.anomalies.some((a) => /Ambiguous date/.test(a.reason)));
});

test("r147 before-strings eliminated outside legal/preset surfaces", () => {
  const surfaces = index + read("pricing.html") + read("blog.html") + worker;
  for (const before of [
    "Rs 6,499", "free delivery in Pakistan", "Rs 135,000", "Rs 750",
    "Eid delivery", "Pakistani spreadsheet", "Founder-led from Pakistan",
    "~PKR", "280 PKR", "50+ languages", "CSV Data Cleanup for Pakistan",
    "Format Phones (+92", "Shop in Yazman", "#PakistanShopping"
  ]) assert.ok(!surfaces.includes(before), `before-string remains: ${before}`);
  // After-state present.
  for (const after of [
    "Running shoes, $64, sizes 8–12, free nationwide shipping, 30-day size exchange",
    "Gross profit: $13,500", "Average order value: $75", "Q4 delivery deadline",
    "Transparent Credit Metering", "Built-In Guardrails",
    "No Auto-Send Without Review", "Guest-Open Live Demos",
    "Failed runs cost 0 credits", "Supports 8 languages including English, Spanish, Urdu and Arabic",
    'id="dataPhoneRegion"', 'id="dataDateFormat"', 'value="AED"'
  ]) assert.ok(index.includes(after), `after-string missing: ${after}`);
});

test("r147 footer one clean legal line with exact Rapid location on public pages", () => {
  const pages = ["index.html", "pricing.html", "checkout.html", "about.html", "contact.html",
    "terms.html", "privacy-policy.html", "refund-policy.html", "service-delivery-policy.html", "blog.html"];
  for (const f of pages) {
    const html = read(f);
    assert.match(html, /© <span id="year">2026<\/span> JEVEXA · Operated by <a href="\/about#founder"[^>]*><strong>Muhammad Maaz<\/strong><\/a> \(Sole Proprietorship\), Yazman, Punjab, Pakistan\./, f);
    assert.ok(!html.includes("Founded &amp; owned by"), f);
  }
});

test("r147 analytics/OCR currency allowlists include AED, worker threads currency", () => {
  assert.match(read("analytics.js"), /AED: \{ symbol:/);
  assert.match(read("analytics.js"), /currency: state\.activeCurrency/);
  assert.match(worker, /\["USD", "EUR", "GBP", "AED", "PKR", "INR"\]\.includes\(currencyRaw\)/);
  assert.match(read("analytics.js"), /INR: \{ symbol: '₹'/);
  assert.match(worker, /\["USD", "EUR", "GBP", "AED", "PKR", "AUD", "CAD"\]\.includes\(currencyRaw\)/);
  assert.match(worker, /deterministicAnalyticsReport\(parsed\.metrics, parsed\.businessType, parsed\.timeframe, parsed\.currency\)/);
});

test("r147 blog global titles, slugs preserved", () => {
  assert.match(read("blog/ai-automation-tools-small-businesses-pakistan.html"),
    /<title>AI Automation Tools for Small Businesses \| JEVEXA<\/title>/);
  assert.match(read("blog/pakistan-csv-data-cleanup-phone-dates.html"),
    /<title>CSV Cleanup: E\.164 Phone &amp; ISO Dates \| JEVEXA<\/title>|<title>CSV Cleanup: E\.164 Phone & ISO Dates \| JEVEXA<\/title>/);
  assert.match(read("sitemap.xml"), /ai-automation-tools-small-businesses-pakistan/);
  assert.match(read("sitemap.xml"), /pakistan-csv-data-cleanup-phone-dates/);
});
