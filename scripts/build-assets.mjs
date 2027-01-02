import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildMediaKit } from "./build-media-kit.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const assetsDir = path.join(rootDir, "assets");
const assetsJsDir = path.join(assetsDir, "js");
const ASSET_VERSION = "r180-20270102";
// Admin MFA enrolment fix ships on its own cache-bust version so the
// immutable-cached r103 admin-mfa asset can never serve the old code,
// without touching billing/pricing/credits assets or their versions.
const ADMIN_MFA_ASSET_VERSION = "r104-20261228";

async function loadEsbuild() {
  const candidates = [
    path.join(rootDir, "node_modules", "esbuild", "lib", "main.js"),
    path.join(rootDir, "node_modules", "wrangler", "node_modules", "esbuild", "lib", "main.js")
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      const mod = await import(pathToFileURL(candidate).href);
      return mod.default || mod;
    }
  }
  const mod = await import("esbuild");
  return mod.default || mod;
}

// Proof-video base64 parts (proof-video.b64.0, .1, ...) must join in numeric
// order: lexical sort would place .10 before .2 and silently corrupt the MP4.
// Parts must also be contiguous from 0 so a missing part fails the build
// instead of staging a truncated video.
export function sortProofVideoParts(names) {
  if (!names.length) throw new Error("No proof-video base64 parts found in media-src/");
  const indexed = names.map((name) => {
    const match = /^proof-video\.b64\.(\d+)$/.exec(name);
    if (!match) throw new Error(`Invalid proof-video part name: ${name}`);
    return { name, index: Number(match[1]) };
  }).sort((a, b) => a.index - b.index);
  indexed.forEach(({ name, index }, position) => {
    if (index !== position) {
      throw new Error(`Proof-video parts are not contiguous from 0: expected part ${position}, found ${name} (missing or duplicate part)`);
    }
  });
  return indexed.map(({ name }) => name);
}

// Staging starts from an empty dist/ so files removed from the allowlist
// cannot linger in a reused build directory. Refuses anything that is not
// exactly <root>/dist (or a symlink) so a bad path can never delete elsewhere.
export function resetDistDirectory(output, root = rootDir) {
  const resolved = path.resolve(output);
  if (resolved !== path.join(path.resolve(root), "dist")) {
    throw new Error(`Refusing to reset unexpected dist path: ${resolved}`);
  }
  if (fs.existsSync(resolved) && fs.lstatSync(resolved).isSymbolicLink()) {
    throw new Error(`Refusing to reset symlinked dist path: ${resolved}`);
  }
  fs.rmSync(resolved, { recursive: true, force: true });
  fs.mkdirSync(resolved, { recursive: true });
}

const JS_MODULES = [
  "i18n.js",
  "i18n-roman-urdu.js",
  "i18n-urdu.js",
  "i18n-hindi.js",
  "i18n-es.js",
  "i18n-fr.js",
  "i18n-de.js",
  "i18n-ar.js",
  "script.js",
  "credits.js",
  "turnstile.js",
  "content.js",
  "support.js",
  "crm.js",
  "outreach.js",
  "ocr.js",
  "social.js",
  "analytics.js",
  "team.js",
  "workflows.js",
  "webhooks.js",
  "data-mgmt.js",
  "premium.js",
  "flagship-anim.js",
  "boost.js",
  "nav-auth.js",
  "checkout.js",
  "currency.js",
  "admin-mfa.js"
];

