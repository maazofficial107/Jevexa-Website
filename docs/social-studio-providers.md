# JEVEXA Social Studio — Provider Requirements (Phase B)

Prepared 2026-12-31. Status: **research + prepared code only. No provider is
connected, no app review has been submitted, and nothing in this document
claims otherwise.** `social-studio-server.mjs` reports every provider as
`blocked` until its gate below actually passes and a user connects an
account. X is a paid API and stays disabled without explicit owner spend
approval.

How this was verified: official developer documentation was searched on
2026-12-31 (TikTok, LinkedIn/Microsoft Learn, YouTube/Google, and Pinterest
official pages were returned directly; Meta and X details were corroborated
against secondary write-ups that cite the official pages, because the
official pages did not surface in search). **Recheck every gate, scope, and
price on the official page before submitting anything** — providers change
these rules, and several changed during 2026.

Free-first rule: every provider below except X can be integrated at $0 in
provider fees. The real cost is review time (screencasts, business
documents, waiting), not money.

---

## 1. Meta — Facebook Page + Instagram

- **Publishing scopes:** `pages_manage_posts` (Page posts; also request the
  dependencies `pages_show_list`, `pages_read_engagement`),
  `instagram_content_publish` (Instagram; dependency `instagram_basic`,
  which itself depends on `pages_read_user_content`). Note the scope name
  depends on login type: Instagram Login uses
  `instagram_business_content_publish` + `instagram_business_basic`; the
  Facebook-Login/Unified-Login flow uses `instagram_content_publish`.
  Decide the login flow before requesting scopes.
- **Standard vs Advanced Access:** Business apps get Standard Access
  automatically, which only works for people with a role on the app (the
  owner testing their own Page/IG account needs no review). Publishing for
  other users — the actual Social Studio product — needs **Advanced Access
  per permission**, granted through **App Review**, which also requires
  **Business Verification** of the business portfolio that owns the app.
- **App Review asks for:** privacy policy URL, terms URL, data-deletion
  instructions/callback, a successful API call with each requested
  permission shortly before submission, a written justification and a
  screencast per permission showing the full connect → publish flow, and
  reviewer test access.
- **Cost:** $0 provider fee.
- **Owner checklist:**
  1. Confirm the Facebook Page + Instagram professional account are owned
     by a Meta business portfolio under JEVEXA.
  2. Create the Meta app; add Facebook Login (and Instagram product);
     set privacy/terms/data-deletion URLs to the live jevexaai.com pages.
  3. Complete Business Verification (business documents for JEVEXA AI
     Automation Studio, sole proprietorship — expect document requests).
  4. Build + test with Standard Access on own accounts (role holders only).
  5. Record one screencast per permission; submit App Review for
     `pages_manage_posts` and `instagram_content_publish` (+ dependencies).
  6. Only after Advanced Access: enable connect for non-role users.
- **Official docs:** https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/permissions
  (also the App Review / access-levels and Permissions Reference sections
  under developers.facebook.com — recheck the exact permission names there
  before submitting).

## 2. Threads (Meta)

- **Scopes:** `threads_basic` + `threads_content_publish` (separate OAuth
  surface at threads.net / graph.threads.net, even though Meta owns it).
- **Gate:** Threads testers on the app can publish without review; everyone
  else needs **App Review** for `threads_content_publish`.
- **Cost:** $0 provider fee.
- **Owner checklist:**
  1. Add the Threads use case to the Meta app (same app as §1 if Meta
     allows the combination; otherwise a second app).
  2. Add own Threads account as a tester; build + test end-to-end.
  3. Submit App Review with screencast for `threads_content_publish`.
- **Official docs:** Threads API section under developers.facebook.com
  (recheck scope names and token lifetime there before building the
  refresh flow).

## 3. TikTok — Content Posting API

- **Scopes:** `video.publish` for Direct Post (publishes to the profile),
  `video.upload` for Upload (sends a draft to the creator's TikTok inbox to
  finish manually), plus `user.info.basic` for identity.
- **Two separate gates:**
  1. **App review** — register the app, add the Content Posting API
     product, turn on Direct Post, get `video.publish` approved. TikTok
     rejects apps that are still in development/testing or for
     private/personal use; a real website with privacy policy + terms and
     demo videos are expected.
  2. **Content Posting API audit** — until the client passes the audit,
     **all Direct Posts are forced private (`SELF_ONLY`)**, at most **5
     users can post per 24 hours**, and posting accounts must themselves be
     private (public accounts get
     `403 unaudited_client_can_only_post_to_private_accounts`). The audit
     checks the posting UX: query creator info before every post, privacy
     picker built from the creator's options **with no default selected**,
     interaction toggles (comment/Duet/Stitch) unchecked by default,
     commercial-content disclosure, and TikTok's music-usage confirmation
     text. Note TikTok lists "a utility tool to upload to accounts you or
     your team manages" as not acceptable — the product must genuinely
     serve external creators.
