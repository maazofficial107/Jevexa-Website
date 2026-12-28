/**
 * JEVEXA Cloudflare R2 File Storage Module (`env.FILES_BUCKET`)
 *
 * Security & Storage Model:
 * - Auth, users, profiles, credits, and billing remain in Supabase.
 * - Binary objects (OCR files, PDFs, images, and exports) are stored in
 *   Cloudflare R2 (`env.FILES_BUCKET`) under strict per-user key prefixes:
 *     `users/<userId>/<category>/<fileId>.<ext>`
 * - Only object keys and lightweight metadata are stored in Supabase
 *   (`public.user_files`); never store file bytes or base64 blobs in DB.
 * - Strict MIME allowlist, magic-byte signature verification, per-file size
 *   limits, and soft quota checks (returning 403/429) run BEFORE `put()`.
 * - POST /api/files/chat is the storage-backed chat attachment transport
 *   (P2-04): raw image/PDF bytes (no base64-in-JSON), plan limits and PDF
 *   page checks via chat-media.mjs, stored with mandatory
 *   metadata { sourceTool: "ai_chat", requestId } so the chat request can
 *   reference the file by { objectKey, fileId, requestId, sizeBytes,
 *   mimeType, name } and withChatMedia can verify request binding.
 */
import {
  checkedUpload as defaultCheckedUpload,
  chatBatchBytes as defaultChatBatchBytes,
  planFileLimit as defaultPlanFileLimit,
  planFileCount as defaultPlanFileCount,
  planMediaLimits as defaultPlanMediaLimits
} from "./chat-media.mjs";

export const FILE_CATEGORIES = Object.freeze(new Set([
  "ocr",
  "pdf",
  "image",
  "export"
]));

export const ALLOWED_FILE_MIMES = Object.freeze({
  "application/pdf": Object.freeze({ ext: "pdf", binary: true, defaultCategory: "pdf", inlineSafe: false }),
  "image/jpeg": Object.freeze({ ext: "jpg", binary: true, defaultCategory: "image", inlineSafe: true }),
  "image/png": Object.freeze({ ext: "png", binary: true, defaultCategory: "image", inlineSafe: true }),
  "image/webp": Object.freeze({ ext: "webp", binary: true, defaultCategory: "image", inlineSafe: true }),
  "image/gif": Object.freeze({ ext: "gif", binary: true, defaultCategory: "image", inlineSafe: true }),
  "text/csv": Object.freeze({ ext: "csv", binary: false, defaultCategory: "export", inlineSafe: false }),
  "application/json": Object.freeze({ ext: "json", binary: false, defaultCategory: "export", inlineSafe: false }),
  "text/plain": Object.freeze({ ext: "txt", binary: false, defaultCategory: "export", inlineSafe: false }),
  "text/markdown": Object.freeze({ ext: "md", binary: false, defaultCategory: "export", inlineSafe: false })
});

const CATEGORY_ALLOWED_MIMES = Object.freeze({
  ocr: new Set(["application/pdf", "image/jpeg", "image/png", "image/webp", "image/gif", "text/plain"]),
  pdf: new Set(["application/pdf"]),
  image: new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]),
  export: new Set(["text/csv", "application/json", "text/plain", "text/markdown", "application/pdf"])
});

export const FILE_STORAGE_QUOTAS = Object.freeze({
  free: Object.freeze({
    maxFileBytes: 5 * 1024 * 1024,
    maxTotalBytes: 25 * 1024 * 1024,
    maxFiles: 50,
    maxUploadsPerDay: 20
  }),
  lite: Object.freeze({
    maxFileBytes: 10 * 1024 * 1024,
    maxTotalBytes: 100 * 1024 * 1024,
    maxFiles: 250,
    maxUploadsPerDay: 100
  }),
  starter: Object.freeze({
    maxFileBytes: 10 * 1024 * 1024,
    maxTotalBytes: 100 * 1024 * 1024,
    maxFiles: 250,
    maxUploadsPerDay: 100
  }),
  pro: Object.freeze({
    maxFileBytes: 25 * 1024 * 1024,
    maxTotalBytes: 500 * 1024 * 1024,
    maxFiles: 1000,
    maxUploadsPerDay: 300
  }),
  max: Object.freeze({
    maxFileBytes: 50 * 1024 * 1024,
    maxTotalBytes: 2048 * 1024 * 1024,
    maxFiles: 3000,
    maxUploadsPerDay: 1000
  }),
  business: Object.freeze({
    maxFileBytes: 50 * 1024 * 1024,
    maxTotalBytes: 2048 * 1024 * 1024,
    maxFiles: 3000,
    maxUploadsPerDay: 1000
  }),
  ultra: Object.freeze({
    maxFileBytes: 100 * 1024 * 1024,
    maxTotalBytes: 5120 * 1024 * 1024,
    maxFiles: 10000,
    maxUploadsPerDay: 3000
  })
});

const SAFE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OBJECT_KEY_PATTERN = /^users\/([A-Za-z0-9_-]{1,128})\/(ocr|pdf|image|export)\/([A-Za-z0-9_-]{1,128})\.([a-z0-9]{1,10})$/;
const MAX_METADATA_JSON_BYTES = 4096;
const MAX_LIST_FALLBACK_PAGES = 10;

export function getQuotaForTier(tier = "free") {
  const clean = String(tier || "free").trim().toLowerCase();
  return FILE_STORAGE_QUOTAS[clean] || FILE_STORAGE_QUOTAS.free;
}

export function normalizeMimeType(raw = "") {
  const base = String(raw || "").split(";")[0].trim().toLowerCase();
  if (base === "image/jpg") return "image/jpeg";
  if (base === "text/x-markdown" || base === "application/x-markdown") return "text/markdown";
  if (base === "application/csv") return "text/csv";
  return base;
}

export function inferMimeFromFilename(filename = "") {
  const lower = String(filename || "").trim().toLowerCase();
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".csv")) return "text/csv";
  if (lower.endsWith(".json")) return "application/json";
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "text/markdown";
  if (lower.endsWith(".txt")) return "text/plain";
  return "";
}

