import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import worker from "../worker.js";
import { settledUsage } from "./credit-fixtures.mjs";
import {
  buildUserObjectKey,
  isValidUserObjectKey,
  FILE_STORAGE_QUOTAS
} from "../files-storage.mjs";

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";

// Minimal valid PNG (1x1 transparent pixel)
const VALID_PNG_BYTES = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82
]);
const VALID_PNG_B64 = Buffer.from(VALID_PNG_BYTES).toString("base64");
const VALID_PNG_DATA_URL = `data:image/png;base64,${VALID_PNG_B64}`;

// Minimal valid PDF bytes
const VALID_PDF_STR = "%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n%%EOF\n";
const VALID_PDF_BYTES = new TextEncoder().encode(VALID_PDF_STR);
const VALID_PDF_DATA_URL = `data:application/pdf;base64,${Buffer.from(VALID_PDF_BYTES).toString("base64")}`;

function createMockR2Bucket() {
  const objects = new Map();
  let putCalls = 0;
  let deleteCalls = 0;

  return {
    objects,
    get putCalls() { return putCalls; },
    get deleteCalls() { return deleteCalls; },
    async put(key, value, options = {}) {
      putCalls++;
      const bytes = value instanceof Uint8Array
        ? value.slice()
        : (value instanceof ArrayBuffer ? new Uint8Array(value) : new TextEncoder().encode(String(value)));
      objects.set(key, {
        key,
        bytes,
        size: bytes.byteLength,
        uploaded: new Date(),
        httpMetadata: options.httpMetadata || {},
        customMetadata: options.customMetadata || {},
        httpEtag: `"etag-${putCalls}"`
      });
      return { key, size: bytes.byteLength };
    },
    async head(key) {
      const entry = objects.get(key);
      if (!entry) return null;
      return {
        key: entry.key,
        size: entry.size,
        uploaded: entry.uploaded,
        httpMetadata: entry.httpMetadata,
        customMetadata: entry.customMetadata,
        httpEtag: entry.httpEtag
      };
    },
    async get(key) {
      const entry = objects.get(key);
      if (!entry) return null;
      return {
        key: entry.key,
        size: entry.size,
        uploaded: entry.uploaded,
        httpMetadata: entry.httpMetadata,
        customMetadata: entry.customMetadata,
        httpEtag: entry.httpEtag,
        body: entry.bytes,
        async arrayBuffer() { return entry.bytes.buffer.slice(entry.bytes.byteOffset, entry.bytes.byteOffset + entry.bytes.byteLength); }
      };
    },
    async delete(key) {
      deleteCalls++;
      objects.delete(key);
    },
    async list(options = {}) {
      const prefix = options.prefix || "";
      const limit = options.limit || 1000;
      const matching = [];
      for (const entry of objects.values()) {
        if (entry.key.startsWith(prefix)) {
          matching.push({
            key: entry.key,
            size: entry.size,
            uploaded: entry.uploaded,
            httpMetadata: entry.httpMetadata,
            customMetadata: entry.customMetadata
          });
        }
      }
      return {
        objects: matching.slice(0, limit),
        truncated: false,
        cursor: undefined
      };
    }
  };
}

function createEnv(bucket) {
  return {
    SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
    SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
    SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
    JEVEXA_ENVIRONMENT: "production",
    FILES_BUCKET: bucket
  };
}

