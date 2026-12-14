/**
 * JEVEXA AI Studio - Social Media Assistant Workspace Controller
 * Handles viral hooks generation, platform-optimized post drafts, hashtag sets,
 * optimal posting times, interactive Content Calendar (Week & Month views), and schedule export.
 */
(() => {
    'use strict';

    let workspaceOwner = window.JEVEXA_WORKSPACE_OWNER?.() || 'guest';
    const scopedKey = key => `${key}:${workspaceOwner}`;

    if (window.JEVEXA_SOCIAL) return; // single authoritative calendar handler

    const bindSafe = (target, type, handler, options) => {
        if (!target) return;
        if (window.JEVEXA_SAFE_INTERACTION?.bind) {
            window.JEVEXA_SAFE_INTERACTION.bind(target, type, handler, options);
        } else {
            target.addEventListener(type, handler, options?.listenerOptions);
        }
    };

    function generateUuid() {
        if (typeof window.crypto?.randomUUID === 'function') {
            try { return window.crypto.randomUUID(); } catch (_) {}
        }
        return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
            const r = (Math.random() * 16) | 0;
            const v = c === 'x' ? r : (r & 0x3 | 0x8);
            return v.toString(16);
        });
    }

    function downloadFile(filename, content, mimeType = 'text/plain;charset=utf-8;') {
        const blob = new Blob([content], { type: mimeType });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(() => URL.revokeObjectURL(link.href), 1500);
    }

    const CALENDAR_STORAGE_KEY = 'jevexa_social_calendar_cache';

    // Local calendar date (YYYY-MM-DD) — never toISOString(), which is UTC
    // and shifts the date back a day in Asia/Karachi mornings.
    function localDateKey(date = new Date()) {
        const d = new Date(date);
        const pad = n => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    }
    function localDateKeyPlusDays(days) {
        const d = new Date();
        d.setDate(d.getDate() + days);
        return localDateKey(d);
    }

    // Migrate drafts saved by older versions: seed samples had no
    // is_sample flag and dates may be ISO datetimes or stale.
    function normalizeCalendarEntry(entry) {
        if (!entry || typeof entry !== 'object') return null;
        const rawDate = String(entry.scheduledFor || entry.date || entry.scheduled_for || '');
        const dateMatch = rawDate.match(/(\d{4}-\d{2}-\d{2})/);
        if (!dateMatch) return null;
        const isSeed = /^cal_\d+$/.test(String(entry.id || ''))
            || /Unified credit wallet metering|Stop paying 6 different AI subscriptions|Product launch teaser/i.test(String(entry.content || ''));
        return {
            id: entry.id || generateUuid(),
            platform: String(entry.platform || 'linkedin').toLowerCase(),
            content: String(entry.content || ''),
            scheduledFor: dateMatch[1],
            status: entry.status || 'Draft',
            is_sample: entry.is_sample === true || isSeed
        };
    }

    function loadCachedCalendar() {
        try {
            const raw = localStorage.getItem(scopedKey(CALENDAR_STORAGE_KEY));
            if (raw) {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed) && parsed.length > 0) {
                    const normalized = parsed.map(normalizeCalendarEntry).filter(Boolean);
                    // Refresh stale sample dates so samples stay visible/labelled.
                    normalized.forEach((entry, i) => {
                        if (entry.is_sample && entry.scheduledFor < localDateKey()) {
                            entry.scheduledFor = localDateKeyPlusDays(entry.id === 'cal_2' ? 3 : 1);
                        }
                    });
                    if (normalized.length) return normalized;
                }
            }
        } catch (_) {}
        return null;
    }

    function saveCachedCalendar() {
        try {
            localStorage.setItem(scopedKey(CALENDAR_STORAGE_KEY), JSON.stringify(state.scheduledCalendar));
        } catch (_) {}
    }

    const state = {
        currentPost: null,
        scheduledCalendar: loadCachedCalendar() || [
            {
                id: 'cal_1',
                platform: 'linkedin',
                content: 'Launching an AI tool stack should accelerate your team, not create more friction. Here is how we solved unified credit wallet metering across 10 business tools...',
                scheduledFor: localDateKeyPlusDays(1),
                status: 'Scheduled',
                is_sample: true
            },
            {
                id: 'cal_2',
                platform: 'twitter',
                content: 'Stop paying 6 different AI subscriptions. Unified credit wallet metering is the future of enterprise software efficiency.',
                scheduledFor: localDateKeyPlusDays(3),
                status: 'Draft',
                is_sample: true
            }
        ],
        calendarView: 'week',
        isGenerating: false
    };

    // DOM Elements
    const backBtn = document.getElementById('socialBackToStudio');
    const closeBtn = document.getElementById('socialWorkspaceClose');

    const form = document.getElementById('socialForm');
    const topicInput = document.getElementById('socialTopic');
    const platformSelect = document.getElementById('socialPlatform');
    const toneSelect = document.getElementById('socialTone');
    const goalSelect = document.getElementById('socialGoal');
    const ctaInput = document.getElementById('socialCta');
    const presetSelect = document.getElementById('socialPresetSelect');
    const generateBtn = document.getElementById('socialGenerateBtn');
    const statusEl = document.getElementById('socialStatus');

    // Preview Elements
    const previewContainer = document.getElementById('socialPreviewContainer');
    const hooksContainer = document.getElementById('socialHooksContainer');
    const postBodyEl = document.getElementById('socialPostBody');
    const hashtagsEl = document.getElementById('socialHashtags');
    const bestTimeEl = document.getElementById('socialBestTime');
    const charCountEl = document.getElementById('socialCharCount');
    const strategyTipEl = document.getElementById('socialStrategyTip');

    // Preview actions
    const scheduleDateInput = document.getElementById('socialScheduleDate');
    const copyPostBtn = document.getElementById('socialCopyPostBtn');
    const exportDraftBtn = document.getElementById('socialExportDraftBtn');
    const addToCalendarBtn = document.getElementById('socialAddToCalendarBtn');

    // Calendar Elements
    const calendarGrid = document.getElementById('socialCalendarGrid');
    const calendarViewWeekBtn = document.getElementById('socialViewWeekBtn');
    const calendarViewMonthBtn = document.getElementById('socialViewMonthBtn');
    const exportCalendarCsvBtn = document.getElementById('socialExportCalendarCsvBtn');
    const exportCalendarJsonBtn = document.getElementById('socialExportCalendarJsonBtn');

    function formatTopicSnippet(topic = '', maxLen = 46) {
        const clean = String(topic || '').replace(/\s+/g, ' ').trim();
        if (!clean || clean.length <= maxLen) return clean;
        const sliced = clean.slice(0, maxLen);
        const lastSpace = sliced.lastIndexOf(' ');
        if (lastSpace >= Math.floor(maxLen * 0.5)) {
            // Strip repeatedly: "...for Rs 1" -> number goes first, then
            // the dangling currency, then the preposition.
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

    const DEFAULT_POST = {
        platform: 'linkedin',
        platform_limit: 3000,
        post_body: `Launching an AI tool stack should accelerate your team, not create more friction.\n\nMost businesses make the mistake of stitching together 6 different subscriptions with fragmented billing.\n\nHere is how we solved it with JEVEXA:\n1. 10 specialized tools in 1 studio\n2. Unified credit wallet with zero per-seat fees\n3. Multi-provider AI routing with automatic fallbacks\n\nWhat is the #1 tool in your stack that still requires too much manual work?`,
        hooks: [
            { text: "Stop paying 6 different AI subscriptions when 1 unified studio does the job.", label: "Direct Contrast" },
            { text: "The biggest bottleneck in business AI isn't the model. It's the workflow glue.", label: "Core Insight" },
            { text: "One unified credit wallet across 10 AI tools — zero per-seat lock-in.", label: "Value Angle" }
        ],
        hashtags: ['#BusinessAI', '#Productivity', '#Automation', '#TechInsights', '#SaaS'],
        best_time: 'Mid-morning in your audience\'s local time (Tue–Thu)',
        strategy_tip: 'Ask an open-ended question in the final line to invite thoughtful replies from your audience.'
    };

    const PRESETS = {
        product_launch: {
            topic: "Launching Jevexa AI Studio 2.0 with 10 business tools in one credit wallet. No lock-in, no seat fees.",
            platform: "linkedin",
            tone: "professional",
            goal: "awareness",
            cta: "Try it free with 100 welcome credits at jevexaai.com"
        },
        founder_lesson: {
            topic: "The #1 mistake first-time founders make with automation: automating a broken process before simplifying it.",
            platform: "twitter",
            tone: "storytelling",
            goal: "engagement",
            cta: "What was the first automation that actually moved the needle for you?"
        },
        industry_trends: {
            topic: "3 trends in business AI for 2027: specialized agent swarms, deterministic verification, and unified credit meters.",
            platform: "linkedin",
            tone: "educational",
            goal: "clicks",
            cta: "Read our full engineering breakdown in the link in comments."
        },
        relatable_meme: {
            topic: "POV: You spent 4 hours formatting spreadsheets and reports manually, only to realize an AI workflow could organize everything cleanly in 90 seconds.",
            platform: "instagram",
            tone: "casual",
            goal: "engagement",
            cta: "What repetitive admin task would you automate first?"
        }
    };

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
        let s = String(rawTopic || '').replace(/\s+/g, ' ').trim();
        if (!s) return '';
        s = s.replace(
            /^(?:please\s+)?(?:help\s+me\s+)?(?:write|create|draft|compose|generate|make|prepare|craft)\s+(?:a|an|some|the)?\s*(?:short|concise|brief|engaging|viral|professional|friendly|bold|luxury|storytelling|social(?:\s+media)?|linkedin|instagram|facebook|twitter|x|threads)?\s*(?:post|caption|thread|announcement|update|copy)\s*(?:about|for|on|:|-)?\s*/i,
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
        s = s.replace(/\s+/g, ' ').replace(/^[\s,.;:\-]+|[\s,;:\-]+$/g, '').trim();
        return s || String(rawTopic || '').replace(/\s+/g, ' ').trim();
    }

    function extractSocialCues(topic = '') {
        const clean = stripPromptInstructions(topic);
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

        return { clean, dayPhrase, location, audience, hashtags: tags.slice(0, 5) };
    }

    function capitalizeSentence(str = '') {
        const s = String(str || '').trim();
        return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
    }

    function deterministicClientSocial(topic, platform, tone, goal, cta) {
        const normPlatform = (platform || 'linkedin').toLowerCase();
        const normTone = (tone || 'professional').toLowerCase();
        const normCta = (cta || '').trim() || 'Let us know what you think in the comments!';
        const cues = extractSocialCues(topic);
        const cleanTopic = cues.clean;
        const capTopic = capitalizeSentence(cleanTopic);
        const topicSnippet = formatTopicSnippet(cleanTopic, 54);
        const isCasual = normTone === 'casual' || normTone === 'storytelling' || normTone === 'friendly';
        const normGoal = (goal || 'engagement').toLowerCase();
        // Stable per-input variation: same prompt -> same draft, different
        // prompts/tones/goals -> different structure instead of one template.
        let seed = 0;
        for (const ch of `${cleanTopic}|${normTone}|${normGoal}|${normPlatform}`) {
            seed = ((seed * 31) + ch.charCodeAt(0)) >>> 0;
        }
        const variant = seed % 3;
        const sentence = (t) => /[.!?]$/.test(t.trim()) ? t.trim() : `${t.trim()}.`;
        const topicSentence = sentence(capTopic);

        const hookList = [
            {
                text: cues.dayPhrase && cues.location
                    ? `${cues.dayPhrase} in ${cues.location}: ${topicSentence}`
                    : topicSentence,
                label: 'Direct Announcement'
            },
            {
                text: cues.audience
                    ? `${capitalizeSentence(cues.audience)}${cues.location ? ` in ${cues.location}` : ''} — this one is for you.`
                    : (cues.location
                        ? `${cues.location}, take note: ${topicSnippet} — details below.`
                        : `Worth a look: ${topicSnippet} — details below.`),
                label: 'Audience Focus'
            },
            {
                text: /\?$/.test(normCta)
                    ? normCta
                    : (isCasual
                        ? `Quick update${cues.location ? ` from ${cues.location}` : ''} — details below!`
                        : normGoal === 'clicks'
                            ? `${topicSnippet} — details below.`
                            : 'What are your thoughts on this?'),
                label: 'Conversation Starter'
            }
        ];

        const detailBullets = [];
        if (cues.location) detailBullets.push(`• ${cues.location}`);
        if (cues.dayPhrase) detailBullets.push(`• ${cues.dayPhrase}`);
        if (cues.audience) detailBullets.push(`• For ${cues.audience}`);
        if (!detailBullets.length) detailBullets.push(`• ${topicSnippet}`);

        // Framing varies by variant/tone/goal; the user's own wording above
        // stays intact and no offer, metric, or brand line is added.
        const leadIns = isCasual
            ? ['', 'Quick update — ', 'Some news to share: ']
            : normGoal === 'awareness'
                ? ['', 'An update worth sharing: ', 'Now sharing: ']
                : ['', 'Sharing an update: ', 'A note for our audience: '];
        const leadIn = leadIns[variant];
        const detailHeadings = ['The details:', 'At a glance:', 'What to know:'];
        const detailBlock = `${detailHeadings[variant]}\n${detailBullets.join('\n')}`;

        let postBody = '';
        let platformLimit = 3000;
        let hashtags = cues.hashtags;
        let bestTime = 'Mid-morning or early evening (audience local time)';

        if (normPlatform === 'twitter' || normPlatform === 'x') {
            platformLimit = 280;
            const shortBody = `${leadIn}${topicSentence}\n\n${normCta}`;
            postBody = shortBody.length <= 280 ? shortBody : `${formatTopicSnippet(topicSentence, 190)}\n\n${formatTopicSnippet(normCta, 75)}`;
            hashtags = hashtags.slice(0, 3);
            bestTime = 'Weekdays around midday (audience local time)';
        } else if (normPlatform === 'threads') {
            platformLimit = 500;
            postBody = variant === 1
                ? `${leadIn}${topicSentence}\n\n${normCta}`
                : `${leadIn}${topicSentence}\n\n${detailBullets.join('\n')}\n\n${normCta}`;
            hashtags = hashtags.slice(0, 3);
            bestTime = 'Tue & Thu late morning (audience local time)';
        } else if (normPlatform === 'facebook') {
            platformLimit = 2500;
            postBody = `${leadIn}${topicSentence}\n\n${detailBlock}\n\n${normCta}`;
            bestTime = 'Mid-week early afternoon (audience local time)';
        } else if (normPlatform === 'instagram') {
            platformLimit = 2200;
            const opener = isCasual
                ? `${['✨', '🌿', '📸'][variant]} ${sentence(capTopic).replace(/\.$/, '!')}`
                : `📣 ${topicSentence}`;
            postBody = `${opener}\n\n${detailBullets.join('\n')}\n\n💬 ${normCta}`;
            bestTime = 'Mid-week early evening (audience local time)';
        } else {
            postBody = variant === 2
                ? `${leadIn}${topicSentence}\n\n${normCta}`
                : `${leadIn}${topicSentence}\n\n${detailBlock}\n\n${normCta}`;
            bestTime = 'Tuesday mid-morning (audience local time)';
        }

        return {
            platform: normPlatform,
            hooks: hookList,
            post_body: postBody,
            hashtags: hashtags,
            best_time: bestTime,
            char_count: postBody.length,
            platform_limit: platformLimit,
            call_to_action: normCta,
            strategy_tip: 'Review the draft against your exact offer, schedule, and location before posting. No metrics or discounts were added beyond your prompt.'
        };
    }

    async function getSession() {
        if (typeof window.supabaseClient === 'undefined' || !window.supabaseClient?.auth?.getSession) {
            return null;
        }
        try {
            const { data } = await window.supabaseClient.auth.getSession();
            return data?.session || null;
        } catch {
            return null;
        }
    }

    // Never append a JEVEXA promo line to a user's post. If an upstream
    // generator added one at the end, strip it — unless the user's own
    // topic/CTA is about JEVEXA, in which case their wording stays.
    function stripInjectedPromo(data) {
        if (!data || typeof data.post_body !== 'string') return data;
        const userText = `${topicInput?.value || ''} ${ctaInput?.value || ''}`;
        if (/jevexa/i.test(userText)) return data;
        const lines = data.post_body.replace(/\s+$/, '').split('\n');
        let changed = false;
        while (lines.length) {
            const last = lines[lines.length - 1].trim();
            if (!last) { lines.pop(); continue; }
            const isPromo = /jevexaai\.com/i.test(last)
                || /\b(?:created|generated|powered|made)\s+(?:with|by)\s+jevexa\b/i.test(last)
                || /\btry\s+jevexa\b/i.test(last)
                || /^[\s—\-–·|]*(?:jevexa(?:\s+ai(?:\s+studio)?)?)[\s.!]*$/i.test(last);
            if (!isPromo) break;
            // Promo sentence sharing a line with user copy: keep the copy.
            const sentenceSplit = last.match(/^(.*[.!?])\s+[^.!?]*jevexa[^.!?]*[.!?]?$/i);
            if (sentenceSplit && !/jevexa/i.test(sentenceSplit[1])) {
                lines[lines.length - 1] = sentenceSplit[1];
                changed = true;
                break;
            }
            lines.pop();
            changed = true;
        }
        const hashtags = Array.isArray(data.hashtags)
            ? data.hashtags.filter(t => !/^#?jevexa/i.test(String(t).trim()))
            : data.hashtags;
        if (!changed && hashtags === data.hashtags) return data;
        if (Array.isArray(hashtags) && hashtags.length !== (data.hashtags || []).length) changed = true;
        return changed ? { ...data, post_body: lines.join('\n').replace(/\s+$/, ''), hashtags } : data;
    }

    function renderPostPreview(rawData) {
        const data = stripInjectedPromo(rawData);
        state.currentPost = data;
        if (previewContainer) previewContainer.hidden = false;

        // Render Hooks
        if (hooksContainer) {
            hooksContainer.innerHTML = '';
            const hooks = Array.isArray(data.hooks) ? data.hooks : [];
            hooks.forEach((hook, i) => {
                const angleLabel = hook.label || ['Opening Angle', 'Takeaway Hook', 'Narrative Hook'][i] || `Angle #${i + 1}`;
                const div = document.createElement('div');
                div.className = 'social-hook-item glass';
                div.innerHTML = `
                    <div class="social-hook-header" style="display:flex; justify-content:space-between; align-items:center; width:100%;">
                        <span class="social-hook-score"><i class="fas fa-sparkles"></i> ${escapeHtml(angleLabel)}</span>
                        <button type="button" class="btn btn-xs btn-outline social-use-hook-btn" data-hook-index="${i}">
                            <i class="fas fa-arrow-down-long"></i> Use Hook
                        </button>
                    </div>
                    <div class="social-hook-text">${escapeHtml(hook.text || '')}</div>
                `;
                hooksContainer.appendChild(div);
            });

            // Wire "Use Hook" buttons
            hooksContainer.querySelectorAll('.social-use-hook-btn').forEach(btn => {
                btn.addEventListener('click', (e) => {
                    const idx = Number(e.currentTarget.dataset.hookIndex);
                    const selectedHook = data.hooks[idx];
                    if (selectedHook && postBodyEl) {
                        const hookText = selectedHook.text.trim();
                        const currentVal = postBodyEl.value.trim();
                        if (!currentVal) {
                            postBodyEl.value = hookText;
                        } else {
                            const lines = postBodyEl.value.split('\n');
                            lines[0] = hookText;
                            postBodyEl.value = lines.join('\n');
                        }
                        if (state.currentPost) {
                            state.currentPost.post_body = postBodyEl.value;
                        }
                        updateCharCount();
                        postBodyEl.focus();
                        window.showToast?.(`Hook #${idx + 1} applied to post draft!`);
                    }
                });
            });
        }

        // Post body & character counter
        if (postBodyEl) {
            postBodyEl.value = data.post_body || '';
            updateCharCount();
        }

        // Hashtags
        if (hashtagsEl) {
            const tags = Array.isArray(data.hashtags) ? data.hashtags : ['#BusinessAI', '#Productivity'];
            hashtagsEl.innerHTML = tags.map(t => `<span class="social-tag-pill">${escapeHtml(t)}</span>`).join(' ');
        }

        // Best time & strategy tip
        if (bestTimeEl) bestTimeEl.textContent = data.best_time || 'Mid-morning (audience local time)';
        if (strategyTipEl) strategyTipEl.textContent = data.strategy_tip || 'Post with an engaging question to spark early comments.';
    }

    function updateCharCount() {
        if (!postBodyEl || !charCountEl) return;
        if (state.currentPost) {
            state.currentPost.post_body = postBodyEl.value;
        }
        const len = postBodyEl.value.length;
        const limit = state.currentPost?.platform_limit || 3000;
        charCountEl.textContent = `${len} / ${limit} characters`;
        charCountEl.style.color = len > limit ? '#ef4444' : '';
    }

    function escapeHtml(str) {
        if (!str) return '';
        return String(str).replace(/[&<>"']/g, s => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[s]);
    }

    async function generateSocialPost(e) {
        if (e) e.preventDefault();
        if (state.isGenerating) return;
        const topic = topicInput ? topicInput.value.trim() : '';
        if (!topic) {
            if (statusEl) {
                statusEl.textContent = 'Please provide a topic or core message.';
                statusEl.className = 'social-status-msg error';
            }
            return;
        }

        const platform = platformSelect ? platformSelect.value : 'linkedin';
        const tone = toneSelect ? toneSelect.value : 'professional';
        const goal = goalSelect ? goalSelect.value : 'engagement';
        const cta = ctaInput ? ctaInput.value.trim() : 'Drop your thoughts below!';

        state.isGenerating = true;
        if (generateBtn) {
            generateBtn.disabled = true;
            generateBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Generating Post & Hooks...';
        }
        if (statusEl) {
            statusEl.textContent = 'Crafting platform-tailored hooks, body copy, and hashtags...';
            statusEl.className = 'social-status-msg loading';
        }

        const session = await getSession();
        if (!session) {
            // Instant local generator for guests
            setTimeout(() => {
                const localPost = deterministicClientSocial(topic, platform, tone, goal, cta);
                renderPostPreview(localPost);
                window.JEVEXA_RENDER_USED_CREDITS_FOOTER?.(previewContainer, 0, {
                    id: 'socialCreditReceipt',
                    allowZero: true,
                    note: 'Local fallback engine'
                });
                state.isGenerating = false;
                if (generateBtn) {
                    generateBtn.disabled = false;
                    generateBtn.innerHTML = '<i class="fas fa-wand-magic-sparkles"></i> Generate Post Draft & Ideas';
                }
                if (statusEl) {
                    statusEl.textContent = 'Post draft and hook ideas ready (local draft — copy or schedule in the calendar below; no auto-publishing).';
                    statusEl.className = 'social-status-msg success';
                }
                window.showToast?.('Social post generated!');
            }, 300);
            return;
        }

        if (window.JEVEXA_CONNECTIVITY?.isOnline() === false || (typeof navigator !== 'undefined' && !navigator.onLine)) {
            const offlinePost = deterministicClientSocial(topic, platform, tone, goal, cta);
            renderPostPreview(offlinePost);
            window.JEVEXA_RENDER_USED_CREDITS_FOOTER?.(previewContainer, 0, {
                id: 'socialCreditReceipt',
                allowZero: true,
                note: 'Offline local engine (no charge)'
            });
            state.isGenerating = false;
            if (generateBtn) {
                generateBtn.disabled = false;
                generateBtn.innerHTML = '<i class="fas fa-wand-magic-sparkles"></i> Generate Post Draft & Ideas';
            }
            if (statusEl) {
                statusEl.textContent = 'You are currently offline — generated locally (0 credits charged). Reconnect for Cloud AI.';
                statusEl.className = 'social-status-msg info';
            }
            window.showToast?.('⚠️ You are currently offline. Reconnect to use Cloud Social AI.');
            return;
        }

        const requestId = generateUuid();
        const payload = {
            requestId,
            topic,
            platform,
            tone,
            goal,
            cta
        };

        const socialController = new AbortController();
        const socialTimeoutId = setTimeout(() => socialController.abort(), 35000);
        try {
            const res = await fetch('/api/social/generate', {
                method: 'POST',
                signal: socialController.signal,
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${session.access_token}`,
                    'Idempotency-Key': requestId
                },
                body: JSON.stringify(payload)
            });

            const result = await res.json().catch(() => ({}));
            if (!res.ok) {
                if (res.status === 402) {
                    window.JEVEXA_SHOW_UPGRADE_MODAL?.('Pro', 'Social Media Assistant credits');
                }
                const err = new Error(result.error || 'Failed to generate social media content.');
                err.status = res.status;
                err.unconfirmedSettlement = result?.unconfirmedSettlement === true;
                throw err;
            }

            document.getElementById('socialRetryAction')?.remove();
            window.JEVEXA_CONNECTIVITY?.reportSuccess?.();
            renderPostPreview(result.data);
            const usage = window.JEVEXA_EXTRACT_CREDIT_USAGE?.(result);
            const socialCharged = usage?.used ?? (Number.isInteger(result.charged_credits) ? result.charged_credits : (Number.isInteger(result.credits_used) ? result.credits_used : null));
            const socialRemaining = usage?.remaining ?? result.remaining_credits;
            window.JEVEXA_RENDER_USED_CREDITS_FOOTER?.(previewContainer, socialCharged, {
                id: 'socialCreditReceipt',
                remaining: socialRemaining,
                allowZero: true,
                tier: usage?.tier || result.tier
            });
            if (typeof socialRemaining === 'number') {
                window.JEVEXA_UPDATE_CREDIT_BALANCE?.(socialRemaining);
            }
            window.JEVEXA_CREDITS?.fetchBalance?.();
            window.JEVEXA_SYNC_WORKSPACE_CREDITS?.();

            if (statusEl) {
                const engineLabel = window.JEVEXA_SANITIZE_ENGINE_NAME?.(usage?.tier || result.tier || 'Core Engine') || 'Core Engine';
                const costText = socialCharged !== null && socialRemaining !== undefined
                    ? ` (${engineLabel}   Used credit: ${socialCharged}   Remaining credit: ${socialRemaining})`
                    : (socialCharged ? ` (${engineLabel}   Used credit: ${socialCharged})` : '');
                statusEl.textContent = `Post draft and viral hooks generated!${costText}`;
                statusEl.className = 'social-status-msg success';
            }
            window.showToast?.('Social post generated!');
        } catch (err) {
            window.JEVEXA_CLEAR_USED_CREDITS_FOOTER?.(previewContainer, 'socialCreditReceipt');
            const isTimeout = err?.name === 'AbortError';
            const errMsg = isTimeout
                ? 'Social Media AI timed out — no credits were deducted. Please retry.'
                : (err?.message || 'Social Media AI could not complete this request. No credits were deducted — please retry.');
            if (statusEl) {
                statusEl.textContent = errMsg;
                statusEl.className = 'social-status-msg error';
            }
            if (statusEl?.parentNode) {
                let retryWrap = document.getElementById('socialRetryAction');
                if (!retryWrap) {
                    retryWrap = document.createElement('div');
                    retryWrap.id = 'socialRetryAction';
                    retryWrap.className = 'content-retry-action';
                    retryWrap.innerHTML = '<button type="button" class="btn btn-secondary retry-btn"><i class="fas fa-rotate-right"></i> Retry Generation</button>';
                    statusEl.parentNode.insertBefore(retryWrap, statusEl.nextSibling);
                    bindSafe(retryWrap.querySelector('button'), 'click', () => {
                        retryWrap.remove();
                        generateSocialPost();
                    });
                }
            }
            window.showToast?.(errMsg);
        } finally {
            clearTimeout(socialTimeoutId);
            state.isGenerating = false;
            if (generateBtn) {
                generateBtn.disabled = false;
                generateBtn.innerHTML = '<i class="fas fa-wand-magic-sparkles"></i> Generate Post Draft & Ideas';
            }
        }
    }

    function addToCalendar() {
        const content = postBodyEl ? postBodyEl.value.trim() : '';
        if (!state.currentPost || !content) {
            window.showToast?.('Generate or enter post copy before scheduling.');
            if (statusEl) {
                statusEl.textContent = 'Enter or generate post copy before adding to the calendar.';
                statusEl.className = 'social-status-msg error';
            }
            return;
        }

        const platform = state.currentPost.platform || 'linkedin';
        // Honour the date the user picked (local YYYY-MM-DD from the date
        // input); fall back to tomorrow. Never derive the date from the
        // number of existing drafts.
        const picked = scheduleDateInput?.value || '';
        const scheduledFor = /^\d{4}-\d{2}-\d{2}$/.test(picked) ? picked : localDateKeyPlusDays(1);
        const entry = {
            id: generateUuid(),
            platform,
            content,
            scheduledFor,
            status: 'Scheduled',
            is_sample: false
        };

        state.scheduledCalendar.push(entry);
        saveCachedCalendar();
        renderCalendar();
        window.showToast?.(`Post added to Content Calendar for ${entry.scheduledFor} (${platform.toUpperCase()})!`);
        if (statusEl) {
            statusEl.textContent = `Added draft to calendar for ${entry.scheduledFor}.`;
            statusEl.className = 'social-status-msg success';
        }
    }

    function renderCalendar() {
        if (!calendarGrid) return;
        calendarGrid.innerHTML = '';

        const isMonth = state.calendarView === 'month';
        const count = isMonth ? 28 : 7;
        const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

        calendarGrid.classList.toggle('is-month-grid', isMonth);

        for (let index = 0; index < count; index++) {
            const dayCard = document.createElement('div');
            dayCard.className = `social-cal-day glass${isMonth ? ' is-month-cell' : ''}`;
            const slotKeyDate = new Date(); slotKeyDate.setDate(slotKeyDate.getDate() + index);
            const dayPosts = state.scheduledCalendar.filter(p => p.scheduledFor === localDateKey(slotKeyDate));
            const slotDate = new Date(); slotDate.setDate(slotDate.getDate() + index);
            const dayLabel = `${dayNames[slotDate.getDay()]} ${slotDate.getDate()}/${slotDate.getMonth() + 1}`;

            dayCard.innerHTML = `
                <div class="social-cal-day-header" style="display:flex; justify-content:space-between; margin-bottom:6px;">
                    <strong>${dayLabel}</strong>
                    <span class="social-cal-date" style="font-size:11px; color:#94a3b8;">${index === 0 ? 'Today' : '+' + index + 'd'}${dayPosts.length > 1 ? ` \u00b7 ${dayPosts.length} drafts` : ''}</span>
                </div>
                <div class="social-cal-day-body" style="display:flex; flex-direction:column; gap:6px;">
                    ${dayPosts.length ? dayPosts.map(scheduledPost => `
                        <div class="social-cal-entry status-${escapeHtml(String(scheduledPost.status || 'Draft').toLowerCase())}" style="padding:6px 8px; border-radius:6px; background:rgba(168,85,247,0.15); border:1px solid rgba(168,85,247,0.3);">
                            <span class="social-cal-platform" style="font-size:11px; font-weight:700; color:#c084fc;"><i class="fab fa-${escapeHtml(scheduledPost.platform)}"></i> ${escapeHtml(scheduledPost.platform)}${scheduledPost.is_sample ? ' <span class="social-cal-sample" style="color:#fbbf24;">(Sample)</span>' : ''}</span>
                            <p class="social-cal-snippet" style="font-size:11.5px; margin:4px 0 0; line-height:1.3; color:#f1f5f9;">${escapeHtml(String(scheduledPost.content || '').slice(0, isMonth ? 45 : 75))}...</p>
                        </div>
                    `).join('') : '<span class="social-cal-empty" style="font-size:11px; color:#64748b;">No post scheduled</span>'}
                </div>
            `;
            calendarGrid.appendChild(dayCard);
        }
    }

    let initialized = false;
    function init() {
        if (initialized) return;
        initialized = true;
        bindSafe(backBtn, 'click', () => window.JEVEXA_STUDIO?.closeWorkspaces?.());
        bindSafe(closeBtn, 'click', () => window.JEVEXA_STUDIO?.closeWorkspaces?.());
        bindSafe(form, 'submit', generateSocialPost);
        if (scheduleDateInput && !scheduleDateInput.value) {
            scheduleDateInput.min = localDateKey();
            scheduleDateInput.value = localDateKeyPlusDays(1);
        }

        if (postBodyEl) {
            postBodyEl.addEventListener('input', updateCharCount);
        }

        // View toggle (Week vs Month)
        if (calendarViewWeekBtn) {
            bindSafe(calendarViewWeekBtn, 'click', () => {
                state.calendarView = 'week';
                calendarViewWeekBtn.classList.add('active');
                calendarViewWeekBtn.setAttribute('aria-selected', 'true');
                calendarViewMonthBtn?.classList.remove('active');
                calendarViewMonthBtn?.setAttribute('aria-selected', 'false');
                renderCalendar();
            });
        }
        if (calendarViewMonthBtn) {
            bindSafe(calendarViewMonthBtn, 'click', () => {
                state.calendarView = 'month';
                calendarViewMonthBtn.classList.add('active');
                calendarViewMonthBtn.setAttribute('aria-selected', 'true');
                calendarViewWeekBtn?.classList.remove('active');
                calendarViewWeekBtn?.setAttribute('aria-selected', 'false');
                renderCalendar();
            });
        }

        // Preset selector
        if (presetSelect) {
            bindSafe(presetSelect, 'change', () => {
                const p = PRESETS[presetSelect.value];
                if (p) {
                    if (topicInput) topicInput.value = p.topic;
                    if (platformSelect) platformSelect.value = p.platform;
                    if (toneSelect) toneSelect.value = p.tone;
                    if (goalSelect) goalSelect.value = p.goal;
                    if (ctaInput) ctaInput.value = p.cta;
                    const preview = deterministicClientSocial(p.topic, p.platform, p.tone, p.goal, p.cta);
                    renderPostPreview(preview);
                    if (statusEl) {
                        statusEl.textContent = `Loaded preset "${presetSelect.value.replace(/_/g, ' ')}". Ready to generate or edit.`;
                        statusEl.className = 'social-status-msg info';
                    }
                }
            });
            // Do not prefill a preset topic/CTA: a leftover JEVEXA promo
            // closing note must never leak into a user's own post.
        }

        // Copy Post
        bindSafe(copyPostBtn, 'click', async () => {
            if (!postBodyEl) return;
            const tags = (state.currentPost?.hashtags || []).join(' ').trim();
            const fullContent = [postBodyEl.value.trim(), tags].filter(Boolean).join('\n\n');
            if (!fullContent) {
                window.showToast?.('Generate or enter post copy first.');
                return;
            }
            const ok = typeof window.JEVEXA_COPY_TO_CLIPBOARD === 'function'
                ? await window.JEVEXA_COPY_TO_CLIPBOARD(fullContent, {
                    button: copyPostBtn,
                    copiedHtml: '<i class="fas fa-check"></i> Copied!',
                    toastMessage: 'Post draft copied to clipboard'
                })
                : await (async () => {
                    try {
                        await navigator.clipboard.writeText(fullContent);
                        window.showToast?.('Post draft copied to clipboard');
                        return true;
                    } catch {
                        return false;
                    }
                })();
            if (statusEl) {
                statusEl.textContent = ok ? 'Post copied to clipboard.' : 'Copy failed \u2014 select the post text and copy it manually.';
                statusEl.className = ok ? 'social-status-msg success' : 'social-status-msg error';
            }
            if (!ok) window.showToast?.('Copy failed \u2014 copy the post text manually.');
        });

        // Export Draft directly
        if (exportDraftBtn) {
            bindSafe(exportDraftBtn, 'click', () => {
                if (!postBodyEl) return;
                const fullContent = `${postBodyEl.value}\n\nHashtags: ${(state.currentPost?.hashtags || []).join(' ')}\n\nSuggested Posting Window: ${bestTimeEl?.textContent || 'Peak engagement window'}`;
                const filename = `Social_Draft_${platformSelect?.value || 'post'}_${localDateKey()}.txt`;
                downloadFile(filename, fullContent, 'text/plain;charset=utf-8;');
                window.showToast?.('Draft exported as text file!');
                if (statusEl) {
                    statusEl.textContent = `Draft exported to ${filename}.`;
                    statusEl.className = 'social-status-msg success';
                }
            });
        }

        // Reactive Platform change
        if (platformSelect) {
            bindSafe(platformSelect, 'change', () => {
                const limits = { twitter: 280, threads: 500, linkedin: 3000, instagram: 2200, facebook: 63206 };
                const plat = platformSelect.value;
                if (state.currentPost) {
                    state.currentPost.platform = plat;
                    state.currentPost.platform_limit = limits[plat] || 2200;
                }
                updateCharCount();
                if (statusEl) {
                    statusEl.textContent = `Target platform switched to ${plat.toUpperCase()} (limit: ${limits[plat] || 2200} chars).`;
                    statusEl.className = 'social-status-msg info';
                }
            });
        }

        // Add to calendar
        bindSafe(addToCalendarBtn, 'click', addToCalendar);

        // Calendar export actions
        bindSafe(exportCalendarCsvBtn, 'click', () => {
            if (!state.scheduledCalendar.length) {
                window.showToast?.('No scheduled posts to export. Add drafts to calendar first.');
                return;
            }
            const headers = ['Platform', 'Date', 'Status', 'Content'];
            const csvCell = (val) => { const t = String(val ?? ''); return '"' + (/^[=+\-@\t\r]/.test(t) ? "'" + t : t).replace(/"/g, '""') + '"'; };
            const rows = state.scheduledCalendar.map(c => [
                csvCell(c.platform),
                csvCell(c.scheduledFor),
                csvCell(c.status),
                csvCell(c.content || '')
            ].join(','));
            const csv = [headers.join(','), ...rows].join('\n');
            downloadFile(`Jevexa_Content_Calendar_${localDateKey()}.csv`, '\uFEFF' + csv, 'text/csv;charset=utf-8;');
            window.showToast?.('Content Calendar exported to CSV!');
        });

        bindSafe(exportCalendarJsonBtn, 'click', () => {
            if (!state.scheduledCalendar.length) {
                window.showToast?.('No scheduled posts to export. Add drafts to calendar first.');
                return;
            }
            downloadFile(`Jevexa_Content_Calendar_${localDateKey()}.json`, JSON.stringify(state.scheduledCalendar, null, 2), 'application/json');
            window.showToast?.('Content Calendar exported to JSON!');
        });

        // Initial default render
        if (!state.currentPost) {
            renderPostPreview(DEFAULT_POST);
        }
        renderCalendar();
    }

    window.JEVEXA_SOCIAL = {
        init,
        normalizeCalendarEntry,
        loadCachedCalendar,
        generatePost: generateSocialPost,
        addToCalendar,
        renderCalendar,
        renderPostPreview,
        resetOnLogout: () => {
            state.isGenerating = false;
            state.scheduledCalendar = [];
            try { localStorage.removeItem('jevexa_social_calendar_cache'); } catch (_) {}
            window.JEVEXA_CLEAR_USED_CREDITS_FOOTER?.(previewContainer, 'socialCreditReceipt');
            if (statusEl) { statusEl.textContent = ''; statusEl.className = 'social-status-msg'; }
            renderPostPreview(DEFAULT_POST);
            renderCalendar();
        }
    };

    window.addEventListener('jevexa:auth-changed', event => {
        const next = event.detail?.user?.id || 'guest';
        if (next === workspaceOwner) return;
        workspaceOwner = next;
        window.JEVEXA_SOCIAL.resetOnLogout();
        state.scheduledCalendar = loadCachedCalendar() || [];
        renderCalendar();
    });

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
