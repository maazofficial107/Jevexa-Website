// JEVEXA webhook engine Phase 1 — contract + honesty tests (LOCAL ONLY, flag OFF).
// Contract (webhooks.mjs): EVENT_TYPES, signPayload, verifySignature,
// isSafeOutboundUrl, validateInboundPayload, retryDelayMs,
// generateWebhookSecret, maskSecret. Plus static honesty checks:
// worker flag default-off, migration RLS/owner policies, no fake
// "connected/live" webhook copy, prices/credits unchanged.
// Written defensively: tolerates boolean-or-{ok} returns and sync/async,
// but every contract behaviour below must hold exactly.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createHmac } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFile(path.join(repoRoot, rel), "utf8");

let mod = null;
let importError = null;
try {
  mod = await import("../webhooks.mjs");
} catch (err) {
  importError = err;
}

function requireMod() {
  assert.ok(mod, `webhooks.mjs must exist and import cleanly (got: ${importError?.message || "missing"})`);
  return mod;
}
function fn(name) {
  const m = requireMod();
  assert.equal(typeof m[name], "function", `webhooks.mjs must export function ${name}()`);
  return m[name];
}
// Normalise boolean | {ok|valid|safe|success} | truthy-object returns.
function verdict(result) {
  if (typeof result === "boolean") return result;
  if (result && typeof result === "object") {
    for (const k of ["ok", "valid", "safe", "success", "allowed"]) {
      if (typeof result[k] === "boolean") return result[k];
    }
    if (result.error) return false;
    return true; // e.g. {event, payload} parsed result
  }
  return Boolean(result);
}
async function callVerdict(f, ...args) {
  try {
    return verdict(await f(...args));
  } catch {
    return false; // throwing on invalid input counts as rejection
  }
}

// ---------- EVENT_TYPES ----------
test("EVENT_TYPES includes the five Phase 1 event types", () => {
  const m = requireMod();
  assert.ok(m.EVENT_TYPES, "EVENT_TYPES export missing");
  const list = Array.isArray(m.EVENT_TYPES)
    ? m.EVENT_TYPES
    : m.EVENT_TYPES instanceof Set
      ? [...m.EVENT_TYPES]
      : Object.values(m.EVENT_TYPES);
  for (const ev of ["lead.created", "lead.updated", "form.submitted", "workflow.completed", "test.ping"]) {
    assert.ok(list.includes(ev), `EVENT_TYPES must include ${ev} (got: ${list.join(", ")})`);
  }
});

// ---------- Signing ----------
const SECRET = "whsec_test_secret_for_contract_tests_only_0123456789";
const BODY = JSON.stringify({ event: "lead.created", data: { name: "Test Lead" } });

test("signPayload is hex HMAC-SHA256 of `${timestamp}.${body}`", async () => {
  const signPayload = fn("signPayload");
  const ts = 1766860800;
  const sig = await signPayload(SECRET, ts, BODY);
  assert.equal(typeof sig, "string", "signature must be a string");
  assert.match(sig, /^[0-9a-f]{64}$/i, "signature must be 64-char hex");
  const expected = createHmac("sha256", SECRET).update(`${ts}.${BODY}`).digest("hex");
  assert.equal(sig.toLowerCase(), expected, "signature must equal HMAC-SHA256(secret, `${timestamp}.${body}`)");
  // Different timestamp or body must change the signature.
  assert.notEqual((await signPayload(SECRET, ts + 1, BODY)).toLowerCase(), expected);
  assert.notEqual((await signPayload(SECRET, ts, BODY + " ")).toLowerCase(), expected);
});

