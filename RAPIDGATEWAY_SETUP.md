> **RETIRED — do not follow this setup.** RapidGateway was never
> integrated and is not a live JEVEXA payment route; legacy gateway
> endpoints return HTTP 410. Polar is the live checkout route — see
> [POLAR.md](./POLAR.md). This file is kept only as historical record.

# RapidGateway Integration Status

RapidGateway is **retired and was never integrated**. It is not shown on
pricing or checkout, has no merchant credentials or environment variables,
and must not be re-enabled. Polar is the only active payment gateway —
see [POLAR.md](./POLAR.md).

## Current behavior (verified live)

- `GET/POST /api/rapidgateway/status`, `/api/rapidgateway/checkout` and
  `/api/rapidgateway/webhook` return **HTTP 410** with code
  `gateway_retired` for every method except CORS preflight (OPTIONS 204).
  The preserved 410 handlers stay in `worker.js` exactly as they are, per
  the owner's instruction — do not modify or remove them.
- Safepay and PayFast routes return **HTTP 404**; no handlers remain.
- Subscriptions and Boost packs are processed securely via Polar only.
