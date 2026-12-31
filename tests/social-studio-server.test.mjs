import test from "node:test";
import assert from "node:assert/strict";
import {
  SOCIAL_STUDIO_PROVIDERS, PROVIDER_IDS, getProvider, isSupportedPlatform,
  createOAuthState, verifyOAuthState, createPkcePair, pkceChallenge,
  encryptToken, decryptToken, importTokenEncryptionKey, base64UrlEncode,
  validatePublishJob, deriveIdempotencyKey, classifyProviderError, retryDecision,
  signWebhookPayload, verifyWebhookSignature, normalizeAnalyticsMetrics,
  validateStudioPayload, buildProvidersStatusPayload, constantTimeEqual,
} from "../social-studio-server.mjs";

// Test-only fixtures. These are not real credentials and must never be
// reused outside this file.
const TEST_SECRET = "test-only-oauth-state-secret-0123456789abcdef";
const TEST_KEY_BYTES = new Uint8Array(32).fill(7);
const TEST_KEY_B64URL = base64UrlEncode(TEST_KEY_BYTES);
const WRONG_KEY_B64URL = base64UrlEncode(new Uint8Array(32).fill(9));

test("registry covers all seven providers, X paid and disabled, all blocked", () => {
  assert.deepEqual([...PROVIDER_IDS].sort(),
    ["linkedin", "meta", "pinterest", "threads", "tiktok", "x", "youtube"]);
  for (const provider of SOCIAL_STUDIO_PROVIDERS) {
    assert.equal(provider.liveStatus, "blocked", provider.id);
    assert.ok(provider.blockedReason.length > 20, provider.id);
    assert.ok(provider.scopes.length > 0, provider.id);
    assert.ok(provider.endpoints.authorize.startsWith("https://"), provider.id);
    assert.ok(provider.endpoints.apiBase.startsWith("https://"), provider.id);
    assert.ok(provider.reviewGates.length > 0, provider.id);
  }
  const x = getProvider("x");
  assert.equal(x.paid, true);
  assert.equal(x.enabled, false);
  assert.ok(getProvider("meta").scopes.includes("pages_manage_posts"));
  assert.ok(getProvider("meta").scopes.includes("instagram_content_publish"));
  assert.ok(getProvider("threads").scopes.includes("threads_content_publish"));
  assert.ok(getProvider("tiktok").scopes.includes("video.publish"));
  assert.ok(getProvider("linkedin").scopes.includes("w_member_social"));
  assert.ok(getProvider("youtube").scopes.some((s) => s.endsWith("youtube.upload")));
  assert.ok(getProvider("pinterest").scopes.includes("pins:write"));
  assert.equal(getProvider("myspace"), null);
  assert.equal(isSupportedPlatform("meta"), true);
  assert.equal(isSupportedPlatform("myspace"), false);
});

test("OAuth state round-trips and binds provider + user", async () => {
  const now = 1_800_000_000_000;
  const state = await createOAuthState(
    { provider: "meta", userId: "user-1", redirectAfter: "/studio", now }, TEST_SECRET);
  const verified = await verifyOAuthState(state, TEST_SECRET,
    { now: now + 1000, expectedProvider: "meta", expectedUserId: "user-1" });
  assert.equal(verified.ok, true);
  assert.equal(verified.payload.provider, "meta");
  assert.equal(verified.payload.redirectAfter, "/studio");
  assert.ok(verified.payload.nonce.length >= 24);

  const wrongProvider = await verifyOAuthState(state, TEST_SECRET, { now, expectedProvider: "tiktok" });
  assert.deepEqual([wrongProvider.ok, wrongProvider.reason], [false, "provider_mismatch"]);
  const wrongUser = await verifyOAuthState(state, TEST_SECRET, { now, expectedUserId: "user-2" });
  assert.deepEqual([wrongUser.ok, wrongUser.reason], [false, "user_mismatch"]);
});

