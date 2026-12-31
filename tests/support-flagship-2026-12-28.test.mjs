import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import worker, { generateContextualSupportResponse } from "../worker.js";
import {
  supportDeterministicReply,
  guardSupportReply,
  detectSupportLanguage,
  SUPPORT_TRUTH_PROMPT
} from "../support-knowledge.mjs";
import { PLANS_TRUTH, BOOST_PACKS } from "../studio-truth.mjs";

const read = f => fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const OPTS = { imageEnabled: false, webhooksEnabled: true };
const ask = q => supportDeterministicReply(q, OPTS);

// Regression 2026-12-28: owner asked support "owner name?" and the LLM
// invented "Jevexa AI is owned by Jevexa Technologies Pvt. Ltd."
// Truth: Owner/Founder Muhammad Maaz, sole proprietorship, Yazman.
test("support flagship: owner/founder answers are exact in EN, Roman Urdu, Urdu + adversarial", () => {
  for (const q of [
    "owner name?",
    "Who is the founder of JEVEXA?",
    "Who owns Jevexa?",
    "Is Jevexa a US company?",
    "Are you a Pvt Ltd company?",
    "Where is JEVEXA based?",
    "jevexa ka owner kon hai?",
    "Kya ye US company hai?",
    "Pvt Ltd hai kya?",
    "malik kon hai?",
    "مالک کون ہے؟",
    "کمپنی کہاں سے ہے؟"
  ]) {
    const a = ask(q);
    assert.ok(a, q);
    assert.match(a, /Muhammad Maaz|محمد معاذ/, `${q} -> ${a}`);
    assert.match(a, /sole proprietorship/i, `${q} -> ${a}`);
    assert.match(a, /Yazman|یزمان/, `${q} -> ${a}`);
    assert.doesNotMatch(a, /owned by Jevexa Technologies/i, q);
  }
  // Language mirroring.
  assert.match(ask("jevexa ka owner kon hai?"), /hain|nahi hai/);
  assert.match(ask("مالک کون ہے؟"), /[\u0600-\u06FF]/);
  // Worker entry point agrees (this is what /api/support/ai serves).
  assert.match(generateContextualSupportResponse("owner name?"), /Muhammad Maaz/);
});

