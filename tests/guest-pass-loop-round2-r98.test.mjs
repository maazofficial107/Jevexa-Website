import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const read = f => fs.readFileSync(new URL('../'+f, import.meta.url),'utf8');

test('asset version bumped consistently past immutable-cache r98', () => {
  assert.match(read('scripts/build-assets.mjs'), /ASSET_VERSION = "r131-20261230"/);
  for (const f of ['index.html','script.js','credits.js']) {
    assert.match(read(f), /r131-20261230/, f);
    assert.doesNotMatch(read(f), /r98-20261227/, f);
  }
  assert.match(read('_headers'), /\/assets\/js\/\*\n  Cache-Control: public, max-age=31536000, immutable/);
  assert.match(read('_headers'), /\/\*\.html\n  Cache-Control: public, max-age=0, must-revalidate/);
});

test('chat guest send shows visible Verifying state before explicit loader', () => {
  const c = read('credits.js');
  assert.match(c, /function showTurnstileVerifying\(\)/);
  assert.match(c, /turnstileNoticeText\.textContent = 'Verifying security check…'/);
  const acquire = c.slice(c.indexOf('async function acquireChatTurnstileToken'), c.indexOf('const STREAM_READ_IDLE_TIMEOUT_MS'));
  assert.ok(acquire.indexOf('showTurnstileVerifying();') < acquire.indexOf("window.JEVEXA_REQUEST_TURNSTILE('chat', watchdog.signal)"));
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
