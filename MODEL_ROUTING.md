# JEVEXA Model Routing & Tier Configuration

This document defines the exact environment toggles that ensure paid tiers (`Lite`, `Pro`, `Max`, `Ultra`) map to distinct, intentional provider models instead of collapsing onto `openrouter/free`.

## Environment / Secret Toggles (Cloudflare Worker)

| Variable | Recommended Value | Effect |
| --- | --- | --- |
| `AI_PRIMARY_PROVIDER` | `gemini` (or unset) | Routes `Pro`, `Max`, `Ultra`, and web-search chats to Gemini first; `Lite` prefers Groq/Gemini fast models. |
| `OPENROUTER_FREE_ONLY` | `true` | Keeps **guest, free-plan, and support** traffic strictly on `openrouter/free` so unbilled traffic cannot spend OpenRouter credits. Signed-in **tools** bypass it by plan (`openRouterFreeOnlyForPlan`, Lite and above, when `OPENROUTER_PAID_TIERS_ENABLED=true`). **Chat** routing is by engine tier (`resolveOpenRouterTierRouting`): only `pro`/`max`/`ultra` tiers bypass, so a paying Lite/Pro-plan user on the Core (`lite`) engine whose cascade reaches OpenRouter still runs `openrouter/free` — see owner decisions below. |
| `OPENROUTER_PAID_TIERS_ENABLED` | `true` — set in `wrangler.jsonc` 2026-12-23; **owner must keep OpenRouter balance funded**, otherwise paid-tier OpenRouter calls fail over to other providers/free | Allows **paid tiers (`Pro`, `Max`, `Ultra`)** to bypass `OPENROUTER_FREE_ONLY` and route to their distinct paid OpenRouter models + fallbacks below. |
| `OPENROUTER_MODEL_LITE` | _(optional override)_ | Overrides `meta-llama/llama-3.1-8b-instruct` |
| `OPENROUTER_MODEL_PRO` | _(optional override)_ | Overrides `google/gemini-3.5-flash-lite` |
| `OPENROUTER_MODEL_MAX` | _(optional override)_ | Overrides `anthropic/claude-sonnet-4.6` |
| `OPENROUTER_MODEL_ULTRA` | _(optional override)_ | Overrides `anthropic/claude-sonnet-4.6` |
| `GEMINI_MODEL` | _(optional global override)_ | Overrides per-tier Gemini model cascade (omit in production to preserve tier differentiation). |

## Per-Tier OpenRouter Routing Matrix (`resolveOpenRouterTierRouting`)

| Tier | Primary Model | Fallback Model | Behavior when `OPENROUTER_FREE_ONLY=true` |
| --- | --- | --- | --- |
| Guest / `lite` | `meta-llama/llama-3.1-8b-instruct` | `google/gemini-3.5-flash-lite` | Uses `openrouter/free` |
| `pro` | `google/gemini-3.5-flash-lite` | `openai/gpt-4o-mini` | Uses `openrouter/free` **unless** `OPENROUTER_PAID_TIERS_ENABLED=true` |
| `max` | `anthropic/claude-sonnet-4.6` | `openai/gpt-4o` | Uses `openrouter/free` **unless** `OPENROUTER_PAID_TIERS_ENABLED=true` |
| `ultra` | `anthropic/claude-sonnet-4.6` | `google/gemini-2.5-pro` | Uses `openrouter/free` **unless** `OPENROUTER_PAID_TIERS_ENABLED=true` |

## Per-Tier Gemini Routing Matrix (`getGeminiModelsForTier`)

- **Lite / Free (Fast):** `gemini-3.5-flash-lite` → `gemini-3.1-flash-lite`
- **Pro (Smart):** `gemini-3.8-flash` → `gemini-3.5-flash-lite` → `gemini-3.1-flash-lite`
- **Max (Deep):** Gemini leg `gemini-3.8-flash` → `gemini-3.5-flash-lite` → `gemini-3.1-flash-lite` (search-grounding/fallback; non-search primary is Claude Sonnet 4.6 via OpenRouter)
- **Ultra (Expert):** `gemini-4-carbon` → `gemini-3.8-flash` → `gemini-3.5-flash-lite`

E-01 (2027-01-02): each engine tier has a distinct primary. Residual
fallback overlap (honest): Deep/Expert share the OpenRouter primary
`anthropic/claude-sonnet-4.6`, and Smart's OpenRouter primary equals
Fast's Gemini model (`google/gemini-3.5-flash-lite`) — differentiation
depends on the primary leg succeeding; silent-demotion tracing
(`actualModel`/`modelMismatch`) makes any fallback visible in traces.

## Fallback Reliability (Remediation A, 2026-12-28)

