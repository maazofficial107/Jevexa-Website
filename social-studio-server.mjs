// JEVEXA Social Studio — server-side provider/OAuth/publish primitives.
//
// Pure and Worker-safe: no imports, no Node APIs, no secrets, no network.
// Everything here is deterministic except where randomness is explicitly
// requested (OAuth nonce, PKCE verifier, AES-GCM IV), and every secret or
// key is injected by the caller (the Worker reads them from its env /
// secret store; they must never be hardcoded or sent to the browser).
//
// Honesty rule (Phase B): NO provider is live yet. Every registry entry
// reports liveStatus "blocked" with the real gate that blocks it, and
// buildProvidersStatusPayload() can never claim a connection exists —
// connection state lives in the database, not in this module. X is a
// paid API and stays disabled until the owner approves spend.

const freezeDeep = (value) => {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) freezeDeep(value[key]);
    Object.freeze(value);
  }
  return value;
};

// ---------------------------------------------------------------------------
// Provider registry (server view)
// ---------------------------------------------------------------------------

export const SOCIAL_STUDIO_PROVIDERS = freezeDeep([
  {
    id: "meta",
    label: "Meta (Facebook Page + Instagram)",
    authType: "oauth2",
    paid: false,
    enabled: true,
    liveStatus: "blocked",
    blockedReason:
      "No Meta app credentials configured and no Advanced Access approval yet. " +
      "Standard Access only covers accounts with a role on the app; publishing " +
      "for other users needs App Review per permission plus Business Verification.",
    scopes: [
      "pages_show_list",
      "pages_read_engagement",
      "pages_manage_posts",
      "instagram_basic",
      "instagram_content_publish",
    ],
    optionalScopes: ["pages_read_user_content", "instagram_manage_comments", "pages_manage_engagement"],
    endpoints: {
      authorize: "https://www.facebook.com/dialog/oauth",
      token: "https://graph.facebook.com/oauth/access_token",
      apiBase: "https://graph.facebook.com",
    },
    reviewGates: [
      "Meta app creation + privacy policy / data-deletion URLs",
      "Business Verification of the owning business portfolio",
      "App Review (Advanced Access) for pages_manage_posts",
      "App Review (Advanced Access) for instagram_content_publish",
    ],
    contentTypes: ["text", "image", "video", "carousel", "reel"],
    textLimit: 63206,
    notes: "Pin a Graph API version in Worker config at wiring time; do not float on latest.",
  },
  {
    id: "threads",
    label: "Threads (Meta)",
    authType: "oauth2",
    paid: false,
    enabled: true,
    liveStatus: "blocked",
    blockedReason:
      "No Threads app credentials configured and no App Review approval for " +
      "threads_content_publish. Until then only Threads testers on the app can publish.",
    scopes: ["threads_basic", "threads_content_publish"],
    optionalScopes: ["threads_manage_replies", "threads_read_replies"],
    endpoints: {
      authorize: "https://threads.net/oauth/authorize",
      token: "https://graph.threads.net/oauth/access_token",
      apiBase: "https://graph.threads.net/v1.0",
    },
    reviewGates: [
      "Meta app with Threads use case",
      "App Review for threads_content_publish",
    ],
    contentTypes: ["text", "image", "video", "carousel"],
    textLimit: 500,
    notes: "Separate OAuth surface from Facebook Login even though Meta owns both.",
  },
  {
    id: "tiktok",
    label: "TikTok",
    authType: "oauth2",
    paid: false,
    enabled: true,
    liveStatus: "blocked",
    blockedReason:
      "No TikTok developer app approved for video.publish, and the Content " +
      "Posting API audit has not passed. Unaudited clients can only post " +
      "private (SELF_ONLY) content, from private accounts, max 5 users/24h.",
    scopes: ["user.info.basic", "video.publish"],
    optionalScopes: ["video.upload", "video.list"],
    endpoints: {
      authorize: "https://www.tiktok.com/v2/auth/authorize/",
      token: "https://open.tiktokapis.com/v2/oauth/token/",
      apiBase: "https://open.tiktokapis.com/v2",
    },
    reviewGates: [
      "TikTok developer app review for the Content Posting API product",
      "Scope approval for video.publish (Direct Post)",
      "Content Posting API audit before any public post",
      "Creator-info UX rules (privacy picker with no default, consent text)",
    ],
    contentTypes: ["video", "photo"],
    textLimit: 2200,
    notes: "video.upload (inbox draft) is the lower-friction fallback; it is not direct publishing.",
  },
  {
    id: "linkedin",
    label: "LinkedIn",
    authType: "oauth2",
    paid: false,
    enabled: true,
    liveStatus: "blocked",
    blockedReason:
      "No LinkedIn developer app configured. Member-profile posting " +
      "(Share on LinkedIn / w_member_social) is self-serve, but Company Page " +
      "posting (w_organization_social) needs the vetted Community Management API.",
    scopes: ["openid", "profile", "w_member_social"],
    optionalScopes: ["w_organization_social", "r_organization_social"],
    endpoints: {
      authorize: "https://www.linkedin.com/oauth/v2/authorization",
      token: "https://www.linkedin.com/oauth/v2/accessToken",
      apiBase: "https://api.linkedin.com/rest",
    },
    reviewGates: [
      "LinkedIn developer app + Share on LinkedIn product (self-serve, member posts)",
      "Community Management API application + review (Company Page posts, vetted)",
      "Standard tier application with screencast after Development tier",
    ],
    contentTypes: ["text", "image", "video", "article"],
    textLimit: 3000,
    notes: "REST calls need Linkedin-Version (YYYYMM) and X-Restli-Protocol-Version: 2.0.0 headers.",
  },
  {
    id: "youtube",
    label: "YouTube",
    authType: "oauth2",
    paid: false,
    enabled: true,
    liveStatus: "blocked",
    blockedReason:
      "No Google Cloud project / OAuth client configured for the YouTube " +
      "Data API. Default quota is 100 videos.insert calls/day per project; " +
      "more needs a compliance audit + quota extension.",
    scopes: ["https://www.googleapis.com/auth/youtube.upload"],
    optionalScopes: [
      "https://www.googleapis.com/auth/youtube.readonly",
      "https://www.googleapis.com/auth/yt-analytics.readonly",
    ],
    endpoints: {
      authorize: "https://accounts.google.com/o/oauth2/v2/auth",
      token: "https://oauth2.googleapis.com/token",
      apiBase: "https://www.googleapis.com/youtube/v3",
      uploadBase: "https://www.googleapis.com/upload/youtube/v3",
    },
    reviewGates: [
      "Google Cloud project with YouTube Data API v3 enabled",
      "OAuth consent screen configuration (+ verification for sensitive scopes at scale)",
      "Compliance audit only if quota beyond the default is needed",
    ],
    contentTypes: ["video", "short"],
    textLimit: 5000,
    notes: "textLimit is the description cap; titles are capped at 100 characters (see validatePublishJob).",
  },
  {
    id: "x",
    label: "X (Twitter)",
    authType: "oauth2_pkce",
    paid: true,
    enabled: false,
    liveStatus: "blocked",
    blockedReason:
      "Paid API (pay-per-use credits). Disabled by owner rule: no X spend " +
      "without explicit owner approval of a budget. Drafts/export only.",
    scopes: ["tweet.read", "tweet.write", "users.read", "offline.access"],
    optionalScopes: ["media.write"],
    endpoints: {
      authorize: "https://x.com/i/oauth2/authorize",
      token: "https://api.x.com/2/oauth2/token",
      apiBase: "https://api.x.com/2",
    },
    reviewGates: [
      "Owner spend approval (budget + cap) before any credit purchase",
      "X developer account + pay-per-use credits",
    ],
    contentTypes: ["text", "image", "video"],
    textLimit: 280,
    notes: "Reference rates seen 2026-12: post create $0.015, post with URL $0.20. Recheck before budgeting.",
  },
  {
    id: "pinterest",
    label: "Pinterest",
    authType: "oauth2",
    paid: false,
    enabled: true,
    liveStatus: "blocked",
    blockedReason:
      "No Pinterest app approved. New apps start at Trial access (Pins " +
      "visible only to the creator); public Pins need Standard access, " +
      "granted after a demo-video review of the OAuth flow.",
    scopes: ["boards:read", "boards:write", "pins:read", "pins:write"],
    optionalScopes: ["user_accounts:read"],
    endpoints: {
      authorize: "https://www.pinterest.com/oauth/",
      token: "https://api.pinterest.com/v5/oauth/token",
      apiBase: "https://api.pinterest.com/v5",
    },
    reviewGates: [
      "Pinterest business account + Connect app request (Trial access)",
      "Standard access upgrade with OAuth demo video before public Pins",
    ],
    contentTypes: ["image", "video", "carousel"],
    textLimit: 800,
    notes: "Create Pin needs all four boards/pins scopes, not pins:write alone.",
  },
]);

