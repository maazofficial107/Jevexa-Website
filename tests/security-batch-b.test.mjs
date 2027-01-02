// Batch B security (Phases 4-9, audit 9-18) behavioural tests.
// Session logic is executed from the shipped script.js/nav-auth.js
// source in a vm harness (not regex-only); worker routes run through
// worker.fetch with stubbed upstreams.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import worker from "../worker.js";
import { handleWebhooks, signPayload } from "../webhooks.mjs";
import { calculateUsageCredits, isKnownTier } from "../credit-policy.mjs";

const read = p => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const DAY = 24 * 60 * 60 * 1000;

function memoryStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    get length() { return map.size; },
    key: i => [...map.keys()][i] ?? null,
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k),
    _map: map
  };
}

// ---- script.js session harness -------------------------------------------
function sessionHarness({ storage, refreshImpl }) {
  const src = read("script.js");
  const start = src.indexOf("const PERSISTED_SESSION_MAX_AGE_MS");
  const end = src.indexOf("window.JEVEXA_GET_CREDITS_BALANCE");
  assert.ok(start > 0 && end > start, "session block located");
  const persistedStart = src.indexOf("function getPersistedSession()");
  const persistedEnd = src.indexOf("const earlyPersistedAuth");
  const calls = { apply: [], clear: 0, refresh: 0 };
  const sandbox = {
    console,
    localStorage: storage,
    sessionStorage: memoryStorage(),
    SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
    authStateRevision: 0,
    logoutInFlightPromise: null,
    withTimeout: (p) => Promise.resolve(p),
    createSupabaseClientInstance: () => ({
      auth: {
        storageKey: "sb-test-auth-token",
        refreshSession: async (...args) => {
          calls.refresh++;
          return refreshImpl(...args);
        }
      }
    }),
    applyAuthState: (user, opts) => calls.apply.push({ user, opts }),
    clearAllPersistedAuthCaches: () => { calls.clear++; },
    resetPostLogoutUi: () => {},
    document: { addEventListener: () => {}, removeEventListener: () => {}, visibilityState: "hidden" },
    window: null
  };
  sandbox.window = {
    addEventListener: () => {},
    JEVEXA_LAST_AUTH_FAILURE: null
  };
  sandbox.globalThis = sandbox;
  runInNewContext(
    src.slice(start, end) + "\n" + src.slice(persistedStart, persistedEnd)
    + "\n;globalThis.__getPersistedSession = getPersistedSession;",
    sandbox
  );
  return { sandbox, calls };
}

test("audit 9: stale/timestamp-less persisted cache never renders signed-in", () => {
  const stale = memoryStorage({
    jevexa_persisted_session: JSON.stringify({
      user: { id: "u1", email: "a@b.c" }, timestamp: Date.now() - 8 * DAY
    })
  });
  const h1 = sessionHarness({ storage: stale, refreshImpl: async () => ({ data: {}, error: null }) });
  assert.equal(h1.sandbox.__getPersistedSession(), null);
  assert.equal(stale.getItem("jevexa_persisted_session"), null);

  const noTs = memoryStorage({
    jevexa_persisted_session: JSON.stringify({ user: { id: "u1" } })
  });
  const h2 = sessionHarness({ storage: noTs, refreshImpl: async () => ({ data: {}, error: null }) });
  assert.equal(h2.sandbox.__getPersistedSession(), null);

  const fresh = memoryStorage({
    jevexa_persisted_session: JSON.stringify({
      user: { id: "u1" }, timestamp: Date.now() - DAY
    })
  });
  const h3 = sessionHarness({ storage: fresh, refreshImpl: async () => ({ data: {}, error: null }) });
  assert.equal(h3.sandbox.__getPersistedSession()?.user?.id, "u1");
});

