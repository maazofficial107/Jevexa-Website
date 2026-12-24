/**
 * JEVEXA stored chat-media transport (P2-04).
 *
 * Why this module exists: chat attachments used to travel as base64 inside a
 * JSON request capped at 32 MiB, so the usable raw payload was under ~24 MiB
 * even though paid plans advertise larger per-file limits. The storage-backed
 * path uploads raw bytes to R2 (`env.FILES_BUCKET`) first, then the chat
 * request carries only a stored-file reference. This module is the server-side
 * half of that path:
 *
 *   1. `checkedUpload` validates a raw upload body (declared vs actual size,
 *      signature/header hook, PDF page-limit hook) before it is stored.
 *   2. `withChatMedia` resolves stored-file references for one chat request,
 *      verifies ownership + request binding + actual R2 object metadata,
 *      transfers supported media to the Gemini Files API, hands the prepared
 *      `fileData` parts to the caller's `generate(parts)` callback, and
 *      deletes the temporary provider files in `finally`.
 *
 * Commercial limits are preserved exactly as advertised / configured in
 * worker.js `TIER_PLAN_LIMITS` and files-storage.mjs `FILE_STORAGE_QUOTAS`
 * (MiB = 1024 * 1024, matching the existing code):
 *
 *   plan    per-file   files/message   PDF pages   ZIP (uncompressed cap)
 *   guest   0          0               0           0
 *   free    5 MiB      5 (images only) 0           0
 *   lite    10 MiB     5               25          15 MiB
 *   pro     25 MiB     8               60          50 MiB
 *   max     50 MiB     12              150         120 MiB
 *   ultra   100 MiB    20              400         300 MiB
 *
 * Truthful capability limits (do not over-claim these in pricing/UI copy):
 *   - PDF *processing* is currently capped at 50 MiB (`PDF_PROCESSING_LIMIT_BYTES`)
 *     even though Ultra storage allows a 100 MiB file. A PDF above 50 MiB is
 *     rejected with `pdf_processing_limit_exceeded`, never silently truncated
 *     or answered text-only as if it had been read.
 *   - Large ZIP archives are NOT supported on this stored path. ZIP stays on
 *     the existing inline (base64-in-JSON) path, which is bounded by the
 *     32 MiB JSON request cap, so the configured ZIP caps above describe the
 *     uncompressed safety limit, not a promise that a 300 MiB archive can be
 *     transported. A ZIP reference passed here is rejected with
 *     `unsupported_stored_media`.
 *   - Storage quota, per-file limits and actual AI ingestion capability are
 *     three different things; passing the checks here does not guarantee the
 *     provider accepts the file. Provider failures surface as structured
 *     errors so the caller can release the credit reservation.
 *
 * Security rules enforced here:
 *   - Object keys must be `users/<userId>/<category>/<fileId>.<ext>` for the
 *     authenticated user (same schema as files-storage.mjs).
 *   - The R2 object's custom metadata is authoritative for request binding:
 *     `customMetadata.requestId` (written at upload time by
 *     `storeUserFile({ metadata: { requestId } })`) must equal the current
 *     chat request id. A client-supplied request id in the reference proves
 *     nothing and is only cross-checked when present. This prevents reusing
 *     a file uploaded for an earlier request/message.
 *   - Duplicate references in one message are rejected.
 *   - Declared sizes (reference and metadata) must match the actual R2
 *     object size, and the bytes actually read must match that size.
 *   - No silent fallback: if any attachment cannot be prepared, `generate`
 *     is never called and a structured `ChatMediaError` is thrown. The caller
 *     must not produce a text-only answer as if the attachment was understood,
 *     and must not route stored media through an incompatible fallback route.
 *   - Nothing is logged here. API keys travel only in the `x-goog-api-key`
 *     header (never in URLs), and error messages never contain keys, R2
 *     keys, provider file names/URIs, file names, or document contents.
 *
 * Memory note: files are processed sequentially. When the R2 object body is
 * a ReadableStream (the real R2 binding), verification and the Gemini
 * resumable transfer are both streamed: pass 1 reads the object once to
 * check size/signature/PDF pages discarding each chunk, pass 2 re-reads it
 * and uploads in `GEMINI_UPLOAD_CHUNK_BYTES` (8 MiB) chunks, so retained
 * memory is bounded by roughly one upload chunk plus the runtime's own
 * reader chunk, not by the file size (a 100 MiB Ultra file no longer needs
 * a whole-file buffer on this path). The trade-off is two R2 reads per
 * file. Non-stream bodies (in-memory mocks / fallback) still use the
 * buffered `checkedUpload` path. Upload *ingress* (`checkedUpload` on
 * POST /api/files/chat + `storeUserFile` bytes) still buffers one file;
 * that is a separate, known ceiling, not solved here.
 */
import {
  hasValidMagicBytes,
  normalizeMimeType,
  parseUserObjectKey
} from "./files-storage.mjs";

const MiB = 1024 * 1024;

/** Current explicit PDF processing ceiling, independent of storage quota. */
export const PDF_PROCESSING_LIMIT_BYTES = 50 * MiB;

/**
 * Gemini resumable-upload chunk size for the streamed R2 -> Gemini path.
 * 8 MiB is a multiple of the 256 KiB granularity Google's resumable upload
 * protocol requires for non-final chunks, and bounds retained Worker memory
 * per in-flight file to about one chunk (plus the reader's own chunk).
 */
export const GEMINI_UPLOAD_CHUNK_BYTES = 8 * MiB;
const UPLOAD_CHUNK_GRANULARITY = 256 * 1024;

function resolveChunkBytes(override) {
  if (!Number.isFinite(override) || override <= 0) return GEMINI_UPLOAD_CHUNK_BYTES;
  const rounded = Math.ceil(override / UPLOAD_CHUNK_GRANULARITY) * UPLOAD_CHUNK_GRANULARITY;
  return Math.min(Math.max(rounded, UPLOAD_CHUNK_GRANULARITY), 16 * MiB);
}

export const SUPPORTED_CHAT_MEDIA_MIMES = Object.freeze(new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "application/pdf"
]));

const EXT_TO_MIME = Object.freeze({
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  pdf: "application/pdf"
});

/**
 * Advertised/configured per-plan file limits. `maxZipBytes` is the existing
 * uncompressed ZIP safety cap from worker.js; ZIP transport remains
 * inline-limited (see header comment) and is not handled by this module.
 */
export const PLAN_FILE_LIMITS = Object.freeze({
  guest: Object.freeze({ maxFileBytes: 0, maxFiles: 0, maxPdfPages: 0, maxZipBytes: 0 }),
  free: Object.freeze({ maxFileBytes: 5 * MiB, maxFiles: 5, maxPdfPages: 0, maxZipBytes: 0 }),
  lite: Object.freeze({ maxFileBytes: 10 * MiB, maxFiles: 5, maxPdfPages: 25, maxZipBytes: 15 * MiB }),
  starter: Object.freeze({ maxFileBytes: 10 * MiB, maxFiles: 5, maxPdfPages: 25, maxZipBytes: 15 * MiB }),
  pro: Object.freeze({ maxFileBytes: 25 * MiB, maxFiles: 8, maxPdfPages: 60, maxZipBytes: 50 * MiB }),
  max: Object.freeze({ maxFileBytes: 50 * MiB, maxFiles: 12, maxPdfPages: 150, maxZipBytes: 120 * MiB }),
  business: Object.freeze({ maxFileBytes: 50 * MiB, maxFiles: 12, maxPdfPages: 150, maxZipBytes: 120 * MiB }),
  ultra: Object.freeze({ maxFileBytes: 100 * MiB, maxFiles: 20, maxPdfPages: 400, maxZipBytes: 300 * MiB })
});

