import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = f => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const BLOG_POSTS = [
  'blog/ai-automation-tools-small-businesses-pakistan.html',
  'blog/ai-workflow-automation-practical-guide-small-teams.html',
  'blog/fact-preserving-content-generation-workflow.html',
  'blog/invoice-ocr-without-invented-totals.html',
  'blog/loss-aware-kpi-analytics-csv.html',
  'blog/pakistan-csv-data-cleanup-phone-dates.html',
  'blog/small-business-social-content-workflow.html',
  'blog/understanding-jevexa-credits.html',
  'blog/ai-tools-for-freelancers.html',
  'blog/ai-tools-for-online-sellers.html',
  'blog/ai-tools-for-students.html',
];
const SAMEAS = [
  'https://www.youtube.com/@JevexaAI',
  'https://www.facebook.com/jevexaai/',
  'https://www.instagram.com/jevexaai/',
  'https://www.tiktok.com/@jevexaai',
  'https://x.com/jevexaai',
];
const h1Count = html => (html.match(/<h1[\s>]/g) || []).length;
const ldJson = html => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
  .map(m => JSON.parse(m[1]));

test('ultramax-seo: About targets company/founder intent, distinct from homepage product intent', () => {
  const about = read('about.html');
  const home = read('index.html');
  assert.match(about, /<title>Muhammad Maaz — Owner &amp; Founder of JEVEXA AI<\/title>/);
  assert.match(about, /<h1 class="page-title">Muhammad Maaz — Owner &amp; Founder of <span class="gradient-text">JEVEXA AI<\/span><\/h1>/);
  assert.match(about, /Muhammad Maaz is the Owner and Founder of JEVEXA AI, based in Yazman, Punjab, Pakistan/);
  assert.match(about, /<link rel="canonical" href="https:\/\/jevexaai\.com\/about">/);
  assert.doesNotMatch(about, /<meta name="keywords"/);
  assert.doesNotMatch(about, /Automating the Future of/);
  // Homepage keeps product intent (read-only check; slice A owns index.html).
  assert.match(home, /<title>JEVEXA \| AI Automation Tools &amp; Workflow Studio<\/title>/);
  assert.notEqual(
    about.match(/<title>([^<]+)<\/title>/)[1],
    home.match(/<title>([^<]+)<\/title>/)[1],
  );
  const graph = ldJson(about)[0]['@graph'];
  const org = graph.find(n => n['@type'] === 'Organization');
  assert.equal(org.founder['@id'], 'https://jevexaai.com/about#founder');
  assert.equal(graph.find(n => n['@type'] === 'Person').name, 'Muhammad Maaz');
  assert.deepEqual(org.sameAs, SAMEAS);
  assert.ok(graph.some(n => n['@type'] === 'AboutPage'));
});

test('ultramax-seo: blog index and every post have exactly one H1 and valid JSON-LD', () => {
  const blog = read('blog.html');
  assert.equal(h1Count(blog), 1);
  assert.match(blog, /AI Automation <span class="gradient-text">Guides<\/span> for Small Teams/);
  for (const f of ['blog.html', ...BLOG_POSTS]) {
    const html = read(f);
    assert.equal(h1Count(html), 1, f);
    assert.doesNotThrow(() => ldJson(html), f);
    for (const url of SAMEAS) assert.ok(html.includes(`"${url}"`), `${f} sameAs ${url}`);
  }
});

test('ultramax-seo: social handles consistent; no @jevexa.ai anywhere in HTML', () => {
  for (const f of ['about.html', 'blog.html', 'media-kit.html', ...BLOG_POSTS]) {
    const html = read(f);
    assert.doesNotMatch(html, /jevexa\.ai/, f);
    assert.match(html, /instagram\.com\/jevexaai/, f);
    assert.match(html, /youtube\.com\/@JevexaAI/, f);
  }
});

test('ultramax-seo: blog guides link contextually to tool and pricing pages', () => {
  for (const f of BLOG_POSTS) {
    const main = read(f).match(/<main[\s\S]*?<\/main>/)[0];
    assert.match(main, /href="\/tools\//, `${f} tool link in article body`);
    assert.match(main, /href="\/pricing"/, `${f} pricing link in article body`);
  }
  assert.match(read('blog/understanding-jevexa-credits.html'), /href="\/tools\/ai-chatbot"/);
  assert.match(read('blog/invoice-ocr-without-invented-totals.html'), /href="\/tools\/data-management"/);
});

test('ultramax-seo: sitemap has 33 canonical URLs incl. 10 tools, 11 posts, media-kit; robots sane', () => {
  const sitemap = read('sitemap.xml');
  const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);
  assert.equal(locs.length, 33);
  assert.equal(new Set(locs).size, 33);
  for (const slug of ['ai-chatbot', 'content-generator', 'ocr-extractor', 'social-media-assistant',
    'business-analytics', 'team-admin', 'workflow-automation', 'data-management', 'mini-crm',
    'outreach-generator']) {
    assert.ok(locs.includes(`https://jevexaai.com/tools/${slug}`), slug);
  }
  assert.ok(locs.includes('https://jevexaai.com/media-kit'));
  assert.equal(locs.filter(u => u.includes('/blog/')).length, 11);
  for (const u of locs) assert.doesNotMatch(u, /\/(login|signup|checkout|admin)/, u);
  // Pages edited in this slice carry the edit date; unedited pages keep honest lastmod.
  assert.match(sitemap, /<loc>https:\/\/jevexaai\.com\/about<\/loc>\s*<lastmod>2027-01-02<\/lastmod>/);
  assert.match(sitemap, /<loc>https:\/\/jevexaai\.com\/blog<\/loc>\s*<lastmod>2027-01-02<\/lastmod>/);
  const robots = read('robots.txt');
  assert.match(robots, /Sitemap: https:\/\/jevexaai\.com\/sitemap\.xml/);
  assert.match(robots, /Disallow: \/api\//);
  // Auth/checkout rely on meta noindex; robots must not block crawlers from seeing it.
  assert.doesNotMatch(robots, /Disallow: \/(login|signup|checkout)/);
});