function createSupabaseMock({ dbRows = [], sessions = [], userTier = "free", tableMissing = false, failInsert = false, onReserve = null, onGemini = null, onOpenRouterImage = null } = {}) {
  const originalFetch = globalThis.fetch;
  const rows = dbRows;
  const chatSessions = sessions;
  let reserveCalls = 0;
  const imageClaimArgs = [];
  const openRouterImageRequests = [];

  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? new URL(input) : new URL(input.url);
    const method = (init.method || "GET").toUpperCase();
    const authHeader = new Headers(init.headers).get("Authorization") || "";

    if (url.pathname === "/auth/v1/user") {
      if (authHeader === "Bearer token-a") return Response.json({ id: USER_A, email: "a@jevexaai.com" });
      if (authHeader === "Bearer token-b") return Response.json({ id: USER_B, email: "b@jevexaai.com" });
      return Response.json({ error: "unauthorized" }, { status: 401 });
    }

    if (url.pathname === "/rest/v1/user_credits") {
      return Response.json([{ plan: userTier, balance: 500 }]);
    }

    if (url.pathname === "/rest/v1/user_files") {
      if (tableMissing) {
        return Response.json({ code: "PGRST205", message: "Could not find the table 'public.user_files'" }, { status: 404 });
      }
      if (method === "POST") {
        if (failInsert) return Response.json({ error: "db down" }, { status: 500 });
        const payload = JSON.parse(init.body);
        rows.push(payload);
        return Response.json([payload], { status: 201 });
      }
      if (method === "DELETE") {
        const idMatch = url.searchParams.get("id")?.replace(/^eq\./, "");
        const keyMatch = url.searchParams.get("object_key")?.replace(/^eq\./, "");
        const userMatch = url.searchParams.get("user_id")?.replace(/^eq\./, "");
        for (let i = rows.length - 1; i >= 0; i--) {
          const r = rows[i];
          if (userMatch && r.user_id !== userMatch) continue;
          if (idMatch && r.id !== idMatch) continue;
          if (keyMatch && r.object_key !== keyMatch) continue;
          rows.splice(i, 1);
        }
        return new Response(null, { status: 204 });
      }
      // GET
      const userMatch = url.searchParams.get("user_id")?.replace(/^eq\./, "");
      const idMatch = url.searchParams.get("id")?.replace(/^eq\./, "");
      const catMatch = url.searchParams.get("category")?.replace(/^eq\./, "");
      const filtered = rows.filter(r => {
        if (userMatch && r.user_id !== userMatch) return false;
        if (idMatch && r.id !== idMatch) return false;
        if (catMatch && r.category !== catMatch) return false;
        return true;
      });
      return Response.json(filtered);
    }

    if (url.pathname === "/rest/v1/chat_sessions") {
      if (method === "POST") {
        const payload = JSON.parse(init.body);
        const idx = chatSessions.findIndex(s => s.id === payload.id && s.user_id === payload.user_id);
        if (idx >= 0) chatSessions[idx] = payload;
        else chatSessions.push(payload);
        return Response.json([payload], { status: 201 });
      }
      if (method === "DELETE") {
        const idMatch = url.searchParams.get("id")?.replace(/^eq\./, "");
        const userMatch = url.searchParams.get("user_id")?.replace(/^eq\./, "");
        for (let i = chatSessions.length - 1; i >= 0; i--) {
          const s = chatSessions[i];
          if (userMatch && s.user_id !== userMatch) continue;
          if (idMatch && s.id !== idMatch) continue;
          chatSessions.splice(i, 1);
        }
        return new Response(null, { status: 204 });
      }
      const idMatch = url.searchParams.get("id")?.replace(/^eq\./, "");
      const userMatch = url.searchParams.get("user_id")?.replace(/^eq\./, "");
      const filtered = chatSessions.filter(s => {
        if (userMatch && s.user_id !== userMatch) return false;
        if (idMatch && s.id !== idMatch) return false;
        return true;
      });
      return Response.json(filtered);
    }

    if (url.pathname === "/rest/v1/rpc/jevexa_credit_reserve") {
      reserveCalls++;
      if (onReserve) return onReserve(init);
      // Image generation holds EXACTLY the flat charge (Standard 12 /
      // Quality 45, estimated_tokens pinned to 1); the worker fails
      // closed on any other held amount, so the DB mock must hold flat.
      if (onOpenRouterImage) {
        const args = JSON.parse(init.body || "{}");
        if (args.p_estimated_tokens === 1 && [12, 45].includes(args.p_extra_credits)) {
          return Response.json({ ok: true, duplicate: false, status: "reserved", reserved_credits: args.p_extra_credits, balance: 500 - args.p_extra_credits, account_tier: userTier });
        }
      }
      return Response.json({ ok: true, duplicate: false, status: "reserved", reserved_credits: 1000, balance: 499, account_tier: userTier });
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_release") {
      return Response.json({ ok: true, released: true, balance: 500 });
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_settle") {
      return settledUsage(init, 500);
    }

    if (url.hostname === "generativelanguage.googleapis.com" && onGemini) {
      return onGemini(url, init);
    }

    // Image generation (opt-in per test): Standard routes to OpenRouter
    // FLUX Klein only, gated by the jevexa_image_claim daily-cap RPC.
    // Without onOpenRouterImage these stay unhandled (404) so other
    // tests keep fail-closed behaviour.
    if (onOpenRouterImage && url.pathname === "/rest/v1/rpc/jevexa_image_claim") {
      imageClaimArgs.push(JSON.parse(init.body));
      return Response.json({ allowed: true, used_today: 1, daily_cap: 60 });
    }
    if (onOpenRouterImage && url.pathname === "/rest/v1/rpc/jevexa_image_event_update") {
      return Response.json({ ok: true, updated: true });
    }
    if (onOpenRouterImage && url.hostname === "openrouter.ai") {
      openRouterImageRequests.push({ pathname: url.pathname, body: JSON.parse(init.body) });
      return onOpenRouterImage(url, init);
    }

    return Response.json({ error: "Unhandled mock URL: " + url.toString() }, { status: 404 });
  };

  return {
    rows,
    chatSessions,
    get reserveCalls() { return reserveCalls; },
    imageClaimArgs,
    openRouterImageRequests,
    restore() { globalThis.fetch = originalFetch; }
  };
}

