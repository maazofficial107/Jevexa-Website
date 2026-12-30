import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = f => readFileSync(new URL("../" + f, import.meta.url), "utf8");

test("r98o company truth grounded, no invented HQ/team", () => {
  const w = read("worker.js");
  assert.match(w, /sole proprietorship founded and owned by Muhammad Maaz, based in Yazman, Punjab, Pakistan/);
  assert.match(w, /NO US headquarters/);
  assert.match(w, /not publicly listed/);
  assert.match(w, /support@jevexaai\.com/);
});

test("r98o Roman Urdu detection + final language rule last", () => {
  const w = read("worker.js");
  assert.match(w, /kon\|kaun/);
  assert.match(w, /FINAL LANGUAGE RULE \(overrides memories/);
  assert.ok(w.indexOf("prompt += `\\n\\nFINAL LANGUAGE RULE") > w.indexOf("prompt += buildCountryContextPrompt(options"));
  assert.ok(w.indexOf("prompt += `\\n\\nFINAL LANGUAGE RULE") > w.indexOf("PERSISTENT USER MEMORIES"));
});

test("r98o signed-in never guest tries; session refresh + honest expiry", () => {
  const c = read("credits.js");
  assert.match(c, /JEVEXA_REFRESH_SESSION/);
  assert.match(c, /Your sign-in session expired/);
  const seg = c.slice(c.indexOf("r98o: a signed-in user"), c.indexOf("Bounded guest preview"));
  assert.ok(seg.indexOf("hasPersistedUser") >= 0 && seg.indexOf("session expired") >= 0);
});

test("r98o feature cards flat, no glow/gradient/lift", () => {
  const css = read("premium.css");
  const seg = css.slice(css.indexOf("r98o: Features cards"));
  assert.match(seg, /box-shadow: none !important/);
  assert.match(seg, /backdrop-filter: none !important/);
  assert.match(seg, /transform: none !important/);
  assert.match(seg, /@media \(max-width: 640px\)/);
});

test("r98o sidebar GPT pass flat neutral both themes", () => {
  const css = read("chat-flagship.css");
  const seg = css.slice(css.indexOf("r98o sidebar deep GPT pass"));
  assert.match(seg, /--jv-side-bg:#171717/);
  assert.match(seg, /data-chat-theme="light"\]\{--jv-side-bg:#f9f9f9/);
  assert.match(seg, /chat-history-row\.active[\s\S]*?--jv-side-selected/);
  assert.doesNotMatch(seg, /linear-gradient|radial-gradient|box-shadow:0 [1-9]/);
  assert.match(seg, /@media\(max-width:767px\)/);
});

test("r98o founder Muhammad Maaz prominent everywhere, no phone", () => {
  for (const f of ["index.html", "pricing.html", "about.html", "contact.html", "checkout.html"])
    assert.match(read(f), /Operated by <a href="\/about#founder"[^>]*><strong>Muhammad Maaz<\/strong><\/a> \(Sole Proprietorship\), Yazman, Punjab, Pakistan\./, f);
  assert.match(read("index.html"), /"founder": \{ "@id": "https:\/\/jevexaai\.com\/about#founder" \}/);
  assert.match(read("index.html"), /Built and owned by <strong>Muhammad Maaz<\/strong> \(Yazman, Punjab, Pakistan\)/);
  assert.match(read("index.html"), /name="author" content="Muhammad Maaz/);
  assert.match(read("llms.txt"), /Owner & Founder: Muhammad Maaz/);
  assert.match(read("media-kit.json"), /"founder_detail"/);
  for (const f of ["llms.txt", "media-kit.json"])
    assert.doesNotMatch(read(f), /7776107|\+92 3/);
});
