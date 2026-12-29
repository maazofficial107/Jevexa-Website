// Round 3: invisible-widget token timeout on an explicit guest
// send/generate must escalate to a VISIBLE managed Turnstile widget
// (appearance 'always') the user can complete, instead of dead-ending.
// Chat + Content share turnstile.js, so both paths inherit this.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const read = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const turnstile = read('turnstile.js');

test('asset version bumped past r98c immutable cache', () => {
  assert.match(read('scripts/build-assets.mjs'), /ASSET_VERSION = "r119-20261230"/);
  for (const f of ['index.html', 'script.js', 'credits.js']) {
    assert.match(read(f), /r119-20261230/, f);
    assert.doesNotMatch(read(f), /r98c-20261227/, f);
  }
});

test('visible escalation waits a generous 60s, passive bound unchanged', async () => {
  const { TURNSTILE_TIMEOUTS } = await import('../turnstile.js');
  assert.equal(TURNSTILE_TIMEOUTS.passiveMs, 10000);
  assert.equal(TURNSTILE_TIMEOUTS.visibleMs, 60000);
  assert.match(turnstile, /timer = setTimeout\(\(\) => fail\(FINAL_TIMEOUT_MESSAGE, 'visible-timeout', 'token'\), boundedMs\(TURNSTILE_VISIBLE_TIMEOUT_MS\)\)/);
});

test('passive timeout escalates explicit sends, never silent prewarm', () => {
  assert.match(turnstile, /if \(!silentPrewarm && escalateToVisible\(\)\) return;/);
  assert.match(turnstile, /silentPrewarm\n\s+\? 'Security check requires interaction\.'/);
  assert.match(turnstile, /const escalateToVisible = \(\) => \{\n\s+if \(silentPrewarm \|\| settled \|\| escalationCount >= 3\) return false;/);
});

test('visible widget is managed appearance always, dialog opened first', () => {
  assert.match(turnstile, /appearance: visible \? 'always' : 'interaction-only'/);
  assert.match(turnstile, /execution: visible \? 'render' : 'execute'/);
  const esc = turnstile.slice(turnstile.indexOf('const escalateToVisible'), turnstile.indexOf('const onWidgetError'));
  assert.ok(esc.indexOf('showModal') > -1 && esc.indexOf('showModal') < esc.indexOf('renderWidget(true)'),
    'dialog visible before widget renders');
  assert.match(esc, /classList\.remove\('is-turnstile-stealth'\)/);
  assert.match(esc, /Please complete the security check below to continue\. Your request is kept\./);
});

test('exactly one widget: invisible removed before visible render, cleanup on settle', () => {
  const esc = turnstile.slice(turnstile.indexOf('const escalateToVisible'), turnstile.indexOf('const onWidgetError'));
  assert.match(esc, /api\.remove\?\.\(state\.widgetId\)/);
  assert.match(esc, /state\.mount\.replaceChildren\(\)/);
  assert.match(turnstile, /if \(visibleEscalated\) \{[\s\S]*?api\.remove\?\.\(state\.widgetId\)[\s\S]*?state\.rendered = false;/);
});

test('widget error escalates once; visible failure is honest final error', () => {
  assert.match(turnstile, /if \(!visibleEscalated\) \{\s+if \(escalateToVisible\(\)\) return true;/);
  assert.match(turnstile, /visibleEscalated && \(widgetCode === 'expired' \|\| widgetCode === 'timeout'\)/);
});

test('cancel/Escape restores focus and keeps request (draft preserved by callers)', () => {
  assert.match(turnstile, /dialog\.addEventListener\('cancel', event => \{/);
  assert.match(turnstile, /const cancel = \(\) => \{[\s\S]*?settle\(reject, new Error\('Security check cancelled\.'\)\)/);
  assert.match(turnstile, /previousFocus\.focus\(\{ preventScroll: true \}\)/);
});

test('chat and content both route through the same escalation path with own action', () => {
  assert.match(read('credits.js'), /window\.JEVEXA_REQUEST_TURNSTILE\('chat', watchdog\.signal\)/);
  assert.match(read('content.js'), /window\.JEVEXA_REQUEST_TURNSTILE\?\.\('content'\)/);
  assert.match(turnstile, /requestPersistentChatToken\(api, config\.turnstileSiteKey, signal, \{ action \}\)/);
  assert.doesNotMatch(turnstile, /action: 'chat',\n\s+execution/);
});

test('sign-in alternative exactly once per surface', () => {
  // Chat notice appends it; turnstile messages must not carry it too.
  assert.match(read('credits.js'), /showTurnstileNotice\(`\$\{recoveryMessage\} You can also sign in free to continue\.`\)/);
  assert.doesNotMatch(turnstile, /sign in free to continue/);
  // Content appends it for security errors lacking it.
  assert.match(read('content.js'), /security check\/i\.test\(guestErrMessage\) && !\/sign in\/i\.test\(guestErrMessage\)/);
});

test('mobile: compact widget under 380px, iframe cannot overflow dialog', () => {
  assert.match(turnstile, /window\.innerWidth < 380 \? 'compact' : 'normal'/);
  assert.match(read('styles.css'), /#jevexaTurnstileDialog \.security-widget iframe \{ max-width: 100%; \}/);
  assert.match(read('styles.css'), /#jevexaTurnstileDialog \{\n\s+width: min\(360px, calc\(100% - 24px\)\)/);
});

test('CSP allows challenges script/frame/connect (visible widget can load)', () => {
  const headers = read('_headers');
  assert.match(headers, /script-src[^;]*https:\/\/challenges\.cloudflare\.com/);
  assert.match(headers, /frame-src 'self' https:\/\/challenges\.cloudflare\.com/);
  assert.match(headers, /connect-src[^;]*https:\/\/challenges\.cloudflare\.com/);
});

test('protection not weakened: token still required and server-verified', () => {
  assert.doesNotMatch(turnstile, /turnstileEnabled !== true\) return '[^']+'/);
  assert.match(read('worker.js'), /siteverify/);
  assert.match(turnstile, /callback: token => \{ if \(live\(\)\) state\.activeCallbacks\.onToken\(token\); \}/);
});