test("audit 9: stored session expiry rules (no-refresh / recent / ancient)", () => {
  const mk = sess => memoryStorage({ "sb-test-auth-token": JSON.stringify(sess) });
  const nowSec = Math.floor(Date.now() / 1000);
  const noRefresh = mk({ user: { id: "u1" }, access_token: "x.y.z", expires_at: nowSec - 3600 });
  const h1 = sessionHarness({ storage: noRefresh, refreshImpl: async () => ({ data: {}, error: null }) });
  assert.equal(h1.sandbox.__getPersistedSession(), null);
  assert.equal(noRefresh.getItem("sb-test-auth-token"), null);

  const recent = mk({
    user: { id: "u1" }, access_token: "x.y.z",
    expires_at: nowSec - 3600, refresh_token: "r1"
  });
  const h2 = sessionHarness({ storage: recent, refreshImpl: async () => ({ data: {}, error: null }) });
  assert.equal(h2.sandbox.__getPersistedSession()?.needsRefresh, true);

  const ancient = mk({
    user: { id: "u1" }, access_token: "x.y.z",
    expires_at: nowSec - 31 * 86400, refresh_token: "r1"
  });
  const h3 = sessionHarness({ storage: ancient, refreshImpl: async () => ({ data: {}, error: null }) });
  assert.equal(h3.sandbox.__getPersistedSession(), null);
});

test("audit 9: refresh single-flight + expired clears, unavailable keeps", async () => {
  const storage = memoryStorage({
    "sb-test-auth-token": JSON.stringify({ refresh_token: "r1", user: { id: "u1" } })
  });
  let release;
  const gate = new Promise(r => { release = r; });
  const ok = sessionHarness({
    storage,
    refreshImpl: async () => {
      await gate;
      return { data: { session: { access_token: "a", user: { id: "u1" } } }, error: null };
    }
  });
  const p1 = ok.sandbox.window.JEVEXA_REFRESH_SESSION();
  const p2 = ok.sandbox.window.JEVEXA_REFRESH_SESSION();
  release();
  const [s1, s2] = await Promise.all([p1, p2]);
  assert.equal(ok.calls.refresh, 1, "parallel refreshes share one call");
  assert.equal(s1.access_token, "a");
  assert.equal(s2.access_token, "a");

  const expired = sessionHarness({
    storage,
    refreshImpl: async () => ({ data: {}, error: { status: 400, code: "invalid_grant" } })
  });
  assert.equal(await expired.sandbox.window.JEVEXA_REFRESH_SESSION(), null);
  assert.equal(expired.sandbox.window.JEVEXA_LAST_AUTH_FAILURE, "expired");
  assert.ok(expired.calls.clear >= 1, "invalid refresh clears stale auth");

  const down = sessionHarness({
    storage,
    refreshImpl: async () => { throw new Error("network down"); }
  });
  assert.equal(await down.sandbox.window.JEVEXA_REFRESH_SESSION(), null);
  assert.equal(down.sandbox.window.JEVEXA_LAST_AUTH_FAILURE, "unavailable");
  assert.equal(down.calls.clear, 0, "network failure must not destroy stored session");
});

// ---- nav-auth verification ------------------------------------------------
function navAuthHarness({ storage, fetchImpl }) {
  const listeners = {};
  const sandbox = {
    console,
    localStorage: storage,
    sessionStorage: memoryStorage(),
    location: { pathname: "/pricing", origin: "https://jevexaai.com" },
    navigator: {},
    fetch: fetchImpl,
    AbortController,
    setTimeout, clearTimeout,
    CustomEvent: class { constructor(type, opts) { this.type = type; this.detail = opts?.detail; } },
    Element: class {},
    document: {
      readyState: "complete",
      documentElement: { classList: { remove: () => {} } },
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: () => null,
      addEventListener: () => {}
    },
    window: null
  };
  sandbox.window = {
    JEVEXA_SUPABASE_CONFIG: { url: "https://byopcuspgnhwsrmsxqvm.supabase.co", anonKey: "anon" },
    addEventListener: (type, fn) => { listeners[type] = fn; },
    dispatchEvent: () => {}
  };
  sandbox.globalThis = sandbox;
  runInNewContext(read("nav-auth.js"), sandbox);
  return sandbox;
}