export const PROVIDER_IDS = freezeDeep(SOCIAL_STUDIO_PROVIDERS.map((p) => p.id));

export function getProvider(providerId) {
  return SOCIAL_STUDIO_PROVIDERS.find((p) => p.id === providerId) || null;
}

export function isSupportedPlatform(providerId) {
  return PROVIDER_IDS.includes(providerId);
}

// Per-provider caption/text caps used by validation. These are product
// guardrails, not a promise that a provider accepts every post under them.
export const PLATFORM_TEXT_LIMITS = freezeDeep(
  Object.fromEntries(SOCIAL_STUDIO_PROVIDERS.map((p) => [p.id, p.textLimit])),
);

// Worker-side rate-limit policy constants (enforcement lives in worker.js;
// these are the agreed numbers so routes and tests share one source).
export const SOCIAL_STUDIO_RATE_LIMITS = freezeDeep({
  providersStatus: { limit: 60, windowMs: 60_000, scope: "per-user" },
  connectStart: { limit: 10, windowMs: 10 * 60_000, scope: "per-user" },
  oauthCallback: { limit: 20, windowMs: 10 * 60_000, scope: "per-ip" },
  postCreate: { limit: 60, windowMs: 60 * 60_000, scope: "per-user" },
  publishEnqueue: { limit: 30, windowMs: 60 * 60_000, scope: "per-user" },
  publishPerProviderPerDay: { limit: 50, windowMs: 24 * 60 * 60_000, scope: "per-user-provider" },
  analyticsQuery: { limit: 120, windowMs: 60 * 60_000, scope: "per-user" },
  webhookPerProvider: { limit: 600, windowMs: 60_000, scope: "per-provider" },
});

