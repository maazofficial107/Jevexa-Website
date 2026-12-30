import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const exists = (p) => fs.existsSync(new URL(`../${p}`, import.meta.url));

test("minor polish: root favicon and security.txt staged from canonical sources", () => {
  const build = read("scripts/build-assets.mjs");
  assert.match(build, /"favicon\.ico": "assets\/favicon\.ico"/);
  assert.match(build, /"security\.txt": "\.well-known\/security\.txt"/);
  assert.match(build, /"\.well-known\/security\.txt": "\.well-known\/security\.txt"/);
  assert.match(build, /extraCopies\[file\] \|\| file/);
  assert.ok(exists("assets/favicon.ico"));
  // Build runs before tests (npm test), so dist must carry the root copies.
  if (exists("dist/.assetsignore")) {
    assert.ok(exists("dist/favicon.ico"), "dist/favicon.ico staged");
    assert.ok(exists("dist/security.txt"), "dist/security.txt staged");
    assert.ok(exists("dist/.well-known/security.txt"), "dist/.well-known/security.txt staged");
    const ignore = read("dist/.assetsignore");
    for (const entry of ["!/favicon.ico", "!/security.txt", "!/.well-known/security.txt"])
      assert.ok(ignore.includes(entry), `.assetsignore missing ${entry}`);
  }
});

test("minor polish: security.txt fields are accurate, nothing invented", () => {
  const txt = read(".well-known/security.txt");
  assert.match(txt, /^Contact: mailto:support@jevexaai\.com$/m);
  assert.match(txt, /^Canonical: https:\/\/jevexaai\.com\/\.well-known\/security\.txt$/m);
  assert.match(txt, /^Preferred-Languages: en$/m);
  const expires = txt.match(/^Expires: (.+)$/m);
  assert.ok(expires, "Expires present");
  assert.ok(new Date(expires[1]).getTime() > Date.now(), "Expires in future");
  assert.ok(!/BEGIN PGP|Encryption:/.test(txt), "no invented PGP/encryption claim");
});

test("minor polish: worker dotfile guard exempts only security.txt", () => {
  const worker = read("worker.js");
  assert.match(worker, /decodedPath !== "\/\.well-known\/security\.txt"/);
  assert.match(worker, /\/\^\\\/\\\.\/\.test\(decodedPath\)/);
});

test("minor polish: cookie-policy alias and media-kit canonical redirect", () => {
  const worker = read("worker.js");
  assert.match(worker, /"\/cookie-policy": "\/privacy-policy#cookies"/);
  assert.match(read("privacy-policy.html"), /id="cookies"/);
  // Fragment-safe redirect URL building (query before fragment).
  assert.match(worker, /targetPath\.split\("#"\)/);
  // /media-kit in canonical pages => /media-kit/ and /media-kit.html 301 to it.
  const pages = worker.match(/const CANONICAL_HTML_PAGES = new Set\(\[([\s\S]*?)\]\);/);
  assert.ok(pages && pages[1].includes('"/media-kit"'), "/media-kit canonical page");
  assert.match(read("scripts/build-assets.mjs"), /ASSET_VERSION = "r143-20261231"/);
});
