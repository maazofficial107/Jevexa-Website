// r159: OCR attachment filename still rendered letter-by-letter vertically
// on live r158. Root cause was NOT overflow-wrap (the r158 fix): the global
// `.btn-outline { width: 100% }` made the badge Clear button a ~223px flex
// item inside `.ocr-file-badge`, squeezing `.ocr-file-badge-info` until the
// filename span collapsed to 0 width (headless-measured 0x330 at 1920px,
// 0x330 at 390px) and wrapped one character per line.
// Fix: Clear is content-sized inside the badge only, the info row may wrap
// its meta label under the filename, and the filename keeps a 120px basis.
// Headless re-measure after fix: name 140x21 @1920, 98x21 @1280,
// 442x21 @800, 131x21 @390 — width > height, single horizontal line.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = f => readFile(new URL(`../${f}`, import.meta.url), 'utf8');

test('badge Clear button cannot steal the filename width', async () => {
  const css = await read('styles.css');
  const block = css.slice(css.indexOf('r159: global .btn-outline'));
  assert.match(block, /\.ocr-file-badge \.ocr-clear-file-btn \{\s*width: auto;\s*flex: 0 0 auto;\s*white-space: nowrap;/);
  // The override must out-specify the global rule it neutralises.
  assert.match(css, /\.btn-outline \{[^}]*width: 100%;/);
});

test('filename keeps a real basis and meta can wrap under it', async () => {
  const css = await read('styles.css');
  const block = css.slice(css.indexOf('r159: global .btn-outline'));
  assert.match(block, /\.ocr-file-badge-info \{\s*flex-wrap: wrap;/);
  assert.match(block, /\.ocr-file-badge-info span \{\s*flex: 1 1 120px;/);
});

test('built bundle carries the r159 filename fix', async () => {
  const bundle = await read('assets/bundle.min.css');
  assert.match(bundle, /\.ocr-file-badge \.ocr-clear-file-btn\{width:auto;flex:0 0 auto;white-space:nowrap\}/);
  assert.match(bundle, /\.ocr-file-badge-info\{flex-wrap:wrap\}/);
});
