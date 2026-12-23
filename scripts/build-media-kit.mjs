/**
 * JEVEXA AI Media Kit build step.
 *
 * Runs inside `npm run build:assets` (Cloudflare Workers Builds) after the
 * public site is staged into dist/. It:
 *  - decodes binary brand assets committed as base64 text under
 *    media-kit-src/ (the GitHub connector for this repo is UTF-8 only)
 *    into dist/media-kit/assets/... and copies text assets as-is;
 *  - publishes dist/media-kit.json from the authoritative repo-root
 *    media-kit.json;
 *  - validates every character-limited description against its limit;
 *  - builds the complete downloadable ZIP and assets-manifest.json from
 *    the actual staged files (real sizes/dimensions, no placeholders);
 *  - injects the real ZIP size/file count into dist/media-kit.html;
 *  - appends the media-kit files to dist/.assetsignore's allowlist.
 *
 * It does not touch any existing page, tool, price or credit logic.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const BASE = "https://jevexaai.com";
const DESCRIPTION_LIMITS = {
  tagline_30: 30, tagline_50: 50, description_60: 60, description_80: 80,
  description_100: 100, description_120: 120, description_150: 150,
  description_160: 160, description_200: 200, description_250: 250,
  description_300: 300, description_500: 500, description_750: 750,
  description_1000: 1000, description_1500: 1500, description_2000: 2000
};

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out.sort();
}

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Minimal deterministic ZIP writer (deflate, fixed 2026-12-24 timestamp). */
export function buildZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  const dosTime = 0, dosDate = ((2026 - 1980) << 9) | (12 << 5) | 24;
  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const compressed = zlib.deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    chunks.push(local, nameBuf, compressed);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt16LE(8, 10);
    cen.writeUInt16LE(dosTime, 12);
    cen.writeUInt16LE(dosDate, 14);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(compressed.length, 20);
    cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, nameBuf);
    offset += local.length + nameBuf.length + compressed.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, centralBuf, end]);
}

