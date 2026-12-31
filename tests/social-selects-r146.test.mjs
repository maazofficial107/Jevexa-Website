import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (p) => fs.readFileSync(new URL("../" + p, import.meta.url), "utf8");
const html = read("index.html");
const animCss = read("flagship-anim.css");

// Owner 2026-12-31 + parent live check: Social Media Assistant at 100% zoom
// truncated Tone "Professional & Authoritative" -> "Professional & Author"
// and Goal "Max Comments & Discussion" -> "Max Comments & Dis" in equal
// half-width columns of the 420px setup pane; Closing Question placeholder
// was cut mid-word. Full selected values must stay readable, same design.

test("r146 social selects: long-value column gets the larger share", () => {
  const r146 = animCss.slice(animCss.indexOf("r146 social selects"));
  assert.ok(r146.length > 0, "r146 CSS block exists");
  // Setup pane widened within balance so two columns have real room.
  assert.match(r146, /#socialWorkspace \.tool-workspace-grid\{grid-template-columns:minmax\(380px,460px\) minmax\(0,1fr\)!important\}/);
  // Tone column wider than Platform; Goal column wider than Closing Note.
  assert.match(r146, /\.crm-form-row:has\(#socialTone\)\{grid-template-columns:minmax\(0,\.8fr\) minmax\(0,1\.2fr\)\}/);
  assert.match(r146, /\.crm-form-row:has\(#socialGoal\)\{grid-template-columns:minmax\(0,1\.15fr\) minmax\(0,\.85fr\)\}/);
  // Select/input text a touch smaller, tighter padding, same components.
  assert.match(r146, /#socialWorkspace select,#socialWorkspace input\[type="text"\]\{font-size:12\.5px;padding:8px 10px\}/);
  // Stacked layouts restored below desktop widths.
  assert.match(r146, /@media\(max-width:900px\)\{\s*#socialWorkspace \.tool-workspace-grid\{grid-template-columns:minmax\(0,1fr\)!important\}/);
  assert.match(r146, /@media\(max-width:640px\)\{\s*#socialWorkspace \.crm-form-row:has\(#socialTone\),#socialWorkspace \.crm-form-row:has\(#socialGoal\)\{grid-template-columns:minmax\(0,1fr\)\}/);
  // Scoped to this page only.
  assert.doesNotMatch(r146, /#contentWorkspace|#ocrWorkspace|#analyticsWorkspace|#crmWorkspace/);
});

test("r146 social selects: option values/labels unchanged, placeholder fits", () => {
  // Values and full labels are the product truth — display fix only.
  assert.match(html, /<option value="professional">Professional &amp; Authoritative<\/option>/);
  assert.match(html, /<option value="engagement">Max Comments &amp; Discussion<\/option>/);
  // r150 (M3 preset trap fix): no preset is pre-selected — the placeholder
  // is the default so choosing any preset (incl. re-choosing) always fires.
  assert.match(html, /<option value="">-- Choose a preset --<\/option>/);
  assert.match(html, /<option value="product_launch">Product Launch Announcement<\/option>/);
  assert.doesNotMatch(html, /<option value="product_launch" selected>/);
  // Placeholder shortened so it is never cut mid-word in the narrow column.
  assert.match(html, /id="socialCta" placeholder="e\.g\. Your thoughts\?"/);
  assert.doesNotMatch(html, /placeholder="e\.g\. Drop your thoughts below!"/);
});
