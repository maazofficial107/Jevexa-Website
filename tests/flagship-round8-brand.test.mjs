import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFile(path.join(rootDir, rel), "utf8");

test("Round8 brand: Organization/WebSite JSON-LD uses canonical JEVEXA AI schema", async () => {
  const index = await read("index.html");
  const head = index.match(/<head>([\s\S]*?)<\/head>/i)[1];
  const headBlocks = [...head.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
  assert.equal(headBlocks.length, 1, "head must contain one canonical WebSite JSON-LD block");
  const headGraph = JSON.parse(headBlocks[0][1]);
  const headSite = (headGraph["@graph"] || [headGraph]).find((n) => n["@type"] === "WebSite");
  assert.equal(headSite.name, "JEVEXA AI");
  assert.deepEqual(headSite.alternateName, ["JEVEXA", "JEVEXAAI"]);
  assert.equal(headSite.url, "https://jevexaai.com/");
  const allBlocks = [...index.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
    .map((m) => JSON.parse(m[1]))
    .flatMap((j) => j["@graph"] || [j]);
  const siteNodes = allBlocks.filter((n) => n["@type"] === "WebSite");
  assert.equal(siteNodes.length, 1, "homepage must not contain duplicate WebSite JSON-LD blocks");
  const org = allBlocks.find((n) => n["@type"] === "Organization");
  assert.equal(org.name, "JEVEXA AI Automation Studio");
  assert.deepEqual(org.alternateName, ["JEVEXA", "Jevexa"]);
  assert.equal(org.url, "https://jevexaai.com/");
  assert.equal(org.email, "support@jevexaai.com");
  assert.equal(org.telephone, undefined);
  // sameAs lists the real @jevexaai profiles already linked in the footer.
  assert.deepEqual(org.sameAs, [
    "https://www.youtube.com/@JevexaAI",
    "https://www.facebook.com/jevexaai/",
    "https://www.instagram.com/jevexaai/",
    "https://www.tiktok.com/@jevexaai",
    "https://x.com/jevexaai"
  ]);
});

test("Round8 brand: og:site_name and application-name are JEVEXA on public pages", async () => {
  const blog = (await readdir(path.join(rootDir, "blog")))
    .filter((f) => f.endsWith(".html"))
    .map((f) => `blog/${f}`);
  const pages = [
    "index.html", "pricing.html", "about.html", "blog.html", "contact.html",
    "terms.html", "privacy-policy.html", "refund-policy.html", "security.html",
    "service-delivery-policy.html", "checkout.html", "404.html", ...blog,
  ];
  for (const page of pages) {
    const html = await read(page);
    assert.match(html, /<meta property="og:site_name" content="JEVEXA">/, page);
    assert.match(html, /<meta name="application-name" content="JEVEXA">/, page);
    assert.doesNotMatch(html, /og:site_name" content="JEVEXA AI Automation Studio"/, page);
  }
});

test("Round8 brand: IndexNow key file at root contains its key", async () => {
  const files = await readdir(rootDir);
  const keyFiles = files.filter((f) => /^[0-9a-f]{32}\.txt$/.test(f));
  assert.equal(keyFiles.length, 1, `expected one IndexNow key file, got ${keyFiles}`);
  const key = keyFiles[0].replace(/\.txt$/, "");
  const body = (await read(keyFiles[0])).trim();
  assert.equal(body, key);
  const ignore = await read(".assetsignore");
  assert.doesNotMatch(ignore, /^\*\.txt$/m, "key file must be served as a static asset");
});

test("Round8 keywords: homepage and tool titles/meta aligned, lengths ok", async () => {
  const index = await read("index.html");
  assert.match(index, /<title>JEVEXA \| AI Automation Tools &amp; Workflow Studio<\/title>/);
  assert.match(index, /<meta property="og:title" content="JEVEXA \| AI Automation Tools &amp; Workflow Studio">/);
  assert.match(index, /<meta name="twitter:title" content="JEVEXA \| AI Automation Tools &amp; Workflow Studio">/);
  assert.match(index, /Do the work of a team\.<br>/);
  assert.match(index, /<span class="gradient-text">Pay for one workspace\.<\/span>/);
  assert.doesNotMatch(index, /<title>[^<]*Small Business/);
  assert.match(index, /"FAQPage"/);
  const worker = await read("worker.js");
  const titles = [...worker.matchAll(/title: "([^"]*\| JEVEXA)"/g)].map((m) => m[1]);
  assert.ok(titles.length >= 10, `tool titles ${titles.length}`);
  for (const t of titles) assert.ok(t.length <= 60, `${t} (${t.length})`);
  for (const kw of ["AI Chatbot", "AI Content Generator", "Invoice OCR", "Caption Generator",
    "Business Analytics Dashboard", "AI Workflow Automation", "CSV Data Cleanup",
    "Mini CRM for Small Business", "AI Email Outreach"]) {
    assert.ok(titles.some((t) => t.includes(kw)), `missing keyword title ${kw}`);
  }
});

test("Round8 content: 2 new guides, blog index, sitemap 33 URLs / 11 posts", async () => {
  const guides = [
    "blog/ai-automation-tools-small-businesses-pakistan.html",
    "blog/ai-workflow-automation-practical-guide-small-teams.html",
  ];
  const blogIndex = await read("blog.html");
  const sitemap = await read("sitemap.xml");
  assert.equal((sitemap.match(/<loc>/g) || []).length, 33); // +/media-kit (2026-12-24)
  assert.equal((sitemap.match(/\/blog\//g) || []).length, 11);
  for (const g of guides) {
    const html = await read(g);
    const title = html.match(/<title>(.*?)<\/title>/s)[1].trim();
    assert.ok(title.length <= 60 && title.endsWith("| JEVEXA"), title);
    const desc = html.match(/<meta name="description" content="([^"]*)">/)[1];
    assert.ok(desc.length <= 155, `${g} desc ${desc.length}`);
    assert.match(html, /Muhammad Maaz/);
    assert.match(html, /"BreadcrumbList"/);
    assert.match(html, /"FAQPage"/);
    assert.match(html, /Frequently Asked Questions/);
    assert.match(html, /href="\/pricing"/);
    assert.match(html, /href="\/tools\//);
    assert.match(html, /og:site_name" content="JEVEXA"/);
    const slug = g.replace("blog/", "").replace(".html", "");
    assert.ok(blogIndex.includes(`/blog/${slug}`), `blog index links ${slug}`);
    assert.ok(sitemap.includes(`https://jevexaai.com/blog/${slug}`), `sitemap ${slug}`);
    const words = html.replace(/<[^>]+>/g, " ").split(/\s+/).filter(Boolean).length;
    assert.ok(words > 600, `${g} not thin (${words} words)`);
  }
});
