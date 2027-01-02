import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = f => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('r71: content guest error shows a real Retry button, brief kept', () => {
  const src = read('content.js');
  assert.match(src, /function showContentRetry\(snapshot = lastFailedRequest\?\.snapshot\)/);
  // Guest catch and signed-in catch both use the shared helper.
  assert.ok((src.match(/showContentRetry\(/g) || []).length >= 3);
  assert.match(src, /Your brief is kept above\{kept\} — press Retry/);
  assert.match(src, /Retry generation for/);
});

test('r71: guest-tries pill cannot shrink or clip its number', () => {
  const css = read('flagship.css');
  assert.match(css, /\.workspace-credits-badge\{flex:0 0 auto;white-space:nowrap;overflow:visible\}/);
  assert.match(css, /\.tool-workspace \.workspace-header,\.tool-workspace \.workspace-top-bar\{flex-wrap:wrap/);
});

test('r71: social sample draft is labelled until user generates', () => {
  const social = read('social.js');
  const index = read('index.html');
  assert.match(social, /is_sample: true/);
  assert.match(social, /socialSampleBadge/);
  assert.match(social, /sampleBadge\.hidden = data\.is_sample !== true/);
  assert.match(index, /id="socialSampleBadge"[^>]*>Sample draft/);
});

test('r71: social fallback names concrete facts, hashtags spaced', () => {
  // r150: the local fallback lives in shared social-copy.mjs (worker +
  // client); the Free bullet uses the localized frame label.
  const social = read('social-copy.mjs');
  assert.match(social, /firstCountMatch/);
  assert.match(social, /detailBullets\.push\(`• \$\{L\.free\}: \$\{freePhrase\}/);
  assert.match(social, /announcementOpener/);
  assert.match(read('social.js'), /buildLocalSocialDraft/);
  const css = read('flagship.css');
  assert.match(css, /#socialHashtags\{display:inline-flex;flex-wrap:wrap;gap:6px/);
});

test('r71: signup submit reachable on short viewports', () => {
  const css = read('flagship.css');
  assert.match(css, /\.login-submit\{position:sticky;bottom:0/);
  assert.match(css, /@media\(max-height:980px\)/);
  assert.match(css, /@media\(max-height:820px\)/);
});

test('r71: media-kit section nav has no visible horizontal scrollbar', () => {
  const mk = read('media-kit.html');
  assert.match(mk, /\.mk-nav-in\{[^}]*scrollbar-width:none/);
  assert.match(mk, /\.mk-nav-in::-webkit-scrollbar\{display:none/);
});

test('r71: homepage claims deduped, prices/credits unchanged', () => {
  const index = read('index.html');
  assert.doesNotMatch(index, /<span class="telemetry-item">One Wallet<\/span>/);
  assert.doesNotMatch(index, /free welcome<br>credits/);
  // V16 hero replaced the old badge/signup CTA: guest CTA + 10 chips,
  // 100 welcome credits claim kept in its best place below the hero.
  assert.match(index, /Try 6 Free Tools — No Sign-up/);
  assert.match(index, /10 AI Tools/);
  assert.equal((index.match(/data-jv16-svc=/g) || []).length, 10);
  assert.match(index, /4 tools require free sign-in<\/strong> \(100 welcome credits included\)/);
});

test('r71: plain login/signup clears stale checkout intent', () => {
  const script = read('script.js');
  assert.match(script, /plainAuthEntry/);
  assert.match(script, /localStorage\.removeItem\('jevexa_resume_checkout'\)/);
  // Checkout flow still stores intent from the ?checkout= param.
  assert.match(script, /localStorage\.setItem\('jevexa_resume_checkout', checkoutFromUrl\)/);
});

test('r71: CI workflow present and runs the test suite', () => {
  // Integration cannot push workflow files (403); until the owner copies
  // docs/ci-workflow.yml to .github/workflows/ci.yml, validate the copy.
  const ci = fs.existsSync(new URL('../.github/workflows/ci.yml', import.meta.url))
    ? read('.github/workflows/ci.yml')
    : read('docs/ci-workflow.yml');
  assert.match(ci, /name: CI/);
  assert.match(ci, /npm test/);
  assert.match(ci, /actions\/checkout@v4/);
});

test('r71: homepage SEO meta/canonical/OG/structured data', () => {
  const index = read('index.html');
  assert.match(index, /AI automation tools workspace/);
  assert.match(index, /<link rel="canonical" href="https:\/\/jevexaai\.com\/">/);
  assert.match(index, /property="og:title"/);
  assert.match(index, /"@type": "ItemList"/);
  assert.match(index, /tools\/ai-chatbot/);
});

test('r71: boost/checkout unready state is honest, not "coming soon"', () => {
  assert.doesNotMatch(read('boost.js'), /coming soon/i);
  assert.doesNotMatch(read('checkout.js'), /coming soon/i);
  assert.match(read('boost.js'), /not available for purchase right now/);
  assert.match(read('checkout.js'), /Checkout unavailable/);
  // Ready path still proceeds to Polar.
  assert.match(read('checkout.js'), /Continue to Polar/);
});

test('r71: asset version bumped', () => {
  assert.match(read('scripts/build-assets.mjs'), /ASSET_VERSION = "r179-20270102"/);
  assert.match(read('index.html'), /r179-20270102/);
});
