import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = f => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('r70: asset version bumped once, everywhere', () => {
  assert.match(read('scripts/build-assets.mjs'), /ASSET_VERSION = "r179-20270102"/);
  const index = read('index.html');
  assert.match(index, /bundle\.min\.css\?v=r179-20270102/);
  assert.doesNotMatch(index, /r69-20261225/);
});

test('r70: decorative animations pause while scrolling and offscreen', () => {
  const flagship = read('flagship-anim.css');
  assert.match(flagship, /html\.is-scrolling \.mesh-blob/);
  assert.doesNotMatch(flagship, /^\.integrations-track\s*\{/m); // r98j: dead CSS pruned
  assert.match(flagship, /\.jv-offscreen \*/);
  // Functional motion must never be paused by the scroll rules.
  assert.doesNotMatch(flagship, /is-scrolling[^{]*typing-indicator/);
  assert.doesNotMatch(flagship, /is-scrolling[^{]*support-spinner/);
  const anim = read('flagship-anim.js');
  assert.match(anim, /initOffscreenPause/);
  assert.match(anim, /jv-offscreen/);
  assert.match(anim, /rootMargin: '240px 0px 240px 0px'/);
});

test('r70: particles stop drawing during scroll and resume after', () => {
  const script = read('script.js');
  assert.match(script, /classList\.contains\('is-scrolling'\)/);
  assert.match(script, /particleScrollTimer/);
});

test('r70: below-fold sections skip rendering with remembered size', () => {
  const critical = read('critical.css');
  assert.match(critical, /#automation-studio,/);
  assert.match(critical, /contain-intrinsic-size:auto 750px/);
  assert.match(read('styles.css'), /contain-intrinsic-size: auto 700px/);
  // Inline critical CSS in the homepage carries the same rule.
  assert.match(read('index.html'), /contain-intrinsic-size:auto 750px/);
});

test('r70: mobile card glass no longer re-blurs while scrolling', () => {
  const flagship = read('flagship-anim.css');
  assert.match(flagship, /@media\(max-width:768px\)\{[^}]*\.glass,\.tool-launcher-card,\.price-card,\.flagship-preview,\.feature-card,\.showcase-card,\.about-card,\.guide-card-mini\{\s*backdrop-filter:none!important/);
});

test('r70: non-critical homepage JS is low fetch priority, all deferred', () => {
  const index = read('index.html');
  for (const name of ['flagship-anim']) {
    assert.match(index, new RegExp(`<script (?:defer|async) src="/assets/js/${name}\\.min\\.js\\?v=r179-20270102" fetchpriority="low">`), name);
  }
  const srcScripts = index.match(/<script[^>]+src="[^"]+"[^>]*>/g) || [];
  assert.ok(srcScripts.length >= 9); // r98: credits.js lazy-loads on chat intent
  for (const tag of srcScripts) assert.match(tag, /\b(?:defer|async)\b/, tag); // non-blocking either way
});

test('r70: supabase CDN preconnected where its script loads', () => {
  for (const page of ['index.html', 'checkout.html']) {
    assert.match(read(page), /<link rel="preconnect" href="https:\/\/cdn\.jsdelivr\.net" crossorigin>/, page);
  }
});

test('r70: no duplicate stylesheet downloads outside noscript', () => {
  const index = read('index.html');
  const withoutNoscript = index.replace(/<noscript>[\s\S]*?<\/noscript>/g, '');
  const hrefs = [...withoutNoscript.matchAll(/<link[^>]+rel="stylesheet"[^>]*href="([^"]+)"|<link[^>]+href="([^"]+)"[^>]*rel="stylesheet"/g)]
    .map(m => m[1] || m[2]);
  assert.equal(new Set(hrefs).size, hrefs.length, `duplicate CSS: ${hrefs.join(', ')}`);
});

test('r70: permanent will-change removed from tilt/magnetic cards', () => {
  const premium = read('premium.css');
  assert.doesNotMatch(premium, /\.tilt-card \{[^}]*will-change/);
  assert.doesNotMatch(premium, /\.btn-magnetic \{[^}]*will-change/);
  assert.doesNotMatch(premium, /\.tilt-card:hover\{will-change/);
});

test('r70: homepage images lazy/async below the fold with dimensions', () => {
  const index = read('index.html');
  const imgs = index.match(/<img[^>]*>/g) || [];
  for (const img of imgs) {
    assert.match(img, /width="\d+"/, img);
    assert.match(img, /height="\d+"/, img);
  }
  const lazy = imgs.filter(i => i.includes('loading="lazy"'));
  for (const img of lazy) assert.match(img, /decoding="async"/, img);
});

test('r70: first chat bubble not clipped under chat header', () => {
  const chat = read('chat-flagship.css');
  assert.match(chat, /#chatbotWindow \.chat-messages\{padding-top:36px;scroll-padding-top:36px/);
});
