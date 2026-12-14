import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import worker from "../worker.js";
import { SITE_URL, TOOLS_TRUTH } from "../studio-truth.mjs";

const dist = new URL("../dist/", import.meta.url);
const assets = {
  async fetch(request) {
    const path = new URL(request.url).pathname.slice(1) || "index.html";
    assert.match(path, /^[a-z0-9./-]+$/i);
    assert.ok(!path.includes(".."));
    const mime = path.endsWith(".xml") ? "application/xml" : path.endsWith(".txt") ? "text/plain" : "text/html";
    try {
      return new Response(await readFile(new URL(path, dist), "utf8"), { headers: { "Content-Type": mime } });
    } catch (err) {
      if (err && err.code === "ENOENT") return new Response("Not Found", { status: 404 });
      throw err;
    }
  }
};

async function page(path) {
  const response = await worker.fetch(new Request(SITE_URL + path), { ASSETS: assets });
  assert.equal(response.status, 200, path);
  return { html: await response.text(), headers: response.headers };
}

function graph(html) {
  return Array.from(html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g), match => {
    const schema = JSON.parse(match[1]);
    assert.equal(schema["@context"], "https://schema.org");
    return schema["@graph"] || [schema];
  }).flat();
}

test("packaged sitemap covers every public route with one indexable canonical and matching structured data", async () => {
  const robots = (await page("/robots.txt")).html;
  assert.ok(robots.includes("Sitemap: " + SITE_URL + "/sitemap.xml"));
  const xml = (await page("/sitemap.xml")).html;
  const routes = Array.from(xml.matchAll(/<loc>([^<]+)<\/loc>/g), m => m[1]);
  const guides = (await readdir(new URL("blog/", dist))).filter(name => name.endsWith(".html"));
  const paths = ["/", "/pricing", "/about", "/security", "/contact", "/privacy-policy", "/terms", "/refund-policy",
    "/service-delivery-policy", "/blog", ...guides.map(name => "/blog/" + name.slice(0, -5)), ...TOOLS_TRUTH.map(t => t.route)];
  assert.deepEqual(routes.sort(), paths.map(path => SITE_URL + path).sort());
  const titles = new Set();
  const descriptions = new Set();
  for (const path of paths) {
    const { html, headers } = await page(path);
    const canonical = SITE_URL + path;
    assert.deepEqual(Array.from(html.matchAll(/<link rel="canonical" href="([^"]+)"/g), m => m[1]), [canonical], path);
    assert.ok(html.includes('property="og:url" content="' + canonical + '"'), path);
    assert.doesNotMatch(headers.get("x-robots-tag") || "", /noindex/i, path);
    assert.doesNotMatch(html, /name="robots" content="[^"]*noindex/i, path);
    assert.equal((html.match(/<h1\b/gi) || []).length, 1, path);
    const title = html.match(/<title>([^<]+)<\/title>/)?.[1];
    const description = html.match(/name="description" content="([^"]+)"/)?.[1];
    assert.ok(title && !titles.has(title), path);
    assert.ok(description && !descriptions.has(description), path);
    titles.add(title);
    descriptions.add(description);
    const nodes = graph(html);
    const byType = type => nodes.find(node => node["@type"] === type);
    if (path === "/") {
      assert.equal(byType("WebSite").name, "JEVEXA");
      assert.ok(byType("WebSite").alternateName.includes("JEVEXA AI"));
      assert.equal(byType("SoftwareApplication").publisher["@id"], byType("Organization")["@id"]);
      continue;
    }
    assert.equal(byType("BreadcrumbList").itemListElement.at(-1).item, canonical, path);
    if (path.startsWith("/tools/")) {
      assert.equal(byType("FAQPage"), undefined, path);
      assert.equal(byType("WebPage").url, canonical, path);
    }
    if (path.startsWith("/blog/")) {
      const article = byType("Article");
      assert.equal(article.mainEntityOfPage, canonical, path);
      assert.equal(article.publisher["@id"], SITE_URL + "/#organization");
      assert.equal(article.publisher.logo, SITE_URL + "/assets/icon-512.png");
    }
  }
});

