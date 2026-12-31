// Batch D (Phases 13-15): CI workflow, docs truth, telemetry migration
// contract, founder-photo visibility. Behavioural where feasible: the
// telemetry ingest/server-record paths are exercised with mocks, and the
// SQL allowlist is cross-checked against the Worker's own event sets.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  TELEMETRY_EVENTS,
  TELEMETRY_SERVER_ONLY_EVENTS,
  handleTelemetryIngest,
  recordServerTelemetryEvent,
  validateTelemetryPayload
} from "../telemetry.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), "utf8");

// ---------------------------------------------------------------- CI ----
test("batch D: real CI workflow exists, credential-free, tests + dry-run build", () => {
  const ci = read(".github/workflows/ci.yml");
  assert.match(ci, /^name: CI$/m);
  assert.match(ci, /on:\s*\n\s*push:/);
  assert.match(ci, /pull_request:/);
  assert.match(ci, /workflow_dispatch:/);
  assert.match(ci, /permissions:\s*\n\s*contents: read/);
  assert.match(ci, /persist-credentials: false/);
  assert.doesNotMatch(ci, /secrets\./);
  // No literal deploy step: the dry run goes through package.json "build"
  // (build:assets + wrangler dry run), which needs no credentials.
  assert.doesNotMatch(ci, /deploy/i);
  assert.match(ci, /actions\/checkout@v4/);
  assert.match(ci, /actions\/setup-node@v4/);
  // Node floor from package.json engines >=22.19.0; "22" = latest 22.x.
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.engines.node, ">=22.19.0");
  assert.match(ci, /node-version: "22"/);
  assert.match(ci, /cache: npm/);
  assert.match(ci, /cache-dependency-path: package-lock\.json/);
  // Lockfile exists, so installs are exact (npm ci), never floating.
  assert.ok(fs.existsSync(path.join(repoRoot, "package-lock.json")));
  assert.match(ci, /run: npm ci/);
  assert.match(ci, /run: npm test/);
  assert.match(ci, /run: npm run build/);
  assert.match(pkg.scripts.build, /wrangler deploy --dry-run/);
  // Browser E2E must fail loudly, never silently skip.
  assert.match(ci, /Resolve Chrome for browser tests/);
  assert.match(ci, /CHROME_PATH=/);
  assert.match(ci, /exit 1/);
  // Committed assets must match build output; dist/ is generated/ignored.
  assert.match(ci, /git diff --exit-code -- assets\//);
  assert.match(read(".gitignore"), /^dist\/$/m);
  // Stale suite-size comment is gone.
  assert.doesNotMatch(ci, /879 tests/);
});

test("batch D: docs/ci-workflow.yml fallback body is identical to the real workflow", () => {
  const bodyOf = (text) => text.slice(text.indexOf("name: CI"));
  assert.equal(bodyOf(read("docs/ci-workflow.yml")),
    bodyOf(read(".github/workflows/ci.yml")),
    "fallback copy drifted from .github/workflows/ci.yml");
  assert.doesNotMatch(read("docs/ci-workflow.yml"), /879 tests/);
});

// --------------------------------------------------------------- docs ----
test("batch D: retired/stale docs carry banners pointing at current truth", () => {
  for (const file of ["RAPIDGATEWAY_SETUP.md"]) {
    const head = read(file).slice(0, 600);
    assert.match(head, /RETIRED/, file);
    assert.match(head, /Polar is\s*\n?>?\s*the live checkout route/, file);
    assert.match(head, /410/, file);
  }
  for (const file of ["TEST_SUMMARY.md", "SAAS_SETUP_AND_RELEASE.md"]) {
    const head = read(file).slice(0, 700);
    assert.match(head, /STALE/, file);
    assert.match(head, /POLAR\.md/, file);
    assert.match(head, /supabase\/migrations\/README\.md/, file);
  }
});

test("batch D: POLAR.md states 8 subscription + 3 Boost = 11 products", () => {
  const polar = read("POLAR.md");
  assert.match(polar, /eight pinned subscription product IDs \(4 plans x monthly\/annual\)/);
  assert.match(polar, /11 Polar products in total/);
  // Canonical prices/credits unchanged.
  for (const row of ["| Lite (starter) | 5 | 48 | 1,000 |",
                     "| Pro | 15 | 144 | 3,500 |",
                     "| Max (business) | 29 | 278 | 7,500 |",
                     "| Ultra | 49 | 470 | 15,000 |"]) {
    assert.ok(polar.includes(row), row);
  }
});

