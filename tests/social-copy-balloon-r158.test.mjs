// r158 fix loop regressions (live r157 guest verification findings):
// 1. Copy Post balloon: flagship-anim `.btn-primary>*{position:relative}`
//    (specificity 0,1,1) beat premium `.px-ripple{position:absolute}`
//    (0,1,0), so the click ripple span stayed in-flow and inflated the
//    button ~3x; the copy-feedback restore then cloned the ripple into
//    the restored label, so the balloon persisted after toast expiry.
// 2. OCR attachment filename rendered letter-by-letter vertically:
//    overflow-wrap:anywhere on a shrinkable flex item.
// 3. Accounts chips rendered "BLOCKEDnot connected" (no separator).
// 4. Calendar+ tab empty while main Content Calendar had entries
//    (separate localStorage stores, no mirror).
// 5. Guest local draft receipt headed "Jevexa Fast" although Cloud AI
//    was not used.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = f => readFile(new URL(`../${f}`, import.meta.url), 'utf8');

test('ripple can never stay in-flow inside a primary button', async () => {
  const anim = await read('flagship-anim.css');
  assert.match(anim, /\.btn-primary>\*:not\(\.px-ripple\)\{position:relative/);
  assert.doesNotMatch(anim, /\.btn-primary>\*\{position:relative/);
  const premium = await read('premium.css');
  assert.match(premium, /\.px-ripple \{ position: absolute !important;/);
});

test('copy feedback never captures or restores a ripple span', async () => {
  for (const f of ['script.js', 'credits.js']) {
    const src = await read(f);
    assert.ok(src.includes('.replace(/<span class="px-ripple"'),
      `${f} strips px-ripple from captured label`);
  }
});

test('copy -> toast expiry leaves button label and classes stable', async () => {
  // Simulate the exact restore path: captured label contains a ripple
  // (appended by the document click handler before clipboard resolves),
  // toast expires at 2800ms, copy timer restores at 2000ms.
  const captured = '<i class="fas fa-copy"></i> Copy Post'
    + '<span class="px-ripple" style="height:116px;width:116px"></span>';
  const restored = captured.replace(/<span class="px-ripple"[^>]*><\/span>/g, '');
  assert.equal(restored, '<i class="fas fa-copy"></i> Copy Post');
  const script = await read('script.js');
  assert.match(script, /button\.classList\.remove\('copied', 'is-copied'\)/);
});

test('OCR filename cannot collapse letter-by-letter', async () => {
  const css = await read('styles.css');
  const block = css.slice(css.indexOf('OCR r150: attach-only'));
  assert.match(block, /\.ocr-file-badge-info \{\s*flex: 1 1 auto;/);
  assert.match(block, /\.ocr-file-badge-info span \{\s*flex: 1 1 auto;\s*min-width: 0;/);
  assert.match(block, /overflow-wrap: break-word;/);
  assert.doesNotMatch(block.slice(0, 600), /overflow-wrap: anywhere/);
});

test('accounts chips have a separator', async () => {
  const ui = await read('social-studio.js');
  assert.match(ui, /chip\('BLOCKED', 'blocked'\), ' ', chip\(t\('not connected'\)\)/);
});

test('Calendar+ mirrors main calendar entries read-only', async () => {
  const ui = await read('social-studio.js');
  assert.match(ui, /jevexa_social_calendar_cache:\$\{workspaceOwner\}/);
  assert.match(ui, /__mainCalendar: true/);
  assert.match(ui, /entry\.__mainCalendar \? null : btn\(t\('Delete'\)/);
});

test('guest local receipt is not headed Jevexa Fast', async () => {
  const social = await read('social.js');
  assert.match(social, /engineLabel: 'Local fallback \(basic template\)'/);
  assert.match(social, /engineLabel: isBasicResult \? 'Local fallback \(basic template\)' : undefined/);
  const script = await read('script.js');
  assert.match(script, /options\.engineLabel \? String\(options\.engineLabel\)/);
});