export function imageDimensions(buf, ext) {
  if (ext === "png" && buf.length > 24 && buf.toString("ascii", 1, 4) === "PNG") {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  if (ext === "webp" && buf.length > 30 && buf.toString("ascii", 0, 4) === "RIFF") {
    const kind = buf.toString("ascii", 12, 16);
    if (kind === "VP8X") {
      return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
    }
    if (kind === "VP8L") {
      const b = buf.readUInt32LE(21);
      return { width: 1 + (b & 0x3fff), height: 1 + ((b >> 14) & 0x3fff) };
    }
    if (kind === "VP8 ") {
      return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    }
  }
  if (ext === "svg") {
    const m = buf.toString("utf8").match(/viewBox="[\d.\-]+\s+[\d.\-]+\s+([\d.]+)\s+([\d.]+)"/);
    if (m) return { width: Number(m[1]), height: Number(m[2]) };
  }
  return null;
}

function textFilesForZip(data) {
  const D = data.descriptions, B = data.brand, SEO = data.seo;
  const descLines = Object.entries(DESCRIPTION_LIMITS)
    .map(([key, limit]) => `${limit} characters max (${D[key].length} actual):\n${D[key]}`)
    .join("\n\n");
  return [
    ["01-Brand-Information/Brand-Overview.txt",
      `JEVEXA AI — Brand Overview\n==========================\n\n${B.positioning_statement}\n\nTagline: ${B.official_tagline}\nWebsite: ${BASE}/\nMedia kit: ${BASE}/media-kit\nEmail: support@jevexaai.com\nPrimary category: ${B.primary_category}\nProduct type: ${B.product_type}\nTone: ${B.tone_of_voice}\nLast updated: ${data.last_updated}\n`],
    ["01-Brand-Information/Product-Overview.md",
      `# JEVEXA AI — Product Overview\n\n${D.detailed_overview_400_500_words}\n`],
    ["01-Brand-Information/Quick-Facts.txt",
      `Brand: JEVEXA AI\nProduct: JEVEXA AI Studio\nWebsite: ${BASE}/\nMedia kit: ${BASE}/media-kit\nJSON: ${BASE}/media-kit.json\nEmail: support@jevexaai.com\nTagline: ${B.official_tagline}\nAccess: 6 tools free without sign-in; 4 tools with free sign-in\nFree account: 100 one-time welcome credits\nPlans: Lite $5/mo, Pro $15/mo, Max $29/mo, Ultra $49/mo (annual $48/$144/$278/$470)\nLast updated: ${data.last_updated}\n`],
    ["01-Brand-Information/Official-Links.txt",
      Object.entries(data.official_links).map(([k, v]) => `${k}: ${v}`).join("\n") +
      "\n\nSocial:\n" + Object.entries(data.social_links).map(([k, v]) => `${k}: ${v}`).join("\n") + "\n"],
    ["02-Product-Descriptions/Character-Limited-Descriptions.txt", descLines + "\n"],
    ["02-Product-Descriptions/Short-Descriptions.txt",
      `One sentence:\n${D.one_sentence}\n\nShort (~50 words):\n${D.short_50_words}\n\nElevator pitch:\n${D.elevator_pitch}\n`],
    ["02-Product-Descriptions/Medium-Descriptions.txt", `Medium (~100 words):\n${D.medium_100_words}\n`],
    ["02-Product-Descriptions/Long-Descriptions.txt",
      `Long (200-300 words):\n${D.long_200_300_words}\n\nDetailed overview (400-500 words):\n${D.detailed_overview_400_500_words}\n`],
    ["02-Product-Descriptions/Complete-Product-Descriptions.json",
      JSON.stringify({ descriptions: D, character_counts: data.character_counts, word_counts: data.word_counts }, null, 2) + "\n"],
    ["03-Directory-Submission/Categories-and-Tags.txt",
      `Primary category: ${B.primary_category}\nSecondary categories: ${B.secondary_categories.join(", ")}\nAlternative categories: ${B.alternative_categories.join(", ")}\nTags: ${data.tags.join(", ")}\n`],
    ["07-Product-Screenshots/README-Screenshots.txt",
      "Genuine screenshots of the live jevexaai.com website captured 2026-12-24 in a clean guest browser state (no login, no private data; sample/demo datasets are labelled in the interfaces). Desktop captures are 1440x900, mobile captures 390x844, at actual viewport dimensions. PNG files are the original captures; WebP files are optimized previews at the same dimensions.\n"],
    ["10-SEO-and-Marketing/SEO-Content.txt",
      `SEO title: ${SEO.suggested_title}\nMeta description: ${SEO.suggested_meta_description}\nPrimary keywords: ${SEO.primary_keywords.join(", ")}\nSecondary keywords: ${SEO.secondary_keywords.join(", ")}\nLong-tail keywords: ${SEO.long_tail_keywords.join(", ")}\nBrand keywords: ${SEO.brand_keywords.join(", ")}\n`],
    ["10-SEO-and-Marketing/Marketing-Descriptions.txt",
      `Launch announcement:\n${SEO.launch_announcement}\n\nPress introduction:\n${SEO.press_introduction}\n\nShort brand introduction:\n${SEO.short_brand_introduction}\n\nPartnership introduction:\n${SEO.partnership_introduction}\n`],
    ["10-SEO-and-Marketing/Promotional-Headlines.txt",
      SEO.headlines.join("\n") + "\n\nCalls to action:\n" + SEO.calls_to_action.join("\n") + "\n"],
    ["10-SEO-and-Marketing/Social-Media-Copy.txt", SEO.social_descriptions.join("\n\n") + "\n"],
    ["12-Business-Contact/Contact-Information.txt",
      `JEVEXA AI\nWebsite: ${BASE}/\nMedia kit: ${BASE}/media-kit\nEmail (support, business, media, press, directory, partnership): support@jevexaai.com\nContact page: ${BASE}/contact\nLast updated: ${data.last_updated}\n`],
    ["README.txt",
      `JEVEXA AI — Official Media Kit\n==============================\n\nLast updated: ${data.last_updated}\nWebsite: ${BASE}/\nMedia kit: ${BASE}/media-kit\nMachine-readable JSON: ${BASE}/media-kit.json\nContact: support@jevexaai.com\n\nContents: brand information, product descriptions for directory character limits, directory submission profile (TXT/Markdown/JSON/CSV), official logos (SVG/PNG/WebP), brand icons, brand colours, product screenshots, promotional banners, brand guidelines (PDF/TXT), SEO and marketing copy, machine-readable data and contact information.\n\nAccuracy: six of the ten tools can be tried without sign-in; four require a free account. Do not claim automatic social publishing, automatic email sending, user counts, ratings or awards. Pricing source: ${BASE}/pricing.\n`]
  ];
}

const ZIP_FOLDER_BY_ASSET = [
  [/^assets\/logos\//, "04-Official-Logos/"],
  [/^assets\/icons\//, "05-Brand-Icons/"],
  [/^assets\/guidelines\//, "09-Brand-Guidelines/"],
  [/^assets\/banners\//, "08-Promotional-Banners/"],
  [/^assets\/screenshots\//, "07-Product-Screenshots/"],
  [/^downloads\/directory-submission-profile\.(txt|md|json|csv)$/, "03-Directory-Submission/"]
];

export function buildMediaKit(rootDir, distDir) {
  const data = JSON.parse(fs.readFileSync(path.join(rootDir, "media-kit.json"), "utf8"));
  for (const [key, limit] of Object.entries(DESCRIPTION_LIMITS)) {
    const text = data.descriptions[key];
    if (!text || text.length > limit) {
      throw new Error(`Media-kit description ${key} is ${text ? text.length : "missing"} chars, limit ${limit}`);
    }
  }
  const srcDir = path.join(rootDir, "media-kit-src");
  const staged = []; // paths relative to dist, e.g. media-kit/assets/logos/x.png
  for (const file of walk(srcDir)) {
    const rel = path.relative(srcDir, file).split(path.sep).join("/");
    const isB64 = rel.endsWith(".b64");
    const publicRel = "media-kit/" + (isB64 ? rel.slice(0, -4) : rel);
    const target = path.join(distDir, publicRel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (isB64) {
      fs.writeFileSync(target, Buffer.from(fs.readFileSync(file, "utf8"), "base64"));
    } else {
      fs.copyFileSync(file, target);
    }
    staged.push(publicRel);
  }
  // The production worker returns 404 for .md paths (docs-leak guard), so
  // also stage the Markdown directory profile with a .md.txt alias that
  // serves as text/plain. The ZIP keeps the proper .md filename.
  const mdProfile = "media-kit/downloads/directory-submission-profile.md";
  const mdAlias = mdProfile + ".txt";
  fs.copyFileSync(path.join(distDir, mdProfile), path.join(distDir, mdAlias));
  staged.push(mdAlias);
  fs.copyFileSync(path.join(rootDir, "media-kit.json"), path.join(distDir, "media-kit.json"));
  staged.push("media-kit.json");

  // Assets manifest from actual staged files.
  const manifestAssets = [];
  for (const rel of staged) {
    if (!rel.startsWith("media-kit/assets/") && !rel.startsWith("media-kit/downloads/")) continue;
    if (rel.endsWith(".md")) continue; // .md alias (.md.txt) is the served URL
    const buf = fs.readFileSync(path.join(distDir, rel));
    const ext = rel.split(".").pop().toLowerCase();
    const dims = imageDimensions(buf, ext);
    manifestAssets.push({
      name: path.basename(rel),
      category: rel.split("/")[2] || "downloads",
      format: ext,
      width: dims ? dims.width : null,
      height: dims ? dims.height : null,
      size_bytes: buf.length,
      url: `${BASE}/${rel}`,
      last_updated: data.last_updated
    });
  }
  const manifest = {
    brand: "JEVEXA AI", last_updated: data.last_updated,
    media_kit: `${BASE}/media-kit`, assets: manifestAssets
  };
  const manifestRel = "media-kit/assets-manifest.json";
  fs.writeFileSync(path.join(distDir, manifestRel), JSON.stringify(manifest, null, 2) + "\n");
  staged.push(manifestRel);

  // Complete ZIP.
  const zipEntries = textFilesForZip(data).map(([name, text]) => ({
    name: `JEVEXA-AI-Media-Kit/${name}`, data: Buffer.from(text, "utf8")
  }));
  for (const rel of staged) {
    const inner = rel.replace(/^media-kit\//, "");
    const folder = ZIP_FOLDER_BY_ASSET.find(([re]) => re.test(inner));
    if (!folder) continue;
    zipEntries.push({
      name: `JEVEXA-AI-Media-Kit/${folder[1]}${path.basename(inner)}`,
      data: fs.readFileSync(path.join(distDir, rel))
    });
  }
  zipEntries.push({
    name: "JEVEXA-AI-Media-Kit/11-Machine-Readable-Data/media-kit.json",
    data: fs.readFileSync(path.join(rootDir, "media-kit.json"))
  });
  zipEntries.push({
    name: "JEVEXA-AI-Media-Kit/11-Machine-Readable-Data/assets-manifest.json",
    data: Buffer.from(JSON.stringify(manifest, null, 2) + "\n", "utf8")
  });
  zipEntries.push({
    name: "JEVEXA-AI-Media-Kit/06-Brand-Colors/Brand-Colors.json",
    data: fs.readFileSync(path.join(distDir, "media-kit/assets/guidelines/brand-colors.json"))
  });
  zipEntries.push({
    name: "JEVEXA-AI-Media-Kit/06-Brand-Colors/Brand-Color-Reference.txt",
    data: fs.readFileSync(path.join(distDir, "media-kit/assets/guidelines/brand-color-reference.txt"))
  });
  zipEntries.sort((a, b) => a.name.localeCompare(b.name));
  const zip = buildZip(zipEntries);
  const zipRel = "media-kit/downloads/JEVEXA-AI-Official-Media-Kit.zip";
  fs.mkdirSync(path.dirname(path.join(distDir, zipRel)), { recursive: true });
  fs.writeFileSync(path.join(distDir, zipRel), zip);
  staged.push(zipRel);

  // Inject real ZIP size/count into the staged page.
  const pagePath = path.join(distDir, "media-kit.html");
  if (fs.existsSync(pagePath)) {
    const sizeLabel = zip.length >= 1024 * 1024
      ? `${(zip.length / 1024 / 1024).toFixed(2)} MB`
      : `${(zip.length / 1024).toFixed(1)} KB`;
    const page = fs.readFileSync(pagePath, "utf8")
      .replaceAll("__MK_ZIP_SIZE__", sizeLabel)
      .replaceAll("__MK_ZIP_FILES__", String(zipEntries.length));
    fs.writeFileSync(pagePath, page, "utf8");
  }

  // Extend the staged allowlist.
  const ignorePath = path.join(distDir, ".assetsignore");
  if (fs.existsSync(ignorePath)) {
    const dirs = new Set();
    for (const rel of staged) {
      const parts = rel.split("/");
      for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join("/"));
    }
    const extra = [...[...dirs].sort().map(d => `!/${d}/`),
                   ...staged.sort().map(f => `!/${f}`)].join("\n") + "\n";
    fs.appendFileSync(ignorePath, extra);
  }
  console.log(`Media kit: staged ${staged.length} files, ZIP ${zipEntries.length} entries, ${(zip.length / 1024).toFixed(1)} KB.`);
  return { staged, zipBytes: zip.length, zipEntries: zipEntries.length, manifestAssets: manifestAssets.length };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  buildMediaKit(rootDir, path.join(rootDir, "dist"));
}
