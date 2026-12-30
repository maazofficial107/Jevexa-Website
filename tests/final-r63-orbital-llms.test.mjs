import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("r63: orbital hero cards cannot overlap (geometry guard)", () => {
  const css = read("flagship.css");
  assert.match(css, /\.hero-orbit-card\{width:min\(176px,42cqw\)!important\}/);
  assert.match(css, /#heroFeatureOrbit\{--hero-orbit-x:min\(132px,31cqw\)\}/);
  // Sampled-phase pairwise check with the shipped geometry (W=176,H=72,X=132,Y=128).
  const pts = [[0,0,-1,.92],[.25,1,0,1],[.5,0,1,.88],[.75,-1,0,1],[1,0,-1,.92]];
  const pos = (f) => { f %= 1;
    for (let i = 0; i < 4; i++) { const a = pts[i], b = pts[i+1];
      if (a[0] <= f && f <= b[0]) { const t = (f - a[0]) / (b[0] - a[0]);
        return [(a[1] + (b[1]-a[1])*t) * 132, (a[2] + (b[2]-a[2])*t) * 128, a[3] + (b[3]-a[3])*t]; } } };
  for (let k = 0; k < 2400; k++) {
    const ps = [0, 1/3, 2/3].map(d => pos(k/2400 + d));
    for (let i = 0; i < 3; i++) for (let j = i+1; j < 3; j++) {
      const ow = 176 * (ps[i][2] + ps[j][2]) / 2 - Math.abs(ps[i][0] - ps[j][0]);
      const oh = 72 * (ps[i][2] + ps[j][2]) / 2 - Math.abs(ps[i][1] - ps[j][1]);
      assert.ok(!(ow > 0 && oh > 0), `orbit overlap at phase ${k/2400}`);
    }
  }
});

test("r63: llms.txt present, staged, and pricing-accurate", () => {
  const llms = read("llms.txt");
  for (const s of ["100 one-time welcome", "1,000 credits/month", "3,500 credits/month",
    "7,500 credits/month", "15,000 credits/month", "$48/year", "$144/year", "$278/year",
    "$470/year", "support@jevexaai.com", "media-kit.json"])
    assert.ok(llms.includes(s), `llms.txt missing ${s}`);
  assert.ok(!llms.includes("278.40") && !llms.includes("470.40"));
  assert.match(read("scripts/build-assets.mjs"), /"llms\.txt"/);
  assert.match(read("scripts/build-assets.mjs"), /ASSET_VERSION = "r139-20261230"/);
});