- One shared attempt budget + cascade deadline per request across providers (chat 8 attempts/120s, guest 6/60s, signed-in tools 8/90s, support 6/90s). The deadline only gates starting a new attempt; in-flight generation keeps its provider timeout.
- Bounded `Retry-After`/backoff+jitter before intra-provider failover (wait cap 1.5s; a longer provider-requested wait stops intra-provider retry and lets the cross-provider cascade proceed).
- Safety rejections (explicit classification for Gemini/Groq/OpenRouter) never fail over to another model/provider and never trip the circuit breaker. HTTP 402/auth stop intra-provider model failover (account problem) but allow cross-provider cascade. No intra-provider failover after a full timeout.
- Attempt traces record `failureKind`, bounded `retryAfterMs`, `actualModel` and `modelMismatch` (silent-demotion observability). Success responses carry additive `generation_mode`/`provider`/`model`; deterministic fallbacks are labelled `deterministic`, never AI.
- **B07 guard:** Ultra OpenRouter fallback stays pinned to `google/gemini-2.5-pro`. Its exact ID was absent from the public OpenRouter catalog checked 2026-12-28 (only compare/`:batch` found) while the model page still exists, so retirement is **not proven** and callability is **not proven**. Do not silently change/downgrade it: an invalid-model response is now traced as `invalid_model`. Next step is an authenticated OpenRouter catalog/generation check after January funding; if absent, the owner chooses a margin-checked replacement preserving Ultra intent.

## Image Generation Catalog Retirement Notice (`LO-06`)

Public image generation remains disabled unless explicitly enabled via Worker config. When enabled, `gemini-2.5-flash-image` / `google/gemini-2.5-flash-image` is scheduled for retirement on **March 15, 2027**; plan migration of remaining Lite image defaults to `gemini-3.1-flash-lite-image` / `gemini-3.1-flash-image` before that date.

## Gateway Remediation B (2026-12-28)

- Streaming actual-model capture: Gemini `modelVersion` and Groq/OpenRouter `model` are recorded from stream chunks into the attempt trace (`actualModel`/`modelMismatch`) and returned as `actualModelUsed`/`modelMismatch`, matching the non-streaming paths. `actualModelUsed` is the provider-confirmed model, falling back to the requested model only when the provider reported none.
- Gemini stream safety: `promptFeedback.blockReason` and block finish reasons (`PROHIBITED_CONTENT`, `BLOCKLIST`, `SPII`, `IMAGE_SAFETY`, `IMAGE_PROHIBITED_CONTENT`, `SAFETY`) are `safety_blocked` with no model/provider failover. Partial text emitted before a safety finish is also `safety_blocked` (0 charged, reservation released), consistently across providers and streaming/non-streaming; a safety rejection is never routed around.
- SSE error chunks: a mid-stream `error` object is classified like the equivalent HTTP error (safety = no failover; 402/auth = stop intra-provider; invalid-model traced; 429/5xx = bounded failover) instead of reading as an empty stream.
- OpenRouter streaming sends `stream_options: { include_usage: true }` (Groq already did) so settlement uses measured usage instead of a char estimate; string-or-parts delta content is read on both.
- Circuit breaker: tool/guest/support cascades now use the same per-isolate breaker discipline as chat (skip after 10 consecutive 429/5xx/timeout/network failures for 20s, single half-open probe, neutral exits free the probe). Fail-open is preserved: when every provider the cascade can actually run (keyed, or the caller's explicit list — OCR with an attached file is Gemini-only) is open, the attempt still runs.
- Reserve-fallback hold adoption: when a primary credit reserve outcome is ambiguous (fetch throw / HTTP 5xx — it may have committed with its response lost) and the fallback reserve reports duplicate, the committed hold is read back and adopted when it is provably this execution's (reserved, expected service key, fresh, unexpired, amounts matching). Chat shape validation and the under-hold guard still run on adopted holds. A definitive primary rejection never adopts, so a concurrent duplicate execution's hold is never taken or released.
- Paid-tier fallback notice copy no longer names a provider, so the frontend notice filter no longer replaces the disclosure with a failure message under a successful reply.

## Owner Decisions — Documented, Unchanged (2026-12-28)

These are pricing/model/policy decisions for the owner. Remediation B changed none of them:

1. **Downgrade charging / silent fallback:** charges always use the requested engine multiplier (1/2.5/5/8) even when fallback lands on a weaker or free model, and fallback is not rendered in the UI. Options: disclose fallback in UI, reprice on fallback (billing change), or adopt engine-level pricing explicitly in Terms/pricing copy.
2. **Lite/Fast free-router asymmetry:** chat Fast (`lite` tier) reaching OpenRouter runs `openrouter/free` even for paying plans, while signed-in tools bypass free-only by plan. Options: route chat by plan like tools (more provider spend), or keep and disclose.
3. **Model replacement:** Ultra OpenRouter fallback `google/gemini-2.5-pro` stays pinned (see B07 guard above) pending an authenticated check after January funding and an owner margin-checked replacement.
4. **Max/Ultra differentiation:** since E-01 Max and Ultra no longer share a Gemini chain (Deep Gemini leg starts `gemini-3.8-flash`, Expert `gemini-4-carbon`); they still share the OpenRouter primary `anthropic/claude-sonnet-4.6`. Ultra also differs by Extended reasoning and higher caps. Product decision.