test("audit 9: nav-auth clears stale session on definitive refresh failure, keeps on network error", async () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const seed = () => memoryStorage({
    "sb-test-auth-token": JSON.stringify({
      user: { id: "u1", email: "a@b.c" }, access_token: "x.y.z",
      expires_at: nowSec - 3600, refresh_token: "r1"
    }),
    jevexa_persisted_session: JSON.stringify({ user: { id: "u1" }, timestamp: Date.now() })
  });

  const storage1 = seed();
  navAuthHarness({
    storage: storage1,
    fetchImpl: async () => new Response("{}", { status: 400 })
  });
  await new Promise(r => setTimeout(r, 30));
  assert.equal(storage1.getItem("sb-test-auth-token"), null, "invalid refresh clears stored session");
  assert.equal(storage1.getItem("jevexa_persisted_session"), null);

  const storage2 = seed();
  navAuthHarness({
    storage: storage2,
    fetchImpl: async () => { throw new Error("offline"); }
  });
  await new Promise(r => setTimeout(r, 30));
  assert.ok(storage2.getItem("sb-test-auth-token"), "network error keeps stored session");
});

// ---- worker: newsletter / unsubscribe / csp / telemetry -------------------
const baseEnv = {
  JEVEXA_ENVIRONMENT: "production",
  SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
  TURNSTILE_SECRET_KEY: "unit-turnstile-secret"
};

function stubFetch(t, handler) {
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    const parsed = new URL(String(url));
    if (parsed.pathname === "/rest/v1/rpc/jevexa_rate_limit_check") {
      return Response.json({ allowed: true });
    }
    return handler(parsed, init);
  });
}

test("audit 15: newsletter generic response (new == duplicate), honeypot stores nothing", async t => {
  const inserts = [];
  let duplicate = false;
  stubFetch(t, async (parsed, init) => {
    if (parsed.pathname === "/rest/v1/newsletter_subscribers") {
      inserts.push(JSON.parse(init.body));
      return duplicate
        ? new Response("duplicate key", { status: 409 })
        : new Response(null, { status: 201 });
    }
    throw new Error("unexpected " + parsed.pathname);
  });
  const post = body => worker.fetch(new Request("https://jevexaai.com/api/newsletter", {
    method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.9" },
    body: JSON.stringify(body)
  }), baseEnv);

  const fresh = await post({ email: "new@example.com" });
  duplicate = true;
  const dup = await post({ email: "new@example.com" });
  assert.equal(fresh.status, 200);
  assert.equal(dup.status, 200);
  assert.deepEqual(await dup.json(), await fresh.json(), "duplicate indistinguishable from new");

  const before = inserts.length;
  const bot = await post({ email: "bot@example.com", website: "https://spam.example" });
  assert.equal(bot.status, 200);
  assert.equal(inserts.length, before, "honeypot submission stored nothing");
});

test("audit 15: unsubscribe GET is prefetch-safe confirm page, POST deletes", async t => {
  const deletes = [];
  stubFetch(t, async (parsed, init) => {
    if (parsed.pathname === "/rest/v1/newsletter_subscribers" && init.method === "DELETE") {
      deletes.push(parsed.search);
      return new Response(null, { status: 204 });
    }
    throw new Error("unexpected " + parsed.pathname);
  });
  // Token = sha256(secret + ":newsletter-unsubscribe:" + email)
  const { createHash } = await import("node:crypto");
  const email = "reader@example.com";
  const token = createHash("sha256")
    .update("unit-turnstile-secret:newsletter-unsubscribe:" + email).digest("hex");
  const url = `https://jevexaai.com/api/newsletter/unsubscribe?email=${encodeURIComponent(email)}&token=${token}`;

  const get = await worker.fetch(new Request(url), baseEnv);
  assert.equal(get.status, 200);
  assert.match(await get.text(), /<form method="POST"/);
  assert.equal(deletes.length, 0, "GET (prefetch) must not delete");

  const post = await worker.fetch(new Request(url, { method: "POST" }), baseEnv);
  assert.equal(post.status, 200);
  assert.match(await post.text(), /removed from JEVEXA/);
  assert.equal(deletes.length, 1);
});

test("audit 12: CSP report endpoint accepts reports, rejects GET", async () => {
  const post = await worker.fetch(new Request("https://jevexaai.com/api/csp-report", {
    method: "POST",
    headers: { "Content-Type": "application/csp-report", "CF-Connecting-IP": "192.0.2.10" },
    body: JSON.stringify({ "csp-report": {
      "violated-directive": "script-src-attr",
      "blocked-uri": "inline",
      "document-uri": "https://jevexaai.com/pricing?secret=1",
      disposition: "enforce"
    } })
  }), baseEnv);
  assert.equal(post.status, 204);
  const get = await worker.fetch(new Request("https://jevexaai.com/api/csp-report"), baseEnv);
  assert.equal(get.status, 405);
});