const SAFE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const GEMINI_UPLOAD_URL = "https://generativelanguage.googleapis.com/upload/v1beta/files";
const GEMINI_FILES_BASE = "https://generativelanguage.googleapis.com/v1beta";

/** Structured error thrown by `withChatMedia`; safe to map to a JSON response. */
export class ChatMediaError extends Error {
  constructor(code, status, message) {
    super(message);
    this.name = "ChatMediaError";
    this.code = code;
    this.status = status;
  }
}

export function isChatMediaError(err) {
  return err instanceof ChatMediaError
    || (Boolean(err) && typeof err === "object" && err.name === "ChatMediaError"
      && typeof err.code === "string" && Number.isFinite(err.status));
}

function fail(code, status, error) {
  return { ok: false, code, status, error };
}

/**
 * Resolve effective limits for a plan. `override` (tests / parent wiring) may
 * be: a number (per-file bytes), a partial limits object
 * `{ maxFileBytes, maxFiles, maxPdfPages, maxZipBytes, batchBytes,
 *    pdfProcessingBytes }`, or a per-plan map of either. Unknown plans fall
 * back to Free limits, matching `canonicalPlan`/`getQuotaForTier` behaviour;
 * "guest" must be passed explicitly to get the zero limits.
 */
function resolveLimits(plan, override) {
  const key = String(plan || "free").trim().toLowerCase();
  const base = PLAN_FILE_LIMITS[key] || PLAN_FILE_LIMITS.free;
  let patch = override;
  if (patch && typeof patch === "object" && !Array.isArray(patch)
      && !(patch instanceof Uint8Array)
      && !("maxFileBytes" in patch) && !("maxFiles" in patch)
      && !("maxPdfPages" in patch) && !("batchBytes" in patch)
      && !("pdfProcessingBytes" in patch) && !("maxZipBytes" in patch)) {
    patch = patch[key] ?? patch.free;
  }
  const limits = { ...base, pdfProcessingBytes: PDF_PROCESSING_LIMIT_BYTES, batchBytes: null };
  if (typeof patch === "number" && Number.isFinite(patch) && patch >= 0) {
    limits.maxFileBytes = Math.floor(patch);
  } else if (patch && typeof patch === "object") {
    for (const field of ["maxFileBytes", "maxFiles", "maxPdfPages", "maxZipBytes", "batchBytes", "pdfProcessingBytes"]) {
      const value = patch[field];
      if (Number.isFinite(value) && value >= 0) limits[field] = Math.floor(value);
    }
  }
  if (limits.batchBytes === null) {
    // Batch derivation: exactly the advertised envelope for one message —
    // (files per message) x (per-file limit). This adds no hidden reduction
    // beyond the published count/size limits, so a single file at the plan
    // limit always fits the batch. Files are transferred sequentially, so
    // the batch total is a transport/entitlement bound, not a memory bound.
    limits.batchBytes = limits.maxFiles * limits.maxFileBytes;
  }
  return limits;
}

/** Per-file byte limit for a plan (advertised value, MiB-based). */
export function planFileLimit(plan, override) {
  return resolveLimits(plan, override).maxFileBytes;
}

/** Maximum attachments per message for a plan. */
export function planFileCount(plan, override) {
  return resolveLimits(plan, override).maxFiles;
}

/** Maximum total attachment bytes per message; see derivation above. */
export function chatBatchBytes(plan, override) {
  return resolveLimits(plan, override).batchBytes;
}

/** Full resolved limits (parent integration / pricing-truth checks). */
export function planMediaLimits(plan, override) {
  return Object.freeze(resolveLimits(plan, override));
}

function normalizeChatMime(raw) {
  const mime = normalizeMimeType(raw);
  if (mime === "application/x-zip-compressed") return "application/zip";
  return mime;
}

function isPdfBytes(bytes) {
  return bytes instanceof Uint8Array && bytes.length >= 5
    && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44
    && bytes[3] === 0x46 && bytes[4] === 0x2d; // %PDF-
}

/**
 * Count PDF pages with the same heuristic worker.js `validatePdfSafety`
 * uses (count of `/Type /Page` objects, excluding `/Pages`). This is a
 * safety heuristic, not a full PDF parse: compressed object streams can
 * hide page objects, so the provider remains the final authority.
 */
export function countPdfPages(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) return 0;
  let count = 0;
  // Scan for "/Type" then optional whitespace then "/Page" not followed by "s".
  for (let i = 0; i + 5 < bytes.length; i++) {
    if (bytes[i] !== 0x2f || bytes[i + 1] !== 0x54 || bytes[i + 2] !== 0x79
        || bytes[i + 3] !== 0x70 || bytes[i + 4] !== 0x65) continue;
    let j = i + 5;
    while (j < bytes.length && (bytes[j] === 0x20 || bytes[j] === 0x09
        || bytes[j] === 0x0a || bytes[j] === 0x0d || bytes[j] === 0x0c || bytes[j] === 0x00)) j++;
    if (bytes[j] === 0x2f && bytes[j + 1] === 0x50 && bytes[j + 2] === 0x61
        && bytes[j + 3] === 0x67 && bytes[j + 4] === 0x65
        && !(bytes[j + 5] >= 0x30 && bytes[j + 5] <= 0x39)
        && !(bytes[j + 5] >= 0x41 && bytes[j + 5] <= 0x5a)
        && !(bytes[j + 5] >= 0x61 && bytes[j + 5] <= 0x7a)) {
      count++;
      i = j + 4;
    }
  }
  return count;
}

/**
 * Incremental equivalent of `countPdfPages` for streamed bodies: a byte DFA
 * matching `/Type` + whitespace/NUL run + `/Page` not followed by an
 * alphanumeric, retaining O(1) state across chunk boundaries (including a
 * pattern split at any byte). `push(chunk)` returns the running count;
 * `finish()` applies the end-of-input rule (a trailing `/Page` counts,
 * matching `countPdfPages`).
 */
export function createPdfPageCounter() {
  // States: 0 seek '/', 1 '/T', 2 '/Ty', 3 '/Typ', 4 '/Type',
  // 5 whitespace run, 6 '/Type/', 7 '/Type/P', 8 '..Pa', 9 '..Pag',
  // 10 '/Type/Page' awaiting the following byte.
  let state = 0;
  let count = 0;
  const isWs = (b) => b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d || b === 0x0c || b === 0x00;
  const isAlnum = (b) => (b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a);
  return {
    get count() { return count; },
    push(chunk) {
      if (!(chunk instanceof Uint8Array)) return count;
      for (let i = 0; i < chunk.length; i++) {
        const b = chunk[i];
        switch (state) {
          case 0: state = b === 0x2f ? 1 : 0; break;
          case 1: state = b === 0x54 ? 2 : (b === 0x2f ? 1 : 0); break; // T
          case 2: state = b === 0x79 ? 3 : (b === 0x2f ? 1 : 0); break; // y
          case 3: state = b === 0x70 ? 4 : (b === 0x2f ? 1 : 0); break; // p
          case 4: state = b === 0x65 ? 5 : (b === 0x2f ? 1 : 0); break; // e
          case 5:
            if (isWs(b)) state = 5;
            else if (b === 0x2f) state = 6;
            else state = 0;
            break;
          case 6: // '/' after /Type: '/Page' continues, '/Type' restarts
            state = b === 0x50 ? 7 : (b === 0x54 ? 2 : (b === 0x2f ? 1 : 0)); break; // P / T
          case 7: state = b === 0x61 ? 8 : (b === 0x2f ? 1 : 0); break; // a
          case 8: state = b === 0x67 ? 9 : (b === 0x2f ? 1 : 0); break; // g
          case 9: state = b === 0x65 ? 10 : (b === 0x2f ? 1 : 0); break; // e
          case 10:
            if (!isAlnum(b)) count++;
            state = b === 0x2f ? 1 : 0;
            break;
          default: state = 0;
        }
      }
      return count;
    },
    finish() {
      if (state === 10) count++;
      state = 0;
      return count;
    }
  };
}

