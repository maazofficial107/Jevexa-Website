// Round 4: EVERY explicit guest send/generate failure mode escalates
// to the visible dialog first — script-load, module-import, widget
// render, token timeout. Live r98d failure: terminal could-not-load
// within 30s, dialog never appeared, because loadTurnstile threw
// before any dialog existed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const read = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const turnstile = read('turnstile.js');
const script = read('script.js');

test('asset version bumped to r98e past immutable cache', () => {
  assert.match(read('scripts/build-assets.mjs'), /ASSET_VERSION = "r179-20270102"/);
  for (const f of ['index.html', 'script.js', 'credits.js']) {
    assert.match(read(f), /r179-20270102/, f);
    assert.doesNotMatch(read(f), /r98d-20261227/, f);
  }
});

test('script-load failure escalates to visible recovery, not terminal', () => {
  assert.match(turnstile, /catch \(loadError\) \{[\s\S]*?action === 'chat' \|\| action === 'content'[\s\S]*?requestVisibleRecoveryToken\(action, signal, config\.turnstileSiteKey\)/);
  const recovery = turnstile.slice(turnstile.indexOf('async function requestVisibleRecoveryToken'),
    turnstile.indexOf('export async function requestTurnstileToken'));
  // Dialog shown with loading instruction before fresh attempts.
  assert.ok(recovery.indexOf('showLoadingDialog()') > -1
    && recovery.indexOf('showLoadingDialog()') < recovery.indexOf('loadTurnstile({ force: true'),
    'dialog visible before recovery load attempts');
  assert.match(recovery, /The security check is loading\. Please wait — your request is kept\./);
  assert.match(recovery, /Loading security check…/);
  assert.match(recovery, /dialog\.showModal\(\)/);
  // Same open dialog handed to visible widget flow, 60s completion.
  assert.match(recovery, /requestPersistentChatToken\(api, siteKey, signal, \{ action, startVisible: true \}\)/);
  assert.match(turnstile, /TURNSTILE_VISIBLE_TIMEOUT_MS = 60000/);
});

test('fresh script attempts inside dialog use distinct retry URLs', () => {
  assert.match(turnstile, /turnstileScriptAttempt \+= 1/);
  assert.match(turnstile, /attempt > 1 \? `&retry=\$\{attempt\}` : ''/);
  assert.match(turnstile, /loadTurnstile\(\{ force: true, reload: cycle > 0 \}\)/);
  assert.match(turnstile, /loadTurnstileOnce\(\{ reload \}\)/);
});

test('render failure escalates visible, then fresh-script retry once', () => {
  assert.match(turnstile, /invisible-render-null'\)[\s\S]*?escalateToVisible\(\)\) return;/);
  assert.match(turnstile, /invisible-render-threw'\)[\s\S]*?escalateToVisible\(\)\) return;/);
  assert.match(turnstile, /error\?\.code === 'turnstile_render_error' && cycle === 0/);
  assert.match(turnstile, /err\.code = stage === 'render' \? 'turnstile_render_error'/);
  assert.match(turnstile, /startVisible[\s\S]*?escalateToVisible\(\)[\s\S]*?'visible-render-failed', 'render'/);
});

test('token timeout modes escalate before terminal error', () => {
  // Passive invisible timeout (round 3) still escalates.
  assert.match(turnstile, /if \(!silentPrewarm && escalateToVisible\(\)\) return;/);
  // After-interactive no-token escalates too.
  assert.match(turnstile, /after-interactive-callback[\s\S]*?escalateToVisible\?\.\(\)/);
  // Unsupported widget escalates via widget-error path.
  assert.match(turnstile, /'unsupported-callback': \(\) => \{ if \(live\(\)\) state\.activeCallbacks\.onWidgetError\?\.\('unsupported'\); \}/);
  assert.match(turnstile, /stage === 'token' \? 'turnstile_token_timeout'/);
});

test('module-import failure shows visible dialog with fresh attempts', () => {
  assert.match(script, /loadTurnstileModuleWithVisibleRecovery\(signal\)/);
  const helper = script.slice(script.indexOf('async function loadTurnstileModuleWithVisibleRecovery'),
    script.indexOf('async function requestTurnstileToken'));
  assert.match(helper, /The security check is loading\. Please wait — your request is kept\./);
  assert.ok(helper.indexOf('dialog.showModal()') < helper.indexOf('loadTurnstileModule(3)'),
    'dialog visible before recovery import attempts');
  assert.match(helper, /dialog\.remove\(\)/);
  assert.match(script, /const retryIndex = attemptOffset \+ attempt/);
  assert.match(script, /err\.code = 'turnstile_module_load'/);
  // Auth path keeps terminal error (guest scope), chat/content recover.
  assert.match(script, /action !== 'chat' && action !== 'content'/);
});

test('diagnostic codes distinguish script-load vs render vs token vs module', async () => {
  assert.match(turnstile, /logTurnstileDiagnostic\('script-load'/);
  assert.match(turnstile, /logTurnstileDiagnostic\('render'/);
  assert.match(turnstile, /logTurnstileDiagnostic\('widget-error'/);
  assert.match(turnstile, /logTurnstileDiagnostic\('visible-recovery', 'dialog-shown'\)/);
  assert.match(script, /\[turnstile\] module-load/);
  const mod = await import('../turnstile.js');
  const err = mod.turnstileLoadError('script-load');
  assert.equal(err.code, 'turnstile_script_load');
  assert.equal(err.turnstileStage, 'script-load');
  assert.equal(mod.turnstileLoadError('module-load').code, 'turnstile_module_load');
});

test('cancel during recovery loading keeps request, restores focus', () => {
  const recovery = turnstile.slice(turnstile.indexOf('async function requestVisibleRecoveryToken'),
    turnstile.indexOf('export async function requestTurnstileToken'));
  assert.match(recovery, /cancel: \(\) => rejectCancel\(turnstileCancelledError\(\)\)/);
  assert.match(recovery, /Promise\.race\(\[\s*loadTurnstile/);
  assert.match(recovery, /hideDialogSafely\(state\.dialog, state\.previousFocus\)/);
  assert.match(script, /Security check cancelled\./);
});

test('protection not weakened: token required, server-verified, no fake pass', () => {
  assert.match(read('worker.js'), /siteverify/);
  assert.doesNotMatch(turnstile, /requestVisibleRecoveryToken[\s\S]*?return '[^']*token[^']*'/i);
  assert.match(turnstile, /callback: token => \{ if \(live\(\)\) state\.activeCallbacks\.onToken\(token\); \}/);
});

test('cross-check defects fixed: focus, real reload, render recovery, single-flight', () => {
  // Focus captured by recovery is not overwritten by persistent flow.
  assert.match(turnstile, /if \(!silentPrewarm && !startVisible\) state\.previousFocus = document\.activeElement;/);
  // Reload genuinely re-injects script (loader promise cleared).
  assert.match(turnstile, /if \(reload\) \{[\s\S]*?turnstileLoader = null;/);
  // Normal-path visible-render failure routes into recovery cycle.
  assert.match(turnstile, /error\?\.code === 'turnstile_render_error' && !signal\?\.aborted[\s\S]*?requestVisibleRecoveryToken/);
  assert.match(turnstile, /'visible-render-failed', 'render'\)/);
  // Invalid token callback escalates.
  assert.match(turnstile, /invalid-token-callback'\)[\s\S]*?escalateToVisible\(\)\) return;/);
  // Stale widget cleaned when recovery dialog shows.
  assert.match(turnstile, /showLoadingDialog[\s\S]*?window\.turnstile\?\.remove\?\.\(state\.widgetId\)/);
  // Module import bounded + single-flight queue in script.js.
  assert.match(script, /Security check module load timed out/);
  assert.match(script, /let turnstileRequestQueue = Promise\.resolve\(\);/);
  assert.match(script, /turnstileRequestQueue\.then\(run, run\)/);
});

test('residual gaps fixed: render-fail routing, escalation cap, queued abort', () => {
  assert.match(turnstile, /escalationCount >= 3/);
  assert.match(turnstile, /if \(!visibleEscalated\) state\.activeCallbacks\?\.hideInteractive\(\);/);
  const invalid = turnstile.slice(turnstile.indexOf('invalid-token-callback'));
  assert.match(invalid, /'visible-render-failed', 'render'\)/);
  assert.match(script, /requestTurnstileTokenInner\(action, signal, options = \{\}\) \{\n    if \(signal\?\.aborted\)/);
});
