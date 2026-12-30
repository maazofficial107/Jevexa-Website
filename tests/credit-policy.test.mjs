import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {calculateUsageCredits, computeCreditsExact, generationRange, rates, addOns, thinkingCeilings} from "../credit-policy.mjs";
import {ACTIVE_THINKING, planAllows} from "../platform-config.mjs";
import {cleanSocialPost, extractSocialCues} from "../social-copy.mjs";
import worker from "../worker.js";
import {verification} from "./credit-fixtures.mjs";

test("usage counts provider reasoning once, including when only component counts are available", () => {
  const base = {tier:"pro", promptTokens:600, completionTokens:400, thinkingTokens:100};
  assert.equal(calculateUsageCredits({...base, reasoningIncluded:true}).credits, 2.5);
  assert.equal(calculateUsageCredits({...base, totalTokens:1000}).credits, 2.5);
  assert.equal(calculateUsageCredits({...base, totalTokens:1100}).credits, 2.75);
  assert.equal(calculateUsageCredits({...base, searches:2, documents:2}).credits, 8.75);
  // Generated image with no explicit quality charge floors at the
  // Standard 12 (audit 16), never the +2 attachment surcharge.
  assert.equal(calculateUsageCredits({totalTokens:1, generatedImages:1}).credits, 12);
  assert.equal(calculateUsageCredits({totalTokens:1, webSearch:true}).credits, 0.1);
  assert.equal(calculateUsageCredits({executed:false, generatedImages:2, searches:1}).credits, 0);
});

test("local and cloud social copy omit instructions and retain explicit tags and paragraph breaks", () => {
  const topic = "Write a short LinkedIn post about Lahore coffee for Rs 180. Add 3 hashtags. Keep it professional. Do not invent facts. #Roast_PK #AI #Price";
  const cues = extractSocialCues(topic);
  assert.equal(cues.clean, "Lahore coffee for Rs 180.");
  const result = cleanSocialPost({post_body:topic + "\n\nOpen on Friday!", hashtags:["#Write", "#Coffee", "#AI"]}, topic);
  assert.equal(result.post_body, "Lahore coffee for Rs 180.\n\nOpen on Friday!");
  for (const tag of ["#Roast_PK", "#AI", "#Price"]) {
    assert.ok(cues.hashtags.includes(tag));
    assert.ok(result.hashtags.includes(tag));
  }
  assert.equal(result.hashtags.includes("#Write"), false);
  assert.equal(cleanSocialPost({post_body:"Keep it professional."}, topic), null);
});

test("guest AI requests with no challenge never reach a provider or consume a slot", async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error("unexpected external request"); };
  for (const [tool, body] of [["chat",{message:"hello"}],["content",{topic:"Coffee",type:"blog",length:"short",tone:"friendly"}]]) {
    const res = await worker.fetch(new Request("https://jevexaai.com/api/guest/" + tool, {
      method:"POST", headers:{"CF-Connecting-IP":"192.0.2.74","Content-Type":"application/json"}, body:JSON.stringify(body)
    }), {...verification, JEVEXA_ENVIRONMENT:"production"});
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, "turnstile_failed");
  }
  assert.equal(calls, 0);
});

test("built tool pages have one active workspace, a disclaimer and no obsolete pricing labels", async () => {
  const html = await readFile("dist/index.html","utf8");
  const routes = new Set([...html.matchAll(/href="(\/tools\/[\w-]+)"/g)].map(m => m[1]));
  assert.equal(routes.size, 10);
  const asset = () => new Response(html, {headers:{"Content-Type":"text/html"}});
  for (const route of routes) {
    const res = await worker.fetch(new Request("https://jevexaai.com" + route), {ASSETS:{fetch:asset}});
    const page = await res.text();
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("Content-Type"), "text/html; charset=utf-8");
    assert.equal(page.match(/class="tool-workspace"|id="chatbotWindow"/g)?.length, 1, route);
    assert.ok(page.includes('<template id="aiNotice">'), route);
    assert.equal(page.match(/class="ai-disclaimer"/g)?.length, 1, route);
    assert.ok(page.includes('<p class="ai-disclaimer">Jevexa AI can make mistakes. Verify important information.</p>'), route);
    assert.doesNotMatch(page, /\bcr\b|18\.0x|\bmin\s+4\b|(?<![\d,])500\s+tokens/i);
  }
});

test("thinkingCeilings match the approved matrix incl. DB aliases and guest", () => {
  assert.deepEqual({...thinkingCeilings}, {
    guest: "low", free: "low", starter: "medium", lite: "medium",
    pro: "high", business: "high", max: "high", ultra: "maximum"
  });
  assert.ok(Object.isFrozen(thinkingCeilings));
  // Derived, not a second hardcoded matrix: every level at/below the
  // ceiling is allowed for the plan, every level above it is not.
  for (const [plan, ceiling] of Object.entries(thinkingCeilings)) {
    const ceilingIndex = ACTIVE_THINKING.findIndex(level => level.id === ceiling);
    ACTIVE_THINKING.forEach((level, index) => {
      assert.equal(planAllows(plan === "guest" ? "free" : plan, level.minPlan), index <= ceilingIndex,
        `${plan} vs ${level.id}`);
    });
  }
});

