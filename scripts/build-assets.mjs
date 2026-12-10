import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const assetsDir = path.join(rootDir, "assets");
const assetsJsDir = path.join(assetsDir, "js");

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

const JS_MODULES = [
  "script.js",
  "credits.js",
  "content.js",
  "support.js",
  "crm.js",
  "outreach.js",
  "ocr.js",
  "social.js",
  "analytics.js",
  "team.js",
  "workflows.js",
  "data-mgmt.js",
  "premium.js",
  "nav-auth.js"
];

async function buildAssets() {
  const esbuild = await loadEsbuild();
  fs.mkdirSync(assetsJsDir, { recursive: true });

  // Bundle styles.css + premium.css into assets/bundle.min.css
  const stylesEntryPath = path.join(assetsDir, ".bundle-entry.css");
  const stylesCss = fs.readFileSync(path.join(rootDir, "styles.css"), "utf8");
  const premiumCssPath = path.join(rootDir, "premium.css");
  const premiumCss = fs.existsSync(premiumCssPath)
    ? fs.readFileSync(premiumCssPath, "utf8")
    : "";

  fs.writeFileSync(stylesEntryPath, `${stylesCss}\n${premiumCss}\n`, "utf8");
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

  const { JEVEXA_TRUTH } = await import(pathToFileURL(path.join(rootDir, "studio-truth.mjs")).href);
  const truthBrowserEntry = path.join(assetsJsDir, ".studio-truth-entry.js");
  fs.writeFileSync(
    truthBrowserEntry,
    `window.JEVEXA_TRUTH = ${JSON.stringify(JEVEXA_TRUTH)};\n`,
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
      entryPoints: [srcPath],
      outfile: path.join(assetsJsDir, `${baseName}.min.js`),
      bundle: false,
      minify: true,
      charset: "utf8",
      legalComments: "none",
      target: ["es2020"]
    });
  }

  const cssOut = path.join(assetsDir, "bundle.min.css");
  const cssSizeKb = (fs.statSync(cssOut).size / 1024).toFixed(1);
  console.log(`Built assets/bundle.min.css (${cssSizeKb} KB) and ${JS_MODULES.length} minified JS modules.`);
}

buildAssets().catch((err) => {
  console.error("Asset build failed:", err);
  process.exit(1);
});
