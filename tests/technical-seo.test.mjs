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
    return new Response(await readFile(new URL(path, dist), "utf8"), { headers: { "Content-Type": mime } });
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
