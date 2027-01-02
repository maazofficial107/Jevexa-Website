import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import worker from "../worker.js";
import { classifyTaskProfile, taskGuidance, temperatureForProfile } from "../model-aware.mjs";

const read = rel => fs.readFileSync(new URL(`../${rel}`, import.meta.url), "utf8");
const workerCode = read("worker.js");

test("pricing: no stale rounded-from annual values; $278/$470 stand", () => {
  const pricing = read("pricing.html");
  assert.doesNotMatch(pricing, /278\.40|470\.40/);
  assert.match(pricing, /Annual: \$278\/yr billed yearly/);
  assert.match(pricing, /Annual: \$470\/yr billed yearly/);
  for (const rel of ["index.html", "terms.html", "studio-truth.mjs", "platform-config.mjs"]) {
    assert.doesNotMatch(read(rel), /278\.40|470\.40/, rel);
  }
});

test("naming: active engines are Jevexa Fast/Smart/Deep/Expert (r148 rename)", () => {
  assert.match(workerCode, /ACTIVE_ENGINES\.map\(engine => \[engine\.tier, engine\.name\]\)/);
  assert.match(read("studio-truth.mjs"), /jevexa_core: "Jevexa Fast"/);
  assert.match(read("studio-truth.mjs"), /jevexa_max: "Jevexa Deep"/);
  assert.match(read("studio-truth.mjs"), /jevexa_ultra: "Jevexa Expert"/);
  assert.doesNotMatch(workerCode, /Jevexa Deep Reasoning|: "Jevexa Lite"/);
  assert.match(read("index.html"), /Jevexa Deep \(5\.0x\)/);
  assert.doesNotMatch(read("index.html"), /Deep Reasoning/);
  const target = read("platform-target.mjs");
  assert.match(target, /name: "Jevexa Deep", multiplier: 5/);
  assert.match(read("platform-config.mjs"), /targetArchitecture: true/);
});

