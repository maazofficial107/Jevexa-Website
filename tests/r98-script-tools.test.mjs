// r98 Area B regression tests: script.js / tools wiring / lazy chat payload.
// Covers M2 (lazy chat), M4 (boost banner leak), M5 + live gated-prompt
// defect, M9 (duplicate handlers / rapid toggles), M11 (Supabase CDN
// failure), M13 (annual fallback), D8 (crm/outreach init guards).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const script = readFileSync(new URL("../script.js", import.meta.url), "utf8");
const index = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const crm = readFileSync(new URL("../crm.js", import.meta.url), "utf8");
const outreach = readFileSync(new URL("../outreach.js", import.meta.url), "utf8");

function extractBlock(source, name) {
  const start = source.indexOf(`// [r98:${name}:start]`);
  const end = source.indexOf(`// [r98:${name}:end]`);
  assert.ok(start !== -1 && end > start, `marker block ${name} present`);
  return source.slice(start, end);
}

test("M2: chat CSS/JS are not eager in index.html", () => {
  assert.doesNotMatch(index, /<link[^>]+chat-flagship\.min\.css/);
  assert.doesNotMatch(index, /<script[^>]+credits\.min\.js/);
});

test("M2: script.js lazy-loads chat assets on intent, gated until styled", () => {
  const loader = extractBlock(script, "chat-lazy-loader");
  assert.match(loader, /\/assets\/chat-flagship\.min\.css\?v=r179-20270102&chat=5/);
  assert.match(loader, /\/assets\/js\/credits\.min\.js\?v=r179-20270102&chat=4/);
  // Intent preload: hover/focus/press of a chat entry.
  assert.match(loader, /'pointerover', 'focusin', 'pointerdown'/);
  assert.match(loader, /#chatbotToggle/);
  assert.match(loader, /data-jv-nav="chatbot"/);
  // Direct chat route is itself intent.
  assert.match(loader, /ai-\)\?chatbot/);
  // Styled-open gate + loading surface, no unstyled flash.
  assert.match(loader, /gateChatWindowUntilStyled/);
  assert.match(loader, /chat-assets-loading/);
  assert.match(loader, /aria-busy/);
  // Both open paths gate.
  assert.equal((script.match(/gateChatWindowUntilStyled\(\);/g) || []).length, 2);
  // Non-chat balance refresh must not pull the chat payload; history may.
  assert.match(loader, /__r98Stub: true/);
  assert.match(loader, /fetchBalance: async/);
  assert.match(loader, /refreshHistory: async/);
  assert.match(loader, /ensureChatAssets\(\{ css: false \}\)/);
  // Confirm dialog lazy-loads instead of silently cancelling.
  assert.match(script, /ensureChatAssets\(\{ css: false \}\)\.then\(ok => \{\s+if \(ok && typeof window\.openChatConfirmModal/);
});

test("live defect + M5: gated prompt renders inside open workspace, never floating", () => {
  const fnStart = script.indexOf("function showGatedToolSignInPrompt");
  const fn = script.slice(fnStart, script.indexOf("function openExactServiceWorkspace", fnStart));
  assert.doesNotMatch(fn, /gated-tool-prompt--floating/);
  const openIdx = fn.indexOf("openDialog");
  const overviewIdx = fn.indexOf("ssrOverview.appendChild(prompt)");
  const cardIdx = fn.indexOf("card.appendChild(prompt)");
  assert.ok(openIdx !== -1 && overviewIdx > openIdx && cardIdx > overviewIdx,
    "placement priority: open workspace > SSR overview > feature card");
  assert.match(fn, /\.tool-workspace\.open:not\(\[hidden\]\), #chatbotWindow\.open:not\(\[hidden\]\)/);
  assert.match(fn, /gated-tool-prompt--in-workspace/);
  assert.match(fn, /workspace-scroll-wrap/);
  assert.match(fn, /getElementById\('toolSsrOverview'\)/);
  // Dismiss ("Not now") is always present.
  assert.match(fn, /gated-tool-prompt-dismiss/);
  assert.match(fn, /dismiss\.addEventListener\('click', \(\) => \{[\s\S]*?jevexa_gate_dismissed_[\s\S]*?prompt\.remove\(\); \}\)/);
  // Stale in-workspace prompt is cleaned up when workspaces close.
  assert.match(script, /querySelectorAll\('\.gated-tool-prompt--in-workspace'\)/);
  // All 4 gated tools still route through the prompt; 6 guest tools stay open.
  for (const key of ["admin", "workflows", "crm", "outreach"]) {
    assert.match(script, new RegExp(`showGatedToolSignInPrompt\\('${key}'`));
  }
  assert.equal((script.match(/guestAccess: true/g) || []).length, 6);
  assert.equal((script.match(/guestAccess: false/g) || []).length, 4);
});

test("M4: stale checkout intent cleared on forgot/reset, summary suppressed in recovery", () => {
  assert.match(script, /plainAuthEntry = \/\^\\\/\(login\|signup\|forgot-password\|reset-password\)\$\//);
  // ?checkout= resume is preserved: clearing still requires no checkout param.
  assert.match(script, /!checkoutPattern\.test\(checkoutFromUrl\)/);
  assert.match(script, /inRecoveryView = authViewMode === 'forgot' \|\| authViewMode === 'recovery'/);
  assert.match(script, /const text = inRecoveryView \? '' : getCheckoutPlanSummaryText\(checkoutFromUrl\)/);
});

test("M11: Supabase CDN failure is surfaced, auth actions visibly disabled", () => {
  assert.match(script, /window\.__jevexaSupabaseCdnFailed === true/);
  assert.match(script, /Guest tools still work/); assert.match(script, /Connection problem — showing your saved account view/);
  assert.match(script, /surfaceSupabaseUnavailable\(\)/);
  for (const id of ["authSubmitButton", "authGoogleBtn", "authGithubBtn", "forgotResetSubmit"]) {
    assert.ok(script.includes(`'${id}'`), `${id} disabled on CDN failure`);
  }
  assert.match(script, /button\.disabled = true/);
  assert.match(script, /aria-disabled/);
});

test("M13: annual fallback yields exact truth values, never cents", () => {
  const block = extractBlock(script, "annual-pricing");
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  vm.runInContext(`${block}\nthis.__annualTotalFor = annualTotalFor;`, sandbox);
  const annualTotalFor = sandbox.__annualTotalFor;
  // annualPrice missing -> exact truth, not 278.40 / 470.40.
  assert.equal(annualTotalFor("starter", { monthlyPrice: 5 }), 48);
  assert.equal(annualTotalFor("pro", { monthlyPrice: 15 }), 144);
  assert.equal(annualTotalFor("business", { monthlyPrice: 29 }), 278);
  assert.equal(annualTotalFor("ultra", { monthlyPrice: 49 }), 470);
  assert.equal(annualTotalFor("max", { monthlyPrice: 29 }), 278);
  assert.equal(annualTotalFor("lite", { monthlyPrice: 5 }), 48);
  // Present annualPrice wins; unknown plan rounds to whole dollars.
  assert.equal(annualTotalFor("business", { monthlyPrice: 29, annualPrice: 278 }), 278);
  assert.equal(annualTotalFor("unknown", { monthlyPrice: 29 }), 278);
  // Both former cents-producing call sites now use the helper.
  assert.doesNotMatch(script, /monthlyPrice \* \(1 - PRICING_CONFIG\.annualDiscountRate\) \* 12\)\.toFixed\(2\)/);
  assert.doesNotMatch(script, /unitMonthly \* 12 \* \(1 - PRICING_CONFIG\.annualDiscountRate\)\)\.toFixed\(2\)/);
  // Prices unchanged: Batch C derives them from JEVEXA_TRUTH
  // (studio-truth.mjs) instead of duplicating literals here; exact values
  // are locked by tests/batch-c-frontend.test.mjs drift checks.
  assert.match(script, /JEVEXA_TRUTH\?\.plans/);
  assert.match(script, /monthlyPrice: plan\.monthlyPrice/);
  assert.match(script, /annualPrice: plan\.annualPrice/);
});

test("M9: bindSafe dedupes rebinds and rapid click toggles all land", () => {
  const block = extractBlock(script, "safe-interaction");
  const sandbox = { window: {}, reportInteractionError: () => {}, console };
  vm.createContext(sandbox);
  vm.runInContext(block, sandbox);
  const bind = sandbox.window.JEVEXA_SAFE_INTERACTION.bind;

  const listeners = [];
  const target = { addEventListener: (type, fn) => listeners.push([type, fn]) };
  let clicks = 0;
  const handler = () => { clicks += 1; };
  assert.equal(bind(target, "click", handler), true);
  assert.equal(bind(target, "click", handler), false, "exact rebind deduped");
  assert.equal(listeners.length, 1);
  const fire = () => listeners[0][1].call(target, {
    target: {}, currentTarget: target, preventDefault() {}
  });
  fire(); fire(); fire();
  assert.equal(clicks, 3, "rapid toggles are not dropped");

  // Async handlers stay busy-locked while pending.
  const asyncListeners = [];
  const asyncTarget = { addEventListener: (type, fn) => asyncListeners.push(fn) };
  let asyncCalls = 0;
  bind(asyncTarget, "click", () => { asyncCalls += 1; return new Promise(() => {}); });
  const fireAsync = () => asyncListeners[0].call(asyncTarget, {
    target: {}, currentTarget: asyncTarget, preventDefault() {}
  });
  fireAsync(); fireAsync();
  assert.equal(asyncCalls, 1, "second click dropped while async handler pending");

  // Submits keep the double-submit guard.
  const submitListeners = [];
  const submitTarget = { addEventListener: (type, fn) => submitListeners.push(fn) };
  let submits = 0;
  bind(submitTarget, "submit", () => { submits += 1; });
  const fireSubmit = () => submitListeners[0].call(submitTarget, {
    target: {}, currentTarget: submitTarget, preventDefault() {}
  });
  fireSubmit(); fireSubmit();
  assert.equal(submits, 1, "rapid double-submit still guarded");
});

test("D8: crm/outreach init guards, shared status, single-owner back/close", () => {
  for (const [name, source] of [["crm", crm], ["outreach", outreach]]) {
    assert.match(source, /let eventsInitialized = false;/, `${name} init flag`);
    assert.match(source, /if \(eventsInitialized\) return;\s+eventsInitialized = true;/, `${name} init guard`);
    assert.doesNotMatch(source, /window\.returnToStudio\(\)/, `${name} does not own navigation`);
    assert.match(source, /JEVEXA_SURFACE_TOOL_STATUS/, `${name} uses shared status surface`);
  }
  assert.match(script, /window\.JEVEXA_SURFACE_TOOL_STATUS = function/);
  // script.js remains the single Back/Close owner for both workspaces.
  assert.match(script, /bindAction\(document\.getElementById\('crmBackToStudio'\), 'click', \(\) => returnToStudio\(true\)\)/);
  assert.match(script, /bindAction\(document\.getElementById\('outreachWorkspaceClose'\), 'click', \(\) => returnToStudio\(true\)\)/);
});
