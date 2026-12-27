import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const flagship = read("flagship.css");
const anim = read("flagship-anim.css");
const chat = read("chat-flagship.css");
const script = read("script.js");
const credits = read("credits.js");
const index = read("index.html");

test("premium layer: depth tokens, card animation, pricing emphasis", () => {
  assert.match(flagship, /r98 PREMIUM LAYER/);
  assert.match(flagship, /--jv-elev-2:/);
  assert.match(flagship, /body \.tool-launcher-card:hover\{transform:translateY\(-5px\)/);
  assert.match(flagship, /body \.tool-launcher-card::after\{[^}]*background:var\(--jv-accent\)/);
  assert.match(flagship, /body \.billing-toggle \.billing-btn\.active\{background:var\(--jv-accent\);color:#FFF/);
  assert.match(flagship, /body \.price-card\.popular,body \.pricing-card\.popular\{border:1\.5px solid var\(--jv-accent\)/);
  assert.match(flagship, /body \.social-handle\{[^}]*border-radius:999px/);
  assert.match(flagship, /body \.jevexa-support-btn\{border-radius:999px/);
  // Mobile blur stays off in premium layer.
  assert.match(flagship, /@media\(max-width:768px\)\{[\s\S]*backdrop-filter:none!important/);
});

test("hero orbit: owner reference cards, upright counter-rotation, pauses", () => {
  assert.match(index, /hero-orbit-title">Social Media Assistant</);
  assert.match(index, /hero-orbit-title">Mini CRM</);
  assert.match(index, /hero-orbit-title">Content Generation</);
  assert.match(anim, /@keyframes jvOrbit\{[\s\S]*rotate\(360deg\) translateX\(var\(--orbit-r\)\) rotate\(-360deg\)/);
  assert.match(anim, /body \.hero-orbit-card,body \.orb-orbit\{animation:var\(--anim\) var\(--dur\) linear infinite!important\}/);
  assert.match(anim, /animation-delay:-22s!important/);
  assert.match(anim, /#heroFeatureOrbit\.is-paused \.hero-orbit-card/);
  assert.match(anim, /@media\(prefers-reduced-motion:reduce\)\{[\s\S]*\.hero-orbit-card,body \.orb-orbit\{animation:none!important\}/);
  // Offscreen pause + true states in JS groups.
  assert.match(script, /IntersectionObserver/);
  assert.match(script, /title: 'Social Media Assistant', state: 'Guest Open'/);
  assert.match(script, /title: 'Mini CRM', state: 'Free Sign-In'/);
  assert.match(script, /title: 'Content Generation', state: 'Guest Open'/);
  // Mobile orbit radius smaller, no overlap.
  assert.match(anim, /@media\(max-width:768px\)\{[\s\S]*--orbit-r:116px/);
});

test("chatbot GPT pass: mobile drawer scrim, docked composer, settings sheet", () => {
  assert.match(chat, /r98 PREMIUM GPT-TARGET PASS/);
  assert.match(chat, /#chatbotWindow\.chat-history-open \.chat-model-top-btn\{opacity:0;pointer-events:none\}/);
  assert.match(chat, /#chatbotWindow\.chat-history-open::after\{[^}]*background:rgba\(0,0,0,\.55\)/);
  assert.match(chat, /#chatbotWindow \.chat-sidebar\.open\{width:min\(84vw,320px\)/);
  assert.match(chat, /margin-bottom:calc\(10px \+ env\(safe-area-inset-bottom\)\)/);
  assert.match(chat, /:is\(\.chat-plus-btn,\.chat-voice-btn,\.chat-send\)\{min-width:44px;min-height:44px/);
  assert.match(chat, /#chatbotWindow \.chat-custom-dialog\{width:100vw!important/);
  assert.match(chat, /height:var\(--vvh,100dvh\)!important/);
  // Long text grows via JS height var, capped.
  assert.match(chat, /height:var\(--chat-input-h,auto\)!important/);
  assert.match(credits, /--chat-input-h/);
  // Keyboard viewport code intact.
  assert.match(credits, /visualViewport/);
  assert.match(credits, /--keyboard-inset-bottom/);
});
