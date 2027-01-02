import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import worker from "../worker.js";

const CANONICAL_ADMIN_EMAIL = "maazofficial107@gmail.com";

const baseEnv = {
  JEVEXA_ENVIRONMENT: "production",
  SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
  JEVEXA_ADMIN_EMAIL: CANONICAL_ADMIN_EMAIL,
  JEVEXA_ADMIN_REQUIRE_AAL2: "log", // explicit: r176 prod-unset enforces
  JEVEXA_TELEMETRY_ENABLED: "true"
};

function stubAuthAndData(t, userByToken, contacts = []) {
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    const parsed = new URL(String(url));
    if (parsed.pathname === "/rest/v1/rpc/jevexa_rate_limit_check") {
      return Response.json({ allowed: true });
    }
    if (parsed.pathname === "/auth/v1/user") {
      const headers = init.headers instanceof Headers ? init.headers : new Headers(init.headers);
      const auth = headers.get("Authorization") || "";
      const user = userByToken[auth];
      if (!user) return new Response("unauthorized", { status: 401 });
      return Response.json(user);
    }
    if (parsed.pathname === "/rest/v1/Contacts") {
      return Response.json(contacts);
    }
    if (parsed.pathname === "/rest/v1/rpc/jevexa_telemetry_summary") {
      const payload = JSON.parse(init.body || "{}");
      return Response.json({
        windowDays: payload.p_days || 30,
        totals: { pageViews: 42, routeImpressions: 84, uniqueDailySessions: 17 }
      });
    }
    return assert.fail(`Unexpected upstream request: ${parsed.pathname}`);
  });
}

test("admin auth lockdown: fail-closed 503 when unset or malformed", async t => {
  t.mock.method(globalThis, "fetch", async url => {
    assert.fail(`Must not call upstream when admin email is unset: ${url}`);
  });

  for (const endpoint of ["/api/admin/contacts", "/api/admin/telemetry"]) {
    for (const badValue of [undefined, "", "   ", "not-an-email"]) {
      const res = await worker.fetch(
        new Request(`https://jevexaai.com${endpoint}`, {
          headers: { Authorization: "Bearer any-token" }
        }),
        { ...baseEnv, JEVEXA_ADMIN_EMAIL: badValue }
      );
      assert.equal(res.status, 503, `${endpoint} with ${JSON.stringify(badValue)}`);
      assert.equal(res.headers.get("Cache-Control"), "no-store");
      assert.equal(res.headers.get("X-Robots-Tag"), "noindex, nofollow");
      const body = await res.json();
      assert.equal(body.ok, false);
      assert.equal(body.code, "admin_not_configured");
    }
  }
});

test("admin auth lockdown: 401 on missing or invalid Bearer token", async t => {
  stubAuthAndData(t, {});

  for (const endpoint of ["/api/admin/contacts", "/api/admin/telemetry"]) {
    const missing = await worker.fetch(new Request(`https://jevexaai.com${endpoint}`), baseEnv);
    assert.equal(missing.status, 401);
    assert.equal(missing.headers.get("Cache-Control"), "no-store");
    const missingBody = await missing.json();
    assert.equal(missingBody.ok, false);
    assert.equal(missingBody.code, "auth_required");

    const invalid = await worker.fetch(
      new Request(`https://jevexaai.com${endpoint}`, {
        headers: { Authorization: "Bearer invalid-tok" }
      }),
      baseEnv
    );
    assert.equal(invalid.status, 401);
    assert.equal(invalid.headers.get("Cache-Control"), "no-store");
    const invalidBody = await invalid.json();
    assert.equal(invalidBody.ok, false);
    assert.equal(invalidBody.code, "auth_required");
  }
});

test("admin auth lockdown: 403 on non-admin and unconfirmed email", async t => {
  stubAuthAndData(t, {
    "Bearer non-admin": {
      id: "user-non-admin",
      email: "visitor@example.com",
      email_confirmed_at: "2026-01-01T00:00:00Z"
    },
    "Bearer unconfirmed-admin": {
      id: "user-unconfirmed-admin",
      email: CANONICAL_ADMIN_EMAIL
    }
  });

  for (const endpoint of ["/api/admin/contacts", "/api/admin/telemetry"]) {
    const nonAdmin = await worker.fetch(
      new Request(`https://jevexaai.com${endpoint}`, {
        headers: { Authorization: "Bearer non-admin" }
      }),
      baseEnv
    );
    assert.equal(nonAdmin.status, 403);
    assert.equal(nonAdmin.headers.get("Cache-Control"), "no-store");
    const nonAdminBody = await nonAdmin.json();
    assert.equal(nonAdminBody.ok, false);
    assert.equal(nonAdminBody.code, "admin_forbidden");

    const unconfirmed = await worker.fetch(
      new Request(`https://jevexaai.com${endpoint}`, {
        headers: { Authorization: "Bearer unconfirmed-admin" }
      }),
      baseEnv
    );
    assert.equal(unconfirmed.status, 403);
    assert.equal(unconfirmed.headers.get("Cache-Control"), "no-store");
    const unconfirmedBody = await unconfirmed.json();
    assert.equal(unconfirmedBody.ok, false);
    assert.equal(unconfirmedBody.code, "email_unconfirmed");
  }
});

