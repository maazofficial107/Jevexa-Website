# JEVEXA Model Routing & Tier Configuration

This document defines the exact environment toggles that ensure paid tiers (`Lite`, `Pro`, `Max`, `Ultra`) map to distinct, intentional provider models instead of collapsing onto `openrouter/free`.

## Environment / Secret Toggles (Cloudflare Worker)

| Variable | Recommended Value | Effect |
| --- | --- | --- |
| `AI_PRIMARY_PROVIDER` | `gemini` (or unset) | Routes `Pro`, `Max`, `Ultra`, and web-search chats to Gemini first; `Lite` prefers Groq/Gemini fast models. |
| `OPENROUTER_FREE_ONLY` | `true` | Keeps **guest, free-plan, and support** traffic strictly on `openrouter/free` so unbilled traffic cannot spend OpenRouter credits. Paying plans (Lite and above) bypass it when `OPENROUTER_PAID_TIERS_ENABLED=true`, in chat and signed-in tools alike (`openRouterFreeOnlyForPlan`). |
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

- **Lite / Free:** `gemini-3.5-flash-lite` → `gemini-3.1-flash-lite`
- **Pro:** `gemini-3.5-flash-lite` → `gemini-3.8-flash` → `gemini-3.1-flash-lite`
- **Max / Ultra:** `gemini-4-carbon` → `gemini-3.8-flash` → `gemini-3.5-flash-lite`

## Image Generation Catalog Retirement Notice (`LO-06`)

Public image generation remains disabled unless explicitly enabled via Worker config. When enabled, `gemini-2.5-flash-image` / `google/gemini-2.5-flash-image` is scheduled for retirement on **March 15, 2027**; plan migration of remaining Lite image defaults to `gemini-3.1-flash-lite-image` / `gemini-3.1-flash-image` before that date.
