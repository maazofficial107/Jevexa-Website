import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import worker from "../worker.js";
import {
  resetD1ArchiveStateForTests,
  getD1ArchiveBufferStats,
  verifyD1Persistence,
  logActivityToD1
} from "../d1-archive.mjs";
import { recordRouteImpression } from "../telemetry.mjs";

const USER_ID = "11111111-1111-4111-8111-111111111111";

function createInMemoryD1({ failWith = null } = {}) {
  const activityRows = [];
  const telemetryRows = [];
  const batchCalls = [];

  const makeStmt = (sql) => {
    const stmtObj = {
      sql,
      args: [],
      bind(...args) {
        return { sql, args, all: () => runAll(sql, args) };
      },
      all() {
        return runAll(sql, []);
      }
    };
    return stmtObj;
  };

  async function runAll(sql, args) {
    if (failWith) throw failWith;
    if (sql.includes("SELECT id FROM activity_logs WHERE id = ?")) {
      return { results: activityRows.filter(r => r.id === args[0]).map(r => ({ id: r.id })) };
    }
    if (sql.includes("SELECT COUNT(*) AS cnt FROM activity_logs")) {
      return { results: [{ cnt: activityRows.length }] };
    }
    if (sql.includes("SELECT COUNT(*) AS cnt FROM telemetry_archive")) {
      return { results: [{ cnt: telemetryRows.length }] };
    }
    if (sql.includes("FROM activity_logs")) {
      return { results: [...activityRows].reverse() };
    }
    return { results: [] };
  }

  return {
    activityRows,
    telemetryRows,
    batchCalls,
    prepare(sql) {
      return makeStmt(sql);
    },
    async batch(stmts) {
      batchCalls.push(stmts.length);
      if (failWith) throw failWith;
      for (const s of stmts) {
        if (s.sql.includes("INSERT OR IGNORE INTO activity_logs")) {
          const [id, user_id, event_type, source, path, status, metadata_json, day_utc, created_at] = s.args;
          if (!activityRows.some(r => r.id === id)) {
            activityRows.push({ id, user_id, event_type, source, path, status, metadata_json, day_utc, created_at });
          }
        } else if (s.sql.includes("INSERT OR IGNORE INTO telemetry_archive")) {
          const [id, day_utc, event_type, path, plan, cycle, pack, outcome, referrer_host, device_class, session_hash, sample_rate, weight, created_at] = s.args;
          if (!telemetryRows.some(r => r.id === id)) {
            telemetryRows.push({ id, day_utc, event_type, path, plan, cycle, pack, outcome, referrer_host, device_class, session_hash, sample_rate, weight, created_at });
          }
        } else if (s.sql.includes("DELETE FROM activity_logs WHERE id = ?")) {
          const idx = activityRows.findIndex(r => r.id === s.args[0]);
          if (idx >= 0) activityRows.splice(idx, 1);
        } else if (s.sql.includes("DELETE FROM telemetry_archive WHERE id = ?")) {
          const idx = telemetryRows.findIndex(r => r.id === s.args[0]);
          if (idx >= 0) telemetryRows.splice(idx, 1);
        }
      }
      return stmts.map(() => ({ success: true }));
    }
  };
}

function createInMemoryR2() {
  const objects = new Map();
  return {
    objects,
    async put(key, data, opts = {}) {
      const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
      objects.set(key, {
        key,
        bytes,
        size: bytes.byteLength,
        httpMetadata: opts.httpMetadata || {},
        customMetadata: opts.customMetadata || {},
        uploaded: new Date(),
        httpEtag: `"etag-${bytes.byteLength}"`,
        body: bytes
      });
    },
    async get(key) {
      return objects.get(key) || null;
    },
    async head(key) {
      const item = objects.get(key);
      return item ? { ...item } : null;
    },
    async delete(key) {
      objects.delete(key);
    },
    async list({ prefix = "" } = {}) {
      const list = [...objects.values()].filter(o => o.key.startsWith(prefix));
      return { objects: list, truncated: false };
    }
  };
}

test("D1 verifyD1Persistence probes write/read/delete and cleans up synthetic rows", async () => {
  resetD1ArchiveStateForTests();
  const db = createInMemoryD1();
  const res = await verifyD1Persistence(db, { probeWrite: true });
  assert.equal(res.ok, true);
  assert.equal(res.probeOk, true);
  assert.equal(res.activityCount, 0, "probe rows must be deleted after verification");
  assert.equal(res.telemetryCount, 0, "probe rows must be deleted after verification");
});

