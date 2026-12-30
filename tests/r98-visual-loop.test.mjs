import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const flagship = read("flagship.css");
const anim = read("flagship-anim.css");
const chat = read("chat-flagship.css");
const script = read("script.js");

test("theme truth: default dark, light only by user choice", () => {
  assert.match(script, /localStorage\.getItem\('jevexaTheme'\) \|\| 'dark'/);
  // OS preference alone must not flip marketing light (visual-loop root cause).
  assert.doesNotMatch(flagship, /prefers-color-scheme:\s*light/);
  assert.doesNotMatch(anim, /prefers-color-scheme:\s*light/);
  assert.match(flagship, /html\[data-jevexa-theme="light"\] \{/);
  assert.match(flagship, /--text:#171717/);
});

test("contrast both themes: logo, pricing, notices, workspace", () => {
  assert.match(flagship, /body \.logo-text\{[^}]*color:var\(--jv-text\)/);
  assert.match(flagship, /price-card,\.pricing-card\) :is\(h3/);
  assert.match(flagship, /pricing-pause-notice[\s\S]*?color:var\(--jv-text\)!important/);
  assert.match(flagship, /body \.tool-workspace :is\(input,textarea,select\)\{[^}]*color:var\(--jv-text\)!important/);
  assert.match(flagship, /jv-rail-link:is\(\.active/);
});

test("config banner overlays below nav, never pushes content (r147)", () => {
  // r147 loading-flash fix: in-flow banner pushed content down on late
  // sign-in errors (CLS 0.044-0.106); fixed overlay under the navbar.
  assert.match(flagship, /app-config-error,#staticPreviewNotice\)\{\s*position:fixed!important;top:76px/);
  assert.doesNotMatch(flagship, /app-config-error,#staticPreviewNotice\)\{\s*position:relative/);
});

test("hero premium orbit (owner reference), wallet ring readable", () => {
  assert.match(anim, /@keyframes jvOrbit/);
  assert.match(anim, /rotate\(360deg\) translateX\(var\(--orbit-r\)\) rotate\(-360deg\)/);
  assert.match(anim, /body \.hero-orbit-card,body \.orb-orbit\{animation:var\(--anim\) var\(--dur\) linear infinite!important\}/);
  assert.match(anim, /prefers-reduced-motion:reduce\)\{[\s\S]*?\.hero-orbit-card,body \.orb-orbit\{animation:none!important\}/);
  assert.match(anim, /body \.jv-wallet-ring-num\{color:var\(--jv-text\)\}/);
});

test("mobile support compact, chat composer aligned", () => {
  assert.match(flagship, /@media\(max-width:768px\)\{[\s\S]*?jevexa-support-btn\{width:48px/);
  assert.match(chat, /@media\(max-width:767px\)\{[\s\S]*?chat-input-area textarea\{height:38px!important/);
  assert.match(chat, /chat-signin-prompt\{margin:14px 0 10px!important/);
});

test("reveal never leaves content invisible", () => {
  const premium = read("premium.js");
  const animJs = read("flagship-anim.js");
  assert.match(premium, /addEventListener\('hashchange', sweep\)/);
  assert.match(animJs, /addEventListener\('hashchange', sweep\)/);
  assert.match(flagship, /prefers-reduced-motion:reduce\)\{\[data-aos\],\[data-jv-reveal\],\.px-reveal-pending\{opacity:1!important/);
});
