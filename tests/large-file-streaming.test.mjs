import test from "node:test";
import assert from "node:assert/strict";
import {
  GEMINI_UPLOAD_CHUNK_BYTES,
  countPdfPages,
  createPdfPageCounter,
  withChatMedia
} from "../chat-media.mjs";
import {
  checkUserStorageQuota,
  getUserStorageUsage,
  sweepExpiredChatAttachments
} from "../files-storage.mjs";
import worker from "../worker.js";

const MiB = 1024 * 1024;
const USER = "11111111-1111-4111-8111-111111111111";
const REQUEST_ID = "req-stream-0001";
const PNG_HEADER = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function pngBytes(total) {
  const bytes = new Uint8Array(total);
  bytes.set(PNG_HEADER);
  for (let i = PNG_HEADER.length; i < total; i++) bytes[i] = i % 251;
  return bytes;
}
function pdfBytes(pages) {
  let text = "%PDF-1.4\n";
  for (let i = 0; i < pages; i++) text += `${i + 1} 0 obj << /Type /Page >> endobj\n`;
  text += "%%EOF\n";
  return new TextEncoder().encode(text);
}
function streamOf(bytes, chunkSize = 65536) {
  let offset = 0;
  return new ReadableStream({
    pull(controller) {
      if (offset >= bytes.byteLength) { controller.close(); return; }
      const end = Math.min(offset + chunkSize, bytes.byteLength);
      controller.enqueue(bytes.subarray(offset, end));
      offset = end;
    }
  });
}

// Bucket whose get() returns a FRESH ReadableStream per call, like real R2.
// `getBodies` optionally overrides the bytes served on successive gets.
function streamBucket({ bytes, mimeType = "image/png", category = "image", ext = "png", getBodies = null }) {
  const key = `users/${USER}/${category}/file-1.${ext}`;
  let getCalls = 0;
  return {
    key,
    get getCalls() { return getCalls; },
    async head() {
      return {
        key, size: bytes.byteLength, httpEtag: '"etag-1"',
        httpMetadata: { contentType: mimeType },
        customMetadata: {
          fileId: "file-1", userId: USER, category, mimeType,
          sizeBytes: String(bytes.byteLength), requestId: REQUEST_ID,
          createdAt: new Date().toISOString()
        }
      };
    },
    async get() {
      const body = getBodies ? getBodies[Math.min(getCalls, getBodies.length - 1)] : bytes;
      getCalls++;
      return {
        key, size: bytes.byteLength, httpEtag: '"etag-1"',
        body: streamOf(body),
        httpMetadata: { contentType: mimeType },
        customMetadata: {}
      };
    }
  };
}

function mockGemini() {
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    const method = init.method || "GET";
    calls.push({
      url: String(url), method,
      headers: init.headers || {},
      body: init.body instanceof Uint8Array ? init.body.slice() : init.body
    });
    if (String(url).includes("/upload/v1beta/files")) {
      return {
        ok: true, status: 200,
        headers: new Headers({ "x-goog-upload-url": "https://upload.example.test/session-1" }),
        json: async () => ({})
      };
    }
    if (String(url).startsWith("https://upload.example.test/")) {
      const isFinal = String(init.headers?.["X-Goog-Upload-Command"] || "").includes("finalize");
      return {
        ok: true, status: 200, headers: new Headers(),
        json: async () => (isFinal ? {
          file: {
            name: "files/provider-1",
            uri: "https://generativelanguage.googleapis.com/v1beta/files/provider-1",
            mimeType: "image/png", state: "ACTIVE"
          }
        } : {})
      };
    }
    if (method === "DELETE") {
      return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
    }
    throw new Error(`Unexpected mock fetch: ${method} ${url}`);
  };
  return { fetchFn, calls };
}

const ref = (bucket, bytes, mimeType = "image/png") => ({
  objectKey: bucket.key, fileId: "file-1", mimeType,
  sizeBytes: bytes.byteLength, requestId: REQUEST_ID
});
const ctx = (fetchFn, overrides = {}) => ({
  userId: USER, requestId: REQUEST_ID, plan: "ultra", fetch: fetchFn, ...overrides
});

