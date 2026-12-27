# JEVEXA — AI Tools for Businesses

A 10-tool AI platform for businesses, with AI Chat, Content Generation, Email & Outreach AI, and a credit wallet live today.

Deployment instructions, verification results, and staging requirements are in the [release readiness report](./RELEASE_READINESS.md).

Polar checkout, webhook verification and credit cycles are documented in [Polar billing](./POLAR.md).

## What's Included

### Performance & Smoothness
- Optimized particles (24 particles, throttled ~30fps; skipped on mobile and while hidden/reduced-motion)
- No custom cursor (normal mouse — smooth & natural)
- Lightweight AOS + passive scroll listeners
- Reduced blur intensity for better frame rates
- Prefers-reduced-motion support

### Visual Design
- Clean, professional dark theme with a single accent colour
- Calm neutral surfaces (no gradients/glow/pill-everything in the chatbot)
- ChatGPT-like chat layout: slim sidebar, single-line composer
- Smooth hover & micro-interactions, reduced-motion respected

### AI Tool Suite
The studio includes ten workspaces. Some operations require a signed-in account, credits, or configured services.

1. AI Chat
2. Content Generation
3. Email & Outreach AI
4. Mini CRM
5. Document AI & OCR
6. Social Media Assistant
7. Business Analytics
8. User & Admin Management
9. Workflow Automation
10. Data Management

### Premium Chatbot
- Luxury floating button (glow + rotating ring + gradient core + AI badge)
- Authenticated OpenRouter chat with Lite/Pro/Max/Ultra tiers, token-weighted credits, attachments, and browser-local chat history
- Hybrid support dialog: OpenRouter-powered support AI or a public, rate-limited human support ticket form with email notification
- Authenticated content generation with server-side credit reservations and measured-usage settlement
- Typing indicator + suggestion chips

### Social
Facebook • Instagram • X (Twitter) • LinkedIn • YouTube • Discord

### Other
- Lite $5 monthly / $48 annual, Pro $15 / $144, Max $29 / $278, Ultra $49 / $470. Subscriptions renew through Polar until canceled. Credits reset monthly, including on annual plans.
- 8 FAQ • Contact form • current platform availability status (no review claims)
- Fully responsive

## Local checks
1. Run `npm ci`.
2. Run `npm test`.
3. Run `npm run build` for a Cloudflare Workers dry-run.

Production remains a Cloudflare Worker deployment through `wrangler.jsonc`: static assets are served alongside the Worker API routes. Do not replace it with a Pages-only configuration, which would remove the chat, credit, and support APIs.

## Run locally on Windows

In the VS Code terminal, change to the inner app folder (`Jevexa-Website-main`, the folder containing `package.json`) and run:

```powershell
npm.cmd run dev
```

This starts the Cloudflare Worker and website at `http://127.0.0.1:8788`. Local Wrangler persistence is kept outside the static asset directory to prevent its SQLite writes from triggering repeated reloads. Keep this command running while using account features. A static preview server can display the public page, but sign-in, credit balance, and AI chat require the configured Worker.

Before starting, configure `.dev.vars` from `.dev.vars.example` with a **matching staging** `SUPABASE_URL`, `SUPABASE_ANON_KEY` (Supabase publishable key or legacy anon key), `SUPABASE_SERVICE_ROLE_KEY`, and `OPENROUTER_API_KEY`. The URL and keys must all belong to the separate staging project; never use production credentials for local staging. `.dev.vars` is gitignored. Use the [release readiness report](./RELEASE_READINESS.md) for current configuration and migration prerequisites.

## Manual QA checklist
- Open a static preview and confirm the preview notice appears without a `/config.js` request or console error.
- Open Wrangler at `http://127.0.0.1:8788` with staging config and confirm the Worker config warning remains visible if required values are missing.
- Check that the feature section contains all ten tools and each card opens its matching workspace.
- Check the feature grid at desktop (3 columns), tablet (2 columns), and mobile (1 column).
- Verify the monthly/annual toggle shows the original monthly rate, the 20%-discounted monthly equivalent, and the one-time annual total for all plans (Lite, Pro, Max, and Ultra). Check signed-in checkout with mocked payments.
- Verify the FAQ accordion and mobile menu work without account configuration.
- Check reduced-motion behavior, background animation pause when the tab is hidden, and no particle canvas on mobile.
- On a configured staging account, verify sign-in, the 100-credit welcome grant, tier-gated chat and attachments, support AI, human support ticket submission/email notification, content generation, and credit usage history.
