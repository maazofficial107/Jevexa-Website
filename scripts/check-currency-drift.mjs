#!/usr/bin/env node
// C-08 monthly currency-drift review (READ-ONLY).
// Compares the fixed Polar catalog prices (via the public charge-quote API,
// display = charge for the 48 payment currencies; KWD is estimate-only and
// excluded) against the live spot rates served by /api/currency/rates.
// Flags any currency whose median implied rate drifts more than +/-3% from
// spot. This script never changes prices; repricing is an owner decision
// (see docs/currency-drift-review.md).
//
// Usage: node scripts/check-currency-drift.mjs [--base https://jevexaai.com] [--threshold 3]

const args = process.argv.slice(2);
const base = (args.includes("--base") ? args[args.indexOf("--base") + 1] : "https://jevexaai.com").replace(/\/$/, "");
const threshold = args.includes("--threshold") ? Number(args[args.indexOf("--threshold") + 1]) : 3;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJson(path) {
  const res = await fetch(base + path, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`GET ${path} -> HTTP ${res.status}`);
  return res.json();
}

const ratesPayload = await getJson("/api/currency/rates");
const rates = ratesPayload.rates || {};
const minorUnits = ratesPayload.minorUnits || {};
const currencies = (ratesPayload.paymentSupported || []).filter((c) => c !== "USD");

console.log(`JEVEXA currency drift check — ${new Date().toISOString()}`);
console.log(`Base: ${base}  Threshold: +/-${threshold}%  Currencies: ${currencies.length} (+USD base, KWD estimate-only excluded)`);
console.log("currency  spot(per USD)  median implied  median drift%  products  verdict");

const flagged = [];
for (const code of currencies) {
  // Stay well under the billing API's 60/min/IP bucket.
  await sleep(1200);
  const quote = await getJson(`/api/billing/charge-quote?currency=${code}`);
  const minor = minorUnits[code] ?? 2;
  const drifts = [];
  const impliedRates = [];
  for (const charge of Object.values(quote.charges || {})) {
    if (charge.estimateOnly || charge.chargeCurrency !== code) continue;
    const local = charge.chargeAmountMinor / 10 ** minor;
    const usd = charge.usdAmountMinor / 100;
    if (!(local > 0) || !(usd > 0)) continue;
    const implied = local / usd;
    impliedRates.push(implied);
    drifts.push((implied / rates[code] - 1) * 100);
  }
  if (!drifts.length || !rates[code]) {
    console.log(`${code}  NO DATA (spot=${rates[code] ?? "missing"})`);
    continue;
  }
  drifts.sort((a, b) => a - b);
  impliedRates.sort((a, b) => a - b);
  const mid = Math.floor(drifts.length / 2);
  const medianDrift = drifts.length % 2 ? drifts[mid] : (drifts[mid - 1] + drifts[mid]) / 2;
  const medianImplied = impliedRates.length % 2 ? impliedRates[mid] : (impliedRates[mid - 1] + impliedRates[mid]) / 2;
  const verdict = Math.abs(medianDrift) > threshold ? "REVIEW (owner repricing decision)" : "ok";
  if (verdict !== "ok") flagged.push({ code, medianDrift });
  console.log(
    `${code}  ${rates[code]}  ${medianImplied.toFixed(4)}  ${medianDrift >= 0 ? "+" : ""}${medianDrift.toFixed(2)}%  ${drifts.length}  ${verdict}`
  );
}

console.log("");
if (flagged.length) {
  console.log(`FLAGGED ${flagged.length}: ${flagged.map((f) => `${f.code} ${f.medianDrift >= 0 ? "+" : ""}${f.medianDrift.toFixed(2)}%`).join(", ")}`);
  console.log("Positive drift = fixed price above spot (customer pays more than spot; conversion risk).");
  console.log("Negative drift = fixed price below spot (margin risk). No prices were changed by this script.");
  process.exitCode = 2;
} else {
  console.log("No currency beyond threshold. No prices were changed by this script.");
}