test("wrangler.jsonc configures FILES_BUCKET R2 binding and preserves existing bindings & build.command", async () => {
  const config = JSON.parse(await readFile(new URL("../wrangler.jsonc", import.meta.url), "utf8"));
  assert.equal(config.name, "jevexa-website");
  assert.equal(config.build?.command, "npm run build:assets");
  assert.equal(config.assets?.binding, "ASSETS");
  assert.equal(config.assets?.directory, "./dist");
  assert.equal(config.assets?.run_worker_first, true);
  assert.ok(Array.isArray(config.r2_buckets), "r2_buckets must be configured");
  const filesBucket = config.r2_buckets.find(b => b.binding === "FILES_BUCKET");
  assert.ok(filesBucket, "FILES_BUCKET binding must exist");
  assert.equal(filesBucket.bucket_name, "jevexa-files");
});

test("R2 key prefix helper enforces strict per-user isolation and blocks traversal", () => {
  const keyA = buildUserObjectKey(USER_A, "pdf", "doc-123", "application/pdf");
  assert.equal(keyA, `users/${USER_A}/pdf/doc-123.pdf`);
  assert.equal(isValidUserObjectKey(USER_A, keyA), true);
  assert.equal(isValidUserObjectKey(USER_B, keyA), false);
  assert.equal(isValidUserObjectKey(USER_A, `users/${USER_A}/pdf/../secret.pdf`), false);
  assert.equal(isValidUserObjectKey(USER_A, `users/${USER_B}/pdf/doc-123.pdf`), false);
});

