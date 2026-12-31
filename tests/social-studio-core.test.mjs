import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PLATFORMS, PLATFORM_IDS, generateVariants, buildCarouselScript, buildVideoScript,
  buildStrategyPlan, normalizeBrandKit, isValidHexColor, contrastRatio,
  renderDesignSvg, renderCarouselSlides, ASPECT_PRESETS,
  createVersionHistory, addDesignVersion, restoreDesignVersion, listDesignVersions,
  createCampaign, transitionApproval, validateMediaAsset, searchMediaAssets,
  filterMediaAssets, compareCompetitors, aggregateAnalytics, buildRecommendations,
  replySuggestions, detectSpam, createPublishJob, transitionPublishJob,
  makeIdempotencyKey, dedupePublishJobs, retryBackoffMs, classifyPublishError,
  PROVIDERS, buildAuthorizeUrl, getTokenExpiryStatus, isTokenExpired,
  reportToCsv, reportToJson, serializeStudioState, parseStudioState,
  createEmptyStudioState, STUDIO_STATE_SCHEMA_VERSION,
} from '../social-studio-core.mjs';

const BASE = { topic: 'AI chatbots for shops', business: 'JEVEXA', audience: 'small shop owners' };

// 1. Platforms ---------------------------------------------------------------
test('PLATFORMS has exactly the 8 platforms with canonical limits', () => {
  assert.deepEqual([...PLATFORM_IDS].sort(),
    ['facebook', 'instagram', 'linkedin', 'pinterest', 'threads', 'tiktok', 'x', 'youtube']);
  assert.equal(PLATFORMS.facebook.charLimit, 63206);
  assert.equal(PLATFORMS.instagram.charLimit, 2200);
  assert.equal(PLATFORMS.linkedin.charLimit, 3000);
  assert.equal(PLATFORMS.x.charLimit, 280);
  assert.equal(PLATFORMS.threads.charLimit, 500);
  assert.equal(PLATFORMS.tiktok.charLimit, 2200);
  assert.equal(PLATFORMS.youtube.titleLimit, 100);
  assert.equal(PLATFORMS.youtube.descriptionLimit, 5000);
  assert.equal(PLATFORMS.pinterest.charLimit, 500);
});

test('every platform has hashtag cap, media kinds and labelled guidance', () => {
  for (const p of Object.values(PLATFORMS)) {
    assert.ok(p.hashtagCap > 0, p.id);
    assert.ok(p.mediaKinds.length >= 2, p.id);
    assert.equal(p.guidance.label, 'guidance');
    assert.ok(p.formats.every((f) => f.label === 'guidance'));
  }
  assert.equal(PLATFORMS.instagram.hashtagCap, 30);
  assert.equal(PLATFORMS.x.hashtagCap, 3);
});

// 2. Content -----------------------------------------------------------------
test('generateVariants returns 8 within-limit variants with all fields', () => {
  const variants = generateVariants(BASE);
  assert.equal(variants.length, 8);
  for (const v of variants) {
    for (const field of ['platform', 'headline', 'hook', 'body', 'cta', 'hashtags', 'composed', 'charCount', 'limit', 'withinLimit']) {
      assert.ok(field in v, `${v.platform} missing ${field}`);
    }
    assert.equal(v.withinLimit, true, v.platform);
    assert.ok(v.charCount <= v.limit);
    assert.ok(v.composed.includes(v.cta));
  }
});

test('youtube headline respects the 100-char title limit', () => {
  const yt = generateVariants({ ...BASE, topic: 'a very long topic '.repeat(20) })
    .find((v) => v.platform === 'youtube');
  assert.ok([...yt.headline].length <= 100);
  assert.equal(yt.withinLimit, true);
});

test('very long topic still fits every platform limit', () => {
  for (const v of generateVariants({ topic: 'x'.repeat(900), business: 'B'.repeat(200), audience: 'A'.repeat(200), length: 'long', hashtagCount: 30 })) {
    assert.equal(v.withinLimit, true, `${v.platform} ${v.charCount}/${v.limit}`);
  }
});

