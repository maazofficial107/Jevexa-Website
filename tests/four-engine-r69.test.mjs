import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ACTIVE_ENGINES, ACTIVE_PLAN_TIER_CEILING, FEATURE_FLAGS, authorizeCombination, publicPlatformConfig } from '../platform-config.mjs';
import { rates, calculateUsageCredits } from '../credit-policy.mjs';

const read = f => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('r69: four engines active with owner entitlement', () => {
  assert.equal(FEATURE_FLAGS.targetArchitecture, true);
  assert.equal(publicPlatformConfig().targetArchitectureEnabled, true);
  assert.deepEqual(ACTIVE_ENGINES.map(e => [e.name, e.multiplier, e.minPlan]), [
    ['Jevexa Fast', 1, 'free'],
    ['Jevexa Smart', 2.5, 'lite'],
    ['Jevexa Deep', 5, 'pro'],
    ['Jevexa Expert', 8, 'max'],
  ]);
  assert.deepEqual({ ...ACTIVE_PLAN_TIER_CEILING }, {
    free: 'lite', starter: 'pro', lite: 'pro', pro: 'max',
    business: 'ultra', max: 'ultra', ultra: 'ultra',
  });
  // Forged locked engines rejected by authorization matrix
  assert.equal(authorizeCombination({ plan: 'lite', engineId: 'jevexa_max', reasoningId: 'medium' }).allowed, false);
  assert.equal(authorizeCombination({ plan: 'pro', engineId: 'jevexa_ultra', reasoningId: 'high' }).allowed, false);
  assert.equal(authorizeCombination({ plan: 'pro', engineId: 'jevexa_max', reasoningId: 'high' }).allowed, true);
  assert.equal(authorizeCombination({ plan: 'max', engineId: 'jevexa_ultra', reasoningId: 'high' }).allowed, true);
  assert.equal(authorizeCombination({ plan: 'free', engineId: 'jevexa_core', reasoningId: 'low' }).allowed, true);
  // Reasoning gates unchanged
  assert.equal(authorizeCombination({ plan: 'max', engineId: 'jevexa_ultra', reasoningId: 'maximum' }).allowed, false);
  assert.equal(authorizeCombination({ plan: 'ultra', engineId: 'jevexa_ultra', reasoningId: 'maximum' }).allowed, true);
});

test('r69: credit formula MAX(0.1, tokens/1000 x multiplier) + add-ons', () => {
  assert.deepEqual({ ...rates }, { lite: 1, pro: 2.5, max: 5, ultra: 8 });
  assert.equal(calculateUsageCredits({ tier: 'max', totalTokens: 1000 }).credits, 5);
  assert.equal(calculateUsageCredits({ tier: 'max', totalTokens: 2000, searches: 1 }).credits, 16);
  // Generated image settles EXACTLY flat Standard 12: Ultra token
  // multiplier (1000 tokens = 8) never stacks on top.
  const ultraImage = calculateUsageCredits({ tier: 'ultra', totalTokens: 1000, generatedImages: 1 });
  assert.equal(ultraImage.credits, 12);
  assert.equal(ultraImage.totalTokens, 0);
  assert.equal(ultraImage.providerTokens, 1000);
  assert.equal(calculateUsageCredits({ tier: 'lite', totalTokens: 10 }).credits, 0.1);
  assert.equal(calculateUsageCredits({ tier: 'max', totalTokens: 5000, executed: false }).credits, 0);
});

test('r69: no old Deep Reasoning engine claim on customer surfaces', () => {
  for (const f of ['index.html', 'pricing.html', 'about.html', 'terms.html', 'llms.txt', 'support.js', 'credits.js']) {
    assert.doesNotMatch(read(f), /Deep Reasoning \(8\.0x\)/, f);
  }
  assert.match(read('index.html'), /Jevexa Deep \(5\.0x\)/);
  assert.match(read('pricing.html'), /Jevexa Expert/);
  assert.match(read('llms.txt'), /Jevexa Deep \(5\.0x, Pro\+\)/);
});

test('r69: migration 28 updates DB rate + config, rollback documented', () => {
  const sql = read('supabase/migrations/20261225000100_four_engine_activation.sql');
  assert.match(sql, /ai_chat_max/);
  assert.match(sql, /credits_per_1000_tokens = 5\.00/);
  assert.match(sql, /target_architecture_enabled = true/);
  assert.match(sql, /Rollback/);
});

test('r69: spacious chat layout CSS', () => {
  const css = read('chat-flagship.css');
  assert.match(css, /r69 spacious professional chat/);
  assert.match(css, /--jv-col:min\(800px,calc\(100% - 32px\)\)/); // r78 calm column supersedes r69 widening
  assert.doesNotMatch(css.slice(css.indexOf('r78 calm')), /--jv-col:min\(1320px/);
  assert.match(css, /@media\(max-width:767px\)/);
  assert.match(css, /height:var\(--vvh,100dvh\)/);
});

test('r69: margin impact of 5x Max engine is quantified, prices unchanged', () => {
  // Worst case: a Pro user ($15 / 3,500 credits) spends every credit on
  // Jevexa Deep at 5 credits per 1k tokens = 700k flagship tokens.
  // Repo provider price table (worker PROVIDER_MODEL_USD_PER_1M):
  // gemini-4-carbon $4/$20, claude-sonnet-4.6 $3/$15, gemini-3.8-flash
  // fallback $0.75/$3.75 per 1M. At a 50/50 in/out mix that is
  // $12 / $9 / $2.25 per 1M tokens.
  const tokens = 3500 / 5 * 1000;
  assert.equal(tokens, 700000);
  const worst = tokens / 1e6 * 12;   // all gemini-4-carbon
  const mid = tokens / 1e6 * 9;      // all claude-sonnet-4.6
  assert.ok(Math.abs(worst - 8.4) < 0.01);
  assert.ok(Math.abs(mid - 6.3) < 0.01);
  // Gross margin before Polar fees/search: ~44% worst route, ~58% mid.
  // Thinner than the old shape (Pro could not reach the flagship tier;
  // Max paid 8 credits for the same tokens) — owner margin decision,
  // prices/credits intentionally unchanged in r69. Live cost benchmark
  // still unverified until provider funding next month.
  assert.ok((15 - worst) / 15 > 0.4 && (15 - worst) / 15 < 0.5);
  assert.ok((15 - mid) / 15 > 0.55);
  const pricing = read('pricing.html');
  assert.match(pricing, /\$15/);
  assert.match(pricing, /3,500 credits\/mo/);
});