async function readBodyBytes(body, hardCapBytes) {
  // Returns { bytes } or { error: <fail object> }; never buffers past the cap.
  if (body instanceof Uint8Array) {
    if (body.byteLength > hardCapBytes) return { error: fail("size_mismatch", 400, "Uploaded file size does not match its declared size.") };
    return { bytes: body };
  }
  if (body instanceof ArrayBuffer) {
    if (body.byteLength > hardCapBytes) return { error: fail("size_mismatch", 400, "Uploaded file size does not match its declared size.") };
    return { bytes: new Uint8Array(body) };
  }
  if (typeof body === "string") {
    const bytes = new TextEncoder().encode(body);
    if (bytes.byteLength > hardCapBytes) return { error: fail("size_mismatch", 400, "Uploaded file size does not match its declared size.") };
    return { bytes };
  }
  if (body && typeof body.arrayBuffer === "function" && typeof body.getReader !== "function") {
    // Blob/File-like. Check declared size first when available.
    if (Number.isFinite(body.size) && body.size > hardCapBytes) {
      return { error: fail("size_mismatch", 400, "Uploaded file size does not match its declared size.") };
    }
    const buffer = await body.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    if (bytes.byteLength > hardCapBytes) return { error: fail("size_mismatch", 400, "Uploaded file size does not match its declared size.") };
    return { bytes };
  }
  const stream = body && typeof body.getReader === "function" ? body
    : (body && body.body && typeof body.body.getReader === "function" ? body.body : null);
  if (stream) {
    const reader = stream.getReader();
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = value instanceof Uint8Array ? value : new Uint8Array(value || []);
        total += chunk.byteLength;
        if (total > hardCapBytes) {
          try { await reader.cancel(); } catch { /* already closed */ }
          return { error: fail("size_mismatch", 400, "Uploaded file size does not match its declared size.") };
        }
        chunks.push(chunk);
      }
    } finally {
      try { reader.releaseLock(); } catch { /* lock already released */ }
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return { bytes };
  }
  if (body && typeof body[Symbol.asyncIterator] === "function") {
    const chunks = [];
    let total = 0;
    for await (const value of body) {
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value || []);
      total += chunk.byteLength;
      if (total > hardCapBytes) {
        return { error: fail("size_mismatch", 400, "Uploaded file size does not match its declared size.") };
      }
      chunks.push(chunk);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return { bytes };
  }
  return { error: fail("invalid_upload_body", 400, "Upload body is missing or unreadable.") };
}

/**
 * Validate a raw upload before storage. Never throws on bad input.
 *
 * @param body  Uint8Array | ArrayBuffer | Blob-like | ReadableStream |
 *              async iterable | string. Streams are read with a hard cap so
 *              an oversized body is rejected without buffering it whole.
 * @param size  Declared byte size (number), or
 *              `{ declaredSize|size, maxBytes, mimeType }`. The actual byte
 *              count must equal the declared size exactly.
 * @param validateHeader  Optional hook `(headerBytes, { bytes, sizeBytes,
 *              mimeType }) => boolean | { ok, code?, error?, status?, pages? }`.
 *              `headerBytes` is the first up-to-8KiB. Returning `pages` feeds
 *              the page-limit check; otherwise PDF pages are counted here.
 * @param pageLimit  Optional PDF page cap (number; 0 rejects PDFs) or hook
 *              `({ bytes, sizeBytes, pages }) => boolean | { ok, ... }`.
 * @param options  Optional `{ maxBytes, mimeType, headerBytes }`.
 * @returns `{ ok:true, bytes, sizeBytes, header, pages }` or
 *          `{ ok:false, code, status, error }`.
 */
export async function checkedUpload(body, size, validateHeader, pageLimit, options = {}) {
  try {
    const opts = options && typeof options === "object" ? options : {};
    let declaredSize = size;
    let maxBytes = opts.maxBytes;
    let mimeType = normalizeChatMime(opts.mimeType || "");
    if (size && typeof size === "object") {
      declaredSize = size.declaredSize ?? size.size;
      if (maxBytes === undefined) maxBytes = size.maxBytes;
      if (!mimeType) mimeType = normalizeChatMime(size.mimeType || "");
    }
    if (!Number.isSafeInteger(declaredSize) || declaredSize < 0) {
      return fail("invalid_declared_size", 400, "Declared file size is invalid.");
    }
    if (declaredSize === 0) {
      return fail("empty_file", 400, "File content cannot be empty.");
    }
    if (maxBytes !== undefined && maxBytes !== null) {
      if (!Number.isFinite(maxBytes) || maxBytes < 0) {
        return fail("invalid_size_limit", 400, "File size limit is invalid.");
      }
      if (declaredSize > maxBytes) {
        return fail("file_size_exceeded", 413, "File size exceeds the limit for your plan.");
      }
    }
    if (body === null || body === undefined) {
      return fail("invalid_upload_body", 400, "Upload body is missing or unreadable.");
    }
    // Fast path: a sized body that already disagrees with the declaration is
    // rejected without reading it.
    const knownSize = body instanceof Uint8Array || body instanceof ArrayBuffer
      ? body.byteLength
      : (body && Number.isFinite(body.size) && typeof body.arrayBuffer === "function" ? body.size : null);
    if (knownSize !== null && knownSize !== declaredSize) {
      return fail("size_mismatch", 400, "Uploaded file size does not match its declared size.");
    }

    const read = await readBodyBytes(body, declaredSize);
    if (read.error) return read.error;
    const bytes = read.bytes;
    if (bytes.byteLength === 0) return fail("empty_file", 400, "File content cannot be empty.");
    if (bytes.byteLength !== declaredSize) {
      return fail("size_mismatch", 400, "Uploaded file size does not match its declared size.");
    }

    const headerLength = Number.isSafeInteger(opts.headerBytes) && opts.headerBytes > 0
      ? Math.min(opts.headerBytes, bytes.byteLength)
      : Math.min(8192, bytes.byteLength);
    const header = bytes.subarray(0, headerLength);

    let pages = null;
    if (typeof validateHeader === "function") {
      let verdict;
      try {
        verdict = await validateHeader(header, { bytes, sizeBytes: bytes.byteLength, mimeType });
      } catch {
        return fail("invalid_file_signature", 400, "File content does not match the declared file type.");
      }
      if (verdict === false) {
        return fail("invalid_file_signature", 400, "File content does not match the declared file type.");
      }
      if (verdict && typeof verdict === "object") {
        if (verdict.ok === false) {
          return fail(
            typeof verdict.code === "string" && verdict.code ? verdict.code : "invalid_file_signature",
            Number.isFinite(verdict.status) ? verdict.status : 400,
            typeof verdict.error === "string" && verdict.error
              ? verdict.error : "File content does not match the declared file type."
          );
        }
        if (Number.isSafeInteger(verdict.pages) && verdict.pages >= 0) pages = verdict.pages;
      }
    } else if (mimeType && SUPPORTED_CHAT_MEDIA_MIMES.has(mimeType)
        && !hasValidMagicBytes(mimeType, header)) {
      return fail("invalid_file_signature", 400, "File content does not match the declared file type.");
    }

    const looksPdf = mimeType === "application/pdf" || isPdfBytes(header);
    if (pages === null && looksPdf) pages = countPdfPages(bytes);

    if (pageLimit !== undefined && pageLimit !== null) {
      if (typeof pageLimit === "function") {
        let verdict;
        try {
          verdict = await pageLimit({ bytes, sizeBytes: bytes.byteLength, pages });
        } catch {
          return fail("pdf_safety_failed", 400, "PDF does not meet safety limits.");
        }
        if (verdict === false) {
          return fail("pdf_page_limit_exceeded", 400, "PDF exceeds the page limit for your plan.");
        }
        if (verdict && typeof verdict === "object" && verdict.ok === false) {
          return fail(
            typeof verdict.code === "string" && verdict.code ? verdict.code : "pdf_page_limit_exceeded",
            Number.isFinite(verdict.status) ? verdict.status : 400,
            typeof verdict.error === "string" && verdict.error
              ? verdict.error : "PDF exceeds the page limit for your plan."
          );
        }
      } else if (Number.isFinite(pageLimit) && looksPdf) {
        if (pageLimit <= 0) {
          return fail("paid_plan_required", 403, "PDF uploads require a paid plan.");
        }
        if (pages !== null && pages > pageLimit) {
          return fail("pdf_page_limit_exceeded", 400, "PDF exceeds the page limit for your plan.");
        }
      }
    }

    return { ok: true, bytes, sizeBytes: bytes.byteLength, header, pages };
  } catch {
    return fail("invalid_upload_body", 400, "Upload body is missing or unreadable.");
  }
}