test("generationRange: Pro example — 1,000 input = 2.5, full 1,000+1,000 = 5.0 inside range", () => {
  const range = generationRange({tier: "pro", inputTokens: 1000});
  assert.equal(range.inputCredits, 2.5);
  assert.equal(range.low, 2.5);
  assert.equal(range.outputTokens, 1000);
  assert.equal(range.reasoningAllowance, 0);
  assert.equal(range.high, 5);
  const settled = calculateUsageCredits({tier: "pro", promptTokens: 1000, completionTokens: 1000}).credits;
  assert.equal(settled, 5);
  assert.ok(range.low <= settled && settled <= range.high);
});

test("generationRange: engine output caps and reasoning allowances per level", () => {
  assert.equal(generationRange({tier: "lite"}).outputTokens, 550);
  assert.equal(generationRange({tier: "pro"}).outputTokens, 1000);
  assert.equal(generationRange({tier: "max"}).outputTokens, 1600);
  assert.equal(generationRange({tier: "ultra"}).outputTokens, 2400);
  // Engine ids resolve to the same engines as internal tier keys.
  assert.deepEqual(generationRange({tier: "core", inputTokens: 1000}),
    generationRange({tier: "lite", inputTokens: 1000}));
  assert.deepEqual(generationRange({tier: "deep-ultra", inputTokens: 1000}),
    generationRange({tier: "ultra", inputTokens: 1000}));
  for (const [level, allowance] of [["instant", 0], ["low", 512], ["medium", 1536], ["high", 3072], ["maximum", 6144]]) {
    assert.equal(generationRange({thinkingLevel: level}).reasoningAllowance, allowance, level);
  }
  // Legacy aliases resolve like the rest of the platform.
  assert.equal(generationRange({thinkingLevel: "off"}).reasoningAllowance, 0);
  assert.equal(generationRange({thinkingLevel: "standard"}).reasoningAllowance, 1536);
  assert.equal(generationRange({thinkingLevel: "max"}).reasoningAllowance, 6144);
  // Jevexa Deep multiplier is 5, Ultra 8: 1,000 input tokens = 5 / 8 credits.
  assert.equal(generationRange({tier: "max", inputTokens: 1000}).inputCredits, 5);
  assert.equal(generationRange({tier: "ultra", inputTokens: 1000}).inputCredits, 8);
  assert.equal(generationRange({tier: "lite", inputTokens: 1000}).inputCredits, 1);
});

test("generationRange: minimum, search, grounding and attachment add-ons", () => {
  // Empty/tiny generations still respect the 0.10 successful-run minimum
  // in low/high, while inputCredits stays the raw token component.
  const empty = generationRange({});
  assert.equal(empty.inputCredits, 0);
  assert.equal(empty.low, 0.1);
  assert.ok(empty.high > empty.low);
  assert.equal(generationRange({inputTokens: 10}).inputCredits, 0.01);
  assert.equal(generationRange({inputTokens: 10}).low, 0.1);
  // webSearch defaults to one query (+2); explicit queries scale it and
  // imply search even without the flag.
  assert.equal(generationRange({webSearch: true}).searchCredits, 2);
  assert.equal(generationRange({queries: 3}).searchCredits, 6);
  assert.equal(generationRange({webSearch: true, queries: 3}).searchCredits, 6);
  assert.equal(generationRange({}).searchCredits, 0);
  // Grounding tokens count as input only when search is on.
  assert.equal(generationRange({tier: "pro", inputTokens: 1000, groundingTokens: 2000}).inputCredits, 2.5);
  assert.equal(generationRange({tier: "pro", inputTokens: 1000, webSearch: true, groundingTokens: 2000}).inputCredits, 7.5);
  // Image +2, document +1, in both bounds.
  const withFiles = generationRange({tier: "pro", inputTokens: 1000,
    attachments: [{type: "image/png"}, {type: "application/pdf"}, {type: "text/plain"}]});
  assert.equal(withFiles.attachmentCredits, 4);
  assert.equal(withFiles.low, 6.5);
  assert.equal(withFiles.high, 9);
  // Invalid numeric inputs degrade to safe defaults instead of
  // NaN/negative ranges; an unknown tier fails closed (audit 17).
  const junk = generationRange({thinkingLevel: "nope", inputTokens: -5,
    attachments: "nope", queries: -1, groundingTokens: 1.5});
  assert.equal(junk.inputCredits, 0);
  assert.equal(junk.low, 0.1);
  assert.equal(junk.outputTokens, 550);
  assert.equal(junk.reasoningAllowance, 0);
  assert.ok(junk.low <= junk.high);
  assert.throws(() => generationRange({tier: "nope"}), /Unknown credit tier/);
  assert.throws(() => calculateUsageCredits({tier: "nope", totalTokens: 1000}), /Unknown credit tier/);
  assert.throws(() => computeCreditsExact(1000, "nope"), /Unknown credit tier/);
});

test("existing policy exports and behaviour are unchanged", () => {
  assert.deepEqual({...rates}, {lite: 1, pro: 2.5, max: 5, ultra: 8});
  assert.deepEqual({...addOns}, {search: 2, image: 2, document: 1});
  assert.equal(computeCreditsExact(1000, "pro"), 2.5);
  assert.equal(computeCreditsExact(1, "lite"), 0.1);
  assert.equal(computeCreditsExact(0, "ultra", 3), 3);
  assert.equal(calculateUsageCredits({tier: "pro", totalTokens: 2000}).credits, 5);
});