test('all four content types produce distinct copy', () => {
  const hooks = ['promo', 'educational', 'campaign', 'product']
    .map((type) => generateVariants({ ...BASE, type })[0].hook);
  assert.equal(new Set(hooks).size, 4);
});

test('no virality promises or fabricated statistics in generated copy', () => {
  for (const type of ['promo', 'educational', 'campaign', 'product']) {
    for (const v of generateVariants({ ...BASE, type, length: 'long', emoji: 'high' })) {
      assert.doesNotMatch(v.composed, /viral|guarantee[ds]? (reach|sales|growth|results)|\d+%\s*(more|increase|growth)/i);
    }
  }
});

test('Urdu output is genuinely in Urdu script', () => {
  const v = generateVariants({ ...BASE, language: 'ur' })[1];
  assert.match(v.hook, /[\u0600-\u06FF]/);
  assert.match(v.body, /[\u0600-\u06FF]/);
  assert.match(v.cta, /[\u0600-\u06FF]/);
});

test('Roman Urdu output is genuinely Roman Urdu', () => {
  const v = generateVariants({ ...BASE, language: 'roman-ur' })[1];
  assert.match(v.hook, /ke liye|ke baare mein|samjhen|dastiyab/);
  assert.doesNotMatch(v.composed, /[\u0600-\u06FF]/);
});

test('length control changes body length', () => {
  const short = generateVariants({ ...BASE, length: 'short' })[0];
  const long = generateVariants({ ...BASE, length: 'long' })[0];
  assert.ok(long.body.length > short.body.length);
  assert.ok(long.composed.length > short.composed.length);
});

test('emoji control changes output', () => {
  const none = generateVariants({ ...BASE, emoji: false })[1];
  const low = generateVariants({ ...BASE, emoji: true })[1];
  const high = generateVariants({ ...BASE, emoji: 'high' })[1];
  assert.doesNotMatch(none.composed, /\p{Extended_Pictographic}/u);
  assert.match(low.composed, /\p{Extended_Pictographic}/u);
  assert.ok([...high.composed].filter((c) => /\p{Extended_Pictographic}/u.test(c)).length
    > [...low.composed].filter((c) => /\p{Extended_Pictographic}/u.test(c)).length);
});

test('hashtagCount control works and respects platform caps', () => {
  assert.equal(generateVariants({ ...BASE, hashtagCount: 0 })[1].hashtags.length, 0);
  assert.equal(generateVariants({ ...BASE, hashtagCount: 3 })[1].hashtags.length, 3);
  const many = generateVariants({ ...BASE, hashtagCount: 30 });
  assert.equal(many.find((v) => v.platform === 'instagram').hashtags.length, 30);
  assert.equal(many.find((v) => v.platform === 'x').hashtags.length, 3);
  assert.equal(many.find((v) => v.platform === 'linkedin').hashtags.length, 5);
});

test('tone and brandVoice change the hook', () => {
  const pro = generateVariants({ ...BASE, tone: 'professional' })[0].hook;
  const friendly = generateVariants({ ...BASE, tone: 'friendly' })[0].hook;
  assert.notEqual(pro, friendly);
  const voiced = generateVariants({ ...BASE, brandVoice: 'warm friendly expert' })[0];
  assert.equal(voiced.tone, 'friendly');
});

test('goal changes the CTA', () => {
  const clicks = generateVariants({ ...BASE, goal: 'clicks' })[0].cta;
  const sales = generateVariants({ ...BASE, goal: 'sales' })[0].cta;
  assert.notEqual(clicks, sales);
});

test('platform subset can be requested', () => {
  const subset = generateVariants({ ...BASE, platforms: ['x', 'twitter', 'instagram'] });
  assert.deepEqual(subset.map((v) => v.platform), ['instagram', 'x']);
});

