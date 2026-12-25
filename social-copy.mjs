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
    const compact = String(tag || '').replace(/^#/, '').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!compact) return true;
    return terms.some(term => {
        const termCompact = term.toLowerCase().replace(/[^a-z0-9]/g, '');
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

export function extractSocialCues(topic = '') {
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
    if (!tags.length && !constraints.noHashtags) tags.push('#SmallBusiness', '#Updates', '#Community');

    return {
        clean,
        dayPhrase,
        location,
        audience,
        excludedTerms: constraints.terms,
        noHashtags: constraints.noHashtags,
        noEmojis: constraints.noEmojis,
        hashtags: mergeHashtags(topic, tags, constraints)
    };
}

const tagPattern = /#[\p{L}\p{M}_][\p{L}\p{M}\p{N}_]*/gu;

function mergeHashtags(topic, suggested, constraints = extractNegativeConstraints(topic)) {
    if (constraints.noHashtags) return [];
    const unique = new Map();
    for (const tag of topic.match(tagPattern) || []) {
        const lower = tag.slice(1).toLowerCase();
        // Explicit user tags stay, except instruction words and excluded terms.
        if (INSTRUCTION_HASHTAGS.has(lower) || tagMatchesExcluded(tag, constraints.terms)) continue;
        unique.set(tag.toLowerCase(), tag);
    }
    for (const tag of suggested) {
        if (unique.size >= 5) break;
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
export function cleanSocialPost(post, topic) {
    if (typeof post?.post_body !== "string") return null;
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
    const body = post.post_body.split(/\r?\n/).map(cleanLine).join("\n").trim();
    if (!body) return null;
    const tags = (Array.isArray(post.hashtags) ? post.hashtags : [])
        .filter(t => typeof t === "string").map(t => "#" + t.trim().replace(/^#+/, ""))
        .filter(t => /^#[\p{L}\p{M}\p{N}_]+$/u.test(t));
    const hashtags = mergeHashtags(topic, tags, constraints);
    const isLocalFallback = post.is_local_fallback === true
        || post.local_fallback === true
        || post.generation_mode === 'local_fallback';
    return { ...post, post_body: body, char_count: body.length,
        hooks: Array.isArray(post.hooks) ? post.hooks.filter(h => typeof h === "string").map(cleanLine).filter(Boolean) : [],
        // A template fallback must not carry an inflated quality score.
        ...(isLocalFallback ? {
            is_local_fallback: true,
            quality_score: Math.min(Number(post.quality_score) || 50, 50),
            quality_label: 'Basic'
        } : {}),
        hashtags: constraints.noHashtags ? []
            : (hashtags.length ? hashtags : extractSocialCues(topic).hashtags) };
}