test("support flagship: LLM guard replaces invented entity, prompt carries owner truth", () => {
  const bad = "Owner: Jevexa AI is owned by Jevexa Technologies Pvt. Ltd.";
  const fixed = guardSupportReply(bad, "en");
  assert.match(fixed, /Muhammad Maaz/);
  assert.match(fixed, /not a Pvt\. Ltd\./);
  assert.equal(guardSupportReply("Lite is $5/mo.", "en"), "Lite is $5/mo.");
  assert.match(SUPPORT_TRUTH_PROMPT, /sole proprietorship founded and owned by Muhammad Maaz/);
  assert.match(SUPPORT_TRUTH_PROMPT, /NOT a Pvt\. Ltd\./);
  assert.match(SUPPORT_TRUTH_PROMPT, /never guess/i);
  const workerSrc = read("worker.js");
  assert.match(workerSrc, /supportDeterministicReply\(message, supportOpts\)/);
  assert.match(workerSrc, /guardSupportReply\(sanitizeSupportReply/);
  assert.match(workerSrc, /\$\{SUPPORT_TRUTH_PROMPT\}/);
});

test("support flagship: plan/boost/seat/search numbers match studio-truth", () => {
  const fmt = n => n.toLocaleString("en-US");
  for (const plan of Object.values(PLANS_TRUTH)) {
    const a = ask(`${plan.name} plan price and credits?`);
    assert.ok(a, plan.name);
    const credits = plan.key === "free" ? plan.welcomeCredits : plan.monthlyCredits;
    assert.ok(a.includes(fmt(credits)), `${plan.name} credits ${credits}: ${a}`);
    assert.ok(a.includes((plan.key === "ultra"
      ? "250 roster entries (not 250 login accounts"
      : `${plan.teamSeats} team seats (owner included)`)), `${plan.name} seats: ${a}`);
    if (plan.key !== "free") {
      assert.ok(a.includes(`$${plan.monthlyPrice}/mo`), `${plan.name} monthly: ${a}`);
      assert.ok(a.includes(`$${plan.annualPrice}/yr`), `${plan.name} annual: ${a}`);
      assert.match(a, /reset monthly/, `${plan.name} monthly reset: ${a}`);
    }
  }
  const boost = ask("What are the Boost top-up packs?");
  for (const pack of Object.values(BOOST_PACKS)) {
    assert.ok(boost.includes(fmt(pack.credits)) && boost.includes(`$${pack.cents / 100}`), boost);
  }
  assert.match(boost, /never expire while your account is active/);
  const seats = ask("How many seats and what do seats mean?");
  assert.match(seats, /Free 3 · Lite 5 · Pro 15 · Max 50/);
  assert.match(seats, /250 roster entries \(not 250 login accounts/);
  assert.match(seats, /copy-link invite only — no email is sent/);
  assert.match(seats, /links their own account/);
  const search = ask("What are the Live Web Search limits?");
  assert.match(search, /Pro 15\/day · Max 50\/day · Ultra 150\/day/);
  assert.match(search, /\+2 credits per search/);
  assert.match(search, /Free\/Lite — not included/);
});

test("support flagship: guidance battery (EN + Roman Urdu) answers first with next steps", () => {
  const cases = [
    ["How do I cancel my subscription?", /Manage Subscription/, /Polar billing portal/, /end of the paid period/],
    ["subscription cancel karna hai", /Manage Subscription/, /Polar billing portal/, /renew nahi hogi/],
    ["Can I get a refund?", /7 days/, /10%/, /\/refund-policy/],
    ["refund kaise milega?", /7 din/, /10%/, /\/refund-policy/],
    ["Can I get a refund for a Boost pack?", /non-refundable once delivered/, /750/, /7 days/],
    ["payment fail ho gaya", /Polar checkout/, /card/, /support@jevexaai\.com/],
    ["My card was declined at checkout", /Polar/, /failed payment does not activate/i, /Never send card details/],
    ["login nahi ho raha, password bhool gaya", /Forgot password/, /100 welcome credits/, /kabhi/],
    ["I forgot my password", /Forgot password/, /spam/, /Never/],
    ["image generation hai?", /coming soon/, /Standard 12/, /Quality 45/],
    ["Is image creation available?", /coming soon — not available yet/, /no credits are charged/, /\/pricing/],
    ["webhooks quota kitna hai?", /100,000/, /Failed deliveries/, /bina credits/],
    ["How do credits work? What does a failed run cost?", /1 credit = 1,000 tokens/, /Failed runs cost 0/, /100 free welcome credits/],
    ["credits kaise charge hote hain?", /1 credit = 1,000 tokens/, /Failed run par 0/, /document\/PDF \*\*\+1\*\*/],
    ["Which tools need sign-in?", /6 Guest-Accessible Tools/, /4 Sign-In Required Tools/, /not all 10/],
    ["tools bina sign in ke konsay hain?", /6 guest tools/, /4 Sign-In Required Tools/, /100 welcome credits/],
    ["konsa plan best hai?", /Free \(\$0\)/, /Ultra \(\$49\/mo/, /\/pricing/],
    ["annual vs monthly farq kya hai?", /20%/, /reset/, /Lite/],
    ["I need human support", /Muhammad Maaz directly/, /support@jevexaai\.com/, /24 hours/],
    ["human se baat karni hai", /Muhammad Maaz se direct/, /support@jevexaai\.com/, /kabhi nahi/],
    ["Is my data safe?", /HTTPS/, /Polar/, /\/privacy-policy/],
    ["Do you have reviews?", /no customer reviews yet/, /illustrative samples/, /100 welcome credits/],
    ["reasoning levels batao", /Instant & Low/, /Extended/, /Jevexa Expert \(8\.0x\)/],
    ["my password is hunter2", /do not share/i, /never ask for your password/, /Forgot password/],
    ["How do I upgrade to Pro?", /Manage Subscription/, /proration/, /do not buy a second subscription/],
    ["Where is my invoice and tax receipt?", /Polar/, /taxes/, /Manage Subscription/],
    ["Delete my account and export my data", /30 days/, /support@jevexaai\.com/, /Never send your password/]
  ];
  for (const [q, ...patterns] of cases) {
    const a = ask(q);
    assert.ok(a, `no deterministic answer: ${q}`);
    for (const pattern of patterns) assert.match(a, pattern, `${q} -> ${a}`);
    assert.doesNotMatch(a, /owned by Jevexa Technologies|24\/7/, q);
  }
  // Image flag ON flips the answer honestly; unknown flag defers to server.
  assert.match(supportDeterministicReply("image generation?", { imageEnabled: true }), /available on paid plans/);
  assert.equal(supportDeterministicReply("image generation?", {}), null);
  // Unknown questions are not invented — caller uses LLM + truth prompt.
  assert.equal(ask("How do I write a poem about rain?"), null);
  assert.equal(detectSupportLanguage("jevexa ka owner kon hai?"), "roman_urdu");
  assert.equal(detectSupportLanguage("مالک کون ہے؟"), "urdu");
  assert.equal(detectSupportLanguage("owner name?"), "en");
});

test("support flagship: /api/support/ai serves owner truth without any LLM key", async () => {
  for (const message of ["owner name?", "jevexa ka owner kon hai?", "refund policy kya hai?"]) {
    const res = await worker.fetch(new Request("https://jevexa.test/api/support/ai", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message })
    }), {});
    assert.equal(res.status, 200, message);
    const body = await res.json();
    assert.ok(typeof body.reply === "string" && body.reply.length > 20, message);
    assert.doesNotMatch(body.reply, /owned by Jevexa Technologies/i, message);
    if (message.includes("owner")) assert.match(body.reply, /Muhammad Maaz/, message);
  }
});