export const PUBLISH_JOB_POLICY = freezeDeep({
  maxAttempts: 5,
  baseBackoffMs: 30_000,
  maxBackoffMs: 30 * 60_000,
  jitterRatio: 0.25,
});

// ---------------------------------------------------------------------------
// Encoding + constant-time compare helpers
// ---------------------------------------------------------------------------

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export function base64UrlEncode(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = "";
  for (let i = 0; i < view.length; i += 0x8000) {
    binary += String.fromCharCode(...view.subarray(i, i + 0x8000));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function base64UrlDecode(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]*$/.test(value)) {
    throw new TypeError("invalid base64url value");
  }
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

const toBytes = (value) =>
  typeof value === "string" ? textEncoder.encode(value)
    : value instanceof Uint8Array ? value
      : new Uint8Array(value);

// Constant-time equality for equal-length inputs. Length mismatch returns
// false immediately (lengths of signatures/hashes are not secret here).
export function constantTimeEqual(a, b) {
  const left = toBytes(a);
  const right = toBytes(b);
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) diff |= left[i] ^ right[i];
  return diff === 0;
}

export function randomToken(byteLength = 32) {
  if (!Number.isSafeInteger(byteLength) || byteLength < 16 || byteLength > 64) {
    throw new RangeError("randomToken byteLength must be between 16 and 64");
  }
  return base64UrlEncode(globalThis.crypto.getRandomValues(new Uint8Array(byteLength)));
}

async function sha256Bytes(data) {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", toBytes(data));
  return new Uint8Array(digest);
}

