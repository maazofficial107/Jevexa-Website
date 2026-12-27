import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const read = f => fs.readFileSync(new URL('../'+f, import.meta.url),'utf8');
test('explicit turnstile load bypasses prewarm cooldown, 3 attempts 8s',()=>{
  const s=read('turnstile.js');
  assert.match(s,/TURNSTILE_SCRIPT_TIMEOUT_MS = 8000/);
  assert.match(s,/loadAttempts: 3/);
  assert.match(s,/loadTurnstile\(\{ force: true \}\)/);
  assert.match(s,/!force && !turnstileLoader && lastTurnstileLoadError/);
});
test('exactly one retry: notice button hidden when bubble retry exists',()=>{
  assert.match(read('credits.js'),/turnstileRetryButton\.style\.display = bubbleRetry \? 'none' : ''/);
  assert.match(read('chat-flagship.css'),/\.chat-turnstile-notice button\[hidden\] \{display:none!important\}/);
});
test('content tries sync uses known count, header cache skeleton',()=>{
  assert.match(read('content.js'),/syncGuestContentBanner\(nextUsed\)/);
  assert.match(read('content.js'),/JEVEXA_GET_GUEST_STATUS\(true\)/);
  assert.match(read('script.js'),/guestStatusCache = \{ triesLimit: 3, chat: \{\}, content: \{\} \}/);
});
test('challenges preconnect present',()=>{
  assert.match(read('index.html'),/rel="preconnect" href="https:\/\/challenges\.cloudflare\.com"/);
});