test("upload chunk is 8 MiB, a multiple of the 256 KiB resumable granularity", () => {
  assert.equal(GEMINI_UPLOAD_CHUNK_BYTES, 8 * MiB);
  assert.equal(GEMINI_UPLOAD_CHUNK_BYTES % (256 * 1024), 0);
});

test("incremental PDF page counter matches countPdfPages at every split point", () => {
  const samples = [
    "%PDF-1.4\n1 0 obj << /Type /Page >> /Type/Pages /Type  \n\t /Page\n/Type/PageX /Type /Page",
    "%PDF /Type/Type /Page >> /Type /Pag /Type /Page",
    "no pages here /Type /Catalog"
  ];
  for (const sample of samples) {
    const bytes = new TextEncoder().encode(sample);
    const expected = countPdfPages(bytes);
    for (let split = 0; split <= bytes.byteLength; split++) {
      const counter = createPdfPageCounter();
      counter.push(bytes.subarray(0, split));
      counter.push(bytes.subarray(split));
      assert.equal(counter.finish(), expected, `split ${split} of ${JSON.stringify(sample)}`);
    }
    const drip = createPdfPageCounter();
    for (let i = 0; i < bytes.byteLength; i++) drip.push(bytes.subarray(i, i + 1));
    assert.equal(drip.finish(), expected);
  }
});

test("streamed R2 -> Gemini transfer uploads bounded chunks with offsets, no whole-file body", async () => {
  const bytes = pngBytes(600 * 1024);
  const bucket = streamBucket({ bytes });
  const { fetchFn, calls } = mockGemini();
  let generated = null;
  const result = await withChatMedia([ref(bucket, bytes)], bucket, "test-key", undefined,
    async (parts) => { generated = parts; return "done"; },
    ctx(fetchFn, { chunkBytes: 256 * 1024 }));
  assert.equal(result, "done");
  assert.equal(bucket.getCalls, 2, "validate pass + upload pass");
  assert.equal(generated[0].fileData.mimeType, "image/png");

  const chunks = calls.filter(c => c.url.startsWith("https://upload.example.test/"));
  assert.deepEqual(chunks.map(c => c.body.byteLength), [256 * 1024, 256 * 1024, 88 * 1024]);
  assert.deepEqual(chunks.map(c => c.headers["X-Goog-Upload-Offset"]), ["0", "262144", "524288"]);
  assert.deepEqual(chunks.map(c => c.headers["X-Goog-Upload-Command"]),
    ["upload", "upload", "upload, finalize"]);
  assert.ok(chunks.every(c => c.body.byteLength <= 256 * 1024));
  const reassembled = new Uint8Array(bytes.byteLength);
  let at = 0;
  for (const c of chunks) { reassembled.set(c.body, at); at += c.body.byteLength; }
  assert.deepEqual(reassembled, bytes);
  const start = calls.find(c => c.url.includes("/upload/v1beta/files"));
  assert.equal(start.headers["X-Goog-Upload-Header-Content-Length"], String(bytes.byteLength));
  assert.ok(calls.some(c => c.method === "DELETE"), "provider file cleaned up");
});

test("streamed PDF over the page limit is rejected before any provider call", async () => {
  const bytes = pdfBytes(26); // lite limit is 25
  const bucket = streamBucket({ bytes, mimeType: "application/pdf", category: "pdf", ext: "pdf" });
  const { fetchFn, calls } = mockGemini();
  await assert.rejects(
    withChatMedia([ref(bucket, bytes, "application/pdf")], bucket, "test-key", undefined,
      async () => "should not run", ctx(fetchFn, { plan: "lite" })),
    (err) => err.code === "pdf_page_limit_exceeded"
  );
  assert.equal(calls.length, 0);
});

test("streamed bad signature is rejected before any provider call", async () => {
  const bytes = pngBytes(4096);
  bytes[0] = 0x00;
  const bucket = streamBucket({ bytes });
  const { fetchFn, calls } = mockGemini();
  await assert.rejects(
    withChatMedia([ref(bucket, bytes)], bucket, "test-key", undefined,
      async () => "should not run", ctx(fetchFn)),
    (err) => err.code === "invalid_file_signature"
  );
  assert.equal(calls.length, 0);
});