test("/api/files supports upload, list, download, and delete with metadata-only DB rows", async () => {
  const bucket = createMockR2Bucket();
  const mock = createSupabaseMock();
  const env = createEnv(bucket);

  try {
    // 1. Unauthenticated upload rejected before put()
    const unauth = await worker.fetch(new Request("https://jevexaai.com/api/files", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ category: "export", fileName: "report.csv", mimeType: "text/csv", content: "a,b\n1,2" })
    }), env);
    assert.equal(unauth.status, 401);
    assert.equal(bucket.putCalls, 0);

    // 2. Upload export (text/csv)
    const expRes = await worker.fetch(new Request("https://jevexaai.com/api/files", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer token-a" },
      body: JSON.stringify({
        category: "export",
        fileName: "report.csv",
        mimeType: "text/csv",
        content: "name,value\nalpha,10\n",
        metadata: { sourceTool: "business_analytics" }
      })
    }), env);
    assert.equal(expRes.status, 201);
    const expJson = await expRes.json();
    assert.equal(expJson.ok, true);
    assert.equal(expJson.storage, "r2");
    assert.ok(expJson.file.objectKey.startsWith(`users/${USER_A}/export/`));
    assert.equal(bucket.putCalls, 1);

    // DB stores ONLY object key + metadata (no content/bytes/base64)
    assert.equal(mock.rows.length, 1);
    assert.equal(mock.rows[0].object_key, expJson.file.objectKey);
    assert.equal(mock.rows[0].content, undefined);
    assert.equal(mock.rows[0].fileData, undefined);

    // 3. Upload PDF via multipart/form-data
    const fd = new FormData();
    fd.append("category", "pdf");
    fd.append("file", new Blob([VALID_PDF_BYTES], { type: "application/pdf" }), "contract.pdf");
    const pdfRes = await worker.fetch(new Request("https://jevexaai.com/api/files", {
      method: "POST",
      headers: { Authorization: "Bearer token-a" },
      body: fd
    }), env);
    assert.equal(pdfRes.status, 201);
    const pdfJson = await pdfRes.json();
    assert.ok(pdfJson.file.objectKey.startsWith(`users/${USER_A}/pdf/`));

    // 4. List files for User A vs User B
    const listA = await worker.fetch(new Request("https://jevexaai.com/api/files", {
      headers: { Authorization: "Bearer token-a" }
    }), env);
    assert.equal(listA.status, 200);
    const listAJson = await listA.json();
    assert.equal(listAJson.files.length, 2);
    assert.equal(listAJson.quota.fileCount, 2);

    const listB = await worker.fetch(new Request("https://jevexaai.com/api/files", {
      headers: { Authorization: "Bearer token-b" }
    }), env);
    const listBJson = await listB.json();
    assert.equal(listBJson.files.length, 0);

    // 5. Cross-user download & delete denied
    const crossDl = await worker.fetch(new Request(`https://jevexaai.com/api/files/${expJson.file.id}/download`, {
      headers: { Authorization: "Bearer token-b" }
    }), env);
    assert.equal(crossDl.status, 404);

    const crossKeyDl = await worker.fetch(new Request(`https://jevexaai.com/api/files/download?key=${encodeURIComponent(expJson.file.objectKey)}`, {
      headers: { Authorization: "Bearer token-b" }
    }), env);
    assert.equal(crossKeyDl.status, 403);

    // 6. Owner download includes safe headers
    const dlA = await worker.fetch(new Request(`https://jevexaai.com/api/files/${expJson.file.id}/download`, {
      headers: { Authorization: "Bearer token-a" }
    }), env);
    assert.equal(dlA.status, 200);
    assert.equal(dlA.headers.get("X-Content-Type-Options"), "nosniff");
    assert.match(dlA.headers.get("Content-Disposition") || "", /^attachment;/);
    assert.equal(await dlA.text(), "name,value\nalpha,10\n");

    // 7. Delete removes from BOTH R2 and Supabase metadata table
    const delA = await worker.fetch(new Request(`https://jevexaai.com/api/files/${expJson.file.id}`, {
      method: "DELETE",
      headers: { Authorization: "Bearer token-a" }
    }), env);
    assert.equal(delA.status, 200);
    assert.equal(bucket.objects.has(expJson.file.objectKey), false);
    assert.equal(mock.rows.length, 1);
  } finally {
    mock.restore();
  }
});

test("/api/files validates MIME allowlist and magic-byte signatures before put()", async () => {
  const bucket = createMockR2Bucket();
  const mock = createSupabaseMock();
  const env = createEnv(bucket);

  try {
    // Disallowed HTML/SVG upload -> 415
    const htmlRes = await worker.fetch(new Request("https://jevexaai.com/api/files", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer token-a" },
      body: JSON.stringify({ category: "export", fileName: "evil.html", mimeType: "text/html", content: "<script>alert(1)</script>" })
    }), env);
    assert.equal(htmlRes.status, 415);

    const svgRes = await worker.fetch(new Request("https://jevexaai.com/api/files", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer token-a" },
      body: JSON.stringify({ category: "image", fileName: "x.svg", mimeType: "image/svg+xml", content: "<svg/>" })
    }), env);
    assert.equal(svgRes.status, 415);

    // Spoofed PNG signature -> 400
    const spoofRes = await worker.fetch(new Request("https://jevexaai.com/api/files", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer token-a" },
      body: JSON.stringify({
        category: "image",
        fileName: "fake.png",
        mimeType: "image/png",
        fileData: `data:image/png;base64,${Buffer.from("not actually a png").toString("base64")}`
      })
    }), env);
    assert.equal(spoofRes.status, 400);

    assert.equal(bucket.putCalls, 0, "Invalid uploads must NEVER call R2 put()");
  } finally {
    mock.restore();
  }
});