test("audit 15: client cannot forge purchase_completed telemetry", async t => {
  stubFetch(t, async () => { throw new Error("must not store forged event"); });
  const res = await worker.fetch(new Request("https://jevexaai.com/api/telemetry/event", {
    method: "POST",
    headers: {
      "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.11",
      Origin: "https://jevexaai.com", "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/120"
    },
    body: JSON.stringify({ event: "purchase_completed", path: "/checkout", pack: "mini", outcome: "success" })
  }), { ...baseEnv, JEVEXA_TELEMETRY_ENABLED: "true" });
  assert.equal(res.status, 403);
});

// ---- worker: admin MFA + rate fail-closed ---------------------------------
const ADMIN_EMAIL = "admin@example.com";
function jwtWithClaims(claims) {
  const b64 = obj => Buffer.from(JSON.stringify(obj)).toString("base64url");
  return `${b64({ alg: "HS256" })}.${b64(claims)}.signature`;
}
function adminStub(t, { rateOk = true } = {}) {
  t.mock.method(globalThis, "fetch", async url => {
    const parsed = new URL(String(url));
    if (parsed.pathname === "/rest/v1/rpc/jevexa_rate_limit_check") {
      return rateOk ? Response.json({ allowed: true })
        : new Response("rpc down", { status: 500 });
    }
    if (parsed.pathname === "/auth/v1/user") {
      return Response.json({ id: "admin-1", email: ADMIN_EMAIL, email_confirmed_at: "2026-01-01T00:00:00Z" });
    }
    if (parsed.pathname === "/rest/v1/Contacts") return Response.json([]);
    throw new Error("unexpected " + parsed.pathname);
  });
}
const adminReq = aal => new Request("https://jevexaai.com/api/admin/contacts", {
  headers: { Authorization: `Bearer ${jwtWithClaims({ aal, sub: "admin-1" })}`, "CF-Connecting-IP": "192.0.2.12" }
});
const adminEnv = extra => ({ ...baseEnv, JEVEXA_ADMIN_EMAIL: ADMIN_EMAIL, ...extra });

test("audit 11: admin MFA enforce-by-default in production (r176), explicit log allows aal1, enforce allows aal2", async t => {
  adminStub(t);
  const unsetMode = await worker.fetch(adminReq("aal1"), adminEnv({}));
  assert.equal(unsetMode.status, 403, "production unset enforces (fail-closed)");
  const logMode = await worker.fetch(adminReq("aal1"),
    adminEnv({ JEVEXA_ADMIN_REQUIRE_AAL2: "log" }));
  assert.equal(logMode.status, 200, "explicit log mode never locks owner out");
  const enforced1 = await worker.fetch(adminReq("aal1"),
    adminEnv({ JEVEXA_ADMIN_REQUIRE_AAL2: "enforce" }));
  assert.equal(enforced1.status, 403);
  assert.equal((await enforced1.json()).code, "admin_mfa_required");
  const enforced2 = await worker.fetch(adminReq("aal2"),
    adminEnv({ JEVEXA_ADMIN_REQUIRE_AAL2: "enforce" }));
  assert.equal(enforced2.status, 200);
});

test("audit 13: sensitive buckets fail closed when distributed limiter errors", async t => {
  adminStub(t, { rateOk: false });
  const admin = await worker.fetch(adminReq("aal2"), adminEnv({}));
  assert.equal(admin.status, 429, "admin fails closed on limiter outage");

  const newsletter = await worker.fetch(new Request("https://jevexaai.com/api/newsletter", {
    method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.13" },
    body: JSON.stringify({ email: "x@example.com" })
  }), baseEnv);
  assert.equal(newsletter.status, 429, "newsletter fails closed on limiter outage");
});

