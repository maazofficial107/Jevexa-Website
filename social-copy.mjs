const BANNED_META_HASHTAGS = new Set([
    'price', 'prices', 'pricing', 'preserve', 'preserving', 'preserved', 'exact', 'exactly',
    'write', 'writing', 'draft', 'drafting', 'create', 'creating', 'compose', 'composing',
    'generate', 'generating', 'post', 'posts', 'posting', 'caption', 'captions', 'announcement',
    'announce', 'announcing', 'include', 'including', 'mention', 'mentioning', 'details', 'detail',
    'fact', 'facts', 'factual', 'invent', 'invented', 'inventing', 'fake', 'fabricate', 'fabricating',
    'rule', 'rules', 'instruction', 'instructions', 'prompt', 'prompts', 'tone', 'goal', 'goals',
    'hashtag', 'hashtags', 'avoid', 'never', 'without', 'keep', 'keeping', 'maintain', 'maintaining',
    'short', 'concise', 'brief', 'engaging', 'social', 'media', 'instagram', 'linkedin', 'facebook',
    'twitter', 'threads', 'please', 'note', 'notes', 'copy', 'text', 'audience', 'cta', 'hook', 'hooks',
    'not', 'do', 'dont', "don't", 'no', 'say', 'says', 'add', 'adding', 'use', 'using', 'emoji', 'emojis'
]);

// Instruction words are never valid hashtags, even when the user typed them
// explicitly (e.g. "#Not" from "do not mention ..."). Topic tags the user
// chose deliberately (e.g. "#Price") are not in this set and stay.
const INSTRUCTION_HASHTAGS = new Set([
    'not', 'do', 'dont', "don't", 'no', 'never', 'avoid', 'mention', 'mentioning',
    'include', 'including', 'instruction', 'instructions', 'please', 'say', 'add',
    'use', 'using', 'write', 'keep', 'without', 'hashtag', 'hashtags', 'prompt', 'prompts'
]);


// ---------------------------------------------------------------------------
// Canonical Social platform truth (r150): ONE limit/cap map shared by the
// frontend counter, the local fallback and the server cleaner, so the three
// can never disagree again (Facebook was 2500 in fallbacks, 63206 on switch).
// Facebook's real post limit is 63,206 characters.
export const SOCIAL_PLATFORMS = Object.freeze(['linkedin', 'twitter', 'instagram', 'facebook', 'threads']);
export const SOCIAL_TONES = Object.freeze(['professional', 'casual', 'storytelling', 'bold', 'educational']);
export const SOCIAL_GOALS = Object.freeze(['engagement', 'clicks', 'awareness', 'updates']);
export const SOCIAL_PLATFORM_LIMITS = Object.freeze({
    linkedin: 3000, twitter: 280, instagram: 2200, facebook: 63206, threads: 500
});
export const SOCIAL_HASHTAG_CAPS = Object.freeze({
    linkedin: 5, twitter: 3, instagram: 30, facebook: 10, threads: 5
});
export const SOCIAL_TOPIC_MAX = 2000;
export const SOCIAL_CTA_MAX = 300;
export const SOCIAL_CALENDAR_STORAGE_KEY = 'jevexa_social_calendar_cache';
export const SOCIAL_DRAFT_STORAGE_KEY = 'jevexa_social_draft_cache';

export function canonicalSocialPlatform(raw) {
    const p = String(raw || '').trim().toLowerCase();
    if (p === 'x' || p === 'x/twitter' || p === 'x / twitter') return 'twitter';
    return SOCIAL_PLATFORMS.includes(p) ? p : 'linkedin';
}
export function socialPlatformLimit(platform) {
    return SOCIAL_PLATFORM_LIMITS[canonicalSocialPlatform(platform)];
}
export function socialHashtagCap(platform) {
    return SOCIAL_HASHTAG_CAPS[canonicalSocialPlatform(platform)];
}

