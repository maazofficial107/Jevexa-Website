import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PLANS_TRUTH, TOOLS_TRUTH } from "../studio-truth.mjs";
import { imageDimensions } from "../scripts/build-media-kit.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const data = JSON.parse(read("media-kit.json"));
const page = read("media-kit.html");

const LIMITS = {
  tagline_30: 30, tagline_50: 50, description_60: 60, description_80: 80,
  description_100: 100, description_120: 120, description_150: 150,
  description_160: 160, description_200: 200, description_250: 250,
  description_300: 300, description_500: 500, description_750: 750,
  description_1000: 1000, description_1500: 1500, description_2000: 2000
};

test("media kit descriptions fit their character limits", () => {
  for (const [key, limit] of Object.entries(LIMITS)) {
    assert.ok(data.descriptions[key].length <= limit, `${key} over ${limit}`);
    assert.equal(data.character_counts[key], data.descriptions[key].length);
    assert.ok(page.includes(data.descriptions[key].slice(0, 60)), `${key} missing from page`);
  }
  assert.ok(data.word_counts.short_50_words >= 40 && data.word_counts.short_50_words <= 60);
  assert.ok(data.word_counts.medium_100_words >= 85 && data.word_counts.medium_100_words <= 115);
  assert.ok(data.word_counts.long_200_300_words >= 200 && data.word_counts.long_200_300_words <= 300);
  assert.ok(data.word_counts.detailed_overview_400_500_words >= 400 &&
            data.word_counts.detailed_overview_400_500_words <= 500);
});

test("media kit pricing and tools match studio truth", () => {
  for (const plan of data.pricing.plans) {
    const truth = PLANS_TRUTH[plan.name.toLowerCase()];
    assert.ok(truth, plan.name);
    assert.equal(plan.monthly_price_usd, truth.monthlyPrice);
    assert.equal(plan.annual_price_usd, truth.annualPrice);
    if (plan.credits_per_month) assert.equal(plan.credits_per_month, truth.monthlyCredits);
  }
  assert.equal(data.features.length, 10);
  assert.equal(data.features.filter(f => f.guest_access).length, 6);
  for (const tool of TOOLS_TRUTH) {
    assert.ok(data.features.some(f => f.url.endsWith(tool.route)), tool.route);
  }
});

test("media kit makes no unsupported claims", () => {
  const blob = (JSON.stringify(data) + page).toLowerCase();
  for (const banned of ["millions of users", "world's best", "number one ai",
                        "100% accurate", "guaranteed results", "unlimited usage",
                        "industry-leading", "aggregateRating".toLowerCase()]) {
    assert.ok(!blob.includes(banned), banned);
  }
  assert.ok(blob.includes("six tools are open to guests") ||
            blob.includes("six tools can be tried free without sign-in"));
  assert.equal(data.brand.business_email, "support@jevexaai.com");
});

test("media kit page structure, SEO and copy controls", () => {
  for (const id of ["introduction", "quick-facts", "product-overview", "descriptions",
                    "features", "audience", "use-cases", "categories",
                    "directory-submission", "seo-marketing", "pricing", "logos",
                    "icons", "colors", "typography", "screenshots", "banners",
                    "social-assets", "guidelines", "contact", "official-links",
                    "ai-agent", "download", "accuracy"]) {
    assert.ok(page.includes(`id="${id}"`), id);
  }
  assert.ok(page.includes('<link rel="canonical" href="https://jevexaai.com/media-kit">'));
  assert.ok(page.includes('content="index, follow"'));
  assert.ok((page.match(/data-copy-/g) || []).length > 80, "copy buttons");
  assert.ok(page.includes("navigator.clipboard"));
  assert.ok(page.includes("prefers-reduced-motion"));
  const ld = page.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  assert.ok(ld, "JSON-LD present");
  const parsed = JSON.parse(ld[1]);
  assert.ok(!JSON.stringify(parsed).includes("aggregateRating"));
});

