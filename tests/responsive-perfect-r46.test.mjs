import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const read=f=>fs.readFileSync(new URL('../'+f,import.meta.url),'utf8');
test('r46 viewport keyboard contract',()=>{
  for(const f of ['index.html','pricing.html','checkout.html','about.html']) assert.match(read(f),/interactive-widget=resizes-content/);
  const c=read('credits.js');
  assert.doesNotMatch(c,/chatInput\.scrollIntoView/);
  assert.match(c,/--kb-height/); assert.match(c,/JEVEXA_RESET_VIEWPORT/); assert.match(c,/initVirtualViewportTracking\(\);\s*function ensureHeavyChatInit/);
  const chat=read('chat-flagship.css');
  assert.match(chat,/chat-keyboard-open/); assert.match(chat,/font-size:16px!important/);
});
test('r46 hero overview rail responsive contracts',()=>{
  const css=read('flagship.css'), anim=read('flagship-anim.css');
  assert.match(css,/\.jv-flow-nodes\{position:relative;display:grid/);
  assert.match(anim,/\.jv-hero-flow\{position:relative!important/);
  assert.match(css,/\.jv-overview-card-label\{display:block/);
  assert.match(css,/input\.jv-rail-search\{[^}]*font-size:16px/);
  assert.match(css,/@media\(max-width:1180px\)\{\.nav-links\{display:none\}/);
  assert.match(css,/html\.is-scrolling/);
});
test('r46 pricing truth visible names and credits',()=>{
  const all=read('index.html')+read('pricing.html')+read('checkout.html');
  for(const v of ['1,000','3,500','7,500','15,000','$48','$144','$278','$470','750','2,000','5,500']) assert.ok(all.includes(v),v);
  assert.doesNotMatch(all,/\b(Starter|Business) Plan\b/);
  assert.doesNotMatch(all,/(3,000|6,000|10,000)\s*credits/);
});
test('r46 cache immutable versioned assets',()=>{
  assert.match(read('_headers'),/\/assets\/js\/\*[\s\S]*immutable/);
  assert.match(read('scripts/build-assets.mjs'),/r98m-20261228/);
});
