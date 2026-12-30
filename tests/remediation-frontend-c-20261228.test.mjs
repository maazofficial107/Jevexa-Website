import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const read = f => fs.readFileSync(new URL('../'+f, import.meta.url),'utf8');
const index=read('index.html'), crm=read('crm.js'), support=read('support.js'),
  webhooks=read('webhooks.js'), credits=read('credits.js');

test('B48 homepage Ultra roster qualifier, no 250 team seats shorthand',()=>{
  assert.doesNotMatch(index,/250 team seats/);
  assert.match(index,/250 workspace roster entries \(not separate login accounts; credits stay in the owner wallet\)/);
  assert.doesNotMatch(support,/250 Team Admin seats/);
});
test('B48 webhook CSS marker matches r103',()=>{
  assert.match(webhooks,/webhooks\.min\.css\?v=r129-20261230/);
  assert.doesNotMatch(webhooks,/r98m/);
});
test('B48 CRM activity log failure is surfaced, not silent',()=>{
  assert.doesNotMatch(crm,/api\/crm\/activities[\s\S]{0,600}\.catch\(\(\) => \{\}\)/);
  assert.match(crm,/activity log/i);
});
test('B36 CRM timeout/5xx fallback does not claim no charge',()=>{
  assert.doesNotMatch(crm,/Local engine \(no charge\)/);
  assert.match(crm,/charge unconfirmed/i);
  assert.match(crm,/deterministic local estimate/i);
});
test('B32 support local fallback is disclosed',()=>{
  assert.match(support,/local answer/i);
});
test('B37 speech error states cover service/audio/network/no-speech + TTS error',()=>{
  for(const code of ['service-not-allowed','audio-capture','network','no-speech'])
    assert.ok(credits.includes(code), code);
  assert.match(credits,/utter\.onerror/);
  assert.match(credits,/could not be read aloud|Text-to-Speech.*failed/i);
});
test('error-shape: object errors do not render [object Object]',()=>{
  assert.match(credits,/value\?\.message|value\.message/);
  assert.match(webhooks,/payload\.error\?\.message|errorMessage/);
});
