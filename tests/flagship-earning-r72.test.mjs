import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = f => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('r73: asset version bumped so immutable cache cannot serve stale r72', () => {
  assert.match(read('scripts/build-assets.mjs'), /ASSET_VERSION = "r183-20270102"/);
});

test('r72: credit usage examples disclose system/context tokens honestly', () => {
  for (const f of ['pricing.html', 'index.html']) {
    const html = read(f);
    assert.match(html, /system instructions are never charged/);
    assert.match(html, /cover roughly 500 such short Fast turns/);
    assert.doesNotMatch(html, /roughly 100 short Core replies/);
  }
  // r125: decimal draft-estimate footer removed by owner; no estimate line.
  assert.doesNotMatch(read('credits.js'), /Draft estimate/);
});

test('r72: support Pro answer includes Jevexa Deep engine', () => {
  for (const f of ['support.js', 'worker.js']) {
    assert.match(read(f), /\*\*Jevexa Deep \(5\.0x\)\*\* unlocked/);
  }
});

test('r72: upgrade modal goes to checkout with price and guest free path', () => {
  const src = read('script.js');
  assert.match(src, /\/checkout\?plan=\$\{encodeURIComponent\(normalizedPlan\)\}&cycle=monthly/);
  assert.match(src, /Upgrade to \$\{cleanPlan\} — \$/);
  assert.match(src, /Create free account — 100 credits/);
  assert.doesNotMatch(src, /✦ Free Trial/);
});

test('r72: flagship contrast gradient and tap targets', () => {
  const css = read('flagship.css');
  assert.match(css, /--jv-cta:linear-gradient\(120deg,#7C3AED/);
  assert.match(read('index.html'), /showcase-strip glass" style="grid-template-columns:repeat\(auto-fit/);
  assert.match(css, /\.content-preset-chip \{ min-height: 44px/);
  assert.match(css, /\.legal-section ul { list-style: none/);
  assert.match(read('flagship-anim.css'), /#how \.step\{[^}]*min-height:0/);
});

test('r72: SSRF guard strips trailing dot and pins https:443 every hop', () => {
  const w = read('worker.js');
  assert.match(w, /replace\(\/\\\.\$\/, ""\)/);
  assert.match(w, /current\.protocol !== "https:" \|\| \(current\.port && current\.port !== "443"\)/);
});

test('r72: manual activation endpoint removed (Polar-only)', () => {
  const w = read('worker.js');
  assert.doesNotMatch(w, /request-activation|handleActivationRequest/);
  assert.doesNotMatch(read('script.js'), /request-activation|activationForm/);
});

test('r72: metered handlers rate-limited per user, health cached', () => {
  const w = read('worker.js');
  assert.ok((w.match(/allowMeteredUserRequest\(env,/g) || []).length >= 7);
  assert.match(w, /healthCache\.payload && Date\.now\(\) - healthCache\.at < 45_000/);
  assert.match(w, /releaseFeatureQuotaClaim/);
  assert.ok(fs.existsSync(new URL('../supabase/migrations/20261225000200_feature_quota_release.sql', import.meta.url)));
});

test('r72: checkout summary due-today and no auto-resume click', () => {
  const c = read('checkout.js');
  assert.match(c, /Due today: ' \+ formatCharge\(declaredCharge\(\)/); // r138 declaration-driven exact charge
  assert.match(c, /your selection is saved\. Review the summary/);
  assert.doesNotMatch(c, /button\.click\(\)/);
});

test('r72: content preset selected state and SMIL pause', () => {
  assert.match(read('content.js'), /aria-pressed/);
  assert.match(read('flagship-anim.js'), /pauseAnimations/);
});

test('r72: prices and credits unchanged', () => {
  const pricing = read('pricing.html');
  for (const s of ['$5/mo', '$15/mo', '$29/mo', '$49/mo', '1,000', '3,500', '7,500', '15,000']) {
    assert.ok(pricing.includes(s), s);
  }
});