// ---- webhooks: derived idempotency + per-IP limit --------------------------
test("audit 15/18: inbound webhook without idempotency key dedupes deterministically", async () => {
  const endpointId = "123e4567-e89b-12d3-a456-426614174000";
  const secret = "whsec_test_secret_for_unit_test_only";
  const body = JSON.stringify({ event: "lead.created", data: { name: "Lead" } });
  const ts = Math.floor(Date.now() / 1000);
  const signature = await signPayload(secret, ts, body);
  const insertedKeys = [];
  const seen = new Set();
  const rateBuckets = [];
  const deps = {
    json: (obj, status = 200) => Response.json(obj, { status }),
    getSupabaseConfig: () => ({}),
    getAuthenticatedUser: async () => null,
    readJsonResponse: async res => res.json().catch(() => null),
    allowRateLimit: async (env, bucket) => { rateBuckets.push(bucket); return true; },
    sbRequest: async (cfg, path, options = {}) => {
      if (path.startsWith("/rest/v1/webhook_endpoints")) {
        return Response.json([{ id: endpointId, user_id: "u1", event_types: ["lead.created"], enabled: true }]);
      }
      if (path.startsWith("/rest/v1/webhook_secrets")) {
        return Response.json([{ secret }]);
      }
      if (path.startsWith("/rest/v1/webhook_events") && options.method === "POST") {
        const key = JSON.parse(options.body).idempotency_key;
        insertedKeys.push(key);
        if (seen.has(key)) return new Response("conflict", { status: 409 });
        seen.add(key);
        return Response.json([{ id: "evt-1" }], { status: 201 });
      }
      if (path.startsWith("/rest/v1/webhook_events")) {
        return Response.json([{ id: "evt-1" }]);
      }
      if (path.startsWith("/rest/v1/webhook_deliveries")) {
        return Response.json([{ id: "d1" }], { status: 201 });
      }
      if (path.startsWith("/rest/v1/webhook_outbound")) return Response.json([]);
      if (path.startsWith("/rest/v1/crm_leads")) return Response.json([{ id: "lead-1" }], { status: 201 });
      return Response.json([]);
    }
  };
  const makeReq = () => new Request(`https://jevexaai.com/api/webhooks/inbound/${endpointId}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.20",
      "x-jevexa-signature": signature, "x-jevexa-timestamp": String(ts)
    },
    body
  });
  const env = { JEVEXA_WEBHOOKS_ENABLED: "true" };
  const first = await handleWebhooks(makeReq(), env, deps);
  assert.equal(first.status, 202);
  const second = await handleWebhooks(makeReq(), env, deps);
  assert.equal(second.status, 200);
  assert.equal((await second.json()).duplicate, true, "replayed delivery deduped");
  assert.equal(insertedKeys.length, 2);
  assert.equal(insertedKeys[0], insertedKeys[1], "derived key deterministic");
  assert.match(insertedKeys[0], /^derived:[0-9a-f]{64}$/);
  assert.ok(rateBuckets.includes("webhook_inbound_ip"), "per-IP limit applied");
});

// ---- credit policy ---------------------------------------------------------
test("audit 16/17: image floor 12/45 and unknown tier fails closed", () => {
  assert.equal(calculateUsageCredits({ totalTokens: 1, generatedImages: 1 }).credits, 12);
  assert.equal(calculateUsageCredits({
    totalTokens: 1, generatedImages: 1, generatedImageCredits: 45
  }).credits, 45);
  assert.equal(isKnownTier("pro"), true);
  assert.equal(isKnownTier("nope"), false);
  assert.throws(() => calculateUsageCredits({ tier: "nope", totalTokens: 10 }), /Unknown credit tier/);
});

// ---- migration #33 static contract ----------------------------------------
test("audit 14/16: migration 33 revokes direct writes, caps, floor, smoothing", () => {
  const sql = read("supabase/migrations/20261228000300_security_hardening.sql");
  assert.match(sql, /20261228000200/);
  assert.match(sql, /revoke all on public\.crm_leads/);
  assert.match(sql, /grant select, delete on public\.crm_leads/);
  assert.doesNotMatch(sql, /grant (all|insert|update)[^;]*to authenticated/);
  assert.match(sql, /jevexa_crm_leads_cap/);
  assert.match(sql, /when 'ultra' then 25000/);
  assert.match(sql, /jevexa_owner_immutable/);
  assert.match(sql, /prev_hit_count/);
  assert.match(sql, /then 45::numeric else 12::numeric/);
  assert.doesNotMatch(sql, /image_generation[^\n]*then 2::numeric/);
  assert.match(sql, /confirm_token_hash/);
  assert.match(sql, /'20261228000300'/);
});
