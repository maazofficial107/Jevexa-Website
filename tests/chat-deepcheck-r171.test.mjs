import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { guestGuard, verification } from "./credit-fixtures.mjs";
import worker from "../worker.js";

const css = readFileSync(new URL("../chat-flagship.css", import.meta.url), "utf8");
const credits = readFileSync(new URL("../credits.js", import.meta.url), "utf8");
const workerSrc = readFileSync(new URL("../worker.js", import.meta.url), "utf8");

const env = {
  SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
  JEVEXA_ENVIRONMENT: "production",
  ...verification
};
let ipSeq = 10;
function guestRequest(body) {
  return new Request("https://jevexa.test/api/guest/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "CF-Connecting-IP": `192.0.2.${ipSeq++}`
    },
    body: JSON.stringify({
      history: [],
      thinkingLevel: "instant",
      customSettings: { language: "auto" },
      turnstileToken: "token",
      requestId: "00000000-0000-4000-8000-000000000171",
      ...body
    })
  });
}
function installFetch(extra) {
  const original = globalThis.fetch;
  const guard = guestGuard();
  const calls = [];
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input);
    calls.push({ url, options });
    const guarded = guard(url, options);
    if (guarded) return guarded;
    if (extra) {
      const res = extra(url, options);
      if (res) return res;
    }
    return Response.json({ error: "unmocked" }, { status: 404 });
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}

test("r171: guest greeting burns no try (non-stream, key-free), hola is Spanish", async () => {
  const mock = installFetch();
  try {
    // No provider keys in env at all: greeting must still succeed.
    const hello = await worker.fetch(guestRequest({ message: "Hello" }), env);
    assert.equal(hello.status, 200);
    const helloBody = await hello.json();
    assert.match(helloBody.reply, /Jevexa|Welcome|Hey|Hi!/);
    assert.equal(helloBody.triesUsed, 0);
    assert.equal(helloBody.remainingTries, 3);

    const hola = await worker.fetch(guestRequest({ message: "hola" }), env);
    assert.equal(hola.status, 200);
    const holaBody = await hola.json();
    assert.match(holaBody.reply, /¡Hola/);
    assert.match(holaBody.reply, /trabajamos|crear|empezamos/);
    assert.equal(holaBody.triesUsed, 0);
    assert.equal(holaBody.remainingTries, 3);
  } finally {
    mock.restore();
  }
});

test("r171: guest greeting burns no try (stream, key-free); real question still claims", async () => {
  let groqBody = null;
  const mock = installFetch((url, options) => {
    if (url.hostname === "api.groq.com") {
      groqBody = JSON.parse(options.body);
      return Response.json({ choices: [{ message: { content: "A poem about the sea." } }] });
    }
    return null;
  });
  try {
    const stream = await worker.fetch(
      guestRequest({ message: "Hello", stream: true }), env);
    assert.equal(stream.status, 200);
    const text = await stream.text();
    const done = text.split("\n").filter(l => l.startsWith("data:"))
      .map(l => JSON.parse(l.slice(5))).at(-1);
    assert.match(done.reply, /Jevexa|Welcome|Hey|Hi!/);
    assert.equal(done.triesUsed, 0);
    assert.equal(done.remainingTries, 3);

    // A real question claims exactly one try and uses profile temperature.
    const real = await worker.fetch(
      guestRequest({ message: "Write a short poem about the sea" }),
      { ...env, GROQ_API_KEY: "unit-test" });
    assert.equal(real.status, 200);
    const realBody = await real.json();
    assert.equal(realBody.triesUsed, 1);
    assert.equal(realBody.remainingTries, 2);
    assert.ok(groqBody, "provider was called for the real question");
    assert.equal(typeof groqBody.temperature, "number");
    assert.notEqual(groqBody.temperature, 0.6);
  } finally {
    mock.restore();
  }
});

