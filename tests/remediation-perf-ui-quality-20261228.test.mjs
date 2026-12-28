import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = new URL("../", import.meta.url);
const read = (f) => fs.readFileSync(new URL(f, root), "utf8");

test("D: npm run check syntax-checks every root and scripts module", () => {
  const pkg = JSON.parse(read("package.json"));
  const check = pkg.scripts.check;
  const rootModules = fs.readdirSync(root).filter((n) => /\.(?:js|mjs)$/.test(n));
  const scriptModules = fs.readdirSync(new URL("scripts/", root))
    .filter((n) => n.endsWith(".mjs")).map((n) => `scripts/${n}`);
  assert.ok(rootModules.length > 20 && scriptModules.length > 5);
  for (const name of [...rootModules, ...scriptModules]) {
    assert.ok(check.includes(`node --check ${name}`), `check script omits ${name}`);
  }
});

test("D: esbuild is declared at the exact locked version the build loads", () => {
  const pkg = JSON.parse(read("package.json"));
  const lock = JSON.parse(read("package-lock.json"));
  const declared = pkg.devDependencies.esbuild;
  assert.ok(declared, "esbuild missing from devDependencies");
  assert.equal(lock.packages[""].devDependencies.esbuild, declared);
  assert.equal(lock.packages["node_modules/esbuild"].version, declared,
    "declared esbuild must match the locked hoisted copy (no silent drift)");
});

test("D: proof-video parts sort numerically and must be contiguous from 0", async () => {
  const { sortProofVideoParts } = await import("../scripts/build-assets.mjs");
  assert.deepEqual(
    sortProofVideoParts(["proof-video.b64.10", "proof-video.b64.2", "proof-video.b64.0",
      "proof-video.b64.1", "proof-video.b64.3", "proof-video.b64.4", "proof-video.b64.5",
      "proof-video.b64.6", "proof-video.b64.7", "proof-video.b64.8", "proof-video.b64.9"]),
    Array.from({ length: 11 }, (_, i) => `proof-video.b64.${i}`));
  assert.throws(() => sortProofVideoParts(["proof-video.b64.0", "proof-video.b64.2"]), /contiguous|missing/i);
  assert.throws(() => sortProofVideoParts(["proof-video.b64.0", "proof-video.b64.0"]), /duplicate|contiguous/i);
  assert.throws(() => sortProofVideoParts([]), /no proof-video/i);
  assert.throws(() => sortProofVideoParts(["proof-video.b64.x"]), /invalid/i);
});

test("D: dist reset removes stale files and refuses paths outside <root>/dist", async () => {
  const { resetDistDirectory } = await import("../scripts/build-assets.mjs");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jevexa-dist-"));
  try {
    const dist = path.join(tmp, "dist");
    fs.mkdirSync(path.join(dist, "old"), { recursive: true });
    fs.writeFileSync(path.join(dist, "old", "stale.html"), "stale");
    resetDistDirectory(dist, tmp);
    assert.deepEqual(fs.readdirSync(dist), []);
    assert.throws(() => resetDistDirectory(path.join(tmp, "elsewhere"), tmp), /refusing/i);
    assert.throws(() => resetDistDirectory(tmp, tmp), /refusing/i);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  // Staging actually uses the reset (no stale file survives a build).
  assert.match(read("scripts/build-assets.mjs"), /resetDistDirectory\(output\)/);
});

test("D: forced-colors and prefers-contrast support in chat CSS (bundle budget)", () => {
  for (const file of ["chat-flagship.css"]) {
    const css = read(file);
    assert.match(css, /@media \(forced-colors: active\)/, file);
    assert.match(css, /outline: 2px solid Highlight/, file);
    assert.match(css, /@media \(prefers-contrast: more\)/, file);
  }
});
