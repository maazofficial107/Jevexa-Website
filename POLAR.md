# Polar subscriptions

The Worker serves [pricing](https://jevexaai.com/pricing) and [checkout](https://jevexaai.com/checkout). Compare the eight pinned product IDs in `wrangler.jsonc` with `GET /api/billing/plans`. A complete match reports `ready: true`. Checkout independently reloads Polar's active subscriptions and checks all eight fixed prices, USD currency and billing intervals before creating a session. Amounts below exclude any tax shown by Polar.

| Plan | Monthly USD | Annual USD | Credits per month | Credits over 12 months |
| --- | ---: | ---: | ---: | ---: |
| Lite (starter) | 5 | 48 | 1,000 | 12,000 |
| Pro | 15 | 144 | 3,500 | 42,000 |
| Max (business) | 29 | 278.40 | 8,000 | 96,000 |
| Ultra | 49 | 470.40 | 15,000 | 180,000 |

## Configuration and delivery

1. Apply `supabase/migrations/polar_billing.sql` after the existing credit schema. The migration adds three RLS-protected tables and a service-role RPC. It does not modify existing balances. Test `tests/polar-credit.sql` only in an isolated PostgreSQL database with the master credit schema, auth fixtures and a profiles table.
2. Keep `POLAR_ACCESS_TOKEN` and `POLAR_WEBHOOK_SECRET` in encrypted Worker bindings. The organization token needs products read and checkouts write. Production also requires the existing Supabase configuration, `POLAR_ENABLED=true` and eight IDs in `POLAR_PRODUCTS`. Set `POLAR_ENABLED=false` to stop new Polar sessions. An explicit `JEVEXA_PAYMENTS_ACTIVE=false` stops all new checkout. Leave legacy providers disabled. Keep the schedule and signed deliveries running for existing customers.
3. Configure raw webhooks at `https://jevexaai.com/api/webhooks/polar` for API version 2026-10. Subscribe to `order.paid`, `checkout.updated`, `subscription.created`, `subscription.updated`, `subscription.canceled` and `subscription.revoked`. The handler also accepts active, past-due and uncanceled notifications. Follow Polar's [delivery and signing guide](https://polar.sh/docs/integrate/webhooks/delivery) and [API versioning guide](https://polar.sh/docs/api-reference/versioning).
4. Run `npm test`, `npm run build` and deploy via Wrangler. Verify the Worker version, one-minute Cron Trigger and live catalog. Do not log authorization headers, checkout URLs or raw webhook payloads.

## Accounting and recovery

- The authenticated checkout request supplies plan and cycle only. The Worker derives the user, email, prices and credit metadata. It records an attempt before calling Polar, then links the returned checkout ID. A recent attempt blocks repeated clicks for one minute. An existing paid subscription blocks new checkout.
- The success page polls an authenticated, user-scoped status endpoint. Only a signed paid creation or renewal order matching the stored product, currency, interval and amount authorizes a credit period. Checkout updates and subscription notifications do not grant credits. Delivery IDs and order IDs are unique. Wallet locks serialize grants and expiry with usage.
- The UTC schedule checks up to 200 due subscriptions per minute. Annual grants follow the original day and time, clamped to the end of shorter months. A late run activates only the current month. Reserved usage defers the reset until settlement. Spending uses subscription credits first. Unused monthly credits expire, while unspent welcome and separate grants remain.
- Scheduled cancellation retains access to the end of the paid period. Revocation ends access. No unpaid renewal grants credits. Keep self-service product switching and proration off. The integration covers new subscriptions and normal renewals. Refunds and mid-cycle product switches require operator review.
- For a failed delivery, compare the checkout, event and subscription rows before replaying from Polar. Investigate mismatched products, simultaneous subscriptions, missing wallet rows and unresolved holds. Preserve the ledger. Contact support@jevexaai.com for assistance.

## Live acceptance

Make one authorized purchase and compare the receipt to the monthly allowance. Check the wallet and the single purchase ledger entry. Redeliver the same event in Polar and verify the balance is unchanged. Check that scheduled cancellation retains access until period end. Verify outbound mail for support@jevexaai.com separately in Resend and Supabase Auth.