test("/api/files returns 403/429 before put() when soft quotas are exceeded and rolls back on DB error", async () => {
  // 1. Total storage bytes exceeded -> 403 before put()
  const bucket1 = createMockR2Bucket();
  const mock1 = createSupabaseMock({
    userTier: "free",
    dbRows: [{
      id: "existing-1",
      user_id: USER_A,
      object_key: `users/${USER_A}/pdf/existing-1.pdf`,
      category: "pdf",
      filename: "big.pdf",
      mime_type: "application/pdf",
      size_bytes: FILE_STORAGE_QUOTAS.free.maxTotalBytes,
      created_at: "2020-01-01T00:00:00.000Z"
    }]
  });
  try {
    const overBytesRes = await worker.fetch(new Request("https://jevexaai.com/api/files", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer token-a" },
      body: JSON.stringify({ category: "image", fileName: "img.png", mimeType: "image/png", fileData: VALID_PNG_DATA_URL })
    }), createEnv(bucket1));
    assert.equal(overBytesRes.status, 403);
    assert.equal(bucket1.putCalls, 0, "put() must not be called when total storage quota is exceeded");
  } finally {
    mock1.restore();
  }

  // 2. Daily upload count exceeded -> 429 before put()
  const bucket2 = createMockR2Bucket();
  const todayIso = new Date().toISOString();
  const todayRows = Array.from({ length: FILE_STORAGE_QUOTAS.free.maxUploadsPerDay }, (_, i) => ({
    id: `f-${i}`,
    user_id: USER_A,
    object_key: `users/${USER_A}/export/f-${i}.txt`,
    category: "export",
    filename: `f-${i}.txt`,
    mime_type: "text/plain",
    size_bytes: 10,
    created_at: todayIso
  }));
  const mock2 = createSupabaseMock({ userTier: "free", dbRows: todayRows });
  try {
    const rateRes = await worker.fetch(new Request("https://jevexaai.com/api/files", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer token-a" },
      body: JSON.stringify({ category: "export", fileName: "one-more.txt", mimeType: "text/plain", content: "hello" })
    }), createEnv(bucket2));
    assert.equal(rateRes.status, 429);
    assert.equal(bucket2.putCalls, 0, "put() must not be called when daily upload quota is exceeded");
  } finally {
    mock2.restore();
  }

  // 3. DB metadata write error triggers R2 rollback delete
  const bucket3 = createMockR2Bucket();
  const mock3 = createSupabaseMock({ userTier: "free", failInsert: true });
  try {
    const failRes = await worker.fetch(new Request("https://jevexaai.com/api/files", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer token-a" },
      body: JSON.stringify({ category: "export", fileName: "rollback.txt", mimeType: "text/plain", content: "hello" })
    }), createEnv(bucket3));
    assert.equal(failRes.status, 503);
    assert.equal(bucket3.putCalls, 1);
    assert.equal(bucket3.deleteCalls, 1);
    assert.equal(bucket3.objects.size, 0);
  } finally {
    mock3.restore();
  }
});

