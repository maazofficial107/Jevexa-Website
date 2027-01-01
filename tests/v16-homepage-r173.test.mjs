import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const index = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
const css = fs.readFileSync(new URL("../flagship-anim.css", import.meta.url), "utf8");
const js = fs.readFileSync(new URL("../flagship-anim.js", import.meta.url), "utf8");
const pricing = fs.readFileSync(new URL("../pricing.html", import.meta.url), "utf8");

test("V16 live workspace hero is the homepage hero", () => {
  assert.match(index, /Do the work of a team\.<br>/);
  assert.match(index, /Pay for one workspace\./);
  assert.match(index, /id="jv16Panel"/);
  assert.equal((index.match(/data-jv16-svc=/g) || []).length, 10);
  assert.match(index, /OUR 10 SERVICES — TAP TO TRY/);
  assert.match(index, /data-hero-primary-cta/);
});

test("V16 demo is illustrative, stable and reduced-motion safe", () => {
  assert.match(css, /\.jv16-ai\{[^}]*height:184px/);
  assert.match(css, /prefers-reduced-motion:reduce/);
  assert.match(js, /IntersectionObserver/);
  assert.match(js, /visibilitychange/);
});

test("pricing claims match backend truth wording", () => {
  for (const page of [index, pricing]) {
    assert.match(page, /\+2 credits per search query/);
    assert.match(page, /Non-refundable once delivered/);
  }
  assert.match(index, /Jevexa Fast as a guest — Smart, Deep and Expert engines unlock on paid plans/);
  assert.doesNotMatch(index, /across Jevexa Fast, Smart, Deep and Expert engines/);
});
