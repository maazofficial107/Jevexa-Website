# Polar subscriptions and Boost packs

The Worker serves [pricing](https://jevexaai.com/pricing) and [checkout](https://jevexaai.com/checkout). Compare the eight pinned subscription product IDs (4 plans x monthly/annual) in `wrangler.jsonc` with `GET /api/billing/plans`. A complete match reports `ready: true`. Checkout independently reloads Polar's active subscriptions and checks all eight fixed subscription prices, USD currency and billing intervals before creating a session. Together with the three one-time Boost products below, JEVEXA has 11 Polar products in total. Amounts below exclude any tax shown by Polar.

| Plan | Monthly USD | Annual USD | Credits per month | Credits over 12 months |
| --- | ---: | ---: | ---: | ---: |
| Lite (starter) | 5 | 48 | 1,000 | 12,000 |
| Pro | 15 | 144 | 3,500 | 42,000 |
| Max (business) | 29 | 278 | 7,500 | 90,000 |
| Ultra | 49 | 470 | 15,000 | 180,000 |

## One-time Boosts

Apply `supabase/migrations/boost_credits.sql` after `polar_billing.sql` and `fractional_credits.sql`. This step updates the monthly grant function for existing installations. Until it runs, renewals follow the previous database rules. Free accounts get 100 welcome credits once and have no monthly reset. Existing balances and checkout snapshots are preserved.

Create separate Polar products with one fixed USD price each, no recurring interval, discounts or trials. The exact product names below matter: checkout verifies name, price, currency, one-time type and archived state before selling a pack, on both resolution paths. Optionally set the following Cloudflare Worker bindings to the **product IDs** (copy them from the Polar dashboard; never invent them).

| Binding | Product | USD | Credits |
| --- | --- | ---: | ---: |
| `POLAR_PRODUCT_PACK_MINI` | Mini Boost | 5 | 750 |
| `POLAR_PRODUCT_PACK_STANDARD` | Standard Boost | 10 | 2,000 |
| `POLAR_PRODUCT_PACK_POWER` | Power Boost | 25 | 5,500 |

Resolution is pin-first with an exact catalog fallback: a valid unique pin wins; with no pin, the Worker resolves the pack from the Polar catalog only on a unique exact match (exact name + exact fixed USD price + one-time + not archived + single active price). A missing or ambiguous match fails closed — the pack is honestly unavailable (409/503), never sold as a different product. A pin pointing at a renamed, archived or price-drifted product is likewise rejected at checkout and excluded from the config pack list. Keep IDs stable for outstanding purchases. The Worker verifies each product before checkout and links the checkout to an authenticated wallet. Only a signed [Polar paid order](https://polar.sh/docs/api-reference/2026-10/order_paid) matching the stored customer, checkout, product and amount can grant credits. The order and delivery IDs are unique. Redirects and checkout updates grant nothing.

The legacy `balance` remains the spendable total. Available `monthly_credits` include unused welcome and manual grants. `topup_credits` are spent last and persist through subscription renewals and cancellation while the account remains active. A hold temporarily reduces the available total. The settlement ledger trigger accounts for other open holds before spending any Boost credits. Failed requests release their holds. Access and quotas continue to use `user_credits.plan`.

Run `tests/polar-credit.sql` and `tests/boost-credit.sql` in an isolated database with the credit schema, auth fixtures, profiles and all three migrations. The scripts roll back their fixtures.

## Planned: image generation wording (not live yet)

Image generation is coming soon and is not live yet; do not add it to Polar product descriptions until launch. Planned wording for launch: "Image generation: Standard 12 credits on paid plans (Lite and above), Quality 45 credits on Pro, Max, and Ultra. Guests and Free accounts cannot generate images. Failed generations release their full held credits, so failed generations cost 0 credits. Credits spent on a successfully generated image count toward the refund-policy 10% usage limit and are non-refundable once delivered, except where required by applicable law or in the case of a verified billing error. Image attachment (+2 credits) is separate from image generation." Plan prices, credit allowances, and engine multipliers are unchanged by this planned wording.

## Configuration and delivery

1. Apply `supabase/migrations/polar_billing.sql` after the existing credit schema. The migration adds three RLS-protected tables and a service-role RPC. It does not modify existing balances. Test `tests/polar-credit.sql` only in an isolated PostgreSQL database with the master credit schema, auth fixtures and a profiles table.
2. Keep `POLAR_ACCESS_TOKEN` and `POLAR_WEBHOOK_SECRET` in encrypted Worker bindings. The organization token needs products read and checkouts write. Production also requires the existing Supabase configuration, `POLAR_ENABLED=true` and the eight subscription IDs in `POLAR_PRODUCTS` (Boost product IDs are separate bindings, below). Set `POLAR_ENABLED=false` to stop new Polar sessions. An explicit `JEVEXA_PAYMENTS_ACTIVE=false` stops all new checkout. Leave legacy providers disabled. Keep the schedule and signed deliveries running for existing customers.
3. Configure raw webhooks at `https://jevexaai.com/api/webhooks/polar` for API version 2026-10. Subscribe to **all 13** event types the handler accepts, or refund/dispute sync silently never arrives: `order.paid`, `order.refunded`, `chargeback.created`, `dispute.created`, `dispute.updated`, `checkout.updated`, `subscription.created`, `subscription.updated`, `subscription.canceled`, `subscription.revoked`, `subscription.uncanceled`, `subscription.past_due` and `subscription.active`. Unknown event types are acknowledged as ignored (202). Follow Polar's [delivery and signing guide](https://polar.sh/docs/integrate/webhooks/delivery) and [API versioning guide](https://polar.sh/docs/api-reference/versioning).
4. Run `npm test`, `npm run build` and deploy via Wrangler. Verify the Worker version, one-minute Cron Trigger and live catalog. Do not log authorization headers, checkout URLs or raw webhook payloads.

## Accounting and recovery

- The authenticated checkout request supplies plan and cycle only. The Worker derives the user, email, prices and credit metadata. It records an attempt before calling Polar, then links the returned checkout ID. A recent attempt blocks repeated clicks for up to 30 minutes (the checkout claim guard). An existing paid subscription blocks new checkout.
- The success page polls an authenticated, user-scoped status endpoint. Only a signed paid creation or renewal order matching the stored product, currency, interval and amount authorizes a credit period. Checkout updates and subscription notifications do not grant credits. Delivery IDs and order IDs are unique. Wallet locks serialize grants and expiry with usage.
- The UTC schedule checks up to 200 due subscriptions per minute. Annual grants follow the original day and time, clamped to the end of shorter months. A late run activates only the current month. Reserved usage defers the reset until settlement. Spending uses subscription credits first. Unused monthly credits expire, while unspent welcome and separate grants remain.
- Scheduled cancellation retains access to the end of the paid period. Revocation ends access. No unpaid renewal grants credits. Plan changes go through the Polar customer portal with proration handled by Polar; the `subscription.updated` event carries the new plan snapshot to the ledger (a second direct checkout for an existing subscriber is refused with a portal plan-change code, never double-charged). Refund, chargeback and dispute events are processed automatically by the signed webhook (partial/full refund attribution, dispute-won restore, Boost reversal); an adjustment that arrives before its order is parked or answered 503 for Polar redelivery, never acknowledged and dropped, and raises an operator alert.
- For a failed delivery, compare the checkout, event and subscription rows before replaying from Polar. Investigate mismatched products, simultaneous subscriptions, missing wallet rows and unresolved holds. Preserve the ledger. Contact support@jevexaai.com for assistance.

The canonical checkout route (`/api/billing/checkout`, alias `/api/billing/polar/checkout`) never returns the retired-gateway 410: when Polar is paused or unconfigured it returns an honest 503, and signed webhooks keep processing while checkout is paused so a paid order can never strand. Receipts are issued by Polar, not generated by this Worker; receipt delivery is unverified until the authorized $5 Lite test below completes.

## Live acceptance

Make one authorized purchase and compare the receipt to the monthly allowance. Check the wallet and the single purchase ledger entry. Redeliver the same event in Polar and verify the balance is unchanged. Check that scheduled cancellation retains access until period end. Verify outbound mail for support@jevexaai.com separately in Resend and Supabase Auth.
