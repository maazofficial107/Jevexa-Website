import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const read = f => fs.readFileSync(new URL('../'+f, import.meta.url),'utf8');

test('asset version bumped consistently past immutable-cache r98', () => {
  assert.match(read('scripts/build-assets.mjs'), /ASSET_VERSION = "r175-20270102"/);
  for (const f of ['index.html','script.js','credits.js']) {
    assert.match(read(f), /r175-20270102/, f);
    assert.doesNotMatch(read(f), /r98-20261227/, f);
  }
  assert.match(read('_headers'), /\/assets\/js\/\*\n  Cache-Control: public, max-age=31536000, immutable/);
  assert.match(read('_headers'), /\/\*\.html\n  Cache-Control: public, max-age=0, must-revalidate/);
});

test('chat guest send: no verifying banner fast path, delayed pill only (QA-N06)', () => {
  const c = read('credits.js');
  // Owner-strengthened r132: composer banner is terminal error + Retry
  // only; a fast send shows no verifying text anywhere.
  assert.doesNotMatch(c, /function showTurnstileVerifying\(\)/);
  assert.doesNotMatch(c, /turnstileNoticeText\.textContent = 'Verifying security check…'/);
  const acquire = c.slice(c.indexOf('async function acquireChatTurnstileToken'), c.indexOf('const STREAM_READ_IDLE_TIMEOUT_MS'));
  assert.match(acquire, /TURNSTILE_VERIFYING_PILL_DELAY_MS/);
  assert.match(acquire, /setTimeout\(\(\) => \{[\s\S]*?typingEl\.dataset\.phase = 'verifying'/);
  assert.match(acquire, /\} finally \{\s*if \(verifyingPillTimer !== null\) clearTimeout\(verifyingPillTimer\);/);
  // Token still acquired per send before dispatch; notice cleared on success.
  assert.ok(acquire.indexOf("window.JEVEXA_REQUEST_TURNSTILE('chat', watchdog.signal)") > -1);
  assert.match(acquire, /clearTurnstileNotice\(\);\n            return token;/);
});

test('duplicate Retry is structurally removed, recreated only without bubble retry', () => {
  const c = read('credits.js');
  assert.match(c, /turnstileRetryButton\?\.remove\(\);/);
  assert.match(c, /if \(bubbleRetry\) removeTurnstileNoticeRetry\(\);\n        else ensureTurnstileNoticeRetry\(\);/);
  assert.doesNotMatch(c, /turnstileRetryButton\.hidden = Boolean\(bubbleRetry\)/);
});

test('turnstile module import retries with distinct URLs (no cached import failure)', () => {
  const s = read('script.js');
  assert.match(s, /async function loadTurnstileModule\(attemptOffset = 0\)/);
  assert.match(s, /attempt < 3/);
  assert.match(s, /TURNSTILE_MODULE_URL\}&retry=\$\{retryIndex\}/);
  assert.match(s, /const challenge = await loadTurnstileModule\(\)/);
});
