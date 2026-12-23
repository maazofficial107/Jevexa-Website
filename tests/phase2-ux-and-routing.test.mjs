import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../worker.js";
import { cleanSocialPost, extractSocialCues } from "../social-copy.mjs";

const mockAssetsEnv = {
  ASSETS: {
    fetch: async req => {
      const p = new URL(req.url).pathname;
      if (p === "/index.html" || p === "/") {
        return new Response("<html><head><title>JEVEXA</title></head><body><h1>JEVEXA</h1><section id=\"features\"></section><section id=\"pricing\"></section></body></html>", {
          status: 200, headers: { "Content-Type": "text/html; charset=utf-8" }
        });
      }
      return new Response("Not found", { status: 404 });
    }
  }
};

test("Phase 2 Routing: /register, /tools/document-ocr, /tools/ai-chat redirect cleanly instead of 404", async () => {
  const reg = await worker.fetch(new Request("https://jevexaai.com/register"), mockAssetsEnv);
  assert.equal(reg.status, 301);
  assert.equal(new URL(reg.headers.get("Location")).pathname, "/signup");

  const docOcr = await worker.fetch(new Request("https://jevexaai.com/tools/document-ocr"), mockAssetsEnv);
  assert.equal(docOcr.status, 301);
  assert.equal(new URL(docOcr.headers.get("Location")).pathname, "/tools/ocr-extractor");

  const aiChat = await worker.fetch(new Request("https://jevexaai.com/tools/ai-chat"), mockAssetsEnv);
  assert.equal(aiChat.status, 301);
  assert.equal(new URL(aiChat.headers.get("Location")).pathname, "/tools/ai-chatbot");

  const contentGen = await worker.fetch(new Request("https://jevexaai.com/tools/content-generator"), mockAssetsEnv);
  assert.equal(contentGen.status, 200);
});

test("Phase 2 Support AI: accurate Lite plan answer and Boost Mini comparison", () => {
  const supportJs = readFileSync("support.js", "utf8");
  const workerJs = readFileSync("worker.js", "utf8");
  for (const src of [supportJs, workerJs]) {
    assert.match(src, /\$5\/mo/);
    assert.match(src, /\$48\/yr/);
    assert.match(src, /1,000 credits\/month/);
    assert.match(src, /Lite vs\. Boost Mini/);
  }
});

test("Phase 2 Social Media: strips leaked prompt instruction boilerplate cleanly", () => {
  const rawTopic = "Goal: promote our Friday bakery boxes.\nTone: warm and concise.\nWrite a short post about sourdough boxes in Lahore on Fridays.\nMake sure to keep it natural.\nOutput only the post text.";
  const cues = extractSocialCues(rawTopic);
  assert.doesNotMatch(cues.clean, /Goal:|Tone:|Make sure to|Output only/i);
  assert.match(cues.clean, /sourdough boxes in Lahore on Fridays/i);

  const cleaned = cleanSocialPost({
    post_body: "Goal: sell bread.\nFresh sourdough boxes delivered in Lahore on Fridays.\nOutput only plain text."
  }, rawTopic);
  assert.ok(cleaned);
  assert.doesNotMatch(cleaned.post_body, /Goal:|Output only/i);
  assert.match(cleaned.post_body, /Fresh sourdough boxes delivered in Lahore on Fridays/i);
});

test("Phase 2 Checkout: static HTML never hardcodes Pro / 3,500 credits and clarifies resets & Boost Mini vs Lite", () => {
  const checkout = readFileSync("checkout.html", "utf8");
  assert.doesNotMatch(checkout, /<h2 id="summaryPlanName"[^>]*>JEVEXA Pro Plan<\/h2>/);
  assert.doesNotMatch(checkout, /<strong id="summaryCredits">3,500 credits \/ month<\/strong>/);
  assert.doesNotMatch(checkout, /<option value="pro" selected>/);
  assert.match(checkout, /Boost Mini \(\$5 one-time\) vs\. Lite \(\$5\/mo\)/);
  assert.match(checkout, /including annual plans, which refresh monthly/);
});

test("Phase 2 Admin Health: hardcoded ONLINE/LIVE cards replaced with real /api/health probe", () => {
  const admin = readFileSync("admin.html", "utf8");
  assert.match(admin, /id="adminDbStatus">CHECKING/);
  assert.match(admin, /id="adminSiteStatus">CHECKING/);
  assert.match(admin, /async function loadPlatformHealth\(\)/);
  assert.match(admin, /fetch\('\/api\/health'/);
});

test("Phase 2 Content, Connectivity & Chat Layout: char warning, resend verify, verified offline probe, spacious CSS", () => {
  const indexHtml = readFileSync("index.html", "utf8");
  assert.match(indexHtml, /id="contentCharWarning"/);

  const contentJs = readFileSync("content.js", "utf8");
  assert.match(contentJs, /Pasted text exceeded 1,000 characters/);
  assert.match(contentJs, /Character limit reached/);

  const scriptJs = readFileSync("script.js", "utf8");
  assert.match(scriptJs, /Resend verification email/);
  assert.match(scriptJs, /shouldConfirmOffline/); // offline only when navigator offline AND probe fails (2026-12-23 false-offline fix)
  assert.match(scriptJs, /'\/register': '\/signup'/);
  assert.match(scriptJs, /'\/tools\/document-ocr': '\/tools\/ocr-extractor'/);
  assert.match(scriptJs, /'\/tools\/ai-chat': '\/tools\/ai-chatbot'/);

  const css = readFileSync("chat-flagship.css", "utf8");
  assert.match(css, /Spacious Responsive Breathing Room/);
  assert.match(css, /max\(5px,\s*env\(safe-area-inset-bottom\)\)/);
});
