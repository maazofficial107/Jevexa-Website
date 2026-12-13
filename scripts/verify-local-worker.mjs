import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import worker from "../worker.js";
import { SITE_URL, TOOLS_TRUTH } from "../studio-truth.mjs";

const origin = "http://127.0.0.1:8788";
const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const inProcess = process.argv.includes("--in-process");
const media = { ".html": "text/html", ".css": "text/css", ".js": "application/javascript" };

// Only the local fallback uses this fixture. Native mode uses Wrangler's actual ASSETS binding.
const ASSETS = {
  async fetch(request) {
    const pathname = new URL(request.url).pathname;
    const name = pathname === "/" ? "index.html" : pathname.slice(1);
    if (!/^[a-zA-Z0-9._/-]+$/.test(name) || name.split("/").some(part => part.startsWith("."))) {
      return new Response(null, { status: 404 });
    }
    try {
      const bytes = await readFile(path.join(dist, name));
      return new Response(request.method === "HEAD" ? null : new Uint8Array(bytes), {
        headers: { "Content-Type": media[path.extname(name)] || "application/octet-stream" }
      });
    } catch (error) {
      if (error.code === "ENOENT") return new Response(null, { status: 404 });
      throw error;
    }
  }
};

async function probe(route, init = {}) {
  const request = new Request(origin + route, {
    ...init, redirect: "manual", signal: AbortSignal.timeout(8000)
  });
  return inProcess ? worker.fetch(request, { ASSETS }) : fetch(request);
}

const health = await probe("/api/health");
assert.equal(health.status, 200);
assert.match(health.headers.get("content-type") || "", /json/);
assert.equal(new Set(TOOLS_TRUTH.map(tool => tool.route)).size, 10);
const titles = new Set();
for (const { route } of TOOLS_TRUTH) {
  const page = await probe(route);
  assert.equal(page.status, 200, route);
  assert.equal(page.headers.get("x-content-type-options"), "nosniff", route);
  const html = await page.text();
  assert.match(html, /BreadcrumbList/, route);
  assert.ok(html.includes(`<link rel="canonical" href="${SITE_URL}${route}">`), route);
  const title = html.match(/<title>([^<]+)<\/title>/i)?.[1];
  assert.ok(title && !titles.has(title), `Missing or duplicate title at ${route}`);
  titles.add(title);
}
const head = await probe("/tools/ocr-extractor", { method: "HEAD" });
assert.equal(head.status, 200);
assert.equal(await head.text(), "");
const alias = await probe("/tools/ocr");
assert.equal(alias.status, 301);
assert.equal(new URL(alias.headers.get("location"), origin).pathname, "/tools/ocr-extractor");
const js = await probe("/assets/js/ocr.min.js");
assert.equal(js.status, 200);
assert.match(js.headers.get("content-type") || "", /javascript/);
assert.ok((await js.text()).includes("JEVEXA_OCR"));
const challenge = await probe("/assets/js/turnstile.min.js");
assert.equal(challenge.status, 200);
assert.match(challenge.headers.get("content-type") || "", /javascript/);
assert.ok((await challenge.text()).includes("requestTurnstileToken"));
assert.equal((await probe("/tools/unknown-test-tool")).status, 404);
console.log("PASS health, 10 canonical tool pages, HEAD, alias, OCR and Turnstile modules and 404 using " +
  (inProcess ? "Node with a local asset fixture." : "the loopback HTTP server."));
