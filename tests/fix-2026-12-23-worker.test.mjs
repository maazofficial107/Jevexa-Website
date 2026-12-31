import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  generateContextualSupportResponse,
  openRouterFreeOnlyForPlan,
  envFlag,
  resolveOpenRouterTierRouting
} from "../worker.js";

const read = (name) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");

test("support: named plan price/credits question answers that plan first", () => {
  const lite = generateContextualSupportResponse(
    "What is the Lite plan price and how many credits does it include?"
  );
  assert.match(lite, /\$5\/mo/);
  assert.match(lite, /1,000 credits\/month/);
  assert.doesNotMatch(lite, /100 one-time welcome/);

  const pro = generateContextualSupportResponse("Pro plan price and credits?");
  assert.match(pro, /\$15\/mo/);
  assert.match(pro, /3,500 credits\/month/);

  const max = generateContextualSupportResponse("How much is Max and how many credits?");
  assert.match(max, /\$29\/mo/);
  assert.match(max, /7,500 credits\/month/);

  const ultra = generateContextualSupportResponse("Ultra annual price and credits per month?");
  assert.match(ultra, /\$470\/yr/);
  assert.match(ultra, /15,000 credits\/month/);
  assert.match(ultra, /reset monthly, including on annual billing/);

  const free = generateContextualSupportResponse("Free plan credits?");
  assert.match(free, /100 one-time welcome credits/);
});

test("openRouterFreeOnlyForPlan: paid plans bypass, guest/free stay free", () => {
  const env = { OPENROUTER_FREE_ONLY: "true", OPENROUTER_PAID_TIERS_ENABLED: "true" };
  assert.equal(openRouterFreeOnlyForPlan(env, "lite"), false);
  assert.equal(openRouterFreeOnlyForPlan(env, "pro"), false);
  assert.equal(openRouterFreeOnlyForPlan(env, "max"), false);
  assert.equal(openRouterFreeOnlyForPlan(env, "ultra"), false);
  assert.equal(openRouterFreeOnlyForPlan(env, "free"), true);
  assert.equal(openRouterFreeOnlyForPlan(env, ""), true);
  assert.equal(openRouterFreeOnlyForPlan(env, undefined), true);
  // Paid tiers not enabled: everyone stays free-only.
  assert.equal(openRouterFreeOnlyForPlan({ OPENROUTER_FREE_ONLY: "true" }, "pro"), true);
  // Free-only off: nobody forced free.
  assert.equal(openRouterFreeOnlyForPlan({}, "free"), false);
});

test("envFlag parsing is trim/case consistent everywhere", () => {
  assert.equal(envFlag({ X: " True " }, "X"), true);
  assert.equal(envFlag({ X: "TRUE" }, "X"), true);
  assert.equal(envFlag({ X: "false" }, "X"), false);
  const routing = resolveOpenRouterTierRouting("pro", {
    OPENROUTER_FREE_ONLY: " True ",
    OPENROUTER_PAID_TIERS_ENABLED: " TRUE "
  });
  assert.equal(routing.freeOnly, false);
  const worker = read("worker.js");
  assert.doesNotMatch(worker, /OPENROUTER_FREE_ONLY === "true"/);
  assert.doesNotMatch(worker, /OPENROUTER_FREE_ONLY !== "true"/);
});

test("wrangler enables paid tiers while guest/free remain free-only", () => {
  const wrangler = read("wrangler.jsonc");
  assert.match(wrangler, /"OPENROUTER_FREE_ONLY": "true"/);
  assert.match(wrangler, /"OPENROUTER_PAID_TIERS_ENABLED": "true"/);
});

test("turnstile prewarm token cached at most 60s, invalidated on failure", () => {
  const turnstile = read("turnstile.js");
  assert.match(turnstile, /TURNSTILE_PREWARM_TTL_MS = 60000/);
  assert.doesNotMatch(turnstile, /240000/);
  assert.match(turnstile, /const fail = \(message[\s\S]*?clearPrewarmToken\(\)/);
});

test("content acquires turnstile token before starting request timeout", () => {
  const content = read("content.js");
  const tokenAt = content.indexOf("JEVEXA_REQUEST_TURNSTILE?.('content')");
  // Timer lives inside postGuestContent helper; it only starts when the
  // helper is invoked, which happens after token acquisition.
  const timerAt = content.indexOf("await postGuestContent(turnstileToken)");
  assert.ok(tokenAt > -1 && timerAt > tokenAt);
  assert.ok(content.includes("guestTimer = setTimeout"));
  assert.doesNotMatch(content, /JEVEXA_REQUEST_TURNSTILE\?\.\('chat', guestCtrl\.signal\)/);
});

test("server turnstile verify allows apex/www and chat/content actions", () => {
  const worker = read("worker.js");
  assert.match(worker, /hostVariants/);
  // r150: exact action binding — a token solved for one action must not
  // serve another (no permissive chat/content set any more).
  assert.match(worker, /const allowedAction = result\.action === action;/);
  assert.doesNotMatch(worker, /guestToolActions/);
  assert.match(worker, /verifyGuestTurnstile\(request, env, "chat", body\.turnstileToken\)/);
  assert.match(worker, /verifyGuestTurnstile\(request, env, "content", body\.turnstileToken\)/);
  assert.match(worker, /tool === "content" \? "content" : "chat"/);
});

test("cron sweeper result is checked and failures surface", () => {
  const worker = read("worker.js");
  assert.match(worker, /Credit reservation sweep failed/);
  assert.match(worker, /sweepBody\?\.ok === false/);
});