test("D1 transient errors use shorter cooldown and record sanitized failure detail", async () => {
  resetD1ArchiveStateForTests();
  const failingDb = createInMemoryD1({ failWith: new Error("timeout connecting for user@example.com Bearer secret123") });
  const res = await logActivityToD1({ DB: failingDb }, { eventType: "test_evt", source: "unit" }, { flushImmediately: true });
  assert.equal(res.ok, false);
  assert.equal(res.reason, "write_error");
  const stats = getD1ArchiveBufferStats();
  assert.equal(stats.inCooldown, true);
  assert.ok(!stats.lastFailureDetail.includes("user@example.com"));
  assert.ok(!stats.lastFailureDetail.includes("secret123"));
  assert.ok(stats.cooldownUntilMs - Date.now() <= 16_000, "transient write_error should use short 15s cooldown");
  resetD1ArchiveStateForTests();
});

test("recordRouteImpression flushes immediately to D1 so single-request isolates persist", async () => {
  resetD1ArchiveStateForTests();
  const db = createInMemoryD1();
  const env = {
    DB: db,
    JEVEXA_TELEMETRY_ENABLED: "true",
    D1_IMPRESSION_SAMPLE_RATE: "1.0",
    TELEMETRY_HASH_SALT: "test-salt-value-123456"
  };
  await recordRouteImpression(
    new Request("https://jevexaai.com/tools/ai-chatbot", {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
        "CF-Connecting-IP": "198.51.100.12"
      }
    }),
    env,
    "/tools/ai-chatbot",
    { config: () => ({}), rpc: async () => new Response("{}"), siteUrl: "https://jevexaai.com" }
  );
  assert.equal(db.telemetryRows.length, 1, "single impression must flush to D1 without waiting for 25-row batch");
  assert.equal(getD1ArchiveBufferStats().telemetryBuffered, 0);
  resetD1ArchiveStateForTests();
});

test("worker.js flushes D1 activity via ctx.waitUntil across all routes including /api/files and /api/telemetry/event", async () => {
  resetD1ArchiveStateForTests();
  const db = createInMemoryD1();
  const r2 = createInMemoryR2();
  const pending = [];
  const ctx = { waitUntil: (p) => pending.push(p) };
  const originalFetch = globalThis.fetch;

  const env = {
    DB: db,
    FILES_BUCKET: r2,
    JEVEXA_ENVIRONMENT: "production",
    JEVEXA_TELEMETRY_ENABLED: "true",
    TELEMETRY_HASH_SALT: "test-salt-value-123456",
    SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
    SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
    SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture"
  };

  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.endsWith("/auth/v1/user")) {
      return Response.json({ id: USER_ID, email: "user@example.com", email_confirmed_at: "2026-01-01T00:00:00Z" });
    }
    if (u.includes("/rest/v1/user_credits") || u.includes("/rest/v1/profiles") || u.includes("/rest/v1/subscriptions")) {
      return Response.json([]);
    }
    if (u.includes("/rest/v1/user_files") && init.method === "POST") {
      return Response.json([JSON.parse(init.body)], { status: 201 });
    }
    if (u.includes("/rest/v1/user_files")) {
      return Response.json([]);
    }
    return Response.json({ ok: true });
  };

  try {
    // 1. /api/telemetry/event writes BOTH telemetry_archive and activity_logs immediately
    const telRes = await worker.fetch(new Request("https://jevexaai.com/api/telemetry/event", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "CF-Connecting-IP": "198.51.100.77",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)"
      },
      body: JSON.stringify({ event: "pricing_view", path: "/pricing" })
    }), env, ctx);
    assert.equal(telRes.status, 202);

    // 2. /api/files POST uploads PNG to R2 and flushes file_upload activity to D1
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
    let bin = "";
    for (const b of pngBytes) bin += String.fromCharCode(b);
    const fileRes = await worker.fetch(new Request("https://jevexaai.com/api/files", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer tok" },
      body: JSON.stringify({
        category: "image",
        fileName: "sample.png",
        mimeType: "image/png",
        fileData: `data:image/png;base64,${btoa(bin)}`
      })
    }), env, ctx);
    assert.equal(fileRes.status, 201);

    await Promise.all(pending);
    assert.equal(db.telemetryRows.length, 1);
    assert.ok(db.activityRows.some(r => r.source === "telemetry" && r.event_type === "pricing_view"));
    assert.ok(db.activityRows.some(r => r.source === "files" && r.event_type === "file_upload"));
    assert.equal(getD1ArchiveBufferStats().activityBuffered, 0);
    assert.equal(getD1ArchiveBufferStats().telemetryBuffered, 0);
  } finally {
    globalThis.fetch = originalFetch;
    resetD1ArchiveStateForTests();
  }
});