test("sitemap and footer link include the media kit", () => {
  assert.ok(read("sitemap.xml").includes("<loc>https://jevexaai.com/media-kit</loc>"));
  for (const file of ["index.html", "pricing.html", "about.html", "contact.html"]) {
    assert.ok(read(file).includes('<a href="/media-kit">Media Kit</a>'), file);
  }
});

function decodeB64(rel) {
  return Buffer.from(read(`media-kit-src/${rel}.b64`), "base64");
}

test("brand asset exports have correct formats and dimensions", () => {
  for (const size of [128, 256, 512, 1024, 2048]) {
    const buf = decodeB64(`assets/logos/jevexa-logo-${size}.png`);
    assert.deepEqual(imageDimensions(buf, "png"), { width: size, height: size });
  }
  for (const size of [32, 48, 64, 128, 192, 256, 512, 1024]) {
    const buf = decodeB64(`assets/icons/jevexa-icon-${size}.png`);
    assert.deepEqual(imageDimensions(buf, "png"), { width: size, height: size });
  }
  for (const [w, h] of [[1200, 630], [1280, 720], [1920, 1080], [1080, 1080],
                        [1080, 1350], [1080, 1920], [1500, 500]]) {
    assert.deepEqual(imageDimensions(decodeB64(`assets/banners/jevexa-banner-${w}x${h}.png`), "png"),
                     { width: w, height: h });
    assert.deepEqual(imageDimensions(decodeB64(`assets/banners/jevexa-banner-${w}x${h}.webp`), "webp"),
                     { width: w, height: h });
  }
  const transparent = decodeB64("assets/logos/jevexa-logo-transparent-512.png");
  assert.equal(transparent[25], 6, "transparent PNG must carry an alpha channel (colour type 6)");
  assert.ok(decodeB64("assets/guidelines/jevexa-brand-guidelines.pdf")
    .toString("ascii", 0, 5) === "%PDF-");
  const svg = read("media-kit-src/assets/logos/jevexa-logo.svg");
  assert.ok(svg.includes("<svg") && !svg.includes("<image"), "genuine vector logo, no wrapped raster");
});

test("directory submission downloads parse", () => {
  const profile = JSON.parse(read("media-kit-src/downloads/directory-submission-profile.json"));
  assert.equal(profile["Business email"], "support@jevexaai.com");
  assert.ok(read("media-kit-src/downloads/directory-submission-profile.csv").startsWith("field,value"));
  assert.ok(read("media-kit-src/downloads/directory-submission-profile.txt").includes("JEVEXA AI"));
  assert.ok(read("media-kit-src/downloads/directory-submission-profile.md").startsWith("# JEVEXA AI"));
});

test("staged media kit ZIP and manifest are valid when dist exists", (t) => {
  const zipPath = path.join(root, "dist/media-kit/downloads/JEVEXA-AI-Official-Media-Kit.zip");
  if (!fs.existsSync(zipPath)) { t.skip("dist not built"); return; }
  const zip = fs.readFileSync(zipPath);
  assert.equal(zip.readUInt32LE(0), 0x04034b50, "ZIP local header");
  const eocd = zip.length - 22;
  assert.equal(zip.readUInt32LE(eocd), 0x06054b50, "ZIP end of central directory");
  assert.ok(zip.readUInt16LE(eocd + 10) >= 60, "ZIP entry count");
  const manifest = JSON.parse(read("dist/media-kit/assets-manifest.json"));
  assert.ok(manifest.assets.length >= 50);
  for (const asset of manifest.assets) {
    assert.ok(asset.url.startsWith("https://jevexaai.com/media-kit/"), asset.url);
    assert.ok(asset.size_bytes > 0, asset.name);
  }
  const staged = read("dist/media-kit.html");
  assert.ok(!staged.includes("__MK_ZIP_"), "ZIP size injected");
});

