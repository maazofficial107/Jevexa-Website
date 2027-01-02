# C-10 — Polar due-diligence pack (prepared answers, 2027-01-02)

Purpose: if Polar (Merchant of Record) asks enhanced-review questions — JEVEXA
sits in two restricted, closer-review categories ("AI Content Generation
tools" and "Marketing & outreach tools / chatbot generators") — answer from
this pack, truthfully, with links. Nothing here may be embellished: no fake
reviews, counts, customers, or revenue. Earning is unproven (0 orders) until a
genuine payment completes.

## Business identity

- JEVEXA AI Automation Studio, sole proprietorship, Yazman, Punjab, Pakistan.
- Owner/Founder: Muhammad Maaz. Website: https://jevexaai.com
  Support: support@jevexaai.com. Polar org: "Jevexa AI" (slug jevexa, PK).
- Product: one workspace with ten AI tools (AI Chat, Content, OCR, Social,
  Business Analytics, Team Admin, Workflow, Data Management, Mini CRM,
  Email & Outreach). 6 tools guest-open, 4 need a free account — never claim
  all 10 need no registration.

## What is sold (exact)

- Subscriptions (monthly credits, reset monthly incl. annual; unused monthly
  credits expire): Lite $5 / 1,000 credits, Pro $15 / 3,500, Max $29 / 7,500,
  Ultra $49 / 15,000; annual $48 / $144 / $278 / $470.
- One-time Boost top-ups (never expire while account active, spent after
  monthly credits): Mini $5 / 750, Standard $10 / 2,000, Power $25 / 5,500.
- Free account: 100 welcome credits, once per account.
- Engines: Fast 1.0x / Smart 2.5x (Lite+) / Deep 5.0x (Pro+) / Expert 8.0x
  (Max+). 1 credit = 1,000 tokens; live web search +2 credits per completed
  query; document +1; failed/cancelled runs charge 0. Image generation is
  NOT sold yet (flag off, shown as coming soon, no credits charged).
- Fixed prices in 48 currencies (display = charge); KWD estimate-only,
  charged in USD with on-screen disclosure. Polar is the only payment
  gateway; the legacy RapidGateway route returns HTTP 410.
- Refunds: subscription refund within 7 days if <10% of the monthly allowance
  used; Boost non-refundable once delivered except billing error or law.

## Restricted-category answers (the sharp edges)

1. **AI content generation:** outputs are user-prompted text/business content.
   No adult AI content, no impersonation/deepfake product, no fake-review
   generation. Site states honestly "No reviews yet"; samples are labelled.
   Disclaimer shown once: "JEVEXA can make mistakes. Check important
   information."
2. **Marketing & outreach — draft-only, by design:** Email & Outreach
   generates drafts only. JEVEXA does **not** send bulk email, does not
   auto-post, and copy must never promise bulk/automated sending or
   unsolicited outreach (Polar AUP prohibited #8). No Gmail/Outlook sending
   is connected. Any future sending requires provider verification + explicit
   owner authorisation + compliance review first.
3. **No fake proof:** no testimonials, ratings, user counts, or revenue
   claims anywhere; founder identity is named truthfully (Pakistan-based,
   never a fabricated foreign base/team).

## Technical trust points (verifiable)

- Checkout is server-created via Polar API; webhook endpoint
  `/api/webhooks/polar` verifies Standard Webhooks HMAC signatures with a
  300-second replay window, idempotent event handling, pinned product +
  amount validation before any credit grant.
- Credits are reserved/settled atomically server-side; the client cannot set
  plan, balance, or charge. Guest checkout requires a Turnstile check.
- Polar's reviewer user-agent reaches the homepage (HTTP 200, verified
  2027-01-02); Bot Fight Mode is OFF and the edge rate-limit rule skips
  webhook and checkout paths.
- Product descriptions in the Polar catalog were corrected 2027-01-02 to the
  current Fast/Smart/Deep/Expert engine names with exact credits.

## If Polar asks for more

- Identity/payout: owner completes in the Polar dashboard (see
  `docs/polar-owner-checklists.md`, C-09) — screenshots only, secrets never
  in chat/email.
- Business description (≥30 chars) ready to paste:
  "JEVEXA AI Automation Studio (sole proprietorship, Owner/Founder Muhammad
  Maaz, Yazman, Punjab, Pakistan) sells subscriptions and one-time credit
  top-ups for a ten-tool AI workspace at jevexaai.com. Email & Outreach is
  draft-only; we do not send bulk or unsolicited email."
- Do not create a second org, do not route payments elsewhere, and do not
  promise features (image/video/sending) that are not live.
