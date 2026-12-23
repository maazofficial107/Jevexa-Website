import assert from "node:assert/strict";

export function settledUsage(options, initial = 100) {
  const {p_metadata: meta, p_usage_tokens: tokens} = JSON.parse(options.body);
  assert.ok(Number.isInteger(tokens) && tokens >= 0);
  assert.ok(Number.isFinite(meta.charged_credits) && meta.charged_credits >= 0.1);
  return Response.json({ok: true, status: "settled", charged_credits: meta.charged_credits,
    balance: Number((initial - meta.charged_credits).toFixed(2))});
}

export const verification = {
  TURNSTILE_ENABLED: "true", TURNSTILE_PRODUCTION_ENABLED: "true",
  TURNSTILE_SITE_KEY: "fixture-public", TURNSTILE_SECRET_KEY: "fixture-private"
};

export function guestGuard(hostname = "jevexa.test") {
  const buckets = new Map();
  return (url, options) => {
    if (url.hostname === "challenges.cloudflare.com") {
      return Response.json({success: true, action: "chat", hostname});
    }
    if (url.pathname.endsWith("/jevexa_guest_release")) {
      const {p_hash, p_tool} = JSON.parse(options.body);
      const counts = buckets.get(p_hash);
      if (counts && counts[p_tool] > 0) counts[p_tool]--;
      return Response.json({ok: true, released: true});
    }
    if (url.pathname.endsWith("/jevexa_guest_limit")) {
      const {p_hash, p_tool} = JSON.parse(options.body);
      assert.match(p_hash, /^[0-9a-f]{64}$/);
      const counts = buckets.get(p_hash) || {chat: 0, content: 0, startedAt: Date.now()};
      buckets.set(p_hash, counts);
      if (p_tool !== "status" && ++counts[p_tool] > 3) {
        counts[p_tool] = 3;
        return Response.json({denied: true, startedAt: counts.startedAt});
      }
      return Response.json(counts);
    }
  };
}
