import test from "node:test";
import assert from "node:assert/strict";
import {
  ChatMediaError,
  PDF_PROCESSING_LIMIT_BYTES,
  PLAN_FILE_LIMITS,
  chatBatchBytes,
  checkedUpload,
  countPdfPages,
  planFileCount,
  planFileLimit,
  validateStoredReference,
  withChatMedia
} from "../chat-media.mjs";

const MiB = 1024 * 1024;
const USER = "11111111-1111-4111-8111-111111111111";
const OTHER_USER = "22222222-2222-4222-8222-222222222222";
const REQUEST_ID = "req-test-0001";
const API_KEY = "test-gemini-key-not-real";

// Small synthetic bodies with valid signatures. No test allocates anywhere
// near a real plan limit; boundary logic uses injected scaled limits.
function pngBytes(total = 32) {
  const bytes = new Uint8Array(Math.max(total, 8));
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return bytes;
}
function pdfBytes(pages = 1, total = 0) {
  let text = "%PDF-1.4\n";
  for (let i = 0; i < pages; i++) text += `${i + 1} 0 obj << /Type /Page >> endobj\n`;
  text += "%%EOF\n";
  const base = new TextEncoder().encode(text);
  if (total <= base.byteLength) return base;
  const bytes = new Uint8Array(total);
  bytes.set(base);
  bytes.fill(0x20, base.byteLength);
  return bytes;
}

function mockBucket(entries = []) {
  const objects = new Map();
  for (const entry of entries) objects.set(entry.key, entry);
  return {
    objects,
    async head(key) {
      const obj = objects.get(key);
      if (!obj) return null;
      return {
        key,
        size: obj.headSize ?? obj.bytes.byteLength,
        httpMetadata: { contentType: obj.mimeType },
        customMetadata: { ...obj.customMetadata }
      };
    },
    async get(key) {
      const obj = objects.get(key);
      if (!obj) return null;
      return {
        key,
        size: obj.getSize ?? obj.bytes.byteLength,
        body: obj.bytes,
        httpMetadata: { contentType: obj.mimeType },
        customMetadata: { ...obj.customMetadata }
      };
    },
    async put(key, value, options = {}) {
      const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
      objects.set(key, {
        key, bytes,
        mimeType: options.httpMetadata?.contentType || "",
        customMetadata: options.customMetadata || {}
      });
      return { key, size: bytes.byteLength };
    },
    async delete(key) { objects.delete(key); }
  };
}

function storedEntry({
  userId = USER, fileId = "file-1", category = "image", ext = "png",
  mimeType = "image/png", bytes = pngBytes(), requestId = REQUEST_ID,
  metaOverrides = {}, headSize, getSize
} = {}) {
  const key = `users/${userId}/${category}/${fileId}.${ext}`;
  return {
    key, bytes, mimeType, headSize, getSize,
    customMetadata: {
      fileId, userId, category, mimeType,
      sizeBytes: String(bytes.byteLength),
      requestId,
      createdAt: new Date().toISOString(),
      ...metaOverrides
    }
  };
}

function refFor(entry, overrides = {}) {
  return {
    objectKey: entry.key,
    fileId: entry.customMetadata.fileId,
    mimeType: entry.mimeType,
    sizeBytes: entry.bytes.byteLength,
    requestId: REQUEST_ID,
    ...overrides
  };
}