test("verifySignature accepts valid, rejects tampered / wrong secret / expired (replay)", async () => {
  const signPayload = fn("signPayload");
  const verifySignature = fn("verifySignature");
  const now = 1766860800;
  const sig = await signPayload(SECRET, now, BODY);
  assert.equal(verdict(await verifySignature(SECRET, now, BODY, sig, now, 300)), true, "valid signature must verify");
  // Tampered body
  assert.equal(verdict(await verifySignature(SECRET, now, BODY.replace("Test", "Evil"), sig, now, 300)), false, "tampered body must fail");
  // Wrong secret
  assert.equal(verdict(await verifySignature("whsec_wrong_secret_wrong_secret_wrong_000", now, BODY, sig, now, 300)), false, "wrong secret must fail");
  // Tampered signature
  const badSig = (sig[0] === "0" ? "1" : "0") + sig.slice(1);
  assert.equal(verdict(await verifySignature(SECRET, now, BODY, badSig, now, 300)), false, "tampered signature must fail");
  // Expired timestamp (replay): correctly signed but too old for tolerance
  const oldTs = now - 3600;
  const oldSig = await signPayload(SECRET, oldTs, BODY);
  assert.equal(verdict(await verifySignature(SECRET, oldTs, BODY, oldSig, now, 300)), false, "expired timestamp must fail (replay protection)");
  // Far-future timestamp also rejected
  const futureTs = now + 3600;
  const futureSig = await signPayload(SECRET, futureTs, BODY);
  assert.equal(verdict(await verifySignature(SECRET, futureTs, BODY, futureSig, now, 300)), false, "far-future timestamp must fail");
  // Garbage signature must not throw the caller into acceptance
  assert.equal(await callVerdict(verifySignature, SECRET, now, BODY, "not-hex", now, 300), false);
  assert.equal(await callVerdict(verifySignature, SECRET, now, BODY, "", now, 300), false);
});

// ---------- SSRF guard ----------
test("isSafeOutboundUrl allows public https URLs", async () => {
  const isSafeOutboundUrl = fn("isSafeOutboundUrl");
  for (const url of [
    "https://example.com/webhook",
    "https://hooks.example.co.uk/incoming/abc?x=1",
    "https://api.customer-site.com/hooks/jevexa",
  ]) {
    assert.equal(await callVerdict(isSafeOutboundUrl, url), true, `public https must be allowed: ${url}`);
  }
});

test("isSafeOutboundUrl rejects http, private/loopback/link-local, metadata IP, credentials", async () => {
  const isSafeOutboundUrl = fn("isSafeOutboundUrl");
  const rejected = [
    "http://example.com/webhook", // plain http
    "ftp://example.com/webhook",
    "https://localhost/webhook",
    "https://localhost:8080/webhook",
    "https://127.0.0.1/webhook",
    "https://127.1.2.3/webhook",
    "https://10.0.0.5/webhook",
    "https://10.255.255.1/webhook",
    "https://172.16.0.1/webhook",
    "https://172.31.255.254/webhook",
    "https://192.168.1.1/webhook",
    "https://169.254.169.254/latest/meta-data/", // cloud metadata
    "https://[::1]/webhook",
    "https://user:pass@example.com/webhook", // credentials in URL
    "https://user@example.com/webhook",
    "not a url",
    "",
  ];
  for (const url of rejected) {
    assert.equal(await callVerdict(isSafeOutboundUrl, url), false, `must be rejected: ${url || "(empty)"}`);
  }
});

// ---------- Inbound payload validation ----------
// Signature is not pinned beyond behaviour, so probe the plausible call
// shapes once with a known-good payload, then use that shape for all cases.
async function inboundShape(validate) {
  const good = JSON.stringify({ event: "lead.created", data: { name: "Ayesha", email: "a@example.com" } });
  const shapes = [
    ["(rawBody)", (body) => [body]],
    ["(eventType, rawBody)", (body, ev = "lead.created") => [ev, body]],
    ["(rawBody, eventType)", (body, ev = "lead.created") => [body, ev]],
    ["({event, body})", (body, ev = "lead.created") => [{ event: ev, body }]],
    ["({event, payload})", (body, ev = "lead.created") => {
      let payload; try { payload = JSON.parse(body); } catch { payload = body; }
      return [{ event: ev, payload }];
    }],
  ];
  for (const [name, make] of shapes) {
    if (await callVerdict(validate, ...make(good))) return { name, make };
  }
  return null;
}

test("validateInboundPayload accepts a valid JSON object event", async () => {
  const validate = fn("validateInboundPayload");
  const shape = await inboundShape(validate);
  assert.ok(shape, "validateInboundPayload must accept a valid lead.created JSON payload in some documented call shape");
});