test("r171: signed-in greeting is deterministic, named, zero credits, no reserve/settle", async () => {
  const mock = installFetch((url) => {
    if (url.pathname === "/auth/v1/user") {
      return Response.json({
        id: "9f6d10a8-e03a-4f6b-8aa2-5b7da1c42fb1",
        email: "someone@example.com",
        user_metadata: { full_name: "Maaz Test" }
      });
    }
    return null;
  });
  try {
    const res = await worker.fetch(new Request("https://jevexa.test/api/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer unit-test",
        "Idempotency-Key": "00000000-0000-4000-8000-000000000172",
        "CF-Connecting-IP": "192.0.2.200"
      },
      body: JSON.stringify({
        message: "assalam o alaikum",
        tier: "lite",
        thinkingLevel: "instant",
        history: [],
        customSettings: { language: "auto" },
        requestId: "00000000-0000-4000-8000-000000000172",
        turnstileToken: "token"
      })
    }), { ...env, GROQ_API_KEY: "unit-test" });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.match(body.reply, /Wa-Alaikum-Assalam/);
    assert.match(body.reply, /Maaz Test/);
    assert.doesNotMatch(body.reply, /someone@example\.com/);
    assert.equal(body.creditsUsed, 0);
    assert.equal(body.creditsCharged, 0);
    assert.equal(body.reservedCredits, 0);
    const creditRpcs = mock.calls.filter(c =>
      /jevexa_credit_(reserve|settle|release)/.test(c.url.pathname));
    assert.deepEqual(creditRpcs.map(c => c.url.pathname), []);
    assert.equal(mock.calls.some(c => c.url.hostname === "api.groq.com"), false);
  } finally {
    mock.restore();
  }
});

test("r171: bubble never wraps mid-word; header band + controls never overlap", () => {
  assert.match(css, /\.message\.user \.msg-user-col\{width:100%;max-width:100%\}/);
  assert.match(css, /\.message\.user \.msg-content\{\s*width:fit-content;max-width:min\(82%,100%\);\s*overflow-wrap:break-word;word-break:normal\}/);
  assert.match(css, /min-height:calc\(56px \+ env\(safe-area-inset-top\)\)!important/);
  assert.match(css, /\.chat-model-top-btn\{z-index:40\}/);
  assert.match(css, /:has\(#chatSignInPrompt:not\(\[hidden\]\)\) \.chat-new-top-btn\{right:92px\}/);
  assert.match(css, /\.chat-model-top-label\{\s*min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap\}/);
});

test("r171: one column right edge; meta wraps on desktop too", () => {
  assert.match(css, /:is\(\.chat-composer-dock,\.chat-signin-prompt,\.chat-disclaimer,\.chat-credit-notice\)\{\s*width:var\(--jv-col\)!important;max-width:var\(--jv-col\)!important;\s*margin-inline:auto!important/);
  assert.match(css, /\.chat-messages\{scrollbar-gutter:stable both-edges\}/);
  assert.match(css, /--jv-col:min\(800px,calc\(100cqw - 32px\)\)/);
  const tail = css.slice(css.indexOf("r171 deep-check"));
  assert.match(tail, /\.studio-route\{white-space:normal;overflow:visible;text-overflow:clip\}/);
});

test("r171: guest count single source (meta only after conversation starts)", () => {
  assert.doesNotMatch(credits, /setStatus\(guestNote\)/);
  assert.match(credits, /setStatus\(formatMinimalStatus\(\{ tier: 'lite' \}\)\)/);
  assert.doesNotMatch(credits, /guest tries left';\s*\n\s*\}/);
  assert.match(credits, /conversationStarted\s*\n?\s*\? 'Free preview'/);
  // Meta line still carries the exact count.
  assert.match(credits, /free \$\{rem === 1 \? 'try' : 'tries'\} left/);
  // Payload triesUsed stays authoritative for the local count.
  assert.match(credits, /Number\.isFinite\(payload\.triesUsed\) \? payload\.triesUsed : triesUsed \+ 1/);
});

test("r171: temperature helper, prompt grammar + markdown sentence", () => {
  assert.doesNotMatch(workerSrc, /temperature: 0\.6/);
  assert.equal((workerSrc.match(/temperature: guestTemperature/g) || []).length, 6);
  assert.equal((workerSrc.match(/const guestTemperature = temperatureForProfile\(/g) || []).length, 2);
  assert.match(workerSrc, /close variant of one\. Do not use tools/);
  assert.match(workerSrc, /If the user asks for a table, list or code, reply with a proper Markdown table\/list\/fenced code block\./);
});
