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

test("V16 hero chips: 10 services, wave/flag motion, reduced-motion off", () => {
  // V16 chips replaced the orbit cards (owner approved).
  assert.equal((index.match(/data-jv16-svc=/g) || []).length, 10, "10 service chips");
  for (const name of ["AI Chat", "Content Generation", "Document OCR", "Social Media",
    "Business Analytics", "Data Management", "Team Admin", "Workflow Automation",
    "Mini CRM", "Email & Outreach"])
    assert.ok(index.includes(`data-jv16-svc=`) && index.includes(name), name);
  assert.match(index, /id="jv16Panel"/);
  assert.match(anim, /@keyframes jv16Wave/);
  assert.match(anim, /\.jv16-chip\.on\{[^}]*animation:jv16Flag/);
  assert.match(anim, /@media\(prefers-reduced-motion:reduce\)\{\.jv16-chip[\s\S]*?animation:none!important\}/);
  // True access states in the demo data: 6 guest + 4 account services.
  const animJs = read("flagship-anim.js");
  assert.equal((animJs.match(/"k": "guest"/g) || []).length, 6, "6 guest services");
  assert.equal((animJs.match(/"k": "acct"/g) || []).length, 4, "4 account services");
  assert.match(animJs, /GUEST OPEN — TRY NOW/);
  assert.match(animJs, /FREE ACCOUNT SERVICE/);
  assert.match(animJs, /IntersectionObserver/);
  // Mobile chips shrink instead of overflowing.
  assert.match(anim, /@media\(max-width:480px\)\{\.jv16-chip\{font-size:12\.5px/);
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