test("genuine product screenshots are listed with correct dimensions", () => {
  const shots = data.assets.screenshots;
  assert.equal(shots.length, 12);
  for (const shot of shots) {
    const pngName = shot.png_url.split("/").pop();
    const webpName = shot.webp_url.split("/").pop();
    assert.deepEqual(imageDimensions(decodeB64(`assets/screenshots/${pngName}`), "png"),
                     { width: shot.width, height: shot.height }, pngName);
    assert.deepEqual(imageDimensions(decodeB64(`assets/screenshots/${webpName}`), "webp"),
                     { width: shot.width, height: shot.height }, webpName);
    assert.ok(page.includes(`/media-kit/assets/screenshots/${webpName}`), webpName);
    assert.ok(page.includes(`/media-kit/assets/screenshots/${pngName}`), pngName);
  }
  assert.ok(!page.includes("Screenshots not included"), "limitation notice removed");
  assert.ok(read("media-kit-src/downloads/directory-submission-profile.txt")
    .includes("jevexa-screenshot-homepage-desktop-1440x900.png"));
});

test("media kit font loading cannot swap-shift the page (CLS guard)", () => {
  // Root cause of CLS 0.315 (Lighthouse, 2026-12-24): render-blocking
  // Google Fonts CSS; when Inter arrived, the mobile header nav wrapped
  // (Contact dropped to a second row), the header grew 45px and <main>
  // shifted. Fix: load font CSS async (display=swap keeps the Orbitron/
  // Inter identity) and compact the mobile header nav so it fits one
  // row in both fallback and Inter metrics. Measured CLS 0.0007 after.
  assert.ok(page.includes("display=swap"), "swap keeps brand fonts");
  assert.ok(page.includes(".mk-top nav a{padding:8px 7px;font-size:13px}"),
            "compact mobile header nav cannot wrap-shift");
  assert.ok(page.includes('rel="stylesheet" media="print" fetchpriority="low"'),
            "font CSS loads async, not render-blocking");
  assert.ok(page.includes("<noscript>"), "noscript font fallback");
  assert.ok(page.includes("content-visibility:auto"), "offscreen sections skip layout (TBT)");
  for (const family of ["Orbitron", "Inter", "Space+Grotesk"]) {
    assert.ok(page.includes(`family=${family}`), family);
  }
});

test("media kit structured data, descriptive links and own footer/nav", () => {
  const ld = JSON.parse(page.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
  const nodes = ld["@graph"];
  const website = nodes.find(n => n["@type"] === "WebSite");
  assert.ok(website, "WebSite JSON-LD node");
  assert.equal(website.name, "JEVEXA AI");
  assert.equal(website.url, "https://jevexaai.com/");
  assert.ok(website.alternateName.includes("JEVEXA"));
  assert.ok(nodes.some(n => n["@type"] === "Organization" &&
            n["@id"] === "https://jevexaai.com/#organization"));
  // Descriptive link text (Lighthouse link-text): no bare-URL anchors.
  assert.ok(!/>https:\/\/jevexaai\.com\/tools\/[^<]*<\/a>/.test(page),
            "tool links must not use the raw URL as link text");
  for (const tool of TOOLS_TRUTH) {
    assert.ok(page.includes(`href="https://jevexaai.com${tool.route}">Open `), tool.route);
  }
  // Accessible name starts with visible text (label-content-name-mismatch).
  assert.ok(!/aria-label="Copy (?!URL:)[^"]*screenshot URL">Copy URL<\/button>/.test(page));
  assert.equal((page.match(/aria-label="Copy URL: /g) || []).length, 12);
  // Own footer/nav equivalents of the unified site footer assertions.
  const footer = page.match(/<footer class="mk-footer">[\s\S]*?<\/footer>/)[0];
  for (const href of ["/", "/tools/ai-chatbot", "/pricing", "/about", "/contact",
                      "/privacy-policy", "/terms", "/media-kit",
                      "mailto:support@jevexaai.com"]) {
    assert.ok(footer.includes(`href="${href}"`), href);
  }
  assert.ok(page.includes('aria-label="Media kit sections"'), "section nav");
  assert.ok(page.includes('<main id="main">'), "main landmark");
  for (const img of page.match(/<img\b[^>]*>/gi)) {
    assert.ok(/\balt="/.test(img), img.slice(0, 80));
    assert.ok(/\bwidth="\d+"/.test(img) && /\bheight="\d+"/.test(img),
              "image dimensions reserved: " + img.slice(0, 80));
  }
});