test("OAuth state rejects tampering, wrong secret, expiry, and garbage", async () => {
  const now = 1_800_000_000_000;
  const state = await createOAuthState({ provider: "linkedin", userId: "user-1", now, ttlMs: 60_000 }, TEST_SECRET);
  const [v, body, sig] = state.split(".");
  const tamperedBody = `${v}.${body.slice(0, -2)}AA.${sig}`;
  assert.equal((await verifyOAuthState(tamperedBody, TEST_SECRET, { now })).reason, "bad_signature");
  const tamperedSig = `${v}.${body}.${sig.slice(0, -2)}AA`;
  assert.equal((await verifyOAuthState(tamperedSig, TEST_SECRET, { now })).ok, false);
  assert.equal((await verifyOAuthState(state, "another-test-secret-0123456789abcdef00", { now })).reason, "bad_signature");
  assert.equal((await verifyOAuthState(state, TEST_SECRET, { now: now + 60_001 })).reason, "expired");
  for (const garbage of ["", "nope", "v1..", "v2.abc.def", null, 42, "x".repeat(5000)]) {
    assert.equal((await verifyOAuthState(garbage, TEST_SECRET, { now })).ok, false);
  }
  await assert.rejects(createOAuthState({ provider: "myspace", userId: "u" }, TEST_SECRET), TypeError);
  await assert.rejects(
    createOAuthState({ provider: "meta", userId: "u", redirectAfter: "//evil.example" }, TEST_SECRET), TypeError);
  await assert.rejects(createOAuthState({ provider: "meta", userId: "u" }, "short"), TypeError);
});

test("OAuth state accepts an injected signer function", async () => {
  const signer = async (message) => `sig-${message.length}`;
  const state = await createOAuthState({ provider: "pinterest", userId: "u1" }, signer);
  assert.equal((await verifyOAuthState(state, signer)).ok, true);
  assert.equal((await verifyOAuthState(state, async () => "sig-1")).ok, false);
});