test("/api/ocr/extract uploads OCR file to R2, supports fileId reuse, and enforces quota before put()/reserve()", async () => {
  const bucket = createMockR2Bucket();
  const mock = createSupabaseMock({
    userTier: "free",
    onGemini: async () => Response.json({
      candidates: [{
        content: {
          parts: [{
            text: JSON.stringify({
              vendor_name: "Acme OCR Co",
              document_type: "Invoice",
              invoice_number: "INV-99",
              date: "2026-12-20",
              due_date: "Not found",
              currency: "USD",
              subtotal: null,
              tax_rate: null,
              tax_amount: null,
              total_amount: 42,
              payment_status: "Not found",
              arithmetic_status: "ok",
              low_confidence_fields: [],
              line_items: []
            })
          }]
        }
      }],
      usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 50, totalTokenCount: 150 }
    })
  });
  const env = { ...createEnv(bucket), GEMINI_API_KEY: "test-gemini-key", IMAGE_GENERATION_ENABLED: "true" };

  try {
    // 1. OCR upload stores binary in R2 under users/<userId>/ocr/... and metadata in DB
    const ocrRes = await worker.fetch(new Request("https://jevexaai.com/api/ocr/extract", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer token-a" },
      body: JSON.stringify({
        requestId: "11111111-1111-4111-8111-000000000901",
        fileName: "receipt.png",
        fileData: VALID_PNG_DATA_URL,
        documentType: "receipt",
        currency: "USD"
      })
    }), env);
    assert.equal(ocrRes.status, 200);
    const ocrJson = await ocrRes.json();
    assert.equal(ocrJson.ok, true);
    assert.ok(ocrJson.file?.objectKey?.startsWith(`users/${USER_A}/ocr/`));
    assert.equal(bucket.putCalls, 1);

    // 2. Reuse existing fileId without re-uploading bytes
    const reuseRes = await worker.fetch(new Request("https://jevexaai.com/api/ocr/extract", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer token-a" },
      body: JSON.stringify({
        requestId: "11111111-1111-4111-8111-000000000902",
        fileId: ocrJson.file.id,
        documentType: "receipt",
        currency: "USD"
      })
    }), env);
    assert.equal(reuseRes.status, 200);
    assert.equal(bucket.putCalls, 1, "Reusing fileId must not duplicate R2 upload");
  } finally {
    mock.restore();
  }

  // 3. Quota exceeded on OCR blocks BEFORE put() and BEFORE credit reservation
  const fullBucket = createMockR2Bucket();
  const fullMock = createSupabaseMock({
    userTier: "free",
    dbRows: [{
      id: "full-1",
      user_id: USER_A,
      object_key: `users/${USER_A}/ocr/full-1.png`,
      category: "ocr",
      filename: "full.png",
      mime_type: "image/png",
      size_bytes: FILE_STORAGE_QUOTAS.free.maxTotalBytes,
      created_at: "2020-01-01T00:00:00.000Z"
    }]
  });
  try {
    const blocked = await worker.fetch(new Request("https://jevexaai.com/api/ocr/extract", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer token-a" },
      body: JSON.stringify({
        requestId: "11111111-1111-4111-8111-000000000903",
        fileName: "receipt.png",
        fileData: VALID_PNG_DATA_URL
      })
    }), createEnv(fullBucket));
    assert.equal(blocked.status, 403);
    assert.equal(fullBucket.putCalls, 0);
    assert.equal(fullMock.reserveCalls, 0);
  } finally {
    fullMock.restore();
  }
});

