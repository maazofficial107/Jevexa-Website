import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { calculateUsageCredits } from "../credit-policy.mjs";
const worker = fs.readFileSync(new URL("../worker.js", import.meta.url), "utf8");

test("r82 image flat charge 12/45, no token+2 for generated images", () => {
  const std = calculateUsageCredits({ tier: "lite", promptTokens: 100, completionTokens: 0, totalTokens: 100, generatedImages: 1, generatedImageCredits: 12 });
  assert.equal(std.extraSurcharge, 12);
  const qual = calculateUsageCredits({ tier: "ultra", promptTokens: 100, completionTokens: 0, totalTokens: 100, generatedImages: 1, generatedImageCredits: 45 });
  assert.equal(qual.extraSurcharge, 45);
  assert.match(worker, /standard: Object\.freeze\(\{ credits: 12/);
  assert.match(worker, /quality: Object\.freeze\(\{ credits: 45/);
  assert.match(worker, /image_plan_required/);
  assert.match(worker, /IMAGE_GENERATION_KILL_SWITCH/);
  assert.match(worker, /clean\.length > 1000/);
});

test("r82 copy truth: generated image 12/45, attachment +2 separate", () => {
  for (const f of ["../index.html", "../pricing.html"]) {
    const html = fs.readFileSync(new URL(f, import.meta.url), "utf8");
    assert.match(html, /image generation (is <strong>)?coming soon/i); // r98n flag OFF: planned 12/45, not sold as live
    assert.match(html, /Standard 12 credits/); assert.match(html, /Quality 45 credits/);
    assert.match(html, /image attachment \+2/);
  }
});