- **Fallback:** `video.upload` inbox drafts avoid the audit question but
  are not direct publishing (max 5 pending drafts per user per 24h, user
  finishes in TikTok). Label it honestly in the UI if used.
- **Cost:** $0 provider fee.
- **Owner checklist:**
  1. Register TikTok developer app with jevexaai.com privacy/terms URLs.
  2. Add Content Posting API + Direct Post; request `video.publish`
     (+ `video.upload` if the draft fallback is wanted).
  3. Build the audit-compliant posting screen from day one (creator-info
     query, no-default privacy picker, disclosures).
  4. Test unaudited with a private test account (posts will be private —
     expected, not a bug).
  5. Submit for the audit with demo videos; only then promise public posts.
  6. If using PULL_FROM_URL media, verify the media domain/URL prefix in
     the developer portal (DNS or signature file).
- **Official docs:**
  - https://developers.tiktok.com/docs/en/content-posting-api-overview
  - https://developers.tiktok.com/doc/content-posting-api-get-started
  - https://developers.tiktok.com/docs/en/content-posting-api-reference-direct-post
  - https://developers.tiktok.com/doc/tiktok-api-scopes

## 4. LinkedIn

- **Two very different routes:**
  - **Member profile posts — self-serve:** add the **Share on LinkedIn**
    product to the developer app; it grants `w_member_social` with no
    review. Add Sign In with LinkedIn (OpenID Connect: `openid profile`)
    to get the member ID for the author URN. Documented limit: 150
    requests/member/day, 100,000/app/day. This is the fastest real
    integration in this whole document.
  - **Company Page posts — vetted:** `w_organization_social` comes from
    the **Community Management API**, available only to registered legal
    organizations for commercial use. Two tiers: **Development** (access
    request form; 500 calls/app + 100/member per 24h; request it on a
    fresh app with no other products) then **Standard** (second
    application with screencasts of each use case; unrestricted). The
    signed-in member must hold an admin/content-admin role on the Page.
    Reading member posts back (`r_member_social`) is restricted/closed —
    do not promise member-post analytics.
- **API shape:** `POST https://api.linkedin.com/rest/posts` with
  `Linkedin-Version: YYYYMM` and `X-Restli-Protocol-Version: 2.0.0`
  headers; access tokens last ~60 days, so reconnect UX is required.
- **Cost:** $0 provider fee.
- **Owner checklist:**
  1. Create LinkedIn developer app; add Share on LinkedIn + Sign In with
     LinkedIn (OpenID Connect). Ship member-profile posting first.
  2. Decide if Company Page posting is required at launch. If yes, create
     a **separate fresh app** and apply for Community Management
     Development tier with business email + legal details + privacy URL.
  3. After building on Development tier, apply for Standard with
     screencasts (OAuth flow, Page post, comment display).
- **Official docs:**
  - https://learn.microsoft.com/en-us/linkedin/marketing/community-management/community-management-api-migration-guide?view=li-lms-2026-10&viewFallbackFrom=li-lms-2024-03
  - https://learn.microsoft.com/en-us/linkedin/marketing/usecases/page-management/organic-posts-usecase?view=li-lms-2026-11&viewFallbackFrom=li-lms-2025-11
  - https://learn.microsoft.com/en-us/linkedin/marketing/getting-started?view=li-lms-2026-10

## 5. YouTube — Data API v3

- **Scope:** `https://www.googleapis.com/auth/youtube.upload` (narrowest
  upload scope; API keys cannot upload — channel-owner OAuth is required,
  request offline access for a refresh token). Add
  `youtube.readonly` / `yt-analytics.readonly` only if analytics is built.
- **Quota (default, per Google Cloud project, resets midnight Pacific):**
  **100 `videos.insert` calls/day** in its own bucket (1 unit each),
  100 `search.list`/day, and 10,000 units/day shared by all other methods
  (e.g. `videos.list` 1, `thumbnails.set` 50, `videos.update` 50). Every
  channel the app uploads for shares the project quota. More quota needs
  the **compliance audit + quota extension form**. Since 2026-11-02,
  uploads from unverified projects are no longer forced private, so no
  audit is needed just to upload public/unlisted within default quota.
  Separately, Google OAuth verification for sensitive scopes matters at
  scale (unverified apps are limited in new-user count) — plan the consent
  screen, verified domains, privacy/terms links, and demo video early.
- **Cost:** $0 provider fee (quota-metered, not billed).
- **Owner checklist:**
  1. Create Google Cloud project; enable YouTube Data API v3.
  2. Configure OAuth consent screen (app name, support email, privacy +
     terms URLs, authorized domain jevexaai.com) and a web OAuth client
     with the exact redirect URI.
  3. Build resumable upload + status polling within the 100/day bucket;
     surface quota state honestly in the UI.
  4. Submit OAuth verification before public launch; submit the YouTube
     compliance audit only if >100 uploads/day is genuinely needed.
