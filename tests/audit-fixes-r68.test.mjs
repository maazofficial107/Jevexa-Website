import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = f => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('r68: turnstile loader retries transient script failures, check unchanged', () => {
  const src = read('turnstile.js');
  assert.match(src, /loadAttempts: 3/);
  assert.match(src, /loadTurnstileOnce/);
  assert.match(src, /press Retry/);
  // Server verification is untouched: token still requested via widget.
  assert.match(src, /api\.execute/);
});

test('r68: failed chat message lives only in failed bubble, not composer', () => {
  const src = read('credits.js');
  assert.match(src, /failedBubble/);
  assert.match(src, /if \(failedBubble\) return;/);
  assert.doesNotMatch(src, /back in the composer/);
});

test('r68: annual pricing headlines exact yearly total', () => {
  const pricing = read('pricing.html');
  for (const [annual] of [['$48'], ['$144'], ['$278'], ['$470']]) {
    assert.ok(pricing.includes(`data-annual="${annual}"`), annual);
  }
  assert.doesNotMatch(pricing, /data-annual="\$4"/);
  assert.match(pricing, /id="pricingIntro"/);
  assert.match(pricing, /Annual prices are shown/);
  const script = read('script.js');
  assert.match(script, /amount\.dataset\.yearly = String\(plan\.annualEligible \? annualTotal/);
  assert.match(script, /per year, billed yearly/);
  // Prices/credits unchanged
  assert.match(pricing, /1,000 credits\/mo/);
  assert.match(pricing, /15,000 credits\/mo/);
});

test('r68: orbit cards show accurate access states', () => {
  const script = read('script.js');
  assert.match(script, /title: 'Workflow Automation', state: 'Free Sign-In'/);
  assert.match(script, /title: 'Mini CRM', state: 'Free Sign-In'/);
  assert.match(script, /title: 'AI Chat', state: 'Guest Open'/);
  assert.doesNotMatch(script, /state: 'Live'/);
  const index = read('index.html');
  assert.doesNotMatch(index, /hero-orbit-state">Live</);
});

test('r68: duplicate claims trimmed, headings have accessible spaces', () => {
  const index = read('index.html');
  assert.doesNotMatch(index, /Free sign-in required \(100 credits\)/);
  assert.match(index, /Do the work of a team\.<br>/);
  assert.match(index, /aria-label="Choose Your Power Level"/);
  // Best-place claims remain (V16 hero: 10 service chips, guest CTA)
  assert.equal((index.match(/data-jv16-svc=/g) || []).length, 10);
  assert.match(index, /Try 6 Free Tools — No Sign-up/);
  assert.match(index, /100 welcome credits/);
});

test('r68: data tool does not pre-render sample results; NANP phones normalize', () => {
  const data = read('data-mgmt.js');
  assert.match(data, /renderEmptyState\(`Sample dataset loaded — press Clean/);
  assert.doesNotMatch(data, /counters are never 0/);
  assert.match(data, /normalizePhoneE164/);
  const worker = read('worker.js');
  assert.match(worker, /normalizePhoneE164/);
  // Bare ambiguous 10-digit still flagged, invalid data still flagged
  assert.match(data, /Ambiguous phone number/);
  assert.match(data, /Invalid email — kept for review/);
  assert.match(data, /Negative monetary value/);
});

test('r68: compact auth layout keeps signup button reachable', () => {
  const css = read('flagship-anim.css');
  assert.match(css, /@media \(max-height:980px\)/);
  assert.match(css, /\.login-submit\{min-height:48px;position:sticky;bottom:0\}/);
});

test('r68: asset version bumped', () => {
  assert.match(read('scripts/build-assets.mjs'), /ASSET_VERSION = "r180-20270102"/);
  assert.match(read('index.html'), /r180-20270102/);
});