// Mock Gemini Files API: resumable start -> finalize -> DELETE cleanup.
// Records every call; no real network is touched.
function mockGeminiFetch({ failFinalizeOnCall = 0, processingPolls = 0 } = {}) {
  const calls = [];
  let finalizeCount = 0;
  let pollCount = 0;
  const fetchFn = async (url, init = {}) => {
    const method = init.method || "GET";
    calls.push({ url: String(url), method, headers: init.headers || {}, body: init.body, signal: init.signal });
    if (String(url).includes("/upload/v1beta/files")) {
      return {
        ok: true, status: 200,
        headers: new Headers({ "x-goog-upload-url": `https://upload.example.test/session-${calls.length}` }),
        json: async () => ({})
      };
    }
    if (String(url).startsWith("https://upload.example.test/")) {
      finalizeCount++;
      if (finalizeCount === failFinalizeOnCall) {
        return { ok: false, status: 500, headers: new Headers(), json: async () => ({ error: "boom" }) };
      }
      const name = `files/provider-${finalizeCount}`;
      return {
        ok: true, status: 200, headers: new Headers(),
        json: async () => ({
          file: {
            name,
            uri: `https://generativelanguage.googleapis.com/v1beta/${name}`,
            mimeType: init.headers?.["X-Goog-Upload-Header-Content-Type"] || undefined,
            state: processingPolls > 0 ? "PROCESSING" : "ACTIVE"
          }
        })
      };
    }
    if (method === "GET" && String(url).includes("/v1beta/files/")) {
      pollCount++;
      const name = String(url).split("/v1beta/")[1];
      return {
        ok: true, status: 200, headers: new Headers(),
        json: async () => ({
          name,
          uri: `https://generativelanguage.googleapis.com/v1beta/${name}`,
          state: pollCount >= processingPolls ? "ACTIVE" : "PROCESSING"
        })
      };
    }
    if (method === "DELETE") {
      return { ok: true, status: 200, headers: new Headers(), json: async () => ({}) };
    }
    throw new Error(`Unexpected mock fetch: ${method} ${url}`);
  };
  return { fetchFn, calls };
}

const ctx = (fetchFn, overrides = {}) => ({
  userId: USER, requestId: REQUEST_ID, plan: "lite", fetch: fetchFn, ...overrides
});

test("advertised plan limits are preserved exactly", () => {
  assert.equal(planFileLimit("guest"), 0);
  assert.equal(planFileLimit("free"), 5 * MiB);
  assert.equal(planFileLimit("lite"), 10 * MiB);
  assert.equal(planFileLimit("starter"), 10 * MiB);
  assert.equal(planFileLimit("pro"), 25 * MiB);
  assert.equal(planFileLimit("max"), 50 * MiB);
  assert.equal(planFileLimit("business"), 50 * MiB);
  assert.equal(planFileLimit("ultra"), 100 * MiB);
  assert.equal(planFileCount("guest"), 0);
  assert.equal(planFileCount("free"), 5);
  assert.equal(planFileCount("lite"), 5);
  assert.equal(planFileCount("pro"), 8);
  assert.equal(planFileCount("max"), 12);
  assert.equal(planFileCount("ultra"), 20);
  assert.equal(PLAN_FILE_LIMITS.lite.maxPdfPages, 25);
  assert.equal(PLAN_FILE_LIMITS.pro.maxPdfPages, 60);
  assert.equal(PLAN_FILE_LIMITS.max.maxPdfPages, 150);
  assert.equal(PLAN_FILE_LIMITS.ultra.maxPdfPages, 400);
  assert.equal(PDF_PROCESSING_LIMIT_BYTES, 50 * MiB);
});

test("chatBatchBytes is files-per-message x per-file limit", () => {
  assert.equal(chatBatchBytes("guest"), 0);
  assert.equal(chatBatchBytes("free"), 5 * 5 * MiB);
  assert.equal(chatBatchBytes("lite"), 5 * 10 * MiB);
  assert.equal(chatBatchBytes("pro"), 8 * 25 * MiB);
  assert.equal(chatBatchBytes("max"), 12 * 50 * MiB);
  assert.equal(chatBatchBytes("ultra"), 20 * 100 * MiB);
});

test("checkedUpload boundary: below / at / above each plan limit (scaled)", async () => {
  // Scaled stand-ins for 5/10/25/50/100 MB so nothing large is allocated;
  // the real values are asserted in the limits test above.
  const scaled = { guest: 40, free: 50, lite: 60, pro: 70, max: 80, ultra: 90 };
  for (const [plan, limit] of Object.entries(scaled)) {
    assert.equal(planFileLimit(plan, scaled), limit, plan);
    for (const [size, shouldPass] of [[limit - 1, true], [limit, true], [limit + 1, false]]) {
      const body = pngBytes(size);
      const result = await checkedUpload(
        body,
        { declaredSize: size, maxBytes: planFileLimit(plan, scaled), mimeType: "image/png" },
        (header) => header[0] === 0x89
      );
      assert.equal(result.ok, shouldPass, `${plan} size ${size} vs limit ${limit}`);
      if (!shouldPass) assert.equal(result.code, "file_size_exceeded");
      if (shouldPass) assert.equal(result.sizeBytes, size);
    }
  }
});

