import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import worker from "../worker.js";
import { handlePolar } from "../polar.mjs";

const rootDir = process.cwd();
const read = (rel) => fs.readFileSync(path.join(rootDir, rel), "utf8");

test("A-to-Z Audit 1: outreach.js uses server-accepted 'Opened in Gmail' status and updates cache on delete", () => {
  const outreach = read("outreach.js");
  assert.ok(outreach.includes("updateSequenceStatus('Opened in Gmail')"));
  assert.ok(!outreach.includes("updateSequenceStatus('Opened Gmail Web Draft')"));
  const delStart = outreach.indexOf("async function deleteSavedSequence(");
  const delEnd = outreach.indexOf("function loadSequenceIntoWorkspace(", delStart);
  const delBody = outreach.slice(delStart, delEnd);
  assert.equal((delBody.match(/sessionStorage\.setItem\(scopedKey\('jevexa_outreach_sequences_cache'\)/g) || []).length, 2);
});

test("A-to-Z Audit 2: worker.js invalid OCR fileData 400, image SSRF & error hygiene, retired-gateway stub preserved, CRLF strip", async () => {
  const workerSrc = read("worker.js");
  // r150: invalid fileData is rejected even when text is present (never
  // silently ignored), so the guard no longer exempts documentText.
  assert.match(workerSrc, /if \(fileData && !inlineFilePart\) \{\n    return \{ error: "Unsupported or invalid file format\./);
  assert.match(workerSrc, /if \(isBlockedSsrfHost\(parsedUrl\)\) return null;/);
  assert.match(workerSrc, /redirect:\s*"error"/);
  assert.ok(!workerSrc.includes('return releaseWithError(lastProviderError?.message || "Image generation failed. Reserved credits were released.", 502);'));
  assert.match(workerSrc, /retiredGatewayResponse\("RapidGateway"\)/);
  assert.match(workerSrc, /subject\.replace\(\/\[\\r\\n\]\+\/g, " "\)\.trim\(\)/);
  assert.ok(!workerSrc.includes("const releaseWithError = async (message, status) => {\n    const released = await releaseChatReservation(cfg, user.id, parsed.requestId);\n    return json({\n      error: released ? message : \"AI Lead Scoring failed"));

  // Existing contract preserved: www host redirect preserves path & query; http non-www canonicalizes path
  const res = await worker.fetch(new Request("http://jevexaai.com/pricing.html", { redirect: "manual" }), {});
  assert.equal(res.status, 301);
  assert.equal(res.headers.get("location"), "https://jevexaai.com/pricing");

  const resQuery = await worker.fetch(new Request("https://www.jevexaai.com/pricing?plan=pro", { redirect: "manual" }), {});
  assert.equal(resQuery.status, 301);
  assert.equal(resQuery.headers.get("location"), "https://jevexaai.com/pricing?plan=pro");
});

test("A-to-Z Audit 3: worker.js CRM PATCH 404 on missing row, social release check, and invalid OCR fileData returns 400", async () => {
  const userId = "11111111-1111-4111-8111-111111111111";
  const rowId = "22222222-2222-4222-8222-222222222222";
  const reqId = "33333333-3333-4333-8333-333333333333";
  const fakeAnonJwt = [
    Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url"),
    Buffer.from(JSON.stringify({ role: "anon", ref: "byopcuspgnhwsrmsxqvm" })).toString("base64url"),
    "sig"
  ].join(".");
  const env = {
    JEVEXA_ENVIRONMENT: "production",
    SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
    SUPABASE_ANON_KEY: fakeAnonJwt,
    SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
    GEMINI_API_KEY: "fake-gemini-key"
  };

  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.includes("/auth/v1/user")) {
      return new Response(JSON.stringify({ id: userId, email: "test@example.com" }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (u.includes("/rest/v1/crm_leads") && init.method === "PATCH") {
      return new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify({}), { status: 200, headers: { "Content-Type": "application/json" } });
  };

  try {
    const leadPatch = await worker.fetch(new Request(`https://jevexaai.com/api/crm/leads/${rowId}`, {
      method: "PATCH",
      headers: { Authorization: "Bearer tok", "Content-Type": "application/json" },
      body: JSON.stringify({ id: rowId, name: "Ghost Lead" })
    }), env);
    assert.equal(leadPatch.status, 404, await leadPatch.clone().text());

    const contactPatch = await worker.fetch(new Request(`https://jevexaai.com/api/crm/contacts/${rowId}`, {
      method: "PATCH",
      headers: { Authorization: "Bearer tok", "Content-Type": "application/json" },
      body: JSON.stringify({ id: rowId, name: "Ghost Contact" })
    }), env);
    assert.equal(contactPatch.status, 404, await contactPatch.clone().text());

    const badOcr = await worker.fetch(new Request("https://jevexaai.com/api/ocr/extract", {
      method: "POST",
      headers: { Authorization: "Bearer tok", "Content-Type": "application/json" },
      body: JSON.stringify({
        requestId: reqId,
        fileData: "data:application/octet-stream;base64,QUJDREVGR0hJSktMTU5PUA==",
        documentText: ""
      })
    }), env);
    assert.equal(badOcr.status, 400, await badOcr.clone().text());
  } finally {
    globalThis.fetch = origFetch;
  }

  const workerSrc = read("worker.js");
  assert.match(workerSrc, /const released = await releaseChatReservation\(cfg, user\.id, parsed\.requestId\);/);
  assert.match(workerSrc, /if \(!released\) \{[\s\S]{0,300}social_ai_unavailable/);
});

test("A-to-Z Audit 4: Client-side correctness fixes (credits, ocr, premium, turnstile, boost, workflows, nav-auth, support, polar)", () => {
  const credits = read("credits.js");
  // r125 v3: used under reply, remaining in header — no footer receipt parsing.
  assert.ok(credits.includes("chat-used-credits"));
  assert.ok(credits.includes("credits remaining"));
  assert.ok(credits.includes("if (!getPersistedUserId()) void syncGuestChatIndicator();"));

  const ocr = read("ocr.js");
  // r150: missing line-item numbers render as an em dash (never a
  // fabricated value) via cleanOcrNumber null checks.
  assert.ok(ocr.includes("const qtyNum = cleanOcrNumber(item.quantity);"));
  assert.ok(ocr.includes("qtyNum === null ? '—'"));
  assert.ok(ocr.includes("const unitNum = cleanOcrNumber(item.unit_price);"));
  assert.ok(ocr.includes("unitNum === null ? '—'"));
  assert.ok(ocr.includes("const totNum = cleanOcrNumber(item.total);"));
  assert.ok(ocr.includes("totNum === null ? '—'"));

  const premium = read("premium.js");
  const errIdx = premium.indexOf("toastEl.classList.add('toast-error')");
  const okIdx = premium.indexOf("toastEl.classList.add('toast-success')");
  assert.ok(errIdx > 0 && okIdx > 0 && errIdx < okIdx, "toast-error must be checked before toast-success");

  const turnstile = read("turnstile.js");
  assert.ok(turnstile.includes("if (!dialog.open) return fail('dialog-not-open');")); // NEW-01 r160 diagnostic code
  assert.ok(turnstile.includes("if (dialog.open) dialog.close();"));

  const boost = read("boost.js");
  assert.ok(boost.includes("if (!toast) return;"));

  const workflows = read("workflows.js");
  assert.ok(workflows.includes("flex-wrap:wrap;"));
  // r150 flagship: per-step output is its own full-width block element.
  assert.ok(workflows.includes("out.className = 'workflow-step-output';"));

  const navAuth = read("nav-auth.js");
  assert.ok(navAuth.includes("select=balance,monthly_credits,topup_credits,plan"));

  const support = read("support.js");
  assert.ok(support.includes("|disclaimer|security|blog|"));

  const polar = read("polar.mjs");
  assert.ok(polar.includes("const userId = d.customer?.external_id || d.external_customer_id || meta.user_id;"));
  assert.equal(typeof handlePolar, "function");

  const pkg = JSON.parse(read("package.json"));
  for (const file of ["boost.js", "turnstile.js", "credit-policy.mjs", "social-copy.mjs", "studio-truth.mjs", "scripts/build-assets.mjs"]) {
    assert.ok(pkg.scripts.check.includes(file), `package.json check script missing ${file}`);
  }
});

test("A-to-Z Audit 5: All indexable HTML pages carry unified WebSite JSON-LD, consistent nav-auth versions, and zero stale WhatsApp references", () => {
  const indexable = [
    ...fs.readdirSync(rootDir).filter(f => f.endsWith(".html") && !["admin.html", "404.html", "checkout.html", ...["acceptable-use.html", "cookies.html", "data-deletion.html", "offline.html"]].includes(f)), // noindex redirect/offline stubs are not indexable pages
    ...fs.readdirSync(path.join(rootDir, "blog")).filter(f => f.endsWith(".html")).map(f => path.join("blog", f))
  ].sort();

  for (const rel of indexable) {
    const html = read(rel);
    const ldMatches = [...html.matchAll(/<script\s+type="application\/ld\+json">([\s\S]*?)<\/script>/gi)];
    assert.ok(ldMatches.length >= 1, `${rel} missing JSON-LD`);
    let foundWebSite = false;
    for (const m of ldMatches) {
      const parsed = JSON.parse(m[1]);
      const nodes = Array.isArray(parsed["@graph"]) ? parsed["@graph"] : [parsed];
      for (const node of nodes) {
        if (node["@type"] === "WebSite") {
          foundWebSite = true;
          assert.equal(node.name, "JEVEXA AI", `${rel} WebSite.name`);
          assert.equal(node.url, "https://jevexaai.com/", `${rel} WebSite.url`);
          assert.ok(Array.isArray(node.alternateName) && node.alternateName.includes("JEVEXA") && node.alternateName.includes("JEVEXAAI"), `${rel} alternateName`);
        }
      }
    }
    assert.ok(foundWebSite, `${rel} missing WebSite JSON-LD node`);
    assert.ok(!/WhatsApp\/Email|or WhatsApp\./i.test(html), `${rel} has stale WhatsApp support text`);
    if (html.includes("nav-auth.min.js")) {
      assert.ok(html.includes("/assets/js/nav-auth.min.js?v=r175-20270102"), `${rel} nav-auth version mismatch`);
    }
  }
});