test('buildCarouselScript produces cover/content/cta slides', () => {
  const script = buildCarouselScript({ ...BASE, slides: 6 });
  assert.equal(script.slides.length, 6);
  assert.equal(script.slides[0].role, 'cover');
  assert.equal(script.slides.at(-1).role, 'cta');
  assert.ok(script.slides.every((s) => s.headline && s.visualDirection && s.altText));
  assert.equal(script.guidance.label, 'guidance');
});

test('buildVideoScript scenes sum to the duration with hook and cta', () => {
  const script = buildVideoScript({ ...BASE, durationSec: 45 });
  assert.equal(script.scenes[0].role, 'hook');
  assert.equal(script.scenes.at(-1).role, 'cta');
  assert.equal(script.scenes.reduce((s, x) => s + x.durationSec, 0), script.totalDurationSec);
  assert.ok(Math.abs(script.totalDurationSec - 45) <= 1);
  assert.ok(script.scenes.every((s) => s.voiceover && s.onScreenText && s.visual));
  assert.doesNotMatch(JSON.stringify(script), /viral/i);
});

// 3. Strategy ----------------------------------------------------------------
test('buildStrategyPlan spreads slots and labels guidance', () => {
  const plan = buildStrategyPlan({ business: 'JEVEXA', audience: 'shops', goal: 'sales', platforms: ['facebook', 'instagram'], postsPerWeek: 5 });
  assert.equal(plan.slots.length, 5);
  assert.equal(plan.label, 'guidance');
  assert.ok(plan.pillars.length >= 3);
  assert.ok(plan.slots.every((s) => s.label === 'guidance' && ['facebook', 'instagram'].includes(s.platform)));
  assert.match(plan.guidance.note, /does not guarantee/i);
});

// 4. Brand kit ---------------------------------------------------------------
test('hex validation accepts #RGB/#RRGGBB only', () => {
  assert.equal(isValidHexColor('#fff'), true);
  assert.equal(isValidHexColor('#0B5FFF'), true);
  assert.equal(isValidHexColor('red'), false);
  assert.equal(isValidHexColor('#12345'), false);
  assert.equal(isValidHexColor(''), false);
});

test('contrastRatio matches WCAG extremes and rejects invalid input', () => {
  assert.equal(contrastRatio('#000000', '#ffffff'), 21);
  assert.equal(contrastRatio('#ffffff', '#ffffff'), 1);
  assert.equal(contrastRatio('nope', '#ffffff'), null);
});

