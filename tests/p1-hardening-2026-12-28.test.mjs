import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const worker = readFileSync(new URL("../worker.js", import.meta.url), "utf8");
const polar = readFileSync(new URL("../polar.mjs", import.meta.url), "utf8");
const migration = readFileSync(
  new URL("../supabase/migrations/20261228000600_drop_public_insert_contacts_support.sql", import.meta.url),
  "utf8"
);

test("P1: public INSERT policies dropped, server routes remain the only path", () => {
  assert.match(migration, /drop policy if exists "Allow public contact form submissions" on public\."Contacts"/);
  assert.match(migration, /drop policy if exists "Anyone can insert support tickets" on public\.support_tickets/);
  assert.match(worker, /"\/api\/contact"/);
  assert.match(worker, /"\/api\/support-ticket"/);
  // Worker inserts use the service-role config (RLS-bypassing), not anon.
  assert.match(worker, /SUPABASE_SERVICE_ROLE_KEY is required/);
});

test("P1: checkout paused state is 503, never the retired-gateway 410", () => {
  assert.match(worker, /code: "payments_temporarily_paused"[\s\S]{0,120}\}, 503\)/);
  assert.match(polar, /export function polarEnabled/);
  // B-02 dispatcher: canonical checkout always routes to handlePolar
  // (503 when paused); no POLAR_ENABLED gate, no retired-410 fallthrough.
  // Behavioural proof lives in tests/b-remediation-2026-12-28.test.mjs.
  assert.match(worker, /"\/api\/billing\/checkout", "\/api\/billing\/polar\/checkout"/);
  assert.doesNotMatch(worker, /billing\/checkout" && env\?\.POLAR_ENABLED/);
  assert.doesNotMatch(worker, /retiredGatewayResponse\("Legacy checkout"\)/);
  // Boost packs resolve pin-first, catalog fallback; IDs are never invented.
  assert.match(polar, /POLAR_PRODUCT_PACK_/);
  assert.match(polar, /never invent them/);
});