export async function sha256Hex(data) {
  const bytes = await sha256Bytes(data);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ---------------------------------------------------------------------------
// HMAC signing (OAuth state + webhooks)
// ---------------------------------------------------------------------------

// Returns an async signer: (messageString) => base64url HMAC-SHA-256.
// The secret is injected by the Worker from its secret store.
export function createHmacSigner(secret) {
  if (typeof secret !== "string" || secret.length < 32) {
    throw new TypeError("HMAC secret must be a string of at least 32 characters (inject from Worker secrets)");
  }
  let keyPromise = null;
  return async (message) => {
    keyPromise ||= globalThis.crypto.subtle.importKey(
      "raw", textEncoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
    );
    const key = await keyPromise;
    const signature = await globalThis.crypto.subtle.sign("HMAC", key, textEncoder.encode(String(message)));
    return base64UrlEncode(new Uint8Array(signature));
  };
}

const resolveSigner = (signer) =>
  typeof signer === "function" ? signer
    : typeof signer === "string" ? createHmacSigner(signer)
      : null;

// ---------------------------------------------------------------------------
// OAuth state (signed, expiring, provider+user bound)
// ---------------------------------------------------------------------------

export const OAUTH_STATE_TTL_MS = 10 * 60_000;

// signer: async (message) => signatureString, or a secret string.
// Returns "v1.<base64url payload>.<signature>".
export async function createOAuthState(input, signer) {
  const sign = resolveSigner(signer);
  if (!sign) throw new TypeError("createOAuthState requires a signer function or secret string");
  const { provider, userId, redirectAfter = null, now = Date.now(), ttlMs = OAUTH_STATE_TTL_MS, nonce } = input || {};
  if (!isSupportedPlatform(provider)) throw new TypeError(`unsupported provider: ${String(provider).slice(0, 40)}`);
  if (typeof userId !== "string" || !userId) throw new TypeError("userId is required");
  if (!Number.isFinite(now) || !Number.isFinite(ttlMs) || ttlMs <= 0 || ttlMs > 30 * 60_000) {
    throw new RangeError("ttlMs must be positive and at most 30 minutes");
  }
  if (redirectAfter !== null && (typeof redirectAfter !== "string" || !redirectAfter.startsWith("/") || redirectAfter.startsWith("//"))) {
    throw new TypeError("redirectAfter must be a same-site path starting with a single /");
  }
  const payload = {
    provider,
    userId,
    redirectAfter,
    nonce: nonce || randomToken(24),
    iat: now,
    exp: now + ttlMs,
  };
  const body = `v1.${base64UrlEncode(textEncoder.encode(JSON.stringify(payload)))}`;
  return `${body}.${await sign(body)}`;
}

// Never throws on attacker-controlled input; returns { ok, reason?, payload? }.
export async function verifyOAuthState(state, signer, options = {}) {
  const sign = resolveSigner(signer);
  if (!sign) throw new TypeError("verifyOAuthState requires a signer function or secret string");
  const { now = Date.now(), expectedProvider = null, expectedUserId = null } = options;
  if (typeof state !== "string" || state.length > 4096) return { ok: false, reason: "malformed" };
  const parts = state.split(".");
  if (parts.length !== 3 || parts[0] !== "v1" || !parts[1] || !parts[2]) {
    return { ok: false, reason: "malformed" };
  }
  const body = `${parts[0]}.${parts[1]}`;
  const expectedSignature = await sign(body);
  if (!constantTimeEqual(expectedSignature, parts[2])) return { ok: false, reason: "bad_signature" };
  let payload;
  try {
    payload = JSON.parse(textDecoder.decode(base64UrlDecode(parts[1])));
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (!payload || typeof payload !== "object") return { ok: false, reason: "malformed" };
  if (!isSupportedPlatform(payload.provider) || typeof payload.userId !== "string" || !payload.userId) {
    return { ok: false, reason: "malformed" };
  }
  if (!Number.isFinite(payload.exp) || payload.exp <= now) return { ok: false, reason: "expired" };
  if (expectedProvider && payload.provider !== expectedProvider) return { ok: false, reason: "provider_mismatch" };
  if (expectedUserId && payload.userId !== expectedUserId) return { ok: false, reason: "user_mismatch" };
  return { ok: true, payload };
}

// ---------------------------------------------------------------------------
// PKCE (RFC 7636, S256 only)
// ---------------------------------------------------------------------------

export function generatePkceVerifier(byteLength = 48) {
  // 48 random bytes -> 64 base64url chars, inside the 43..128 RFC range.
  return randomToken(byteLength);
}

export async function pkceChallenge(verifier) {
  if (typeof verifier !== "string" || !/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) {
    throw new TypeError("PKCE verifier must be 43-128 unreserved characters");
  }
  return base64UrlEncode(await sha256Bytes(verifier));
}

export async function createPkcePair() {
  const verifier = generatePkceVerifier();
  return { verifier, challenge: await pkceChallenge(verifier), method: "S256" };
}

// ---------------------------------------------------------------------------
// Token encryption envelope (AES-256-GCM, injected key, versioned)
// ---------------------------------------------------------------------------
//
// Envelope: { v: 1, alg: "AES-256-GCM", keyId, iv, ciphertext }
// iv/ciphertext are base64url. The key is injected (CryptoKey, raw bytes,
// or base64/base64url string of 32 bytes) — this module never stores it.
// Bind ciphertext to its row with aad, e.g. `${userId}:${provider}`.

export async function importTokenEncryptionKey(keyMaterial) {
  if (keyMaterial && typeof keyMaterial === "object" && keyMaterial.type === "secret") return keyMaterial;
  let raw;
  if (typeof keyMaterial === "string") {
    try { raw = base64UrlDecode(keyMaterial); } catch { raw = null; }
    if (!raw || raw.length !== 32) {
      try { raw = Uint8Array.from(atob(keyMaterial), (c) => c.charCodeAt(0)); } catch { raw = null; }
    }
  } else if (keyMaterial instanceof Uint8Array || keyMaterial instanceof ArrayBuffer) {
    raw = toBytes(keyMaterial);
  }
  if (!raw || raw.length !== 32) {
    throw new TypeError("token encryption key must be 32 bytes (AES-256), base64/base64url encoded or raw");
  }
  return globalThis.crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function encryptToken(plaintext, keyMaterial, options = {}) {
  if (typeof plaintext !== "string" || !plaintext) throw new TypeError("plaintext token is required");
  const { aad = "", keyId = "v1" } = options;
  const key = await importTokenEncryptionKey(keyMaterial);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await globalThis.crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: textEncoder.encode(String(aad)) },
    key,
    textEncoder.encode(plaintext),
  );
  return {
    v: 1,
    alg: "AES-256-GCM",
    keyId: String(keyId),
    iv: base64UrlEncode(iv),
    ciphertext: base64UrlEncode(new Uint8Array(ciphertext)),
  };
}

// Throws on wrong key / tampered envelope / wrong AAD (GCM auth failure).
export async function decryptToken(envelope, keyMaterial, options = {}) {
  const parsed = typeof envelope === "string" ? JSON.parse(envelope) : envelope;
  if (!parsed || parsed.v !== 1 || parsed.alg !== "AES-256-GCM" || !parsed.iv || !parsed.ciphertext) {
    throw new TypeError("unsupported token envelope");
  }
  const { aad = "" } = options;
  const key = await importTokenEncryptionKey(keyMaterial);
  const plaintext = await globalThis.crypto.subtle.decrypt(
    { name: "AES-GCM", iv: base64UrlDecode(parsed.iv), additionalData: textEncoder.encode(String(aad)) },
    key,
    base64UrlDecode(parsed.ciphertext),
  );
  return textDecoder.decode(plaintext);
}

// ---------------------------------------------------------------------------
// Publish-job validation, idempotency, error classification, retry policy
// ---------------------------------------------------------------------------

const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
const MEDIA_KINDS = new Set(["image", "video", "carousel", "none"]);

export function validatePublishJob(input) {
  const errors = [];
  const job = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  const provider = getProvider(job.provider);
  if (!provider) errors.push({ field: "provider", code: "unsupported_provider" });
  if (provider && !provider.enabled) errors.push({ field: "provider", code: "provider_disabled_paid" });
  if (typeof job.userId !== "string" || !job.userId) errors.push({ field: "userId", code: "required" });
  if (typeof job.connectionId !== "string" || !job.connectionId) errors.push({ field: "connectionId", code: "required" });
  if (typeof job.postId !== "string" || !job.postId) errors.push({ field: "postId", code: "required" });

  const text = typeof job.text === "string" ? job.text : "";
  if (typeof job.text !== "string") errors.push({ field: "text", code: "required" });
  if (provider && text.length > provider.textLimit) {
    errors.push({ field: "text", code: "too_long", limit: provider.textLimit, actual: text.length });
  }
  if (job.provider === "youtube") {
    if (typeof job.title !== "string" || !job.title.trim()) errors.push({ field: "title", code: "required_for_youtube" });
    else if (job.title.length > 100) errors.push({ field: "title", code: "too_long", limit: 100, actual: job.title.length });
  } else if (job.title !== undefined && (typeof job.title !== "string" || job.title.length > 300)) {
    errors.push({ field: "title", code: "invalid" });
  }

  const mediaKind = job.mediaKind ?? "none";
  if (!MEDIA_KINDS.has(mediaKind)) errors.push({ field: "mediaKind", code: "invalid" });
  if (provider && mediaKind !== "none" && !provider.contentTypes.some((t) => t === mediaKind || (mediaKind === "video" && t === "reel"))) {
    errors.push({ field: "mediaKind", code: "unsupported_for_provider" });
  }
  const mediaAssetIds = job.mediaAssetIds ?? [];
  if (!Array.isArray(mediaAssetIds) || mediaAssetIds.length > 10
      || mediaAssetIds.some((id) => typeof id !== "string" || !id)) {
    errors.push({ field: "mediaAssetIds", code: "invalid" });
  }
  if (mediaKind !== "none" && Array.isArray(mediaAssetIds) && mediaAssetIds.length === 0) {
    errors.push({ field: "mediaAssetIds", code: "required_for_media" });
  }
  if (!text.trim() && mediaKind === "none") errors.push({ field: "text", code: "empty_post" });

  if (job.scheduledFor !== undefined && job.scheduledFor !== null) {
    const when = Date.parse(job.scheduledFor);
    if (!Number.isFinite(when)) errors.push({ field: "scheduledFor", code: "invalid_datetime" });
  }
  if (job.idempotencyKey !== undefined && (typeof job.idempotencyKey !== "string" || !IDEMPOTENCY_KEY_RE.test(job.idempotencyKey))) {
    errors.push({ field: "idempotencyKey", code: "invalid_format" });
  }

  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    errors: [],
    value: {
      provider: job.provider,
      userId: job.userId,
      connectionId: job.connectionId,
      postId: job.postId,
      title: job.title ?? null,
      text,
      mediaKind,
      mediaAssetIds: [...mediaAssetIds],
      scheduledFor: job.scheduledFor ?? null,
      idempotencyKey: job.idempotencyKey ?? null,
    },
  };
}