test("reserve hold: safety factor, grounding allowance, multi-query search hold", () => {
  assert.match(workerCode, /RESERVE_SAFETY_FACTOR = 1\.15/);
  assert.match(workerCode, /SEARCH_RESERVE_QUERIES = 3/);
  assert.match(workerCode, /SEARCH_GROUNDING_TOKENS_PER_QUERY = 2000/);
  // r150 H2: worst-case search queries held via searchReservePlan +
  // p_search_count; grounding tokens held via reserveTokenHold webSearch.
  assert.match(workerCode, /searchReservePlan\(\{/);
  assert.match(workerCode, /worstCaseQueries: SEARCH_WORST_CASE_QUERIES/);
  assert.match(workerCode, /\{ webSearch: parsed\.webSearch === true \}/);
  assert.match(workerCode, /reserveTokenHold\(parsed\.estimatedTokens\)/);
});

test("reasoning params: Groq reasoning_effort gpt-oss only; OpenRouter max_tokens High/Extended distinct", () => {
  assert.match(workerCode, /payload\.reasoning_effort/);
  assert.match(workerCode, /\/\^openai\\\/gpt-oss-\//);
  assert.match(workerCode, /const budget = lvl === "maximum" \? 6144 : 3072/);
  assert.match(workerCode, /payload\.reasoning = \{ max_tokens: budget \}/);
});

test("telemetry: per-model price table, estimate fallback, margin alert; enterprise Groq models removed", () => {
  assert.match(workerCode, /PROVIDER_MODEL_USD_PER_1M/);
  assert.match(workerCode, /"gemini-4-carbon": Object\.freeze\(\{ in: 4\.00, out: 20\.00/);
  assert.match(workerCode, /"anthropic\/claude-sonnet-4\.6": Object\.freeze\(\{ in: 3\.00, out: 15\.00/);
  assert.match(workerCode, /marginAlert/);
  assert.match(workerCode, /GROQ_ALTERNATE_MODELS = \[\]/);
  assert.match(workerCode, /GUEST_CHAT_FAST_MODEL = "openai\/gpt-oss-20b"/);
});

test("service-key validation rejects anon JWT and publishable keys, accepts sb_secret_", async () => {
  const base = {
    SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
    SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
    JEVEXA_ENVIRONMENT: "production"
  };
  const jwt = role => {
    const b64 = o => Buffer.from(JSON.stringify(o)).toString("base64url");
    return `${b64({ alg: "HS256" })}.${b64({ role, ref: "byopcuspgnhwsrmsxqvm" })}.sig`;
  };
  const health = env => worker.fetch(new Request("https://jevexaai.com/api/health"), env);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json([{ service_key: "ai_chat" }]);
  try {
    for (const bad of [jwt("anon"), "sb_publishable_x", "unit-service", ""]) {
      const res = await health({ ...base, SUPABASE_SERVICE_ROLE_KEY: bad });
      const body = await res.json().catch(() => ({}));
      assert.notEqual(body.ok, true, `key form must be rejected: ${bad.slice(0, 12)}`);
    }
    for (const good of [jwt("service_role"), "sb_secret_unit-test"]) {
      const res = await health({ ...base, SUPABASE_SERVICE_ROLE_KEY: good });
      const body = await res.json();
      assert.equal(body.ok, true);
      assert.equal(body.status, "ok");
      assert.deepEqual(Object.keys(body).sort(), ["ok", "status", "time"]);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("model-aware: misroutes fixed, follow-up inheritance, Roman Urdu/Urdu keywords", () => {
  assert.equal(classifyTaskProfile("how many credits do I get on Lite?").profile, "jevexa_info");
  assert.equal(classifyTaskProfile("calculate 15% of 240").profile, "maths");
  assert.equal(classifyTaskProfile("mujhe is ka khulasa batao").profile, "summarise");
  assert.equal(classifyTaskProfile("is ka tarjuma urdu mein karo").profile, "translation");
  assert.equal(classifyTaskProfile("خلاصہ لکھو").profile, "summarise");
  const follow = classifyTaskProfile("aur batao", {
    history: [
      { role: "user", content: "debug this python function, it throws an error" },
      { role: "assistant", content: "Here is the fix." }
    ]
  });
  assert.equal(follow.profile, "coding");
  assert.equal(follow.inherited, true);
});

test("model-aware guidance uses complexity, uncertainty and tool selection", () => {
  const high = taskGuidance(classifyTaskProfile("debug this python function and its error handling in production"));
  assert.match(high, /COMPLEXITY \(high\)/);
  assert.match(high, /never present a guess as certain/);
  assert.match(high, /web search is OFF/);
  const searched = taskGuidance(classifyTaskProfile("latest market research", { webSearch: true }));
  assert.match(searched, /TOOL SELECTION: web search is ON/);
  assert.ok(temperatureForProfile(classifyTaskProfile("calculate 2+2"), "off")
    < temperatureForProfile(classifyTaskProfile("write a poem about rain"), "off"));
});

test("browser finders: Linux paths, env vars, PATH lookup; CI fails loudly without Chrome", () => {
  // One shared finder (tests/local-browser.mjs) for every browser suite:
  // env vars, Linux paths, PATH lookup and Playwright-cache discovery.
  const shared = read("tests/local-browser.mjs");
  assert.match(shared, /google-chrome-stable/);
  assert.match(shared, /CHROME_BIN/);
  assert.match(shared, /PUPPETEER_EXECUTABLE_PATH/);
  assert.match(shared, /ms-playwright/);
  for (const rel of ["tests/flagship-polish-and-resilience.test.mjs",
    "tests/chatbot-image-generation.test.mjs", "tests/launcher-e2e.test.mjs"]) {
    const code = read(rel);
    assert.match(code, /findBrowserExecutable/, rel);
    assert.match(code, /--no-sandbox/, rel);
  }
  const ci = read("docs/ci-workflow.yml");
  assert.match(ci, /Resolve Chrome for browser tests/);
  assert.match(ci, /exit 1/);
  assert.match(ci, /CHROME_PATH=/);
});

test("validate-providers dry-run spends nothing and needs no keys", () => {
  const out = execFileSync(process.execPath, ["scripts/validate-providers.mjs"], {
    cwd: new URL("..", import.meta.url).pathname,
    env: { ...process.env, GEMINI_API_KEY: "", GROQ_API_KEY: "", OPENROUTER_API_KEY: "" },
    encoding: "utf8"
  });
  const plan = JSON.parse(out);
  assert.equal(plan.mode, "dry-run");
  assert.equal(plan.spendsNothing, true);
  assert.ok(plan.catalogue.groq.includes("openai/gpt-oss-120b"));
});
