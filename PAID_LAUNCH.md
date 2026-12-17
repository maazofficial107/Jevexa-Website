# JEVEXA paid launch decision · 13 December 2026

> Historical Safepay sandbox report. For current subscription rules and deployment steps, see [Polar billing](./POLAR.md).

**Hold live sales.** RC3 is deployed to the staging Worker only. The private archive remains unchanged. Staging version 01b374cf-7344-4bcc-b3de-8f3719757f0f uses the required fetch_redirect_error compatibility flag. Retain this flag in the next reviewed configuration to avoid HTTP 500 on authenticated Supabase calls. Previous staging version 6a18a138-0aa1-4ac0-92e5-0b8b69e4cbd5 used obsolete pricing. Never use the archive's default target for staging.

## Staging sandbox evidence, 13 December

- Staging Supabase and Safepay sandbox confirmed. Live and PayFast flags were false. Authenticated status recovered after the compatibility change.
- Two synthetic USD 49 Ultra monthly orders were created. The first checkout link was lost to a test client parsing error. Only the second order entered sandbox card verification. Safepay returned TRACKER_ENDED after its test challenge. Neither order was marked paid. The wallet stayed free at 100 credits with zero purchase ledger entries. No real charge or manual grant.
- The return URL supplied a doubled tracker (93 characters instead of 42). The status endpoint returned not_found for a doubled value and pending for the original. Fix the return parameter construction separately from settlement. Never credit based on a redirect.
- Unsigned empty webhook rejected with HTTP 400. Signed delivery status unknown. Staging historical Worker logging was off. Inspect the matching Safepay sandbox event and response before a provider replay. Never fabricate a signature.
- Local restored PostgreSQL simulation with purchase dates aged 14 months retained Ultra and 15,100 monthly or 180,100 annual credits including 100 welcome credits. The Worker reads plan without checking an end date. No time-limited access enforcement was demonstrated. Define expiry and unused-credit treatment before selling time-based plans.

## One owner setup session

Use the existing accounts. Open `%LOCALAPPDATA%\Jevexa\StagingBackup\launch-20261213\Private-Launch.cmd` on the Windows computer. Fields are masked. Save privately encrypts nonblank values for the signed-in Windows user. It does not deploy, enable a service or add variables to the website. Blank fields preserve previous entries. Do not paste any key, token, email link or password in chat.

| Dashboard | Owner step | Private form fields |
| --- | --- | --- |
| [OpenRouter keys](https://openrouter.ai/settings/keys) | Use a staging key on the existing account. Test only [openrouter/free](https://openrouter.ai/openrouter/free) without paid fallback. Do not add credit. | OPENROUTER_API_KEY |
| [Resend domains](https://resend.com/domains) and [API keys](https://resend.com/api-keys) | Choose an already verified sending domain. Restrict the key to Sending access on that domain. Enter the sender address alone. If none is verified, stop before DNS changes. | RESEND_API_KEY, CONTACT_FROM_EMAIL |
| [Cloudflare Turnstile](https://dash.cloudflare.com/?to=/:account/turnstile) | Add a Managed widget on the free plan for `jevexa-website-staging.maazofficial107.workers.dev` only. No URL scheme or path. Leave production flags off. | TURNSTILE_SITE_KEY, TURNSTILE_SECRET_KEY |
| [Safepay sandbox](https://sandbox.api.getsafepay.com/dashboard/login) | In Developers → Endpoints confirm that test events cannot reach production. Only the staging URL below should receive payment.succeeded. Do not change live endpoints or share payment credentials. | None. Existing Worker bindings are present. |
| [Staging Auth URLs](https://supabase.com/dashboard/project/qibnzlmgewlwzdrihcrs/auth/url-configuration) and [SMTP](https://supabase.com/dashboard/project/qibnzlmgewlwzdrihcrs/auth/smtp) | Check that email links return to the staging candidate only. Verify the intended recipient is permitted. [Supabase default delivery](https://supabase.com/docs/guides/auth/auth-smtp) restricts recipients to team addresses. A Resend API key alone does not configure Auth SMTP. Do not add team access just to receive test mail. | None. The owner approved the test inbox for both staging Auth messages. |

Sandbox webhook target

`https://jevexa-website-staging.maazofficial107.workers.dev/api/safepay/webhook`

## Findings and approvals

- **Approved UI fix completed.** The homepage, pricing and checkout now disable paid actions when payments are enabled without a card provider. The free signup path remains available. The browser regression and dry build passed. No price, gateway, callback or ledger code changed.
- **Staging correction verified.** On jevexa-staging only, the validated billing_orders_plan_check now accepts starter, pro, business and ultra. Zero orders before and after. No production change. No further staging SQL is needed.
- **Isolated activation passed 8/8.** For each package the payment function set the paid status, tier and exact balance with one purchase ledger entry even after replay. Synthetic transactions were rolled back. No hosted payment was simulated.

| Prepaid plan | Monthly USD / credits | Annual USD / credits upfront |
| --- | --- | --- |
| Lite (starter) | 5 / 1,000 | 48 / 12,000 |
| Pro | 15 / 3,500 | 144 / 42,000 |
| Max (business) | 29 / 8,000 | 278.40 / 96,000 |
| Ultra | 49 / 15,000 | 470.40 / 180,000 |

Customer copy describes one payment. No recurring billing is implemented. The candidate dry build and both focused browser and pricing checks passed.

- **Evidence so far.** A fresh isolated schema-only simulation used synthetic rows and rolled back. One Starter purchase added exactly 1,000 credits, changed the wallet from free to starter and wrote one purchase ledger entry. Replay returned duplicate. Mismatched currency and amount left the order pending and balance unchanged. A separate Worker fixture rejected a bad HMAC, ignored cancellation and forwarded signed success and replay to a simulated RPC. No real gateway event or recurring subscription was tested.
## Next sandbox step

Use the existing sandbox dashboard above. Locate the USD 49 transaction and payment.succeeded event. Check the destination, delivery attempts, HTTP status and redacted error category. Do not submit another payment. After the cause is resolved, use an authorized provider replay and verify exactly one paid order, Ultra access, 15,100 total credits and one purchase ledger entry. Verify duplicate delivery adds nothing. Keep the abandoned order separate. Confirm expiry at both monthly and annual boundaries after a separately approved fix.

## Separate production decisions

1. **Migration review only.** Confirm the production target, recovery point, named rollback owner and exact schema differences under a separate authorization. Review only the differences from the [candidate contract](./RELEASE_CANDIDATE.md), including the plan constraint and billing permissions. No automatic reuse of staging SQL. Keep payments paused. If no change is needed, skip migration.
2. **Migration execution.** Approve the exact reviewed SQL and change window separately. Require no open holds, a single guarded transaction, unchanged balances, order history, role isolation and pricing checks. Roll back on discrepancy.
3. **Deployment.** After sandbox and external gates pass, approve a specific rebuilt candidate digest and a single deployment route. Record the previous Worker version, verify bindings and prevent an unintended automatic deploy. Monitor sign-in, order state and credit reconciliation. Roll back the Worker to the recorded version on failure. Preserve orders and ledger history. Do not reverse credits or restore a database automatically.
4. **Live sales.** Require explicit activation approval after provider readiness and verified delivery. A production deployment does not authorize activation, real charges, DNS changes or a paid upgrade.