test("checkedUpload rejects declared/actual size mismatch and bad input without throwing", async () => {
  const mismatch = await checkedUpload(pngBytes(32), 31, () => true);
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.code, "size_mismatch");

  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(pngBytes(64));
      controller.close();
    }
  });
  const streamMismatch = await checkedUpload(stream, 32, () => true);
  assert.equal(streamMismatch.ok, false);
  assert.equal(streamMismatch.code, "size_mismatch");

  for (const bad of [null, undefined, 42, {}, ""]) {
    const result = await checkedUpload(bad, 10, () => true);
    assert.equal(result.ok, false, String(bad));
  }
  assert.equal((await checkedUpload(pngBytes(32), 0)).code, "empty_file");
  assert.equal((await checkedUpload(pngBytes(32), -1)).code, "invalid_declared_size");
  assert.equal((await checkedUpload(pngBytes(32), 32.5)).code, "invalid_declared_size");
});

test("checkedUpload header hook and PDF page-limit hook", async () => {
  const badHeader = await checkedUpload(pngBytes(32), 32, () => false);
  assert.equal(badHeader.code, "invalid_file_signature");
  const throwingHeader = await checkedUpload(pngBytes(32), 32, () => { throw new Error("x"); });
  assert.equal(throwingHeader.code, "invalid_file_signature");

  const pdf = pdfBytes(3);
  const overPages = await checkedUpload(pdf, pdf.byteLength, () => true, 2);
  assert.equal(overPages.ok, false);
  assert.equal(overPages.code, "pdf_page_limit_exceeded");
  const atPages = await checkedUpload(pdf, pdf.byteLength, () => true, 3);
  assert.equal(atPages.ok, true);
  assert.equal(atPages.pages, 3);
  const freePdf = await checkedUpload(pdf, pdf.byteLength, () => true, 0);
  assert.equal(freePdf.code, "paid_plan_required");
  assert.equal(countPdfPages(pdfBytes(4)), 4);
});

test("validateStoredReference: ownership, request binding, unsupported, free PDF", () => {
  const entry = storedEntry();
  assert.equal(validateStoredReference(refFor(entry), { userId: USER, requestId: REQUEST_ID, plan: "lite" }).ok, true);

  const foreign = storedEntry({ userId: OTHER_USER });
  const ownerMismatch = validateStoredReference(refFor(foreign), { userId: USER, requestId: REQUEST_ID, plan: "lite" });
  assert.equal(ownerMismatch.ok, false);
  assert.equal(ownerMismatch.code, "forbidden_file_owner");

  const wrongRequest = validateStoredReference(
    refFor(entry, { requestId: "req-other" }),
    { userId: USER, requestId: REQUEST_ID, plan: "lite" }
  );
  assert.equal(wrongRequest.code, "request_binding_mismatch");

  const zip = validateStoredReference(
    { objectKey: `users/${USER}/export/file-9.zip`, mimeType: "application/zip" },
    { userId: USER, requestId: REQUEST_ID, plan: "ultra" }
  );
  assert.equal(zip.ok, false);
  assert.equal(zip.code, "unsupported_stored_media");

  const pdfEntry = storedEntry({
    fileId: "file-pdf", category: "pdf", ext: "pdf",
    mimeType: "application/pdf", bytes: pdfBytes(1)
  });
  const freePdf = validateStoredReference(refFor(pdfEntry), { userId: USER, requestId: REQUEST_ID, plan: "free" });
  assert.equal(freePdf.code, "paid_plan_required");

  const guest = validateStoredReference(refFor(entry), { userId: USER, requestId: REQUEST_ID, plan: "guest" });
  assert.equal(guest.code, "attachments_not_allowed");

  for (const bad of [null, 42, {}, { objectKey: "../etc/passwd" }, { objectKey: `users/${USER}/image/x.png/extra` }]) {
    assert.equal(validateStoredReference(bad, { userId: USER, requestId: REQUEST_ID, plan: "lite" }).ok, false);
  }
});