test("support flagship: client shares the same truth module; widget UI is clean + unclipped", () => {
  const support = read("support.js");
  assert.match(support, /JEVEXA_SUPPORT_KNOWLEDGE/);
  assert.match(support, /jevexaSupportKnowledgeReply\(message\) \|\| jevexaPlanPricingReply\(message\)/);
  assert.match(support, /data-support-chip/);
  assert.match(support, /support-retry-btn/);
  const build = read("scripts/build-assets.mjs");
  assert.match(build, /support-knowledge\.mjs/);
  assert.match(build, /"credits\.js", "social\.js", "support\.js"/);
  const html = read("index.html");
  assert.match(html, /data-support-chip="How do I cancel or get a refund\?"/);
  assert.match(html, /Contact Human Support<\/strong> reaches Muhammad Maaz directly/);
  assert.doesNotMatch(html, /1-credit usage/);
  // Exactly one AI disclaimer inside the Support panel, under the input.
  const panel = html.slice(html.indexOf('id="supportModal"'), html.indexOf('id="jevexaSupportBtn"'));
  assert.equal((panel.match(/Jevexa AI can make mistakes\. Verify important information\./g) || []).length, 1);
  assert.match(panel, /class="support-ai-disclaimer"[^>]*>Jevexa AI can make mistakes\. Verify important information\. <a href="\/disclaimer">Disclaimer<\/a>/);
  assert.ok(panel.indexOf('id="supportAiForm"') < panel.indexOf('support-ai-disclaimer'), "disclaimer sits under the input");
  const css = read("flagship-anim.css");
  assert.match(css, /#supportModal\{place-items:safe center\}/);
  assert.match(css, /#supportModal \.support-modal-card\{[^}]*max-height:min\(760px,100%\)!important/);
  assert.match(css, /#supportModal \.support-ai-phase\{[^}]*background:none;border:0/);
  assert.match(css, /#supportModal \.support-ai-input button\{background:var\(--jv-accent/);
  assert.match(css, /support-keyboard-open/);
  // No false entity anywhere in support surfaces.
  for (const f of ["support-knowledge.mjs", "support.js", "index.html"]) {
    assert.doesNotMatch(read(f), /Jevexa Technologies Pvt/i, f);
  }
});
