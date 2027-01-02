// r180 (owner-approved 2027-01-02): Live Web Search charge +2 -> +6
// credits per billable query. Prices, plan credits, annual prices and
// Boost packages unchanged. Server-authoritative: credit-policy is the
// single formula; SQL reserve/settle floor mirror it (migration #52).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { addOns, calculateUsageCredits, generationRange } from "../credit-policy.mjs";
import { CREDIT_FORMULA, publicPlatformConfig } from "../platform-config.mjs";
import { capExecutedSearchQueries, partialSettlementPlan, searchReservePlan } from "../worker-reliability.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = f => fs.readFileSync(path.join(repoRoot, f), "utf8");

test("authoritative constant: search = 6, image attachment stays 2, document stays 1", () => {
  assert.deepEqual({ ...addOns }, { search: 6, image: 2, document: 1 });
  assert.equal(CREDIT_FORMULA.addOns.search, 6);
  assert.equal(publicPlatformConfig().creditFormula.addOns.search, 6);
});

test("billable queries x 6: 1/2/3/5/10/50/100 queries = 6/12/18/30/60/300/600 credits", () => {
  for (const [queries, credits] of [[1, 6], [2, 12], [3, 18], [5, 30], [10, 60], [50, 300], [100, 600]]) {
    const usage = calculateUsageCredits({
      tier: "lite", promptTokens: 0, completionTokens: 0, searches: queries
    });
    assert.equal(usage.extraSurcharge, credits, `${queries} queries`);
    assert.equal(generationRange({ queries }).searchCredits, credits, `range ${queries}`);
  }
});

test("no search = no search charge; failed run charges 0 (refund path)", () => {
  assert.equal(calculateUsageCredits({ tier: "lite", promptTokens: 100, completionTokens: 100 }).extraSurcharge, 0);
  const failed = calculateUsageCredits({
    tier: "lite", promptTokens: 100, completionTokens: 100, searches: 3, executed: false
  });
  assert.equal(failed.credits, 0);
});

test("executed queries capped to reserved (no double-charge beyond hold)", () => {
  assert.equal(capExecutedSearchQueries({ executedQueries: 5, reservedQueries: 3 }), 3);
  assert.equal(capExecutedSearchQueries({ executedQueries: 2, reservedQueries: 3 }), 2);
  assert.equal(capExecutedSearchQueries({ executedQueries: 0, reservedQueries: 3 }), 0);
  // Reserve sizing unchanged: worst case 3, capped by daily headroom.
  assert.deepEqual({ ...searchReservePlan({ dailyLimit: 15, usedToday: 14 }) },
    { allowed: true, headroom: 1, reservedQueries: 1 });
  assert.equal(searchReservePlan({ dailyLimit: 15, usedToday: 15 }).allowed, false);
});

test("partial settlement defaults to 6 credits/query", () => {
  const plan = partialSettlementPlan({
    deliveredChars: 400, reservedCredits: 20, executedSearchQueries: 2, reservedSearchQueries: 3
  });
  assert.equal(plan.shouldSettle, true);
  assert.equal(plan.searchQueries, 2);
  // 2 queries x 6 = 12 held for search; token budget = 20 - 12 = 8 credits.
  assert.equal(plan.settleTokens, 100);
  const tight = partialSettlementPlan({
    deliveredChars: 400, reservedCredits: 10, executedSearchQueries: 3, reservedSearchQueries: 3
  });
  // 3x6=18 > cap: queries dropped until 1x6 fits under cap - 0.1.
  assert.equal(tight.searchQueries, 1);
});

test("migration #52 mirrors the 6-credit rule in SQL reserve + settle", () => {
  const sql = read("supabase/migrations/20270102000500_search_charge_6_credits.sql");
  assert.equal((sql.match(/v_search_count \* 6/g) || []).length, 3);
  assert.doesNotMatch(sql, /v_search_count \* 2/);
  assert.match(sql, /jevexa_credit_reserve/);
  assert.match(sql, /jevexa_credit_settle/);
});

test("no user-facing +2 search wording remains in key surfaces", () => {
  for (const f of ["credits.js", "index.html", "pricing.html", "terms.html",
    "support.js", "support-knowledge.mjs", "media-kit.html", "media-kit.json",
    "i18n-roman-urdu.js", "i18n-urdu.js", "i18n-hindi.js", "i18n-ar.js",
    "i18n-es.js", "i18n-fr.js", "i18n-de.js"]) {
    const src = read(f);
    assert.doesNotMatch(src, /\+2 credits per search query/, f);
    if (f === "terms.html") assert.match(src, /Each completed web search adds 6 credits/, f);
    else if (f.startsWith("media-kit")) assert.match(src, /web search adds \+6 credits per use/, f);
    else assert.match(src, /\+6 credits per search query/, f);
  }
});