/**
 * Validate one stored-file reference before any R2 access. Never throws.
 *
 * `ref` may be an object-key string or
 * `{ objectKey|key, fileId|id, requestId, sizeBytes|size, mimeType|type,
 *    name|fileName, category }`.
 * Options: `{ userId, requestId, plan, limits, requireRequestId }`.
 * The authoritative request-binding check against R2 metadata happens in
 * `withChatMedia`; here a present-but-mismatched `ref.requestId` is rejected,
 * and with `requireRequestId` a missing one is too.
 *
 * @returns `{ ok:true, reference }` (normalized) or `{ ok:false, code, status, error }`.
 */
export function validateStoredReference(ref, { userId, requestId, plan, limits, requireRequestId = false } = {}) {
  try {
    const resolved = resolveLimits(plan, limits);
    const safeUser = typeof userId === "string" ? userId.trim() : "";
    if (!SAFE_ID_PATTERN.test(safeUser)) {
      return fail("invalid_user", 401, "Please sign in to attach stored files.");
    }
    if (resolved.maxFiles <= 0 || resolved.maxFileBytes <= 0) {
      return fail("attachments_not_allowed", 403, "File attachments are not available on your plan.");
    }
    const raw = typeof ref === "string" ? { objectKey: ref }
      : (ref && typeof ref === "object" && !Array.isArray(ref) ? ref : null);
    if (!raw) return fail("invalid_file_reference", 400, "One of the attached file references is invalid.");

    const objectKey = typeof (raw.objectKey ?? raw.key) === "string"
      ? (raw.objectKey ?? raw.key).trim() : "";
    const parsed = parseUserObjectKey(objectKey);
    if (!parsed) {
      return fail("invalid_file_reference", 400, "One of the attached file references is invalid.");
    }
    if (parsed.userId !== safeUser) {
      return fail("forbidden_file_owner", 403, "Access denied for the requested file.");
    }
    if (parsed.category !== "image" && parsed.category !== "pdf") {
      return fail("unsupported_stored_media", 415, "Only stored images and PDFs can be attached to chat.");
    }
    const declaredFileId = raw.fileId ?? raw.id;
    if (declaredFileId !== undefined && declaredFileId !== null && declaredFileId !== "") {
      if (typeof declaredFileId !== "string" || !SAFE_ID_PATTERN.test(declaredFileId.trim())
          || declaredFileId.trim() !== parsed.fileId) {
        return fail("invalid_file_reference", 400, "One of the attached file references is invalid.");
      }
    }
    if (raw.category !== undefined && raw.category !== null && raw.category !== ""
        && String(raw.category).trim().toLowerCase() !== parsed.category) {
      return fail("invalid_file_reference", 400, "One of the attached file references is invalid.");
    }

    const extMime = EXT_TO_MIME[parsed.ext] || "";
    const declaredMime = normalizeChatMime(raw.mimeType ?? raw.type ?? "");
    if (declaredMime && !SUPPORTED_CHAT_MEDIA_MIMES.has(declaredMime)) {
      return fail("unsupported_stored_media", 415,
        "Only stored images and PDFs can be attached to chat. ZIP archives use the existing inline attachment path.");
    }
    const mimeType = declaredMime || extMime;
    if (!mimeType || !SUPPORTED_CHAT_MEDIA_MIMES.has(mimeType) || extMime !== mimeType) {
      return fail("unsupported_stored_media", 415, "Only stored images and PDFs can be attached to chat.");
    }
    if ((mimeType === "application/pdf") !== (parsed.category === "pdf")) {
      return fail("invalid_file_reference", 400, "One of the attached file references is invalid.");
    }
    if (mimeType === "application/pdf" && resolved.maxPdfPages <= 0) {
      return fail("paid_plan_required", 403, "PDF uploads require a paid plan.");
    }

    const refRequestId = typeof raw.requestId === "string" ? raw.requestId.trim() : "";
    const expectedRequestId = typeof requestId === "string" ? requestId.trim() : "";
    if (expectedRequestId && refRequestId && refRequestId !== expectedRequestId) {
      return fail("request_binding_mismatch", 403, "Attached file does not belong to this request.");
    }
    if (requireRequestId && (!expectedRequestId || refRequestId !== expectedRequestId)) {
      return fail("request_binding_mismatch", 403, "Attached file does not belong to this request.");
    }

    const declaredSize = raw.sizeBytes ?? raw.size;
    let sizeBytes = null;
    if (declaredSize !== undefined && declaredSize !== null && declaredSize !== "") {
      if (!Number.isSafeInteger(declaredSize) || declaredSize <= 0) {
        return fail("invalid_file_reference", 400, "One of the attached file references is invalid.");
      }
      sizeBytes = declaredSize;
      if (sizeBytes > resolved.maxFileBytes) {
        return fail("file_size_exceeded", 413, "Attached file exceeds the size limit for your plan.");
      }
      if (mimeType === "application/pdf" && sizeBytes > resolved.pdfProcessingBytes) {
        return fail("pdf_processing_limit_exceeded", 413,
          "PDF processing is currently limited to 50 MB per document.");
      }
    }

    return {
      ok: true,
      reference: {
        objectKey,
        fileId: parsed.fileId,
        category: parsed.category,
        ext: parsed.ext,
        mimeType,
        sizeBytes,
        requestId: refRequestId || null,
        name: typeof (raw.name ?? raw.fileName) === "string" ? (raw.name ?? raw.fileName).slice(0, 180) : null
      }
    };
  } catch {
    return fail("invalid_file_reference", 400, "One of the attached file references is invalid.");
  }
}

function throwIfAborted(signal) {
  if (signal && signal.aborted) {
    throw new ChatMediaError("request_aborted", 499, "Request was cancelled.");
  }
}