test("/api/chat stores PDF/image attachments & generated images in R2 and /api/chat/sessions deletes referenced R2 objects", async () => {
  const bucket = createMockR2Bucket();
  const mock = createSupabaseMock({
    userTier: "pro",
    onGemini: async (url) => {
      if (String(url).includes("image")) {
        return Response.json({
          candidates: [{
            content: {
              parts: [{ inlineData: { mimeType: "image/png", data: VALID_PNG_B64 } }]
            }
          }],
          usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 100, totalTokenCount: 120 }
        });
      }
      return Response.json({
        candidates: [{ content: { parts: [{ text: "Reviewed your PDF and image." }] } }],
        usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 20, totalTokenCount: 70 }
      });
    },
    onOpenRouterImage: async () => Response.json({
      data: [{ b64_json: VALID_PNG_B64 }],
      usage: { cost: 0.008 }
    })
  });
  const env = { ...createEnv(bucket), GEMINI_API_KEY: "test-gemini-key", OPENROUTER_API_KEY: "test-openrouter-key", IMAGE_GENERATION_ENABLED: "true" };

  try {
    // 1. Chat with PDF + Image attachments
    const chatRes = await worker.fetch(new Request("https://jevexaai.com/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer token-a" },
      body: JSON.stringify({
        requestId: "11111111-1111-4111-8111-000000000910",
        message: "Summarize these files",
        tier: "pro",
        attachments: [
          { name: "deck.pdf", type: "application/pdf", data: VALID_PDF_DATA_URL },
          { name: "chart.png", type: "image/png", data: VALID_PNG_DATA_URL }
        ]
      })
    }), env);
    assert.equal(chatRes.status, 200);
    const chatJson = await chatRes.json();
    assert.equal(chatJson.uploadedFiles.length, 2);
    assert.ok(chatJson.uploadedFiles.some(f => f.objectKey.startsWith(`users/${USER_A}/pdf/`)));
    assert.ok(chatJson.uploadedFiles.some(f => f.objectKey.startsWith(`users/${USER_A}/image/`)));

    // 2. Chat session stores only object keys + metadata (strips base64 & cross-user keys)
    const putSess = await worker.fetch(new Request("https://jevexaai.com/api/chat/sessions", {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: "Bearer token-a" },
      body: JSON.stringify({
        session: {
          id: "sess-r2",
          title: "Files test",
          messages: [
            { role: "user", text: "See attached", meta: { attachments: chatJson.uploadedFiles } },
            {
              role: "assistant",
              text: "Here is your image",
              meta: {
                isImageGeneration: true,
                imageDataUrl: VALID_PNG_DATA_URL,
                imageObjectKey: chatJson.uploadedFiles[1].objectKey,
                imageFileId: chatJson.uploadedFiles[1].id,
                imageDownloadUrl: chatJson.uploadedFiles[1].downloadUrl
              }
            }
          ]
        }
      })
    }), env);
    assert.equal(putSess.status, 200);
    const storedMsg = mock.chatSessions[0].messages[1];
    assert.equal(storedMsg.meta.imageDataUrl, undefined, "base64 imageDataUrl must never be saved in DB");
    assert.equal(storedMsg.meta.imageObjectKey, chatJson.uploadedFiles[1].objectKey);

    // 3. Delete chat session cleans up referenced R2 objects
    const delSess = await worker.fetch(new Request("https://jevexaai.com/api/chat/sessions?id=sess-r2", {
      method: "DELETE",
      headers: { Authorization: "Bearer token-a" }
    }), env);
    assert.equal(delSess.status, 200);
    assert.equal(bucket.objects.size, 0, "Referenced R2 objects must be deleted when session is deleted");

    // 4. AI-generated image is stored in R2 and returned with object key + downloadUrl
    const genRes = await worker.fetch(new Request("https://jevexaai.com/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer token-a" },
      body: JSON.stringify({
        requestId: "11111111-1111-4111-8111-000000000911",
        message: "/image minimalist geometric logo",
        tier: "pro"
      })
    }), env);
    const genResText = await genRes.clone().text();
    assert.equal(genRes.status, 200, genResText);
    const genJson = await genRes.json();
    assert.equal(genJson.isImageGeneration, true);
    assert.ok(genJson.imageFileId, "Generated image must include imageFileId");
    assert.ok(genJson.imageObjectKey?.startsWith(`users/${USER_A}/image/`));
    assert.equal(genJson.imageDownloadUrl, `/api/files/${genJson.imageFileId}/download`);
    assert.equal(bucket.objects.has(genJson.imageObjectKey), true);
    // Standard generation: OpenRouter FLUX Klein route, claim-gated,
    // settled EXACTLY flat 12 credits (no token stacking).
    assert.equal(mock.openRouterImageRequests.length, 1);
    assert.equal(mock.openRouterImageRequests[0].pathname, "/api/v1/images");
    assert.equal(mock.openRouterImageRequests[0].body.model, "black-forest-labs/flux-3-image-klein");
    assert.equal(mock.imageClaimArgs.length, 1);
    assert.equal(mock.imageClaimArgs[0].p_credits, 12);
    assert.equal(genJson.creditsUsed, 12);
  } finally {
    mock.restore();
  }
});