test("admin auth lockdown: allows confirmed canonical admin with trim/lowercase normalization", async t => {
  const sampleContacts = [{ name: "Test Lead", email: "lead@example.com", message: "Hello" }];
  stubAuthAndData(
    t,
    {
      "Bearer admin-ok": {
        id: "admin-1",
        email: "  MaazOfficial107@GMAIL.COM  ",
        confirmed_at: "2026-02-01T00:00:00Z"
      }
    },
    sampleContacts
  );

  const normalizedEnv = { ...baseEnv, JEVEXA_ADMIN_EMAIL: "  maazofficial107@gmail.com  " };

  const contactsRes = await worker.fetch(
    new Request("https://jevexaai.com/api/admin/contacts", {
      headers: { Authorization: "Bearer admin-ok" }
    }),
    normalizedEnv
  );
  assert.equal(contactsRes.status, 200);
  assert.equal(contactsRes.headers.get("Cache-Control"), "no-store");
  const contactsJson = await contactsRes.json();
  assert.equal(contactsJson.ok, true);
  assert.deepEqual(contactsJson.contacts, sampleContacts);

  for (const days of [7, 30, 90]) {
    const telRes = await worker.fetch(
      new Request(`https://jevexaai.com/api/admin/telemetry?days=${days}`, {
        headers: { Authorization: "Bearer admin-ok" }
      }),
      normalizedEnv
    );
    assert.equal(telRes.status, 200);
    assert.equal(telRes.headers.get("Cache-Control"), "no-store");
    const telJson = await telRes.json();
    assert.equal(telJson.ok, true);
    assert.equal(telJson.windowDays, days);
  }

  const headRes = await worker.fetch(
    new Request("https://jevexaai.com/api/admin/telemetry?days=7", {
      method: "HEAD",
      headers: { Authorization: "Bearer admin-ok" }
    }),
    normalizedEnv
  );
  assert.equal(headRes.status, 200);
  assert.equal(headRes.headers.get("Cache-Control"), "no-store");
});

test("admin.html contains zero hardcoded emails/secrets and ships flagship UX controls", async () => {
  const adminHtml = await readFile(new URL("../admin.html", import.meta.url), "utf8");

  assert.doesNotMatch(adminHtml, /maazofficial107@gmail\.com/i);
  assert.doesNotMatch(adminHtml, /owner@jevexaai\.com/i);
  assert.doesNotMatch(adminHtml, /admin@jevexaai\.com/i);
  assert.doesNotMatch(adminHtml, /SUPABASE_SERVICE_ROLE_KEY/i);
  assert.doesNotMatch(adminHtml, /\.from\('Contacts'\)/);

  // Login UX: password toggle, reset password flow, cooldown, double-submit lock, AbortController, 403 switch
  assert.match(adminHtml, /id="togglePasswordBtn"/);
  assert.match(adminHtml, /aria-pressed="false"/);
  assert.match(adminHtml, /aria-label="Show password"/);
  assert.match(adminHtml, /resetPasswordForEmail/);
  assert.match(adminHtml, /id="resetForm"/);
  assert.match(adminHtml, /jevexa_reset_until_/);
  assert.match(adminHtml, /btn\.id\s*=\s*'adminSwitchAccountBtn'/);
  assert.match(adminHtml, /clearAdminAuthStorage/);
  assert.match(adminHtml, /new AbortController\(\)/);
  assert.match(adminHtml, /loginInFlight/);

  // Dashboard UX: refresh, last updated, search, copy email, telemetry window selector, reduced motion
  assert.match(adminHtml, /id="refreshAllBtn"/);
  assert.match(adminHtml, /id="lastUpdatedLabel"/);
  assert.match(adminHtml, /id="contactsSearch"/);
  assert.match(adminHtml, /copyText\(/);
  assert.match(adminHtml, /data-days="7"/);
  assert.match(adminHtml, /data-days="30"/);
  assert.match(adminHtml, /data-days="90"/);
  assert.match(adminHtml, /prefers-reduced-motion:\s*reduce/);

  // Visual regression guards: dark autofill & single centered password visibility icon
  for (const state of [":-webkit-autofill", ":-webkit-autofill:hover", ":-webkit-autofill:focus", ":-webkit-autofill:active"]) {
    assert.ok(adminHtml.includes(`.field input${state}`), `Missing autofill rule for ${state}`);
  }
  assert.match(adminHtml, /box-shadow:0 0 0 1000px #0e1424 inset !important/);
  assert.match(adminHtml, /-webkit-text-fill-color:#f8fafc !important/);
  assert.match(adminHtml, /caret-color:#f8fafc/);
  assert.match(adminHtml, /\[hidden\]\{\s*display:none !important;\s*\}/);
  assert.match(adminHtml, /\.password-wrap input::-ms-reveal,\s*\.password-wrap input::-ms-clear\{\s*display:none;\s*\}/);
  assert.match(adminHtml, /\.password-wrap input\{\s*padding-right:52px;\s*\}/);
  assert.match(adminHtml, /\.pw-toggle\{[\s\S]*?top:50%;[\s\S]*?transform:translateY\(-50%\);/);

  const toggleBtnMatch = adminHtml.match(/<button[^>]*id="togglePasswordBtn"[^>]*>([\s\S]*?)<\/button>/);
  assert.ok(toggleBtnMatch, "Expected #togglePasswordBtn markup");
  const toggleSvgs = toggleBtnMatch[1].match(/<svg\b/g) || [];
  assert.equal(toggleSvgs.length, 1, "Expected exactly one <svg> icon inside #togglePasswordBtn");
  assert.doesNotMatch(adminHtml, /eyeOffIcon/);
  assert.doesNotMatch(adminHtml, /eyeOpenIcon/);
});