// Deterministic key: same user+post+provider+content => same key, so a
// retried enqueue collides on the DB unique constraint instead of
// double-posting. Content changes intentionally produce a new key.
export async function deriveIdempotencyKey(job) {
  const canonical = JSON.stringify([
    job?.userId ?? "", job?.postId ?? "", job?.provider ?? "",
    job?.title ?? "", job?.text ?? "", job?.mediaKind ?? "none",
    [...(job?.mediaAssetIds ?? [])].sort(),
  ]);
  return `ssj_${await sha256Hex(canonical)}`;
}

const ERROR_RULES = [
  { category: "auth_expired", retryable: false, action: "reconnect_required",
    test: (s, c, m) => s === 401 || /invalid_grant|token.*(expired|invalid)|unauthori[sz]ed|reauth/i.test(`${c} ${m}`) },
  { category: "permission_denied", retryable: false, action: "review_or_scope_required",
    test: (s, c, m) => s === 403 || /permission|scope|unaudited|app review|not approved/i.test(`${c} ${m}`) },
  { category: "rate_limited", retryable: true, action: "retry_after_backoff",
    test: (s, c, m) => s === 429 || /rate.?limit|too many requests|throttl/i.test(`${c} ${m}`) },
  { category: "quota_exceeded", retryable: true, action: "retry_next_quota_window",
    test: (s, c, m) => /quota|daily limit|usage limit/i.test(`${c} ${m}`) },
  { category: "duplicate_content", retryable: false, action: "mark_duplicate_no_retry",
    test: (s, c, m) => s === 409 || /duplicate|already (posted|published|exists)/i.test(`${c} ${m}`) },
  { category: "media_invalid", retryable: false, action: "fix_media_no_retry",
    test: (s, c, m) => /media|video|image|format|codec|aspect|duration/i.test(`${c} ${m}`) && (s === 400 || s === 422) },
  { category: "validation", retryable: false, action: "fix_payload_no_retry",
    test: (s) => s === 400 || s === 422 },
  { category: "provider_unavailable", retryable: true, action: "retry_after_backoff",
    test: (s, c, m) => s >= 500 || s === 0 || /timeout|network|econn|temporar/i.test(`${c} ${m}`) },
];

