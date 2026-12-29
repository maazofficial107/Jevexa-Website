import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const worker = fs.readFileSync(new URL("../worker.js", import.meta.url), "utf8");
const turnstile = fs.readFileSync(new URL("../turnstile.js", import.meta.url), "utf8");
const credits = fs.readFileSync(new URL("../credits.js", import.meta.url), "utf8");
const content = fs.readFileSync(new URL("../content.js", import.meta.url), "utf8");

test("worker logs safe turnstile diagnostics (codes only, never token/secret/IP)", () => {
  assert.match(worker, /function logTurnstileFailure\(action, codes, unavailable = false\)/);
  assert.match(worker, /event: "turnstile_verify_failed"/);
  const logger = worker.slice(worker.indexOf("function logTurnstileFailure"), worker.indexOf("async function verifyTurnstileGraceful"));
  assert.doesNotMatch(logger, /token|secret|CF-Connecting-IP|remoteip/i);
  // Every failure branch is logged so bot-flagging, expiry/reuse and
  // misconfiguration are distinguishable in production logs.
  for (const code of ["not-configured", "missing-input-response", "invalid-input-response",
    "siteverify-malformed", "invalid-context", "hostname-mismatch", "action-mismatch",
    "siteverify-unreachable"]) {
    assert.ok(worker.includes(`"${code}"`), `missing diagnostic code ${code}`);
  }
  assert.match(worker, /logTurnstileFailure\(action, result\["error-codes"\]/);
});

test("widget error code is captured and explicit retry presents interactive check", () => {
  assert.match(turnstile, /'error-callback': code => \{ if \(live\(\)\) state\.activeCallbacks\.onWidgetError\?\.\(code\); \}/);
  assert.match(turnstile, /err\.turnstileErrorCode = String\(widgetCode\)\.slice\(0, 32\)/);
  assert.match(turnstile, /logTurnstileDiagnostic\('widget-error'/);
  // Round 3: explicit-send widget error escalates to a VISIBLE managed
  // widget (appearance 'always'), not another stealth dead-end.
  assert.match(turnstile, /if \(!visibleEscalated\) \{\s+if \(escalateToVisible\(\)\) return true;/);
  assert.match(turnstile, /appearance: visible \? 'always' : 'interaction-only'/);
});

test("chat error shows exactly one Retry control", () => {
  assert.match(credits, /if \(bubbleRetry\) removeTurnstileNoticeRetry\(\);/);
  assert.match(credits, /You can also sign in free to continue\./);
  assert.match(credits, /console\.warn\('\[turnstile\] guest chat failed'/);
});

test("content guest path silently retries once with a fresh token on 403", () => {
  assert.match(content, /res\.status === 403 && payload\?\.code === 'turnstile_failed'/);
  assert.match(content, /const freshToken = await window\.JEVEXA_REQUEST_TURNSTILE\?\.\('content'\)/);
  assert.match(content, /Security check failed\. Please press Retry to run a fresh check, or sign in free to continue\./);
});