test("PKCE pair is S256 and verifier-shaped; challenge is deterministic", async () => {
  const { verifier, challenge, method } = await createPkcePair();
  assert.equal(method, "S256");
  assert.match(verifier, /^[A-Za-z0-9\-._~]{43,128}$/);
  assert.equal(await pkceChallenge(verifier), challenge);
  assert.notEqual(await pkceChallenge(`${verifier}x`), challenge);
  // RFC 7636 appendix B test vector.
  assert.equal(
    await pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
    "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  await assert.rejects(pkceChallenge("too-short"), TypeError);
});

test("token encryption round-trips, randomizes IV, and fails on wrong key/AAD/tamper", async () => {
  const aad = "user-1:meta";
  const envelope = await encryptToken("fake-access-token-value", TEST_KEY_B64URL, { aad, keyId: "test-v1" });
  assert.equal(envelope.v, 1);
  assert.equal(envelope.alg, "AES-256-GCM");
  assert.equal(envelope.keyId, "test-v1");
  assert.ok(!JSON.stringify(envelope).includes("fake-access-token-value"));
  assert.equal(await decryptToken(envelope, TEST_KEY_B64URL, { aad }), "fake-access-token-value");
  assert.equal(await decryptToken(JSON.stringify(envelope), TEST_KEY_BYTES, { aad }), "fake-access-token-value");

  const second = await encryptToken("fake-access-token-value", TEST_KEY_B64URL, { aad });
  assert.notEqual(second.iv, envelope.iv);
  assert.notEqual(second.ciphertext, envelope.ciphertext);

  await assert.rejects(decryptToken(envelope, WRONG_KEY_B64URL, { aad }));
  await assert.rejects(decryptToken(envelope, TEST_KEY_B64URL, { aad: "user-2:meta" }));
  const tampered = { ...envelope, ciphertext: `${envelope.ciphertext.slice(0, -2)}AA` };
  await assert.rejects(decryptToken(tampered, TEST_KEY_B64URL, { aad }));
  await assert.rejects(encryptToken("x", "not-a-32-byte-key"), TypeError);
  const cryptoKey = await importTokenEncryptionKey(TEST_KEY_B64URL);
  const viaKey = await encryptToken("fake-refresh", cryptoKey, { aad });
  assert.equal(await decryptToken(viaKey, cryptoKey, { aad }), "fake-refresh");
});

const validJob = {
  provider: "meta", userId: "user-1", connectionId: "conn-1", postId: "post-1",
  text: "Hello from JEVEXA", mediaKind: "image", mediaAssetIds: ["asset-1"],
};

test("publish job validation accepts a valid job and rejects bad ones", () => {
  const ok = validatePublishJob(validJob);
  assert.equal(ok.ok, true);
  assert.equal(ok.value.provider, "meta");

  const cases = [
    [{ ...validJob, provider: "myspace" }, "unsupported_provider"],
    [{ ...validJob, provider: "x" }, "provider_disabled_paid"],
    [{ ...validJob, userId: "" }, "required"],
    [{ ...validJob, text: "y".repeat(501), provider: "threads", mediaKind: "none", mediaAssetIds: [] }, "too_long"],
    [{ ...validJob, text: "   ", mediaKind: "none", mediaAssetIds: [] }, "empty_post"],
    [{ ...validJob, mediaAssetIds: [] }, "required_for_media"],
    [{ ...validJob, provider: "youtube", mediaKind: "video" }, "required_for_youtube"],
    [{ ...validJob, provider: "youtube", mediaKind: "video", title: "t".repeat(101) }, "too_long"],
    [{ ...validJob, scheduledFor: "not-a-date" }, "invalid_datetime"],
    [{ ...validJob, idempotencyKey: "bad key!" }, "invalid_format"],
  ];
  for (const [job, code] of cases) {
    const result = validatePublishJob(job);
    assert.equal(result.ok, false, JSON.stringify(job).slice(0, 80));
    assert.ok(result.errors.some((e) => e.code === code), `${code} in ${JSON.stringify(result.errors)}`);
  }
  const yt = validatePublishJob({ ...validJob, provider: "youtube", mediaKind: "video", title: "Launch" });
  assert.equal(yt.ok, true);
});

test("idempotency key is deterministic per content and changes with content", async () => {
  const a = await deriveIdempotencyKey(validJob);
  const b = await deriveIdempotencyKey({ ...validJob, mediaAssetIds: ["asset-1"] });
  const c = await deriveIdempotencyKey({ ...validJob, text: "Different text" });
  const d = await deriveIdempotencyKey({ ...validJob, provider: "linkedin" });
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.notEqual(a, d);
  assert.match(a, /^ssj_[0-9a-f]{64}$/);
  assert.equal(validatePublishJob({ ...validJob, idempotencyKey: a }).ok, true);
});

test("provider error classification and retry/dead-letter decisions", () => {
  assert.equal(classifyProviderError({ status: 401 }).category, "auth_expired");
  assert.equal(classifyProviderError({ status: 403, message: "unaudited client" }).category, "permission_denied");
  assert.equal(classifyProviderError({ status: 429 }).category, "rate_limited");
  assert.equal(classifyProviderError({ status: 400, code: "quotaExceeded" }).category, "quota_exceeded");
  assert.equal(classifyProviderError({ status: 409 }).category, "duplicate_content");
  assert.equal(classifyProviderError({ status: 400, message: "invalid video format" }).category, "media_invalid");
  assert.equal(classifyProviderError({ status: 422 }).category, "validation");
  assert.equal(classifyProviderError({ status: 503 }).category, "provider_unavailable");
  assert.equal(classifyProviderError({ status: 418 }).category, "unknown");
  assert.equal(classifyProviderError({ status: 401 }).retryable, false);
  assert.equal(classifyProviderError({ status: 429 }).retryable, true);

  const now = 1_800_000_000_000;
  const retry = retryDecision({ attempt: 1, error: { status: 503 }, now, random: () => 0.5 });
  assert.equal(retry.shouldRetry, true);
  assert.equal(retry.deadLetter, false);
  assert.equal(retry.delayMs, 30_000);
  assert.equal(Date.parse(retry.nextAttemptAt), now + 30_000);

  const later = retryDecision({ attempt: 3, error: { status: 503 }, now, random: () => 0.5 });
  assert.equal(later.delayMs, 120_000);

  const honored = retryDecision({ attempt: 1, error: { status: 429, retryAfterMs: 90_000 }, now });
  assert.equal(honored.delayMs, 90_000);

  const exhausted = retryDecision({ attempt: 5, error: { status: 503 }, now });
  assert.deepEqual([exhausted.shouldRetry, exhausted.deadLetter, exhausted.reason],
    [false, true, "max_attempts_exceeded"]);

  const fatal = retryDecision({ attempt: 1, error: { status: 401 }, now });
  assert.deepEqual([fatal.shouldRetry, fatal.deadLetter], [false, true]);
});

test("webhook signature verify accepts valid and rejects tampered/wrong-secret", async () => {
  const secret = "test-only-webhook-secret-0123456789";
  const payload = JSON.stringify({ type: "post.published", id: "evt-1" });
  const signature = await signWebhookPayload(payload, secret);
  assert.match(signature, /^[0-9a-f]{64}$/);
  assert.equal(await verifyWebhookSignature({ payload, signature, secret }), true);
  assert.equal(await verifyWebhookSignature({ payload, signature: `sha256=${signature}`, secret }), true);
  assert.equal(await verifyWebhookSignature({ payload: `${payload} `, signature, secret }), false);
  assert.equal(await verifyWebhookSignature({ payload, signature, secret: "wrong-test-secret-0123456789abcd" }), false);
  assert.equal(await verifyWebhookSignature({ payload, signature: "zz", secret }), false);
  assert.equal(await verifyWebhookSignature({ payload, signature: "", secret }), false);
  assert.equal(await verifyWebhookSignature({}), false);
});

test("analytics normalization tags actual/estimated/unavailable and never invents zeros", () => {
  const normalized = normalizeAnalyticsMetrics("meta",
    { impressions: 1200, like_count: 34, comments: null, shares: "many" },
    { estimatedMetrics: ["impressions"], capturedAt: "2026-12-31T00:00:00.000Z" });
  assert.equal(normalized.provider, "meta");
  assert.deepEqual(normalized.metrics.impressions, { value: 1200, quality: "estimated" });
  assert.deepEqual(normalized.metrics.likes, { value: 34, quality: "actual" });
  assert.deepEqual(normalized.metrics.comments, { value: null, quality: "unavailable" });
  assert.deepEqual(normalized.metrics.shares, { value: null, quality: "unavailable" });
  assert.deepEqual(normalized.metrics.views, { value: null, quality: "unavailable" });
  const zero = normalizeAnalyticsMetrics("tiktok", { view_count: 0 });
  assert.deepEqual(zero.metrics.views, { value: 0, quality: "actual" });
  assert.throws(() => normalizeAnalyticsMetrics("myspace", {}), TypeError);
});

test("studio payload validation enforces allowlists, caps, and platform limits", () => {
  const ok = validateStudioPayload("post.create",
    { platforms: ["meta", "linkedin"], text: "Launch day", hashtags: ["#JEVEXA"] });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.value.platforms, ["meta", "linkedin"]);

  const unknown = validateStudioPayload("post.create",
    { platforms: ["meta"], text: "hi", accessToken: "should-not-be-here" });
  assert.equal(unknown.ok, false);
  assert.ok(unknown.errors.some((e) => e.field === "accessToken" && e.code === "unknown_field"));

  const badPlatform = validateStudioPayload("post.create", { platforms: ["myspace"], text: "hi" });
  assert.equal(badPlatform.ok, false);
  const dupPlatform = validateStudioPayload("post.create", { platforms: ["meta", "meta"], text: "hi" });
  assert.equal(dupPlatform.ok, false);
  const tooLong = validateStudioPayload("post.create", { platforms: ["x"], text: "y".repeat(281) });
  assert.ok(tooLong.errors.some((e) => e.code === "too_long_for_platform" && e.platform === "x"));
  const missing = validateStudioPayload("campaign.create", {});
  assert.ok(missing.errors.some((e) => e.field === "name" && e.code === "required"));
  const badKind = validateStudioPayload("admin.deleteEverything", {});
  assert.equal(badKind.ok, false);
  const schedule = validateStudioPayload("post.schedule",
    { postId: "post-1", scheduledFor: "2027-01-01T10:00:00.000Z", timezone: "Asia/Karachi" });
  assert.equal(schedule.ok, true);
  const badDate = validateStudioPayload("post.schedule", { postId: "p", scheduledFor: "tomorrow-ish" });
  assert.equal(badDate.ok, false);
});

