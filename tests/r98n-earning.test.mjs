import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validateTelemetryPayload, TELEMETRY_EVENTS } from "../telemetry.mjs";
const read = f => readFileSync(new URL("../" + f, import.meta.url), "utf8");

test("r98n boost: config async-resolves packs, click/checkout let through to backend", () => {
  assert.match(read("polar.mjs"), /export async function enabledPacksAsync/);
  assert.match(read("worker.js"), /boostPacks: await enabledPacksAsync\(env\)/);
  assert.match(read("boost.js"), /cardCheckoutAvailable === true/);
  assert.match(read("checkout.js"), /const isReady = \(\) => basePolarReady;/);
});

test("r98n image copy coming soon + webhook quota row + Polar disclosure", () => {
  const pricing = read("pricing.html"), index = read("index.html");
  assert.match(pricing, /Free 100 · Lite 1,000 · Pro 5,000 · Max 20,000 · Ultra 100,000/);
  assert.match(pricing, /image generation is <strong>coming soon<\/strong>/);
  assert.match(index, /image generation coming soon/);
  assert.match(read("script.js"), /redirected to Polar, our Merchant of Record/); // runtime pricing notice; static hero stays Polar-free per owner rule
  assert.match(read("llms.txt"), /Signed webhooks included/);
  assert.match(read("webhooks.js"), /Never send this secret itself/);
  assert.doesNotMatch(read("webhooks.js"), /Send it back as/);
});

test("r98n contact persists before email", () => {
  const w = read("worker.js");
  const seg = w.slice(w.indexOf("Persist first, then notify"), w.indexOf("handleSupportTicket"));
  assert.ok(seg.indexOf("/rest/v1/Contacts") < seg.indexOf("api.resend.com"));
  assert.match(seg, /contactOutcome\(\{ persisted, notified \}\)/); // E-07 fail-honest outcome
});

test("r98n telemetry funnel events privacy-safe", () => {
  for (const e of ["signup_completed", "upgrade_completed", "purchase_completed"])
    assert.ok(TELEMETRY_EVENTS.has(e), e);
  const req = new Request("https://jevexaai.com/api/telemetry/event", { headers: { "User-Agent": "Mozilla/5.0 Chrome/131" } });
  assert.ok(validateTelemetryPayload({ event: "purchase_completed", pack: "mini", outcome: "success" }, req).record);
  assert.ok(validateTelemetryPayload({ event: "signup_completed", plan: "free", outcome: "success", email: "x@y.z" }, req).error);
});
