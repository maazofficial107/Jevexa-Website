# C-08 — Monthly currency-drift review (fixed 48-currency catalog)

Owner: Muhammad Maaz. Created 2027-01-02 (ULTRA MAX fix round, platforms).
**No price changes are made by this process.** Repricing is always an explicit
owner decision; this review only measures drift.

## Why

JEVEXA charges fixed catalog prices in 48 currencies (display = charge; KWD is
estimate-only, charged in USD with disclosure). Fixed prices do not track FX,
so they drift away from spot over time:

- Drift **positive** (fixed price above spot): customer pays more than spot —
  conversion/trust risk, worst in the home market (PKR).
- Drift **negative** (fixed price below spot): silent margin loss.

## Monthly procedure (first Monday, with the weekly analytics report)

1. Run the read-only check (no token needed, public APIs only):
   `node scripts/check-currency-drift.mjs`
   - Compares every product's fixed charge (`/api/billing/charge-quote`) with
     spot (`/api/currency/rates`) for all 47 non-USD payment currencies.
   - Threshold: **±3%** median drift across the 11 products.
   - Exit code 2 = at least one currency flagged.
2. Record the flagged list + date in the monthly ops note.
3. If a currency stays beyond ±3% for **two consecutive monthly checks**, or
   beyond **±5%** once, bring the owner a repricing proposal (new fixed prices
   rounded to clean local amounts, USD prices/credits unchanged). Apply only
   after explicit owner approval, then re-run the script + verify
   display = charge on pricing/checkout for the changed currencies.
4. Never reprice on a single day's spike; spot source is daily
   (ExchangeRate-API via `/api/currency/rates`, age disclosed in the API).

## First run — 2027-01-02 (live, read-only)

Catalog last set 2026-12-23. All 47 currencies sit **above** spot
(+1.46% ILS to +4.11% EGP) — the catalog carries a built-in buffer, so there
is no margin-loss drift today; the risk is customer-side overpricing.

Flagged beyond +3% (20): PKR +3.30%, INR +3.12%, AED +3.06%, SAR +3.15%,
QAR +3.02%, BDT +3.16%, LKR +3.02%, NPR +3.07%, CNY +3.24%, NGN +3.42%,
KES +3.04%, EGP +4.11%, HKD +3.08%, KRW +3.21%, THB +3.02%, PHP +3.20%,
KZT +3.23%, ARS +3.14%, PEN +3.10%, UYU +3.26%.
Within threshold (27): EUR +2.19%, GBP +2.53%, JPY +2.98%, AUD +2.63%,
CAD +2.58%, CHF +2.34%, SGD +2.81%, MYR +2.54%, TRY +2.95%, ZAR +2.33%,
BRL +2.39%, MXN +2.45%, PLN +2.37%, SEK +2.31%, NOK +2.81%, DKK +2.35%,
NZD +2.28%, TWD +2.76%, IDR +2.90%, VND +2.94%, ILS +1.46%, CZK +2.60%,
HUF +2.79%, RON +2.55%, UAH +2.59%, CLP +2.44%, COP +1.91%.

State: **REVIEW** — first observation, no prices changed. Next check
2027-02-01 (approx.); if PKR/EGP remain >+3%, owner repricing proposal due
per step 3. USD truth unchanged: Lite $5/1,000, Pro $15/3,500, Max $29/7,500,
Ultra $49/15,000, annual $48/$144/$278/$470, Boost $5/750, $10/2,000,
$25/5,500.
