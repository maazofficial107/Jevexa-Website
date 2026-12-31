// JEVEXA Social Studio — core engine (Phase B, Specialist A).
//
// Pure, dependency-free ES module: safe in browsers and Node, no DOM access,
// no network, no secrets. Every function is deterministic for the same input
// (ids/timestamps can be injected). Honesty rules baked in:
//  - format/strategy advice is always labelled `guidance`, never a guarantee;
//  - generated copy contains no virality promises and no invented statistics;
//  - analytics/competitor maths uses ONLY numbers the caller supplied, and
//    missing numbers are reported as `unavailable`, never silently zeroed;
//  - live publishing providers report `liveStatus: 'blocked'` until app
//    review + credentials + account connection are genuinely completed.

export const STUDIO_STATE_SCHEMA_VERSION = 1;

// ---------------------------------------------------------------------------
// Small internal helpers
// ---------------------------------------------------------------------------
const str = (v) => (v === null || v === undefined ? '' : String(v));
const clean = (v) => str(v).trim().replace(/\s+/g, ' ');
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const numOrNull = (v) => {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
let idCounter = 0;
function makeId(prefix, supplied) {
  if (clean(supplied)) return clean(supplied);
  idCounter += 1;
  return `${prefix}-${idCounter.toString(36)}-${hashString(`${prefix}:${idCounter}:${Date.now()}`)}`;
}
export function hashString(input) {
  // FNV-1a 32-bit, hex. Deterministic, dependency-free (not cryptographic).
  let h = 0x811c9dc5;
  const s = str(input);
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}
const nowIso = (now) => {
  if (now instanceof Date && !Number.isNaN(now.getTime())) return now.toISOString();
  if (typeof now === 'string' && now && !Number.isNaN(Date.parse(now))) return new Date(now).toISOString();
  if (typeof now === 'number' && Number.isFinite(now)) return new Date(now).toISOString();
  return new Date().toISOString();
};

/** Code-point character count (counts an emoji / Urdu letter as one). */
export function countChars(text) {
  return [...str(text)].length;
}

export function escapeXml(value) {
  return str(value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

// ---------------------------------------------------------------------------
// 1. Platforms — canonical limits, hashtag caps, media kinds, guidance.
// ---------------------------------------------------------------------------
function platform(id, name, charLimit, hashtagCap, mediaKinds, formats, extra = {}) {
  return Object.freeze({
    id, name,
    charLimit, limit: charLimit,
    hashtagCap,
    mediaKinds: Object.freeze(mediaKinds),
    supportsCarousel: mediaKinds.includes('carousel'),
    supportsVideo: mediaKinds.includes('video'),
    // Format advice is guidance only — it is not a platform rule and does
    // not guarantee reach or engagement.
    formats: Object.freeze(formats.map((f) => Object.freeze({ ...f, label: 'guidance' }))),
    guidance: Object.freeze({
      label: 'guidance',
      note: 'Format suggestions are guidance only, not a guarantee of reach or engagement.',
      ...(extra.guidance || {}),
    }),
    ...(extra.fields || {}),
  });
}

export const PLATFORMS = Object.freeze({
  facebook: platform('facebook', 'Facebook', 63206, 10,
    ['text', 'image', 'video', 'carousel', 'link', 'live'],
    [{ kind: 'image', label: 'Single image post' }, { kind: 'video', label: 'Video post' },
     { kind: 'carousel', label: 'Carousel / album' }, { kind: 'link', label: 'Link post' }],
    { guidance: { recommendedLength: 'Short opening line, detail below for readers who expand the post.' } }),
  instagram: platform('instagram', 'Instagram', 2200, 30,
    ['image', 'video', 'carousel', 'reel', 'story'],
    [{ kind: 'carousel', label: 'Carousel (swipeable slides)' }, { kind: 'reel', label: 'Reel (vertical video)' },
     { kind: 'image', label: 'Single image' }, { kind: 'story', label: 'Story' }],
    { guidance: { recommendedLength: 'Hook in the first line; the rest is hidden behind "more".' } }),
  linkedin: platform('linkedin', 'LinkedIn', 3000, 5,
    ['text', 'image', 'video', 'carousel', 'document', 'link'],
    [{ kind: 'document', label: 'Document / carousel PDF' }, { kind: 'text', label: 'Text post with line breaks' },
     { kind: 'image', label: 'Image post' }, { kind: 'video', label: 'Video post' }],
    { guidance: { recommendedLength: 'Professional tone; a few focused hashtags rather than many.' } }),
  tiktok: platform('tiktok', 'TikTok', 2200, 30,
    ['video', 'image', 'carousel'],
    [{ kind: 'video', label: 'Vertical video' }, { kind: 'carousel', label: 'Photo carousel' }],
    { guidance: { recommendedLength: 'Caption supports the video; say the key point on screen too.' } }),
  youtube: platform('youtube', 'YouTube', 5000, 15,
    ['video', 'short', 'live', 'community-post'],
    [{ kind: 'video', label: 'Long-form video' }, { kind: 'short', label: 'Short (vertical)' },
     { kind: 'community-post', label: 'Community post' }],
    {
      fields: { titleLimit: 100, descriptionLimit: 5000 },
      guidance: { recommendedLength: 'Title up to 100 characters; description up to 5,000 characters.' },
    }),
  x: platform('x', 'X', 280, 3,
    ['text', 'image', 'video', 'thread', 'poll'],
    [{ kind: 'text', label: 'Single post' }, { kind: 'thread', label: 'Thread of posts' },
     { kind: 'image', label: 'Image post' }, { kind: 'poll', label: 'Poll' }],
    { guidance: { recommendedLength: 'One clear idea per post; split longer ideas into a thread.' } }),
  threads: platform('threads', 'Threads', 500, 5,
    ['text', 'image', 'video', 'carousel', 'link'],
    [{ kind: 'text', label: 'Text post' }, { kind: 'carousel', label: 'Image carousel' },
     { kind: 'video', label: 'Video post' }],
    { guidance: { recommendedLength: 'Conversational, one idea per post.' } }),
  pinterest: platform('pinterest', 'Pinterest', 500, 20,
    ['image', 'video', 'carousel', 'idea-pin'],
    [{ kind: 'image', label: 'Vertical image pin (2:3)' }, { kind: 'video', label: 'Video pin' },
     { kind: 'carousel', label: 'Carousel pin' }],
    {
      fields: { titleLimit: 100, descriptionLimit: 500 },
      guidance: { recommendedLength: 'Descriptive title and description so the pin is findable in search.' },
    }),
});

export const PLATFORM_IDS = Object.freeze(Object.keys(PLATFORMS));
export const PLATFORM_LIST = Object.freeze(PLATFORM_IDS.map((id) => PLATFORMS[id]));

const PLATFORM_ALIASES = { twitter: 'x', 'x/twitter': 'x', fb: 'facebook', ig: 'instagram', yt: 'youtube', li: 'linkedin', pin: 'pinterest' };
export function canonicalPlatformId(raw) {
  const p = clean(raw).toLowerCase();
  if (PLATFORMS[p]) return p;
  return PLATFORM_ALIASES[p] || null;
}
export function getPlatform(raw) {
  const id = canonicalPlatformId(raw);
  return id ? PLATFORMS[id] : null;
}

// ---------------------------------------------------------------------------
// 2. Content generation — variants, carousel script, video script.
// ---------------------------------------------------------------------------
export const CONTENT_TYPES = Object.freeze(['promo', 'educational', 'campaign', 'product']);
export const TONES = Object.freeze(['professional', 'casual', 'friendly', 'bold', 'educational', 'storytelling']);
export const LANGUAGES = Object.freeze(['en', 'ur', 'roman-ur']);

function canonicalLanguage(raw) {
  const l = clean(raw).toLowerCase().replace('_', '-');
  if (l === 'ur' || l === 'urdu') return 'ur';
  if (l === 'roman-ur' || l === 'roman-urdu' || l === 'roman') return 'roman-ur';
  return 'en';
}
function canonicalType(raw) {
  const t = clean(raw).toLowerCase();
  if (t === 'promotion' || t === 'promotional') return 'promo';
  return CONTENT_TYPES.includes(t) ? t : 'educational';
}
function canonicalTone(raw, brandVoice) {
  const t = clean(raw).toLowerCase();
  if (TONES.includes(t)) return t;
  const voice = clean(brandVoice).toLowerCase();
  for (const candidate of TONES) if (voice.includes(candidate)) return candidate;
  if (/formal|corporate/.test(voice)) return 'professional';
  if (/fun|warm|welcoming/.test(voice)) return 'friendly';
  return 'professional';
}
function canonicalLength(raw) {
  const l = clean(raw).toLowerCase();
  return ['short', 'medium', 'long'].includes(l) ? l : 'medium';
}
function emojiLevel(raw) {
  if (raw === true) return 'low';
  if (raw === false || raw === null || raw === undefined) return 'none';
  const e = clean(raw).toLowerCase();
  if (e === 'high' || e === 'many') return 'high';
  if (e === 'low' || e === 'some' || e === 'yes') return 'low';
  return 'none';
}

// Copy templates per language + content type. {topic} {business} {audience}
// are the only substitutions, so nothing about the business is invented.
const COPY = {
  en: {
    headline: {
      promo: '{topic} — now at {business}',
      educational: 'Understanding {topic}: a practical guide',
      campaign: '{topic}: join the conversation',
      product: 'Meet {topic} from {business}',
    },
    hook: {
      promo: 'Looking for {topic}? Here is what {business} offers {audience}.',
      educational: 'What should {audience} know about {topic}? Let us break it down simply.',
      campaign: '{audience}, this one is for you: {topic}.',
      product: 'Introducing {topic} — made by {business} with {audience} in mind.',
    },
    body: {
      promo: [
        'At {business}, we focus on making {topic} clear, honest and easy to start with.',
        'No pressure and no confusing fine print — just tell us what you need and we will explain the options.',
        'If it fits your goals, great. If not, we will say so plainly.',
        'Questions are welcome before you decide anything.',
      ],
      educational: [
        'Start with the basics: what {topic} is, who it helps, and what it does not do.',
        'Then look at the practical steps, one at a time, instead of trying everything at once.',
        'Small, consistent steps usually teach you more than one big leap.',
        'Save this post so you can come back to it when you need it.',
      ],
      campaign: [
        'We are inviting {audience} to take part in {topic} and share their own experience.',
        'Tell us what matters to you, what you have tried, and what you would like to see next.',
        'Every genuine reply helps us understand our community better.',
        'Share this with someone who would find it useful.',
      ],
      product: [
        '{topic} was built to solve a real, everyday problem for {audience}.',
        'We kept it simple: clear features, clear pricing, and support from a real person.',
        'Try it at your own pace and tell us honestly what works and what does not.',
        'Your feedback directly shapes what we improve next.',
      ],
    },
    ctaByGoal: {
      engagement: 'Tell us in the comments: what is your experience?',
      clicks: 'Tap the link to learn more.',
      awareness: 'Follow {business} for more like this.',
      sales: 'Message us to get started.',
      leads: 'Send us a message and we will reply with the details.',
      community: 'Join the conversation below.',
      default: 'Share your thoughts in the comments.',
    },
    toneOpeners: {
      professional: '', casual: 'Quick one for you — ', friendly: 'Hello friends — ',
      bold: 'Let us be direct: ', educational: 'A short lesson: ', storytelling: 'Here is a small story: ',
    },
    tagPool: ['Tips', 'Guide', 'Community', 'Learning', 'SmallBusiness', 'HowTo', 'Insights', 'Basics', 'Support', 'Quality', 'Trust', 'LocalBusiness', 'WorkSmarter', 'StepByStep', 'Questions', 'Answers', 'Updates', 'BehindTheScenes', 'CustomerFirst', 'HonestWork', 'DailyTips', 'LearnDaily', 'BusinessTips', 'CustomerCare', 'ServiceQuality', 'SmartWork', 'NewIdeas', 'PracticalTips', 'AskUs', 'ThankYou'],
    typeTags: { promo: 'SpecialOffer', educational: 'LearnSomethingNew', campaign: 'JoinUs', product: 'NewProduct' },
  },
  ur: {
    headline: {
      promo: '{topic} — اب {business} پر دستیاب ہے',
      educational: '{topic} کو سمجھیں: ایک عملی رہنمائی',
      campaign: '{topic}: گفتگو میں شامل ہوں',
      product: '{business} کی جانب سے {topic} سے ملیں',
    },
    hook: {
      promo: 'کیا آپ {topic} تلاش کر رہے ہیں؟ {business} {audience} کے لیے یہ پیش کرتا ہے۔',
      educational: '{audience} کو {topic} کے بارے میں کیا جاننا چاہیے؟ آئیے اسے آسان الفاظ میں سمجھیں۔',
      campaign: '{audience}، یہ پیغام آپ کے لیے ہے: {topic}۔',
      product: 'پیش خدمت ہے {topic} — {business} نے اسے {audience} کو ذہن میں رکھ کر بنایا ہے۔',
    },
    body: {
      promo: [
        '{business} میں ہماری کوشش ہے کہ {topic} واضح، ایماندارانہ اور شروع کرنے میں آسان ہو۔',
        'کوئی دباؤ نہیں اور کوئی الجھی ہوئی شرائط نہیں — بس اپنی ضرورت بتائیں، ہم آپ کو اختیارات سمجھا دیں گے۔',
        'اگر یہ آپ کے مقصد کے مطابق ہو تو بہت خوب، اور اگر نہ ہو تو ہم صاف بتا دیں گے۔',
        'فیصلہ کرنے سے پہلے آپ کے سوالات کا خیرمقدم ہے۔',
      ],
      educational: [
        'بنیادی بات سے شروع کریں: {topic} کیا ہے، کس کے لیے مفید ہے اور کیا نہیں کرتا۔',
        'پھر عملی اقدامات کو ایک ایک کر کے دیکھیں، سب کچھ ایک ساتھ کرنے کی کوشش نہ کریں۔',
        'چھوٹے اور مسلسل قدم عام طور پر ایک بڑی چھلانگ سے زیادہ سکھاتے ہیں۔',
        'اس پوسٹ کو محفوظ کر لیں تاکہ ضرورت پڑنے پر دوبارہ دیکھ سکیں۔',
      ],
      campaign: [
        'ہم {audience} کو {topic} میں حصہ لینے اور اپنا تجربہ بانٹنے کی دعوت دیتے ہیں۔',
        'ہمیں بتائیں کہ آپ کے لیے کیا اہم ہے، آپ نے کیا آزمایا ہے اور آگے کیا دیکھنا چاہتے ہیں۔',
        'ہر سچا جواب ہماری کمیونٹی کو بہتر سمجھنے میں مدد دیتا ہے۔',
        'یہ پوسٹ اس شخص کے ساتھ بانٹیں جس کے لیے یہ مفید ہو سکتی ہے۔',
      ],
      product: [
        '{topic} کو {audience} کے ایک حقیقی روزمرہ مسئلے کے حل کے لیے بنایا گیا ہے۔',
        'ہم نے اسے سادہ رکھا ہے: واضح خصوصیات، واضح قیمت اور اصل انسان سے مدد۔',
        'اپنی رفتار سے اسے آزمائیں اور ایمانداری سے بتائیں کہ کیا اچھا ہے اور کیا نہیں۔',
        'آپ کی رائے براہ راست طے کرتی ہے کہ ہم آگے کیا بہتر بنائیں گے۔',
      ],
    },
    ctaByGoal: {
      engagement: 'تبصروں میں بتائیں: آپ کا تجربہ کیا ہے؟',
      clicks: 'مزید جاننے کے لیے لنک پر کلک کریں۔',
      awareness: 'ایسی مزید پوسٹس کے لیے {business} کو فالو کریں۔',
      sales: 'شروع کرنے کے لیے ہمیں پیغام بھیجیں۔',
      leads: 'ہمیں پیغام بھیجیں، ہم تفصیلات کے ساتھ جواب دیں گے۔',
      community: 'نیچے گفتگو میں شامل ہوں۔',
      default: 'اپنی رائے تبصروں میں بانٹیں۔',
    },
    toneOpeners: {
      professional: '', casual: 'ایک مختصر بات — ', friendly: 'السلام علیکم دوستو — ',
      bold: 'صاف بات یہ ہے: ', educational: 'ایک مختصر سبق: ', storytelling: 'ایک چھوٹی سی کہانی سنیں: ',
    },
    tagPool: ['رہنمائی', 'سیکھیں', 'کمیونٹی', 'مشورے', 'چھوٹاکاروبار', 'معلومات', 'بنیادیباتیں', 'مدد', 'معیار', 'اعتماد', 'مقامی_کاروبار', 'سوالات', 'جوابات', 'تازہ_معلومات', 'ایمانداری', 'خدمت', 'آسان_طریقہ', 'قدم_بقدم', 'گاہک_پہلے', 'محنت', 'روزانہ_مشورے', 'کاروباری_مشورے', 'گاہک_خدمت', 'نئے_خیالات', 'عملی_مشورے', 'ہم_سے_پوچھیں', 'شکریہ', 'اچھی_خدمت', 'سمجھداری'],
    typeTags: { promo: 'خصوصی_پیشکش', educational: 'نیا_سیکھیں', campaign: 'ہمارے_ساتھ_شامل_ہوں', product: 'نئی_پروڈکٹ' },
  },
  'roman-ur': {
    headline: {
      promo: '{topic} — ab {business} par dastiyab hai',
      educational: '{topic} ko samjhen: ek practical rehnumai',
      campaign: '{topic}: guftagu mein shamil hon',
      product: '{business} ki taraf se {topic} se milen',
    },
    hook: {
      promo: 'Kya aap {topic} talash kar rahe hain? {business} {audience} ke liye ye pesh karta hai.',
      educational: '{audience} ko {topic} ke baare mein kya janna chahiye? Aaiye isay aasan alfaaz mein samjhen.',
      campaign: '{audience}, ye paighaam aap ke liye hai: {topic}.',
      product: 'Pesh-e-khidmat hai {topic} — {business} ne isay {audience} ko zehen mein rakh kar banaya hai.',
    },
    body: {
      promo: [
        '{business} mein hamari koshish hai ke {topic} wazeh, imaandaar aur shuru karne mein aasan ho.',
        'Koi dabao nahi aur koi uljhi hui sharaait nahi — bas apni zaroorat batayen, hum aap ko options samjha denge.',
        'Agar ye aap ke maqsad ke mutabiq ho to bohat khoob, aur agar na ho to hum saaf bata denge.',
        'Faisla karne se pehle aap ke sawalaat ka khair-maqdam hai.',
      ],
      educational: [
        'Bunyadi baat se shuru karen: {topic} kya hai, kis ke liye mufeed hai aur kya nahi karta.',
        'Phir amli iqdamaat ko ek ek kar ke dekhen, sab kuch ek saath karne ki koshish na karen.',
        'Chhote aur musalsal qadam aam tor par ek badi chhalang se zyada sikhate hain.',
        'Is post ko save kar len taake zaroorat parne par dobara dekh saken.',
      ],
      campaign: [
        'Hum {audience} ko {topic} mein hissa lene aur apna tajurba baantne ki dawat dete hain.',
        'Humein batayen ke aap ke liye kya ahem hai, aap ne kya aazmaya hai aur aage kya dekhna chahte hain.',
        'Har sachha jawab hamari community ko behtar samajhne mein madad deta hai.',
        'Ye post us shakhs ke saath baanten jis ke liye ye mufeed ho sakti hai.',
      ],
      product: [
        '{topic} ko {audience} ke ek haqeeqi rozmarra maslay ke hal ke liye banaya gaya hai.',
        'Hum ne isay saada rakha hai: wazeh features, wazeh qeemat aur asal insaan se madad.',
        'Apni raftaar se isay aazmayen aur imaandaari se batayen ke kya acha hai aur kya nahi.',
        'Aap ki raaye barah-e-raast tay karti hai ke hum aage kya behtar banayenge.',
      ],
    },
    ctaByGoal: {
      engagement: 'Comments mein batayen: aap ka tajurba kya hai?',
      clicks: 'Mazeed jaanne ke liye link par click karen.',
      awareness: 'Aisi mazeed posts ke liye {business} ko follow karen.',
      sales: 'Shuru karne ke liye humein message bhejen.',
      leads: 'Humein message bhejen, hum tafseelaat ke saath jawab denge.',
      community: 'Neeche guftagu mein shamil hon.',
      default: 'Apni raaye comments mein baanten.',
    },
    toneOpeners: {
      professional: '', casual: 'Ek mukhtasar baat — ', friendly: 'Assalam-o-Alaikum dosto — ',
      bold: 'Saaf baat ye hai: ', educational: 'Ek mukhtasar sabaq: ', storytelling: 'Ek chhoti si kahani sunen: ',
    },
    tagPool: ['Rehnumai', 'Seekhen', 'Community', 'Mashware', 'ChhotaKarobar', 'Maloomat', 'BunyadiBaaten', 'Madad', 'Mayaar', 'Aitemaad', 'MaqamiKarobar', 'Sawalaat', 'Jawabaat', 'TazaMaloomat', 'Imaandaari', 'Khidmat', 'AasanTareeqa', 'QadamBaQadam', 'GahakPehle', 'Mehnat', 'RozanaMashware', 'KarobariMashware', 'GahakKhidmat', 'NayeKhayalaat', 'AmliMashware', 'HumSePoochhen', 'Shukriya', 'AchiKhidmat', 'Samajhdari'],
    typeTags: { promo: 'KhasoosiPeshkash', educational: 'NayaSeekhen', campaign: 'HamareSaathShamilHon', product: 'NayiProduct' },
  },
};

function fill(template, vars) {
  return str(template).replace(/\{(topic|business|audience)\}/g, (_, k) => vars[k]);
}

const EMOJI_BY_TYPE = { promo: '✨', educational: '💡', campaign: '🤝', product: '🚀' };

function hashtagWords(text) {
  return clean(text)
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => countChars(w) >= 3);
}
function toHashtag(words) {
  const joined = words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('');
  return joined ? `#${joined}` : '';
}
function buildHashtags({ topic, business, audience, type, language, count, cap }) {
  const wanted = clamp(Math.round(numOrNull(count) ?? 5), 0, cap);
  if (wanted === 0) return [];
  const copy = COPY[language];
  const candidates = [];
  const push = (tag) => { if (tag && !candidates.some((t) => t.toLowerCase() === tag.toLowerCase())) candidates.push(tag); };
  push(toHashtag(hashtagWords(topic).slice(0, 3)));
  push(toHashtag(hashtagWords(business).slice(0, 2)));
  push(toHashtag(hashtagWords(audience).slice(0, 2)));
  for (const w of hashtagWords(topic)) push(toHashtag([w]));
  push(`#${copy.typeTags[type]}`);
  for (const w of copy.tagPool) push(`#${w}`);
  return candidates.slice(0, wanted);
}

function truncateTo(text, max) {
  const s = str(text);
  if (countChars(s) <= max) return s;
  if (max <= 1) return '…'.slice(0, Math.max(0, max));
  const cut = [...s].slice(0, max - 1).join('');
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > max * 0.5 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

function composeVariant(platformId, { headline, hook, body, cta, hashtags }) {
  const limit = PLATFORMS[platformId].charLimit;
  const tags = hashtags.join(' ');
  let parts;
  if (platformId === 'x' || platformId === 'threads') {
    parts = [hook, cta, tags];
  } else if (platformId === 'youtube' || platformId === 'pinterest' || platformId === 'linkedin' || platformId === 'facebook') {
    parts = [headline, hook, body, cta, tags];
  } else { // instagram, tiktok captions
    parts = [hook, body, cta, tags];
  }
  let composed = parts.filter((p) => clean(p)).join('\n\n');
  if (countChars(composed) <= limit) return composed;
  // Shrink the body first, then the hook, keeping CTA + hashtags intact.
  const fixed = [cta, tags].filter((p) => clean(p)).join('\n\n');
  const room = Math.max(0, limit - countChars(fixed) - 4);
  const head = truncateTo([headline, hook].filter((p) => clean(p)).join('\n\n'), Math.ceil(room * 0.6));
  const bodyRoom = Math.max(0, room - countChars(head) - 2);
  const shrunkBody = bodyRoom > 10 ? truncateTo(body, bodyRoom) : '';
  composed = [head, shrunkBody, fixed].filter((p) => clean(p)).join('\n\n');
  return countChars(composed) <= limit ? composed : truncateTo(composed, limit);
}

/**
 * Generate one honest draft variant per platform (all 8).
 * Options: {topic, business, audience, tone, goal, language, brandVoice,
 *           length:'short'|'medium'|'long', emoji, hashtagCount,
 *           type|contentType:'promo'|'educational'|'campaign'|'product',
 *           platforms?: string[]}
 * Returns an array of 8 variants (or the requested subset, in PLATFORMS order).
 */
export function generateVariants(options = {}) {
  const o = isObj(options) ? options : {};
  const language = canonicalLanguage(o.language);
  const type = canonicalType(o.type ?? o.contentType);
  const tone = canonicalTone(o.tone, o.brandVoice);
  const length = canonicalLength(o.length);
  const emoji = emojiLevel(o.emoji);
  const vars = {
    topic: clean(o.topic) || (language === 'ur' ? 'ہماری خدمت' : language === 'roman-ur' ? 'hamari khidmat' : 'our service'),
    business: clean(o.business) || 'JEVEXA',
    audience: clean(o.audience) || (language === 'ur' ? 'ہمارے گاہکوں' : language === 'roman-ur' ? 'hamare gahakon' : 'our customers'),
  };
  const copy = COPY[language];
  const goal = clean(o.goal).toLowerCase();
  const sentenceCount = length === 'short' ? 1 : length === 'long' ? 4 : 2;
  const emojiMark = emoji === 'none' ? '' : `${EMOJI_BY_TYPE[type]} `;

  const headlineBase = fill(copy.headline[type], vars);
  const rawHook = `${copy.toneOpeners[tone]}${fill(copy.hook[type], vars)}`;
  const hookBase = language === 'ur' ? rawHook : rawHook.charAt(0).toUpperCase() + rawHook.slice(1);
  const bodyBase = copy.body[type].slice(0, sentenceCount).map((s) => fill(s, vars)).join(' ');
  const ctaBase = fill(copy.ctaByGoal[goal] || copy.ctaByGoal.default, vars);

  const requested = Array.isArray(o.platforms) && o.platforms.length
    ? PLATFORM_IDS.filter((id) => o.platforms.map(canonicalPlatformId).includes(id))
    : PLATFORM_IDS;

  return requested.map((platformId) => {
    const p = PLATFORMS[platformId];
    const hashtags = buildHashtags({
      ...vars, type, language, count: o.hashtagCount, cap: p.hashtagCap,
    });
    // Short-form platforms get a shorter body so the draft stays readable
    // and inside the limit; length still visibly changes the output.
    const bodySentences = (platformId === 'x' || platformId === 'threads')
      ? (length === 'long' ? 1 : 0)
      : sentenceCount;
    let body = copy.body[type].slice(0, bodySentences).map((s) => fill(s, vars)).join(' ');
    let hook = `${emojiMark}${hookBase}`;
    let cta = ctaBase;
    if (emoji === 'high') {
      cta = `${cta} 👇`;
      if (body) body = `📌 ${body}`;
    }
    const headlineLimit = p.titleLimit || p.charLimit;
    const headline = truncateTo(headlineBase, Math.min(headlineLimit, 120));
    const composed = composeVariant(platformId, { headline, hook, body, cta, hashtags });
    const charCount = countChars(composed);
    return {
      platform: platformId,
      platformName: p.name,
      type, tone, language, length,
      headline, hook, body, cta, hashtags,
      composed,
      charCount,
      limit: p.charLimit,
      ...(p.titleLimit ? { titleLimit: p.titleLimit, headlineCharCount: countChars(headline) } : {}),
      withinLimit: charCount <= p.charLimit && countChars(headline) <= headlineLimit,
      guidance: { label: 'guidance', note: p.guidance.note, recommendedLength: p.guidance.recommendedLength },
    };
  });
}

/** Carousel slide script (text + visual direction per slide). */
export function buildCarouselScript(options = {}) {
  const o = isObj(options) ? options : {};
  const language = canonicalLanguage(o.language);
  const type = canonicalType(o.type ?? o.contentType);
  const vars = {
    topic: clean(o.topic) || 'our service',
    business: clean(o.business) || 'JEVEXA',
    audience: clean(o.audience) || 'our customers',
  };
  const copy = COPY[language];
  const slideCount = clamp(Math.round(numOrNull(o.slides ?? o.slideCount) ?? 5), 3, 10);
  const points = Array.isArray(o.points) && o.points.length
    ? o.points.map(clean).filter(Boolean)
    : copy.body[type].map((s) => fill(s, vars));
  const slides = [];
  slides.push({
    index: 1, role: 'cover',
    headline: fill(copy.headline[type], vars),
    body: fill(copy.hook[type], vars),
    visualDirection: 'Bold headline on brand background; one clear focal image or shape.',
    altText: `${vars.topic} — cover slide by ${vars.business}`,
  });
  for (let i = 0; i < slideCount - 2; i += 1) {
    const point = points[i % points.length];
    slides.push({
      index: i + 2, role: 'content',
      headline: truncateTo(point.split(/[.!؟]/)[0], 60),
      body: point,
      visualDirection: 'One idea per slide, large readable text, consistent brand colours.',
      altText: truncateTo(point, 120),
    });
  }
  const cta = fill(copy.ctaByGoal[clean(o.goal).toLowerCase()] || copy.ctaByGoal.default, vars);
  slides.push({
    index: slideCount, role: 'cta',
    headline: vars.business, body: cta,
    visualDirection: 'Logo, one clear call to action, contact/handle if the owner wants it shown.',
    altText: `${vars.business} — ${cta}`,
  });
  return {
    title: slides[0].headline,
    platform: canonicalPlatformId(o.platform) || 'instagram',
    language, type, slides, cta,
    caption: composeVariant(canonicalPlatformId(o.platform) || 'instagram', {
      headline: slides[0].headline, hook: slides[0].body,
      body: points.slice(0, 2).join(' '), cta,
      hashtags: buildHashtags({ ...vars, type, language, count: o.hashtagCount, cap: 30 }),
    }),
    guidance: { label: 'guidance', note: 'Slide structure is guidance only; results depend on the audience and content quality.' },
  };
}

/** Short/long video script with scenes, voiceover and on-screen text. */
export function buildVideoScript(options = {}) {
  const o = isObj(options) ? options : {};
  const language = canonicalLanguage(o.language);
  const type = canonicalType(o.type ?? o.contentType);
  const vars = {
    topic: clean(o.topic) || 'our service',
    business: clean(o.business) || 'JEVEXA',
    audience: clean(o.audience) || 'our customers',
  };
  const copy = COPY[language];
  const totalDurationSec = clamp(Math.round(numOrNull(o.durationSec) ?? 30), 10, 600);
  const points = Array.isArray(o.points) && o.points.length
    ? o.points.map(clean).filter(Boolean)
    : copy.body[type].map((s) => fill(s, vars));
  const cta = fill(copy.ctaByGoal[clean(o.goal).toLowerCase()] || copy.ctaByGoal.default, vars);
  const hook = fill(copy.hook[type], vars);
  const sceneTexts = [hook, ...points.slice(0, 3), cta];
  const weights = [0.15, 0.25, 0.25, 0.2, 0.15].slice(0, sceneTexts.length);
  const weightSum = weights.reduce((a, b) => a + b, 0);
  let cursor = 0;
  const scenes = sceneTexts.map((text, i) => {
    const durationSec = i === sceneTexts.length - 1
      ? totalDurationSec - cursor
      : Math.max(2, Math.round((totalDurationSec * weights[i]) / weightSum));
    const scene = {
      index: i + 1,
      role: i === 0 ? 'hook' : i === sceneTexts.length - 1 ? 'cta' : 'content',
      startSec: cursor, endSec: cursor + durationSec, durationSec,
      visual: i === 0
        ? 'Face camera or show the product/problem immediately; no long intro.'
        : i === sceneTexts.length - 1
          ? 'Logo/end card with the call to action on screen.'
          : 'Show the step being described; keep text large enough for a phone.',
      voiceover: text,
      onScreenText: truncateTo(text, 60),
    };
    cursor += durationSec;
    return scene;
  });
  return {
    title: truncateTo(fill(copy.headline[type], vars), 100),
    platform: canonicalPlatformId(o.platform) || 'tiktok',
    language, type, hook, scenes, cta,
    totalDurationSec: cursor,
    caption: composeVariant(canonicalPlatformId(o.platform) || 'tiktok', {
      headline: '', hook, body: points.slice(0, 2).join(' '), cta,
      hashtags: buildHashtags({ ...vars, type, language, count: o.hashtagCount, cap: 30 }),
    }),
    guidance: { label: 'guidance', note: 'Script structure is guidance only; no view or engagement outcome is promised.' },
  };
}

// ---------------------------------------------------------------------------
// 3. Strategy plan — weekly pillars and slots (labelled guidance).
// ---------------------------------------------------------------------------
const PILLARS_BY_GOAL = {
  sales: ['Product spotlight', 'Customer questions answered', 'Behind the scenes', 'Offer / how to order'],
  leads: ['Problem education', 'How it works', 'Customer questions answered', 'Invitation to message'],
  engagement: ['Questions for the audience', 'Tips and how-tos', 'Behind the scenes', 'Community highlights'],
  awareness: ['Brand story', 'Educational tips', 'Product spotlight', 'Community highlights'],
  default: ['Educational tips', 'Product spotlight', 'Behind the scenes', 'Questions for the audience'],
};
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const FORMAT_BY_PLATFORM = {
  facebook: 'image', instagram: 'carousel', linkedin: 'document', tiktok: 'video',
  youtube: 'short', x: 'text', threads: 'text', pinterest: 'image',
};

export function buildStrategyPlan(options = {}) {
  const o = isObj(options) ? options : {};
  const business = clean(o.business) || 'JEVEXA';
  const audience = clean(o.audience) || 'our customers';
  const goal = clean(o.goal).toLowerCase() || 'awareness';
  const platforms = (Array.isArray(o.platforms) && o.platforms.length
    ? [...new Set(o.platforms.map(canonicalPlatformId).filter(Boolean))]
    : ['facebook', 'instagram', 'linkedin']);
  const postsPerWeek = clamp(Math.round(numOrNull(o.postsPerWeek) ?? 3), 1, 21);
  const pillars = (PILLARS_BY_GOAL[goal] || PILLARS_BY_GOAL.default)
    .map((name, i) => ({
      name,
      sharePercent: Math.round(100 / (PILLARS_BY_GOAL[goal] || PILLARS_BY_GOAL.default).length),
      purpose: `Content pillar ${i + 1} for ${audience} (goal: ${goal}).`,
      label: 'guidance',
    }));
  // Spread slots across the week as evenly as possible.
  const slots = [];
  for (let i = 0; i < postsPerWeek; i += 1) {
    const dayIndex = Math.floor((i * 7) / postsPerWeek) % 7;
    const platformId = platforms[i % platforms.length];
    slots.push({
      slot: i + 1,
      day: WEEKDAYS[dayIndex],
      platform: platformId,
      pillar: pillars[i % pillars.length].name,
      format: FORMAT_BY_PLATFORM[platformId],
      objective: goal,
      label: 'guidance',
    });
  }
  slots.sort((a, b) => WEEKDAYS.indexOf(a.day) - WEEKDAYS.indexOf(b.day) || a.slot - b.slot);
  return {
    business, audience, goal, platforms, postsPerWeek,
    pillars, slots,
    weeklySlots: slots,
    label: 'guidance',
    guidance: {
      label: 'guidance',
      note: 'This weekly plan is guidance based on the goal and cadence you chose. It does not guarantee reach, sales or growth; adjust it using your own actual analytics.',
    },
  };
}

// ---------------------------------------------------------------------------
// 4. Brand kit — normalisation, hex validation, WCAG contrast.
// ---------------------------------------------------------------------------
export function isValidHexColor(value) {
  return /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(clean(value));
}
export const validateHexColor = isValidHexColor;

export function normalizeHexColor(value, fallback = null) {
  const v = clean(value);
  if (!isValidHexColor(v)) return fallback;
  const hex = v.slice(1).toLowerCase();
  return `#${hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex}`;
}

function hexToRgb(hex) {
  const n = normalizeHexColor(hex);
  if (!n) return null;
  return {
    r: parseInt(n.slice(1, 3), 16),
    g: parseInt(n.slice(3, 5), 16),
    b: parseInt(n.slice(5, 7), 16),
  };
}
function relativeLuminance(hex) {
  const rgb = hexToRgb(hex);
  if (!rgb) return null;
  const channel = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b);
}

/** WCAG contrast ratio (1–21), or null if either colour is not valid hex. */
export function contrastRatio(colorA, colorB) {
  const la = relativeLuminance(colorA);
  const lb = relativeLuminance(colorB);
  if (la === null || lb === null) return null;
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
}

export const DEFAULT_BRAND_COLORS = Object.freeze({
  primary: '#0b5fff', secondary: '#111827', accent: '#f59e0b',
  background: '#ffffff', text: '#111827',
});

/**
 * Normalise a brand kit. Invalid colours fall back to defaults and are
 * reported in `warnings`; low text/background contrast also warns.
 */
export function normalizeBrandKit(input = {}) {
  const o = isObj(input) ? input : {};
  const rawColors = isObj(o.colors) ? o.colors : o;
  const warnings = [];
  const colors = {};
  for (const key of Object.keys(DEFAULT_BRAND_COLORS)) {
    const raw = rawColors[key] ?? (key === 'text' ? rawColors.foreground : undefined);
    if (raw === undefined || raw === null || raw === '') {
      colors[key] = DEFAULT_BRAND_COLORS[key];
    } else if (isValidHexColor(raw)) {
      colors[key] = normalizeHexColor(raw);
    } else {
      colors[key] = DEFAULT_BRAND_COLORS[key];
      warnings.push(`Invalid hex colour for "${key}" (${clean(raw)}); default ${DEFAULT_BRAND_COLORS[key]} used.`);
    }
  }
  const contrast = {
    textOnBackground: contrastRatio(colors.text, colors.background),
    primaryOnBackground: contrastRatio(colors.primary, colors.background),
    textOnPrimary: contrastRatio(colors.text, colors.primary),
  };
  if (contrast.textOnBackground !== null && contrast.textOnBackground < 4.5) {
    warnings.push(`Low contrast: text on background is ${contrast.textOnBackground}:1 (WCAG AA for normal text is 4.5:1). Text may be hard to read.`);
  }
  return {
    name: clean(o.name ?? o.business) || 'JEVEXA',
    handle: clean(o.handle).replace(/^@+/, ''),
    tagline: clean(o.tagline),
    voice: clean(o.voice ?? o.brandVoice),
    fontFamily: clean(o.fontFamily ?? o.font).replace(/["';<>]/g, '') || 'Inter, Arial, sans-serif',
    logoUrl: clean(o.logoUrl),
    colors,
    contrast,
    warnings,
    valid: warnings.length === 0,
  };
}

// ---------------------------------------------------------------------------
// 5. Design — SVG rendering, aspect presets, carousel slides, versions.
// ---------------------------------------------------------------------------
export const ASPECT_PRESETS = Object.freeze({
  square: Object.freeze({ id: 'square', label: 'Square 1:1', width: 1080, height: 1080, ratio: '1:1' }),
  portrait: Object.freeze({ id: 'portrait', label: 'Portrait 4:5', width: 1080, height: 1350, ratio: '4:5' }),
  story: Object.freeze({ id: 'story', label: 'Story / Reel 9:16', width: 1080, height: 1920, ratio: '9:16' }),
  landscape: Object.freeze({ id: 'landscape', label: 'Landscape 1.91:1', width: 1200, height: 628, ratio: '1.91:1' }),
  youtube: Object.freeze({ id: 'youtube', label: 'YouTube 16:9', width: 1280, height: 720, ratio: '16:9' }),
  pin: Object.freeze({ id: 'pin', label: 'Pinterest 2:3', width: 1000, height: 1500, ratio: '2:3' }),
});
export const DESIGN_TEMPLATES = Object.freeze(['announcement', 'quote', 'promo', 'educational', 'minimal', 'bold']);

function resolveAspect(aspect) {
  if (isObj(aspect) && numOrNull(aspect.width) && numOrNull(aspect.height)) {
    return { id: 'custom', label: 'Custom', width: Math.round(aspect.width), height: Math.round(aspect.height), ratio: '' };
  }
  return ASPECT_PRESETS[clean(aspect).toLowerCase()] || ASPECT_PRESETS.square;
}

function wrapLines(text, maxChars, maxLines) {
  const words = clean(text).split(' ').filter(Boolean);
  const lines = [];
  let line = '';
  for (const word of words) {
    if (line && countChars(`${line} ${word}`) > maxChars) {
      lines.push(line);
      line = word;
      if (lines.length === maxLines) break;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (lines.length < maxLines && line) lines.push(line);
  if (lines.length === maxLines && words.join(' ') !== lines.join(' ')) {
    lines[maxLines - 1] = truncateTo(lines[maxLines - 1], maxChars);
  }
  return lines.length ? lines : [''];
}

/**
 * Render an editable design as SVG. Returns {svg, model, width, height,
 * aspect, template}; `model` is the editable source (texts, colours,
 * layout, elements) the UI can re-render after edits. All user text is
 * XML-escaped in the SVG.
 */
export function renderDesignSvg(options = {}) {
  const o = isObj(options) ? options : {};
  const template = DESIGN_TEMPLATES.includes(clean(o.template).toLowerCase())
    ? clean(o.template).toLowerCase() : 'announcement';
  const aspect = resolveAspect(o.aspect);
  const brand = normalizeBrandKit(isObj(o.brand) ? o.brand : (isObj(o.brandKit) ? o.brandKit : {}));
  const layoutInput = isObj(o.layout) ? o.layout : { align: clean(o.layout) };
  const align = ['left', 'center', 'right'].includes(clean(layoutInput.align).toLowerCase())
    ? clean(layoutInput.align).toLowerCase() : 'center';
  const headline = clean(o.headline) || brand.name;
  const subtext = clean(o.subtext ?? o.body);
  const footer = clean(o.footer) || (brand.handle ? `@${brand.handle}` : brand.name);
  const pageLabel = clean(o.pageLabel);
  const { width, height } = aspect;
  const margin = Math.round(width * 0.08);
  const headlineSize = Math.round(width * (template === 'bold' ? 0.085 : 0.07));
  const subSize = Math.round(width * 0.036);
  const maxChars = Math.max(8, Math.floor((width - margin * 2) / (headlineSize * 0.55)));
  const headlineLines = wrapLines(headline, maxChars, 4);
  const subLines = subtext ? wrapLines(subtext, Math.floor(maxChars * 1.9), 3) : [];
  const anchor = align === 'left' ? 'start' : align === 'right' ? 'end' : 'middle';
  const textX = align === 'left' ? margin : align === 'right' ? width - margin : width / 2;
  const blockHeight = headlineLines.length * headlineSize * 1.15 + subLines.length * subSize * 1.4 + 40;
  let y = Math.round((height - blockHeight) / 2) + headlineSize;

  const elements = [
    { id: 'background', type: 'rect', fill: brand.colors.background },
    { id: 'accent', type: template === 'minimal' ? 'line' : 'shape', fill: brand.colors.primary, template },
    { id: 'headline', type: 'text', text: headline, lines: headlineLines, fontSize: headlineSize, fill: brand.colors.text, align },
    ...(subtext ? [{ id: 'subtext', type: 'text', text: subtext, lines: subLines, fontSize: subSize, fill: brand.colors.text, align }] : []),
    { id: 'brand', type: 'text', text: brand.name, fill: brand.colors.primary, align },
    { id: 'footer', type: 'text', text: footer, fill: brand.colors.text, align },
    ...(pageLabel ? [{ id: 'page', type: 'text', text: pageLabel, fill: brand.colors.text, align: 'right' }] : []),
  ];

  const accentShape = template === 'minimal'
    ? `<rect x="${margin}" y="${margin}" width="${Math.round(width * 0.12)}" height="8" rx="4" fill="${brand.colors.accent}"/>`
    : template === 'quote'
      ? `<text x="${margin}" y="${Math.round(height * 0.22)}" font-size="${Math.round(width * 0.18)}" fill="${brand.colors.accent}" font-family="${escapeXml(brand.fontFamily)}">&#8220;</text>`
      : `<circle cx="${width - margin}" cy="${margin}" r="${Math.round(width * 0.16)}" fill="${brand.colors.primary}" opacity="0.14"/><rect x="0" y="${height - Math.round(height * 0.02)}" width="${width}" height="${Math.round(height * 0.02)}" fill="${brand.colors.primary}"/>`;

  const headlineSvg = headlineLines.map((line) => {
    const el = `<text x="${textX}" y="${Math.round(y)}" text-anchor="${anchor}" font-size="${headlineSize}" font-weight="700" fill="${brand.colors.text}" font-family="${escapeXml(brand.fontFamily)}">${escapeXml(line)}</text>`;
    y += headlineSize * 1.15;
    return el;
  }).join('');
  y += 16;
  const subSvg = subLines.map((line) => {
    const el = `<text x="${textX}" y="${Math.round(y)}" text-anchor="${anchor}" font-size="${subSize}" fill="${brand.colors.text}" opacity="0.82" font-family="${escapeXml(brand.fontFamily)}">${escapeXml(line)}</text>`;
    y += subSize * 1.4;
    return el;
  }).join('');

  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(headline)}">`,
    `<rect width="${width}" height="${height}" fill="${brand.colors.background}"/>`,
    accentShape,
    `<text x="${textX}" y="${margin}" text-anchor="${anchor}" font-size="${Math.round(width * 0.032)}" font-weight="700" letter-spacing="2" fill="${brand.colors.primary}" font-family="${escapeXml(brand.fontFamily)}">${escapeXml(brand.name.toUpperCase())}</text>`,
    headlineSvg,
    subSvg,
    `<text x="${textX}" y="${height - margin}" text-anchor="${anchor}" font-size="${Math.round(width * 0.03)}" fill="${brand.colors.text}" opacity="0.7" font-family="${escapeXml(brand.fontFamily)}">${escapeXml(footer)}</text>`,
    pageLabel ? `<text x="${width - margin}" y="${height - margin}" text-anchor="end" font-size="${Math.round(width * 0.028)}" fill="${brand.colors.text}" opacity="0.6" font-family="${escapeXml(brand.fontFamily)}">${escapeXml(pageLabel)}</text>` : '',
    '</svg>',
  ].join('');

  return {
    svg,
    width, height,
    aspect: aspect.id,
    template,
    model: {
      template, aspect: aspect.id, width, height,
      layout: { align },
      headline, subtext, footer, pageLabel,
      brand,
      elements,
      warnings: brand.warnings,
    },
  };
}

/** Render every carousel slide (from buildCarouselScript or plain objects). */
export function renderCarouselSlides(options = {}) {
  const o = isObj(options) ? options : {};
  const slides = Array.isArray(o.slides) ? o.slides : [];
  return slides.map((slide, i) => {
    const s = isObj(slide) ? slide : { headline: str(slide) };
    const rendered = renderDesignSvg({
      template: o.template, aspect: o.aspect || 'portrait', brand: o.brand ?? o.brandKit,
      layout: o.layout,
      headline: s.headline, subtext: s.body ?? s.subtext,
      footer: o.footer, pageLabel: `${i + 1} / ${slides.length}`,
    });
    return { index: i + 1, total: slides.length, role: s.role || 'content', ...rendered };
  });
}

// Design version history (immutable helpers).
export function createVersionHistory(initialSnapshot, options = {}) {
  const o = isObj(options) ? options : {};
  const first = {
    id: makeId('ver', o.id), version: 1,
    label: clean(o.label) || 'Version 1',
    createdAt: nowIso(o.now),
    snapshot: initialSnapshot ?? null,
  };
  return { versions: [first], currentVersionId: first.id };
}
export function addDesignVersion(history, snapshot, options = {}) {
  const o = isObj(options) ? options : {};
  const versions = isObj(history) && Array.isArray(history.versions) ? history.versions : [];
  const entry = {
    id: makeId('ver', o.id), version: versions.length + 1,
    label: clean(o.label) || `Version ${versions.length + 1}`,
    createdAt: nowIso(o.now),
    snapshot: snapshot ?? null,
  };
  return { versions: [...versions, entry], currentVersionId: entry.id };
}
export const addVersion = addDesignVersion;
export function restoreDesignVersion(history, versionIdOrNumber) {
  const versions = isObj(history) && Array.isArray(history.versions) ? history.versions : [];
  const found = versions.find((v) => v.id === versionIdOrNumber || v.version === versionIdOrNumber);
  if (!found) throw new Error(`Design version not found: ${str(versionIdOrNumber)}`);
  return {
    history: { versions, currentVersionId: found.id },
    version: found,
    snapshot: found.snapshot,
  };
}
export const restoreVersion = restoreDesignVersion;
export function listDesignVersions(history) {
  const versions = isObj(history) && Array.isArray(history.versions) ? history.versions : [];
  return versions.map(({ id, version, label, createdAt }) => ({
    id, version, label, createdAt, current: isObj(history) && history.currentVersionId === id,
  }));
}

// ---------------------------------------------------------------------------
// 6. Campaigns + approval state machine.
//    draft -> pending -> approved -> scheduled
//                     \-> rejected -> draft (revise) / pending (resubmit)
// ---------------------------------------------------------------------------
export const APPROVAL_STATES = Object.freeze(['draft', 'pending', 'approved', 'rejected', 'scheduled']);
const APPROVAL_TRANSITIONS = Object.freeze({
  draft: Object.freeze({ pending: 'submit' }),
  pending: Object.freeze({ approved: 'approve', rejected: 'reject' }),
  approved: Object.freeze({ scheduled: 'schedule' }),
  rejected: Object.freeze({ draft: 'revise', pending: 'resubmit' }),
  scheduled: Object.freeze({}),
});
const APPROVAL_ACTIONS = Object.freeze({
  submit: 'pending', approve: 'approved', reject: 'rejected',
  schedule: 'scheduled', revise: 'draft', resubmit: 'pending',
});

export function createCampaign(input = {}) {
  const o = isObj(input) ? input : {};
  const platforms = Array.isArray(o.platforms)
    ? [...new Set(o.platforms.map(canonicalPlatformId).filter(Boolean))] : [];
  return {
    id: makeId('campaign', o.id),
    name: clean(o.name) || 'Untitled campaign',
    goal: clean(o.goal).toLowerCase() || 'awareness',
    audience: clean(o.audience),
    platforms,
    startDate: clean(o.startDate) || null,
    endDate: clean(o.endDate) || null,
    budget: numOrNull(o.budget),
    items: Array.isArray(o.items) ? o.items : [],
    status: 'draft',
    approvalStatus: 'draft',
    createdAt: nowIso(o.now),
    audit: [{ action: 'create', from: null, to: 'draft', actor: clean(o.actor) || 'owner', note: '', at: nowIso(o.now) }],
  };
}

/**
 * Move a campaign/post through the approval machine. `actionOrTarget` may be
 * an action (submit/approve/reject/schedule/revise/resubmit) or a target
 * state. Returns a NEW object with an audit entry; invalid moves throw an
 * Error with code 'INVALID_TRANSITION'.
 */
export function transitionApproval(entity, actionOrTarget, options = {}) {
  const o = isObj(options) ? options : {};
  if (!isObj(entity)) throw new Error('transitionApproval requires an entity object');
  const from = APPROVAL_STATES.includes(entity.approvalStatus) ? entity.approvalStatus
    : APPROVAL_STATES.includes(entity.status) ? entity.status : 'draft';
  const key = clean(actionOrTarget).toLowerCase();
  const to = APPROVAL_ACTIONS[key] || (APPROVAL_STATES.includes(key) ? key : null);
  const allowed = APPROVAL_TRANSITIONS[from] || {};
  if (!to || !allowed[to]) {
    const err = new Error(`Invalid approval transition: ${from} -> ${to || key || '(none)'}. Allowed from ${from}: ${Object.keys(allowed).join(', ') || 'none'}.`);
    err.code = 'INVALID_TRANSITION';
    throw err;
  }
  const entry = {
    action: allowed[to], from, to,
    actor: clean(o.actor) || 'owner',
    note: clean(o.note),
    at: nowIso(o.now),
  };
  return {
    ...entity,
    status: to,
    approvalStatus: to,
    audit: [...(Array.isArray(entity.audit) ? entity.audit : []), entry],
  };
}
export function allowedApprovalTransitions(state) {
  return Object.keys(APPROVAL_TRANSITIONS[state] || {});
}

// ---------------------------------------------------------------------------
// 7. Media library — validation, search, filter.
// ---------------------------------------------------------------------------
export const MEDIA_LIMITS = Object.freeze({
  image: Object.freeze({ maxBytes: 25 * 1024 * 1024, mimes: Object.freeze(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/svg+xml']) }),
  video: Object.freeze({ maxBytes: 512 * 1024 * 1024, mimes: Object.freeze(['video/mp4', 'video/quicktime', 'video/webm']) }),
  audio: Object.freeze({ maxBytes: 100 * 1024 * 1024, mimes: Object.freeze(['audio/mpeg', 'audio/wav', 'audio/ogg', 'audio/mp4']) }),
  document: Object.freeze({ maxBytes: 50 * 1024 * 1024, mimes: Object.freeze(['application/pdf']) }),
});
const EXT_KIND = { jpg: 'image', jpeg: 'image', png: 'image', webp: 'image', gif: 'image', svg: 'image', mp4: 'video', mov: 'video', webm: 'video', mp3: 'audio', wav: 'audio', ogg: 'audio', m4a: 'audio', pdf: 'document' };

export function mediaKindOf(asset = {}) {
  const a = isObj(asset) ? asset : {};
  const mime = clean(a.mimeType ?? a.type).toLowerCase();
  for (const [kind, limit] of Object.entries(MEDIA_LIMITS)) {
    if (limit.mimes.includes(mime)) return kind;
  }
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  const ext = clean(a.name).split('.').pop().toLowerCase();
  return EXT_KIND[ext] || null;
}

/** Validate one media asset. Returns {valid, kind, errors, warnings, ...}. */
export function validateMediaAsset(asset = {}) {
  const a = isObj(asset) ? asset : {};
  const errors = [];
  const warnings = [];
  const kind = mediaKindOf(a);
  const mime = clean(a.mimeType ?? a.type).toLowerCase();
  const size = numOrNull(a.size ?? a.sizeBytes);
  if (!clean(a.name) && !clean(a.url)) errors.push('Media asset needs a name or URL.');
  if (!kind) errors.push(`Unsupported media type: ${mime || clean(a.name) || '(unknown)'}.`);
  if (kind && mime && !MEDIA_LIMITS[kind].mimes.includes(mime)) {
    errors.push(`MIME type ${mime} is not in the allowed ${kind} list (${MEDIA_LIMITS[kind].mimes.join(', ')}).`);
  }
  if (size === null) warnings.push('File size unknown; size limit could not be checked.');
  else if (size <= 0) errors.push('File size must be greater than zero.');
  else if (kind && size > MEDIA_LIMITS[kind].maxBytes) {
    errors.push(`${kind} file is ${(size / 1048576).toFixed(1)} MB; limit is ${MEDIA_LIMITS[kind].maxBytes / 1048576} MB.`);
  }
  if (kind === 'image' && (numOrNull(a.width) === null || numOrNull(a.height) === null)) {
    warnings.push('Image dimensions unknown; aspect checks could not run.');
  }
  if (kind === 'video' && numOrNull(a.durationSec) === null) {
    warnings.push('Video duration unknown; platform duration checks could not run.');
  }
  return {
    valid: errors.length === 0,
    kind,
    mimeType: mime || null,
    sizeBytes: size,
    sizeMB: size === null ? null : Math.round((size / 1048576) * 100) / 100,
    errors, warnings,
  };
}

export function searchMediaAssets(assets, query) {
  const list = Array.isArray(assets) ? assets : [];
  const q = clean(query).toLowerCase();
  if (!q) return [...list];
  return list.filter((a) => {
    const haystack = [a?.name, a?.altText, a?.caption, ...(Array.isArray(a?.tags) ? a.tags : [])]
      .map((v) => clean(v).toLowerCase()).join(' ');
    return q.split(/\s+/).every((word) => haystack.includes(word));
  });
}

export function filterMediaAssets(assets, filters = {}) {
  const f = isObj(filters) ? filters : {};
  let list = Array.isArray(assets) ? [...assets] : [];
  if (f.query) list = searchMediaAssets(list, f.query);
  if (f.kind) list = list.filter((a) => mediaKindOf(a) === clean(f.kind).toLowerCase());
  if (f.tag) list = list.filter((a) => (Array.isArray(a?.tags) ? a.tags : []).map((t) => clean(t).toLowerCase()).includes(clean(f.tag).toLowerCase()));
  if (numOrNull(f.minSizeBytes) !== null) list = list.filter((a) => (numOrNull(a?.size ?? a?.sizeBytes) ?? -1) >= f.minSizeBytes);
  if (numOrNull(f.maxSizeBytes) !== null) list = list.filter((a) => (numOrNull(a?.size ?? a?.sizeBytes) ?? Infinity) <= f.maxSizeBytes);
  if (f.onlyValid) list = list.filter((a) => validateMediaAsset(a).valid);
  return list;
}

// ---------------------------------------------------------------------------
// 8. Competitor comparison — only from numbers the user supplied.
// ---------------------------------------------------------------------------
const COMPETITOR_METRICS = ['followers', 'postsPerWeek', 'avgLikes', 'avgComments', 'avgShares', 'engagementRate'];

export function compareCompetitors(userRows) {
  const rows = (Array.isArray(userRows) ? userRows : []).filter(isObj);
  const enriched = rows.map((row) => {
    const metrics = {};
    for (const metric of COMPETITOR_METRICS) {
      let value = numOrNull(row[metric]);
      // Engagement rate may be derived ONLY from supplied engagement+followers.
      if (metric === 'engagementRate' && value === null) {
        const followers = numOrNull(row.followers);
        const parts = ['avgLikes', 'avgComments', 'avgShares'].map((k) => numOrNull(row[k]));
        if (followers && followers > 0 && parts.some((p) => p !== null)) {
          value = Math.round(((parts.reduce((sum, p) => sum + (p ?? 0), 0)) / followers) * 10000) / 100;
          metrics[metric] = { value, status: 'computed-from-supplied', unit: '%' };
          continue;
        }
      }
      metrics[metric] = value === null
        ? { value: null, status: 'unavailable' }
        : { value, status: 'supplied', ...(metric === 'engagementRate' ? { unit: '%' } : {}) };
    }
    return {
      name: clean(row.name) || 'Unnamed',
      platform: canonicalPlatformId(row.platform),
      isSelf: Boolean(row.isSelf),
      metrics,
    };
  });

  const totalFollowers = enriched.reduce((sum, r) => sum + (r.metrics.followers.value ?? 0), 0);
  const anyFollowers = enriched.some((r) => r.metrics.followers.value !== null);
  for (const row of enriched) {
    row.followerShare = anyFollowers && totalFollowers > 0 && row.metrics.followers.value !== null
      ? { value: Math.round((row.metrics.followers.value / totalFollowers) * 10000) / 100, status: 'computed-from-supplied', unit: '%' }
      : { value: null, status: 'unavailable' };
  }

  const averages = {};
  const leaderByMetric = {};
  for (const metric of COMPETITOR_METRICS) {
    const present = enriched.filter((r) => r.metrics[metric].value !== null);
    averages[metric] = present.length
      ? { value: Math.round((present.reduce((s, r) => s + r.metrics[metric].value, 0) / present.length) * 100) / 100, status: 'computed-from-supplied', basedOn: present.length }
      : { value: null, status: 'unavailable', basedOn: 0 };
    leaderByMetric[metric] = present.length
      ? present.reduce((best, r) => (r.metrics[metric].value > best.metrics[metric].value ? r : best)).name
      : null;
  }

  const self = enriched.find((r) => r.isSelf) || null;
  const gapsVsLeader = self ? Object.fromEntries(COMPETITOR_METRICS.map((metric) => {
    const present = enriched.filter((r) => r.metrics[metric].value !== null);
    if (!present.length || self.metrics[metric].value === null) return [metric, { value: null, status: 'unavailable' }];
    const leader = Math.max(...present.map((r) => r.metrics[metric].value));
    return [metric, { value: Math.round((leader - self.metrics[metric].value) * 100) / 100, status: 'computed-from-supplied', leader: leaderByMetric[metric] }];
  })) : null;

  return {
    rows: enriched,
    averages,
    leaderByMetric,
    gapsVsLeader,
    suppliedRows: enriched.length,
    note: 'Computed only from numbers you supplied. Missing numbers are shown as unavailable, never estimated.',
  };
}

// ---------------------------------------------------------------------------
// 9. Analytics — actual / estimated / unavailable, never mixed silently.
// ---------------------------------------------------------------------------
const ANALYTICS_METRICS = ['impressions', 'reach', 'likes', 'comments', 'shares', 'saves', 'clicks', 'followersGained'];
const ENGAGEMENT_PARTS = ['likes', 'comments', 'shares', 'saves'];

function rowStatus(row) {
  const s = clean(row?.source ?? row?.status ?? row?.dataStatus).toLowerCase();
  if (s === 'estimated' || s === 'estimate') return 'estimated';
  if (s === 'unavailable' || s === 'missing') return 'unavailable';
  return 'actual';
}
function isoWeekKey(date) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

function sumMetrics(rows) {
  const totals = {};
  const unavailable = {};
  for (const metric of ANALYTICS_METRICS) {
    const present = rows.map((r) => numOrNull(r[metric])).filter((v) => v !== null);
    totals[metric] = present.length
      ? { value: present.reduce((a, b) => a + b, 0), status: 'actual', basedOn: present.length }
      : { value: null, status: 'unavailable', basedOn: 0 };
    unavailable[metric] = rows.length - present.length;
  }
  const engagementParts = ENGAGEMENT_PARTS
    .map((m) => totals[m]).filter((t) => t.value !== null);
  const engagement = engagementParts.length
    ? { value: engagementParts.reduce((s, t) => s + t.value, 0), status: 'actual', basedOn: engagementParts.length }
    : { value: null, status: 'unavailable', basedOn: 0 };
  const impressions = totals.impressions.value;
  const engagementRate = engagement.value !== null && impressions
    ? { value: Math.round((engagement.value / impressions) * 10000) / 100, status: 'actual', unit: '%' }
    : { value: null, status: 'unavailable', unit: '%' };
  const clicks = totals.clicks.value;
  const clickThroughRate = clicks !== null && impressions
    ? { value: Math.round((clicks / impressions) * 10000) / 100, status: 'actual', unit: '%' }
    : { value: null, status: 'unavailable', unit: '%' };
  return { totals, unavailable, engagement, engagementRate, clickThroughRate };
}

/**
 * Aggregate analytics rows. Each row: {platform, date, impressions, reach,
 * likes, comments, shares, saves, clicks, followersGained,
 * source:'actual'|'estimated'|'unavailable'}.
 * Totals come ONLY from actual rows; estimated rows are summed separately
 * and clearly tagged; missing metrics are unavailable, not zero.
 */
export function aggregateAnalytics(rowsInput) {
  const rows = (Array.isArray(rowsInput) ? rowsInput : []).filter(isObj);
  const actual = rows.filter((r) => rowStatus(r) === 'actual');
  const estimated = rows.filter((r) => rowStatus(r) === 'estimated');
  const unavailableRows = rows.filter((r) => rowStatus(r) === 'unavailable');

  const main = sumMetrics(actual);
  const estimatedSums = sumMetrics(estimated);
  const estimatedTotals = {};
  for (const metric of ANALYTICS_METRICS) {
    const t = estimatedSums.totals[metric];
    estimatedTotals[metric] = t.value === null
      ? { value: null, status: 'unavailable', basedOn: 0 }
      : { value: t.value, status: 'estimated', basedOn: t.basedOn };
  }

  const byPlatform = {};
  for (const id of PLATFORM_IDS) {
    const platformRows = actual.filter((r) => canonicalPlatformId(r.platform) === id);
    if (!platformRows.length) continue;
    const sums = sumMetrics(platformRows);
    byPlatform[id] = {
      platform: id, rows: platformRows.length,
      totals: sums.totals, engagement: sums.engagement,
      engagementRate: sums.engagementRate, clickThroughRate: sums.clickThroughRate,
    };
  }
  const ranking = Object.values(byPlatform)
    .map((p) => ({
      platform: p.platform,
      engagement: p.engagement.value,
      impressions: p.totals.impressions.value,
      engagementRate: p.engagementRate.value,
      status: p.engagement.value === null ? 'unavailable' : 'actual',
    }))
    .sort((a, b) => (b.engagement ?? -1) - (a.engagement ?? -1));

  const rollup = (keyFn) => {
    const buckets = {};
    for (const row of actual) {
      const date = new Date(row.date);
      if (Number.isNaN(date.getTime())) continue;
      const key = keyFn(date);
      (buckets[key] ||= []).push(row);
    }
    return Object.keys(buckets).sort().map((key) => {
      const sums = sumMetrics(buckets[key]);
      return {
        period: key, rows: buckets[key].length, status: 'actual',
        totals: sums.totals, engagement: sums.engagement, engagementRate: sums.engagementRate,
      };
    });
  };

  return {
    totals: main.totals,
    engagement: main.engagement,
    engagementRate: main.engagementRate,
    clickThroughRate: main.clickThroughRate,
    estimatedTotals,
    unavailable: main.unavailable,
    byPlatform,
    ranking,
    weekly: rollup(isoWeekKey),
    monthly: rollup((d) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`),
    dataQuality: {
      totalRows: rows.length,
      actualRows: actual.length,
      estimatedRows: estimated.length,
      unavailableRows: unavailableRows.length,
    },
    note: 'Totals use actual rows only. Estimated rows are reported separately; missing metrics are unavailable, not zero.',
  };
}

/**
 * Recommendations derived ONLY from actual data, comparing the account with
 * itself (no invented benchmarks). Returns insufficient-data otherwise.
 * Accepts raw rows or an aggregateAnalytics() result.
 */
export function buildRecommendations(input) {
  const agg = Array.isArray(input) ? aggregateAnalytics(input) : (isObj(input) ? input : null);
  if (!agg || !agg.dataQuality || agg.dataQuality.actualRows < 3
      || !agg.totals || agg.totals.impressions?.value === null
      || agg.engagement?.value === null) {
    return {
      status: 'insufficient-data',
      recommendations: [],
      reason: 'Not enough actual analytics yet (need at least 3 actual rows with impressions and engagement). Recommendations are not guessed from estimated or missing data.',
    };
  }
  const recommendations = [];
  const ranked = (agg.ranking || []).filter((r) => r.engagement !== null);
  if (ranked.length >= 2 && ranked[0].engagement > 0) {
    recommendations.push({
      title: `Focus first on ${PLATFORMS[ranked[0].platform]?.name || ranked[0].platform}`,
      detail: `It produced the most actual engagement (${ranked[0].engagement}) of your platforms in this data. Keep its cadence before expanding elsewhere.`,
      basedOn: 'actual', priority: 'high',
    });
    const weakest = ranked[ranked.length - 1];
    if (weakest.platform !== ranked[0].platform) {
      recommendations.push({
        title: `Review ${PLATFORMS[weakest.platform]?.name || weakest.platform} content`,
        detail: `It produced the least actual engagement (${weakest.engagement}) in this data. Try the format that works on your strongest platform, or post less often there.`,
        basedOn: 'actual', priority: 'medium',
      });
    }
  }
  const saves = agg.totals.saves?.value;
  const likes = agg.totals.likes?.value;
  if (saves !== null && saves !== undefined && likes && saves > likes * 0.25) {
    recommendations.push({
      title: 'Make more save-worthy educational content',
      detail: `Actual saves (${saves}) are high relative to likes (${likes}) in your own data, which suggests reference-style posts are valued.`,
      basedOn: 'actual', priority: 'medium',
    });
  }
  const ctr = agg.clickThroughRate?.value;
  const er = agg.engagementRate?.value;
  if (ctr !== null && ctr !== undefined && er !== null && er !== undefined && ctr < er / 4) {
    recommendations.push({
      title: 'Strengthen the call to action',
      detail: `Your actual click-through rate (${ctr}%) is well below your engagement rate (${er}%). A clearer single next step in each post may help.`,
      basedOn: 'actual', priority: 'medium',
    });
  }
  if (!recommendations.length) {
    recommendations.push({
      title: 'Keep the current cadence and re-check',
      detail: 'Your actual data does not yet show a clear winner or problem area. Collect more actual rows before changing strategy.',
      basedOn: 'actual', priority: 'low',
    });
  }
  return { status: 'ok', recommendations, basedOn: 'actual' };
}

// ---------------------------------------------------------------------------
// 10. Comment reply suggestions + spam heuristic (labelled as heuristic).
// ---------------------------------------------------------------------------
const SPAM_PATTERNS = [
  { re: /https?:\/\/|www\.|bit\.ly|t\.me\//i, reason: 'contains a link', weight: 2 },
  { re: /\b(free money|earn \$\d|make money fast|crypto|bitcoin investment|guaranteed income|work from home.*\$\d)/i, reason: 'money-making pitch', weight: 3 },
  { re: /\b(whatsapp|telegram)\b.*\+?\d[\d\s-]{6,}/i, reason: 'pushes contact on another app with a number', weight: 3 },
  { re: /(.)\1{7,}/, reason: 'repeated characters', weight: 1 },
  { re: /(@\w+\s*){4,}/, reason: 'many mentions', weight: 2 },
  { re: /\b(click here|buy now|limited offer|act now|dm me)\b/i, reason: 'sales pressure language', weight: 1 },
];

/** Heuristic spam check — a signal for review, never proof on its own. */
export function detectSpam(comment) {
  const text = clean(isObj(comment) ? (comment.text ?? comment.body) : comment);
  const reasons = [];
  let score = 0;
  for (const { re, reason, weight } of SPAM_PATTERNS) {
    if (re.test(text)) { reasons.push(reason); score += weight; }
  }
  const letters = text.replace(/[^A-Za-z]/g, '');
  if (letters.length >= 20 && letters.replace(/[^A-Z]/g, '').length / letters.length > 0.8) {
    reasons.push('mostly capital letters'); score += 1;
  }
  return {
    isSpam: score >= 3,
    likelySpam: score >= 3,
    score,
    reasons,
    label: 'heuristic',
    note: 'Heuristic signal only — review before hiding or reporting; it is not proof.',
  };
}
export const spamHeuristic = detectSpam;

const REPLY_TEMPLATES = {
  en: {
    thanks: 'Thank you for your kind words — we really appreciate your support!',
    question: 'Great question! Please send us a message with a little more detail and we will reply properly.',
    complaint: 'We are sorry about this experience. Please message us the details so we can look into it and make it right.',
    price: 'Thank you for asking. Please message us and we will share the current price and options clearly.',
    generic: 'Thank you for commenting! We appreciate you being part of our community.',
    spam: 'This comment looks like spam (heuristic check). Recommended: hide or report it rather than replying.',
  },
  ur: {
    thanks: 'آپ کے محبت بھرے الفاظ کا شکریہ — ہم آپ کی حمایت کی قدر کرتے ہیں!',
    question: 'بہت اچھا سوال! براہ کرم تھوڑی مزید تفصیل کے ساتھ ہمیں پیغام بھیجیں، ہم مکمل جواب دیں گے۔',
    complaint: 'اس تجربے پر ہمیں افسوس ہے۔ براہ کرم تفصیلات پیغام میں بھیجیں تاکہ ہم جانچ کر اسے درست کر سکیں۔',
    price: 'پوچھنے کا شکریہ۔ براہ کرم ہمیں پیغام بھیجیں، ہم موجودہ قیمت اور اختیارات واضح طور پر بتا دیں گے۔',
    generic: 'تبصرے کا شکریہ! ہماری کمیونٹی کا حصہ بننے پر ہم آپ کے شکر گزار ہیں۔',
    spam: 'یہ تبصرہ سپیم لگتا ہے (ہیورسٹک جانچ)۔ بہتر ہے جواب دینے کے بجائے اسے چھپائیں یا رپورٹ کریں۔',
  },
  'roman-ur': {
    thanks: 'Aap ke mohabbat bharay alfaaz ka shukriya — hum aap ki himayat ki qadar karte hain!',
    question: 'Bohat acha sawal! Barah-e-karam thodi mazeed tafseel ke saath humein message bhejen, hum mukammal jawab denge.',
    complaint: 'Is tajurbe par humein afsos hai. Barah-e-karam tafseelaat message mein bhejen taake hum jaanch kar isay durust kar saken.',
    price: 'Poochne ka shukriya. Barah-e-karam humein message bhejen, hum maujooda qeemat aur options wazeh tor par bata denge.',
    generic: 'Comment ka shukriya! Hamari community ka hissa banne par hum aap ke shukar-guzaar hain.',
    spam: 'Ye comment spam lagta hai (heuristic jaanch). Behtar hai jawab dene ke bajaye isay hide ya report karen.',
  },
};

export function replySuggestions(comment, options = {}) {
  const o = isObj(options) ? options : {};
  const language = canonicalLanguage(o.language);
  const tone = canonicalTone(o.tone);
  const text = clean(isObj(comment) ? (comment.text ?? comment.body) : comment);
  const spam = detectSpam(text);
  const t = REPLY_TEMPLATES[language];
  let category = 'generic';
  if (/thank|great|awesome|love|excellent|shukriya|شکریہ|بہترین/i.test(text)) category = 'thanks';
  else if (/price|cost|how much|qeemat|قیمت|کتنے/i.test(text)) category = 'price';
  else if (/bad|worst|complaint|refund|broken|not working|خراب|شکایت/i.test(text)) category = 'complaint';
  else if (/\?|how|when|where|kya|kaise|کیا|کیسے/i.test(text)) category = 'question';

  const suggestions = spam.isSpam
    ? [t.spam]
    : [...new Set([t[category], t.generic, t.question])].slice(0, 3);
  return { suggestions, category: spam.isSpam ? 'spam' : category, tone, language, spam };
}

// ---------------------------------------------------------------------------
// 11. Publishing jobs — queue state machine, idempotency, retry, errors.
//     queued -> publishing -> published | failed | dead-letter |
//     uncertain-reconcile ; failed -> queued (retry) ; uncertain ->
//     published | queued | dead-letter. `published` REQUIRES an external
//     post id, so a job can never claim success without provider proof.
// ---------------------------------------------------------------------------
export const PUBLISH_STATES = Object.freeze(['queued', 'publishing', 'published', 'failed', 'dead-letter', 'uncertain-reconcile']);
const PUBLISH_TRANSITIONS = Object.freeze({
  queued: Object.freeze({ publishing: 'start' }),
  publishing: Object.freeze({ published: 'publish', failed: 'fail', 'dead-letter': 'dead-letter', 'uncertain-reconcile': 'uncertain' }),
  failed: Object.freeze({ queued: 'retry', 'dead-letter': 'dead-letter' }),
  'uncertain-reconcile': Object.freeze({ published: 'reconcile-published', queued: 'reconcile-requeue', 'dead-letter': 'dead-letter' }),
  published: Object.freeze({}),
  'dead-letter': Object.freeze({}),
});
const PUBLISH_ACTIONS = Object.freeze({
  start: 'publishing', publish: 'published', fail: 'failed', retry: 'queued',
  'dead-letter': 'dead-letter', uncertain: 'uncertain-reconcile',
  'reconcile-published': 'published', 'reconcile-requeue': 'queued',
});

export function makeIdempotencyKey(parts) {
  const list = Array.isArray(parts) ? parts : [parts];
  return `idem-${hashString(list.map((p) => clean(p)).join('|'))}-${hashString(list.map((p) => str(p)).join('::'))}`;
}

export function createPublishJob(input = {}) {
  const o = isObj(input) ? input : {};
  const platformId = canonicalPlatformId(o.platform);
  if (!platformId) throw new Error(`Unknown platform for publish job: ${str(o.platform)}`);
  const content = str(o.content ?? o.composed ?? o.text);
  if (!clean(content) && !(Array.isArray(o.mediaIds) && o.mediaIds.length)) {
    throw new Error('Publish job needs content or media.');
  }
  const scheduledAt = clean(o.scheduledAt) || null;
  return {
    id: makeId('job', o.id),
    platform: platformId,
    accountId: clean(o.accountId) || null,
    campaignId: clean(o.campaignId) || null,
    content,
    mediaIds: Array.isArray(o.mediaIds) ? o.mediaIds.map(str) : [],
    scheduledAt,
    status: 'queued',
    attempts: 0,
    maxAttempts: clamp(Math.round(numOrNull(o.maxAttempts) ?? 3), 1, 10),
    idempotencyKey: clean(o.idempotencyKey) || makeIdempotencyKey([platformId, o.accountId, content, scheduledAt]),
    externalPostId: null,
    lastError: null,
    nextRetryAt: null,
    createdAt: nowIso(o.now),
    audit: [{ action: 'create', from: null, to: 'queued', actor: clean(o.actor) || 'system', at: nowIso(o.now) }],
  };
}

export function retryBackoffMs(attempt, options = {}) {
  const o = isObj(options) ? options : {};
  const baseMs = numOrNull(o.baseMs) ?? 30000;
  const maxMs = numOrNull(o.maxMs) ?? 3600000;
  const n = clamp(Math.round(numOrNull(attempt) ?? 1), 1, 20);
  const exponential = baseMs * (2 ** (n - 1));
  // Deterministic jitter (seeded) so tests and retries are reproducible.
  const jitter = o.jitter === false ? 0
    : Math.floor((parseInt(hashString(`${o.jitterSeed ?? 'jevexa'}:${n}`), 16) % 1000) / 1000 * baseMs * 0.25);
  return Math.min(maxMs, exponential + jitter);
}
export const computeRetryBackoff = retryBackoffMs;

export function classifyPublishError(error) {
  const e = isObj(error) ? error : { message: str(error) };
  const status = numOrNull(e.status ?? e.statusCode ?? e.code);
  const message = clean(e.message ?? e.error) || 'Unknown publishing error';
  const hay = `${status ?? ''} ${message}`.toLowerCase();
  let category = 'unknown';
  let retryable = false;
  if (status === 401 || status === 403 || /unauthor|invalid token|expired token|permission|oauth/.test(hay)) {
    category = 'auth'; retryable = false;
  } else if (status === 429 || /rate limit|too many requests|quota/.test(hay)) {
    category = 'rate-limit'; retryable = true;
  } else if (status === 400 || status === 422 || /validation|invalid (content|media|parameter)|too long/.test(hay)) {
    category = 'validation'; retryable = false;
  } else if (/timeout|timed out|network|econn|fetch failed|dns/.test(hay)) {
    category = 'network'; retryable = true;
  } else if (status !== null && status >= 500) {
    category = 'provider'; retryable = true;
  }
  return {
    category, retryable, status, message,
    guidance: category === 'auth'
      ? 'Reconnect the account / refresh credentials; retrying with the same token will not help.'
      : retryable
        ? 'Safe to retry with backoff; keep the same idempotency key.'
        : 'Fix the content or request before trying again.',
  };
}

export function transitionPublishJob(job, actionOrTarget, options = {}) {
  const o = isObj(options) ? options : {};
  if (!isObj(job)) throw new Error('transitionPublishJob requires a job object');
  const from = PUBLISH_STATES.includes(job.status) ? job.status : 'queued';
  const key = clean(actionOrTarget).toLowerCase();
  let to = PUBLISH_ACTIONS[key] || (PUBLISH_STATES.includes(key) ? key : null);
  const allowed = PUBLISH_TRANSITIONS[from] || {};
  if (!to || !allowed[to]) {
    const err = new Error(`Invalid publish transition: ${from} -> ${to || key || '(none)'}. Allowed from ${from}: ${Object.keys(allowed).join(', ') || 'none'}.`);
    err.code = 'INVALID_TRANSITION';
    throw err;
  }
  const attempts = (numOrNull(job.attempts) ?? 0) + (to === 'publishing' ? 1 : 0);
  const maxAttempts = clamp(Math.round(numOrNull(job.maxAttempts) ?? 3), 1, 10);
  const next = { ...job, attempts, maxAttempts };

  if (to === 'published') {
    const externalPostId = clean(o.externalPostId ?? job.externalPostId);
    if (!externalPostId) {
      const err = new Error('Cannot mark published without an external post ID from the provider.');
      err.code = 'EXTERNAL_ID_REQUIRED';
      throw err;
    }
    next.externalPostId = externalPostId;
    next.publishedAt = nowIso(o.now);
    next.nextRetryAt = null;
    next.lastError = null;
  }
  if (to === 'failed') {
    next.lastError = classifyPublishError(o.error ?? 'Publishing failed');
    // Exhausted attempts go straight to dead-letter instead of looping.
    if (attempts >= maxAttempts) to = 'dead-letter';
    else next.nextRetryAt = new Date(Date.parse(nowIso(o.now)) + retryBackoffMs(attempts, o)).toISOString();
  }
  if (to === 'queued') next.nextRetryAt = null;
  if (to === 'uncertain-reconcile') {
    next.lastError = o.error ? classifyPublishError(o.error) : job.lastError ?? null;
    next.reconcileNote = 'Provider outcome unknown. Check the platform for this idempotency key / content before re-posting, to avoid duplicates.';
  }
  next.status = to;
  next.audit = [...(Array.isArray(job.audit) ? job.audit : []), {
    action: allowed[to] || key, from, to,
    actor: clean(o.actor) || 'system',
    note: clean(o.note),
    at: nowIso(o.now),
  }];
  return next;
}

/** Remove duplicate jobs by idempotency key (first occurrence wins). */
export function dedupePublishJobs(jobs) {
  const seen = new Set();
  const unique = [];
  for (const job of Array.isArray(jobs) ? jobs : []) {
    const key = clean(job?.idempotencyKey) || clean(job?.id);
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    unique.push(job);
  }
  return unique;
}
export function findDuplicatePublishJobs(jobs) {
  const counts = new Map();
  for (const job of Array.isArray(jobs) ? jobs : []) {
    const key = clean(job?.idempotencyKey);
    if (key) counts.set(key, (counts.get(key) || 0) + 1);
  }
  return [...counts.entries()].filter(([, n]) => n > 1).map(([idempotencyKey, count]) => ({ idempotencyKey, count }));
}

// ---------------------------------------------------------------------------
// 12. Providers — OAuth registry. Live publishing is BLOCKED for every
//     provider until app review, credentials and a connected account are
//     genuinely in place. X additionally needs a paid API tier and is
//     disabled. This module never holds client secrets or tokens.
// ---------------------------------------------------------------------------
function provider(id, name, platforms, authUrl, scopes, reviewGate, extra = {}) {
  return Object.freeze({
    id, name,
    platforms: Object.freeze(platforms),
    authUrl,
    scopes: Object.freeze(scopes),
    scopeSeparator: extra.scopeSeparator || ' ',
    reviewGate: Object.freeze({ required: true, ...reviewGate }),
    liveStatus: 'blocked',
    liveBlockedReason: extra.liveBlockedReason
      || 'Live publishing is blocked until provider app review, credentials and account connection are completed and verified.',
    disabled: Boolean(extra.disabled),
    paidRequired: Boolean(extra.paidRequired),
    ...(extra.notes ? { notes: extra.notes } : {}),
  });
}

export const PROVIDERS = Object.freeze({
  meta: provider('meta', 'Meta (Facebook + Instagram)', ['facebook', 'instagram'],
    'https://www.facebook.com/dialog/oauth',
    ['pages_manage_posts', 'pages_read_engagement', 'instagram_basic', 'instagram_content_publish'],
    { name: 'Meta App Review', description: 'Publishing permissions require Meta App Review and business verification.' },
    { scopeSeparator: ',' }),
  tiktok: provider('tiktok', 'TikTok', ['tiktok'],
    'https://www.tiktok.com/v2/auth/authorize/',
    ['user.info.basic', 'video.upload', 'video.publish'],
    { name: 'TikTok app audit', description: 'Direct posting requires TikTok app review/audit; unaudited apps are restricted.' },
    { scopeSeparator: ',' }),
  linkedin: provider('linkedin', 'LinkedIn', ['linkedin'],
    'https://www.linkedin.com/oauth/v2/authorization',
    ['openid', 'profile', 'w_member_social'],
    { name: 'LinkedIn partner approval', description: 'Organisation posting (w_organization_social) requires LinkedIn partner approval.' }),
  youtube: provider('youtube', 'YouTube (Google)', ['youtube'],
    'https://accounts.google.com/o/oauth2/v2/auth',
    ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly'],
    { name: 'Google OAuth verification + YouTube API audit', description: 'Upload scope requires Google OAuth verification and a YouTube API compliance audit.' }),
  x: provider('x', 'X', ['x'],
    'https://twitter.com/i/oauth2/authorize',
    ['tweet.read', 'tweet.write', 'users.read', 'offline.access'],
    { name: 'Paid X API tier', description: 'Posting requires a paid X API tier; free tier does not allow posting at scale.' },
    {
      disabled: true, paidRequired: true,
      liveBlockedReason: 'X publishing is disabled: it requires a paid X API tier, which is not purchased.',
      notes: 'OAuth 2.0 with PKCE (code_challenge) is required by X.',
    }),
  threads: provider('threads', 'Threads (Meta)', ['threads'],
    'https://threads.net/oauth/authorize',
    ['threads_basic', 'threads_content_publish'],
    { name: 'Meta App Review (Threads)', description: 'Threads publishing requires Meta app review for the Threads use case.' },
    { scopeSeparator: ',' }),
  pinterest: provider('pinterest', 'Pinterest', ['pinterest'],
    'https://www.pinterest.com/oauth/',
    ['boards:read', 'pins:read', 'pins:write'],
    { name: 'Pinterest app review', description: 'Write access requires Pinterest app review / trial-to-standard upgrade.' },
    { scopeSeparator: ',' }),
});
export const PROVIDER_IDS = Object.freeze(Object.keys(PROVIDERS));

/**
 * Build an OAuth authorize URL. `state` (CSRF token) is REQUIRED, as are
 * clientId and redirectUri. No client secret is ever accepted or embedded.
 */
export function buildAuthorizeUrl(providerId, options = {}) {
  const o = isObj(options) ? options : {};
  const p = PROVIDERS[clean(providerId).toLowerCase()];
  if (!p) throw new Error(`Unknown provider: ${str(providerId)}`);
  const state = clean(o.state);
  if (!state) {
    const err = new Error('buildAuthorizeUrl requires a non-empty state value (CSRF protection).');
    err.code = 'STATE_REQUIRED';
    throw err;
  }
  const clientId = clean(o.clientId);
  const redirectUri = clean(o.redirectUri);
  if (!clientId) throw new Error('buildAuthorizeUrl requires clientId.');
  if (!redirectUri) throw new Error('buildAuthorizeUrl requires redirectUri.');
  const scopes = Array.isArray(o.scopes) && o.scopes.length ? o.scopes.map(clean).filter(Boolean) : [...p.scopes];
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: scopes.join(p.scopeSeparator),
    state,
  });
  if (p.id === 'youtube') { params.set('access_type', 'offline'); params.set('prompt', 'consent'); }
  if (clean(o.codeChallenge)) {
    params.set('code_challenge', clean(o.codeChallenge));
    params.set('code_challenge_method', clean(o.codeChallengeMethod) || 'S256');
  }
  return `${p.authUrl}?${params.toString()}`;
}

export function getTokenExpiryStatus(token, options = {}) {
  const o = isObj(options) ? options : {};
  const raw = isObj(token) ? (token.expiresAt ?? token.expiry ?? token.expires_at) : token;
  const expiryMs = typeof raw === 'number' ? raw : Date.parse(str(raw));
  if (!raw || Number.isNaN(expiryMs)) {
    return { status: 'unknown', expiresAt: null, msRemaining: null, expired: null };
  }
  const nowMs = Date.parse(nowIso(o.now));
  const msRemaining = expiryMs - nowMs;
  const refreshWindowMs = numOrNull(o.refreshWindowMs) ?? 5 * 60 * 1000;
  return {
    status: msRemaining <= 0 ? 'expired' : msRemaining <= refreshWindowMs ? 'expiring-soon' : 'valid',
    expiresAt: new Date(expiryMs).toISOString(),
    msRemaining,
    expired: msRemaining <= 0,
  };
}
export const tokenExpiryStatus = getTokenExpiryStatus;
export function isTokenExpired(token, options = {}) {
  return getTokenExpiryStatus(token, options).expired === true;
}

// ---------------------------------------------------------------------------
// 13. Reports — CSV (formula-injection guarded) and JSON.
// ---------------------------------------------------------------------------
function csvCell(value) {
  let s = value === null || value === undefined ? '' : str(value);
  // Spreadsheet formula injection guard: neutralise leading = + - @ tab CR.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\n\r]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

/**
 * Convert report rows to CSV. Accepts an array of objects, {rows, headers},
 * or {headers, rows: array-of-arrays}.
 */
export function reportToCsv(report) {
  let headers = null;
  let rows = [];
  if (Array.isArray(report)) {
    rows = report;
  } else if (isObj(report)) {
    headers = Array.isArray(report.headers) ? report.headers.map(str) : null;
    rows = Array.isArray(report.rows) ? report.rows : [];
  }
  if (!headers) {
    headers = [];
    for (const row of rows) {
      if (isObj(row)) for (const key of Object.keys(row)) if (!headers.includes(key)) headers.push(key);
    }
  }
  const lines = [headers.map(csvCell).join(',')];
  for (const row of rows) {
    if (Array.isArray(row)) lines.push(headers.map((_, i) => csvCell(row[i])).join(','));
    else if (isObj(row)) lines.push(headers.map((h) => csvCell(isObj(row[h]) ? (row[h].value ?? '') : row[h])).join(','));
  }
  return lines.join('\n');
}

export function reportToJson(report) {
  return JSON.stringify(report ?? null, (key, value) => (typeof value === 'bigint' ? value.toString() : value), 2);
}

// ---------------------------------------------------------------------------
// 14. Studio state — versioned serialisation. Secret-looking keys are
//     stripped on the way out so tokens can never ride along in state.
// ---------------------------------------------------------------------------
const SECRET_KEY_RE = /(token|secret|password|passwd|api[_-]?key|client[_-]?secret|refresh|access[_-]?key|private[_-]?key)/i;
function stripSecrets(value) {
  if (Array.isArray(value)) return value.map(stripSecrets);
  if (isObj(value)) {
    const out = {};
    for (const [key, v] of Object.entries(value)) {
      if (SECRET_KEY_RE.test(key)) continue;
      out[key] = stripSecrets(v);
    }
    return out;
  }
  return value;
}

export function createEmptyStudioState() {
  return {
    brandKit: normalizeBrandKit({}),
    campaigns: [],
    posts: [],
    media: [],
    designs: [],
    analyticsRows: [],
    publishJobs: [],
    connectedAccounts: [],
  };
}

export function serializeStudioState(state, options = {}) {
  const o = isObj(options) ? options : {};
  return JSON.stringify({
    schemaVersion: STUDIO_STATE_SCHEMA_VERSION,
    savedAt: nowIso(o.now),
    data: stripSecrets(isObj(state) ? state : {}),
  });
}

/**
 * Parse serialised state. Accepts the versioned envelope or a legacy bare
 * object (treated as schema v0 and migrated). Throws on invalid JSON or a
 * newer unsupported schema. Returns {schemaVersion, data, migratedFrom}.
 */
export function parseStudioState(input) {
  let parsed = input;
  if (typeof input === 'string') {
    try { parsed = JSON.parse(input); } catch {
      const err = new Error('Studio state is not valid JSON.');
      err.code = 'INVALID_STATE';
      throw err;
    }
  }
  if (!isObj(parsed)) {
    const err = new Error('Studio state must be an object.');
    err.code = 'INVALID_STATE';
    throw err;
  }
  if (numOrNull(parsed.schemaVersion) === null) {
    // Legacy v0: bare state object.
    return { schemaVersion: STUDIO_STATE_SCHEMA_VERSION, data: stripSecrets(parsed), migratedFrom: 0 };
  }
  if (parsed.schemaVersion > STUDIO_STATE_SCHEMA_VERSION) {
    const err = new Error(`Studio state schema v${parsed.schemaVersion} is newer than supported v${STUDIO_STATE_SCHEMA_VERSION}.`);
    err.code = 'UNSUPPORTED_SCHEMA';
    throw err;
  }
  return {
    schemaVersion: parsed.schemaVersion,
    data: stripSecrets(isObj(parsed.data) ? parsed.data : {}),
    migratedFrom: parsed.schemaVersion < STUDIO_STATE_SCHEMA_VERSION ? parsed.schemaVersion : null,
  };
}
