const BANNED_META_HASHTAGS = new Set([
    'price', 'prices', 'pricing', 'preserve', 'preserving', 'preserved', 'exact', 'exactly',
    'write', 'writing', 'draft', 'drafting', 'create', 'creating', 'compose', 'composing',
    'generate', 'generating', 'post', 'posts', 'posting', 'caption', 'captions', 'announcement',
    'announce', 'announcing', 'include', 'including', 'mention', 'mentioning', 'details', 'detail',
    'fact', 'facts', 'factual', 'invent', 'invented', 'inventing', 'fake', 'fabricate', 'fabricating',
    'rule', 'rules', 'instruction', 'instructions', 'prompt', 'prompts', 'tone', 'goal', 'goals',
    'hashtag', 'hashtags', 'avoid', 'never', 'without', 'keep', 'keeping', 'maintain', 'maintaining',
    'short', 'concise', 'brief', 'engaging', 'social', 'media', 'instagram', 'linkedin', 'facebook',
    'twitter', 'threads', 'please', 'note', 'notes', 'copy', 'text', 'audience', 'cta', 'hook', 'hooks'
]);

function stripPromptInstructions(rawTopic = '') {
    let s = String(rawTopic || '').replace(/\r\n?/g, '\n');
    if (!s.trim()) return '';
    // Strip line-anchored instruction headers BEFORE collapsing newlines.
    s = s.replace(/^[ \t]*(?:goal|tone|audience|format|constraints?|instructions?|requirements?|notes?)\s*:\s*.*$/gim, ' ');
    s = s.replace(/\s+/g, ' ').trim();
    if (!s) return '';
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
    return s;
}

export function extractSocialCues(topic = '') {
    const clean = stripPromptInstructions(topic.replace(tagPattern, ''));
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
        'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august',
        'september', 'october', 'november', 'december',
        'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
        'opens', 'open', 'opening', 'closes', 'closing', 'starts', 'starting', 'ends',
        'rs', 'pkr', 'usd', 'am', 'pm', 'per', 'each', 'only', 'just',
        ...BANNED_META_HASHTAGS
    ]);
    const words = clean.replace(/[^a-zA-Z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
    const tags = [];
    const seen = new Set();
    const pushTag = (rawWord) => {
        const cleaned = String(rawWord || '').replace(/[^a-zA-Z0-9]/g, '');
        if (!cleaned || cleaned.length < 3) return;
        const lower = cleaned.toLowerCase();
        if (seen.has(lower) || BANNED_META_HASHTAGS.has(lower)) return;
        seen.add(lower);
        tags.push('#' + cleaned.charAt(0).toUpperCase() + cleaned.slice(1));
    };
    const meaningful = (w) => w && w.length >= 3 && /^[a-zA-Z]+$/.test(w) && !stopWords.has(w.toLowerCase())
        && !/^(monday|tuesday|wednesday|thursday|friday|saturday|sunday)s?$/i.test(w);
    if (location) pushTag(location.replace(/\s+/g, ''));
    // Single meaningful nouns first
    for (const w of words) {
        if (tags.length >= 5) break;
        if (meaningful(w)) pushTag(w);
    }
    if (audience && tags.length < 5 && meaningful(audience.replace(/\s+/g, ''))) pushTag(audience.replace(/\s+/g, ''));
    // Adjacent meaningful pairs only
    for (let i = 0; i + 1 < words.length && tags.length < 5; i++) {
        if (meaningful(words[i]) && meaningful(words[i + 1])
            && !(seen.has(words[i].toLowerCase()) && seen.has(words[i + 1].toLowerCase()))
            && words[i].toLowerCase() !== location.toLowerCase()) {
            pushTag(words[i] + words[i + 1].charAt(0).toUpperCase() + words[i + 1].slice(1));
        }
    }
    if (dayPhrase && tags.length < 5) pushTag(dayPhrase);
    if (!tags.length) tags.push('#SmallBusiness', '#Updates', '#Community');

    return { clean, dayPhrase, location, audience, hashtags: mergeHashtags(topic, tags) };
}

const tagPattern = /#[\p{L}\p{M}_][\p{L}\p{M}\p{N}_]*/gu;

function mergeHashtags(topic, suggested) {
    const unique = new Map();
    for (const tag of topic.match(tagPattern) || []) unique.set(tag.toLowerCase(), tag);
    for (const tag of suggested) {
        if (unique.size >= 5) break;
        const key = tag.toLowerCase();
        if (!unique.has(key) && !BANNED_META_HASHTAGS.has(key.slice(1))) unique.set(key, tag);
    }
    return [...unique.values()];
}

// Clean provider text line by line to preserve paragraph breaks. Keep explicit
// tags even when they are short, non-English or also common prompt words.
export function cleanSocialPost(post, topic) {
    if (typeof post?.post_body !== "string") return null;
    const explicit = (topic.match(tagPattern) || []).map(t => t.toLowerCase());
    const cleanLine = line => stripPromptInstructions(line.replace(tagPattern, tag =>
        explicit.includes(tag.toLowerCase()) || BANNED_META_HASHTAGS.has(tag.slice(1).toLowerCase()) ? "" : tag));
    const body = post.post_body.split(/\r?\n/).map(cleanLine).join("\n").trim();
    if (!body) return null;
    const tags = (Array.isArray(post.hashtags) ? post.hashtags : [])
        .filter(t => typeof t === "string").map(t => "#" + t.trim().replace(/^#+/, ""))
        .filter(t => /^#[\p{L}\p{M}\p{N}_]+$/u.test(t));
    const hashtags = mergeHashtags(topic, tags);
    return { ...post, post_body: body, char_count: body.length,
        hooks: Array.isArray(post.hooks) ? post.hooks.filter(h => typeof h === "string").map(cleanLine).filter(Boolean) : [],
        hashtags: hashtags.length ? hashtags : extractSocialCues(topic).hashtags };
}
