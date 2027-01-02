# Polar owner checklists — C-04 / C-09 / C-15 (OWNER-ACTION)

Created 2027-01-02. Earning is **unproven** (0 orders, no real payment ever
completed) until C-04 passes end to end. Card details only ever on Polar's own
checkout page — never in chat, screenshots, or email. Never make a real-card
test purchase on your own site (Polar forbids it); the first proof is a
friend's genuine purchase, or a Polar sandbox if one is set up.

## C-15 — Fill the Polar org profile (5 minutes, dashboard only)

The API token has products write but **not** `organizations:write`
(verified 2027-01-02: PATCH rejected 403 insufficient_scope), so this is
dashboard-only. Do not create a new token just for this.

1. Polar dashboard → organization "Jevexa AI" → Settings → Profile/General.
2. Bio: `JEVEXA AI Automation Studio — one workspace with ten AI tools for smarter work, at jevexaai.com. Owner/Founder: Muhammad Maaz. Email & Outreach is draft-only; JEVEXA does not send bulk or unsolicited email.`
3. Company: `JEVEXA AI Automation Studio (sole proprietorship, Owner/Founder Muhammad Maaz)`
4. Location: `Yazman, Punjab, Pakistan`
5. Confirm website `https://jevexaai.com/` and support email
   `support@jevexaai.com` are already set (verified via API 2027-01-02).
6. Save, screenshot the saved profile (no secrets in frame) for the record.

## C-09 — Webhook + identity + payout dashboard proof (10 minutes)

The read token lacks `webhooks:read` (403 verified 2027-01-02), and identity/
payout state is not visible via API. Capabilities all read `true`, which is
encouraging but **not proof**. Screenshot each (secrets/IBAN never in frame):

1. Polar → Settings → Webhooks: endpoint `https://jevexaai.com/api/webhooks/polar`
   exists, **enabled**, format raw/Standard Webhooks; list of subscribed
   events (order/subscription/refund/dispute family). Do NOT screenshot the
   signing secret.
2. Polar → Finance → Account / onboarding checklist: identity verification
   (Stripe Identity) status = verified/complete.
3. Polar → Finance → Payouts: payout account connected, bank verification
   status, payout currency/schedule. Mask account numbers before sharing.
4. Any "action required" / review banner anywhere in the dashboard —
   screenshot it exactly; forward Polar emails for checking before replying.

Pass = all three screenshots show enabled/verified/connected with no pending
action. Until then C-09 stays NOT TESTED.

## C-04 — First genuine payment, full lifecycle (friend's purchase)

Pre-flight (all must be true before the friend pays):
- [ ] C-09 proof above complete; C-15 profile filled.
- [ ] Email alignment B-01 done or consciously accepted (receipt comes from
      Polar; signup/reset mail is JEVEXA's — see docs/platform-ops-2027-01-02.md).
- [ ] Homepage/pricing hard-refresh load clean; Polar UA check 200.
- [ ] Friend uses their own card, own account/email, a plan they actually
      want (Lite $5 is the cheapest genuine proof). No reimbursement scheme
      that makes it a disguised self-purchase.

During/after (record time + screenshot each, card digits never visible):
1. [ ] Checkout opens on Polar with exact plan, price, currency, tax line.
2. [ ] Payment succeeds; Polar receipt email arrives in friend's inbox.
3. [ ] JEVEXA account activates: correct plan + exact monthly credits
       (Lite 1,000) visible; welcome/Boost balances untouched.
4. [ ] A paid reply completes and credits decrease by the exact shown amount.
5. [ ] Customer portal opens from JEVEXA; subscription shows active with
       correct renewal date/amount.
6. [ ] Plan change via portal is offered (do not force a change unless the
       friend wants it); second direct checkout is blocked with a clear
       message.
7. [ ] Cancel via portal: access continues to period end, status shows
       cancelling; then (only if the friend agrees) reactivate or let it end.
8. [ ] Refund path: only if genuinely requested within policy (7 days,
       <10% allowance used) — process in Polar, confirm credits/plan reverse
       and the refund email arrives. Never refund-test with a fake dispute.
9. [ ] Webhook deliveries in Polar dashboard show 2xx for order/subscription
       events (screenshot statuses, not payloads/secrets).
10. [ ] Owner records: order id (last 4 only in chat), plan, amount,
        currency, activation time, any error — then verdict updates from
        "earning unproven" to proven for that lifecycle only.

Sandbox alternative (code work, separate approval): Polar sandbox org +
sandbox token + sandbox product pins + an environment switch in code
(production API host is currently hard-coded, so sandbox testing is
impossible today). Sandbox proof never replaces the genuine-payment proof
for earning claims.
