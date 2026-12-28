import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { calculateUsageCredits } from "../credit-policy.mjs";
const worker = fs.readFileSync(new URL("../worker.js", import.meta.url), "utf8");

test("r82 image flat charge 12/45, no token+2 for generated images", () => {
  const std = calculateUsageCredits({ tier: "lite", promptTokens: 100, completionTokens: 0, totalTokens: 100, generatedImages: 1, generatedImageCredits: 12, attachments: [{ type: "image/png" }], searches: 1 });
  assert.equal(std.credits, 12); // exactly flat: no tokens/attachment/search stacking
  assert.equal(std.extraSurcharge, 12);
  assert.equal(std.attachmentSurcharge, 0);
  assert.equal(std.totalTokens, 0); // SQL settle floor lands exactly on 12
  const qual = calculateUsageCredits({ tier: "ultra", promptTokens: 100, completionTokens: 0, totalTokens: 5000, generatedImages: 1, generatedImageCredits: 45 });
  assert.equal(qual.credits, 45);
  assert.equal(qual.extraSurcharge, 45);
  assert.equal(qual.totalTokens, 0);
  assert.equal(qual.providerTokens, 5000);
  assert.match(worker, /standard: Object\.freeze\(\{ credits: 12/);
  assert.match(worker, /quality: Object\.freeze\(\{ credits: 45/);
  assert.match(worker, /image_plan_required/);
  assert.match(worker, /IMAGE_GENERATION_KILL_SWITCH/);
  assert.match(worker, /black-forest-labs\/flux-3-image-klein/);
  assert.match(worker, /gemini-3\.1-flash-lite-image/);
  assert.doesNotMatch(worker, /gemini-3\.1-flash-image|gemini-3-pro-image/);
  assert.match(worker, /jevexa_image_claim/);
  assert.match(worker, /IMAGE_GLOBAL_DAILY_SPEND_CAP_USD = 2/);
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