/** Grapheme-aware character count; X counts URLs as 23 and emoji as 2. */
export function countSocialChars(text = '', platform = 'linkedin') {
    const plat = canonicalSocialPlatform(platform);
    let s = String(text || '');
    let urlChars = 0;
    if (plat === 'twitter') {
        s = s.replace(/https?:\/\/[^\s]+|www\.[^\s]+/gi, () => { urlChars += 23; return ''; });
    }
    let count = urlChars;
    const segmenter = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
        ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
    const graphemes = segmenter
        ? [...segmenter.segment(s)].map(part => part.segment)
        : [...s];
    for (const g of graphemes) {
        // X weighted counting: emoji / CJK graphemes weigh 2, the rest 1.
        count += (plat === 'twitter' && /[\p{Extended_Pictographic}\u1100-\u11FF\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/u.test(g)) ? 2 : 1;
    }
    return count;
}

export function composedSocialText(body = '', hashtags = []) {
    const tags = (Array.isArray(hashtags) ? hashtags : []).filter(Boolean).join(' ').trim();
    return [String(body || '').trim(), tags].filter(Boolean).join('\n\n');
}

export function capSocialHashtags(hashtags = [], platform = 'linkedin') {
    const cap = socialHashtagCap(platform);
    const seen = new Set();
    const out = [];
    for (const raw of Array.isArray(hashtags) ? hashtags : []) {
        const tag = '#' + String(raw || '').trim().replace(/^#+/, '');
        if (!/^#[\p{L}\p{M}\p{N}_]+$/u.test(tag)) continue;
        const key = tag.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(tag);
        if (out.length >= cap) break;
    }
    return out;
}

/** Preserve BOTH hook shapes: AI objects {text,label} and plain strings. */
export function normalizeSocialHooks(hooks) {
    if (!Array.isArray(hooks)) return [];
    const out = [];
    for (const hook of hooks) {
        if (typeof hook === 'string') {
            const text = hook.trim();
            if (text) out.push({ text, label: '' });
        } else if (hook && typeof hook === 'object') {
            const text = String(hook.text || hook.hook || '').trim();
            if (text) out.push({ text, label: String(hook.label || '').trim().slice(0, 60) });
        }
        if (out.length >= 6) break;
    }
    return out;
}

// Roman Urdu function words must never become hashtags (#Meri #Dukaan #Liye
// was the live bug) and signal the reply language for the local fallback.
const ROMAN_URDU_STOPWORDS = new Set([
    'meri', 'mera', 'mere', 'hamari', 'hamara', 'hamare', 'aapki', 'aapka', 'aapke',
    'tumhari', 'tumhara', 'iski', 'iska', 'uski', 'uska', 'liye', 'kliye', 'ke', 'ki',
    'ka', 'ko', 'se', 'mein', 'me', 'par', 'per', 'aur', 'or', 'hai', 'hain', 'ho',
    'tha', 'thi', 'the', 'hoga', 'hogi', 'kar', 'karo', 'karen', 'karna', 'karke',
    'kya', 'kyun', 'kab', 'kahan', 'kaise', 'kitna', 'kitni', 'bhi', 'nahi', 'nahin',
    'ab', 'abhi', 'kal', 'aaj', 'phir', 'sirf', 'bohat', 'bahut', 'zyada', 'kam',
    'sab', 'har', 'ye', 'yeh', 'woh', 'wo', 'is', 'us', 'jo', 'jab', 'agar', 'magar',
    'lekin', 'toh', 'to', 'na', 'ji', 'bhai', 'wala', 'wali', 'wale', 'raha', 'rahi',
    'rahe', 'gaya', 'gayi', 'diya', 'liya', 'hona', 'chahiye', 'sakta', 'sakti',
    'apni', 'apna', 'apne', 'khud', 'sath', 'saath', 'bina', 'baad', 'pehle', 'phle',
    'andar', 'bahar', 'upar', 'neeche', 'niche', 'samne', 'aage', 'peeche', 'taraf',
    'din', 'raat', 'subah', 'shaam', 'waqt', 'log', 'logon', 'batao', 'bataen',
    'dekho', 'dekhen', 'sunen', 'aao', 'aayen', 'jald', 'jaldi', 'zaroor', 'bilkul'
]);
const ROMAN_URDU_SIGNALS = new Set([
    'meri', 'mera', 'hamari', 'hamara', 'aapki', 'aapka', 'liye', 'hai', 'hain',
    'kya', 'nahi', 'abhi', 'aaj', 'kal', 'bohat', 'bahut', 'chahiye', 'karo',
    'karen', 'batao', 'dekhen', 'aayen', 'zaroor', 'dukaan', 'dukkan', 'bazaar',
    'mubarak', 'shukriya', 'mehrabani', 'khush', 'aamad', 'sale', 'offer'
]);

/** Detect the language frame for the local fallback: urdu | roman_urdu | en. */
export function detectSocialLanguage(topic = '') {
    const text = String(topic || '');
    // Urdu/Arabic script (incl. Urdu-specific letters) wins outright.
    if (/[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/.test(text)) return 'urdu';
    const words = text.toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean);
    const signals = new Set(words.filter(w => ROMAN_URDU_SIGNALS.has(w) || ROMAN_URDU_STOPWORDS.has(w)));
    // Two distinct Roman Urdu function words = Roman Urdu, not English with
    // a stray loanword. ('sale'/'offer' alone never trigger it.)
    const strong = [...signals].filter(w => w !== 'sale' && w !== 'offer');
    return strong.length >= 2 ? 'roman_urdu' : 'en';
}

const NEGATION = String.raw`(?:do\s+not|don't|dont|never|please\s+avoid|avoid)`;
const MENTION_VERB = String.raw`(?:mention|include|say|use|add|write|put|show)`;

function normalizeExcludedTerm(rawTerm) {
    let term = String(rawTerm || '').toLowerCase()
        .replace(/["'“”‘’]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^(?:the\s+(?:word|term|phrase)\s+|any\s+|the\s+|a\s+|an\s+)/, '')
        .replace(/\s+(?:please|at\s+all|anywhere|ever)$/, '')
        .trim();
    // "sale in the post" -> "sale"; keep genuine multi-word phrases intact.
    term = term.split(/\s+(?:in|on|for|with|to)\s+(?:the|this|that|it|your|our)\b/)[0].trim();
    return term;
}

/**
 * Extract negative constraints ("do not mention discount", "don't include
 * sale", "never say X", "avoid emojis", "no hashtags") from a topic so the
 * fallback/provider copy can honour them instead of echoing them.
 */
export function extractNegativeConstraints(rawTopic = '') {
    const text = String(rawTopic || '');
    const terms = [];
    const seen = new Set();
    const filler = new Set(['it', 'that', 'this', 'anything', 'something', 'the', 'a', 'an',
        'keep', 'make', 'add', 'use', 'please', 'facts', 'fact']);
    const addTerm = (rawTerm) => {
        // "discount or sale" / "emojis and hashtags" exclude both sides,
        // unless the second side is a filler clause ("and keep it short").
        const parts = String(rawTerm || '').split(/\s+(?:or|and)\s+/i);
        parts.forEach((part, index) => {
            const term = normalizeExcludedTerm(part);
            if (!term || filler.has(term)) return;
            if (index > 0 && /^(?:keep|make|add|use|please|write|stay)\b/.test(term)) return;
            if (term.split(' ').length > 4) return;
            if (!seen.has(term)) {
                seen.add(term);
                terms.push(term);
            }
        });
    };

    const quoted = new RegExp(
        String.raw`\b${NEGATION}\s+${MENTION_VERB}\s+(?:the\s+(?:word|term|phrase)\s+)?["“']([^"”']{1,40})["”']`,
        'gi'
    );
    for (const match of text.matchAll(quoted)) addTerm(match[1]);

    const unquoted = new RegExp(
        String.raw`\b${NEGATION}\s+${MENTION_VERB}\s+(?:the\s+(?:word|term|phrase)\s+|any\s+|the\s+|a\s+|an\s+)?([a-z][a-z0-9-]*(?:\s+[a-z][a-z0-9-]*){0,2})`,
        'gi'
    );
    for (const match of text.matchAll(unquoted)) addTerm(match[1]);

    // "avoid emojis" / "no hashtags" / "without emojis" style constraints.
    let noHashtags = /\b(?:no|without|avoid|never\s+(?:use|add|include))\s+hashtags?\b/i.test(text)
        || terms.some(t => t === 'hashtag' || t === 'hashtags');
    let noEmojis = /\b(?:no|without|avoid|never\s+(?:use|add|include))\s+emojis?\b/i.test(text)
        || terms.some(t => t === 'emoji' || t === 'emojis');
    if (noHashtags) addTerm('hashtags');
    if (noEmojis) addTerm('emojis');
    noHashtags = noHashtags || terms.some(t => t === 'hashtag' || t === 'hashtags');
    noEmojis = noEmojis || terms.some(t => t === 'emoji' || t === 'emojis');

    return { terms, noHashtags, noEmojis };
}

function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Remove every excluded word/phrase (incl. simple plurals) from copy. */
export function removeExcludedTerms(text = '', terms = []) {
    let out = String(text || '');
    const sorted = [...terms].sort((a, b) => b.length - a.length);
    for (const term of sorted) {
        const variants = new Set([term, `${term}s`, `${term}es`]);
        if (term.endsWith('s')) variants.add(term.slice(0, -1));
        if (term === 'emojis' || term === 'emoji') {
            variants.add('emoji');
            variants.add('emojis');
            out = out.replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, '');
        }
        for (const variant of variants) {
            out = out.replace(new RegExp(`\\b${escapeRegExp(variant)}\\b`, 'gi'), ' ');
        }
    }
    return out
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/\s+([.!?,;:])/g, '$1')
        .replace(/\b(?:a|an|the)\s*([.!?,;:])/gi, '$1')
        .replace(/^[ \t,;:]+|[ \t,;:]+$/gm, '')
        .trim();
}

function tagMatchesExcluded(tag, terms) {
    // Unicode-aware: an Urdu/Arabic hashtag compacts to itself, never to ''
    // (which used to mark every non-ASCII tag as excluded).
    const compact = String(tag || '').replace(/^#/, '').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '');
    if (!compact) return true;
    return terms.some(term => {
        const termCompact = term.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '');
        return termCompact && (compact === termCompact
            || compact === `${termCompact}s`
            || compact.includes(termCompact));
    });
}

export function stripPromptInstructions(rawTopic = '', constraints = null) {
    const excluded = constraints || extractNegativeConstraints(rawTopic);
    let s = String(rawTopic || '').replace(/\r\n?/g, '\n');
    if (!s.trim()) return '';
    // Strip line-anchored instruction headers BEFORE collapsing newlines.
    s = s.replace(/^[ \t]*(?:goal|tone|audience|format|constraints?|instructions?|requirements?|notes?)\s*:\s*.*$/gim, ' ');
    s = s.replace(/\s+/g, ' ').trim();
    if (!s) return '';
    // Inline instruction segments anywhere in the text, e.g.
    // "Shoes for Rs 2,500. Instruction: do not mention discount."
    s = s.replace(/\b(?:instructions?|constraints?|requirements?)\s*:\s*[^.;!?]*(?:[.;!?]|$)/gi, ' ');
    // Negative instruction clauses: "do not mention X", "don't include X",
    // "never say X", "avoid mentioning X", "please avoid X". Stop at a comma
    // so real copy after the clause in the same sentence survives.
    s = s.replace(new RegExp(
        String.raw`\b(?:please\s+)?${NEGATION}\s+(?:${MENTION_VERB}|mentioning|including|saying|using|adding)\b[^.;!?,]*[.;!?]?`,
        'gi'
    ), ' ');
    s = s.replace(/\b(?:no|without)\s+(?:hashtags?|emojis?)(?:\s+please)?\b[.,;!?]?/gi, ' ');
    s = s.replace(/\bplease\b(?=\s*(?:[.!?]|$))/gi, ' ');
    s = s.replace(
        /^(?:please\s+)?(?:help\s+me\s+)?(?:write|create|draft|compose|generate|make|prepare|craft)\s+(?:a|an|some|the)?\s*(?:(?:short|concise|brief|engaging|viral|professional|friendly|bold|luxury|storytelling|social(?:\s+media)?|linkedin|instagram|facebook|twitter|x|threads)\s+){0,5}(?:post|caption|thread|announcement|update|copy)\s*(?:about|for|on|:|-)?\s*/i,
        ''
    );
    s = s.replace(
        /\b(?:please\s+)?(?:preserve|preserving|keep|keeping|maintain|maintaining|include|including|mention|mentioning)\s+(?:the\s+|our\s+|all\s+)?(?:exact\s+)?(?:price|pricing|rate|cost|date|time|schedule|offer|location|city|facts?|details?|numbers?)(?:\s+(?:and|&)\s+(?:price|pricing|rate|cost|date|time|schedule|offer|location|city|facts?|details?|numbers?))*\s*(?:of\s+|as\s+is\s*|:|-)?/gi,
        ' '
    );
    s = s.replace(
        /\b(?:do\s+not|don't|never|without)\s+(?:invent|inventing|fabricat(?:e|ing)|exaggerat(?:e|ing)|mak(?:e|ing)\s+up|add(?:ing)?\s+(?:fake|unverified|extra)|hallucinat(?:e|ing)|dump(?:ing)?|alter(?:ing)?)\b[^.;!?]*[.;!?]?/gi,
        ' '
    );
    s = s.replace(/\b(?:please\s+)?(?:add|include|use|preserve|keep)\s+(?:\d+\s+)?(?:(?:relevant|popular|trending|these|the|following)\s+)*hashtags?\b[: ]*(?:#[\p{L}\p{M}\p{N}_]+[ ,]*)*[.!]?/giu, ' ')
        .replace(/\b(?:keep|make)\s+(?:it|the post)\s+(?:short|simple|concise|professional|friendly|brief)(?:\s+and\s+\w+)?[.!]?/gi, ' ')
        .replace(/\b(?:keep it |stay )?under \d+ (?:words|characters)\b[.!]?/gi, ' ')
        .replace(/\b(?:make sure to|be sure to|ensure (?:that )?|output only|return only|write in (?:a |an )?[\w\s-]+ tone)\b[^.;!?]*[.;!?]?/gi, ' ');
    s = s.replace(/\s+/g, ' ').replace(/^[\s,.;:\-]+|[\s,;:\-]+$/g, '').trim();
    // Honour the negative constraints themselves: the excluded word must not
    // survive anywhere in the cleaned copy, even outside the instruction.
    s = removeExcludedTerms(s, excluded.terms);
    return s.replace(/\s+/g, ' ').replace(/^[\s,;:\-]+|[\s,;:\-]+$/g, '').trim();
}

export function extractSocialCues(topic = '', platform = null) {
    const hashtagCap = platform ? socialHashtagCap(platform) : 5;
    const language = detectSocialLanguage(topic);
    const constraints = extractNegativeConstraints(topic);
    const clean = stripPromptInstructions(topic.replace(tagPattern, ''), constraints);
    const dayMatch = clean.match(/\b(?:on\s+|every\s+)?(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)(s?)\b/i);
    const dayPhrase = dayMatch
        ? `${dayMatch[1].charAt(0).toUpperCase() + dayMatch[1].slice(1).toLowerCase()}${dayMatch[2] ? 's' : ''}`
        : '';
    const locMatch = clean.match(/\b(?:in|at|from)\s+([A-Z][a-zA-Z]{2,}(?:\s+[A-Z][a-zA-Z]{2,})?)/);
    const location = locMatch ? locMatch[1].trim() : '';
    const audMatch = clean.match(/\bfor\s+([a-zA-Z][a-zA-Z\s]{2,34}?)(?=$|[.,;!?]|\s+(?:in|on|at|with|launching|every)\b)/i);
    const audience = audMatch ? audMatch[1].trim() : '';

    const stopWords = new Set([
        'a', 'an', 'the', 'in', 'on', 'at', 'for', 'of', 'to', 'and', 'or', 'with', 'from', 'by',
        'is', 'are', 'was', 'were', 'be', 'been', 'our', 'your', 'my', 'their', 'this', 'that',
        'small', 'new', 'launching', 'launch', 'making', 'building', 'sharing', 'about',
        'into', 'over', 'more', 'most', 'very', 'just', 'get', 'how', 'why', 'what', 'when',
        'every', 'now', 'today', 'introducing', 'announcing', 'available', 'using', 'help',
        'helps', 'made', 'make', 'get', 'gets', 'one', 'all', 'you', 'we', 'it', 'its',
        'offering', 'offer', 'offers', 'off', 'discount', 'sale', 'percent',
        'not', 'do', 'dont', "don't", 'no', 'never', 'avoid', 'mention', 'instruction',
        'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august',
        'september', 'october', 'november', 'december',
        'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
        'opens', 'open', 'opening', 'closes', 'closing', 'starts', 'starting', 'ends',
        'rs', 'pkr', 'usd', 'am', 'pm', 'per', 'each', 'only', 'just', 'free', 'first', 'visitor', 'visitors', 'samples', 'sample',
        ...BANNED_META_HASHTAGS,
        ...ROMAN_URDU_STOPWORDS,
        ...constraints.terms.flatMap(term => term.split(' '))
    ]);
    const words = clean.replace(/[^a-zA-Z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
    const tags = [];
    const seen = new Set();
    const pushTag = (rawWord) => {
        const cleaned = String(rawWord || '').replace(/[^a-zA-Z0-9]/g, '');
        if (!cleaned || cleaned.length < 3) return;
        const lower = cleaned.toLowerCase();
        if (seen.has(lower) || BANNED_META_HASHTAGS.has(lower) || INSTRUCTION_HASHTAGS.has(lower)) return;
        if (tagMatchesExcluded(cleaned, constraints.terms)) return;
        seen.add(lower);
        tags.push('#' + cleaned.charAt(0).toUpperCase() + cleaned.slice(1));
    };
    const meaningful = (w) => w && w.length >= 3 && /^[a-zA-Z]+$/.test(w) && !stopWords.has(w.toLowerCase())
        && !/^(monday|tuesday|wednesday|thursday|friday|saturday|sunday)s?$/i.test(w);
    if (location) pushTag(location.replace(/\s+/g, ''));
    // Single meaningful nouns first
    for (const w of words) {
        if (tags.length >= hashtagCap) break;
        if (meaningful(w)) pushTag(w);
    }
    if (audience && tags.length < hashtagCap && meaningful(audience.replace(/\s+/g, ''))) pushTag(audience.replace(/\s+/g, ''));
    // Adjacent meaningful pairs only
    for (let i = 0; i + 1 < words.length && tags.length < hashtagCap; i++) {
        if (meaningful(words[i]) && meaningful(words[i + 1])
            && !(seen.has(words[i].toLowerCase()) && seen.has(words[i + 1].toLowerCase()))
            && words[i].toLowerCase() !== location.toLowerCase()) {
            pushTag(words[i] + words[i + 1].charAt(0).toUpperCase() + words[i + 1].slice(1));
        }
    }
    if (dayPhrase && tags.length < hashtagCap) pushTag(dayPhrase);
    // Urdu-script topics: meaningful Urdu words become Urdu hashtags
    // (preserved in script), never generic English filler.
    if (language === 'urdu') {
        const urduStop = new Set(['کے', 'کی', 'کا', 'کو', 'سے', 'میں', 'پر', 'اور', 'ہے', 'ہیں', 'یہ', 'وہ', 'بھی', 'نہیں', 'اب', 'آج', 'کل', 'لیے', 'ہماری', 'میری', 'آپ', 'اپنی', 'اپنا', 'ساتھ', 'بعد', 'پہلے', 'سب', 'ہر', 'جو', 'جب', 'اگر', 'لیکن', 'تو', 'نے', 'گا', 'گی', 'کر', 'کریں', 'ہو', 'تھا', 'تھی']);
        for (const w of clean.split(/[^\u0600-\u06FF]+/).filter(Boolean)) {
            if (tags.length >= hashtagCap) break;
            if (w.length >= 3 && !urduStop.has(w) && !seen.has(w)) {
                seen.add(w);
                tags.push('#' + w);
            }
        }
    }
    if (!tags.length && !constraints.noHashtags) {
        if (language === 'roman_urdu') tags.push('#ChhotaKarobar', '#Updates', '#Community');
        else if (language === 'urdu') tags.push('#چھوٹاکاروبار', '#اپڈیٹس');
        else tags.push('#SmallBusiness', '#Updates', '#Community');
    }

    return {
        clean,
        dayPhrase,
        location,
        audience,
        excludedTerms: constraints.terms,
        noHashtags: constraints.noHashtags,
        noEmojis: constraints.noEmojis,
        language,
        hashtags: mergeHashtags(topic, tags, constraints, hashtagCap)
    };
}

const tagPattern = /#[\p{L}\p{M}_][\p{L}\p{M}\p{N}_]*/gu;

function mergeHashtags(topic, suggested, constraints = extractNegativeConstraints(topic), cap = 5) {
    if (constraints.noHashtags) return [];
    const unique = new Map();
    for (const tag of topic.match(tagPattern) || []) {
        if (unique.size >= cap) break;
        const lower = tag.slice(1).toLowerCase();
        // Explicit user tags stay, except instruction words and excluded terms.
        if (INSTRUCTION_HASHTAGS.has(lower) || tagMatchesExcluded(tag, constraints.terms)) continue;
        unique.set(tag.toLowerCase(), tag);
    }
    for (const tag of suggested) {
        if (unique.size >= cap) break;
        const key = tag.toLowerCase();
        const lower = key.slice(1);
        if (!unique.has(key) && !BANNED_META_HASHTAGS.has(lower)
            && !INSTRUCTION_HASHTAGS.has(lower)
            && !tagMatchesExcluded(tag, constraints.terms)) {
            unique.set(key, tag);
        }
    }
    return [...unique.values()];
}

// Clean provider text line by line to preserve paragraph breaks. Explicit
// user tags move to the hashtag list; instruction-word tags, excluded terms
// and echoed instruction sentences are dropped wherever they appear.
export function cleanSocialPost(post, topic, options = {}) {
    if (typeof post?.post_body !== "string") return null;
    const platform = canonicalSocialPlatform(
        (typeof options === 'string' ? options : options?.platform) || post.platform);
    const platformLimit = SOCIAL_PLATFORM_LIMITS[platform];
    const constraints = extractNegativeConstraints(topic);
    const explicit = (topic.match(tagPattern) || []).map(t => t.toLowerCase());
    const cleanLine = line => {
        const withoutTags = line.replace(tagPattern, tag => {
            const lower = tag.slice(1).toLowerCase();
            if (constraints.noHashtags || explicit.includes(tag.toLowerCase())
                || BANNED_META_HASHTAGS.has(lower) || INSTRUCTION_HASHTAGS.has(lower)
                || tagMatchesExcluded(tag, constraints.terms)) return "";
            return tag;
        });
        return removeExcludedTerms(
            stripPromptInstructions(withoutTags, constraints),
            constraints.terms
        );
    };
    let body = post.post_body.split(/\r?\n/).map(cleanLine).join("\n")
        .replace(/\n{3,}/g, "\n\n").trim();
    if (!body) return null;
    const tags = (Array.isArray(post.hashtags) ? post.hashtags : [])
        .filter(t => typeof t === "string").map(t => "#" + t.trim().replace(/^#+/, ""))
        .filter(t => /^#[\p{L}\p{M}\p{N}_]+$/u.test(t));
    let hashtags = mergeHashtags(topic, tags, constraints, socialHashtagCap(platform));
    if (constraints.noHashtags) hashtags = [];
    else if (!hashtags.length) hashtags = extractSocialCues(topic, platform).hashtags;
    hashtags = capSocialHashtags(hashtags, platform);

    // H6: the canonical platform limit applies to the COMPOSED copy (body +
    // hashtags the user will paste). Over-limit AI output is truncated at a
    // word boundary and flagged, never passed through with a lying counter.
    let truncated = false;
    const composedCount = () => countSocialChars(composedSocialText(body, hashtags), platform);
    if (composedCount() > platformLimit) {
        truncated = true;
        const tagText = hashtags.join(' ');
        const reserve = tagText ? countSocialChars(tagText, platform) + 2 : 0;
        const bodyBudget = Math.max(0, platformLimit - reserve);
        // Grapheme-safe hard cut to the budget, then back off to the last
        // word boundary when one exists in the back half (never mid-word
        // when avoidable, never over the limit).
        const segmenter = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
            ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
        const graphemes = segmenter ? [...segmenter.segment(body)].map(p => p.segment) : [...body];
        // Incremental weighted count (URLs already inside body count at
        // their literal length here — conservative, never over the limit).
        let kept = '';
        let keptCount = 0;
        for (const g of graphemes) {
            const weight = countSocialChars(g, platform);
            if (keptCount + weight > bodyBudget) break;
            kept += g;
            keptCount += weight;
        }
        const lastBreak = Math.max(kept.lastIndexOf('\n'), kept.lastIndexOf(' '));
        body = (lastBreak > bodyBudget * 0.5 ? kept.slice(0, lastBreak) : kept).trim();
        // Hashtags alone over budget (tiny limit): drop tags from the end.
        while (hashtags.length && composedCount() > platformLimit) hashtags.pop();
        if (!body && !hashtags.length) return null;
    }

    // H1: preserve BOTH hook shapes. The AI prompt demands {text,label}
    // objects; the old string-only filter deleted every signed-in hook.
    const hooks = normalizeSocialHooks(post.hooks)
        .map(hook => ({ text: cleanLine(hook.text), label: hook.label }))
        .filter(hook => hook.text);
    const isLocalFallback = post.is_local_fallback === true
        || post.local_fallback === true
        || post.generation_mode === 'local_fallback';
    const quality = Number(post.quality_score);
    return { ...post,
        platform,
        platform_limit: platformLimit,
        post_body: body,
        char_count: composedCount(),
        body_char_count: countSocialChars(body, platform),
        truncated,
        hooks,
        best_time: typeof post.best_time === 'string' ? post.best_time.trim().slice(0, 160) : '',
        strategy_tip: typeof post.strategy_tip === 'string'
            ? removeExcludedTerms(post.strategy_tip.trim().slice(0, 400), constraints.terms) : '',
        call_to_action: typeof post.call_to_action === 'string'
            ? post.call_to_action.trim().slice(0, SOCIAL_CTA_MAX) : '',
        ...(Number.isFinite(quality) ? { quality_score: Math.min(100, Math.max(0, quality)) } : {}),
        // A template fallback must not carry an inflated quality score.
        ...(isLocalFallback ? {
            is_local_fallback: true,
            generation_mode: 'local_fallback',
            quality_score: Math.min(Number(post.quality_score) || 50, 50),
            quality_label: 'Basic'
        } : {}),
        hashtags };
}

// ---------------------------------------------------------------------------
// Shared deterministic local draft (guest / offline / no-provider fallback).
// ONE implementation for frontend + server so tone, goal, language, limits
// and hashtag caps can never drift between the two again. Always labelled
// Basic/local template, 0 credits, facts copied verbatim, nothing invented.
export function formatSocialTopicSnippet(topic = '', maxLen = 48) {
    const clean = String(topic || '').replace(/\s+/g, ' ').trim();
    if (!clean || clean.length <= maxLen) return clean;
    const sliced = clean.slice(0, maxLen);
    const lastSpace = sliced.lastIndexOf(' ');
    if (lastSpace >= Math.floor(maxLen * 0.5)) {
        let snippet = sliced.slice(0, lastSpace);
        let prev;
        do {
            prev = snippet;
            snippet = snippet.replace(/[,:;.\-]+$/, '')
                .replace(/\s+\d[\d,]*$/, '')
                .replace(/\s+(?:Rs\.?|PKR|[$€£])\s*$/i, '')
                .replace(/\s+(?:on|in|at|for|with|and|or|to)$/i, '');
        } while (snippet !== prev);
        return snippet;
    }
    return sliced;
}

const SOCIAL_FRAMES = {
    en: {
        detailHeadings: ['The details:', 'At a glance:', 'What to know:'],
        breakdown: 'Here is the breakdown:',
        story: 'Here is the story behind it:',
        boldLead: 'No fluff. Just this:',
        labels: { when: 'When', where: 'Where', free: 'Free', price: 'Price', audience: 'For' },
        question: 'What are your thoughts on this?',
        worthALook: 'Worth a look',
        detailsBelow: 'details below',
        takeNote: 'take note',
        thisOneForYou: 'this one is for you',
        quickUpdate: 'Quick update',
        update: 'Update',
        announcement: 'Announcement',
        tip: 'Basic local template draft (0 credits). Review it against your exact offer, schedule, and location before posting; nothing beyond your prompt was added.',
        hookLabels: ['Direct Announcement', 'Audience Focus', 'Conversation Starter']
    },
    roman_urdu: {
        detailHeadings: ['Tafseel:', 'Ek nazar mein:', 'Ye jaan lein:'],
        breakdown: 'Tafseel kuch is tarah hai:',
        story: 'Kahani kuch yun hai:',
        boldLead: 'Seedhi baat, koi ghuma phira kar nahi:',
        labels: { when: 'Kab', where: 'Kahan', free: 'Muft', price: 'Qeemat', audience: 'Kis ke liye' },
        question: 'Aap ka is baaray mein kya khayal hai?',
        worthALook: 'Dekhne layak hai',
        detailsBelow: 'tafseel neeche hai',
        takeNote: 'tawajjo dein',
        thisOneForYou: 'ye aap ke liye hai',
        quickUpdate: 'Ek chhoti si update',
        update: 'Update',
        announcement: 'Elaan',
        tip: 'Basic local template draft hai (0 credits). Post karne se pehle apni asal offer, waqt aur jagah se mila kar check kar lein; aap ke prompt se zyada kuch nahi jora gaya.',
        hookLabels: ['Seedha Elaan', 'Audience Focus', 'Baat Cheet Shuru Karen']
    },
    urdu: {
        detailHeadings: ['تفصیل:', 'ایک نظر میں:', 'یہ جان لیں:'],
        breakdown: 'تفصیل کچھ اس طرح ہے:',
        story: 'کہانی کچھ یوں ہے:',
        boldLead: 'سیدھی بات:',
        labels: { when: 'کب', where: 'کہاں', free: 'مفت', price: 'قیمت', audience: 'کس کے لیے' },
        question: 'اس بارے میں آپ کا کیا خیال ہے؟',
        worthALook: 'دیکھنے کے لائق ہے',
        detailsBelow: 'تفصیل نیچے ہے',
        takeNote: 'توجہ دیں',
        thisOneForYou: 'یہ آپ کے لیے ہے',
        quickUpdate: 'ایک چھوٹی سی اپڈیٹ',
        update: 'اپڈیٹ',
        announcement: 'اعلان',
        tip: 'یہ Basic local template draft ہے (0 credits)۔ پوسٹ کرنے سے پہلے اپنی اصل پیشکش، وقت اور جگہ سے ملا کر دیکھ لیں؛ آپ کے prompt سے زیادہ کچھ نہیں جوڑا گیا۔',
        hookLabels: ['سیدھا اعلان', 'Audience Focus', 'بات چیت شروع کریں']
    }
};

export function buildLocalSocialDraft(topic, platform, tone, goal, cta) {
    const normPlatform = canonicalSocialPlatform(platform);
    const normTone = SOCIAL_TONES.includes(String(tone || '').toLowerCase())
        ? String(tone).toLowerCase() : 'professional';
    const normGoal = SOCIAL_GOALS.includes(String(goal || '').toLowerCase())
        ? String(goal).toLowerCase() : 'engagement';
    const cues = extractSocialCues(topic, normPlatform);
    // F-04: blank/whitespace-only topic returns an explicit error shape
    // instead of a nonsense draft (".", "Update — ."). UI/server guards
    // already block this; the pure function must be safe for any caller.
    if (!cues.clean || !String(cues.clean).trim()) {
        return {
            error: 'topic_required',
            platform: normPlatform,
            hooks: [],
            post_body: '',
            hashtags: [],
            best_time: '',
            char_count: 0,
            platform_limit: SOCIAL_PLATFORM_LIMITS[normPlatform],
            call_to_action: '',
            language: cues.language || 'en',
            is_local_fallback: true,
            generation_mode: 'local_fallback',
            quality_score: 0,
            quality_label: 'Basic',
            strategy_tip: ''
        };
    }
    const frame = SOCIAL_FRAMES[cues.language] || SOCIAL_FRAMES.en;
    const cleanedCta = removeExcludedTerms(
        stripPromptInstructions(String(cta || '').trim().slice(0, SOCIAL_CTA_MAX), {
            terms: cues.excludedTerms, noHashtags: cues.noHashtags, noEmojis: cues.noEmojis
        }),
        cues.excludedTerms
    );
    // Empty CTA means NO forced closing line (the user chose none).
    const normCta = cleanedCta;
    const cleanTopic = cues.clean;
    const capTopic = cleanTopic ? cleanTopic.charAt(0).toUpperCase() + cleanTopic.slice(1) : '';
    const topicSnippet = formatSocialTopicSnippet(cleanTopic, 54);
    let seed = 0;
    for (const ch of `${cleanTopic}|${normTone}|${normGoal}|${normPlatform}`) {
        seed = ((seed * 31) + ch.charCodeAt(0)) >>> 0;
    }
    const variant = seed % 3;
    const sentence = (t) => /[.!?؟]$/.test(String(t).trim()) ? String(t).trim() : `${String(t).trim()}.`;
    const topicSentence = sentence(capTopic);

    const timeMatch = cleanTopic.match(/\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b/i);
    const timePhrase = timeMatch ? timeMatch[0].replace(/\s+/g, '').toLowerCase() : '';
    const firstCountMatch = cleanTopic.match(/\bfirst\s+(\d+)\s+([a-z]+)/i);
    const freeMatch = cleanTopic.match(/\bfree\s+([a-z][a-z\s]{2,40}?)(?=\s+for\b|[.,;!?]|$)/i);
    const priceMatch = cleanTopic.match(/(?:Rs\.?|PKR|[$€£])\s*[\d,]+(?:\.\d+)?/i);
    const opensMatch = cleanTopic.match(/\bopens?\b/i);
    const whenPhrase = [cues.dayPhrase, timePhrase ? `at ${timePhrase}` : ''].filter(Boolean).join(' ');
    const freePhrase = freeMatch ? `free ${freeMatch[1].trim()}` : '';
    const firstPhrase = firstCountMatch ? `first ${firstCountMatch[1]} ${firstCountMatch[2]}` : '';

    const hookList = [
        {
            text: whenPhrase && freePhrase
                ? `${whenPhrase} — ${freePhrase}${firstPhrase ? ` for the ${firstPhrase}` : ''}.`
                : whenPhrase
                    ? `${whenPhrase}: ${topicSnippet} — ${frame.detailsBelow}.`
                    : cues.dayPhrase && cues.location
                        ? `${cues.dayPhrase} in ${cues.location}: ${topicSentence}`
                        : topicSentence,
            label: frame.hookLabels[0]
        },
        {
            text: firstPhrase && freePhrase
                ? `Be one of the ${firstPhrase} — ${freePhrase} ${whenPhrase ? `(${whenPhrase})` : ''}.`.replace(/\s+\./g, '.')
                : cues.audience
                    ? `${cues.audience.charAt(0).toUpperCase() + cues.audience.slice(1)}${cues.location ? ` in ${cues.location}` : ''} — ${frame.thisOneForYou}.`
                    : (cues.location
                        ? `${cues.location}, ${frame.takeNote}: ${topicSnippet} — ${frame.detailsBelow}.`
                        : `${frame.worthALook}: ${topicSnippet} — ${frame.detailsBelow}.`),
            label: frame.hookLabels[1]
        },
        {
            text: normCta && /\?$/.test(normCta)
                ? normCta
                : normGoal === 'engagement'
                    ? frame.question
                    : `${frame.quickUpdate}${cues.location ? ` — ${cues.location}` : ''}: ${topicSnippet}`,
            label: frame.hookLabels[2]
        }
    ];

    const L = frame.labels;
    const detailBullets = [];
    if (whenPhrase) detailBullets.push(`• ${L.when}: ${whenPhrase}`);
    if (cues.location) detailBullets.push(`• ${L.where}: ${cues.location}`);
    if (freePhrase) detailBullets.push(`• ${L.free}: ${freePhrase}${firstPhrase ? ` for the ${firstPhrase}` : ''}`);
    if (priceMatch) detailBullets.push(`• ${L.price}: ${priceMatch[0].replace(/\s+/g, ' ')}`);
    if (cues.audience) detailBullets.push(`• ${L.audience} ${cues.audience}`);
    if (!detailBullets.length) detailBullets.push(`• ${topicSnippet}`);

    const announcementOpener = opensMatch && whenPhrase
        ? `${whenPhrase} — we open our doors${cues.location ? ` in ${cues.location}` : ''}!`
        : '';

    // Tone shapes the opener/structure; goal shapes the framing. Every one
    // of the 5 tones and 4 goals produces visibly different copy.
    const toneOpener = {
        professional: announcementOpener || topicSentence,
        casual: announcementOpener
            ? `${cues.noEmojis ? '' : '🎉 '}${announcementOpener}`
            : `${cues.noEmojis ? '' : '✨ '}${frame.quickUpdate} — ${topicSentence.charAt(0).toLowerCase() + topicSentence.slice(1)}`,
        storytelling: `${frame.story}\n\n${topicSentence}`,
        bold: `${frame.boldLead}\n\n${topicSentence}`,
        educational: `${frame.breakdown}\n\n${topicSentence}`
    }[normTone];
    const goalFrame = {
        engagement: '',
        clicks: cues.language === 'en' ? 'Full details below.' : `${frame.detailsBelow}.`,
        awareness: cues.language === 'en' ? 'Worth sharing with anyone it helps.' : '',
        updates: `${frame.update}:`
    }[normGoal];
    const detailHeading = frame.detailHeadings[variant];
    const numberedDetails = detailBullets.map((b, i) => `${i + 1}. ${b.replace(/^•\s*/, '')}`).join('\n');
    const detailBlock = normTone === 'educational'
        ? `${detailHeading}\n${numberedDetails}`
        : `${detailHeading}\n${detailBullets.join('\n')}`;
    const closing = normCta ? `\n\n${normCta}` : '';
    const goalLine = goalFrame && normGoal !== 'updates' ? `\n\n${goalFrame}` : '';
    const updatesPrefix = normGoal === 'updates' ? `${frame.update} — ` : '';

    let postBody = '';
    let bestTime = 'Mid-morning or early evening (audience local time)';
    const hashtags = capSocialHashtags(cues.hashtags, normPlatform);

    if (normPlatform === 'twitter') {
        bestTime = 'Weekdays around midday (audience local time)';
        const core = normTone === 'bold' || normTone === 'casual'
            ? `${updatesPrefix}${toneOpener.split('\n\n').pop()}`
            : `${updatesPrefix}${topicSentence}`;
        postBody = `${core}${closing}`;
    } else if (normPlatform === 'threads') {
        bestTime = 'Tue & Thu late morning (audience local time)';
        postBody = variant === 1 && normTone === 'professional'
            ? `${updatesPrefix}${toneOpener}${goalLine}${closing}`
            : `${updatesPrefix}${toneOpener}\n\n${detailBullets.join('\n')}${goalLine}${closing}`;
    } else if (normPlatform === 'facebook') {
        bestTime = 'Mid-week early afternoon (audience local time)';
        postBody = `${updatesPrefix}${toneOpener}\n\n${detailBlock}${goalLine}${closing}`;
    } else if (normPlatform === 'instagram') {
        bestTime = 'Mid-week early evening (audience local time)';
        const opener = normTone === 'professional' && !cues.noEmojis
            ? `📣 ${toneOpener}` : toneOpener;
        postBody = `${updatesPrefix}${opener}\n\n${detailBullets.join('\n')}${goalLine}${normCta ? `\n\n${cues.noEmojis ? '' : '💬 '}${normCta}` : ''}`;
    } else {
        bestTime = 'Tuesday mid-morning (audience local time)';
        postBody = variant === 2 && normTone === 'professional' && normGoal === 'engagement'
            ? `${updatesPrefix}${toneOpener}${closing}`
            : `${updatesPrefix}${toneOpener}\n\n${detailBlock}${goalLine}${closing}`;
    }

    // Composed copy (body + hashtags) must fit the canonical limit.
    const platformLimit = SOCIAL_PLATFORM_LIMITS[normPlatform];
    let finalHashtags = hashtags;
    if (countSocialChars(composedSocialText(postBody, finalHashtags), normPlatform) > platformLimit) {
        const cleaned = cleanSocialPost({
            platform: normPlatform, post_body: postBody, hashtags: finalHashtags,
            hooks: hookList, is_local_fallback: true
        }, topic, { platform: normPlatform });
        if (cleaned) {
            postBody = cleaned.post_body;
            finalHashtags = cleaned.hashtags;
        }
    }

    return {
        platform: normPlatform,
        hooks: hookList,
        post_body: postBody,
        hashtags: finalHashtags,
        best_time: bestTime,
        char_count: countSocialChars(composedSocialText(postBody, finalHashtags), normPlatform),
        platform_limit: platformLimit,
        call_to_action: normCta,
        language: cues.language,
        is_local_fallback: true,
        generation_mode: 'local_fallback',
        quality_score: 50,
        quality_label: 'Basic',
        strategy_tip: removeExcludedTerms(frame.tip, cues.excludedTerms)
    };
}

// ---------------------------------------------------------------------------
// Calendar + draft pure helpers (unit-testable; used by social.js).
export function socialStorageKeysForOwner(owner) {
    const scope = String(owner || 'guest');
    return [
        `${SOCIAL_CALENDAR_STORAGE_KEY}:${scope}`,
        `${SOCIAL_DRAFT_STORAGE_KEY}:${scope}`
    ];
}

export function validateScheduleDate(dateStr, todayKey, maxDaysAhead = 365) {
    const value = String(dateStr || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return { ok: false, error: 'invalid' };
    const date = new Date(`${value}T00:00:00Z`);
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
        return { ok: false, error: 'invalid' };
    }
    if (value < todayKey) return { ok: false, error: 'past' };
    const max = new Date(`${todayKey}T00:00:00Z`);
    max.setUTCDate(max.getUTCDate() + maxDaysAhead);
    if (value > max.toISOString().slice(0, 10)) return { ok: false, error: 'too_far' };
    return { ok: true, error: null };
}

export function buildCalendarEntry({ id, platform, body, hashtags = [], scheduledFor,
    scheduledTime = '', cta = '', bestTime = '', status = 'Scheduled', isSample = false } = {}) {
    const cleanBody = String(body || '').trim();
    const tags = capSocialHashtags(hashtags, platform);
    return {
        id: String(id || ''),
        platform: canonicalSocialPlatform(platform),
        content: cleanBody,
        hashtags: tags,
        composed_content: composedSocialText(cleanBody, tags),
        scheduledFor: String(scheduledFor || ''),
        scheduledTime: /^\d{2}:\d{2}$/.test(String(scheduledTime || '')) ? String(scheduledTime) : '',
        cta: String(cta || '').slice(0, SOCIAL_CTA_MAX),
        best_time: String(bestTime || '').slice(0, 160),
        status: String(status || 'Scheduled'),
        is_sample: isSample === true
    };
}

export function calendarEntryComposed(entry) {
    if (!entry || typeof entry !== 'object') return '';
    if (typeof entry.composed_content === 'string' && entry.composed_content.trim()) {
        return entry.composed_content;
    }
    return composedSocialText(entry.content || '', entry.hashtags || []);
}

export function isDuplicateCalendarEntry(entries, candidate) {
    const norm = (v) => String(v || '').replace(/\s+/g, ' ').trim().toLowerCase();
    return (Array.isArray(entries) ? entries : []).some(entry =>
        entry.scheduledFor === candidate.scheduledFor
        && canonicalSocialPlatform(entry.platform) === canonicalSocialPlatform(candidate.platform)
        && norm(calendarEntryComposed(entry)) === norm(calendarEntryComposed(candidate)));
}

export function removeCalendarEntry(entries, id) {
    return (Array.isArray(entries) ? entries : []).filter(entry => entry.id !== id);
}

export function updateCalendarEntry(entries, id, patch = {}) {
    return (Array.isArray(entries) ? entries : []).map(entry => {
        if (entry.id !== id) return entry;
        const merged = { ...entry, ...patch, id: entry.id, is_sample: entry.is_sample === true };
        merged.hashtags = capSocialHashtags(merged.hashtags || [], merged.platform);
        merged.composed_content = composedSocialText(merged.content || '', merged.hashtags);
        return merged;
    });
}

export function calendarCsvText(entries) {
    const cell = (val) => {
        const t = String(val ?? '');
        return '"' + (/^[=+\-@\t\r]/.test(t) ? "'" + t : t).replace(/"/g, '""') + '"';
    };
    const headers = ['Platform', 'Date', 'Time', 'Status', 'Sample', 'Hashtags', 'Best Time', 'CTA', 'Content'];
    const rows = (Array.isArray(entries) ? entries : []).map(entry => [
        cell(entry.platform),
        cell(entry.scheduledFor),
        cell(entry.scheduledTime || ''),
        cell(entry.status),
        cell(entry.is_sample ? 'yes' : 'no'),
        cell((entry.hashtags || []).join(' ')),
        cell(entry.best_time || ''),
        cell(entry.cta || ''),
        cell(calendarEntryComposed(entry))
    ].join(','));
    return [headers.join(','), ...rows].join('\n');
}

/** Use Hook: replace the first non-blank line, never leave a blank line above. */
export function applyHookToBody(body = '', hookText = '') {
    const hook = String(hookText || '').trim();
    if (!hook) return String(body || '');
    const lines = String(body || '').split('\n');
    const firstContent = lines.findIndex(line => line.trim());
    if (firstContent === -1) return hook;
    lines[firstContent] = hook;
    return lines.slice(firstContent).join('\n');
}

/**
 * Sample isolation: a sample draft is inert. Copy/Export/Calendar are only
 * allowed once the user has generated their own draft or manually edited the
 * body away from the sample text (which converts it to a user draft and
 * drops the sample hashtags).
 */
export function socialDraftUseState(post, currentBody) {
    const body = String(currentBody ?? post?.post_body ?? '').trim();
    if (!body) return { allowed: false, reason: 'empty', isSample: post?.is_sample === true };
    if (post?.is_sample === true) {
        const sampleBody = String(post.sample_body ?? post.post_body ?? '').trim();
        if (body === sampleBody) return { allowed: false, reason: 'sample', isSample: true };
        return { allowed: true, reason: 'edited_sample', isSample: false };
    }
    return { allowed: true, reason: 'user_draft', isSample: false };
}

export function serializeSocialDraft(draft = {}) {
    return JSON.stringify({
        v: 1,
        topic: String(draft.topic || '').slice(0, SOCIAL_TOPIC_MAX),
        platform: canonicalSocialPlatform(draft.platform),
        tone: SOCIAL_TONES.includes(draft.tone) ? draft.tone : 'professional',
        goal: SOCIAL_GOALS.includes(draft.goal) ? draft.goal : 'engagement',
        cta: String(draft.cta || '').slice(0, SOCIAL_CTA_MAX),
        post_body: String(draft.post_body || '').slice(0, 10000),
        hashtags: capSocialHashtags(draft.hashtags || [], draft.platform),
        hooks: normalizeSocialHooks(draft.hooks),
        best_time: String(draft.best_time || '').slice(0, 160),
        strategy_tip: String(draft.strategy_tip || '').slice(0, 400),
        is_sample: draft.is_sample === true,
        saved_at: Number(draft.saved_at) || Date.now()
    });
}

export function parseSocialDraft(raw) {
    try {
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (!parsed || typeof parsed !== 'object') return null;
        if (!String(parsed.topic || '').trim() && !String(parsed.post_body || '').trim()) return null;
        return JSON.parse(serializeSocialDraft(parsed));
    } catch {
        return null;
    }
}