test("validateInboundPayload rejects >64KB, non-JSON, and unknown events", async () => {
  const validate = fn("validateInboundPayload");
  const shape = await inboundShape(validate);
  assert.ok(shape, "no working call shape found for validateInboundPayload");
  const big = JSON.stringify({ event: "lead.created", data: { blob: "x".repeat(70 * 1024) } });
  assert.ok(Buffer.byteLength(big) > 64 * 1024);
  assert.equal(await callVerdict(validate, ...shape.make(big)), false, ">64KB payload must be rejected");
  assert.equal(await callVerdict(validate, ...shape.make("this is not json{{{")), false, "non-JSON must be rejected");
  assert.equal(await callVerdict(validate, ...shape.make(JSON.stringify({ event: "totally.unknown", data: {} }), "totally.unknown")), false, "unknown event must be rejected");
  assert.equal(await callVerdict(validate, ...shape.make(JSON.stringify([1, 2, 3]))), false, "JSON array (non-object) must be rejected");
  assert.equal(await callVerdict(validate, ...shape.make("")), false, "empty body must be rejected");
});

// ---------- Retry backoff ----------
test("retryDelayMs increases with attempt and is capped", async () => {
  const retryDelayMs = fn("retryDelayMs");
  const delays = [];
  for (let attempt = 1; attempt <= 8; attempt++) delays.push(await retryDelayMs(attempt));
  for (const d of delays) {
    assert.equal(typeof d, "number", "delay must be a number (ms)");
    assert.ok(Number.isFinite(d) && d > 0, `delay must be positive/finite, got ${d}`);
  }
  for (let i = 1; i < delays.length; i++) {
    assert.ok(delays[i] >= delays[i - 1], `delay must not decrease: attempt ${i} ${delays[i - 1]}ms -> attempt ${i + 1} ${delays[i]}ms`);
  }
  assert.ok(delays[delays.length - 1] > delays[0], "later attempts must wait longer than the first");
  const capA = await retryDelayMs(30);
  const capB = await retryDelayMs(60);
  assert.ok(Number.isFinite(capA) && Number.isFinite(capB), "large attempts must stay finite (capped)");
  assert.equal(capB, capA, `delay must cap out (attempt30=${capA}, attempt60=${capB})`);
  assert.ok(capA <= 24 * 60 * 60 * 1000, "cap must be <= 24h");
});

// ---------- Secrets ----------
test("generateWebhookSecret is whsec_-prefixed, >=40 chars, unique", async () => {
  const generateWebhookSecret = fn("generateWebhookSecret");
  const seen = new Set();
  for (let i = 0; i < 50; i++) {
    const s = await generateWebhookSecret();
    assert.equal(typeof s, "string");
    assert.ok(s.startsWith("whsec_"), `secret must start with whsec_ (got ${s.slice(0, 12)}…)`);
    assert.ok(s.length >= 40, `secret length must be >=40 (got ${s.length})`);
    seen.add(s);
  }
  assert.equal(seen.size, 50, "generated secrets must be unique");
});

test("maskSecret hides the middle of the secret", async () => {
  const maskSecret = fn("maskSecret");
  const secret = "whsec_abcdefghijklmnopqrstuvwxyz0123456789ABCD";
  const masked = await maskSecret(secret);
  assert.equal(typeof masked, "string");
  assert.notEqual(masked, secret, "masked value must differ from the secret");
  assert.ok(!masked.includes(secret.slice(10, 30)), "masked value must not contain the secret's middle");
  assert.ok(/[*•·…]|\.\.\./.test(masked) || masked.length < secret.length, "masked value must visibly hide characters");
});