test("stream that shrinks on the upload pass never finalizes", async () => {
  const bytes = pngBytes(600 * 1024);
  const bucket = streamBucket({ bytes, getBodies: [bytes, bytes.subarray(0, 300 * 1024)] });
  const { fetchFn, calls } = mockGemini();
  await assert.rejects(
    withChatMedia([ref(bucket, bytes)], bucket, "test-key", undefined,
      async () => "should not run", ctx(fetchFn, { chunkBytes: 256 * 1024 })),
    (err) => err.code === "stored_file_size_mismatch"
  );
  assert.ok(!calls.some(c => String(c.headers["X-Goog-Upload-Command"] || "").includes("finalize")));
});

test("storage usage query is paginated with limit/offset and exact", async () => {
  const rows = Array.from({ length: 2500 }, (_, i) => ({
    size_bytes: 10,
    created_at: i < 5 ? new Date().toISOString() : "2020-01-01T00:00:00.000Z"
  }));
  const urls = [];
  const sbRequest = async (_cfg, path) => {
    urls.push(path);
    const u = new URL(`https://example.test${path}`);
    const limit = Number(u.searchParams.get("limit"));
    const offset = Number(u.searchParams.get("offset"));
    return { ok: true, status: 200, json: async () => rows.slice(offset, offset + limit) };
  };
  const usage = await getUserStorageUsage({ cfg: {}, sbRequest, userId: USER });
  assert.equal(usage.fileCount, 2500);
  assert.equal(usage.totalBytes, 25000);
  assert.equal(usage.uploadsToday, 5);
  assert.equal(usage.truncated, false);
  assert.equal(urls.length, 3);
  assert.ok(urls.every(u => u.includes("limit=1000")));
  assert.deepEqual(urls.map(u => new URL(`https://example.test${u}`).searchParams.get("offset")),
    ["0", "1000", "2000"]);
});

test("truncated usage is flagged and quota check fails closed on the lower bound", async () => {
  const sbRequest = async (_cfg, path) => {
    const u = new URL(`https://example.test${path}`);
    const limit = Number(u.searchParams.get("limit"));
    return {
      ok: true, status: 200,
      json: async () => Array.from({ length: limit }, () => ({
        size_bytes: 1, created_at: "2020-01-01T00:00:00.000Z"
      }))
    };
  };
  const usage = await getUserStorageUsage({ cfg: {}, sbRequest, userId: USER, pageSize: 2, maxPages: 2 });
  assert.equal(usage.truncated, true);
  assert.equal(usage.fileCount, 4);
  const quota = await checkUserStorageQuota({
    cfg: {}, sbRequest, userId: USER, tier: "ultra",
    incomingBytes: 1, incomingCount: 1, pageSize: 2, maxPages: 2
  });
  assert.equal(quota.allowed, false);
  assert.equal(quota.code, "quota_check_unavailable");
});

function sweepFixture() {
  const now = Date.parse("2026-12-24T12:00:00.000Z");
  const old = new Date(now - 25 * 60 * 60 * 1000).toISOString();
  const fresh = new Date(now - 60 * 1000).toISOString();
  const rows = [
    { id: "a", user_id: USER, object_key: `users/${USER}/image/a.png`, size_bytes: 100, created_at: old, metadata: { sourceTool: "ai_chat" } },
    { id: "b", user_id: USER, object_key: `users/${USER}/image/b.png`, size_bytes: 200, created_at: fresh, metadata: { sourceTool: "ai_chat" } },
    { id: "c", user_id: USER, object_key: `users/${USER}/ocr/c.png`, size_bytes: 300, created_at: old, metadata: { sourceTool: "ocr" } },
    { id: "d", user_id: USER, object_key: `users/${USER}/image/d.png`, size_bytes: 400, created_at: "garbage", metadata: { sourceTool: "ai_chat" } },
    { id: "e", user_id: USER, object_key: "users/someone-else/image/e.png", size_bytes: 500, created_at: old, metadata: { sourceTool: "ai_chat" } }
  ];
  const deletedKeys = [];
  const sbDeletes = [];
  const bucket = { async delete(key) { deletedKeys.push(key); } };
  const sbRequest = async (_cfg, path, options = {}) => {
    if ((options.method || "GET") === "DELETE") {
      sbDeletes.push(path);
      return { ok: true, status: 204, json: async () => null };
    }
    return { ok: true, status: 200, json: async () => rows };
  };
  return { now, rows, bucket, sbRequest, deletedKeys, sbDeletes };
}