test("worker.js wires scheduleD1Activity(ctx, env, ...) for all activity handlers and parallelizes chat setup", async () => {
  const src = await readFile(new URL("../worker.js", import.meta.url), "utf8");
  assert.match(src, /function scheduleD1Activity\(ctx, env, entry\)/);
  assert.match(src, /logActivityToD1\(env, entry, \{ flushImmediately: true \}\)/);
  const voidMatches = src.match(/void logActivityToD1\(/g) || [];
  assert.equal(voidMatches.length, 0, "no unawaited void logActivityToD1 calls should remain");
  const unbufferedMatches = src.match(/flushImmediately:\s*false/g) || [];
  assert.equal(unbufferedMatches.length, 0, "worker.js must flush D1 activity writes immediately");
  assert.match(src, /Authenticate before buffering/); // r77: auth-first, Turnstile after parse
  assert.match(src, /Promise\.all\(\s*preparedUploads\.map\(/);
  assert.match(src, /phase:\s*"retrying"/);
  assert.match(src, /\/api\/files\/download\?key=/);
});

test("credits.js and script.js implement attached image thumbnails, lightbox, blob cleanup, and fast optimistic send", async () => {
  const creditsJs = await readFile(new URL("../credits.js", import.meta.url), "utf8");
  const scriptJs = await readFile(new URL("../script.js", import.meta.url), "utf8");

  // script.js supports both /api/files/:id/download and /api/files/download?key=...
  assert.match(scriptJs, /window\.JEVEXA_RESOLVE_CLOUD_DOWNLOAD_URL\s*=/);
  assert.match(scriptJs, /window\.JEVEXA_FETCH_CLOUD_FILE_BLOB\s*=/);
  assert.match(scriptJs, /\/api\/files\/download\?key=/);

  // credits.js attachment rendering, lightbox, blob cleanup, transient preview stripping
  assert.match(creditsJs, /function buildMessageAttachmentsElement\(/);
  assert.match(creditsJs, /function hydrateCloudImageThumb\(/);
  assert.match(creditsJs, /function openChatImageLightbox\(/);
  assert.match(creditsJs, /function dataUrlToBlob\(/);
  assert.match(creditsJs, /chatLightboxOpenToken/);
  assert.match(creditsJs, /function revokeAllChatBlobUrls\(/);
  assert.match(creditsJs, /function stripAttachmentPreviewFields\(/);
  assert.match(creditsJs, /chat-attachment-chip-thumb/);
  assert.match(creditsJs, /chat-generated-thumb-card/);
  assert.match(creditsJs, /phase === 'retrying'/);

  // Admin telemetry dashboard reads D1/hybrid totals cleanly
  const adminHtml = await readFile(new URL("../admin.html", import.meta.url), "utf8");
  assert.match(adminHtml, /data\.totals \|\| data\.d1Archive\?\.totals \|\| \{\}/);
  assert.match(adminHtml, /backend === 'd1'/);

  // worker.js strips CRLF from contact inquiry subject
  const workerSrc = await readFile(new URL("../worker.js", import.meta.url), "utf8");
  assert.match(workerSrc, /New JEVEXA Inquiry — \$\{name\.replace\(\/\[\\r\\n\]\+\/g, " "\)\.trim\(\)\}/);

  // Fast optimistic send: no blocking /api/credits/quote pre-flight inside handleSend before streamChatRequest
  const sendIdx = creditsJs.indexOf("async function handleSend(options = {})");
  const streamIdx = creditsJs.indexOf("streamChatRequest('/api/chat'", sendIdx);
  const sendPreFlight = creditsJs.slice(sendIdx, streamIdx);
  assert.ok(!sendPreFlight.includes("'/api/credits/quote'"), "handleSend must not block /api/chat behind /api/credits/quote");
  assert.ok(sendPreFlight.includes("getCachedFreshSession()"), "handleSend must use cached session fast-path");
  assert.ok(sendPreFlight.includes("hasPendingCreditRequestKey(session.user.id)"), "handleSend must guard reconcile behind pending key check");
  assert.ok(!sendPreFlight.includes("syncChatSessionToServer('PUT', activeSess)"), "handleSend must not compete with /api/chat using a simultaneous session PUT");
  assert.ok(sendPreFlight.includes("saveChatSessions({ render: false })"), "handleSend must defer localStorage serialization without double-rendering sidebar");
});

test("styles.css and premium.js deliver spacious chatbot UI, sleek composer, lightbox styles, and scroll smoothness", async () => {
  const stylesCss = await readFile(new URL("../styles.css", import.meta.url), "utf8");
  const premiumCss = await readFile(new URL("../premium.css", import.meta.url), "utf8");
  const premiumJs = await readFile(new URL("../premium.js", import.meta.url), "utf8");
  const scriptJs = await readFile(new URL("../script.js", import.meta.url), "utf8");

  assert.match(stylesCss, /#chatbotWindow \.chat-messages\s*\{[\s\S]*?gap:\s*20px/);
  assert.match(stylesCss, /#chatbotWindow \.chat-composer-dock\s*\{[\s\S]*?border-radius:\s*22px/);
  assert.match(stylesCss, /#chatbotWindow \.chat-tier-controls \.chat-select-trigger[\s\S]*?height:\s*32px/);
  assert.match(stylesCss, /\.chat-att-image-card\s*\{/);
  assert.match(stylesCss, /\.chat-lightbox\s*\{/);
  assert.match(stylesCss, /env\(safe-area-inset-bottom\)/);
  assert.match(stylesCss, /\.social-handle-dot\s*\{/);
  assert.match(stylesCss, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.footer-bottom \.socials/);
  assert.match(premiumJs, /let cachedScrollMax = 0;/);
  assert.match(premiumJs, /progress\.style\.transform = 'scaleX\('/);
  assert.match(premiumCss, /\.scroll-progress\s*\{[\s\S]*?transform:\s*scaleX\(0\)/);
  assert.match(scriptJs, /let lastSpyScrollY = -999;/);
  assert.match(scriptJs, /function refreshScrollSpyOffsets\(\)/);
  const scrollStart = scriptJs.indexOf("window.addEventListener('scroll', () => {");
  const scrollEnd = scriptJs.indexOf("}, { passive: true });", scrollStart);
  const scrollBody = scriptJs.slice(scrollStart, scrollEnd);
  assert.ok(!scrollBody.includes("getBoundingClientRect"), "scroll spy must not force layout reads inside scroll handler");
});

test("footer bottom bar uses clean @jevexaai pill with 5 official channels and zero redundant clutter", async () => {
  const { readdir } = await import("node:fs/promises");
  const rootHtml = (await readdir(new URL("../", import.meta.url))).filter(f => f.endsWith(".html") && f !== "admin.html" && !["acceptable-use.html", "cookies.html", "data-deletion.html", "offline.html"].includes(f)); // noindex stubs have no footer
  const blogHtml = (await readdir(new URL("../blog/", import.meta.url))).filter(f => f.endsWith(".html")).map(f => `blog/${f}`);
  const all = [...rootHtml, ...blogHtml];
  assert.equal(all.length, 25); // +media-kit.html (2026-12-24, own footer design)

  for (const rel of all.filter(f => f !== "media-kit.html")) {
    const html = await readFile(new URL(`../${rel}`, import.meta.url), "utf8");
    const match = html.match(/<div class="socials"[\s\S]*?<\/div>\s*<\/div>/);
    assert.ok(match, `${rel} missing redesigned .socials block`);
    const block = match[0];
    assert.ok(block.includes("social-handle-dot"), `${rel} missing @jevexaai dot`);
    assert.ok(block.includes("@jevexaai"), `${rel} missing @jevexaai handle`);
    const profileLinks = block.match(/class="social social-profile"/g) || [];
    assert.equal(profileLinks.length, 5, `${rel} must contain exactly 5 official social profile icons`);
    assert.ok(!block.includes("fa-tags") && !block.includes("fa-headset") && !block.includes("mailto:"), `${rel} must not contain redundant utility icons in .socials`);
  }
});