// The deployment directory contains public files only. Developer checkouts can
// contain local credentials, Wrangler state, dependencies and audit reports.
function stagePublicSite() {
  const output = path.join(rootDir, "dist");
  const fixedPages = ["index", "404", "about", "admin", "blog", "checkout", "contact",
    "pricing", "privacy-policy", "disclaimer", "refund-policy", "security", "service-delivery-policy", "terms", "media-kit",
    // UltraMax legal/offline shells (redirect stubs + PWA offline page).
    "acceptable-use", "cookies", "data-deletion", "offline"];
  // Root-level copies whose source lives elsewhere in the repo.
  const extraCopies = {
    "favicon.ico": "assets/favicon.ico",
    "security.txt": ".well-known/security.txt",
    ".well-known/security.txt": ".well-known/security.txt"
  };
  const files = [
    ...Object.keys(extraCopies),
    ...fixedPages.map(page => `${page}.html`),
    "site.webmanifest", "robots.txt", "sitemap.xml", "llms.txt", "sw.js", "8af64dabec81e9b4ee9e1c202e58f2a9.txt",
    ...fs.readdirSync(path.join(rootDir, "blog")).filter(name => /^[-a-z0-9]+\.html$/.test(name)).map(name => `blog/${name}`),
    ...["apple-touch-icon.png", "favicon-16x16.png", "favicon.ico", "favicon.svg", "icon-192.png",
      "icon-512.png", "icon-512.webp", "logo.svg", "og-image.png", "og-image.webp", "bundle.min.css", "icons.min.css", "chat-flagship.min.css", "webhooks.min.css", "social-studio.min.css", "flagship-anim.min.css", "i18n-rtl.min.css", "media/jevexa-proof-video.mp4", "media/jevexa-proof-poster.webp"].map(name => `assets/${name}`),
    // Founder photos are NOT staged into dist/assets/founder: nothing
    // references that path. The Worker serves them at /founder-photo/*.jpg
    // from founder-images.mjs for schema/sitemap/Google Images only; the
    // photo is never visible on the website (Batch D dead-path removal).
    ...[...JS_MODULES, "studio-truth.js"].map(name => `assets/js/${name.replace(/\.js$/, ".min.js")}`)
  ];
  // Clean first: stale files from an earlier staging must not survive.
  // Wrangler also checks this exact allowlist on reused build directories.
  resetDistDirectory(output);
  fs.copyFileSync(path.join(rootDir, "_headers"), path.join(output, "_headers"));
  const directories = ["assets", "assets/js", "assets/media", "blog", ".well-known"];
  fs.writeFileSync(path.join(output, ".assetsignore"),
    ["**", ...directories.map(dir => `!/${dir}/`), ...files.map(file => `!/${file}`)].join("\n") + "\n");
  for (const file of files) {
    const target = path.join(output, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (file.endsWith(".html")) {
      const rawHtml = fs.readFileSync(path.join(rootDir, file), "utf8");
      const preserved = [];
      let compact = rawHtml.replace(/<(pre|textarea|script|style|code)\b[^>]*>[\s\S]*?<\/\1>/gi, match => {
        const idx = preserved.push(match) - 1;
        return `__JEVEXA_HTML_KEEP_${idx}__`;
      });
      compact = compact
        .replace(/<!--[\s\S]*?-->/g, "")
        .replace(/\r?\n[ \t]+/g, "\n")
        .replace(/\n{2,}/g, "\n")
        .replace(/>\s{2,}</g, "> <")
        .replace(/__JEVEXA_HTML_KEEP_(\d+)__/g, (_, i) => preserved[Number(i)]);
      // ASSET_VERSION above is the single source of truth: rewrite every
      // cache-bust query in staged HTML so a version bump is one line.
      compact = compact.replace(/(\/assets\/[^"'&\s>]+)\?v=[^"'&\s>]+/g, `$1?v=${ASSET_VERSION}`);
      // Admin MFA asset carries its own newer cache-bust version (above).
      compact = compact.replace(
        /(\/assets\/js\/admin-mfa\.min\.js)\?v=[^"'&\s>]+/g,
        `$1?v=${ADMIN_MFA_ASSET_VERSION}`);
      fs.writeFileSync(target, compact, "utf8");
      const versionMatches = [...compact.matchAll(/(\/assets\/[^"'&\s>]+)\?v=([^"'&\s>]+)/g)];
      for (const [, assetPath, found] of versionMatches) {
        const expected = assetPath.endsWith("/admin-mfa.min.js")
          ? ADMIN_MFA_ASSET_VERSION : ASSET_VERSION;
        if (found !== expected) {
          throw new Error(`Cache-bust version mismatch in ${file}: found ${found}, expected ${expected}`);
        }
      }
    } else if (file === "assets/media/jevexa-proof-video.mp4" || file === "assets/media/jevexa-proof-poster.webp") {
      // Binary media is stored base64 in media-src/ (snapshot push is text-only);
      // decode into the staged output at build time.
      const parts = file.endsWith(".mp4")
        ? sortProofVideoParts(fs.readdirSync(path.join(rootDir, "media-src")).filter(n => n.startsWith("proof-video.b64.")))
            .map(n => fs.readFileSync(path.join(rootDir, "media-src", n), "utf8")).join("")
        : fs.readFileSync(path.join(rootDir, "media-src/proof-poster.b64"), "utf8");
      fs.writeFileSync(target, Buffer.from(parts, "base64"));
    } else {
      fs.copyFileSync(path.join(rootDir, extraCopies[file] || file), target);
      if (file === "assets/js/script.min.js") {
        const scriptOut = fs.readFileSync(target, "utf8");
        for (const [, found] of scriptOut.matchAll(/\/assets\/[^"'&\s)]+\?v=([^"'&\s)]+)/g)) {
          if (found !== ASSET_VERSION) {
            throw new Error(`Cache-bust version mismatch in ${file}: found ${found}, expected ${ASSET_VERSION}`);
          }
        }
      }
    }
  }
  console.log(`Staged ${files.length} public files in dist/.`);
}

async function buildAssets() {
  const esbuild = await loadEsbuild();
  fs.mkdirSync(assetsJsDir, { recursive: true });

  // Bundle styles.css + premium.css + flagship.css into assets/bundle.min.css.
  // r147 loading-flash fix: icons.css (SVG mask glyphs, ~97KB source) is
  // emitted separately as async icons.min.css so the render-blocking
  // bundle stays lean; icon boxes are fixed-size in critical CSS, so
  // glyphs arriving late cannot shift layout.
  const stylesEntryPath = path.join(assetsDir, ".bundle-entry.css");
  const stylesCss = fs.readFileSync(path.join(rootDir, "styles.css"), "utf8");
  const premiumCssPath = path.join(rootDir, "premium.css");
  const premiumCss = fs.existsSync(premiumCssPath)
    ? fs.readFileSync(premiumCssPath, "utf8")
    : "";
  const iconsCssPath = path.join(rootDir, "icons.css");
  const iconsCss = fs.existsSync(iconsCssPath)
    ? fs.readFileSync(iconsCssPath, "utf8")
    : "";
  const flagshipCssPath = path.join(rootDir, "flagship.css");
  const flagshipCss = fs.existsSync(flagshipCssPath)
    ? fs.readFileSync(flagshipCssPath, "utf8")
    : "";
  const flagshipAnimCssPath = path.join(rootDir, "flagship-anim.css");
  const flagshipAnimCss = fs.existsSync(flagshipAnimCssPath)
    ? fs.readFileSync(flagshipAnimCssPath, "utf8")
    : "";

  fs.writeFileSync(stylesEntryPath, `${stylesCss}\n${premiumCss}\n${flagshipCss}\n`, "utf8");
  try {
    await esbuild.build({
      entryPoints: [stylesEntryPath],
      outfile: path.join(assetsDir, "bundle.min.css"),
      bundle: false,
      minify: true,
      charset: "utf8",
      legalComments: "none"
    });
  } finally {
    if (fs.existsSync(stylesEntryPath)) {
      fs.unlinkSync(stylesEntryPath);
    }
  }

  // Emit icon glyph stylesheet separately (async-loaded; see above).
  if (iconsCss) {
    await esbuild.build({
      entryPoints: [iconsCssPath],
      outfile: path.join(assetsDir, "icons.min.css"),
      bundle: false,
      minify: true,
      charset: "utf8",
      legalComments: "none"
    });
  }

  // Emit flagship animation stylesheet separately (homepage-only, async
  // loaded) so the shared bundle stays within its size budget.
  if (flagshipAnimCss) {
    await esbuild.build({
      entryPoints: [flagshipAnimCssPath],
      outfile: path.join(assetsDir, "flagship-anim.min.css"),
      bundle: false,
      minify: true,
      charset: "utf8",
      legalComments: "none"
    });
  }


  // Emit flagship chatbot stylesheet separately so non-chat pages stay under the CWV bundle budget.
  const chatFlagshipCssPath = path.join(rootDir, "chat-flagship.css");
  if (fs.existsSync(chatFlagshipCssPath)) {
    await esbuild.build({
      entryPoints: [chatFlagshipCssPath],
      outfile: path.join(assetsDir, "chat-flagship.min.css"),
      bundle: false,
      minify: true,
      charset: "utf8",
      legalComments: "none"
    });
  }

  // Webhook panel stylesheet separately (lazy, workflow-only) so the shared
  // bundle stays within its CWV size budget.
  const webhooksCssPath = path.join(rootDir, "webhooks.css");
  if (fs.existsSync(webhooksCssPath)) {
    await esbuild.build({
      entryPoints: [webhooksCssPath],
      outfile: path.join(assetsDir, "webhooks.min.css"),
      bundle: false,
      minify: true,
      charset: "utf8",
      legalComments: "none"
    });
  }

  // Social Studio stylesheet separately (lazy, social-tool-only) so the
  // shared bundle stays within its CWV size budget (Batch G).
  const socialStudioCssPath = path.join(rootDir, "social-studio.css");
  if (fs.existsSync(socialStudioCssPath)) {
    await esbuild.build({
      entryPoints: [socialStudioCssPath],
      outfile: path.join(assetsDir, "social-studio.min.css"),
      bundle: false,
      minify: true,
      charset: "utf8",
      legalComments: "none"
    });
  }

  // Multilingual RTL/locale-font stylesheet, lazy-loaded by i18n.js only
  // for Urdu/Arabic/Hindi so the main bundle budget stays untouched.
  const i18nRtlCssPath = path.join(rootDir, "i18n-rtl.css");
  if (fs.existsSync(i18nRtlCssPath)) {
    await esbuild.build({
      entryPoints: [i18nRtlCssPath],
      outfile: path.join(assetsDir, "i18n-rtl.min.css"),
      bundle: false,
      minify: true,
      charset: "utf8",
      legalComments: "none"
    });
  }

  const { JEVEXA_TRUTH } = await import(pathToFileURL(path.join(rootDir, "studio-truth.mjs")).href);
  const { publicPlatformConfig } = await import(pathToFileURL(path.join(rootDir, "platform-config.mjs")).href);
  // Public frontend config: ACTIVE engines/thinking/formula only; staged
  // target entitlements are never published as available.
  const truthWithPlatform = { ...JEVEXA_TRUTH, platform: publicPlatformConfig() };
  const truthBrowserEntry = path.join(assetsJsDir, ".studio-truth-entry.js");
  fs.writeFileSync(
    truthBrowserEntry,
    `window.JEVEXA_TRUTH = ${JSON.stringify(truthWithPlatform)};\n`,
    "utf8"
  );
  try {
    await esbuild.build({
      entryPoints: [truthBrowserEntry],
      outfile: path.join(assetsJsDir, "studio-truth.min.js"),
      bundle: false,
      minify: true,
      charset: "utf8",
      legalComments: "none",
      target: ["es2020"]
    });
  } finally {
    if (fs.existsSync(truthBrowserEntry)) {
      fs.unlinkSync(truthBrowserEntry);
    }
  }

  // Minify individual JS modules into assets/js/<name>.min.js
  for (const fileName of JS_MODULES) {
    const srcPath = path.join(rootDir, fileName);
    if (!fs.existsSync(srcPath)) {
      throw new Error(`Missing JS source module: ${fileName}`);
    }
    const baseName = fileName.replace(/\.js$/i, "");
    await esbuild.build({
      ...(fileName === "credits.js" ? {
        stdin: { contents: 'import * as policy from "./credit-policy.mjs"; window.JEVEXA_CREDIT_POLICY = policy;\n' + fs.readFileSync(srcPath, "utf8"), resolveDir: rootDir },
        format: "iife"
      } : fileName === "script.js" ? {
        // r179 Regional Core: bundle regional.mjs into script.js; the
        // client block exposes it as window.JEVEXA_REGIONAL/JEVEXA_TIME.
        stdin: { contents: 'import * as regional from "./regional.mjs"; window.__JEVEXA_REGIONAL_MODULE__ = regional;\n' + fs.readFileSync(srcPath, "utf8"), resolveDir: rootDir },
        format: "iife"
      } : fileName === "support.js" ? {
        stdin: { contents: 'import * as knowledge from "./support-knowledge.mjs"; window.JEVEXA_SUPPORT_KNOWLEDGE = knowledge;\n' + fs.readFileSync(srcPath, "utf8"), resolveDir: rootDir },
        format: "iife"
      } : { entryPoints: [srcPath] }),
      outfile: path.join(assetsJsDir, `${baseName}.min.js`),
      bundle: ["credits.js", "social.js", "support.js", "script.js"].includes(fileName),
      minify: true,
      charset: "utf8",
      legalComments: "none",
      target: ["es2020"]
    });
  }

  // Rewrite cache-bust queries baked into minified JS (lazy module URLs)
  // to ASSET_VERSION so they can never drift from the HTML version.
  for (const name of fs.readdirSync(assetsJsDir).filter(n => n.endsWith(".min.js"))) {
    const file = path.join(assetsJsDir, name);
    const out = fs.readFileSync(file, "utf8")
      .replace(/(\/assets\/[^"'&\s)]+)\?v=[^"'&\s)]+/g, `$1?v=${ASSET_VERSION}`);
    fs.writeFileSync(file, out, "utf8");
  }

  stagePublicSite();
  buildMediaKit(rootDir, path.join(rootDir, "dist"));
  const cssOut = path.join(assetsDir, "bundle.min.css");
  const cssSizeKb = (fs.statSync(cssOut).size / 1024).toFixed(1);
  console.log(`Built assets/bundle.min.css (${cssSizeKb} KB) and ${JS_MODULES.length} minified JS modules.`);
}

// Only build when run directly; importing (tests) must have no side effects.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildAssets().catch((err) => {
    console.error("Asset build failed:", err);
    process.exit(1);
  });
}
