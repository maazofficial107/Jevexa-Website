import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("flagship design system tokens and layer are in the bundle pipeline", () => {
  const css = read("flagship.css");
  for (const token of ["--jv-bg:#171717", "--jv-bg2:#1C1C1C", "--jv-surface:#212121",
    "--jv-purple:#8B5CF6", "--jv-blue:#315BFF", "--jv-cyan:#22D3EE",
    "--jv-text:#F8FAFC", "--jv-muted:#A5B0CC", "--jv-border:#252D50"]) {
    assert.ok(css.replace(/\s+/g, "").includes(token.replace(/\s+/g, "")), token);
  }
  assert.match(css, /prefers-reduced-motion/);
  assert.match(css, /:focus-visible/);
  const build = read("scripts/build-assets.mjs");
  assert.match(build, /ASSET_VERSION = "r179-20270102"/);
  assert.match(build, /flagshipCss/);
  assert.ok(build.indexOf("${iconsCss}") < build.indexOf("${flagshipCss}"), "flagship layer must load last");
});

test("homepage flagship hero is truthful and hooks are preserved", () => {
  const index = read("index.html");
  assert.match(index, /<body data-page="home" class="flagship-home">/);
  assert.match(index, /Do the work of a team\.<br>/);
  assert.match(index, /Pay for one workspace\./);
  assert.match(index, /<title>JEVEXA \| AI Automation Tools &amp; Workflow Studio<\/title>/);
  // V16 hero panel + 10 service chips replaced flagship-preview wallet.
  assert.match(index, /id="jv16Panel"/);
  assert.equal((index.match(/data-jv16-svc=/g) || []).length, 10);
  assert.match(index, /flagship-trust-strip/);
  for (const href of ["/tools/ai-chatbot", "/tools/content-generator", "/tools/ocr-extractor",
    "/tools/social-media-assistant", "/tools/business-analytics", "/tools/data-management",
    "/tools/team-admin", "/tools/workflow-automation", "/tools/mini-crm", "/tools/outreach-generator"]) {
    assert.ok(index.includes(`href="${href}"`), href);
  }
  assert.doesNotMatch(index, /50K\+|Trusted by 50|Unlimited credits|GPT-4o|Claude 3\.5|Gemini 1\.5/);
  assert.match(index, /id="toolsLauncherGrid"/);
  assert.match(index, /id="authCheckoutPlanSummary"/);
  assert.match(index, /id="supportModal"/);
});