test("withChatMedia prepares image + PDF, returns generate result, cleans up provider files", async () => {
  const image = storedEntry({ fileId: "file-img" });
  const pdf = storedEntry({
    fileId: "file-pdf", category: "pdf", ext: "pdf",
    mimeType: "application/pdf", bytes: pdfBytes(2)
  });
  const bucket = mockBucket([image, pdf]);
  const { fetchFn, calls } = mockGeminiFetch();
  let seenParts = null;
  let seenMeta = null;
  const result = await withChatMedia(
    [refFor(image), refFor(pdf)], bucket, API_KEY, undefined,
    async (parts, info) => { seenParts = parts; seenMeta = info.attachments; return "answer"; },
    ctx(fetchFn)
  );
  assert.equal(result, "answer");
  assert.equal(seenParts.length, 2);
  assert.equal(seenParts[0].fileData.mimeType, "image/png");
  assert.match(seenParts[0].fileData.fileUri, /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/files\//);
  assert.equal(seenParts[1].fileData.mimeType, "application/pdf");
  assert.deepEqual(seenMeta.map(m => m.fileId), ["file-img", "file-pdf"]);
  // Resumable protocol + key in header only, never in a URL.
  const starts = calls.filter(c => c.url.includes("/upload/v1beta/files"));
  assert.equal(starts.length, 2);
  assert.equal(starts[0].headers["X-Goog-Upload-Protocol"], "resumable");
  assert.equal(starts[0].headers["x-goog-api-key"], API_KEY);
  assert.ok(calls.every(c => !c.url.includes(API_KEY)));
  const deletes = calls.filter(c => c.method === "DELETE");
  assert.equal(deletes.length, 2);
});

test("withChatMedia polls PROCESSING provider files until ACTIVE", async () => {
  const image = storedEntry();
  const bucket = mockBucket([image]);
  const { fetchFn, calls } = mockGeminiFetch({ processingPolls: 2 });
  const result = await withChatMedia(
    [refFor(image)], bucket, API_KEY, undefined,
    async (parts) => parts.length,
    ctx(fetchFn, { pollDelayMs: 0, sleep: async () => {} })
  );
  assert.equal(result, 1);
  assert.equal(calls.filter(c => c.method === "GET").length, 2);
  assert.equal(calls.filter(c => c.method === "DELETE").length, 1);
});

test("ownership mismatch in R2 metadata is rejected and generate is not called", async () => {
  const entry = storedEntry({ metaOverrides: { userId: OTHER_USER } });
  const bucket = mockBucket([entry]);
  const { fetchFn, calls } = mockGeminiFetch();
  let generated = false;
  await assert.rejects(
    withChatMedia([refFor(entry)], bucket, API_KEY, undefined,
      async () => { generated = true; }, ctx(fetchFn)),
    (err) => err instanceof ChatMediaError && err.code === "forbidden_file_owner"
  );
  assert.equal(generated, false);
  assert.equal(calls.length, 0);
});

test("wrong requestId in R2 metadata is rejected (no reuse across requests)", async () => {
  const entry = storedEntry({ requestId: "req-previous-message" });
  const bucket = mockBucket([entry]);
  const { fetchFn } = mockGeminiFetch();
  let generated = false;
  await assert.rejects(
    withChatMedia([refFor(entry)], bucket, API_KEY, undefined,
      async () => { generated = true; }, ctx(fetchFn)),
    (err) => err.code === "request_binding_mismatch"
  );
  assert.equal(generated, false);
});

test("duplicate stored references are rejected", async () => {
  const entry = storedEntry();
  const bucket = mockBucket([entry]);
  const { fetchFn } = mockGeminiFetch();
  await assert.rejects(
    withChatMedia([refFor(entry), refFor(entry)], bucket, API_KEY, undefined,
      async () => "x", ctx(fetchFn)),
    (err) => err.code === "duplicate_file_reference"
  );
});

test("R2 size mismatches are rejected (metadata, reference, actual bytes)", async () => {
  const { fetchFn } = mockGeminiFetch();
  const metaMismatch = storedEntry({ metaOverrides: { sizeBytes: "999" } });
  await assert.rejects(
    withChatMedia([refFor(metaMismatch)], mockBucket([metaMismatch]), API_KEY, undefined,
      async () => "x", ctx(fetchFn)),
    (err) => err.code === "stored_file_size_mismatch"
  );
  const entry = storedEntry();
  await assert.rejects(
    withChatMedia([refFor(entry, { sizeBytes: entry.bytes.byteLength + 1 })],
      mockBucket([entry]), API_KEY, undefined, async () => "x", ctx(fetchFn)),
    (err) => err.code === "stored_file_size_mismatch"
  );
  const truncated = storedEntry({ getSize: 16 });
  await assert.rejects(
    withChatMedia([refFor(truncated)], mockBucket([truncated]), API_KEY, undefined,
      async () => "x", ctx(fetchFn)),
    (err) => err.code === "stored_file_size_mismatch"
  );
  const missing = storedEntry({ fileId: "file-gone" });
  await assert.rejects(
    withChatMedia([refFor(missing)], mockBucket([]), API_KEY, undefined,
      async () => "x", ctx(fetchFn)),
    (err) => err.code === "stored_file_not_found" && err.status === 404
  );
});

test("Gemini upload failure errors, skips generate, and cleans up earlier provider files", async () => {
  const first = storedEntry({ fileId: "file-a" });
  const second = storedEntry({ fileId: "file-b" });
  const bucket = mockBucket([first, second]);
  const { fetchFn, calls } = mockGeminiFetch({ failFinalizeOnCall: 2 });
  let generated = false;
  await assert.rejects(
    withChatMedia([refFor(first), refFor(second)], bucket, API_KEY, undefined,
      async () => { generated = true; }, ctx(fetchFn)),
    (err) => err instanceof ChatMediaError && err.code === "provider_upload_failed" && err.status === 502
  );
  assert.equal(generated, false);
  const deletes = calls.filter(c => c.method === "DELETE");
  assert.equal(deletes.length, 1);
  assert.match(deletes[0].url, /files\/provider-1$/);
});

test("unsupported stored type (ZIP) is rejected, not silently dropped", async () => {
  const { fetchFn, calls } = mockGeminiFetch();
  let generated = false;
  await assert.rejects(
    withChatMedia(
      [{ objectKey: `users/${USER}/export/file-z.zip`, mimeType: "application/zip", requestId: REQUEST_ID }],
      mockBucket([]), API_KEY, undefined,
      async () => { generated = true; }, ctx(fetchFn, { plan: "ultra" })
    ),
    (err) => err.code === "unsupported_stored_media"
  );
  assert.equal(generated, false);
  assert.equal(calls.length, 0);
});

test("batch limit and file-count limit are enforced before generation", async () => {
  const a = storedEntry({ fileId: "file-a", bytes: pngBytes(32) });
  const b = storedEntry({ fileId: "file-b", bytes: pngBytes(32) });
  const bucket = mockBucket([a, b]);
  const { fetchFn } = mockGeminiFetch();
  let generated = false;
  await assert.rejects(
    withChatMedia([refFor(a), refFor(b)], bucket, API_KEY, undefined,
      async () => { generated = true; },
      ctx(fetchFn, { limits: { maxFileBytes: 64, maxFiles: 5, batchBytes: 40 } })),
    (err) => err.code === "batch_size_exceeded"
  );
  assert.equal(generated, false);
  await assert.rejects(
    withChatMedia([refFor(a), refFor(b)], bucket, API_KEY, undefined,
      async () => { generated = true; },
      ctx(fetchFn, { limits: { maxFileBytes: 64, maxFiles: 1, batchBytes: 1000 } })),
    (err) => err.code === "file_limit_exceeded"
  );
  assert.equal(generated, false);
});

test("PDF above the 50 MB processing cap is rejected explicitly (scaled)", async () => {
  const pdf = storedEntry({
    fileId: "file-big-pdf", category: "pdf", ext: "pdf",
    mimeType: "application/pdf", bytes: pdfBytes(1, 128)
  });
  const { fetchFn, calls } = mockGeminiFetch();
  await assert.rejects(
    withChatMedia([refFor(pdf)], mockBucket([pdf]), API_KEY, undefined,
      async () => "x",
      ctx(fetchFn, { plan: "ultra", limits: { pdfProcessingBytes: 64 } })),
    (err) => err.code === "pdf_processing_limit_exceeded"
  );
  assert.equal(calls.length, 0);
});

test("abort before preparation and abort during generate both clean up", async () => {
  const entry = storedEntry();
  const bucket = mockBucket([entry]);

  const preAborted = new AbortController();
  preAborted.abort();
  const first = mockGeminiFetch();
  let generated = false;
  await assert.rejects(
    withChatMedia([refFor(entry)], bucket, API_KEY, preAborted.signal,
      async () => { generated = true; }, ctx(first.fetchFn)),
    (err) => err.code === "request_aborted"
  );
  assert.equal(generated, false);
  assert.equal(first.calls.length, 0);

  const controller = new AbortController();
  const second = mockGeminiFetch();
  await assert.rejects(
    withChatMedia([refFor(entry)], bucket, API_KEY, controller.signal,
      async (parts, info) => {
        assert.equal(info.signal, controller.signal);
        controller.abort();
        const err = new Error("aborted");
        err.name = "AbortError";
        throw err;
      }, ctx(second.fetchFn)),
    (err) => err.name === "AbortError"
  );
  // Cleanup delete still attempted even though the request signal aborted.
  assert.equal(second.calls.filter(c => c.method === "DELETE").length, 1);
});

test("abort signal is propagated to provider fetch calls", async () => {
  const entry = storedEntry();
  const controller = new AbortController();
  const { fetchFn, calls } = mockGeminiFetch();
  await withChatMedia([refFor(entry)], mockBucket([entry]), API_KEY, controller.signal,
    async () => "ok", ctx(fetchFn));
  const uploadCalls = calls.filter(c => c.method !== "DELETE");
  assert.ok(uploadCalls.length > 0);
  // Provider fetches now carry a composed signal (request abort OR
  // per-call deadline), so identity no longer holds. Every call must
  // still carry an abort signal; live abort propagation during a
  // hanging fetch is covered by the abort test above and the
  // deadline test in worker-reliability.test.mjs.
  assert.ok(uploadCalls.every(c => c.signal && typeof c.signal.addEventListener === "function"));
});

test("empty attachments call generate with no parts; bad config errors are structured", async () => {
  const { fetchFn } = mockGeminiFetch();
  const result = await withChatMedia([], mockBucket([]), API_KEY, undefined,
    async (parts) => parts.length, ctx(fetchFn));
  assert.equal(result, 0);

  const entry = storedEntry();
  await assert.rejects(
    withChatMedia([refFor(entry)], mockBucket([entry]), "", undefined,
      async () => "x", ctx(fetchFn)),
    (err) => err.code === "provider_not_configured"
  );
  await assert.rejects(
    withChatMedia([refFor(entry)], null, API_KEY, undefined,
      async () => "x", ctx(fetchFn)),
    (err) => err.code === "storage_not_configured"
  );
  await assert.rejects(
    withChatMedia([refFor(entry)], mockBucket([entry]), API_KEY, undefined,
      async () => "x", ctx(fetchFn, { requestId: "" })),
    (err) => err.code === "request_binding_mismatch"
  );
});

test("stored reference older than 24h is expired and generate is not called", async () => {
  const { fetchFn, calls } = mockGeminiFetch();
  const entry = storedEntry({
    metaOverrides: { createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString() }
  });
  let generated = false;
  await assert.rejects(
    withChatMedia([refFor(entry)], mockBucket([entry]), API_KEY, undefined,
      async () => { generated = true; return "x"; }, ctx(fetchFn)),
    (err) => err.code === "stored_file_expired" && err.status === 410
  );
  assert.equal(generated, false);
  assert.equal(calls.length, 0);
});

test("stored reference with missing, garbage or future createdAt fails closed", async () => {
  for (const createdAt of ["", "not-a-date", new Date(Date.now() + 60 * 60 * 1000).toISOString()]) {
    const { fetchFn, calls } = mockGeminiFetch();
    const entry = storedEntry({ metaOverrides: { createdAt } });
    await assert.rejects(
      withChatMedia([refFor(entry)], mockBucket([entry]), API_KEY, undefined,
        async () => "x", ctx(fetchFn)),
      (err) => err.code === "stored_file_expired" && err.status === 410
    );
    assert.equal(calls.length, 0);
  }
});