- **Official docs:**
  - https://developers.google.com/youtube/data/determine_quota_cost
  - https://developers.google.com/youtube/data/guides/quota_and_compliance_audits
  - https://developers.google.com/youtube/data/revision_history

## 6. X (Twitter) — PAID, disabled

- **Model:** pay-per-use prepaid credits (no free tier for new developers;
  legacy Basic/Pro plans were being closed during 2026). Reference rates
  seen in December 2026 write-ups of X's pricing page: **post create
  $0.015/request, post containing a URL $0.20/request**, post read
  $0.005/resource, user read $0.010. Prices change; the Developer Console
  is authoritative. Scopes would be `tweet.read tweet.write users.read
  offline.access` (+ `media.write`), OAuth 2.0 with PKCE.
- **Gate:** **owner spend approval first** — a named monthly budget and
  cap — before any developer account funding or credit purchase. Until
  then Social Studio offers X drafts/export only, and the registry marks
  X `paid: true, enabled: false`.
- **Illustrative math at reference rates (not a quote):** 60 link-free
  posts/month ≈ $0.90; 60 posts with links ≈ $12.00; 1,000 posts ≈
  $15–$200 depending on links. Analytics reads add per-resource cost.
- **Owner checklist (only if spend is approved):**
  1. Approve a monthly budget + hard cap in writing.
  2. Create X developer account/app; buy credits; set spend alerts.
  3. Enable X in the registry in the same change that wires billing caps.
- **Official docs:** https://docs.x.com/x-api/getting-started/pricing
  (recheck live rates there / in the Developer Console before budgeting).

## 7. Pinterest — API v5

- **Scopes for creating Pins:** all four of `boards:read`, `boards:write`,
  `pins:read`, `pins:write` (not `pins:write` alone); add
  `user_accounts:read` for profile. Access tokens ~30 days, refresh
  tokens ~60 days.
- **Trial vs Standard access:** every approved app starts at **Trial**
  (Connect app request reviewed by Pinterest; Pins/boards created are
  sandbox entities **visible only to the creator**; 1,000 requests/day per
  app, 300 writes/day). **Standard** access — required for public Pins —
  is granted after review of a **demo video** showing the OAuth flow and a
  live API action (required even for single-user tools); limits become
  per-user (100 writes/minute, 1,000 reads/minute). Common denial causes:
  inaccessible/inaccurate privacy policy, vague app description, demo
  video without the OAuth flow or showing wireframes instead of a live
  integration.
- **Cost:** $0 provider fee (approval-gated, not billed).
- **Owner checklist:**
  1. Pinterest business account with verified email; accept Developer
     Terms; submit Connect app request (accurate description + live
     privacy policy URL).
  2. Build against Trial/sandbox; expect own-eyes-only Pins.
  3. Record the OAuth + create-Pin demo video; apply for Standard.
  4. Only after Standard: promise public Pins.
- **Official docs:**
  - https://developers.pinterest.com/docs/getting-started/connect-app.md
  - https://developers.pinterest.com/docs/key-concepts/access-tiers/

---

## Monthly cost estimate (free-first)

| Item | Provider fee | Notes |
| --- | --- | --- |
| Meta (FB Page + Instagram) | $0 | App Review + Business Verification time only |
| Threads | $0 | App Review time only |
| TikTok | $0 | App review + audit time only |
| LinkedIn (member + Page) | $0 | Community Management review time for Page posts |
| YouTube | $0 | Quota-metered; 100 uploads/day/project default |
| Pinterest | $0 | Trial → Standard review time only |
| **X** | **Excluded** | Paid pay-per-use; disabled until owner approves a budget (illustrative $0.90–$12/mo at 60 posts/mo at Dec 2026 reference rates) |
| **Total (X excluded)** | **$0/month in provider fees** | Existing Cloudflare/Supabase plans are separate; media storage/egress growth is the thing to watch, not provider fees |

Caveats: "$0 provider fee" is not "$0 total cost" — review preparation,
screencasts, and waiting time are real, and any provider can change its
terms. Nothing here authorizes spend; X (or any paid tier anywhere) needs
explicit owner approval first.

## Suggested unlock order (fastest honest value first)

1. **LinkedIn member posting** (self-serve) + **YouTube** (self-serve
   project, quota-capped) — real publishing with no review queue.
2. **Pinterest Trial → Standard** and **Meta Standard Access on own
   accounts** — build/test while reviews run.
3. **Meta Advanced Access + Business Verification**, **Threads review**,
   **TikTok audit**, **LinkedIn Community Management** — the long gates;
   start paperwork early, promise nothing until approved.
4. **X** — only with an approved budget.