test('normalizeBrandKit falls back on invalid colours with warnings', () => {
  const kit = normalizeBrandKit({ name: 'JEVEXA', colors: { primary: 'blue-ish', text: '#111', background: '#ffffff' } });
  assert.match(kit.colors.primary, /^#[0-9a-f]{6}$/);
  assert.equal(kit.colors.text, '#111111');
  assert.ok(kit.warnings.some((w) => /Invalid hex/.test(w)));
});

test('normalizeBrandKit warns on low text contrast', () => {
  const kit = normalizeBrandKit({ colors: { text: '#eeeeee', background: '#ffffff' } });
  assert.ok(kit.contrast.textOnBackground < 4.5);
  assert.ok(kit.warnings.some((w) => /Low contrast/.test(w)));
  const good = normalizeBrandKit({ colors: { text: '#111827', background: '#ffffff' } });
  assert.equal(good.warnings.length, 0);
});

// 5. Design ------------------------------------------------------------------
test('ASPECT_PRESETS covers the standard social sizes', () => {
  assert.deepEqual([ASPECT_PRESETS.square.width, ASPECT_PRESETS.square.height], [1080, 1080]);
  assert.deepEqual([ASPECT_PRESETS.story.width, ASPECT_PRESETS.story.height], [1080, 1920]);
  assert.deepEqual([ASPECT_PRESETS.youtube.width, ASPECT_PRESETS.youtube.height], [1280, 720]);
  assert.deepEqual([ASPECT_PRESETS.pin.width, ASPECT_PRESETS.pin.height], [1000, 1500]);
});

test('renderDesignSvg returns escaped SVG plus an editable model', () => {
  const out = renderDesignSvg({
    template: 'promo', aspect: 'portrait',
    headline: '<script>alert("x")</script> & more',
    subtext: 'Safe <b>text</b>',
    brand: { name: 'JEVEXA', handle: 'jevexaai', colors: { primary: '#0b5fff' } },
    layout: 'left',
  });
  assert.match(out.svg, /^<svg /);
  assert.doesNotMatch(out.svg, /<script>/);
  assert.match(out.svg, /&lt;script&gt;/);
  assert.match(out.svg, /&amp; more/);
  assert.equal(out.width, 1080);
  assert.equal(out.height, 1350);
  assert.equal(out.model.layout.align, 'left');
  assert.ok(out.model.elements.some((e) => e.id === 'headline'));
  assert.equal(out.model.brand.name, 'JEVEXA');
});

test('renderCarouselSlides renders each slide with page labels', () => {
  const script = buildCarouselScript({ ...BASE, slides: 4 });
  const rendered = renderCarouselSlides({ slides: script.slides, brand: { name: 'JEVEXA' } });
  assert.equal(rendered.length, 4);
  assert.match(rendered[0].svg, /1 \/ 4/);
  assert.match(rendered[3].svg, /4 \/ 4/);
});

test('version history add/restore/list is immutable', () => {
  const h1 = createVersionHistory({ headline: 'A' }, { label: 'First', now: '2026-12-31T00:00:00Z' });
  const h2 = addDesignVersion(h1, { headline: 'B' }, { label: 'Second' });
  assert.equal(h1.versions.length, 1);
  assert.equal(h2.versions.length, 2);
  const restored = restoreDesignVersion(h2, 1);
  assert.equal(restored.snapshot.headline, 'A');
  assert.equal(listDesignVersions(restored.history)[0].current, true);
  assert.throws(() => restoreDesignVersion(h2, 99), /not found/);
});

// 6. Campaigns / approvals ---------------------------------------------------
test('approval happy path draft->pending->approved->scheduled with audit', () => {
  let c = createCampaign({ name: 'Launch', platforms: ['facebook', 'x', 'bogus'] });
  assert.equal(c.approvalStatus, 'draft');
  assert.deepEqual(c.platforms, ['facebook', 'x']);
  c = transitionApproval(c, 'submit', { actor: 'Maaz' });
  assert.equal(c.approvalStatus, 'pending');
  c = transitionApproval(c, 'approved');
  c = transitionApproval(c, 'schedule');
  assert.equal(c.status, 'scheduled');
  assert.deepEqual(c.audit.map((a) => a.action), ['create', 'submit', 'approve', 'schedule']);
});

test('rejected can be revised and resubmitted', () => {
  let c = transitionApproval(createCampaign({}), 'submit');
  c = transitionApproval(c, 'reject', { note: 'Fix headline' });
  assert.equal(c.approvalStatus, 'rejected');
  c = transitionApproval(c, 'revise');
  assert.equal(c.approvalStatus, 'draft');
});

test('invalid approval transitions are rejected', () => {
  const c = createCampaign({});
  assert.throws(() => transitionApproval(c, 'approve'), /Invalid approval transition/);
  assert.throws(() => transitionApproval(c, 'scheduled'), /Invalid approval transition/);
  const scheduled = ['submit', 'approve', 'schedule'].reduce((e, a) => transitionApproval(e, a), c);
  assert.throws(() => transitionApproval(scheduled, 'submit'), /Invalid approval transition/);
});

// 7. Media -------------------------------------------------------------------
test('validateMediaAsset accepts good assets, rejects bad type/size', () => {
  assert.equal(validateMediaAsset({ name: 'a.png', type: 'image/png', size: 1024, width: 1080, height: 1080 }).valid, true);
  const badType = validateMediaAsset({ name: 'a.exe', type: 'application/x-msdownload', size: 10 });
  assert.equal(badType.valid, false);
  const tooBig = validateMediaAsset({ name: 'a.png', type: 'image/png', size: 100 * 1024 * 1024 });
  assert.equal(tooBig.valid, false);
  assert.match(tooBig.errors.join(' '), /limit is 25 MB/);
  const unknownSize = validateMediaAsset({ name: 'v.mp4', type: 'video/mp4' });
  assert.equal(unknownSize.kind, 'video');
  assert.ok(unknownSize.warnings.length >= 1);
});

test('media search and filter work by query, kind, tag and validity', () => {
  const assets = [
    { name: 'shop-front.png', type: 'image/png', size: 100, tags: ['shop'], altText: 'Store front' },
    { name: 'demo.mp4', type: 'video/mp4', size: 200, tags: ['demo'] },
    { name: 'bad.exe', type: 'application/x-msdownload', size: 5, tags: ['shop'] },
  ];
  assert.equal(searchMediaAssets(assets, 'shop').length, 2);
  assert.equal(searchMediaAssets(assets, 'store front').length, 1);
  assert.equal(filterMediaAssets(assets, { kind: 'video' }).length, 1);
  assert.equal(filterMediaAssets(assets, { tag: 'shop', onlyValid: true }).length, 1);
});

// 8. Competitors -------------------------------------------------------------
test('compareCompetitors computes only from supplied numbers', () => {
  const out = compareCompetitors([
    { name: 'Us', isSelf: true, followers: 1000, avgLikes: 50, avgComments: 10 },
    { name: 'Rival', followers: 3000, postsPerWeek: 5 },
    { name: 'Ghost' },
  ]);
  const us = out.rows[0];
  assert.equal(us.metrics.engagementRate.value, 6); // (50+10)/1000 = 6%
  assert.equal(us.metrics.engagementRate.status, 'computed-from-supplied');
  assert.equal(us.followerShare.value, 25);
  assert.equal(out.rows[1].metrics.avgLikes.status, 'unavailable');
  assert.equal(out.rows[1].metrics.avgLikes.value, null);
  assert.equal(out.rows[2].metrics.followers.status, 'unavailable');
  assert.equal(out.leaderByMetric.followers, 'Rival');
  assert.equal(out.gapsVsLeader.followers.value, 2000);
  assert.equal(out.averages.followers.basedOn, 2);
});

// 9. Analytics ---------------------------------------------------------------
const ANALYTICS_ROWS = [
  { platform: 'facebook', date: '2026-12-01', impressions: 1000, likes: 50, comments: 10, shares: 5, saves: 5, clicks: 20, source: 'actual' },
  { platform: 'facebook', date: '2026-12-08', impressions: 1000, likes: 70, comments: 10, shares: 10, saves: 10, clicks: 30, source: 'actual' },
  { platform: 'instagram', date: '2026-12-02', impressions: 500, likes: 100, comments: 20, shares: 5, saves: 25, clicks: 10, source: 'actual' },
  { platform: 'instagram', date: '2026-12-03', impressions: 99999, likes: 9999, source: 'estimated' },
  { platform: 'x', date: '2026-12-03', source: 'unavailable' },
];

test('aggregateAnalytics totals use actual rows only', () => {
  const agg = aggregateAnalytics(ANALYTICS_ROWS);
  assert.equal(agg.totals.impressions.value, 2500);
  assert.equal(agg.totals.impressions.status, 'actual');
  assert.equal(agg.estimatedTotals.impressions.value, 99999);
  assert.equal(agg.estimatedTotals.impressions.status, 'estimated');
  assert.equal(agg.engagement.value, 70 + 100 + 150);
  assert.equal(agg.engagementRate.value, 12.8);
  assert.deepEqual(agg.dataQuality, { totalRows: 5, actualRows: 3, estimatedRows: 1, unavailableRows: 1 });
  assert.equal(agg.ranking[0].platform, 'facebook');
  assert.ok(agg.weekly.length >= 2);
  assert.equal(agg.monthly[0].period, '2026-12');
});

test('missing analytics metrics are unavailable, not zero', () => {
  const agg = aggregateAnalytics([{ platform: 'x', date: '2026-12-01', impressions: 100, source: 'actual' }]);
  assert.equal(agg.totals.likes.value, null);
  assert.equal(agg.totals.likes.status, 'unavailable');
  assert.equal(agg.engagement.value, null);
  assert.equal(agg.engagementRate.value, null);
});

test('buildRecommendations needs actual data, else insufficient-data', () => {
  const empty = buildRecommendations([]);
  assert.equal(empty.status, 'insufficient-data');
  assert.equal(empty.recommendations.length, 0);
  const estimatedOnly = buildRecommendations(ANALYTICS_ROWS.filter((r) => r.source !== 'actual'));
  assert.equal(estimatedOnly.status, 'insufficient-data');
  const ok = buildRecommendations(ANALYTICS_ROWS);
  assert.equal(ok.status, 'ok');
  assert.ok(ok.recommendations.length >= 1);
  assert.ok(ok.recommendations.every((r) => r.basedOn === 'actual'));
});

// 10. Replies + spam ---------------------------------------------------------
test('replySuggestions categorises and localises', () => {
  const price = replySuggestions('How much is the price?', { language: 'en' });
  assert.equal(price.category, 'price');
  assert.ok(price.suggestions.length >= 2);
  const urdu = replySuggestions('شکریہ، بہت اچھا کام ہے', { language: 'ur' });
  assert.match(urdu.suggestions[0], /[\u0600-\u06FF]/);
  const roman = replySuggestions('shukriya, great work!', { language: 'roman-ur' });
  assert.match(roman.suggestions[0], /shukriya/i);
});

test('spam heuristic is labelled and flags obvious spam only', () => {
  const spam = detectSpam('FREE MONEY!!! Earn $5000 crypto, click here https://bit.ly/xyz DM me');
  assert.equal(spam.isSpam, true);
  assert.equal(spam.label, 'heuristic');
  assert.ok(spam.reasons.length >= 2);
  const normal = detectSpam('Assalam-o-Alaikum, kya ye service Yazman mein bhi available hai?');
  assert.equal(normal.isSpam, false);
  const reply = replySuggestions('earn $9000 free money https://spam.example click here');
  assert.equal(reply.category, 'spam');
});

// 11. Publishing -------------------------------------------------------------
test('publish job happy path requires external post id', () => {
  let job = createPublishJob({ platform: 'facebook', content: 'Hello', accountId: 'page-1' });
  assert.equal(job.status, 'queued');
  job = transitionPublishJob(job, 'start');
  assert.equal(job.attempts, 1);
  assert.throws(() => transitionPublishJob(job, 'publish'), /external post ID/);
  job = transitionPublishJob(job, 'publish', { externalPostId: 'fb-123' });
  assert.equal(job.status, 'published');
  assert.equal(job.externalPostId, 'fb-123');
  assert.throws(() => transitionPublishJob(job, 'retry'), /Invalid publish transition/);
});

test('failed jobs retry with backoff, then dead-letter when exhausted', () => {
  let job = createPublishJob({ platform: 'instagram', content: 'Hi', maxAttempts: 2 });
  job = transitionPublishJob(job, 'start', { now: '2026-12-31T00:00:00Z' });
  job = transitionPublishJob(job, 'fail', { error: { status: 500, message: 'server error' }, now: '2026-12-31T00:00:00Z' });
  assert.equal(job.status, 'failed');
  assert.ok(Date.parse(job.nextRetryAt) > Date.parse('2026-12-31T00:00:00Z'));
  assert.equal(job.lastError.category, 'provider');
  job = transitionPublishJob(job, 'retry');
  job = transitionPublishJob(job, 'start');
  job = transitionPublishJob(job, 'fail', { error: 'network timeout' });
  assert.equal(job.status, 'dead-letter');
});

test('uncertain outcome reconciles without duplicate posting', () => {
  let job = createPublishJob({ platform: 'linkedin', content: 'Post' });
  job = transitionPublishJob(job, 'start');
  job = transitionPublishJob(job, 'uncertain', { error: 'timeout' });
  assert.equal(job.status, 'uncertain-reconcile');
  assert.match(job.reconcileNote, /avoid duplicates/);
  const found = transitionPublishJob(job, 'reconcile-published', { externalPostId: 'li-9' });
  assert.equal(found.status, 'published');
  const requeued = transitionPublishJob(job, 'reconcile-requeue');
  assert.equal(requeued.status, 'queued');
});

test('idempotency keys are stable and dedupe removes repeats', () => {
  const a = createPublishJob({ platform: 'x', content: 'Same', accountId: 'a1' });
  const b = createPublishJob({ platform: 'x', content: 'Same', accountId: 'a1' });
  const c = createPublishJob({ platform: 'x', content: 'Different', accountId: 'a1' });
  assert.equal(a.idempotencyKey, b.idempotencyKey);
  assert.notEqual(a.idempotencyKey, c.idempotencyKey);
  assert.equal(makeIdempotencyKey(['x', 'Same']), makeIdempotencyKey(['x', 'Same']));
  assert.equal(dedupePublishJobs([a, b, c]).length, 2);
});

test('retry backoff grows exponentially and is capped', () => {
  const one = retryBackoffMs(1, { baseMs: 1000, jitter: false });
  const two = retryBackoffMs(2, { baseMs: 1000, jitter: false });
  const three = retryBackoffMs(3, { baseMs: 1000, jitter: false });
  assert.deepEqual([one, two, three], [1000, 2000, 4000]);
  assert.equal(retryBackoffMs(20, { baseMs: 1000, maxMs: 5000, jitter: false }), 5000);
});

test('error classification separates auth, rate-limit, validation, network', () => {
  assert.equal(classifyPublishError({ status: 401, message: 'invalid token' }).category, 'auth');
  assert.equal(classifyPublishError({ status: 401 }).retryable, false);
  assert.equal(classifyPublishError({ status: 429, message: 'rate limit' }).category, 'rate-limit');
  assert.equal(classifyPublishError({ status: 429 }).retryable, true);
  assert.equal(classifyPublishError({ status: 400, message: 'validation failed' }).category, 'validation');
  assert.equal(classifyPublishError(new Error('fetch failed: network timeout')).category, 'network');
});

// 12. Providers --------------------------------------------------------------
test('PROVIDERS registry: all blocked, X paid + disabled, scopes + gates', () => {
  assert.deepEqual(Object.keys(PROVIDERS).sort(),
    ['linkedin', 'meta', 'pinterest', 'threads', 'tiktok', 'x', 'youtube']);
  for (const p of Object.values(PROVIDERS)) {
    assert.equal(p.liveStatus, 'blocked', p.id);
    assert.ok(p.liveBlockedReason.length > 10, p.id);
    assert.ok(p.scopes.length >= 2, p.id);
    assert.equal(p.reviewGate.required, true, p.id);
  }
  assert.equal(PROVIDERS.x.disabled, true);
  assert.equal(PROVIDERS.x.paidRequired, true);
  assert.deepEqual([...PROVIDERS.meta.platforms], ['facebook', 'instagram']);
});

test('buildAuthorizeUrl requires state, clientId and redirectUri', () => {
  assert.throws(() => buildAuthorizeUrl('meta', { clientId: 'c', redirectUri: 'https://jevexaai.com/cb' }), /state/);
  assert.throws(() => buildAuthorizeUrl('meta', { state: 's', redirectUri: 'https://jevexaai.com/cb' }), /clientId/);
  const url = buildAuthorizeUrl('meta', { clientId: 'abc', redirectUri: 'https://jevexaai.com/cb', state: 'csrf-123' });
  const parsed = new URL(url);
  assert.equal(parsed.searchParams.get('state'), 'csrf-123');
  assert.equal(parsed.searchParams.get('client_id'), 'abc');
  assert.match(parsed.searchParams.get('scope'), /instagram_content_publish/);
  assert.doesNotMatch(url, /secret/i);
});

test('token expiry helpers report valid / expiring-soon / expired / unknown', () => {
  const now = '2026-12-31T00:00:00Z';
  assert.equal(getTokenExpiryStatus({ expiresAt: '2027-01-31T00:00:00Z' }, { now }).status, 'valid');
  assert.equal(getTokenExpiryStatus({ expiresAt: '2026-12-31T00:02:00Z' }, { now }).status, 'expiring-soon');
  assert.equal(getTokenExpiryStatus({ expiresAt: '2026-12-30T00:00:00Z' }, { now }).status, 'expired');
  assert.equal(getTokenExpiryStatus({}, { now }).status, 'unknown');
  assert.equal(isTokenExpired({ expiresAt: '2026-12-30T00:00:00Z' }, { now }), true);
  assert.equal(isTokenExpired({}, { now }), false);
});

// 13. Reports ----------------------------------------------------------------
test('reportToCsv escapes quotes and guards formula injection', () => {
  const csv = reportToCsv([
    { platform: 'facebook', note: '=SUM(A1:A9)', label: 'a "quoted", value' },
    { platform: 'x', note: '+cmd', label: '@mention-start' },
    { platform: 'instagram', note: '-2+3', label: 'plain' },
  ]);
  const lines = csv.split('\n');
  assert.equal(lines[0], 'platform,note,label');
  assert.match(lines[1], /'=SUM\(A1:A9\)/);
  assert.match(lines[1], /"a ""quoted"", value"/);
  assert.match(lines[2], /'\+cmd/);
  assert.match(lines[2], /'@mention-start/);
  assert.match(lines[3], /'-2\+3/);
});

test('reportToCsv accepts headers+rows and metric objects', () => {
  const csv = reportToCsv({ headers: ['platform', 'impressions'], rows: [{ platform: 'facebook', impressions: { value: 2500, status: 'actual' } }] });
  assert.equal(csv, 'platform,impressions\nfacebook,2500');
});

test('reportToJson round-trips', () => {
  const json = reportToJson({ a: 1, b: ['x'] });
  assert.deepEqual(JSON.parse(json), { a: 1, b: ['x'] });
});

// 14. State ------------------------------------------------------------------
test('studio state serialises with schema version and round-trips', () => {
  const state = { ...createEmptyStudioState(), campaigns: [{ id: 'c1', name: 'Launch' }] };
  const raw = serializeStudioState(state, { now: '2026-12-31T00:00:00Z' });
  const parsed = parseStudioState(raw);
  assert.equal(parsed.schemaVersion, STUDIO_STATE_SCHEMA_VERSION);
  assert.equal(parsed.data.campaigns[0].name, 'Launch');
  assert.equal(parsed.migratedFrom, null);
});

test('serialisation strips secret-looking keys at any depth', () => {
  const raw = serializeStudioState({
    connectedAccounts: [{ platform: 'facebook', accessToken: 'SHOULD-NOT-APPEAR', refresh_token: 'NOR-THIS', pageId: 'p1' }],
    apiKey: 'NOR-THIS-EITHER',
  });
  assert.doesNotMatch(raw, /SHOULD-NOT-APPEAR|NOR-THIS/);
  assert.match(raw, /p1/);
});

test('parseStudioState migrates legacy bare objects and rejects bad input', () => {
  const legacy = parseStudioState(JSON.stringify({ campaigns: [] }));
  assert.equal(legacy.migratedFrom, 0);
  assert.equal(legacy.schemaVersion, STUDIO_STATE_SCHEMA_VERSION);
  assert.throws(() => parseStudioState('{not json'), /not valid JSON/);
  assert.throws(() => parseStudioState(JSON.stringify({ schemaVersion: 99, data: {} })), /newer than supported/);
});
