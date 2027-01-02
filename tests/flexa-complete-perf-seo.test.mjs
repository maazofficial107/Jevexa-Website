import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const PAGES = [
  "ai-tools-for-freelancers",
  "ai-tools-for-online-sellers",
  "ai-tools-for-students",
];
const PRICES = [
  "Lite — $5/month:</strong> 1,000 credits",
  "Pro — $15/month:</strong> 3,500 credits",
  "Max — $29/month:</strong> 7,500 credits",
  "Ultra — $49/month:</strong> 15,000 credits",
  "100 one-time welcome credits",
];

for (const slug of PAGES) {
  test(`use-case page ${slug}: exists, schema valid, prices exact, no fake proof`, () => {
    assert.ok(existsSync(new URL(`../blog/${slug}.html`, import.meta.url)), "page file exists");
    const html = read(`blog/${slug}.html`);
    assert.match(html, new RegExp(`<link rel="canonical" href="https://jevexaai\\.com/blog/${slug}">`));
    assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, "exactly one h1");
    assert.match(html, /Muhammad Maaz, Owner &amp; Founder of JEVEXA AI/);
    assert.doesNotMatch(html, /founder-photo/, "founder photo never visible on website");
    for (const p of PRICES) assert.ok(html.includes(p), `exact price/credits: ${p}`);
    assert.match(html, /Six tools/);
    assert.match(html, /require a free account/);
    assert.doesNotMatch(html, /aggregateRating|ratingValue|reviewCount/);
    assert.doesNotMatch(html, /\b\d{1,3}(,\d{3})*\+?\s+(happy\s+)?(customers|users|reviews)\b/i);
    const ld = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)];
    assert.ok(ld.length >= 1, "JSON-LD present");
    const graph = JSON.parse(ld[0][1])["@graph"];
    const types = graph.map((n) => n["@type"]);
    for (const t of ["WebSite", "Article", "BreadcrumbList", "FAQPage"]) assert.ok(types.includes(t), `schema ${t}`);
    const article = graph.find((n) => n["@type"] === "Article");
    assert.equal(article.author.name, "Muhammad Maaz");
    assert.equal(article.url, `https://jevexaai.com/blog/${slug}`);
    assert.ok(!JSON.stringify(graph).includes("aggregateRating"));
  });
}

test("sitemap + llms + internal links include use-case pages", () => {
  const sitemap = read("sitemap.xml");
  const llms = read("llms.txt");
  const blog = read("blog.html");
  const index = read("index.html");
  for (const slug of PAGES) {
    assert.ok(sitemap.includes(`<loc>https://jevexaai.com/blog/${slug}</loc>`), `sitemap ${slug}`);
    assert.ok(llms.includes(`https://jevexaai.com/blog/${slug}`), `llms ${slug}`);
    assert.ok(blog.includes(`href="/blog/${slug}"`), `blog.html links ${slug}`);
    assert.ok(index.includes(`href="/blog/${slug}"`), `homepage links ${slug}`);
  }
});

test("homepage perf hints + brand invariants unchanged", () => {
  const index = read("index.html");
  assert.equal((index.match(/ONE WORKSPACE/g) || []).length, 1, "brand line once");
  assert.match(index, /<img[^>]*src="\/assets\/logo\.svg"[^>]*width="38" height="38" decoding="async"/);
  assert.match(index, /class="studio-logo"[^>]*sizes="40px" width="40" height="40"[^>]*loading="lazy"/);
  for (const m of index.matchAll(/<img[^>]*>/g)) {
    assert.match(m[0], /width="\d+"/, `img width: ${m[0].slice(0, 80)}`);
    assert.match(m[0], /height="\d+"/, `img height: ${m[0].slice(0, 80)}`);
  }
  assert.match(index, /<video[^>]*preload="none"[^>]*width="540" height="960"/);
});

test("reduced-motion safety net present in flagship-anim.css", () => {
  const css = read("flagship-anim.css");
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)\{\s*\*,\*::before,\*::after\{animation-duration:\.01ms!important/);
});
