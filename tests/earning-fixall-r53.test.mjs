import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
const read = f => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const index = read("index.html"), pricing = read("pricing.html"), checkout = read("checkout.html");

test("r53 performance: render-blocking bundle (r148 loading-flash fix), fonts in head, webp logo", () => {
  const head = index.slice(0, index.indexOf("</head>"));
  assert.match(head, /rel="preconnect" href="https:\/\/fonts\.googleapis\.com"/);
  assert.match(head, /rel="preconnect" href="https:\/\/fonts\.gstatic\.com" crossorigin/);
  assert.ok(head.includes("fonts.googleapis.com/css2"));
  assert.equal((index.match(/fonts\.googleapis\.com\/css2/g) || []).length, 2, "font css only async+noscript in head");
  assert.match(head, /<link rel="preload" as="style" href="\/assets\/bundle\.min\.css\?v=r183-20270102" fetchpriority="high">/);
  assert.match(head, /<link rel="stylesheet" href="\/assets\/bundle\.min\.css\?v=r183-20270102">/);
  assert.doesNotMatch(head, /bundle\.min\.css[^>]*media="print"/);
  assert.match(head, /<link rel="stylesheet" href="\/assets\/icons\.min\.css\?v=r183-20270102" media="print" fetchpriority="low" onload="this\.media='all'">/);
  assert.match(index, /class="studio-logo" src="\/assets\/icon-512\.webp"/);
  assert.match(read("scripts/build-assets.mjs"), /ASSET_VERSION = "r183-20270102"/);
  const flagship = read("flagship.css");
  assert.match(flagship, /@media\(max-width:768px\)\{[^}]*backdrop-filter:blur\(4px\)/s);
  assert.match(flagship, /prefers-reduced-motion:reduce/);
});

test("r53 checkout: externalised and deferred, no parser-blocking scripts", () => {
  assert.ok(existsSync(new URL("../checkout.js", import.meta.url)));
  assert.match(checkout, /<script defer src="\/assets\/js\/checkout\.min\.js\?v=r183-20270102"><\/script>/);
  for (const m of checkout.matchAll(/<script([^>]*)>/g)) {
    if (/application\/ld\+json/.test(m[1])) continue;
    assert.match(m[1], /defer/, `checkout script not deferred: ${m[0]}`);
  }
  assert.match(read("scripts/build-assets.mjs"), /"checkout\.js"/);
});

test("r53 buy path: crawlable plan anchors, annual and Boost truth", () => {
  for (const html of [index, pricing]) {
    for (const [plan, price] of [["lite","$5"],["pro","$15"],["max","$29"],["ultra","$49"]]) {
      assert.match(html, new RegExp(`href="/checkout\\?plan=${plan}&amp;cycle=monthly"`), plan);
    }
    for (const s of ["$48/yr","$144/yr","$278/yr","$470/yr","not granted upfront",
      "750","2,000","5,500","Boost vs. Lite","100,000 counted Fast tokens","1,000,000 counted Fast tokens"])
      assert.ok(html.includes(s), s);
    assert.doesNotMatch(html, /Most Popular/);
    assert.match(html, /Featured plan/);
  }
  assert.match(pricing, /redirected to Polar, our Merchant of Record/);
  assert.match(checkout, /receipt may show Polar/);
  assert.match(pricing, /Lite: Reasoning up to Medium, Live Web Search locked/);
  assert.match(pricing, /Max 20 steps \/ 10,000 runs, Ultra 50 steps \/ 50,000 runs/);
});

test("r53 truth: source-grounded OCR, priced-items arithmetic guard", () => {
  assert.doesNotMatch(index, /Zero-Fabrication/);
  assert.match(index, /Source-Grounded Document OCR/);
  for (const f of ["ocr.js","worker.js"]) {
    const src = read(f);
    assert.match(src, /allItemsPriced/, f);
    assert.match(src, /expectedTotal > 0 \? 'ok'|expectedTotal > 0 \? "ok"/, f);
  }
});

test("r53 workflow client cap follows actual plan, not hardcoded 10", () => {
  const wf = read("workflows.js");
  assert.doesNotMatch(wf, /isRunning: false,\s*maxSteps: 10,/);
  assert.match(wf, /max: \{ maxSteps: 20, monthlyRuns: 10000 \}/);
  assert.match(wf, /ultra: \{ maxSteps: 50, monthlyRuns: 50000 \}/);
  assert.match(wf, /jevexa_persisted_plan/);
  assert.match(wf, /refreshWorkflowCaps\(\)/);
});

test("r53 signup/contact/seo/legal", () => {
  assert.match(index, /id="signupBenefitStrip"[^>]*>.*No card required.*100 free welcome credits/s);
  const contact = read("contact.html");
  assert.match(contact, /contact-static-strip.*support@jevexaai\.com.*Yazman, Punjab, Pakistan/s);
  const graphs = [...index.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)]
    .map(m => JSON.parse(m[1]));
  assert.equal(graphs.length, 1, "single @graph on homepage");
  const types = graphs[0]["@graph"].map(n => n["@type"]);
  for (const t of ["Organization","WebSite","WebPage","FAQPage","SoftwareApplication"]) assert.ok(types.includes(t), t);
  const contactGraph = JSON.parse(contact.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)[1]);
  const org = contactGraph["@graph"].find(n => n["@type"] === "Organization");
  assert.equal(org.email, "support@jevexaai.com");
  assert.equal(org.address.addressLocality, "Yazman");
  assert.match(read("security.html"), /Last Updated: January 2, 2027/);
  const sitemap = read("sitemap.xml");
  for (const u of ["security"])
    assert.match(sitemap, new RegExp(`jevexaai\\.com/${u}</loc>\\s*<lastmod>2027-01-02`));
  assert.match(sitemap, /jevexaai\.com\/about<\/loc>\s*<lastmod>2027-01-02/);
  assert.match(sitemap, /jevexaai\.com\/contact<\/loc>\s*<lastmod>2027-01-02/);
  assert.match(read("support.js"), /visualViewport\.addEventListener\('resize', syncSupportViewport/);
  assert.match(sitemap, /jevexaai\.com\/about<\/loc>\s*<lastmod>2027-01-02/);
  assert.match(read("support.js"), /--support-vvh/);
});