export function classifyProviderError(error = {}) {
  const status = Number.isSafeInteger(error.status) ? error.status : 0;
  const code = String(error.code ?? "");
  const message = String(error.message ?? "");
  const rule = ERROR_RULES.find((r) => r.test(status, code, message))
    || { category: "unknown", retryable: false, action: "dead_letter_review" };
  const retryAfterMs = Number.isFinite(error.retryAfterMs) && error.retryAfterMs > 0
    ? Math.min(error.retryAfterMs, 24 * 60 * 60_000) : null;
  return {
    category: rule.category,
    retryable: rule.retryable,
    action: rule.action,
    status,
    code: code.slice(0, 120) || null,
    retryAfterMs,
  };
}

// attempt is the attempt that just failed (1-based).
export function retryDecision({ attempt, error, now = Date.now(), random = Math.random } = {}) {
  const classified = error && error.category ? error : classifyProviderError(error || {});
  const safeAttempt = Number.isSafeInteger(attempt) && attempt > 0 ? attempt : 1;
  if (!classified.retryable) {
    return { shouldRetry: false, deadLetter: true, delayMs: null, nextAttemptAt: null, reason: classified.category };
  }
  if (safeAttempt >= PUBLISH_JOB_POLICY.maxAttempts) {
    return { shouldRetry: false, deadLetter: true, delayMs: null, nextAttemptAt: null, reason: "max_attempts_exceeded" };
  }
  const exponential = Math.min(
    PUBLISH_JOB_POLICY.baseBackoffMs * 2 ** (safeAttempt - 1),
    PUBLISH_JOB_POLICY.maxBackoffMs,
  );
  const jitter = exponential * PUBLISH_JOB_POLICY.jitterRatio * (random() * 2 - 1);
  const delayMs = Math.max(1000, Math.round(classified.retryAfterMs ?? (exponential + jitter)));
  return {
    shouldRetry: true,
    deadLetter: false,
    delayMs,
    nextAttemptAt: new Date(now + delayMs).toISOString(),
    reason: classified.category,
  };
}

// ---------------------------------------------------------------------------
// Webhook signature verification (HMAC-SHA-256 hex, constant-time)
// ---------------------------------------------------------------------------