test("/api/files falls back to R2 prefix listing when user_files table is missing (PGRST205)", async () => {
  const bucket = createMockR2Bucket();
  const mock = createSupabaseMock({ userTier: "free", tableMissing: true });
  const env = createEnv(bucket);

  try {
    const upRes = await worker.fetch(new Request("https://jevexaai.com/api/files", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer token-a" },
      body: JSON.stringify({
        category: "export",
        fileName: "fallback.csv",
        mimeType: "text/csv",
        content: "col\nval\n"
      })
    }), env);
    assert.equal(upRes.status, 201);
    const upJson = await upRes.json();
    assert.equal(upJson.metadataStorage, "r2_pending_migration");
    assert.ok(upJson.file.objectKey.startsWith(`users/${USER_A}/export/`));

    const listRes = await worker.fetch(new Request("https://jevexaai.com/api/files", {
      headers: { Authorization: "Bearer token-a" }
    }), env);
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    assert.equal(listJson.files.length, 1);
    assert.equal(listJson.quota.fileCount, 1);

    const dlRes = await worker.fetch(new Request(upJson.file.downloadUrl.replace(/^/, "https://jevexaai.com"), {
      headers: { Authorization: "Bearer token-a" }
    }), env);
    assert.equal(dlRes.status, 200);
    assert.equal(await dlRes.text(), "col\nval\n");

    const delRes = await worker.fetch(new Request(`https://jevexaai.com/api/files/${upJson.file.id}`, {
      method: "DELETE",
      headers: { Authorization: "Bearer token-a" }
    }), env);
    assert.equal(delRes.status, 200);
    assert.equal(bucket.objects.size, 0);
  } finally {
    mock.restore();
  }
});

test("Client scripts wire R2 cloud archive, download, and delete helpers", async () => {
  const scriptJs = await readFile(new URL("../script.js", import.meta.url), "utf8");
  const creditsJs = await readFile(new URL("../credits.js", import.meta.url), "utf8");
  const ocrJs = await readFile(new URL("../ocr.js", import.meta.url), "utf8");
  const dataMgmtJs = await readFile(new URL("../data-mgmt.js", import.meta.url), "utf8");
  const analyticsJs = await readFile(new URL("../analytics.js", import.meta.url), "utf8");
  const crmJs = await readFile(new URL("../crm.js", import.meta.url), "utf8");
  const outreachJs = await readFile(new URL("../outreach.js", import.meta.url), "utf8");
  const workflowsJs = await readFile(new URL("../workflows.js", import.meta.url), "utf8");
  const contentJs = await readFile(new URL("../content.js", import.meta.url), "utf8");

  assert.match(scriptJs, /window\.JEVEXA_ARCHIVE_EXPORT/);
  assert.match(scriptJs, /window\.JEVEXA_DOWNLOAD_CLOUD_FILE/);
  assert.match(scriptJs, /window\.JEVEXA_DELETE_CLOUD_FILE/);
  assert.match(creditsJs, /imageObjectKey/);
  assert.match(creditsJs, /JEVEXA_DOWNLOAD_CLOUD_FILE/);
  assert.match(ocrJs, /JEVEXA_ARCHIVE_EXPORT/);
  // r150 local-first: data exports are never uploaded/archived.
  assert.doesNotMatch(dataMgmtJs, /JEVEXA_ARCHIVE_EXPORT/);
  assert.match(analyticsJs, /JEVEXA_ARCHIVE_EXPORT/);
  assert.match(crmJs, /JEVEXA_ARCHIVE_EXPORT/);
  assert.match(outreachJs, /JEVEXA_ARCHIVE_EXPORT/);
  assert.match(workflowsJs, /if \(ui\.archiveOptIn\?\.checked\) \{\s*void window\.JEVEXA_ARCHIVE_EXPORT/);
  assert.match(contentJs, /JEVEXA_ARCHIVE_EXPORT/);
});