export function sanitizeFileName(rawName = "", fallback = "file") {
  const base = String(rawName || "")
    .replace(/^.*[\\/]/, "")
    .replace(/[\u0000-\u001f\u007f"<>:|?*]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const safe = base.slice(0, 180) || fallback;
  return safe === "." || safe === ".." ? fallback : safe;
}

export function sanitizeUserPrefixSegment(userId) {
  const clean = String(userId || "").trim();
  if (!SAFE_ID_PATTERN.test(clean)) return "";
  return clean;
}

export function getUserKeyPrefix(userId, category = "") {
  const safeUser = sanitizeUserPrefixSegment(userId);
  if (!safeUser) throw new Error("Invalid user ID for storage key prefix.");
  if (category) {
    if (!FILE_CATEGORIES.has(category)) throw new Error("Invalid file category.");
    return `users/${safeUser}/${category}/`;
  }
  return `users/${safeUser}/`;
}

export function buildUserObjectKey(userId, category, fileId, mimeType) {
  const safeUser = sanitizeUserPrefixSegment(userId);
  if (!safeUser) throw new Error("Invalid user ID for storage key.");
  if (!FILE_CATEGORIES.has(category)) throw new Error("Invalid file category.");
  const safeFileId = String(fileId || "").trim();
  if (!SAFE_ID_PATTERN.test(safeFileId)) throw new Error("Invalid file ID for storage key.");
  const info = ALLOWED_FILE_MIMES[normalizeMimeType(mimeType)];
  if (!info) throw new Error("Unsupported MIME type for storage key.");
  return `users/${safeUser}/${category}/${safeFileId}.${info.ext}`;
}

export function parseUserObjectKey(objectKey) {
  if (typeof objectKey !== "string" || !objectKey || objectKey.includes("..") || objectKey.includes("\\")) {
    return null;
  }
  const match = objectKey.match(OBJECT_KEY_PATTERN);
  if (!match) return null;
  return {
    userId: match[1],
    category: match[2],
    fileId: match[3],
    ext: match[4]
  };
}

export function isValidUserObjectKey(userId, objectKey) {
  const safeUser = sanitizeUserPrefixSegment(userId);
  if (!safeUser) return false;
  const parsed = parseUserObjectKey(objectKey);
  return Boolean(parsed && parsed.userId === safeUser);
}

export function sanitizeObjectKeyRef(userId, rawKey) {
  if (typeof rawKey !== "string") return "";
  const trimmed = rawKey.trim();
  return isValidUserObjectKey(userId, trimmed) ? trimmed : "";
}

export function hasValidMagicBytes(mimeType, bytes) {
  const mime = normalizeMimeType(mimeType);
  if (!(bytes instanceof Uint8Array)) return false;
  if (bytes.length === 0) return false;
  if (mime === "application/pdf") {
    return bytes.length >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d; // %PDF-
  }
  if (mime === "image/png") {
    return bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
      && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a;
  }
  if (mime === "image/jpeg") {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (mime === "image/gif") {
    return bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46
      && bytes[3] === 0x38 && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61;
  }
  if (mime === "image/webp") {
    return bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
      && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
  }
  // Text formats (CSV, JSON, TXT, Markdown): reject obvious NUL binary bytes
  const sampleLen = Math.min(bytes.length, 512);
  for (let i = 0; i < sampleLen; i++) {
    if (bytes[i] === 0x00) return false;
  }
  return true;
}

export function decodeBase64ToBytes(base64Input) {
  const clean = String(base64Input || "").replace(/\s+/g, "");
  if (!clean || !/^[A-Za-z0-9+/]*={0,2}$/.test(clean) || clean.length % 4 !== 0) {
    return null;
  }
  try {
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

export function parseDataUrlOrBase64(rawData, fallbackMime = "") {
  const trimmed = String(rawData || "").trim();
  if (!trimmed) return { error: "File data is empty." };
  const dataUrlMatch = trimmed.match(/^data:([^;,]+);base64,([A-Za-z0-9+/=\s]+)$/i);
  if (dataUrlMatch) {
    const mimeType = normalizeMimeType(dataUrlMatch[1]);
    const bytes = decodeBase64ToBytes(dataUrlMatch[2]);
    if (!bytes) return { error: "Invalid base64 file encoding." };
    return { mimeType, bytes };
  }
  const bytes = decodeBase64ToBytes(trimmed);
  if (!bytes) return { error: "Invalid base64 file encoding." };
  return { mimeType: normalizeMimeType(fallbackMime), bytes };
}

function sanitizeMetadata(rawMetadata) {
  if (!rawMetadata || typeof rawMetadata !== "object" || Array.isArray(rawMetadata)) return {};
  const clean = {};
  for (const [k, v] of Object.entries(rawMetadata)) {
    const key = String(k).trim().slice(0, 64);
    if (!key || !/^[a-zA-Z0-9_-]+$/.test(key)) continue;
    if (key === "data" || key === "fileData" || key === "base64" || key === "content") continue;
    if (typeof v === "string") clean[key] = v.slice(0, 500);
    else if (typeof v === "number" && Number.isFinite(v)) clean[key] = v;
    else if (typeof v === "boolean") clean[key] = v;
    else if (v === null) clean[key] = null;
  }
  const encoded = JSON.stringify(clean);
  if (encoded.length > MAX_METADATA_JSON_BYTES) return {};
  return clean;
}

function isMissingTableResponse(res, bodyText = "") {
  if (res?.status === 404) return true;
  if (bodyText && /PGRST205|relation\s+"?public\.user_files"?\s+does not exist|Could not find the table/i.test(bodyText)) {
    return true;
  }
  return false;
}

function utcDayStartIso(now = Date.now()) {
  const d = new Date(now);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())).toISOString();
}

function formatFileRecord({ id, objectKey, category, fileName, mimeType, sizeBytes, metadata, createdAt }) {
  return {
    id,
    objectKey,
    category,
    fileName,
    mimeType,
    sizeBytes,
    metadata: metadata && typeof metadata === "object" ? metadata : {},
    createdAt,
    downloadUrl: `/api/files/${encodeURIComponent(id)}/download`
  };
}

/**
 * Storage usage with bounded, paginated reads. The Supabase query pages at
 * `pageSize` (default/max 1000) rows for at most `maxPages` (default 20, i.e.
 * 20,000 rows — above every plan's maxFiles, so a truncated result already
 * proves the file-count quota is exceeded); the R2 fallback lists at most
 * MAX_LIST_FALLBACK_PAGES x 1000 objects. `truncated:true` means the counts
 * are a lower bound, never silently presented as exact: quota checks fail
 * closed on it (see checkUserStorageQuota).
 */
export async function getUserStorageUsage({ bucket, cfg, sbRequest, userId, now = Date.now(), pageSize = 1000, maxPages = 20 }) {
  const dayStartMs = new Date(utcDayStartIso(now)).getTime();
  const safePageSize = Math.min(Math.max(Math.floor(Number(pageSize)) || 1000, 1), 1000);
  const safeMaxPages = Math.min(Math.max(Math.floor(Number(maxPages)) || 20, 1), 100);

  // Prefer Supabase metadata table when available
  if (cfg && sbRequest) {
    try {
      let totalBytes = 0;
      let uploadsToday = 0;
      let fileCount = 0;
      let truncated = false;
      for (let page = 0; page < safeMaxPages; page++) {
        const offset = page * safePageSize;
        const res = await sbRequest(
          cfg,
          `/rest/v1/user_files?select=size_bytes,created_at&user_id=eq.${encodeURIComponent(userId)}&order=created_at.asc,id.asc&limit=${safePageSize}&offset=${offset}`
        );
        if (!res.ok) {
          const errText = await res.text().catch(() => "");
          if (isMissingTableResponse(res, errText) && page === 0) break;
          return { error: "Could not verify storage quota right now.", status: 503 };
        }
        const rows = await res.json().catch(() => null);
        if (!Array.isArray(rows)) {
          return { error: "Could not verify storage quota right now.", status: 503 };
        }
        for (const row of rows) {
          fileCount++;
          totalBytes += Math.max(0, Number(row?.size_bytes) || 0);
          const ts = row?.created_at ? new Date(row.created_at).getTime() : 0;
          if (ts >= dayStartMs) uploadsToday++;
        }
        if (rows.length < safePageSize) {
          return { fileCount, totalBytes, uploadsToday, source: "supabase", truncated: false };
        }
        if (rows.length > safePageSize) {
          // Server ignored the limit and returned everything it has.
          return { fileCount, totalBytes, uploadsToday, source: "supabase", truncated: false };
        }
        if (page === safeMaxPages - 1) truncated = true;
      }
      if (truncated) {
        return { fileCount, totalBytes, uploadsToday, source: "supabase", truncated: true };
      }
      // Missing-table break on page 0 falls through to the R2 listing.
    } catch {
      return { error: "Could not verify storage quota right now.", status: 503 };
    }
  }

  // Fallback to R2 prefix listing if public.user_files migration is not yet applied
  if (!bucket || typeof bucket.list !== "function") {
    return { fileCount: 0, totalBytes: 0, uploadsToday: 0, source: "none", truncated: false };
  }

  const prefix = getUserKeyPrefix(userId);
  let cursor = undefined;
  let fileCount = 0;
  let totalBytes = 0;
  let uploadsToday = 0;
  let pages = 0;
  try {
    do {
      const page = await bucket.list(cursor ? { prefix, cursor, limit: 1000 } : { prefix, limit: 1000 });
      const objects = Array.isArray(page?.objects) ? page.objects : [];
      for (const obj of objects) {
        fileCount++;
        totalBytes += Math.max(0, Number(obj?.size) || 0);
        const uploadedMs = obj?.uploaded ? new Date(obj.uploaded).getTime() : 0;
        if (uploadedMs >= dayStartMs) uploadsToday++;
      }
      cursor = page?.truncated ? page.cursor : undefined;
      pages++;
    } while (cursor && pages < MAX_LIST_FALLBACK_PAGES);
    return { fileCount, totalBytes, uploadsToday, source: "r2", truncated: Boolean(cursor) };
  } catch {
    return { error: "Could not verify storage quota right now.", status: 503 };
  }
}

export function validateFileUpload({ category, fileName, mimeType, bytes, tier = "free" }) {
  const cleanCategory = String(category || "").trim().toLowerCase();
  const normalizedMime = normalizeMimeType(mimeType) || inferMimeFromFilename(fileName);
  const mimeInfo = ALLOWED_FILE_MIMES[normalizedMime];
  if (!mimeInfo) {
    return {
      ok: false,
      status: 415,
      code: "unsupported_media_type",
      error: "Unsupported file type. Allowed formats: PDF, PNG, JPG, WebP, GIF, CSV, JSON, TXT, and Markdown."
    };
  }
  const resolvedCategory = cleanCategory || mimeInfo.defaultCategory;
  if (!FILE_CATEGORIES.has(resolvedCategory)) {
    return {
      ok: false,
      status: 400,
      code: "invalid_category",
      error: "Invalid file category. Allowed categories: ocr, pdf, image, export."
    };
  }
  if (!CATEGORY_ALLOWED_MIMES[resolvedCategory].has(normalizedMime)) {
    return {
      ok: false,
      status: 415,
      code: "unsupported_media_type",
      error: `MIME type ${normalizedMime} is not allowed for category "${resolvedCategory}".`
    };
  }
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    return {
      ok: false,
      status: 400,
      code: "empty_file",
      error: "File content cannot be empty."
    };
  }
  if (!hasValidMagicBytes(normalizedMime, bytes)) {
    return {
      ok: false,
      status: 400,
      code: "invalid_file_signature",
      error: "File content does not match the declared file type."
    };
  }
  const quota = getQuotaForTier(tier);
  if (bytes.byteLength > quota.maxFileBytes) {
    const maxMb = Math.round((quota.maxFileBytes / (1024 * 1024)) * 10) / 10;
    return {
      ok: false,
      status: 403,
      code: "file_size_quota_exceeded",
      error: `File size exceeds your ${String(tier || "free").toUpperCase()} plan limit of ${maxMb} MB.`,
      quota: { maxFileBytes: quota.maxFileBytes }
    };
  }
  const safeName = sanitizeFileName(fileName, `${resolvedCategory}.${mimeInfo.ext}`);
  return {
    ok: true,
    category: resolvedCategory,
    mimeType: normalizedMime,
    ext: mimeInfo.ext,
    fileName: safeName,
    sizeBytes: bytes.byteLength
  };
}

export async function checkUserStorageQuota({ bucket, cfg, sbRequest, userId, tier = "free", incomingBytes = 0, incomingCount = 1, pageSize, maxPages }) {
  const quota = getQuotaForTier(tier);
  const usage = await getUserStorageUsage({ bucket, cfg, sbRequest, userId, pageSize, maxPages });
  if (usage.error) {
    return {
      allowed: false,
      status: usage.status || 503,
      code: "quota_check_unavailable",
      error: usage.error
    };
  }
  if (usage.uploadsToday + incomingCount > quota.maxUploadsPerDay) {
    return {
      allowed: false,
      status: 429,
      code: "daily_upload_quota_exceeded",
      error: `Daily upload quota exceeded (${quota.maxUploadsPerDay}/day on ${String(tier || "free").toUpperCase()} plan). Please try again tomorrow or upgrade your plan.`,
      quota: { ...quota, ...usage }
    };
  }
  if (usage.fileCount + incomingCount > quota.maxFiles) {
    return {
      allowed: false,
      status: 403,
      code: "storage_file_count_exceeded",
      error: `Storage limit exceeded (${quota.maxFiles} files on ${String(tier || "free").toUpperCase()} plan). Delete unused files or upgrade your plan.`,
      quota: { ...quota, ...usage }
    };
  }
  if (usage.totalBytes + incomingBytes > quota.maxTotalBytes) {
    const maxMb = Math.round(quota.maxTotalBytes / (1024 * 1024));
    return {
      allowed: false,
      status: 403,
      code: "storage_quota_exceeded",
      error: `Storage quota exceeded (${maxMb} MB on ${String(tier || "free").toUpperCase()} plan). Delete unused files or upgrade your plan.`,
      quota: { ...quota, ...usage }
    };
  }
  if (usage.truncated) {
    // Counts are only a lower bound and did not already prove an excess
    // above; exact quota cannot be verified within the bounded read.
    return {
      allowed: false,
      status: 503,
      code: "quota_check_unavailable",
      error: "Could not verify storage quota right now.",
      quota: { ...quota, ...usage }
    };
  }
  return { allowed: true, quota: { ...quota, ...usage } };
}

/**
 * Validates size/MIME/signature + soft quotas strictly BEFORE calling `bucket.put()`,
 * writes the binary to R2 under `users/<userId>/<category>/<fileId>.<ext>`, and
 * saves ONLY the object key + metadata in `public.user_files`.
 */
export async function storeUserFile({
  bucket,
  cfg,
  sbRequest,
  userId,
  tier = "free",
  category,
  fileName,
  mimeType,
  bytes,
  metadata = {},
  fileId = crypto.randomUUID(),
  skipQuotaCheck = false
}) {
  if (!bucket || typeof bucket.put !== "function") {
    return { ok: false, status: 503, code: "storage_not_configured", error: "File storage is not configured." };
  }
  const safeUser = sanitizeUserPrefixSegment(userId);
  if (!safeUser) {
    return { ok: false, status: 400, code: "invalid_user", error: "Invalid user identifier." };
  }

  const validated = validateFileUpload({ category, fileName, mimeType, bytes, tier });
  if (!validated.ok) return validated;

  if (!skipQuotaCheck) {
    const quotaCheck = await checkUserStorageQuota({
      bucket,
      cfg,
      sbRequest,
      userId: safeUser,
      tier,
      incomingBytes: validated.sizeBytes,
      incomingCount: 1
    });
    if (!quotaCheck.allowed) {
      return {
        ok: false,
        status: quotaCheck.status,
        code: quotaCheck.code,
        error: quotaCheck.error,
        quota: quotaCheck.quota
      };
    }
  }

  const safeId = SAFE_ID_PATTERN.test(fileId) ? fileId : crypto.randomUUID();
  const objectKey = buildUserObjectKey(safeUser, validated.category, safeId, validated.mimeType);
  const createdAt = new Date().toISOString();
  const cleanMeta = sanitizeMetadata(metadata);

  try {
    await bucket.put(objectKey, bytes, {
      httpMetadata: {
        contentType: validated.mimeType
      },
      customMetadata: {
        fileId: safeId,
        userId: safeUser,
        category: validated.category,
        originalName: validated.fileName.slice(0, 180),
        mimeType: validated.mimeType,
        sizeBytes: String(validated.sizeBytes),
        createdAt,
        ...(cleanMeta.sourceTool ? { sourceTool: String(cleanMeta.sourceTool).slice(0, 64) } : {}),
        ...(cleanMeta.requestId ? { requestId: String(cleanMeta.requestId).slice(0, 80) } : {}),
        ...(Number.isSafeInteger(cleanMeta.pageCount) && cleanMeta.pageCount >= 0
          ? { pageCount: String(cleanMeta.pageCount) } : {})
      }
    });
  } catch (err) {
    console.error("R2 put failed:", err?.message || err);
    return { ok: false, status: 502, code: "storage_write_failed", error: "Could not store file. Please retry." };
  }

  let metadataStorage = "r2_pending_migration";
  if (cfg && sbRequest) {
    try {
      const dbRes = await sbRequest(cfg, "/rest/v1/user_files", {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({
          id: safeId,
          user_id: safeUser,
          object_key: objectKey,
          category: validated.category,
          filename: validated.fileName,
          mime_type: validated.mimeType,
          size_bytes: validated.sizeBytes,
          metadata: cleanMeta,
          created_at: createdAt
        })
      });
      if (dbRes.ok) {
        metadataStorage = "supabase";
      } else {
        const errText = await dbRes.text().catch(() => "");
        if (!isMissingTableResponse(dbRes, errText)) {
          // Roll back R2 object so no orphaned binary remains on genuine DB error
          try { await bucket.delete(objectKey); } catch (_) {}
          return { ok: false, status: 503, code: "metadata_write_failed", error: "Could not save file metadata. Please retry." };
        }
      }
    } catch {
      try { await bucket.delete(objectKey); } catch (_) {}
      return { ok: false, status: 503, code: "metadata_write_failed", error: "Could not save file metadata. Please retry." };
    }
  }

  return {
    ok: true,
    metadataStorage,
    file: formatFileRecord({
      id: safeId,
      objectKey,
      category: validated.category,
      fileName: validated.fileName,
      mimeType: validated.mimeType,
      sizeBytes: validated.sizeBytes,
      metadata: cleanMeta,
      createdAt
    })
  };
}

async function resolveUserFileRecord({ bucket, cfg, sbRequest, userId, fileId, rawKey }) {
  const safeUser = sanitizeUserPrefixSegment(userId);
  if (!safeUser) return { error: "Invalid user identifier.", status: 400 };

  if (rawKey) {
    const parsedKey = parseUserObjectKey(rawKey);
    if (!parsedKey || parsedKey.userId !== safeUser) {
      return { error: "Access denied for the requested file key.", status: 403, code: "forbidden_key_prefix" };
    }
    const obj = await bucket.head(rawKey).catch(() => null);
    if (!obj) return { error: "File not found.", status: 404 };
    const cm = obj.customMetadata || {};
    return {
      record: formatFileRecord({
        id: cm.fileId || parsedKey.fileId,
        objectKey: rawKey,
        category: cm.category || parsedKey.category,
        fileName: sanitizeFileName(cm.originalName || `${parsedKey.fileId}.${parsedKey.ext}`),
        mimeType: normalizeMimeType(cm.mimeType || obj.httpMetadata?.contentType || inferMimeFromFilename(rawKey) || "application/octet-stream"),
        sizeBytes: Number(obj.size) || Number(cm.sizeBytes) || 0,
        metadata: {},
        createdAt: cm.createdAt || (obj.uploaded ? new Date(obj.uploaded).toISOString() : new Date().toISOString())
      }),
      source: "r2"
    };
  }

  if (!fileId || !SAFE_ID_PATTERN.test(fileId)) {
    return { error: "Invalid file ID.", status: 400 };
  }

  // 1. Lookup in Supabase metadata table
  let tableMissing = false;
  if (cfg && sbRequest) {
    try {
      const res = await sbRequest(
        cfg,
        `/rest/v1/user_files?select=id,object_key,category,filename,mime_type,size_bytes,metadata,created_at&id=eq.${encodeURIComponent(fileId)}&user_id=eq.${encodeURIComponent(safeUser)}&limit=1`
      );
      if (res.ok) {
        const rows = await res.json().catch(() => []);
        if (Array.isArray(rows) && rows.length > 0) {
          const row = rows[0];
          if (!isValidUserObjectKey(safeUser, row.object_key)) {
            return { error: "Access denied for the requested file key.", status: 403 };
          }
          return {
            record: formatFileRecord({
              id: row.id,
              objectKey: row.object_key,
              category: row.category,
              fileName: sanitizeFileName(row.filename),
              mimeType: normalizeMimeType(row.mime_type),
              sizeBytes: Number(row.size_bytes) || 0,
              metadata: row.metadata || {},
              createdAt: row.created_at
            }),
            source: "supabase"
          };
        }
        return { error: "File not found.", status: 404 };
      }
      const errText = await res.text().catch(() => "");
      tableMissing = isMissingTableResponse(res, errText);
      if (!tableMissing) return { error: "Could not load file metadata.", status: 503 };
    } catch {
      return { error: "Could not load file metadata.", status: 503 };
    }
  } else {
    tableMissing = true;
  }

  // 2. Fallback: scan user's R2 prefixes for matching fileId (only when table not migrated yet)
  if (tableMissing && typeof bucket.list === "function") {
    const prefix = getUserKeyPrefix(safeUser);
    let cursor = undefined;
    let pages = 0;
    do {
      const page = await bucket.list(cursor ? { prefix, cursor, limit: 1000 } : { prefix, limit: 1000 }).catch(() => null);
      if (!page) break;
      for (const obj of (page.objects || [])) {
        const parsedKey = parseUserObjectKey(obj.key);
        if (parsedKey && parsedKey.userId === safeUser && parsedKey.fileId === fileId) {
          const cm = obj.customMetadata || {};
          return {
            record: formatFileRecord({
              id: parsedKey.fileId,
              objectKey: obj.key,
              category: cm.category || parsedKey.category,
              fileName: sanitizeFileName(cm.originalName || `${parsedKey.fileId}.${parsedKey.ext}`),
              mimeType: normalizeMimeType(cm.mimeType || obj.httpMetadata?.contentType || inferMimeFromFilename(obj.key)),
              sizeBytes: Number(obj.size) || Number(cm.sizeBytes) || 0,
              metadata: {},
              createdAt: cm.createdAt || (obj.uploaded ? new Date(obj.uploaded).toISOString() : new Date().toISOString())
            }),
            source: "r2"
          };
        }
      }
      cursor = page.truncated ? page.cursor : undefined;
      pages++;
    } while (cursor && pages < MAX_LIST_FALLBACK_PAGES);
  }

  return { error: "File not found.", status: 404 };
}

export async function getUserFileObject({ bucket, cfg, sbRequest, userId, fileId, rawKey }) {
  if (!bucket || typeof bucket.get !== "function") {
    return { ok: false, status: 503, error: "File storage is not configured." };
  }
  const resolved = await resolveUserFileRecord({ bucket, cfg, sbRequest, userId, fileId, rawKey });
  if (resolved.error) return { ok: false, status: resolved.status || 404, code: resolved.code, error: resolved.error };
  const object = await bucket.get(resolved.record.objectKey).catch(() => null);
  if (!object) return { ok: false, status: 404, error: "File object not found in storage." };
  return { ok: true, record: resolved.record, object };
}

export async function deleteUserFileByObjectKey({ bucket, cfg, sbRequest, userId, objectKey }) {
  if (!isValidUserObjectKey(userId, objectKey)) return false;
  if (bucket && typeof bucket.delete === "function") {
    await bucket.delete(objectKey).catch(() => {});
  }
  if (cfg && sbRequest) {
    try {
      await sbRequest(
        cfg,
        `/rest/v1/user_files?object_key=eq.${encodeURIComponent(objectKey)}&user_id=eq.${encodeURIComponent(userId)}`,
        { method: "DELETE" }
      );
    } catch (_) {}
  }
  return true;
}

export async function deleteUserFilesByKeys({ bucket, cfg, sbRequest, userId, objectKeys = [] }) {
  const safeKeys = [...new Set(objectKeys.map(k => sanitizeObjectKeyRef(userId, k)).filter(Boolean))];
  if (!safeKeys.length) return 0;
  let deleted = 0;
  for (const key of safeKeys) {
    const ok = await deleteUserFileByObjectKey({ bucket, cfg, sbRequest, userId, objectKey: key });
    if (ok) deleted++;
  }
  return deleted;
}

async function listUserFiles({ bucket, cfg, sbRequest, userId, category = "", limit = 50 }) {
  const safeUser = sanitizeUserPrefixSegment(userId);
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const safeCat = category && FILE_CATEGORIES.has(category) ? category : "";

  if (cfg && sbRequest) {
    try {
      const catFilter = safeCat ? `&category=eq.${encodeURIComponent(safeCat)}` : "";
      const res = await sbRequest(
        cfg,
        `/rest/v1/user_files?select=id,object_key,category,filename,mime_type,size_bytes,metadata,created_at&user_id=eq.${encodeURIComponent(safeUser)}${catFilter}&order=created_at.desc&limit=${safeLimit}`
      );
      if (res.ok) {
        const rows = await res.json().catch(() => []);
        if (Array.isArray(rows)) {
          return {
            ok: true,
            source: "supabase",
            files: rows
              .filter(row => isValidUserObjectKey(safeUser, row.object_key))
              .map(row => formatFileRecord({
                id: row.id,
                objectKey: row.object_key,
                category: row.category,
                fileName: sanitizeFileName(row.filename),
                mimeType: normalizeMimeType(row.mime_type),
                sizeBytes: Number(row.size_bytes) || 0,
                metadata: row.metadata || {},
                createdAt: row.created_at
              }))
          };
        }
      } else {
        const errText = await res.text().catch(() => "");
        if (!isMissingTableResponse(res, errText)) {
          return { ok: false, status: 503, error: "Could not list files right now." };
        }
      }
    } catch {
      return { ok: false, status: 503, error: "Could not list files right now." };
    }
  }

  if (!bucket || typeof bucket.list !== "function") {
    return { ok: true, source: "none", files: [] };
  }

  const prefix = getUserKeyPrefix(safeUser, safeCat);
  const page = await bucket.list({ prefix, limit: safeLimit }).catch(() => null);
  if (!page) return { ok: false, status: 503, error: "Could not list files right now." };
  const files = (page.objects || [])
    .map(obj => {
      const parsedKey = parseUserObjectKey(obj.key);
      if (!parsedKey || parsedKey.userId !== safeUser) return null;
      const cm = obj.customMetadata || {};
      return formatFileRecord({
        id: cm.fileId || parsedKey.fileId,
        objectKey: obj.key,
        category: cm.category || parsedKey.category,
        fileName: sanitizeFileName(cm.originalName || `${parsedKey.fileId}.${parsedKey.ext}`),
        mimeType: normalizeMimeType(cm.mimeType || obj.httpMetadata?.contentType || inferMimeFromFilename(obj.key)),
        sizeBytes: Number(obj.size) || Number(cm.sizeBytes) || 0,
        metadata: {},
        createdAt: cm.createdAt || (obj.uploaded ? new Date(obj.uploaded).toISOString() : new Date().toISOString())
      });
    })
    .filter(Boolean)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  return { ok: true, source: "r2", files };
}

function resolveAllowedCorsOrigin(request) {
  const origin = request?.headers?.get?.("Origin") || "";
  if (!origin) return "";
  try {
    const u = new URL(origin);
    const host = u.hostname.toLowerCase();
    if (host === "jevexaai.com" || host === "www.jevexaai.com"
      || host === "localhost" || host === "127.0.0.1") {
      return u.origin;
    }
  } catch { /* invalid origin */ }
  return "";
}

function buildDownloadHeaders(record, object, inline = false, request = null) {
  const mimeType = ALLOWED_FILE_MIMES[record.mimeType] ? record.mimeType : "application/octet-stream";
  const allowInline = inline && Boolean(ALLOWED_FILE_MIMES[mimeType]?.inlineSafe);
  const safeDispositionName = sanitizeFileName(record.fileName).replace(/"/g, "");
  const headers = new Headers({
    "Content-Type": mimeType,
    "Content-Disposition": `${allowInline ? "inline" : "attachment"}; filename="${safeDispositionName}"`,
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex, nofollow",
    "Cache-Control": "private, no-store",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, apikey, X-Client-Info",
    "Vary": "Authorization, Origin"
  });
  const allowedOrigin = resolveAllowedCorsOrigin(request);
  if (allowedOrigin) {
    headers.set("Access-Control-Allow-Origin", allowedOrigin);
    headers.set("Access-Control-Allow-Credentials", "true");
  }
  if (Number.isFinite(Number(object?.size))) {
    headers.set("Content-Length", String(object.size));
  }
  if (typeof object?.httpEtag === "string" && object.httpEtag) {
    headers.set("ETag", object.httpEtag);
  }
  return headers;
}

async function deleteFileAtomically({ bucket, cfg, sbRequest, userId, record }) {
  // 1. Mark row pending_delete first (so even if R2 delete fails transiently, quota stays reserved & cron retries).
  if (cfg && sbRequest) {
    try {
      const markRes = await sbRequest(
        cfg,
        `/rest/v1/user_files?id=eq.${encodeURIComponent(record.id)}&user_id=eq.${encodeURIComponent(userId)}`,
        {
          method: "PATCH",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify({ r2_delete_status: "pending_delete", deleted_at: new Date().toISOString() })
        }
      );
      if (!markRes.ok && markRes.status !== 400 && markRes.status !== 404) {
        // Older schema without r2_delete_status returns 400; tolerate that while still requiring R2 delete first.
      }
    } catch (_) {}
  }

  // 2. Delete binary object from R2 strictly BEFORE deleting metadata row.
  let r2Deleted = false;
  try {
    await bucket.delete(record.objectKey);
    r2Deleted = true;
  } catch (err) {
    console.error("R2 delete failed; keeping metadata row for retry sweep:", record.objectKey, err?.message || err);
    return { ok: false, status: 502, error: "Could not delete file object from storage. Deletion queued for retry." };
  }

  // 3. Remove metadata row only after R2 confirmed deletion.
  if (r2Deleted && cfg && sbRequest) {
    await sbRequest(
      cfg,
      `/rest/v1/user_files?id=eq.${encodeURIComponent(record.id)}&user_id=eq.${encodeURIComponent(userId)}`,
      { method: "DELETE" }
    ).catch(() => {});
  }
  return { ok: true, deleted: record.id, objectKey: record.objectKey };
}

export async function sweepPendingR2Deletes({ bucket, cfg, sbRequest, limit = 100 }) {
  if (!bucket || typeof bucket.delete !== "function" || !cfg || !sbRequest) {
    return { ok: true, swept: 0 };
  }
  let res;
  try {
    res = await sbRequest(cfg, "/rest/v1/rpc/jevexa_user_files_pending_deletes", {
      method: "POST",
      body: JSON.stringify({ p_limit: limit })
    });
  } catch {
    return { ok: false, swept: 0 };
  }
  if (!res.ok) return { ok: false, swept: 0 };
  const rows = await res.json().catch(() => []);
  if (!Array.isArray(rows) || !rows.length) return { ok: true, swept: 0 };
  let swept = 0;
  for (const row of rows) {
    if (!isValidUserObjectKey(row.user_id, row.object_key)) continue;
    try {
      await bucket.delete(row.object_key);
      await sbRequest(
        cfg,
        `/rest/v1/user_files?id=eq.${encodeURIComponent(row.id)}&user_id=eq.${encodeURIComponent(row.user_id)}`,
        { method: "DELETE" }
      ).catch(() => {});
      swept++;
    } catch {
      // Leave pending_delete so the next cron cycle retries.
    }
  }
  return { ok: true, swept };
}

/** Chat attachments are bound to one request and expire after 24h
 * (withChatMedia rejects older references with 410). */
export const CHAT_ATTACHMENT_RETENTION_MS = 24 * 60 * 60 * 1000;

/**
 * Expiry sweep for stored chat attachments (metadata.sourceTool="ai_chat"
 * older than the 24h retention). DRY-RUN BY DEFAULT AND IN CRON: it only
 * lists/counts candidates and deletes nothing.
 *
 * APPROVAL NOTE: enabling deletion deletes customer files. It requires BOTH
 * explicit flags — `dryRun:false` AND `deleteEnabled:true` — and must only
 * be turned on after explicit owner approval of the retention/deletion
 * policy. No caller in worker.js passes those flags; cron always passes
 * `{ dryRun: true, deleteEnabled: false }`. Do not wire an env var to these
 * flags without that approval.
 *
 * Bounded: at most `limit` candidates (default 100, max 1000) scanned over
 * at most `maxPages` pages (default 10). Rows/objects with a missing or
 * unparseable timestamp are counted separately and are NEVER deletion
 * candidates. Non-chat files (OCR/PDF/export library files) are never
 * candidates, however old. Returns counts plus the candidate list
 * (object keys included for the admin caller; cron logs counts only).
 */
export async function sweepExpiredChatAttachments({
  bucket, cfg, sbRequest,
  now = Date.now(),
  limit = 100,
  maxPages = 10,
  dryRun = true,
  deleteEnabled = false
} = {}) {
  const safeLimit = Math.min(Math.max(Math.floor(Number(limit)) || 100, 1), 1000);
  const safeMaxPages = Math.min(Math.max(Math.floor(Number(maxPages)) || 10, 1), 50);
  const cutoffMs = now - CHAT_ATTACHMENT_RETENTION_MS;
  const mayDelete = dryRun === false && deleteEnabled === true;
  const candidates = [];
  const seenKeys = new Set();
  let scanned = 0;
  let invalidTimestampCount = 0;
  let truncated = false;
  let source = "none";

  const consider = ({ id, userId, objectKey, sizeBytes, createdAtRaw, sourceTool }) => {
    scanned++;
    if (sourceTool !== "ai_chat") return;
    if (!isValidUserObjectKey(userId, objectKey)) return;
    const createdMs = Date.parse(createdAtRaw || "");
    if (!Number.isFinite(createdMs)) { invalidTimestampCount++; return; }
    if (createdMs >= cutoffMs) return;
    if (seenKeys.has(objectKey)) return;
    if (candidates.length >= safeLimit) { truncated = true; return; }
    seenKeys.add(objectKey);
    candidates.push({
      id: id || parseUserObjectKey(objectKey)?.fileId || null,
      userId,
      objectKey,
      sizeBytes: Math.max(0, Number(sizeBytes) || 0),
      createdAt: new Date(createdMs).toISOString(),
      ageMs: now - createdMs
    });
  };

  let supabaseDone = false;
  if (cfg && sbRequest) {
    try {
      const pageSize = Math.min(safeLimit, 1000);
      for (let page = 0; page < safeMaxPages; page++) {
        const offset = page * pageSize;
        const res = await sbRequest(
          cfg,
          "/rest/v1/user_files?select=id,user_id,object_key,size_bytes,created_at,metadata"
          + `&${encodeURIComponent("metadata->>sourceTool")}=eq.ai_chat&created_at=lt.${encodeURIComponent(new Date(cutoffMs).toISOString())}`
          + `&order=created_at.asc,id.asc&limit=${pageSize}&offset=${offset}`
        );
        if (!res.ok) {
          const errText = await res.text().catch(() => "");
          if (isMissingTableResponse(res, errText) && page === 0) break;
          return { ok: false, dryRun: !mayDelete, deleteEnabled: mayDelete, scanned, expiredCount: candidates.length, candidates, error: "expiry_sweep_unavailable" };
        }
        const rows = await res.json().catch(() => null);
        if (!Array.isArray(rows)) {
          return { ok: false, dryRun: !mayDelete, deleteEnabled: mayDelete, scanned, expiredCount: candidates.length, candidates, error: "expiry_sweep_unavailable" };
        }
        source = "supabase";
        supabaseDone = true;
        for (const row of rows) {
          consider({
            id: row?.id,
            userId: row?.user_id,
            objectKey: row?.object_key,
            sizeBytes: row?.size_bytes,
            createdAtRaw: row?.created_at,
            // Re-check in code: never trust the query filter alone.
            sourceTool: row?.metadata?.sourceTool
          });
        }
        if (rows.length < pageSize) break;
        if (page === safeMaxPages - 1) truncated = true;
        if (candidates.length >= safeLimit) { truncated = true; break; }
      }
    } catch {
      return { ok: false, dryRun: !mayDelete, deleteEnabled: mayDelete, scanned, expiredCount: candidates.length, candidates, error: "expiry_sweep_unavailable" };
    }
  }

  if (!supabaseDone && bucket && typeof bucket.list === "function") {
    source = "r2";
    let cursor = undefined;
    try {
      for (let page = 0; page < safeMaxPages; page++) {
        const listing = await bucket.list({
          prefix: "users/",
          limit: 1000,
          ...(cursor ? { cursor } : {}),
          include: ["customMetadata"]
        });
        const objects = Array.isArray(listing?.objects) ? listing.objects : [];
        for (const obj of objects) {
          const parsed = parseUserObjectKey(obj?.key);
          if (!parsed) { scanned++; continue; }
          const cm = obj.customMetadata || {};
          consider({
            id: cm.fileId || parsed.fileId,
            userId: parsed.userId,
            objectKey: obj.key,
            sizeBytes: obj.size,
            createdAtRaw: cm.createdAt || (obj.uploaded ? new Date(obj.uploaded).toISOString() : ""),
            sourceTool: cm.sourceTool
          });
        }
        cursor = listing?.truncated ? listing.cursor : undefined;
        if (!cursor) break;
        if (page === safeMaxPages - 1 || candidates.length >= safeLimit) { truncated = true; break; }
      }
    } catch {
      return { ok: false, dryRun: !mayDelete, deleteEnabled: mayDelete, scanned, expiredCount: candidates.length, candidates, error: "expiry_sweep_unavailable" };
    }
  }

  let deleted = 0;
  let deleteFailures = 0;
  if (mayDelete) {
    for (const candidate of candidates) {
      try {
        // R2 object first; keep the metadata row if that fails so a later
        // sweep can retry instead of orphaning the binary.
        if (bucket && typeof bucket.delete === "function") {
          await bucket.delete(candidate.objectKey);
        }
        if (cfg && sbRequest) {
          const delRes = await sbRequest(
            cfg,
            `/rest/v1/user_files?object_key=eq.${encodeURIComponent(candidate.objectKey)}&user_id=eq.${encodeURIComponent(candidate.userId)}`,
            { method: "DELETE" }
          );
          if (delRes && delRes.ok === false) throw new Error("metadata delete failed");
        }
        deleted++;
      } catch {
        deleteFailures++;
      }
    }
  }

  return {
    ok: true,
    dryRun: !mayDelete,
    deleteEnabled: mayDelete,
    requiresOwnerApprovalToDelete: !mayDelete,
    source,
    scanned,
    expiredCount: candidates.length,
    expiredBytes: candidates.reduce((sum, c) => sum + c.sizeBytes, 0),
    invalidTimestampCount,
    truncated,
    deleted,
    deleteFailures,
    candidates
  };
}

export async function handleFilesRequest(request, env, deps) {
  const { config, auth, getUserTier, sbRequest, readRequestJson, json, jsonHeaders } = deps;
  const planLimits = deps.planLimits || {};
  const chatMedia = {
    checkedUpload: deps.chatMedia?.checkedUpload || defaultCheckedUpload,
    chatBatchBytes: deps.chatMedia?.chatBatchBytes || defaultChatBatchBytes,
    planFileLimit: deps.chatMedia?.planFileLimit || defaultPlanFileLimit,
    planFileCount: deps.chatMedia?.planFileCount || defaultPlanFileCount,
    planMediaLimits: deps.chatMedia?.planMediaLimits || defaultPlanMediaLimits
  };
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: jsonHeaders });
  }

  let cfg;
  try {
    cfg = config(env);
  } catch {
    return json({ error: "Service configuration error." }, 503);
  }

  let user;
  try {
    user = await auth(request, cfg);
  } catch {
    return json({ error: "Could not verify your session. Please sign in again." }, 503);
  }
  if (!user) return json({ error: "Please sign in to access files." }, 401);

  const bucket = env?.FILES_BUCKET;
  if (!bucket) {
    return json({ error: "File storage is not configured.", code: "storage_not_configured" }, 503);
  }

  const url = new URL(request.url);
  const pathname = url.pathname;

  // Match routes:
  //   /api/files
  //   /api/files/download?key=...
  //   /api/files/:id
  //   /api/files/:id/download
  const isChatUpload = pathname === "/api/files/chat";
  const isCollection = pathname === "/api/files" || pathname === "/api/files/";
  const isKeyDownload = pathname === "/api/files/download";
  const itemDownloadMatch = pathname.match(/^\/api\/files\/([A-Za-z0-9_-]{1,128})\/download$/);
  const itemMatch = pathname.match(/^\/api\/files\/([A-Za-z0-9_-]{1,128})$/);

  // POST /api/files/chat — storage-backed chat attachment upload (P2-04).
  // Raw bytes body; headers: Content-Type (image/* | application/pdf),
  // X-File-Name (URI-encoded), X-Request-Id (chat request UUID, mandatory),
  // X-File-Size (declared bytes; must match actual), and optionally
  // X-Batch-Count / X-Batch-Bytes declaring the whole message batch so
  // count/batch limits are enforced at upload time as well as at chat time
  // (withChatMedia re-verifies the actual batch before generation).
  if (isChatUpload) {
    if (request.method !== "POST") {
      return json({ ok: false, error: "Method not allowed.", code: "method_not_allowed" }, 405, { Allow: "POST, OPTIONS" });
    }
    const plan = String(await getUserTier(user.id, cfg) || "free").trim().toLowerCase();
    const caps = planLimits[plan] || planLimits.free || {};
    const limits = chatMedia.planMediaLimits(plan, {
      ...(Number.isFinite(caps.maxSizeBytes) ? { maxFileBytes: caps.maxSizeBytes } : {}),
      ...(Number.isFinite(caps.maxFiles) ? { maxFiles: caps.maxFiles } : {}),
      ...(Number.isFinite(caps.maxPdfPages) ? { maxPdfPages: caps.maxPdfPages } : {})
    });
    const mimeType = normalizeMimeType(request.headers.get("Content-Type") || "");
    const rawName = request.headers.get("X-File-Name") || "";
    let decodedName = rawName;
    try { decodedName = decodeURIComponent(rawName); } catch { /* keep raw */ }
    const fileName = sanitizeFileName(decodedName || "upload");
    const requestId = String(request.headers.get("X-Request-Id") || "").trim();
    if (!UUID_PATTERN.test(requestId)) {
      return json({ error: "A valid chat request ID is required for stored attachments.", code: "invalid_request_id" }, 400);
    }
    const supportedMimes = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "application/pdf"]);
    if (!supportedMimes.has(mimeType)) {
      return json({
        error: mimeType === "application/zip" || mimeType === "application/x-zip-compressed"
          ? "ZIP archives use the existing inline attachment path and cannot be uploaded as stored chat media."
          : "Only stored images and PDFs can be attached to chat.",
        code: "unsupported_stored_media"
      }, 415);
    }
    const isPdf = mimeType === "application/pdf";
    if (isPdf && limits.maxPdfPages <= 0) {
      return json({
        error: "PDF uploads require a paid plan. Upgrade to Lite, Pro, Max, or Ultra to attach documents.",
        code: "paid_plan_required",
        currentPlan: plan
      }, 403);
    }
    const declaredSize = Number(request.headers.get("X-File-Size") || request.headers.get("Content-Length") || 0);
    if (!Number.isSafeInteger(declaredSize) || declaredSize <= 0) {
      return json({ error: "Declared file size is invalid.", code: "invalid_declared_size" }, 400);
    }
    if (declaredSize > chatMedia.planFileLimit(plan, limits)) {
      return json({
        error: `File size exceeds your ${plan.toUpperCase()} plan limit of ${Math.round(limits.maxFileBytes / (1024 * 1024))} MB.`,
        code: "file_size_exceeded"
      }, 413);
    }
    if (isPdf && declaredSize > limits.pdfProcessingBytes) {
      return json({
        error: "PDF processing is currently limited to 50 MB per document.",
        code: "pdf_processing_limit_exceeded"
      }, 413);
    }
    const batchCount = Number(request.headers.get("X-Batch-Count") || 1);
    const batchBytes = Number(request.headers.get("X-Batch-Bytes") || declaredSize);
    if (!Number.isSafeInteger(batchCount) || batchCount < 1
        || batchCount > chatMedia.planFileCount(plan, limits)) {
      return json({
        error: `${plan.toUpperCase()} plan allows up to ${limits.maxFiles} files per message.`,
        code: "file_limit_exceeded"
      }, 400);
    }
    if (!Number.isSafeInteger(batchBytes) || batchBytes < declaredSize
        || batchBytes > chatMedia.chatBatchBytes(plan, limits)) {
      return json({
        error: "Attached files exceed the total size limit for your plan.",
        code: "batch_size_exceeded"
      }, 413);
    }
    // Per-request accumulation cap: one requestId may not collect more
    // stored files/bytes than the declared batch (metadata list is
    // best-effort; chat-time verification stays authoritative).
    try {
      const existing = await listUserFiles({ bucket, cfg, sbRequest, userId: user.id, limit: 200 });
      const sameRequest = (existing.files || []).filter(f => f.metadata?.requestId === requestId);
      const sameBytes = sameRequest.reduce((sum, f) => sum + (Number(f.sizeBytes) || 0), 0);
      if (sameRequest.length >= batchCount || sameBytes + declaredSize > batchBytes) {
        return json({
          error: "Attached files exceed the total size limit for your plan.",
          code: "batch_size_exceeded"
        }, 413);
      }
    } catch { /* listing failure must not block a valid upload */ }
    const checked = await chatMedia.checkedUpload(
      request.body,
      { declaredSize, maxBytes: limits.maxFileBytes, mimeType },
      (header) => hasValidMagicBytes(mimeType, header),
      isPdf ? limits.maxPdfPages : null
    );
    if (!checked.ok) {
      return json({ error: checked.error, code: checked.code }, checked.status || 400);
    }
    const stored = await storeUserFile({
      bucket,
      cfg,
      sbRequest,
      userId: user.id,
      tier: plan,
      category: isPdf ? "pdf" : "image",
      fileName,
      mimeType,
      bytes: checked.bytes,
      // Mandatory request binding: withChatMedia verifies this metadata.
      metadata: {
        sourceTool: "ai_chat",
        requestId,
        ...(Number.isSafeInteger(checked.pages) ? { pageCount: checked.pages } : {})
      }
    });
    if (!stored.ok) {
      return json({
        error: stored.error,
        code: stored.code,
        ...(stored.quota ? { quota: stored.quota } : {})
      }, stored.status || 400);
    }
    return json({
      ok: true,
      storage: "r2",
      metadataStorage: stored.metadataStorage,
      file: stored.file,
      stored: {
        objectKey: stored.file.objectKey,
        fileId: stored.file.id,
        requestId,
        sizeBytes: stored.file.sizeBytes,
        mimeType: stored.file.mimeType,
        name: stored.file.fileName
      }
    }, 201);
  }

  // GET /api/files (list + quota)
  if (isCollection && (request.method === "GET" || request.method === "HEAD")) {
    if (request.method === "HEAD") return new Response(null, { status: 200, headers: jsonHeaders });
    const tier = await getUserTier(user.id, cfg);
    const category = String(url.searchParams.get("category") || "").trim().toLowerCase();
    if (category && !FILE_CATEGORIES.has(category)) {
      return json({ error: "Invalid category filter." }, 400);
    }
    const limit = url.searchParams.get("limit") || "50";
    const [listed, usage] = await Promise.all([
      listUserFiles({ bucket, cfg, sbRequest, userId: user.id, category, limit }),
      getUserStorageUsage({ bucket, cfg, sbRequest, userId: user.id })
    ]);
    if (!listed.ok) return json({ error: listed.error }, listed.status || 503);
    const quota = getQuotaForTier(tier);
    return json({
      ok: true,
      storage: "r2",
      metadataStorage: listed.source,
      files: listed.files,
      quota: {
        plan: tier,
        maxFileBytes: quota.maxFileBytes,
        maxTotalBytes: quota.maxTotalBytes,
        maxFiles: quota.maxFiles,
        maxUploadsPerDay: quota.maxUploadsPerDay,
        fileCount: usage.error ? null : usage.fileCount,
        totalBytes: usage.error ? null : usage.totalBytes,
        uploadsToday: usage.error ? null : usage.uploadsToday
      }
    });
  }

  // POST /api/files (upload)
  if (isCollection && request.method === "POST") {
    const tier = await getUserTier(user.id, cfg);
    const quota = getQuotaForTier(tier);
    const contentType = (request.headers.get("Content-Type") || "").toLowerCase();
    let category = "";
    let fileName = "";
    let mimeType = "";
    /** @type {Uint8Array | null} */
    let bytes = null;
    let metadata = {};

    if (contentType.includes("multipart/form-data")) {
      const contentLength = Number(request.headers.get("Content-Length") || 0);
      if (contentLength > quota.maxFileBytes + 256 * 1024) {
        return json({
          error: `File size exceeds your ${String(tier).toUpperCase()} plan limit of ${Math.round(quota.maxFileBytes / (1024 * 1024))} MB.`,
          code: "file_size_quota_exceeded"
        }, 403);
      }
      let formData;
      try {
        formData = await request.formData();
      } catch {
        return json({ error: "Invalid multipart form upload." }, 400);
      }
      const fileEntry = formData.get("file");
      if (!fileEntry || typeof fileEntry === "string" || typeof fileEntry.arrayBuffer !== "function") {
        return json({ error: "A file field is required." }, 400);
      }
      category = String(formData.get("category") || "").trim().toLowerCase();
      fileName = sanitizeFileName(formData.get("fileName") || fileEntry.name || "upload");
      mimeType = normalizeMimeType(formData.get("mimeType") || fileEntry.type || inferMimeFromFilename(fileName));
      bytes = new Uint8Array(await fileEntry.arrayBuffer());
      const rawMeta = formData.get("metadata");
      if (typeof rawMeta === "string" && rawMeta.trim()) {
        try { metadata = JSON.parse(rawMeta); } catch { metadata = {}; }
      }
    } else {
      const maxJsonBytes = Math.min(Math.max(Math.ceil(quota.maxFileBytes * 1.4) + 65536, 5 * 1024 * 1024), 15 * 1024 * 1024);
      const parsedBody = await readRequestJson(request, maxJsonBytes);
      if (parsedBody.error) {
        const isTooLarge = parsedBody.status === 413;
        return json({ error: parsedBody.error, ...(isTooLarge ? { code: "file_size_quota_exceeded" } : {}) }, parsedBody.status || 400);
      }
      const body = parsedBody.body || {};
      category = String(body.category || "").trim().toLowerCase();
      fileName = sanitizeFileName(body.fileName || body.filename || "upload");
      metadata = body.metadata || {};

      if (typeof body.fileData === "string" && body.fileData.trim()) {
        const decoded = parseDataUrlOrBase64(body.fileData, body.mimeType || inferMimeFromFilename(fileName));
        if (decoded.error) return json({ error: decoded.error }, 400);
        mimeType = decoded.mimeType || normalizeMimeType(body.mimeType || inferMimeFromFilename(fileName));
        bytes = decoded.bytes;
      } else if (typeof body.content === "string") {
        mimeType = normalizeMimeType(body.mimeType || inferMimeFromFilename(fileName) || "text/plain");
        bytes = new TextEncoder().encode(body.content);
      } else {
        return json({ error: "Provide either fileData (base64/data URL), content (text), or multipart file." }, 400);
      }
    }

    const stored = await storeUserFile({
      bucket,
      cfg,
      sbRequest,
      userId: user.id,
      tier,
      category,
      fileName,
      mimeType,
      bytes,
      metadata
    });
    if (!stored.ok) {
      return json({
        error: stored.error,
        code: stored.code,
        ...(stored.quota ? { quota: stored.quota } : {})
      }, stored.status || 400);
    }

    return json({
      ok: true,
      storage: "r2",
      metadataStorage: stored.metadataStorage,
      file: stored.file
    }, 201);
  }

  // DELETE /api/files?key=...
  if (isCollection && request.method === "DELETE") {
    const rawKey = url.searchParams.get("key") || "";
    const id = url.searchParams.get("id") || "";
    if (!rawKey && !id) return json({ error: "File id or key is required." }, 400);
    const resolved = await resolveUserFileRecord({ bucket, cfg, sbRequest, userId: user.id, fileId: id || undefined, rawKey: rawKey || undefined });
    if (resolved.error) return json({ error: resolved.error, ...(resolved.code ? { code: resolved.code } : {}) }, resolved.status || 404);
    const del = await deleteFileAtomically({ bucket, cfg, sbRequest, userId: user.id, record: resolved.record });
    if (!del.ok) return json({ error: del.error }, del.status || 502);
    return json(del);
  }

  // GET /api/files/download?key=... OR GET /api/files/:id/download
  if ((isKeyDownload || itemDownloadMatch) && (request.method === "GET" || request.method === "HEAD")) {
    const rawKey = isKeyDownload ? (url.searchParams.get("key") || "") : "";
    const fileId = itemDownloadMatch ? itemDownloadMatch[1] : "";
    if (isKeyDownload && !rawKey) return json({ error: "Object key is required." }, 400);
    const inline = url.searchParams.get("inline") === "1" || url.searchParams.get("inline") === "true";
    const found = await getUserFileObject({
      bucket,
      cfg,
      sbRequest,
      userId: user.id,
      fileId: fileId || undefined,
      rawKey: rawKey || undefined
    });
    if (!found.ok) return json({ error: found.error, ...(found.code ? { code: found.code } : {}) }, found.status || 404);
    const headers = buildDownloadHeaders(found.record, found.object, inline, request);
    if (request.method === "HEAD") {
      return new Response(null, { status: 200, headers });
    }
    return new Response(found.object.body, { status: 200, headers });
  }

  // GET /api/files/:id
  if (itemMatch && request.method === "GET") {
    const resolved = await resolveUserFileRecord({ bucket, cfg, sbRequest, userId: user.id, fileId: itemMatch[1] });
    if (resolved.error) return json({ error: resolved.error }, resolved.status || 404);
    return json({ ok: true, storage: "r2", metadataStorage: resolved.source, file: resolved.record });
  }

  // DELETE /api/files/:id
  if (itemMatch && request.method === "DELETE") {
    const resolved = await resolveUserFileRecord({ bucket, cfg, sbRequest, userId: user.id, fileId: itemMatch[1] });
    if (resolved.error) return json({ error: resolved.error }, resolved.status || 404);
    const del = await deleteFileAtomically({ bucket, cfg, sbRequest, userId: user.id, record: resolved.record });
    if (!del.ok) return json({ error: del.error }, del.status || 502);
    return json(del);
  }

  const allowedMethods = isChatUpload
    ? "POST, OPTIONS"
    : isCollection
      ? "GET, HEAD, POST, DELETE, OPTIONS"
      : (isKeyDownload || itemDownloadMatch)
        ? "GET, HEAD, OPTIONS"
        : itemMatch
          ? "GET, DELETE, OPTIONS"
          : null;
  if (!allowedMethods) {
    return json({ ok: false, code: "not_found", error: "API endpoint not found" }, 404);
  }
  return json(
    { ok: false, code: "method_not_allowed", error: "Method not allowed." },
    405,
    { Allow: allowedMethods }
  );
}

export function extractObjectKeysFromMessages(userId, messages = []) {
  const keys = [];
  if (!Array.isArray(messages)) return keys;
  for (const msg of messages) {
    const meta = msg?.meta;
    if (!meta || typeof meta !== "object") continue;
    const imgKey = sanitizeObjectKeyRef(userId, meta.imageObjectKey);
    if (imgKey) keys.push(imgKey);
    if (Array.isArray(meta.attachments)) {
      for (const att of meta.attachments) {
        const attKey = sanitizeObjectKeyRef(userId, att?.objectKey);
        if (attKey) keys.push(attKey);
      }
    }
  }
  return [...new Set(keys)];
}

export { UUID_PATTERN };
