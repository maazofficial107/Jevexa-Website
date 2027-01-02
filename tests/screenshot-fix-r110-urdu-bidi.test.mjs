// r110 defect batch B: Urdu homepage bidi/translation regression tests.
// Defect: ".One Credit Wallet" heading, English paragraphs with Urdu
// fragments inserted mid-sentence, periods at line starts. Root cause:
// i18n.js translates per text node; split sentences (span/strong/a) never
// matched full-sentence keys, short fragments that did match were inserted
// into English runs inside an RTL paragraph, and the bidi algorithm then
// reordered the runs. Fix: dir="auto" on homepage marketing text blocks,
// unicode-bidi:plaintext/isolate in i18n-rtl.css, and the missing
// hero/trust/automation/tool-card/how/contact strings translated in
// i18n-urdu.js (split-sentence fragments as a logical sequence).
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const readAsset = (rel) => readFile(new URL(`../${rel}`, import.meta.url), "utf8");

async function loadUrdu() {
  const src = await readAsset("i18n-urdu.js");
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  return sandbox.window.JEVEXA_I18N_LOCALES.urdu;
}

// Text nodes exactly as the engine sees them: between tags, entities
// decoded for &amp;, whitespace collapsed, script/style/comments removed.
function textNodes(html) {
  const clean = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");
  const nodes = [];
  for (const m of clean.matchAll(/>([^<]+)</g)) {
    const t = m[1].replace(/&amp;/g, "&").replace(/&[a-z]+;/g, " ").replace(/\s+/g, " ").trim();
    if (t && /[A-Za-z]{2,}/.test(t)) nodes.push(t);
  }
  return [...new Set(nodes)];
}

test("r110 urdu: wallet heading fragments translate as one logical phrase", async () => {
  const dict = await loadUrdu();
  // DOM order "One" + "Credit Wallet." must read ایک کریڈٹ والیٹ۔ in RTL.
  assert.equal(dict["One"], "ایک");
  assert.equal(dict["Credit Wallet."], "کریڈٹ والیٹ۔");
  // Every fragment of the split wallet-summary sentence is covered, so no
  // English run is left inside the RTL paragraph to be reordered.
  for (const frag of ["Paid plans go up to", "15,000 credits/month",
    "— full plan detail is on the", "Pricing page",
    "balance for", "every tool"]) {
    assert.ok(frag in dict, `wallet fragment missing: ${frag}`);
    assert.notEqual(dict[frag], frag, `wallet fragment untranslated: ${frag}`);
  }
  assert.ok(dict["15,000 credits/month"].includes("15,000"), "credit number altered");
});

test("r110 urdu: hero, trust strip, automation, tool cards and how-it-works fully covered", async () => {
  const dict = await loadUrdu();
  const lines = (await readAsset("index.html")).split("\n");
  // Marketing homepage ranges (tool workspaces/chat are other surfaces;
  // samples/pricing/showcase/faq stay clean English via bidi isolation).
  const regions = [[222, 735], [2588, 2665]]; // r179: how-it-works section (bell markup shifted lines)
  const allowEnglish = new Set(["JEVEXA AI Studio"]); // brand, kept LTR
  for (const [a, b] of regions) {
    const nodes = textNodes(lines.slice(a - 1, b).join("\n"));
    const missing = nodes.filter((t) => !(t in dict) && !allowEnglish.has(t));
    assert.deepEqual(missing, [], `lines ${a}-${b} untranslated homepage strings`);
  }
});

test("r110 urdu: new strings are real Urdu, numbers and brand verbatim", async () => {
  const dict = await loadUrdu();
  const samples = [
    "Every workspace draws from the same balance. Boost top-ups add balance only — your plan decides which engines and features are unlocked.",
    "Pick a workspace to begin — guest tools open instantly, account tools unlock after free sign-in.",
    "Draft 3-step B2B email sequences and open them in Gmail Web (does not auto-send bulk email).",
    "Track your live credit balance, token-weighted deductions, and exportable transaction history across all connected AI tools."
  ];
  for (const key of samples) {
    assert.ok(key in dict, `missing: ${key}`);
    assert.match(dict[key], /[؀-ۿ]/, `not Urdu script: ${key}`);
  }
  for (const [k, v] of Object.entries(dict)) {
    assert.ok(!/[٠-٩۰-۹]/.test(v), `non-Latin digits in "${k}"`);
    for (const n of k.match(/\d[\d,]*\.?\d*/g) || []) {
      assert.ok(v.includes(n), `number ${n} altered in "${k}" -> "${v}"`);
    }
    if (k.includes("JEVEXA")) assert.ok(v.includes("JEVEXA"), `brand dropped in "${k}"`);
  }
});

test("r110 bidi: homepage marketing text blocks carry dir=auto", async () => {
  const html = await readAsset("index.html");
  // dir=auto kept on h1/h2 headings; p/li/h3/h4 rely on the RTL CSS
  // unicode-bidi:plaintext isolation (dir=auto there broke exact-markup
  // pins: unified footer, disclaimer, tool/sample cards).
  // V16 hero replaced the wallet title; h1 keeps dir=auto.
  assert.ok(html.includes('<h1 class="hero-title jv16-title" dir="auto">Do the work of a team.<br><span class="gradient-text">Pay for one workspace.</span></h1>'));
  const count = (html.match(/dir="auto"/g) || []).length;
  assert.ok(count >= 10, `expected dir=auto on marketing headings, got ${count}`);
  // Headings restructured so each fragment is a translatable whole phrase.
  assert.ok(html.includes('10 AI Tools. <span class="gradient-text">For Your Business.</span>'));
  assert.ok(html.includes('Ready to <span class="gradient-text">Automate?</span>'));
});

test("r110 bidi: rtl css isolates text blocks without overriding centred headings", async () => {
  const css = await readAsset("i18n-rtl.css");
  // plaintext: base direction from the block's own first strong character,
  // so untranslated English blocks stay clean LTR in an RTL page.
  assert.match(css, /unicode-bidi:\s*plaintext/);
  assert.match(css, /unicode-bidi:\s*isolate/);
  assert.match(css, /text-align:\s*start/);
  // Zero-specificity :where() wrapping keeps .section-title{text-align:center}
  // and other class rules winning over the bidi defaults.
  assert.match(css, /:where\(html\[dir="rtl"\]\) :where\(p, h1/);
  // Prices/credits in the homepage markup are untouched by this batch.
  const html = await readAsset("index.html");
  assert.ok(html.includes("15,000 credits/month"));
});
