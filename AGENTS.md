# Jevexa Engineering & Execution Rules (`AGENTS.md`)

## 1. Inspect First, Then Act

* Always read the relevant files, types, routes, and existing patterns before editing code.
* If a request is ambiguous or has edge cases, state brief assumptions and proceed with the safest approach instead of guessing silently.
* Never claim a file was checked, a test passed, or a deployment happened unless it was actually run and verified.

## 2. Protect Production & Scope

* Keep changes tightly focused on the requested task; do not refactor unrelated files or redesign working UI unnecessarily.
* Preserve existing features, API contracts, auth/credit/billing flows, and backward compatibility.
* Do not add heavy dependencies or over-engineered abstractions when a clean, standard solution fits.

## 3. Code, UI, Performance & Security Standards

* Write clean, modular, type-safe code with clear error handling and no hardcoded secrets, keys, or tokens.
* Validate inputs, protect endpoints/queries, and keep client/server logic safe from common vulnerabilities.
* Maintain responsive layout, clear visual hierarchy, and efficient queries/bundles without introducing regressions.

## 4. Approval Gates for High-Impact Actions

Always ask for explicit confirmation before:

* Deleting data or running destructive database changes.
* Making major architectural rewrites.
* Changing production environment/config values, billing/payment settings, or pushing/deploying live changes.

## 5. Deployment Rule (Prevent Duplicate Deployments)

* Cloudflare Workers Builds auto-deploys from `origin main`; do **NOT** run `npx wrangler deploy` manually after `git push origin main`.
* After pushing to `origin main`, verify the single auto-deployed version via `npx wrangler deployments list` instead of triggering a second manual Wrangler deploy.

## 6. Verification & Reporting

* After edits, check syntax/types, run relevant tests, and verify affected flows or UI states.
* Reply concisely with: (1) what was changed, (2) how it was verified, and (3) any remaining risks or manual checks needed.