import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read = f => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('r73: asset version bumped so immutable cache cannot serve stale r72', () => {
  assert.match(read('scripts/build-assets.mjs'), /ASSET_VERSION = "r172-20270101"/);
});

test('r73: pricing featured pill fits inside the Pro card, heading below it', () => {
  const html = read('pricing.html');
  assert.match(html, /\.pricing-card \.popular-badge \{ position: static; white-space: normal;/);
  assert.match(html, /max-width: 100%; overflow-wrap: break-word;/);
  const badge = html.indexOf('Featured plan — adds Jevexa Deep engine — deeper analysis & code + Live Web Search');
  const heading = html.indexOf('<h3>Pro</h3>');
  assert.ok(badge > -1 && heading > badge);
});

test('r73: checkout unselected plan tabs are dark with readable text', () => {
  const html = read('checkout.html');
  assert.match(html, /\.checkout-plan-tab \{ appearance: none; -webkit-appearance: none; background: #141a38; color: #d7deef;/);
  assert.match(html, /\.checkout-plan-tab strong \{ color: #ffffff; \}/);
  assert.match(html, /\.checkout-plan-tab span \{ color: #a5b0cc; \}/);
  assert.match(html, /\.checkout-plan-tab\.active \{ background: linear-gradient\(120deg,#7C3AED,#1D4ED8,#0369A1\); color: #ffffff;/);
  assert.match(read('flagship.css'), /\.checkout-plan-tab \{\s+appearance: none;[\s\S]*?background: #141a38;\s+color: #d7deef;/);
});

test('r73: checkout-preserved signup compacts so terms + submit fit', () => {
  assert.match(read('script.js'), /classList\.toggle\('has-checkout-summary', Boolean\(text\)\)/);
  const css = read('flagship.css');
  assert.match(css, /\.login-box\.has-checkout-summary \.login-form-area\{padding:24px 40px\}/);
  assert.match(css, /\.login-box\.has-checkout-summary \.signup-benefit-strip\{display:none\}/);
  assert.match(css, /\.login-box\.has-checkout-summary \.login-form-area \.login-input-wrapper\{height:48px!important/);
  assert.match(css, /\.login-box\.has-checkout-summary \.login-submit\{height:50px\}/);
  // Banner itself is preserved, never hidden by the compact mode.
  assert.doesNotMatch(css, /has-checkout-summary #authCheckoutPlanSummary\{[^}]*display:none/);
});

function loadSupportPricingReply() {
  const source = read('support.js');
  const sandbox = {
    window: {},
    document: { readyState: 'complete', getElementById: () => null, addEventListener: () => {} },
    navigator: { onLine: true },
    console
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  assert.equal(typeof sandbox.window.JEVEXA_SUPPORT_PRICING_REPLY, 'function');
  return sandbox.window.JEVEXA_SUPPORT_PRICING_REPLY;
}

test('r73: support engine question per plan lists the correct engines', () => {
  const reply = loadSupportPricingReply();
  const cases = [
    ['What engines does the Free plan include?', ['Jevexa Fast (1.0x)'], ['Jevexa Smart', 'Jevexa Deep', 'Jevexa Expert']],
    ['What engines does Lite include?', ['Jevexa Fast (1.0x)', 'Jevexa Smart (2.5x)'], ['Jevexa Deep', 'Jevexa Expert']],
    ['What engines does Pro plan include?', ['Jevexa Fast (1.0x)', 'Jevexa Smart (2.5x)', 'Jevexa Deep (5.0x)'], ['Jevexa Expert']],
    ['Which engines are on the Max plan?', ['Jevexa Fast (1.0x)', 'Jevexa Smart (2.5x)', 'Jevexa Deep (5.0x)', 'Jevexa Expert (8.0x)'], []],
    ['What models does Ultra include?', ['Jevexa Fast (1.0x)', 'Jevexa Smart (2.5x)', 'Jevexa Deep (5.0x)', 'Jevexa Expert (8.0x)'], []]
  ];
  for (const [question, included, excluded] of cases) {
    const answer = reply(question);
    assert.ok(answer, `no deterministic answer for: ${question}`);
    for (const engine of included) assert.ok(answer.includes(engine), `${question} -> missing ${engine}: ${answer}`);
    for (const engine of excluded) assert.ok(!answer.includes(engine), `${question} -> wrongly includes ${engine}: ${answer}`);
  }
  // Lite and Pro answers must differ (Pro adds Jevexa Deep).
  assert.notEqual(reply('What engines does Lite include?'), reply('What engines does Pro plan include?'));
});

test('r73: worker support answers list full engines for Max and Ultra', () => {
  const w = read('worker.js');
  assert.match(w, /max: "[\s\S]*?\*\*Jevexa Fast \(1\.0x\)\*\*, \*\*Jevexa Smart \(2\.5x\)\*\*, \*\*Jevexa Deep \(5\.0x\)\*\* & \*\*Jevexa Expert \(8\.0x\)\*\* unlocked \+ High Thinking/);
  assert.match(w, /ultra: "[\s\S]*?\*\*Jevexa Fast \(1\.0x\)\*\*, \*\*Jevexa Smart \(2\.5x\)\*\*, \*\*Jevexa Deep \(5\.0x\)\*\* & \*\*Jevexa Expert \(8\.0x\)\*\* unlocked \+ Extended Thinking/);
  assert.match(w, /const asksPriceOrCredits = \/[^/]*engines\?\|models\?\//);
});