export async function signWebhookPayload(payload, secret) {
  if (typeof secret !== "string" || secret.length < 16) {
    throw new TypeError("webhook secret must be a string of at least 16 characters (inject from Worker secrets)");
  }
  const key = await globalThis.crypto.subtle.importKey(
    "raw", textEncoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const signature = await globalThis.crypto.subtle.sign("HMAC", key, toBytes(payload));
  return [...new Uint8Array(signature)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Accepts "sha256=<hex>" or bare hex. Verify against the RAW request body,
// never a re-serialized JSON object.
export async function verifyWebhookSignature({ payload, signature, secret } = {}) {
  if (payload === undefined || payload === null || typeof signature !== "string" || !signature) return false;
  const provided = signature.trim().replace(/^sha256=/i, "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(provided)) return false;
  const expected = await signWebhookPayload(payload, secret);
  return constantTimeEqual(expected, provided);
}

// ---------------------------------------------------------------------------
// Analytics normalization (actual / estimated / unavailable — never invented)
// ---------------------------------------------------------------------------

const METRIC_ALIASES = freezeDeep({
  views: ["views", "view_count", "video_views", "impressions_views"],
  impressions: ["impressions", "impression_count", "reach_impressions"],
  reach: ["reach", "unique_views", "accounts_reached"],
  likes: ["likes", "like_count", "reactions", "digg_count"],
  comments: ["comments", "comment_count"],
  shares: ["shares", "share_count", "reposts", "retweets"],
  saves: ["saves", "save_count", "bookmarks", "favorites", "collect_count"],
  clicks: ["clicks", "click_count", "link_clicks", "outbound_clicks"],
  followers: ["followers", "follower_count", "subscribers", "subscriber_count"],
  watchTimeSeconds: ["watch_time_seconds", "watchTimeSeconds", "total_watch_time"],
});

export const ANALYTICS_METRICS = freezeDeep(Object.keys(METRIC_ALIASES));

// raw: provider payload object. options.estimatedMetrics: metric names the
// provider (or our pipeline) flags as estimates. Missing/null/non-numeric
// values become { value: null, quality: "unavailable" } — never 0, because
// 0 is a real measurement and "we don't know" is a different fact.
export function normalizeAnalyticsMetrics(provider, raw, options = {}) {
  if (!isSupportedPlatform(provider)) throw new TypeError(`unsupported provider: ${String(provider).slice(0, 40)}`);
  const source = raw && typeof raw === "object" ? raw : {};
  const estimated = new Set(options.estimatedMetrics || []);
  const metrics = {};
  for (const [metric, aliases] of Object.entries(METRIC_ALIASES)) {
    let value = null;
    for (const alias of aliases) {
      const candidate = source[alias];
      if (typeof candidate === "number" && Number.isFinite(candidate) && candidate >= 0) {
        value = candidate;
        break;
      }
    }
    metrics[metric] = value === null
      ? { value: null, quality: "unavailable" }
      : { value, quality: estimated.has(metric) ? "estimated" : "actual" };
  }
  return {
    provider,
    capturedAt: options.capturedAt || new Date().toISOString(),
    metrics,
  };
}

// ---------------------------------------------------------------------------
// Studio API payload validation (allowlist fields, caps, reject unknowns)
// ---------------------------------------------------------------------------

const PAYLOAD_SCHEMAS = {
  "post.create": {
    required: ["platforms", "text"],
    fields: {
      platforms: { type: "platforms" },
      text: { type: "string", max: 63206 },
      title: { type: "string", max: 300 },
      campaignId: { type: "string", max: 64 },
      brandProfileId: { type: "string", max: 64 },
      mediaAssetIds: { type: "stringArray", maxItems: 10, maxItem: 64 },
      hashtags: { type: "stringArray", maxItems: 30, maxItem: 100 },
    },
  },
  "post.schedule": {
    required: ["postId", "scheduledFor"],
    fields: {
      postId: { type: "string", max: 64 },
      scheduledFor: { type: "datetime" },
      timezone: { type: "string", max: 64 },
    },
  },
  "campaign.create": {
    required: ["name"],
    fields: {
      name: { type: "string", max: 160 },
      goal: { type: "string", max: 500 },
      brandProfileId: { type: "string", max: 64 },
      startsOn: { type: "string", max: 10 },
      endsOn: { type: "string", max: 10 },
    },
  },
  "brandProfile.upsert": {
    required: ["name"],
    fields: {
      name: { type: "string", max: 160 },
      voice: { type: "string", max: 2000 },
      audience: { type: "string", max: 1000 },
      websiteUrl: { type: "string", max: 500 },
      defaultHashtags: { type: "stringArray", maxItems: 30, maxItem: 100 },
      bannedWords: { type: "stringArray", maxItems: 100, maxItem: 100 },
    },
  },
  "publish.enqueue": {
    required: ["postId", "platforms"],
    fields: {
      postId: { type: "string", max: 64 },
      platforms: { type: "platforms" },
      scheduledFor: { type: "datetime" },
      idempotencyKey: { type: "string", max: 128 },
    },
  },
  "connect.start": {
    required: ["provider"],
    fields: {
      provider: { type: "platform" },
      redirectAfter: { type: "string", max: 500 },
    },
  },
  "analytics.query": {
    required: [],
    fields: {
      provider: { type: "platform" },
      postId: { type: "string", max: 64 },
      from: { type: "datetime" },
      to: { type: "datetime" },
    },
  },
};

export const STUDIO_PAYLOAD_KINDS = freezeDeep(Object.keys(PAYLOAD_SCHEMAS));

export function validateStudioPayload(kind, payload) {
  const schema = PAYLOAD_SCHEMAS[kind];
  if (!schema) return { ok: false, errors: [{ field: "kind", code: "unknown_payload_kind" }] };
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { ok: false, errors: [{ field: "payload", code: "must_be_object" }] };
  }
  const errors = [];
  for (const key of Object.keys(payload)) {
    if (!(key in schema.fields)) errors.push({ field: key, code: "unknown_field" });
  }
  for (const field of schema.required) {
    if (payload[field] === undefined || payload[field] === null || payload[field] === "") {
      errors.push({ field, code: "required" });
    }
  }
  const value = {};
  for (const [field, rule] of Object.entries(schema.fields)) {
    const raw = payload[field];
    if (raw === undefined) continue;
    if (rule.type === "string") {
      if (typeof raw !== "string" || raw.length > rule.max) errors.push({ field, code: "invalid_string", max: rule.max });
      else value[field] = raw;
    } else if (rule.type === "stringArray") {
      if (!Array.isArray(raw) || raw.length > rule.maxItems
          || raw.some((item) => typeof item !== "string" || item.length > rule.maxItem)) {
        errors.push({ field, code: "invalid_string_array" });
      } else value[field] = [...raw];
    } else if (rule.type === "platform") {
      if (!isSupportedPlatform(raw)) errors.push({ field, code: "unsupported_platform" });
      else value[field] = raw;
    } else if (rule.type === "platforms") {
      if (!Array.isArray(raw) || raw.length === 0 || raw.length > PROVIDER_IDS.length
          || raw.some((p) => !isSupportedPlatform(p)) || new Set(raw).size !== raw.length) {
        errors.push({ field, code: "invalid_platforms" });
      } else value[field] = [...raw];
    } else if (rule.type === "datetime") {
      if (typeof raw !== "string" || !Number.isFinite(Date.parse(raw))) errors.push({ field, code: "invalid_datetime" });
      else value[field] = raw;
    }
  }
  // Per-platform text cap for post creation (strictest selected platform).
  if (kind === "post.create" && value.platforms && typeof value.text === "string") {
    for (const platform of value.platforms) {
      if (value.text.length > PLATFORM_TEXT_LIMITS[platform]) {
        errors.push({ field: "text", code: "too_long_for_platform", platform, limit: PLATFORM_TEXT_LIMITS[platform] });
      }
    }
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, errors: [], value };
}

// ---------------------------------------------------------------------------
// Honest provider status payload for GET /api/social-studio/providers
// ---------------------------------------------------------------------------
//
// configuredProviders = providers whose app credentials exist in Worker
// secrets (coordinator passes booleans derived from env presence — never
// the values). Even a configured provider stays "blocked" here until its
// review gate passes AND a real connection row exists; this payload has
// no connection data, so connected/canPublish are always false.

export function buildProvidersStatusPayload(options = {}) {
  const configured = new Set(options.configuredProviders || []);
  return {
    generatedAt: options.now ? new Date(options.now).toISOString() : new Date().toISOString(),
    phase: "phase-b-prepared",
    disclaimer:
      "No social account is connected through Social Studio yet. " +
      "Providers unlock only after their official review gates pass and a user connects an account.",
    providers: SOCIAL_STUDIO_PROVIDERS.map((provider) => ({
      id: provider.id,
      label: provider.label,
      paid: provider.paid,
      enabled: provider.enabled,
      liveStatus: "blocked",
      blockedReason: provider.blockedReason,
      credentialsConfigured: configured.has(provider.id),
      connected: false,
      canPublish: false,
      scopes: [...provider.scopes],
      reviewGates: [...provider.reviewGates],
      contentTypes: [...provider.contentTypes],
      textLimit: provider.textLimit,
    })),
  };
}
