// r147 loading-flash regression lock.
// Defect (measured live r145, cache-off): Ctrl+Shift+R showed unstyled
// lines for seconds; CLS 0.25-1.01 (pricing 0.79, home 1366 0.70,
// chatbot Slow-4G 0.25, mobile chatbot 0.82) because the main CSS bundle
// loaded async while inline critical CSS did not match final layout.
// Fix mechanism locked here: render-blocking bundle + flagship-anim,
// icon glyphs split to async icons.min.css (fixed-size boxes), chat CSS
// in <head> on the chatbot route only, tool-shell suppression covering
// trust strip/overview/offline/banners, currency selector space reserved
// from first paint, config banner as fixed overlay, no dead preloader.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";

const read = f => readFileSync(new URL("../" + f, import.meta.url), "utf8");
const V = "r174-20270102";
const htmlFiles = [
  ...readdirSync(new URL("../", import.meta.url)).filter(f => f.endsWith(".html")),
  ...readdirSync(new URL("../blog/", import.meta.url)).filter(f => f.endsWith(".html")).map(f => "blog/" + f)
];

test("r147: every bundle page loads CSS render-blocking, icons async", () => {
  for (const file of htmlFiles) {
    const html = read(file);
    if (!html.includes("bundle.min.css")) continue; // admin/media-kit: inline/own CSS
    const head = html.slice(0, html.indexOf("</head>"));
    assert.match(head, new RegExp(`<link rel="preload" as="style" href="/assets/bundle\\.min\\.css\\?v=${V}" fetchpriority="high">`), file);
    assert.match(head, new RegExp(`<link rel="stylesheet" href="/assets/bundle\\.min\\.css\\?v=${V}">`), file);
    assert.doesNotMatch(head, /bundle\.min\.css[^>]*media="print"/, `${file}: bundle must not be async`);
    assert.match(head, new RegExp(`<link rel="stylesheet" href="/assets/icons\\.min\\.css\\?v=${V}" media="print" fetchpriority="low" onload="this\\.media='all'">`), file);
    assert.match(head, new RegExp(`<noscript><link rel="stylesheet" href="/assets/icons\\.min\\.css\\?v=${V}"></noscript>`), file);
  }
  const index = read("index.html");
  assert.match(index, new RegExp(`<link rel="stylesheet" href="/assets/flagship-anim\\.min\\.css\\?v=${V}">`));
  assert.doesNotMatch(index, /flagship-anim\.min\.css[^>]*media="print"/);
});

test("r147: icons split out of blocking bundle, build stages icons.min.css", () => {
  const build = read("scripts/build-assets.mjs");
  assert.match(build, /ASSET_VERSION = "r174-20270102"/);
  assert.match(build, /"icons\.min\.css"/);
  assert.doesNotMatch(build, /stylesCss\}\\n\$\{premiumCss\}\\n\$\{iconsCss\}/);
  assert.ok(existsSync(new URL("../assets/icons.min.css", import.meta.url)));
  const bundle = read("assets/bundle.min.css");
  assert.ok(!bundle.includes("--fa-svg:url"), "icon glyph data must stay out of the blocking bundle");
  assert.ok(read("assets/icons.min.css").includes("--fa-svg:"));
});

test("r147: currency selector/converter space reserved from first paint", () => {
  for (const file of ["index.html", "pricing.html", "checkout.html"]) {
    const html = read(file);
    assert.doesNotMatch(html, /class="currency-selector" hidden/, file);
    assert.doesNotMatch(html, /class="currency-converter" hidden/, file);
    assert.match(html, /<select data-currency-select[^>]*><option value="USD" selected>USD — US Dollar<\/option><\/select>/, file);
  }
});

test("r147: config banner overlays, never pushes content", () => {
  const flagship = read("flagship.css");
  assert.match(flagship, /\.app-config-error,#staticPreviewNotice\)\{\s*position:fixed!important;top:76px/);
  assert.doesNotMatch(flagship, /app-config-error,#staticPreviewNotice\)\{\s*position:relative/);
});

test("r147: tool shell suppression covers trust strip/overview/offline/banners", () => {
  const worker = read("worker.js");
  for (const sel of [".flagship-trust-strip", "#jvOverview", ".offline-indicator",
    ".app-config-error", "#staticPreviewNotice", ".currency-selector"]) {
    assert.ok(worker.includes(`jevexa-tool-shell-suppressed ${sel},`),
      `tool shell must suppress ${sel} during load`);
  }
});

test("r147: chat CSS in head on chatbot route only, loader reuses it", () => {
  const worker = read("worker.js");
  assert.match(worker, /seoMeta\.canonical === "\/tools\/ai-chatbot"/);
  assert.match(worker, new RegExp(`<link rel="stylesheet" href="/assets/chat-flagship\\.min\\.css\\?v=${V}">`));
  // Homepage source stays free of eager chat CSS (lazy intent loader).
  assert.doesNotMatch(read("index.html"), /<link[^>]+chat-flagship\.min\.css/);
  const script = read("script.js");
  assert.match(script, /headChatCss/);
  assert.match(script, /link\[rel="stylesheet"\]\[href\*="\/assets\/chat-flagship\.min\.css"\]/);
});

test("r147: no dead preloader anywhere in the loading path", () => {
  assert.doesNotMatch(read("index.html"), /id="preloader"|preloader-fallback/);
  assert.doesNotMatch(read("styles.css"), /#preloader\s*\{/);
  assert.doesNotMatch(read("critical.css"), /#preloader/);
  assert.doesNotMatch(read("script.js"), /getElementById\('preloader'\)/);
});

test("r147 smoothness: inner scrollers pause decoration, blur suspended while scrolling", () => {
  const animJs = read("flagship-anim.js");
  assert.match(animJs, /addEventListener\('scroll'[\s\S]*?\{passive:true,capture:true\}\)/);
  assert.match(animJs, /is-scrolling/);
  const flagship = read("flagship.css");
  assert.match(flagship, /html\.is-scrolling \.glass,[\s\S]*?backdrop-filter:none!important/);
  const chat = read("chat-flagship.css");
  assert.match(chat, /html\.is-scrolling \.chatbot-window \.glass,[\s\S]*?backdrop-filter:none!important/);
  // Functional motion is not killed: reduced-motion handling stays, and
  // the scroll pause excludes spinner/loading classes (existing rule).
  assert.match(read("flagship-anim.css"), /is-scrolling body \*:not\(\[class\*="spinner"\]\):not\(\[class\*="loading"\]\)/);
});
