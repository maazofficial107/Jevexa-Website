> **RETIRED — do not follow this setup.** RapidGateway was never
> integrated and is not a live JEVEXA payment route; legacy gateway
> endpoints return HTTP 410. Polar is the live checkout route — see
> [POLAR.md](./POLAR.md). This file is kept only as historical record.

# RapidGateway Integration Status

RapidGateway is shown on the pricing and checkout pages as an integration in progress. No RapidGateway API documentation, merchant credentials, or verified endpoint was present in the repository when this scaffold was added.

## Current behavior

- `GET /api/rapidgateway/status` reports `pending_provider_documentation` and `checkoutEnabled: false`.
- `POST /api/rapidgateway/checkout` fails closed with HTTP 503. It does not create an order, contact a payment provider, or grant credits.
- Existing Safepay and PayFast flows and the global payment pause remain unchanged.
- The public checkout UI names RapidGateway as an upcoming option and clearly says transactions are not enabled.

## Configuration placeholders

`.dev.vars.example` contains two internal placeholders:

- `RAPIDGATEWAY_ENDPOINT_URL`
- `RAPIDGATEWAY_PRIVATE_CREDENTIALS`

These are project-side placeholder names, not RapidGateway-defined fields or a documented API contract. Keep them empty until RapidGateway supplies its official integration guide, merchant onboarding details, and test credentials. Store real credentials as Cloudflare Worker secrets; never put them in browser configuration, source control, or screenshots. Adding values alone does not enable checkout.

Before implementing transactions, verify the provider's supported API host and environment, authentication/signature requirements, checkout request and response formats, currencies and amount units, callback or webhook signature and retry behavior, idempotency guidance, and sandbox test procedure. Then map verified successful payments to the existing server-side billing ledger and credit-application flow, add tests for verified and invalid events, and keep production payments paused until end-to-end sandbox testing and merchant approval are complete.

## Onboarding screenshot

Open `https://jevexaai.com/checkout?plan=pro&cycle=monthly` and capture the RapidGateway status card below “2. Payment Gateway Status.” The card is intentionally visible without signing in and contains no credentials or payment data. The pricing page also shows the integration status at `https://jevexaai.com/pricing`.