test("batch D: migrations README states 47 numbered, #1-#44 applied, #45/#46/#47 prepared not applied", () => {
  const readme = read("supabase/migrations/README.md");
  assert.match(readme, /\*\*47 numbered migrations\*\*/);
  assert.match(readme, /#1–#44 are all\s+applied/);
  assert.match(readme, /20261231000300_crm_email_flagship/);
  assert.match(readme, /20261231000400_workflow_persistence/);
  assert.match(readme, /#45 guest device\+IP claim\s+and #46 team invites prepared, NOT applied/);
  assert.match(readme, /renumbered\s+to #45/);
  assert.match(readme, /#46[\s\S]{0,160}20261231000600/);
  assert.match(readme, /#46 team invites prepared, NOT applied[\s\S]{0,160}verified backup/);
  assert.match(readme, /#29[\s\S]{0,160}applied/);
  assert.match(readme, /never re-apply/);
  assert.match(readme, /Admin MFA recovery codes: hash-only/);
  assert.match(readme, /20261228000700_grant_policy_hygiene\.sql/);
  assert.match(readme, /20261228000800_legacy_gateway_cleanup\.sql/);
  assert.match(readme, /20261228000900_admin_mfa_recovery_codes\.sql/);
});

// ----------------------------------------------------------- telemetry ----
const MIG34 = "supabase/migrations/20261228000400_telemetry_server_events.sql";

test("batch D: migration 34 extends the Supabase allowlist to every server-only event", () => {
  const sql = read(MIG34);
  // Prerequisite-checked, after #33, registers itself, idempotent shapes.
  assert.match(sql, /version = '20261228000300'/);
  assert.match(sql, /insert into public\.applied_migrations/);
  assert.match(sql, /'20261228000400'/);
  assert.match(sql, /on conflict \(version\) do nothing/);
  assert.match(sql, /create or replace function public\.jevexa_telemetry_record/);
  assert.match(sql, /create or replace function public\.jevexa_telemetry_summary/);
  assert.match(sql, /drop constraint %I/);
  assert.match(sql, /add constraint site_telemetry_daily_event_type_check/);
  // Every Worker event (client + server-only) is in the SQL allowlist,
  // in both the check constraint and the record function.
  for (const event of TELEMETRY_EVENTS) {
    const occurrences = sql.split(`'${event}'`).length - 1;
    assert.ok(occurrences >= 2, `${event} appears ${occurrences}x in migration 34`);
  }
  for (const event of TELEMETRY_SERVER_ONLY_EVENTS) {
    assert.ok(sql.includes(`'${event}'`), event);
  }
  // Summary totals the Worker admin merge already expects.
  for (const key of ["signupsCompleted", "upgradesCompleted",
                     "purchasesCompleted", "checkoutReturned"]) {
    assert.ok(sql.includes(`'${key}'`), key);
  }
  // Guest events stay blocked: no emitter/definition yet (documented).
  assert.doesNotMatch(sql, /'guest_try'|'first_success'/);
  assert.match(sql, /guest_try \/ first_success/);
  // Service-role only, like the original telemetry functions.
  assert.match(sql, /grant execute on function public\.jevexa_telemetry_record\(jsonb\) to service_role/);
  assert.doesNotMatch(sql, /grant execute[^;]*to (anon|authenticated)/);
});

function ingestDeps(body) {
  return {
    config: () => ({}),
    rpc: async () => ({ ok: true }),
    read: async () => ({ body }),
    allowRateLimit: () => true,
    json: (payload, status = 200) => ({ payload, status })
  };
}
const browserRequest = () => new Request("https://jevexaai.com/api/telemetry/event", {
  method: "POST",
  headers: { "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36" }
});

test("batch D behaviour: public ingest rejects server-only and guest events from browsers", async () => {
  const env = { JEVEXA_TELEMETRY_ENABLED: "true" };
  for (const event of TELEMETRY_SERVER_ONLY_EVENTS) {
    const res = await handleTelemetryIngest(
      browserRequest(), env, ingestDeps({ event, path: "/pricing" }));
    assert.equal(res.status, 403, event);
    assert.match(res.payload.error, /server-recorded only/);
  }
  for (const event of ["guest_try", "first_success"]) {
    const res = await handleTelemetryIngest(
      browserRequest(), env, ingestDeps({ event, path: "/" }));
    assert.equal(res.status, 400, `${event} stays blocked`);
  }
  // Ordinary client event still accepted (telemetry off = accepted, not recorded).
  const ok = await handleTelemetryIngest(
    browserRequest(), {}, ingestDeps({ event: "pricing_view", path: "/pricing" }));
  assert.equal(ok.status, 202);
  assert.equal(ok.payload.recorded, false);
});

test("batch D behaviour: server recording sends aggregate-only payload, no PII/session", async () => {
  const calls = [];
  const env = { JEVEXA_TELEMETRY_ENABLED: "true" };
  const deps = {
    config: () => ({}),
    rpc: async (cfg, fn, args) => { calls.push({ fn, args }); return { ok: true }; }
  };
  const res = await recordServerTelemetryEvent(
    env, "purchase_completed", { plan: "lite", cycle: "monthly", path: "/checkout" }, deps);
  assert.equal(res.recorded, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].fn, "jevexa_telemetry_record");
  const record = calls[0].args.p;
  assert.equal(record.event, "purchase_completed");
  assert.equal(record.plan, "lite");
  assert.equal(record.session_hash, null);
  assert.deepEqual(Object.keys(record).sort(),
    ["cycle", "day", "device_class", "event", "outcome", "pack", "path",
     "plan", "referrer_host", "session_hash"]);
  // Non-server events and disabled telemetry record nothing.
  assert.equal((await recordServerTelemetryEvent(env, "page_view", {}, deps)).recorded, false);
  assert.equal((await recordServerTelemetryEvent({}, "signup_completed", {}, deps)).recorded, false);
  assert.equal(calls.length, 1);
});

test("batch D behaviour: payload validator strips nothing into PII fields", () => {
  const req = browserRequest();
  const bad = validateTelemetryPayload(
    { event: "page_view", path: "/", email: "a@example.com" }, req);
  assert.match(bad.error, /Unsupported telemetry field/);
  const good = validateTelemetryPayload(
    { event: "checkout_submit", path: "/checkout?plan=lite", plan: "lite" }, req);
  assert.equal(good.record.path, "/checkout");
  assert.equal(good.record.plan, "lite");
});

// ------------------------------------------------------- founder photo ----
test("batch D: founder photo never visible on any root page or media kit", () => {
  const pages = fs.readdirSync(repoRoot).filter((f) => f.endsWith(".html"));
  assert.ok(pages.includes("media-kit.html") && pages.includes("about.html"));
  for (const page of pages) {
    const html = read(page);
    assert.doesNotMatch(html, /<img[^>]+founder/i, `${page} img founder`);
    assert.doesNotMatch(html, /property="og:image"[^>]*founder/i, `${page} og founder`);
    assert.doesNotMatch(html, /name="twitter:image"[^>]*founder/i, `${page} twitter founder`);
    assert.doesNotMatch(html, /url\([^)]*founder/i, `${page} css founder`);
    // founder-photo URLs may exist ONLY inside JSON-LD schema (about.html).
    const withoutSchema = html.replace(
      /<script type="application\/ld\+json">[\s\S]*?<\/script>/g, "");
    assert.doesNotMatch(withoutSchema, /founder-photo/, `${page} visible founder-photo`);
  }
  assert.doesNotMatch(read("media-kit.json"), /founder-photo/);
  // Build no longer stages the dead dist/assets/founder copy; the Worker
  // /founder-photo/ route (schema/sitemap only) is the single source.
  const build = read("scripts/build-assets.mjs");
  assert.doesNotMatch(build, /"founder\/muhammad-maaz/);
  assert.doesNotMatch(build, /"assets\/founder"/);
  assert.match(read("worker.js"), /\/founder-photo\//);
});