test("expiry sweep dry-run (default) lists/counts only and deletes nothing", async () => {
  const f = sweepFixture();
  for (const flags of [{}, { dryRun: true, deleteEnabled: false }, { dryRun: false }]) {
    const sweep = await sweepExpiredChatAttachments({
      bucket: f.bucket, cfg: {}, sbRequest: f.sbRequest, now: f.now, ...flags
    });
    assert.equal(sweep.ok, true);
    assert.equal(sweep.dryRun, true);
    assert.equal(sweep.requiresOwnerApprovalToDelete, true);
    assert.equal(sweep.expiredCount, 1);
    assert.equal(sweep.expiredBytes, 100);
    assert.equal(sweep.invalidTimestampCount, 1);
    assert.equal(sweep.deleted, 0);
    assert.equal(sweep.candidates[0].objectKey, `users/${USER}/image/a.png`);
  }
  assert.deepEqual(f.deletedKeys, []);
  assert.deepEqual(f.sbDeletes, []);
});

test("expiry sweep deletes only with BOTH explicit flags, only expired chat files", async () => {
  const f = sweepFixture();
  const sweep = await sweepExpiredChatAttachments({
    bucket: f.bucket, cfg: {}, sbRequest: f.sbRequest, now: f.now,
    dryRun: false, deleteEnabled: true
  });
  assert.equal(sweep.dryRun, false);
  assert.equal(sweep.deleted, 1);
  assert.deepEqual(f.deletedKeys, [`users/${USER}/image/a.png`]);
  assert.equal(f.sbDeletes.length, 1);
});

test("expiry sweep R2 fallback dry-run counts expired chat objects only", async () => {
  const now = Date.parse("2026-12-24T12:00:00.000Z");
  const old = new Date(now - 48 * 60 * 60 * 1000).toISOString();
  const fresh = new Date(now - 1000).toISOString();
  let deleteCalls = 0;
  const bucket = {
    async list() {
      return {
        truncated: false,
        objects: [
          { key: `users/${USER}/pdf/old.pdf`, size: 10, customMetadata: { sourceTool: "ai_chat", createdAt: old } },
          { key: `users/${USER}/pdf/keep.pdf`, size: 20, customMetadata: { sourceTool: "ai_chat", createdAt: fresh } },
          { key: `users/${USER}/export/old.pdf`, size: 30, customMetadata: { sourceTool: "export", createdAt: old } }
        ]
      };
    },
    async delete() { deleteCalls++; }
  };
  const sweep = await sweepExpiredChatAttachments({ bucket, now });
  assert.equal(sweep.source, "r2");
  assert.equal(sweep.expiredCount, 1);
  assert.equal(deleteCalls, 0);
});

// --- Worker-level: orphan inline attachments + cron dry-run ---

const PNG_B64 = Buffer.from(pngBytes(64)).toString("base64");

