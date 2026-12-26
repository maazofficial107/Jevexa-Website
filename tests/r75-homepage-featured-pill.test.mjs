// r75 regression: homepage "Featured plan" pill overlapped the Pro heading.
// Root cause: flagship-anim.css (loaded after bundle.min.css on the homepage
// only) set .popular-badge{position:relative}, which kept the bundle's
// top:16px/right:16px offsets and shifted the in-flow pill down over the
// heading. /pricing was fine because its badge is static in-flow.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

const flagshipCss = readFileSync("flagship.css", "utf8");
const animCss = readFileSync("flagship-anim.css", "utf8");
const indexHtml = readFileSync("index.html", "utf8");

test("homepage popular card reserves pill space and pins badge absolute", () => {
  assert.match(flagshipCss, /\.price-card\.popular\{padding-top:60px\}/);
  assert.match(
    flagshipCss,
    /\.popular \.popular-badge\{position:absolute\}/,
    "badge must be pinned absolute with higher specificity than flagship-anim"
  );
});

test("flagship-anim never makes the pill relative (offset overlap)", () => {
  assert.doesNotMatch(animCss, /\.popular-badge\{position:relative/);
  assert.match(animCss, /\.popular-badge\{position:absolute/);
});

test("homepage Pro card markup keeps badge before heading", () => {
  const card = indexHtml.match(
    /price-card glass popular[^>]*data-pricing-plan="pro"[\s\S]*?<h3>Pro<\/h3>/
  );
  assert.ok(card, "homepage Pro popular card found");
  assert.match(card[0], /popular-badge[\s\S]*Featured plan/);
});

test("built bundle carries the pinned badge rule", () => {
  if (!existsSync("dist/assets/bundle.min.css")) return;
  const bundle = readFileSync("dist/assets/bundle.min.css", "utf8");
  assert.match(
    bundle,
    /\.popular \.popular-badge\{position:absolute\}/
  );
  assert.match(bundle, /\.price-card\.popular\{padding-top:60px\}/);
});