test("providers status payload is honest: all blocked, none connected, X paid", () => {
  const payload = buildProvidersStatusPayload({ configuredProviders: ["meta", "youtube"], now: 1_800_000_000_000 });
  assert.equal(payload.providers.length, 7);
  for (const provider of payload.providers) {
    assert.equal(provider.liveStatus, "blocked", provider.id);
    assert.equal(provider.connected, false, provider.id);
    assert.equal(provider.canPublish, false, provider.id);
    assert.ok(provider.blockedReason.length > 20, provider.id);
  }
  const byId = Object.fromEntries(payload.providers.map((p) => [p.id, p]));
  assert.equal(byId.meta.credentialsConfigured, true);
  assert.equal(byId.tiktok.credentialsConfigured, false);
  assert.equal(byId.x.paid, true);
  assert.equal(byId.x.enabled, false);
  assert.match(payload.disclaimer, /No social account is connected/);
  // Even claiming every credential is configured cannot fake a connection.
  const all = buildProvidersStatusPayload({ configuredProviders: [...PROVIDER_IDS] });
  assert.ok(all.providers.every((p) => p.connected === false && p.canPublish === false));
});

test("constantTimeEqual basics", () => {
  assert.equal(constantTimeEqual("abc", "abc"), true);
  assert.equal(constantTimeEqual("abc", "abd"), false);
  assert.equal(constantTimeEqual("abc", "abcd"), false);
  assert.equal(constantTimeEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2])), true);
});