test("account pages stay out of search and do not inherit the homepage schema", async () => {
  for (const path of ["/login", "/signup", "/forgot-password", "/reset-password"]) {
    const { html } = await page(path);
    assert.match(html, /name="robots" content="noindex/);
    assert.deepEqual(graph(html), []);
  }
});

test("Phase 1 SEO: duplicate URLs return single-hop 301 redirects preserving queries and canonical URLs remain 200", async () => {
  const redirectCases = [
    ["/tools", "/tools/ai-chatbot"],
    ["/tools/", "/tools/ai-chatbot"],
    ["/tools/chatbot", "/tools/ai-chatbot"],
    ["/tools/content", "/tools/content-generator"],
    ["/tools/ocr", "/tools/ocr-extractor"],
    ["/tools/social", "/tools/social-media-assistant"],
    ["/tools/analytics", "/tools/business-analytics"],
    ["/tools/admin", "/tools/team-admin"],
    ["/tools/team", "/tools/team-admin"],
    ["/tools/workflows", "/tools/workflow-automation"],
    ["/tools/data", "/tools/data-management"],
    ["/tools/crm", "/tools/mini-crm"],
    ["/tools/outreach", "/tools/outreach-generator"],
    ["/tools/email-outreach", "/tools/outreach-generator"],
    ["/about-us", "/about"],
    ["/about-us/", "/about"],
    ["/contact-us", "/contact"],
    ["/contact-us/", "/contact"],
    ["/privacy", "/privacy-policy"],
    ["/privacy/", "/privacy-policy"],
    ["/terms-of-service", "/terms"],
    ["/terms-of-service/", "/terms"],
    ["/refund", "/refund-policy"],
    ["/refund/", "/refund-policy"],
    ["/service-delivery", "/service-delivery-policy"],
    ["/service-delivery/", "/service-delivery-policy"],
    ["/shipping-policy", "/service-delivery-policy"],
    ["/shipping-policy/", "/service-delivery-policy"],
    ["/index", "/"],
    ["/index/", "/"],
    ["/index.html", "/"],
    ["/pricing.html", "/pricing"],
    ["/about.html", "/about"],
    ["/contact.html", "/contact"],
    ["/blog.html", "/blog"],
    ["/checkout.html", "/checkout"],
    ["/pricing/", "/pricing"],
    ["/about/", "/about"],
    ["/blog/", "/blog"],
    ["/login/", "/login"],
    ["/signup/", "/signup"],
    ["/forgot-password/", "/forgot-password"],
    ["/reset-password/", "/reset-password"],
    ["/Pricing", "/pricing"],
    ["/Tools/OCR/", "/tools/ocr-extractor"],
    ["/tools/ai-chatbot/", "/tools/ai-chatbot"],
    ["/blog/invoice-ocr-without-invented-totals.html", "/blog/invoice-ocr-without-invented-totals"],
    ["/blog/invoice-ocr-without-invented-totals/", "/blog/invoice-ocr-without-invented-totals"]
  ];

  for (const [fromPath, toPath] of redirectCases) {
    const res = await worker.fetch(new Request(SITE_URL + fromPath + "?utm_source=seo&plan=pro"), { ASSETS: assets });
    assert.equal(res.status, 301, `${fromPath} must return 301`);
    assert.equal(res.headers.get("Location"), SITE_URL + toPath + "?utm_source=seo&plan=pro", `${fromPath} Location mismatch`);
    assert.equal(res.headers.get("Cache-Control"), "public, max-age=3600", `${fromPath} Cache-Control`);
    const targetRes = await worker.fetch(new Request(res.headers.get("Location")), { ASSETS: assets });
    assert.equal(targetRes.status, 200, `${toPath} target must resolve 200 in 1 hop`);
  }

  for (const rawUrl of [
    "http://jevexaai.com/about/",
    "https://www.jevexaai.com/tools/chatbot?code=oauth123&state=xyz"
  ]) {
    const res = await worker.fetch(new Request(rawUrl), { ASSETS: assets });
    assert.equal(res.status, 301, `${rawUrl} must 301`);
    const dest = res.headers.get("Location");
    assert.ok(dest.startsWith(SITE_URL + "/"), `${rawUrl} must redirect straight to https://jevexaai.com`);
    const hop2 = await worker.fetch(new Request(dest), { ASSETS: assets });
    assert.equal(hop2.status, 200, `${dest} must resolve in 1 hop`);
  }
});

test("Phase 1 SEO: X-Robots-Tag, OAuth/checkout/admin/404 preservation, and SSR/CSR parity", async () => {
  for (const path of ["/admin", "/admin/", "/admin.html"]) {
    const res = await worker.fetch(new Request(SITE_URL + path), { ASSETS: assets });
    assert.equal(res.status, 200, `${path} should remain 200`);
    assert.equal(res.headers.get("X-Robots-Tag"), "noindex, nofollow", `${path} X-Robots-Tag`);
  }
  const adminHtml = await readFile(new URL("../dist/admin.html", import.meta.url), "utf8");
  assert.match(adminHtml, /<meta name="robots" content="noindex, nofollow">/);
  assert.doesNotMatch(adminHtml, /rel="canonical"/i);

  for (const path of ["/login", "/signup", "/forgot-password", "/reset-password", "/checkout", "/checkout?plan=pro&cycle=annual"]) {
    const res = await worker.fetch(new Request(SITE_URL + path), { ASSETS: assets });
    assert.equal(res.status, 200, `${path} should remain 200`);
    assert.equal(res.headers.get("X-Robots-Tag"), "noindex, follow", `${path} X-Robots-Tag`);
  }

  const oauthRoot = await worker.fetch(new Request(SITE_URL + "/?code=oauth123&state=ok"), { ASSETS: assets });
  assert.equal(oauthRoot.status, 200);

  const apiHealth = await worker.fetch(new Request(SITE_URL + "/api/health"), { ASSETS: assets });
  assert.equal(apiHealth.status, 200);
  assert.equal(apiHealth.headers.get("X-Robots-Tag"), "noindex, nofollow");

  const notFound = await worker.fetch(new Request(SITE_URL + "/nonexistent-phase1-page"), { ASSETS: assets });
  assert.equal(notFound.status, 404);
  assert.equal(notFound.headers.get("X-Robots-Tag"), "noindex, nofollow");

  const decodeHtml = value => value
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");

  const scriptSrc = await readFile(new URL("../script.js", import.meta.url), "utf8");
  assert.ok(scriptSrc.includes("setAuthDocumentTitle('Create Free Account | JEVEXA')"));
  for (const route of [...TOOLS_TRUTH.map(t => t.route), "/login", "/signup", "/forgot-password", "/reset-password"]) {
    const { html } = await page(route);
    const ssrTitle = decodeHtml(html.match(/<title>([^<]+)<\/title>/)?.[1] || "");
    const ssrDesc = decodeHtml(html.match(/<meta name="description" content="([^"]+)"/)?.[1] || "");
    assert.ok(ssrTitle && scriptSrc.includes(`'${route}': { title: '${ssrTitle}'`), `CSR title mismatch for ${route}: ${ssrTitle}`);
    assert.ok(ssrDesc && scriptSrc.includes(`desc: '${ssrDesc}'`), `CSR desc mismatch for ${route}: ${ssrDesc}`);
  }

  const guides = new Set((await readdir(new URL("../dist/blog/", import.meta.url))).map(n => "/blog/" + n.replace(/\.html$/, "")));
  for (const { route } of TOOLS_TRUTH) {
    const { html } = await page(route);
    const nodes = graph(html);
    assert.ok(nodes.some(n => n["@type"] === "Organization" && n["@id"] === SITE_URL + "/#organization"), `${route} missing Organization JSON-LD`);
    assert.ok(nodes.some(n => n["@type"] === "WebSite" && n["@id"] === SITE_URL + "/#website"), `${route} missing WebSite JSON-LD`);
    assert.doesNotMatch(html, /#studio/, `${route} still references #studio`);
    const blogLinks = Array.from(html.matchAll(/href="(\/blog\/[^"]+)"/g), m => m[1]);
    assert.ok(blogLinks.length >= 1, `${route} missing blog guide link`);
    for (const blogLink of blogLinks) {
      assert.ok(guides.has(blogLink), `${route} links to missing guide ${blogLink}`);
    }
  }

  const robotsTxt = await readFile(new URL("../dist/robots.txt", import.meta.url), "utf8");
  assert.ok(robotsTxt.includes("Disallow: /admin.html"));
  assert.ok(robotsTxt.includes("Disallow: /admin"));
  assert.ok(robotsTxt.includes("Disallow: /api/"));
});
