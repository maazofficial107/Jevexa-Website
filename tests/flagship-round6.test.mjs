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

test("Round6 footer: one unified footer with support contacts on every public page", async () => {
  const pages = [
    "index.html", "pricing.html", "about.html", "blog.html", "contact.html",
    "checkout.html", "404.html", "terms.html", "privacy-policy.html",
    "blog/understanding-jevexa-credits.html",
    "blog/invoice-ocr-without-invented-totals.html"
  ];
  const footers = [];
  for (const page of pages) {
    const html = await read(page);
    const footer = html.match(/<footer[\s\S]*?<\/footer>/)?.[0] || "";
    assert.ok(footer.includes("support@jevexaai.com"), `${page} footer email`);
    assert.ok(footer.includes("@jevexaai"), `${page} footer social handle`);
    assert.ok(footer.includes('id="newsletterForm"'), `${page} footer newsletter`);
    assert.ok(footer.includes("Guest Tools (6)"), `${page} footer guest tools`);
    assert.ok(footer.includes("Account Tools (4)"), `${page} footer account tools`);
    footers.push(footer.replace(/\s+/g, " ").trim());
  }
  assert.equal(new Set(footers).size, 1, "all public footers identical");
});

test("Round6 a11y/SEO: skip links, blog structured data, r6 assets", async () => {
  for (const page of ["blog.html", "checkout.html", "blog/understanding-jevexa-credits.html"]) {
    const html = await read(page);
    assert.match(html, /class="skip-link" href="#main"/, `${page} skip link`);
    assert.match(html, /<main id="main"/, `${page} main landmark`);
  }
  const post = await read("blog/understanding-jevexa-credits.html");
  assert.match(post, /application\/ld\+json/);
  assert.match(post, /"@type": "Article"/);
  assert.match(post, /"@type": "BreadcrumbList"/);
  const index = await read("index.html");
  assert.match(index, /\?v=r183-20270102/);
  assert.doesNotMatch(index, /\?v=r5-20261210/);
  const styles = await read("styles.css");
  assert.match(styles, /--text-secondary:/);
});

test("Round6 worker: SSRF mapped IPv6 and docs.google.com.evil.com blocked", async () => {
  for (const url of [
    "http://[::ffff:127.0.0.1]/",
    "http://[fe81::1]/",
    "https://docs.google.com.evil.com/spreadsheets/d/abc/edit"
  ]) {
    const res = await worker.fetch(new Request("https://jevexaai.com/api/analytics/fetch-url", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.9" },
      body: JSON.stringify({ url })
    }), baseEnv);
    // evil-docs host is not a Google Sheet; it goes to the website path and
    // fails to fetch in unit env, but must never return sheet CSV content.
    const body = await res.json().catch(() => ({}));
    assert.notEqual(body.type, "sheet", `${url} must not be treated as Google Sheet`);
    if (url.includes("::")) assert.equal(res.status, 400, `${url} blocked`);
  }
});

test("Round6 worker: JSON content-type enforced, OPTIONS API-only, source blocked", async () => {
  let res = await worker.fetch(new Request("https://jevexaai.com/api/newsletter", {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: JSON.stringify({ email: "a@b.com" })
  }), baseEnv);
  assert.equal(res.status, 415);

  res = await worker.fetch(new Request("https://jevexaai.com/pricing", { method: "OPTIONS" }), {
    ...baseEnv,
    ASSETS: { fetch: async () => new Response("<html>ok</html>", { status: 200, headers: { "Content-Type": "text/html" } }) }
  });
  assert.notEqual(res.status, 204);

  for (const p of ["/_headers", "/README.md", "/.vscode/settings.json", "/%77orker.js"]) {
    res = await worker.fetch(new Request(`https://jevexaai.com${p}`), baseEnv);
    assert.equal(res.status, 404, `${p} blocked`);
  }
});

test("Round6 client fixes: OCR subtotal, analytics MoM, CSV guard, CRM stage", async () => {
  // r150 flagship parser: subtotal and total are distinct keyword
  // patterns (multilingual), so "Subtotal" can never be read as total.
  const ocr = await read("ocr.js");
  assert.ok(ocr.includes("subtotal: '(?:sub\\\\s*-?\\\\s*total|"));
  assert.ok(ocr.includes("OCR_TOTAL_KEYWORDS = '(?:grand\\\\s+total|"));
  assert.match(ocr, /ocrSummaryAmount\(lines, OCR_SUMMARY_KEYWORDS\.subtotal\)/);
  const workerSrc = await read("worker.js");
  assert.ok(workerSrc.includes("subtotal: '(?:sub\\\\s*-?\\\\s*total|"));
  assert.ok(workerSrc.includes("OCR_TOTAL_KEYWORDS = '(?:grand\\\\s+total|"));
  assert.match(workerSrc, /ocrSummaryAmount\(lines, OCR_SUMMARY_KEYWORDS\.subtotal\)/);
  const analytics = await read("analytics.js");
  assert.match(analytics, /let momGrowth = null;/);
  assert.doesNotMatch(analytics, /let momGrowth = 12/);
  const outreach = await read("outreach.js");
  assert.doesNotMatch(outreach, /stage: 'Contacted'/);
  // r150: Social calendar CSV (with its formula guard) lives in
  // social-copy.mjs; social.js consumes calendarCsvText.
  assert.match(await read("social.js"), /calendarCsvText\(/);
  for (const f of ["data-mgmt.js", "crm.js", "social-copy.mjs", "workflows.js", "team.js", "analytics.js"]) {
    const src = await read(f);
    assert.match(src, /\^\[=\+\\-@/, `${f} CSV formula guard`);
  }
  const crm = await read("crm.js");
  assert.match(crm, /parsed\.userId === userId/);
});