function isAbortError(err, signal) {
  return Boolean(signal && signal.aborted)
    || err?.name === "AbortError" || err?.code === "request_aborted";
}


// Per-call deadlines for Gemini Files transfer. Without these a hung
// provider socket held the chat SSE stream (and the credit reservation)
// open indefinitely: the stream heartbeat keeps proxies alive but must
// not become a reason to wait forever. A deadline expiry is a provider
// timeout (504, reservation released by the caller), deliberately
// distinct from a client abort (499). Deadlines are generous for the
// finalize upload (a 100 MiB Ultra file over a slow link) and tight
// for the small start/poll/delete calls. Injectable via ctx for tests.
export const CHAT_MEDIA_TIMEOUTS = Object.freeze({
  startMs: 15_000,
  uploadMs: 120_000,
  pollMs: 15_000,
  deleteMs: 10_000
});

function mediaTimeout(ctx, key) {
  const v = ctx?.timeouts?.[key] ?? ctx?.[`${key}TimeoutMs`];
  return Number.isFinite(v) && v > 0 ? v : CHAT_MEDIA_TIMEOUTS[key];
}

async function fetchWithDeadline(fetchFn, url, options, timeoutMs, signal) {
  throwIfAborted(signal);
  const controller = new AbortController();
  let timedOut = false;
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  if (timer && typeof timer.unref === "function") timer.unref();
  try {
    return await fetchFn(url, { ...options, signal: controller.signal });
  } catch (err) {
    if (signal?.aborted) {
      throw new ChatMediaError("request_aborted", 499, "Request was cancelled.");
    }
    if (timedOut) {
      throw new ChatMediaError("provider_upload_timeout", 504,
        "Preparing the attached file timed out. Reserved credits were released; please try again.");
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener("abort", onAbort);
  }
}

async function deleteProviderFile(fetchFn, apiKey, providerName, onCleanupError, ctx = {}) {
  // Cleanup deliberately does not reuse the request signal: after a client
  // abort the signal is already fired and would prevent the delete. Provider
  // files also expire on their own, so a cleanup failure never masks the
  // original result/error.
  try {
    const res = await fetchWithDeadline(fetchFn, `${GEMINI_FILES_BASE}/${providerName}`, {
      method: "DELETE",
      headers: { "x-goog-api-key": apiKey }
    }, mediaTimeout(ctx, "deleteMs"), null);
    if (res && res.ok === false && typeof onCleanupError === "function") {
      onCleanupError({ code: "provider_cleanup_failed", status: res.status || 502 });
    }
  } catch {
    if (typeof onCleanupError === "function") {
      onCleanupError({ code: "provider_cleanup_failed", status: 502 });
    }
  }
}

function streamReaderOf(body) {
  if (body && typeof body.getReader === "function") return body.getReader();
  if (body && body.body && typeof body.body.getReader === "function") return body.body.getReader();
  return null;
}

function isStreamableBody(body) {
  return Boolean(body && (typeof body.getReader === "function"
    || (body.body && typeof body.body.getReader === "function")));
}

/**
 * Streamed verification pass over an R2 object body: exact size, magic-byte
 * signature (checked as soon as 12 header bytes arrive) and PDF page limit
 * (incremental counter), discarding every chunk. Throws ChatMediaError with
 * the same codes the buffered path produces. Retained memory: <=8 KiB header.
 */
async function validateStoredStream(body, { headSize, mimeType, maxPdfPages, signal }) {
  const reader = streamReaderOf(body);
  if (!reader) {
    throw new ChatMediaError("stored_file_unavailable", 502, "Could not load the attached file. Please retry.");
  }
  const isPdf = mimeType === "application/pdf";
  if (isPdf && maxPdfPages !== null && maxPdfPages !== undefined && maxPdfPages <= 0) {
    try { await reader.cancel(); } catch { /* already closed */ }
    throw new ChatMediaError("paid_plan_required", 403, "PDF uploads require a paid plan.");
  }
  const counter = isPdf ? createPdfPageCounter() : null;
  const header = new Uint8Array(8192);
  let headerLen = 0;
  let headerChecked = false;
  let total = 0;
  let finished = false;
  try {
    for (;;) {
      throwIfAborted(signal);
      let step;
      try {
        step = await reader.read();
      } catch (err) {
        if (isAbortError(err, signal)) throw new ChatMediaError("request_aborted", 499, "Request was cancelled.");
        throw new ChatMediaError("stored_file_unavailable", 502, "Could not load the attached file. Please retry.");
      }
      if (step.done) { finished = true; break; }
      const chunk = step.value instanceof Uint8Array ? step.value : new Uint8Array(step.value || []);
      total += chunk.byteLength;
      if (total > headSize) {
        try { await reader.cancel(); } catch { /* already closed */ }
        throw new ChatMediaError("stored_file_size_mismatch", 400, "Attached file size could not be verified.");
      }
      if (headerLen < header.length) {
        const take = Math.min(header.length - headerLen, chunk.byteLength);
        header.set(chunk.subarray(0, take), headerLen);
        headerLen += take;
      }
      if (!headerChecked && headerLen >= 12) {
        headerChecked = true;
        if (!hasValidMagicBytes(mimeType, header.subarray(0, headerLen))) {
          try { await reader.cancel(); } catch { /* already closed */ }
          throw new ChatMediaError("invalid_file_signature", 400,
            "File content does not match the declared file type.");
        }
      }
      if (counter) {
        counter.push(chunk);
        if (maxPdfPages !== null && maxPdfPages !== undefined && counter.count > maxPdfPages) {
          try { await reader.cancel(); } catch { /* already closed */ }
          throw new ChatMediaError("pdf_page_limit_exceeded", 400,
            "PDF exceeds the page limit for your plan.");
        }
      }
    }
  } finally {
    if (!finished) { try { await reader.cancel(); } catch { /* already closed */ } }
    try { reader.releaseLock(); } catch { /* lock already released */ }
  }
  if (total === 0) {
    throw new ChatMediaError("empty_file", 400, "File content cannot be empty.");
  }
  if (total !== headSize) {
    throw new ChatMediaError("stored_file_size_mismatch", 400, "Attached file size could not be verified.");
  }
  if (!headerChecked && !hasValidMagicBytes(mimeType, header.subarray(0, headerLen))) {
    throw new ChatMediaError("invalid_file_signature", 400,
      "File content does not match the declared file type.");
  }
  const pages = counter ? counter.finish() : null;
  if (counter && maxPdfPages !== null && maxPdfPages !== undefined && pages > maxPdfPages) {
    throw new ChatMediaError("pdf_page_limit_exceeded", 400,
      "PDF exceeds the page limit for your plan.");
  }
  return { pages, sizeBytes: total };
}

/**
 * Coalesce a stream reader into exactly `chunkBytes` upload chunks (final
 * chunk may be short), verifying the exact expected total. A short or
 * over-long stream throws before the final chunk is yielded, so the caller
 * never finalizes a truncated/oversized provider upload. Retained memory:
 * one chunk buffer plus the reader's current chunk.
 */
async function* coalesceStreamChunks(body, { chunkBytes, expectedSize, signal, onChunk }) {
  const reader = streamReaderOf(body);
  if (!reader) {
    throw new ChatMediaError("stored_file_unavailable", 502, "Could not load the attached file. Please retry.");
  }
  let buffer = new Uint8Array(chunkBytes);
  let filled = 0;
  let total = 0;
  let finished = false;
  try {
    for (;;) {
      throwIfAborted(signal);
      let step;
      try {
        step = await reader.read();
      } catch (err) {
        if (isAbortError(err, signal)) throw new ChatMediaError("request_aborted", 499, "Request was cancelled.");
        throw new ChatMediaError("stored_file_unavailable", 502, "Could not load the attached file. Please retry.");
      }
      if (step.done) { finished = true; break; }
      let chunk = step.value instanceof Uint8Array ? step.value : new Uint8Array(step.value || []);
      total += chunk.byteLength;
      if (total > expectedSize) {
        try { await reader.cancel(); } catch { /* already closed */ }
        throw new ChatMediaError("stored_file_size_mismatch", 400, "Attached file size could not be verified.");
      }
      while (chunk.byteLength > 0) {
        const take = Math.min(chunkBytes - filled, chunk.byteLength);
        buffer.set(chunk.subarray(0, take), filled);
        filled += take;
        chunk = chunk.subarray(take);
        if (filled === chunkBytes) {
          const ready = buffer;
          buffer = new Uint8Array(chunkBytes);
          filled = 0;
          if (onChunk) onChunk(ready);
          yield ready;
        }
      }
    }
  } finally {
    if (!finished) { try { await reader.cancel(); } catch { /* already closed */ } }
    try { reader.releaseLock(); } catch { /* lock already released */ }
  }
  if (total !== expectedSize) {
    throw new ChatMediaError("stored_file_size_mismatch", 400, "Attached file size could not be verified.");
  }
  if (filled > 0) {
    const ready = buffer.subarray(0, filled);
    if (onChunk) onChunk(ready);
    yield ready;
  }
}

async function uploadToGeminiFiles({ fetchFn, apiKey, signal, bytes, streamBody, sizeBytes, mimeType, fileId, ctx }) {
  const totalBytes = bytes ? bytes.byteLength : sizeBytes;
  throwIfAborted(signal);
  let startRes;
  try {
    startRes = await fetchWithDeadline(fetchFn, GEMINI_UPLOAD_URL, {
      method: "POST",
      headers: {
        "x-goog-api-key": apiKey,
        "Content-Type": "application/json",
        "X-Goog-Upload-Protocol": "resumable",
        "X-Goog-Upload-Command": "start",
        "X-Goog-Upload-Header-Content-Length": String(totalBytes),
        "X-Goog-Upload-Header-Content-Type": mimeType
      },
      // Generic display name: never send the user's original file name.
      body: JSON.stringify({ file: { display_name: `jevexa-${fileId}` } })
    }, mediaTimeout(ctx, "startMs"), signal);
  } catch (err) {
    if (err instanceof ChatMediaError) throw err;
    if (isAbortError(err, signal)) throw new ChatMediaError("request_aborted", 499, "Request was cancelled.");
    throw new ChatMediaError("provider_upload_failed", 502, "Could not prepare the attached file. Please retry.");
  }
  if (!startRes || startRes.ok === false) {
    throw new ChatMediaError("provider_upload_failed", 502, "Could not prepare the attached file. Please retry.");
  }
  const uploadUrl = startRes.headers?.get?.("x-goog-upload-url")
    || startRes.headers?.get?.("X-Goog-Upload-URL") || "";
  let uploadTarget;
  try {
    uploadTarget = new URL(uploadUrl);
  } catch {
    throw new ChatMediaError("provider_upload_failed", 502, "Could not prepare the attached file. Please retry.");
  }
  if (uploadTarget.protocol !== "https:") {
    throw new ChatMediaError("provider_upload_failed", 502, "Could not prepare the attached file. Please retry.");
  }

  const sendChunk = async (chunk, offset, isFinal) => {
    throwIfAborted(signal);
    let res;
    try {
      res = await fetchWithDeadline(fetchFn, uploadUrl, {
        method: "POST",
        headers: {
          "Content-Length": String(chunk.byteLength),
          "X-Goog-Upload-Offset": String(offset),
          "X-Goog-Upload-Command": isFinal ? "upload, finalize" : "upload"
        },
        body: chunk
      }, mediaTimeout(ctx, "uploadMs"), signal);
    } catch (err) {
      if (isAbortError(err, signal)) throw new ChatMediaError("request_aborted", 499, "Request was cancelled.");
      throw new ChatMediaError("provider_upload_failed", 502, "Could not prepare the attached file. Please retry.");
    }
    if (!res || res.ok === false) {
      throw new ChatMediaError("provider_upload_failed", 502, "Could not prepare the attached file. Please retry.");
    }
    return res;
  };

  let finalRes;
  if (bytes) {
    finalRes = await sendChunk(bytes, 0, true);
  } else {
    // Streamed path: re-verify header/PDF pages on the bytes actually sent
    // (defense against the object changing between the two R2 reads). The
    // tap runs before a chunk is sent, so a violation aborts before that
    // chunk — and always before finalize, so no provider file is created.
    const isPdf = mimeType === "application/pdf";
    const counter = isPdf ? createPdfPageCounter() : null;
    let headerChecked = false;
    const onChunk = (chunk) => {
      if (!headerChecked) {
        headerChecked = true;
        if (!hasValidMagicBytes(mimeType, chunk.subarray(0, Math.min(8192, chunk.byteLength)))) {
          throw new ChatMediaError("invalid_file_signature", 400,
            "File content does not match the declared file type.");
        }
      }
      if (counter) {
        counter.push(chunk);
        const pageLimit = ctx.maxPdfPages;
        if (Number.isFinite(pageLimit) && counter.count > pageLimit) {
          throw new ChatMediaError("pdf_page_limit_exceeded", 400,
            "PDF exceeds the page limit for your plan.");
        }
      }
    };
    const iterator = coalesceStreamChunks(streamBody, {
      chunkBytes: resolveChunkBytes(ctx.chunkBytes),
      expectedSize: totalBytes,
      signal,
      onChunk
    })[Symbol.asyncIterator]();
    let offset = 0;
    let current = await iterator.next();
    if (current.done) {
      throw new ChatMediaError("stored_file_size_mismatch", 400, "Attached file size could not be verified.");
    }
    for (;;) {
      // Lookahead: only the chunk after which the stream ends is final.
      const next = await iterator.next();
      const isFinal = next.done === true;
      if (isFinal && counter) {
        const pageLimit = ctx.maxPdfPages;
        if (Number.isFinite(pageLimit) && counter.finish() > pageLimit) {
          throw new ChatMediaError("pdf_page_limit_exceeded", 400,
            "PDF exceeds the page limit for your plan.");
        }
      }
      const res = await sendChunk(current.value, offset, isFinal);
      offset += current.value.byteLength;
      if (isFinal) { finalRes = res; break; }
      current = next;
    }
    if (offset !== totalBytes) {
      throw new ChatMediaError("stored_file_size_mismatch", 400, "Attached file size could not be verified.");
    }
  }
  const payload = await finalRes.json().catch(() => null);
  let file = payload?.file;
  const providerName = typeof file?.name === "string" ? file.name : "";
  if (!/^files\/[A-Za-z0-9_-]+$/.test(providerName)) {
    throw new ChatMediaError("provider_upload_failed", 502, "Could not prepare the attached file. Please retry.");
  }
  // From here the provider file exists; caller registers it for cleanup even
  // if polling/validation below fails.
  try {
    const pollAttempts = Number.isSafeInteger(ctx.pollAttempts) && ctx.pollAttempts >= 0
      ? ctx.pollAttempts : 10;
    const pollDelayMs = Number.isFinite(ctx.pollDelayMs) && ctx.pollDelayMs >= 0
      ? ctx.pollDelayMs : 1000;
    const sleep = typeof ctx.sleep === "function"
      ? ctx.sleep : (ms) => new Promise(resolve => setTimeout(resolve, ms));
    let attempts = 0;
    while (file?.state === "PROCESSING" && attempts < pollAttempts) {
      throwIfAborted(signal);
      await sleep(pollDelayMs);
      throwIfAborted(signal);
      attempts++;
      let pollRes;
      try {
        pollRes = await fetchWithDeadline(fetchFn, `${GEMINI_FILES_BASE}/${providerName}`, {
          method: "GET",
          headers: { "x-goog-api-key": apiKey }
        }, mediaTimeout(ctx, "pollMs"), signal);
      } catch (err) {
        if (err instanceof ChatMediaError) throw err;
        if (isAbortError(err, signal)) throw new ChatMediaError("request_aborted", 499, "Request was cancelled.");
        throw new ChatMediaError("provider_upload_failed", 502, "Could not prepare the attached file. Please retry.");
      }
      if (!pollRes || pollRes.ok === false) {
        throw new ChatMediaError("provider_upload_failed", 502, "Could not prepare the attached file. Please retry.");
      }
      file = await pollRes.json().catch(() => null);
    }
    if (file?.state && file.state !== "ACTIVE") {
      throw new ChatMediaError("provider_upload_failed", 502, "Could not prepare the attached file. Please retry.");
    }
    const fileUri = typeof file?.uri === "string" ? file.uri : "";
    let parsedUri;
    try { parsedUri = new URL(fileUri); } catch { parsedUri = null; }
    if (!parsedUri || parsedUri.protocol !== "https:") {
      throw new ChatMediaError("provider_upload_failed", 502, "Could not prepare the attached file. Please retry.");
    }
    const providerMime = normalizeChatMime(file?.mimeType || "");
    if (providerMime && providerMime !== mimeType) {
      throw new ChatMediaError("provider_upload_failed", 502, "Could not prepare the attached file. Please retry.");
    }
    return { providerName, fileUri, mimeType };
  } catch (err) {
    err.providerName = providerName;
    throw err;
  }
}

/**
 * Prepare stored attachments and run generation with them.
 *
 * @param attachments  Array of stored-file references (see
 *                     `validateStoredReference`). Empty array simply calls
 *                     `generate([], info)`.
 * @param bucket       R2 bucket (`env.FILES_BUCKET`) with head/get; mocks may
 *                     provide `{ head, get, put, delete }`.
 * @param apiKey       Gemini API key (header only, never logged/URL-embedded).
 * @param signal       AbortSignal propagated to R2/provider calls and to
 *                     `generate` via its second argument. Cleanup deletes
 *                     intentionally do not reuse an aborted signal.
 * @param generate     `async (parts, { signal, attachments }) => result`.
 *                     `parts` are Gemini `fileData` parts in attachment
 *                     order; `attachments` is safe metadata only
 *                     (`{ fileId, mimeType, sizeBytes }`, no keys/URIs).
 *                     Its return value is returned; its errors propagate
 *                     unchanged after cleanup.
 * @param ctx          `{ userId, requestId, plan, fetch, limits,
 *                        pollAttempts, pollDelayMs, sleep, onCleanupError }`.
 *                     `userId`, `requestId` and `plan` are required when
 *                     attachments are present. `fetch` is injectable for tests. `chunkBytes` overrides the 8 MiB
 *                     upload chunk (rounded up to 256 KiB granularity);
 *                     `streaming:false` forces the buffered fallback.
 * @throws ChatMediaError on any attachment/provider failure (`generate` is
 *         not called, so no text-only fallback and no chargeable answer).
 */
export async function withChatMedia(attachments, bucket, apiKey, signal, generate, ctx = {}) {
  const context = ctx && typeof ctx === "object" ? ctx : {};
  if (typeof generate !== "function") {
    throw new ChatMediaError("invalid_generate_callback", 500, "AI generation is not configured.");
  }
  const refs = attachments === undefined || attachments === null ? [] : attachments;
  if (!Array.isArray(refs)) {
    throw new ChatMediaError("invalid_file_reference", 400, "One of the attached file references is invalid.");
  }
  throwIfAborted(signal);
  if (refs.length === 0) {
    return generate([], { signal, attachments: [] });
  }

  const { userId, requestId, plan } = context;
  const limits = resolveLimits(plan, context.limits);
  if (!bucket || typeof bucket.head !== "function" || typeof bucket.get !== "function") {
    throw new ChatMediaError("storage_not_configured", 503, "File storage is not configured.");
  }
  if (typeof apiKey !== "string" || !apiKey.trim()) {
    throw new ChatMediaError("provider_not_configured", 503, "AI file processing is not configured.");
  }
  if (typeof requestId !== "string" || !requestId.trim()) {
    throw new ChatMediaError("request_binding_mismatch", 403, "Attached file does not belong to this request.");
  }
  if (refs.length > limits.maxFiles) {
    throw new ChatMediaError("file_limit_exceeded", 400,
      "Too many files attached for your plan. Remove some files or upgrade your plan.");
  }
  const fetchFn = typeof context.fetch === "function" ? context.fetch : globalThis.fetch;
  if (typeof fetchFn !== "function") {
    throw new ChatMediaError("provider_not_configured", 503, "AI file processing is not configured.");
  }

  const providerFiles = [];
  try {
    const seenKeys = new Set();
    const seenIds = new Set();
    const references = [];
    for (const ref of refs) {
      const validated = validateStoredReference(ref, { userId, requestId, plan, limits: context.limits });
      if (!validated.ok) throw new ChatMediaError(validated.code, validated.status, validated.error);
      const reference = validated.reference;
      if (seenKeys.has(reference.objectKey) || seenIds.has(reference.fileId)) {
        throw new ChatMediaError("duplicate_file_reference", 400,
          "The same file was attached more than once.");
      }
      seenKeys.add(reference.objectKey);
      seenIds.add(reference.fileId);
      references.push(reference);
    }

    // Phase 1: verify every reference against R2 metadata and the batch
    // limit before uploading anything to the provider, so a bad later
    // attachment never wastes a provider upload.
    const verified = [];
    let batchBytes = 0;
    for (const reference of references) {
      throwIfAborted(signal);
      let head;
      try {
        head = await bucket.head(reference.objectKey);
      } catch (err) {
        if (isAbortError(err, signal)) throw new ChatMediaError("request_aborted", 499, "Request was cancelled.");
        throw new ChatMediaError("stored_file_unavailable", 502, "Could not load the attached file. Please retry.");
      }
      if (!head) {
        throw new ChatMediaError("stored_file_not_found", 404, "Attached file was not found. Please attach it again.");
      }
      const headSize = Number(head.size);
      if (!Number.isSafeInteger(headSize) || headSize <= 0) {
        throw new ChatMediaError("stored_file_size_mismatch", 400, "Attached file size could not be verified.");
      }
      const meta = head.customMetadata && typeof head.customMetadata === "object"
        ? head.customMetadata : {};
      // Ownership + request binding are authoritative in upload-time metadata.
      if (meta.userId !== undefined && meta.userId !== "" && meta.userId !== String(userId).trim()) {
        throw new ChatMediaError("forbidden_file_owner", 403, "Access denied for the requested file.");
      }
      if (meta.fileId !== undefined && meta.fileId !== "" && meta.fileId !== reference.fileId) {
        throw new ChatMediaError("invalid_file_reference", 400, "One of the attached file references is invalid.");
      }
      if (typeof meta.requestId !== "string" || meta.requestId !== requestId.trim()) {
        throw new ChatMediaError("request_binding_mismatch", 403,
          "Attached file does not belong to this request. Please attach it again.");
      }
      // Stored chat media is bound to one message request; a reference
      // replayed long after upload must not be reusable indefinitely.
      const createdMs = Date.parse(meta.createdAt || "");
      const nowMs = Number.isFinite(context.now) ? context.now : Date.now();
      // Fail closed: missing/garbage timestamps and future-dated objects
      // (beyond small clock skew) must not bypass the 24h expiry.
      if (!Number.isFinite(createdMs) || createdMs - nowMs > 5 * 60 * 1000
          || nowMs - createdMs > 24 * 60 * 60 * 1000) {
        throw new ChatMediaError("stored_file_expired", 410,
          "Attached file has expired. Please attach it again.");
      }
      const metaMime = normalizeChatMime(meta.mimeType || head.httpMetadata?.contentType || "");
      if (metaMime && metaMime !== reference.mimeType) {
        throw new ChatMediaError("unsupported_stored_media", 415, "Only stored images and PDFs can be attached to chat.");
      }
      const metaSize = meta.sizeBytes === undefined || meta.sizeBytes === ""
        ? null : Number(meta.sizeBytes);
      if ((metaSize !== null && metaSize !== headSize)
          || (reference.sizeBytes !== null && reference.sizeBytes !== headSize)) {
        throw new ChatMediaError("stored_file_size_mismatch", 400, "Attached file size could not be verified.");
      }
      if (headSize > limits.maxFileBytes) {
        throw new ChatMediaError("file_size_exceeded", 413,
          "Attached file exceeds the size limit for your plan.");
      }
      if (reference.mimeType === "application/pdf" && headSize > limits.pdfProcessingBytes) {
        throw new ChatMediaError("pdf_processing_limit_exceeded", 413,
          "PDF processing is currently limited to 50 MB per document.");
      }
      batchBytes += headSize;
      if (batchBytes > limits.batchBytes) {
        throw new ChatMediaError("batch_size_exceeded", 413,
          "Attached files exceed the total size limit for your plan.");
      }
      const metaPages = meta.pageCount ?? meta.pages;
      if (reference.mimeType === "application/pdf"
          && metaPages !== undefined && metaPages !== ""
          && Number.isFinite(Number(metaPages)) && Number(metaPages) > limits.maxPdfPages) {
        throw new ChatMediaError("pdf_page_limit_exceeded", 400,
          "PDF exceeds the page limit for your plan.");
      }

      verified.push({ reference, headSize });
    }

    // Phase 2: read, signature/page-check and transfer each file in order.
    const parts = [];
    const preparedMeta = [];
    for (const { reference, headSize } of verified) {
      throwIfAborted(signal);
      let object;
      try {
        object = await bucket.get(reference.objectKey);
      } catch (err) {
        if (isAbortError(err, signal)) throw new ChatMediaError("request_aborted", 499, "Request was cancelled.");
        throw new ChatMediaError("stored_file_unavailable", 502, "Could not load the attached file. Please retry.");
      }
      if (!object) {
        throw new ChatMediaError("stored_file_not_found", 404, "Attached file was not found. Please attach it again.");
      }
      if (Number.isFinite(Number(object.size)) && Number(object.size) !== headSize) {
        throw new ChatMediaError("stored_file_size_mismatch", 400, "Attached file size could not be verified.");
      }
      const body = object.body !== undefined ? object.body
        : (object.bytes !== undefined ? object.bytes : object);
      throwIfAborted(signal);
      let uploaded;
      try {
        if (isStreamableBody(body) && context.streaming !== false) {
          // Streamed path (real R2): validate pass discards chunks, then a
          // second read uploads in bounded chunks. No whole-file buffer.
          await validateStoredStream(body, {
            headSize,
            mimeType: reference.mimeType,
            maxPdfPages: reference.mimeType === "application/pdf" ? limits.maxPdfPages : null,
            signal
          });
          throwIfAborted(signal);
          let uploadObject;
          try {
            uploadObject = await bucket.get(reference.objectKey);
          } catch (err) {
            if (isAbortError(err, signal)) throw new ChatMediaError("request_aborted", 499, "Request was cancelled.");
            throw new ChatMediaError("stored_file_unavailable", 502, "Could not load the attached file. Please retry.");
          }
          if (!uploadObject) {
            throw new ChatMediaError("stored_file_not_found", 404, "Attached file was not found. Please attach it again.");
          }
          if (Number.isFinite(Number(uploadObject.size)) && Number(uploadObject.size) !== headSize) {
            throw new ChatMediaError("stored_file_size_mismatch", 400, "Attached file size could not be verified.");
          }
          const etagOf = (o) => (typeof o?.etag === "string" && o.etag) || (typeof o?.httpEtag === "string" && o.httpEtag) || "";
          if (etagOf(object) && etagOf(uploadObject) && etagOf(object) !== etagOf(uploadObject)) {
            throw new ChatMediaError("stored_file_size_mismatch", 400, "Attached file size could not be verified.");
          }
          const uploadBody = uploadObject.body !== undefined ? uploadObject.body
            : (uploadObject.bytes !== undefined ? uploadObject.bytes : uploadObject);
          if (!isStreamableBody(uploadBody)) {
            throw new ChatMediaError("stored_file_unavailable", 502, "Could not load the attached file. Please retry.");
          }
          uploaded = await uploadToGeminiFiles({
            fetchFn,
            apiKey: apiKey.trim(),
            signal,
            streamBody: uploadBody,
            sizeBytes: headSize,
            mimeType: reference.mimeType,
            fileId: reference.fileId,
            ctx: {
              ...context,
              maxPdfPages: reference.mimeType === "application/pdf" ? limits.maxPdfPages : undefined
            }
          });
        } else {
          // Buffered fallback: non-stream bodies (mocks / in-memory objects).
          const checked = await checkedUpload(
            body,
            { declaredSize: headSize, maxBytes: limits.maxFileBytes, mimeType: reference.mimeType },
            (header) => hasValidMagicBytes(reference.mimeType, header),
            reference.mimeType === "application/pdf" ? limits.maxPdfPages : null
          );
          if (!checked.ok) {
            // Preserve specific codes (size/page) but keep messages generic.
            throw new ChatMediaError(
              checked.code === "size_mismatch" ? "stored_file_size_mismatch" : checked.code,
              checked.status,
              checked.error
            );
          }
          throwIfAborted(signal);
          uploaded = await uploadToGeminiFiles({
            fetchFn,
            apiKey: apiKey.trim(),
            signal,
            bytes: checked.bytes,
            mimeType: reference.mimeType,
            fileId: reference.fileId,
            ctx: context
          });
        }
      } catch (err) {
        if (err?.providerName) providerFiles.push(err.providerName);
        throw err;
      }
      providerFiles.push(uploaded.providerName);
      parts.push({ fileData: { mimeType: uploaded.mimeType, fileUri: uploaded.fileUri } });
      preparedMeta.push({
        fileId: reference.fileId,
        mimeType: reference.mimeType,
        sizeBytes: headSize
      });
    }

    throwIfAborted(signal);
    return await generate(parts, { signal, attachments: preparedMeta });
  } finally {
    // Delete temporary provider files on success, provider failure, generate
    // failure and abort alike. Sequential deletes keep this bounded by the
    // plan file count; failures are reported via callback, never thrown.
    for (const providerName of providerFiles) {
      await deleteProviderFile(fetchFn, apiKey.trim(), providerName, context.onCleanupError, context);
    }
  }
}