// ---------- Static honesty: worker flag ----------
test("worker.js gates webhooks behind JEVEXA_WEBHOOKS_ENABLED (default off) with webhooks_not_enabled", async () => {
  const worker = await read("worker.js");
  assert.ok(worker.includes("JEVEXA_WEBHOOKS_ENABLED"), "worker.js must reference JEVEXA_WEBHOOKS_ENABLED flag");
  assert.ok(worker.includes("webhooks_not_enabled"), "worker.js must return webhooks_not_enabled when flag is off");
  // Default-off: flag must be opt-in ("true" check), never defaulted on.
  // Accept === "true" enable-check or !== "true" gate, in worker or module.
  const flagSources = worker + "\n" + (existsSync(path.join(repoRoot, "webhooks.mjs")) ? await read("webhooks.mjs") : "");
  assert.ok(
    /JEVEXA_WEBHOOKS_ENABLED\s*(===|!==)\s*["']true["']/.test(flagSources),
    "flag must be compared against \"true\" so unset = off"
  );
  assert.ok(
    !/JEVEXA_WEBHOOKS_ENABLED\s*(\|\||\?\?)\s*["']true["']/.test(worker),
    "flag must not default to \"true\""
  );
  const wrangler = existsSync(path.join(repoRoot, "wrangler.jsonc")) ? await read("wrangler.jsonc") : "";
  assert.ok(!/"JEVEXA_WEBHOOKS_ENABLED"\s*:\s*"true"/.test(wrangler), "wrangler.jsonc must not enable webhooks");
});

// ---------- Static honesty: migration ----------
test("webhook migration exists with RLS enabled and owner policies", async () => {
  const candidates = [];
  for (const dir of ["supabase/migrations", "supabase"]) {
    const full = path.join(repoRoot, dir);
    if (!existsSync(full)) continue;
    for (const name of await readdir(full)) {
      if (/webhook/i.test(name) && name.endsWith(".sql")) candidates.push(path.join(dir, name));
    }
  }
  assert.ok(candidates.length >= 1, "a webhook .sql migration must exist under supabase/ or supabase/migrations/");
  const sql = (await Promise.all(candidates.map((c) => read(c)))).join("\n").toLowerCase();
  assert.ok(/enable row level security/.test(sql), "migration must enable row level security");
  assert.ok(/create policy/.test(sql), "migration must create RLS policies");
  assert.ok(/auth\.uid\(\)/.test(sql), "policies must be owner-scoped via auth.uid()");
  assert.ok(/create table/.test(sql), "migration must create webhook tables");
});

// ---------- Static honesty: UI copy ----------
test("workflows/webhooks UI copy is honest: not-enabled stated, no fake connected/live claim", async () => {
  const files = ["workflows.js", "webhooks.js"].filter((f) => existsSync(path.join(repoRoot, f)));
  assert.ok(files.length >= 1, "workflows.js and/or webhooks.js must exist");
  const combined = (await Promise.all(files.map((f) => read(f)))).join("\n");
  assert.ok(
    /webhook/i.test(combined) && /(not (yet )?(enabled|connected|available)|not-enabled|coming|disabled|flag|turned off|switched off)/i.test(combined),
    "UI must honestly state webhooks are not enabled/connected yet"
  );
  // Any line claiming webhook connected/live must be negated on that line.
  const negation = /(not|no |never|until|disabled|off|coming|planned|future)/i;
  for (const file of files) {
    const lines = (await read(file)).split("\n");
    lines.forEach((line, i) => {
      if (/webhook/i.test(line) && /(connected|is live|now live|fully live)/i.test(line) && !negation.test(line)) {
        assert.fail(`${file}:${i + 1} makes an unnegated webhook connected/live claim: ${line.trim().slice(0, 160)}`);
      }
    });
  }
});

// ---------- Static honesty: prices/credits unchanged ----------
test("prices and credits unchanged (Lite 1000/$5, Pro 3500/$15, Max 7500/$29, Ultra 15000/$49)", async () => {
  const pricing = await read("pricing.html");
  for (const token of ["$5", "$15", "$29", "$49", "$48", "$144", "$278", "$470"]) {
    assert.ok(pricing.includes(token), `pricing.html must still contain ${token}`);
  }
  for (const token of ["1,000", "3,500", "7,500", "15,000", "750", "2,000", "5,500"]) {
    assert.ok(pricing.includes(token), `pricing.html must still contain ${token} credits`);
  }
  // Superseded/never-approved plan credits must not appear as plan allowances.
  assert.ok(
    !/(?<![\d,])(1,200|6,000|10,000|20,000)\s*credits\s*(\/|\s*per\s*)?(mo|month)/i.test(pricing),
    "pricing.html must not show never-approved 1,200/6,000/10,000/20,000 monthly credits"
  );
});
