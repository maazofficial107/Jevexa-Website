import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const read = p => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const credits = read("credits.js"), turnstile = read("turnstile.js"),
  flagship = read("flagship.css"), data = read("data-mgmt.js"),
  worker = read("worker.js"), doc = read("MODEL_ROUTING.md");
test("P4-01 no verifying text; blank widget size-checked", () => {
  assert.equal((credits.match(/textContent = 'Verifying security check…'/g)||[]).length, 0);
  assert.match(turnstile, /rect\.width >= 100 && rect\.height >= 40/);
  assert.match(turnstile, /blank-widget-recreate/);
});
test("P4-02 chips reserve FAB width on mobile", () => {
  assert.match(flagship, /\.jv16-chips\{padding-right:64px\}/);
});
test("P4-03 MODEL_ROUTING matches E-01 code", () => {
  assert.match(doc, /Pro \(Smart\):\*\* `gemini-3\.8-flash`/);
  assert.match(doc, /Ultra \(Expert\):\*\* `gemini-4-carbon`/);
  assert.doesNotMatch(doc, /Max \/ Ultra:\*\* `gemini-4-carbon`/);
});
test("P4-04 PK local phone auto-normalizes front+back", () => {
  assert.match(data, /preset === 'pk' \|\| preset === 'international'\) && \/\^03/);
  assert.match(worker, /preset === "pk" \|\| preset === "international"\) && \/\^03/);
});
test("P4-05 locked tools strip homepage sections", () => {
  assert.match(worker, /LOCKED_TOOL_CANONICALS/);
  assert.match(worker, /stripHomepageSections\(html, \["automation-studio", "features"/);
});