function workerFixture({ onReserve }) {
  const objects = new Map();
  const rows = [];
  const bucket = {
    objects,
    async put(key, value, options = {}) {
      const bytes = value instanceof Uint8Array ? value.slice() : new Uint8Array(value);
      objects.set(key, { key, bytes, size: bytes.byteLength, uploaded: new Date(), httpMetadata: options.httpMetadata || {}, customMetadata: options.customMetadata || {} });
      return { key, size: bytes.byteLength };
    },
    async head(key) {
      const e = objects.get(key);
      return e ? { key, size: e.size, uploaded: e.uploaded, httpMetadata: e.httpMetadata, customMetadata: e.customMetadata } : null;
    },
    async get(key) {
      const e = objects.get(key);
      return e ? { key, size: e.size, body: e.bytes, httpMetadata: e.httpMetadata, customMetadata: e.customMetadata } : null;
    },
    async delete(key) { objects.delete(key); },
    async list(options = {}) {
      const prefix = options.prefix || "";
      return {
        objects: [...objects.values()].filter(e => e.key.startsWith(prefix))
          .map(e => ({ key: e.key, size: e.size, uploaded: e.uploaded, customMetadata: e.customMetadata })),
        truncated: false
      };
    }
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? new URL(input) : new URL(input.url);
    const method = (init.method || "GET").toUpperCase();
    if (url.pathname === "/auth/v1/user") {
      return Response.json({ id: USER, email: "a@jevexaai.com" });
    }
    if (url.pathname === "/rest/v1/user_credits") {
      return Response.json([{ plan: "pro", balance: 500 }]);
    }
    if (url.pathname === "/rest/v1/user_files") {
      if (method === "POST") {
        const payload = JSON.parse(init.body);
        rows.push(payload);
        return Response.json([payload], { status: 201 });
      }
      if (method === "DELETE") {
        const keyMatch = url.searchParams.get("object_key")?.replace(/^eq\./, "");
        for (let i = rows.length - 1; i >= 0; i--) {
          if (keyMatch && rows[i].object_key !== keyMatch) continue;
          rows.splice(i, 1);
        }
        return new Response(null, { status: 204 });
      }
      const userMatch = url.searchParams.get("user_id")?.replace(/^eq\./, "");
      return Response.json(rows.filter(r => !userMatch || r.user_id === userMatch));
    }
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_reserve") return onReserve(init);
    if (url.pathname === "/rest/v1/rpc/jevexa_credit_release") {
      return Response.json({ ok: true, released: true, balance: 500 });
    }
    return Response.json({ error: "Unhandled mock URL: " + url.toString() }, { status: 404 });
  };
  const env = {
    SUPABASE_URL: "https://byopcuspgnhwsrmsxqvm.supabase.co",
    SUPABASE_ANON_KEY: "sb_publishable_unit-test-fixture",
    SUPABASE_SERVICE_ROLE_KEY: "sb_secret_unit-test-fixture",
    JEVEXA_ENVIRONMENT: "production",
    FILES_BUCKET: bucket,
    GEMINI_API_KEY: "test-gemini-key-not-real"
  };
  return { bucket, rows, env, restore() { globalThis.fetch = originalFetch; } };
}

test("/api/chat deletes orphan inline attachments when the credit reserve fails", async () => {
  const f = workerFixture({
    onReserve: async () => Response.json({
      ok: false, error: "insufficient_credits", required_credits: 10, available_credits: 1
    })
  });
  try {
    const res = await worker.fetch(new Request("https://jevexaai.com/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer test-token" },
      body: JSON.stringify({
        requestId: "11111111-1111-4111-8111-000000000920",
        message: "Describe this image",
        tier: "pro",
        attachments: [{ name: "chart.png", type: "image/png", data: `data:image/png;base64,${PNG_B64}` }]
      })
    }), f.env);
    assert.equal(res.status, 402);
    assert.equal(f.bucket.objects.size, 0, "orphan R2 object must be deleted");
    assert.equal(f.rows.length, 0, "orphan metadata row must be deleted");
  } finally {
    f.restore();
  }
});

test("cron runs chat-attachment expiry as dry-run only (counts, no deletes)", async () => {
  const f = workerFixture({ onReserve: async () => Response.json({ ok: true }) });
  const scheduledTime = Date.UTC(2026, 11, 24, 12, 0, 0);
  const old = new Date(scheduledTime - 30 * 60 * 60 * 1000).toISOString();
  f.rows.push({
    id: "old-1", user_id: USER, object_key: `users/${USER}/image/old-1.png`,
    size_bytes: 123, created_at: old, metadata: { sourceTool: "ai_chat" }
  });
  const innerFetch = globalThis.fetch;
  const paths = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? new URL(input) : new URL(input.url);
    paths.push(url.pathname);
    if (url.pathname.endsWith("/jevexa_polar")) return Response.json({ ok: true });
    if (url.pathname.endsWith("/jevexa_user_files_pending_deletes")) return Response.json([]);
    if (url.pathname === "/rest/v1/user_files") return innerFetch(input, init);
    return Response.json({ ok: true });
  };
  try {
    await worker.scheduled({ scheduledTime }, f.env);
    assert.ok(paths.includes("/rest/v1/user_files"), "expiry dry-run queried user_files");
    assert.equal(f.rows.length, 1, "dry-run must not delete metadata rows");
    assert.equal(f.bucket.objects.size, 0);
  } finally {
    globalThis.fetch = innerFetch;
    f.restore();
  }
});
