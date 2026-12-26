// UltraMax slice D: CI workflow readiness + engines floor.
// The workflow lives in docs/ until the owner copies it to
// .github/workflows/ci.yml (integration cannot push workflow files, 403).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");

test("ultramax: CI workflow is production-ready and credential-free", () => {
  const ci = read("docs/ci-workflow.yml");
  assert.match(ci, /name: CI/);
  assert.match(ci, /on:\s*\n\s*push:/);
  assert.match(ci, /pull_request:/);
  assert.match(ci, /workflow_dispatch:/);
  // Least privilege, no credentials, nothing published.
  assert.match(ci, /permissions:\s*\n\s*contents: read/);
  assert.doesNotMatch(ci, /secrets\./);
  assert.doesNotMatch(ci, /deploy/i);
  assert.match(ci, /persist-credentials: false/);
  // Stale runs cancelled (except main), hung runs bounded.
  assert.match(ci, /concurrency:/);
  assert.match(ci, /cancel-in-progress:/);
  assert.match(ci, /timeout-minutes: 25/);
  // Pinned major actions, Node 22 LTS, lockfile-keyed npm cache.
  assert.match(ci, /actions\/checkout@v4/);
  assert.match(ci, /actions\/setup-node@v4/);
  assert.match(ci, /node-version: "22"/);
  assert.match(ci, /cache: npm/);
  assert.match(ci, /cache-dependency-path: package-lock\.json/);
  assert.match(ci, /run: npm ci/);
  // Browser E2E must never silently skip: Chrome resolved or job fails.
  assert.match(ci, /Resolve Chrome for browser tests/);
  assert.match(ci, /CHROME_PATH=/);
  assert.match(ci, /exit 1/);
  // npm test includes build:assets + check + full suite.
  assert.match(ci, /run: npm test/);
  // Committed assets must match build output.
  assert.match(ci, /git diff --exit-code -- assets\//);
});

test("ultramax: package.json engines floor matches wrangler 4 requirement", () => {
  const pkg = JSON.parse(read("package.json"));
  // wrangler 4.173.1 in package-lock.json declares node >=22.19.0.
  assert.equal(pkg.engines?.node, ">=22.19.0");
  const lock = JSON.parse(read("package-lock.json"));
  assert.equal(lock.packages["node_modules/wrangler"].engines.node, ">=22.19.0");
});

test("ultramax: build temp entry files are gitignored", () => {
  const ignore = read(".gitignore");
  assert.match(ignore, /^assets\/\.bundle-entry\.css$/m);
  assert.match(ignore, /^assets\/js\/\.studio-truth-entry\.js$/m);
});
