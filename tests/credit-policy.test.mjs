import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {calculateUsageCredits} from "../credit-policy.mjs";
import {cleanSocialPost, extractSocialCues} from "../social-copy.mjs";
import worker from "../worker.js";
import {verification} from "./credit-fixtures.mjs";

test("usage counts provider reasoning once, including when only component counts are available", () => {
  const base = {tier:"pro", promptTokens:600, completionTokens:400, thinkingTokens:100};
  assert.equal(calculateUsageCredits({...base, reasoningIncluded:true}).credits, 2.5);
  assert.equal(calculateUsageCredits({...base, totalTokens:1000}).credits, 2.5);
  assert.equal(calculateUsageCredits({...base, totalTokens:1100}).credits, 2.75);
  assert.equal(calculateUsageCredits({...base, searches:2, documents:2}).credits, 8.75);
  assert.equal(calculateUsageCredits({totalTokens:1, generatedImages:1}).credits, 2);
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
    const workspace = page.split('id="supportModal"')[0];
    assert.equal(workspace.match(/class="ai-disclaimer"/g)?.length, 1, route);
    assert.ok(workspace.includes('<p class="ai-disclaimer">Jevexa AI can make mistakes. Verify important information.</p>'), route);
    assert.doesNotMatch(page, /\bcr\b|18\.0x|\bmin\s+4\b|(?<![\d,])500\s+tokens/i);
  }
});
