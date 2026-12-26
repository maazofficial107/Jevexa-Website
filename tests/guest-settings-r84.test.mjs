import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
test("r84 guest language/tone settings actually reach guest prompt, personal fields excluded", () => {
  const credits = fs.readFileSync(new URL("../credits.js", import.meta.url), "utf8");
  const worker = fs.readFileSync(new URL("../worker.js", import.meta.url), "utf8");
  assert.match(credits, /customSettings: \(\(\) => \{ const s = getActiveCustomSettings\(\); return \{ language: s\.language, tone: s\.tone, behavior: s\.behavior, codeDepth: s\.codeDepth \}; \}\)\(\)/);
  assert.equal((worker.match(/customSettings: parsed\.customSettings \? \{ language:/g) || []).length, 2);
  assert.doesNotMatch(worker, /GUEST PREVIEW FACTS[\s\S]{0,200}aboutUser/);
});
