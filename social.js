import {
    extractSocialCues, buildLocalSocialDraft, canonicalSocialPlatform,
    socialPlatformLimit, socialHashtagCap, capSocialHashtags, countSocialChars,
    composedSocialText, normalizeSocialHooks, validateScheduleDate,
    buildCalendarEntry, calendarEntryComposed, isDuplicateCalendarEntry,
    removeCalendarEntry, updateCalendarEntry, calendarCsvText,
    applyHookToBody, socialDraftUseState, serializeSocialDraft, parseSocialDraft,
    SOCIAL_TOPIC_MAX, SOCIAL_CTA_MAX
} from './social-copy.mjs';
import { initSocialStudio } from './social-studio.js';
/**
 * JEVEXA AI Studio - Social Media Assistant Workspace Controller
 * Handles viral hooks generation, platform-optimized post drafts, hashtag sets,
 * optimal posting times, interactive Content Calendar (Week & Month views), and schedule export.
 * r150: sample inertness, composed character counting against canonical
 * platform limits, full-copy calendar with edit/delete/dedupe, draft
 * autosave/restore, honest timeout/settlement messaging with a stable
 * idempotency requestId per generation intent, Roman Urdu/Urdu local
 * fallback (shared with the server via social-copy.mjs).
 */
(() => {
    'use strict';

    let workspaceOwner = window.JEVEXA_WORKSPACE_OWNER?.() || 'guest';
    const scopedKey = key => `${key}:${workspaceOwner}`;

    if (window.JEVEXA_SOCIAL) return; // single authoritative calendar handler

    const t = (source, params) => (typeof window.JEVEXA_I18N?.t === 'function'
        ? window.JEVEXA_I18N.t(source, params) : source);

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
    const DRAFT_STORAGE_KEY = 'jevexa_social_draft_cache';

    // Local calendar date (YYYY-MM-DD) — never UTC-derived, which shifts
    // the date back a day in Asia/Karachi mornings.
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
        const hashtags = Array.isArray(entry.hashtags)
            ? entry.hashtags.filter(tag => typeof tag === 'string') : [];
        const content = String(entry.content || '');
        return {
            id: entry.id || generateUuid(),
            platform: String(entry.platform || 'linkedin').toLowerCase(),
            content,
            hashtags,
            composed_content: typeof entry.composed_content === 'string' && entry.composed_content.trim()
                ? entry.composed_content
                : [content.trim(), hashtags.join(' ')].filter(Boolean).join('\n\n'),
            scheduledFor: dateMatch[1],
            scheduledTime: /^\d{2}:\d{2}$/.test(String(entry.scheduledTime || '')) ? String(entry.scheduledTime) : '',
            cta: String(entry.cta || ''),
            best_time: String(entry.best_time || ''),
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

    function sampleCalendar() {
        return [
            buildCalendarEntry({
                id: 'cal_1', platform: 'linkedin',
                body: 'Launching an AI tool stack should accelerate your team, not create more friction. Here is how we solved unified credit wallet metering across 10 business tools...',
                hashtags: ['#BusinessAI', '#Productivity'],
                scheduledFor: localDateKeyPlusDays(1), status: 'Scheduled', isSample: true
            }),
            buildCalendarEntry({
                id: 'cal_2', platform: 'twitter',
                body: 'Stop paying 6 different AI subscriptions. Unified credit wallet metering is the future of enterprise software efficiency.',
                hashtags: ['#SaaS'],
                scheduledFor: localDateKeyPlusDays(3), status: 'Draft', isSample: true
            })
        ];
    }

    const state = {
        currentPost: null,
        scheduledCalendar: loadCachedCalendar() || sampleCalendar(),
        calendarView: 'week',
        isGenerating: false,
        editingCalendarId: null,
        // Stable idempotency: one requestId per generation intent, reused
        // on retry after timeout/unconfirmed settlement (never double-charge).
        pendingRequest: null,
        undoSnapshot: null,
        lastGeneratedBody: '',
        sampleConverted: false
    };

    // DOM Elements
    const backBtn = document.getElementById('socialBackToStudio');
    const closeBtn = document.getElementById('socialWorkspaceClose');

    const form = document.getElementById('socialForm');
    const topicInput = document.getElementById('socialTopic');
    const topicCountEl = document.getElementById('socialTopicCount');
    const platformSelect = document.getElementById('socialPlatform');
    const toneSelect = document.getElementById('socialTone');
    const goalSelect = document.getElementById('socialGoal');
    const ctaInput = document.getElementById('socialCta');
    const ctaCountEl = document.getElementById('socialCtaCount');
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
    const scheduleTimeInput = document.getElementById('socialScheduleTime');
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
        // Pre-filled preview only: always labelled "Sample" in the UI until
        // the user generates their own draft. Inert: Copy/Export/Calendar
        // are blocked while the body is still the untouched sample.
        is_sample: true,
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
    DEFAULT_POST.sample_body = DEFAULT_POST.post_body;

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

    function setStatus(message, kind = 'info') {
        if (!statusEl) return;
        statusEl.textContent = message;
        statusEl.className = `social-status-msg ${kind}`;
    }

    // An explicit weekday in the brief (e.g. "opens Saturday") wins over the
    // generic platform best-time: swap the suggested day, keep the time hint.
    function respectExplicitWeekday(bestTime, topic) {
        const day = extractSocialCues(topic || '').dayPhrase.replace(/s$/, '');
        if (!day) return bestTime;
        const current = String(bestTime || '').trim();
        if (new RegExp(`\b${day}\b`, 'i').test(current)) return current;
        const hint = current
            .replace(/^(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)(?:\s*(?:&|and|-|–|—|to)\s*(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun))?\b\s*/i, '')
            .replace(/^(?:weekdays?|weekends?|mid-?week)\b\s*/i, '')
            .trim();
        return hint ? `${day} ${hint.charAt(0).toLowerCase()}${hint.slice(1)}` : `${day} mid-morning (audience local time)`;
    }

    function deterministicClientSocial(topic, platform, tone, goal, cta) {
        // Shared generator (social-copy.mjs) — identical logic on the server.
        // Honest labelling: a basic local template draft, not a cloud AI
        // result, so its quality score is capped accordingly.
        const draft = buildLocalSocialDraft(topic, platform, tone, goal, cta);
        const bestTime = draft.best_time;
        return {
            ...draft,
            best_time: respectExplicitWeekday(bestTime, topic),
            quality_score: 50,
            quality_label: 'Basic'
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
            ? data.hashtags.filter(tag => !/^#?jevexa/i.test(String(tag).trim()))
            : data.hashtags;
        if (!changed && hashtags === data.hashtags) return data;
        if (Array.isArray(hashtags) && hashtags.length !== (data.hashtags || []).length) changed = true;
        return changed ? { ...data, post_body: lines.join('\n').replace(/\s+$/, ''), hashtags } : data;
    }

    // --- Draft autosave / restore (user-scoped) ---------------------------
    function currentDraftSnapshot() {
        return {
            topic: topicInput?.value || '',
            platform: state.currentPost?.platform || platformSelect?.value || 'linkedin',
            tone: toneSelect?.value || 'professional',
            goal: goalSelect?.value || 'engagement',
            cta: ctaInput?.value || '',
            post_body: postBodyEl?.value || '',
            hashtags: state.currentPost?.hashtags || [],
            hooks: state.currentPost?.hooks || [],
            best_time: state.currentPost?.best_time || '',
            strategy_tip: state.currentPost?.strategy_tip || '',
            is_sample: state.currentPost?.is_sample === true
                && (postBodyEl?.value || '').trim() === String(state.currentPost?.sample_body || '').trim()
        };
    }

    function saveDraft() {
        try {
            const snapshot = currentDraftSnapshot();
            if (!snapshot.topic.trim() && !snapshot.post_body.trim()) return;
            if (snapshot.is_sample && !snapshot.topic.trim()) return; // never persist the untouched sample
            localStorage.setItem(scopedKey(DRAFT_STORAGE_KEY), serializeSocialDraft(snapshot));
        } catch (_) {}
    }

    function loadDraft() {
        try {
            return parseSocialDraft(localStorage.getItem(scopedKey(DRAFT_STORAGE_KEY)));
        } catch (_) {
            return null;
        }
    }

    function restoreDraft(draft) {
        if (!draft) return false;
        if (topicInput) topicInput.value = draft.topic || '';
        if (platformSelect) platformSelect.value = draft.platform;
        if (toneSelect) toneSelect.value = draft.tone;
        if (goalSelect) goalSelect.value = draft.goal;
        if (ctaInput) ctaInput.value = draft.cta || '';
        updateInputCounters();
        if (draft.post_body) {
            renderPostPreview({
                platform: draft.platform,
                platform_limit: socialPlatformLimit(draft.platform),
                post_body: draft.post_body,
                hashtags: draft.hashtags,
                hooks: draft.hooks,
                best_time: draft.best_time,
                strategy_tip: draft.strategy_tip,
                is_sample: draft.is_sample === true,
                sample_body: draft.is_sample ? draft.post_body : undefined
            });
        }
        return true;
    }

    function snapshotForUndo() {
        state.undoSnapshot = currentDraftSnapshot();
        showUndoButton();
    }

    function showUndoButton() {
        if (!statusEl?.parentNode) return;
        let wrap = document.getElementById('socialUndoAction');
        if (!wrap) {
            wrap = document.createElement('div');
            wrap.id = 'socialUndoAction';
            wrap.className = 'content-retry-action';
            wrap.innerHTML = '<button type="button" class="btn btn-secondary retry-btn"><i class="fas fa-rotate-left"></i> Undo — restore previous draft</button>';
            statusEl.parentNode.insertBefore(wrap, statusEl.nextSibling);
            bindSafe(wrap.querySelector('button'), 'click', () => {
                if (state.undoSnapshot) {
                    restoreDraft(parseSocialDraft(serializeSocialDraft(state.undoSnapshot)));
                    setStatus(t('Previous draft restored.'), 'success');
                    saveDraft();
                }
                wrap.remove();
            });
        }
    }

    function draftIsEdited() {
        const body = (postBodyEl?.value || '').trim();
        if (!body) return false;
        if (state.currentPost?.is_sample === true) {
            return body !== String(state.currentPost.sample_body || '').trim();
        }
        return body !== String(state.lastGeneratedBody || '').trim();
    }

    async function confirmOverwrite(actionLabel) {
        if (!draftIsEdited()) return true;
        // In-app confirmation (never a native blocking dialog); if the
        // confirm UI is unavailable, keep the edited draft (fail safe).
        if (typeof window.JEVEXA_CONFIRM !== 'function') return false;
        return window.JEVEXA_CONFIRM({
            title: t('Replace edited draft?'),
            message: t('You have edited the current draft. {action} will replace it. Continue?', { action: actionLabel }),
            confirmText: t('Replace Draft'),
            danger: false,
            iconClass: 'fa-pen-to-square'
        });
    }

    function renderPostPreview(rawData) {
        const stripped = stripInjectedPromo(rawData);
        const platform = canonicalSocialPlatform(stripped.platform || platformSelect?.value);
        const data = {
            ...stripped,
            platform,
            platform_limit: socialPlatformLimit(platform),
            hooks: normalizeSocialHooks(stripped.hooks),
            hashtags: capSocialHashtags(stripped.hashtags || [], platform)
        };
        state.currentPost = data;
        state.lastGeneratedBody = data.post_body || '';
        state.sampleConverted = false;
        if (previewContainer) previewContainer.hidden = false;
        const sampleBadge = document.getElementById('socialSampleBadge');
        if (sampleBadge) sampleBadge.hidden = data.is_sample !== true;

        // Render Hooks (object {text,label} and string shapes both work)
        if (hooksContainer) {
            hooksContainer.innerHTML = '';
            const hooks = data.hooks;
            if (!hooks.length) {
                const empty = document.createElement('p');
                empty.className = 'social-hooks-empty';
                empty.textContent = t('No opening angle ideas for this draft yet — generate again to get hook variations.');
                hooksContainer.appendChild(empty);
            }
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

            hooksContainer.querySelectorAll('.social-use-hook-btn').forEach(btn => {
                btn.addEventListener('click', (e) => {
                    const idx = Number(e.currentTarget.dataset.hookIndex);
                    const selectedHook = data.hooks[idx];
                    if (selectedHook && postBodyEl) {
                        postBodyEl.value = applyHookToBody(postBodyEl.value, selectedHook.text);
                        if (state.currentPost) {
                            state.currentPost.post_body = postBodyEl.value;
                        }
                        handleBodyEdited();
                        postBodyEl.focus();
                        window.showToast?.(t('Hook #{n} applied to post draft!', { n: idx + 1 }));
                    }
                });
            });
        }

        if (postBodyEl) {
            postBodyEl.value = data.post_body || '';
            updateCharCount();
        }

        renderHashtags();
        if (bestTimeEl) {
            bestTimeEl.textContent = respectExplicitWeekday(data.best_time || 'Mid-morning (audience local time)', topicInput?.value || '')
                + ` (${t('generic suggestion')})`;
        }
        if (strategyTipEl) strategyTipEl.textContent = data.strategy_tip || 'Post with an engaging question to spark early comments.';
    }

    function renderHashtags() {
        if (!hashtagsEl) return;
        const tags = state.currentPost?.hashtags || [];
        hashtagsEl.innerHTML = tags.length
            ? tags.map(tag => `<span class="social-tag-pill">${escapeHtml(tag)}</span>`).join(' ')
            : `<span class="social-no-hashtags">${escapeHtml(t('None'))}</span>`;
    }

    function updateCharCount() {
        if (!postBodyEl || !charCountEl) return;
        if (state.currentPost) {
            state.currentPost.post_body = postBodyEl.value;
        }
        const platform = canonicalSocialPlatform(state.currentPost?.platform || platformSelect?.value);
        const limit = socialPlatformLimit(platform);
        // Count the COMPOSED copy (body + hashtags) the user will paste,
        // grapheme/emoji-aware, X URLs = 23.
        const composed = composedSocialText(postBodyEl.value, state.currentPost?.hashtags || []);
        const len = countSocialChars(composed, platform);
        const over = len > limit;
        charCountEl.textContent = over
            ? `${len} / ${limit} characters — over the ${platform} limit (includes hashtags)`
            : `${len} / ${limit} characters (includes hashtags)`;
        charCountEl.style.color = over ? '#ef4444' : '';
        charCountEl.classList.toggle('is-over-limit', over);
    }

    function updateInputCounters() {
        if (topicCountEl && topicInput) {
            topicCountEl.textContent = `${topicInput.value.length} / ${SOCIAL_TOPIC_MAX}`;
        }
        if (ctaCountEl && ctaInput) {
            ctaCountEl.textContent = `${ctaInput.value.length} / ${SOCIAL_CTA_MAX}`;
        }
    }

    function escapeHtml(str) {
        if (!str) return '';
        return String(str).replace(/[&<>"']/g, s => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[s]);
    }

    // Manual edit of the sample converts it to the user's own draft and
    // drops the sample hashtags/hooks so they can never leak into copy.
    function handleBodyEdited() {
        const post = state.currentPost;
        if (post?.is_sample === true && !state.sampleConverted
            && (postBodyEl?.value || '').trim() !== String(post.sample_body || '').trim()) {
            state.sampleConverted = true;
            post.is_sample = false;
            post.hashtags = [];
            post.hooks = [];
            const sampleBadge = document.getElementById('socialSampleBadge');
            if (sampleBadge) sampleBadge.hidden = true;
            if (hooksContainer) hooksContainer.innerHTML = '';
            renderHashtags();
            setStatus(t('Sample edited — this is now your own draft (sample hashtags removed).'), 'info');
        }
        updateCharCount();
        saveDraft();
    }

    function guardUsableDraft() {
        const use = socialDraftUseState(state.currentPost, postBodyEl?.value || '');
        if (use.allowed) return use;
        const message = use.reason === 'sample'
            ? t('This is the sample draft — generate your own post or edit the text first.')
            : t('Generate or enter post copy first.');
        window.showToast?.(message);
        setStatus(message, 'error');
        statusEl?.focus?.();
        return null;
    }

    function finishGenerating() {
        state.isGenerating = false;
        if (generateBtn) {
            generateBtn.disabled = false;
            generateBtn.innerHTML = '<i class="fas fa-wand-magic-sparkles"></i> Generate Post Draft & Ideas';
        }
    }

    function renderLocalDraft(topic, platform, tone, goal, cta, statusMessage, kind = 'success') {
        const localPost = deterministicClientSocial(topic, platform, tone, goal, cta);
        renderPostPreview(localPost);
        window.JEVEXA_RENDER_USED_CREDITS_FOOTER?.(previewContainer, 0, {
            id: 'socialCreditReceipt',
            allowZero: true,
            engineLabel: 'Local fallback (basic template)'
        });
        finishGenerating();
        setStatus(statusMessage, kind);
        saveDraft();
        window.showToast?.(t('Social post generated!'));
    }

    async function generateSocialPost(e) {
        if (e) e.preventDefault();
        if (state.isGenerating) return;
        const topic = topicInput ? topicInput.value.trim() : '';
        if (!extractSocialCues(topic).clean) {
            setStatus(t('Please provide a topic or core message.'), 'error');
            statusEl?.focus?.();
            return;
        }
        if (!await confirmOverwrite(t('Generating a new post'))) return;
        snapshotForUndo();

        const platform = platformSelect ? platformSelect.value : 'linkedin';
        const tone = toneSelect ? toneSelect.value : 'professional';
        const goal = goalSelect ? goalSelect.value : 'engagement';
        const cta = ctaInput ? ctaInput.value.trim() : '';

        state.isGenerating = true;
        if (generateBtn) {
            generateBtn.disabled = true;
            generateBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Generating Post & Hooks...';
        }
        setStatus(t('Crafting platform-tailored hooks, body copy, and hashtags...'), 'loading');

        const session = await getSession();
        if (!session) {
            const wasSignedIn = workspaceOwner !== 'guest';
            setTimeout(() => {
                renderLocalDraft(topic, platform, tone, goal, cta, wasSignedIn
                    ? t('Your session has expired — sign in again for Cloud AI. Basic local fallback draft ready (0 credits).')
                    : t('Basic local fallback draft ready (0 credits — copy or schedule in the calendar below; no auto-publishing).'),
                    wasSignedIn ? 'info' : 'success');
            }, 300);
            return;
        }

        if (window.JEVEXA_CONNECTIVITY?.isOnline() === false || (typeof navigator !== 'undefined' && !navigator.onLine)) {
            renderLocalDraft(topic, platform, tone, goal, cta,
                t('You are currently offline — generated locally (0 credits charged). Reconnect for Cloud AI.'), 'info');
            window.showToast?.(t('You are currently offline. Reconnect to use Cloud Social AI.'));
            return;
        }

        // Stable idempotency key per generation intent: retrying the same
        // topic/settings reuses it, so a lost response can never double-charge.
        const fingerprint = [topic, platform, tone, goal, cta].join('|');
        if (!state.pendingRequest || state.pendingRequest.fingerprint !== fingerprint) {
            state.pendingRequest = { requestId: generateUuid(), fingerprint };
        }
        const requestId = state.pendingRequest.requestId;
        const payload = {
            requestId,
            topic,
            platform,
            tone,
            goal,
            cta,
            customSettings: { language: window.JEVEXA_I18N?.getLanguage?.() || 'auto' }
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
                const err = new Error(result.error || 'Failed to generate social media content.');
                err.status = res.status;
                err.code = result.code || '';
                err.unconfirmedSettlement = result?.unconfirmedSettlement === true;
                err.creditsDeducted = Number.isFinite(result.creditsDeducted)
                    ? result.creditsDeducted
                    : (Number.isFinite(result.charged_credits) ? result.charged_credits : null);
                throw err;
            }

            state.pendingRequest = null;
            document.getElementById('socialRetryAction')?.remove();
            window.JEVEXA_CONNECTIVITY?.reportSuccess?.();
            renderPostPreview(result.data);
            const usage = window.JEVEXA_EXTRACT_CREDIT_USAGE?.(result);
            const socialCharged = usage?.used ?? (Number.isFinite(result.charged_credits) ? result.charged_credits : (Number.isFinite(result.credits_used) ? result.credits_used : null));
            const socialRemaining = usage?.remaining ?? result.remaining_credits;
            const isBasicResult = result.data?.is_local_fallback === true || result.generation_mode === 'local_fallback';
            window.JEVEXA_RENDER_USED_CREDITS_FOOTER?.(previewContainer, socialCharged, {
                id: 'socialCreditReceipt',
                remaining: socialRemaining,
                allowZero: true,
                tier: usage?.tier || result.tier,
                engineLabel: isBasicResult ? 'Local fallback (basic template)' : undefined
            });
            if (typeof socialRemaining === 'number') {
                window.JEVEXA_UPDATE_CREDIT_BALANCE?.(socialRemaining);
            }
            window.JEVEXA_CREDITS?.fetchBalance?.();
            window.JEVEXA_SYNC_WORKSPACE_CREDITS?.();
            saveDraft();

            const isBasic = result.data?.is_local_fallback === true || result.generation_mode === 'local_fallback';
            const hooksCount = normalizeSocialHooks(result.data?.hooks).length;
            if (isBasic) {
                setStatus(t('Basic local template draft ready (0 credits — Cloud AI was not used).'), 'info');
            } else {
                const engineLabel = window.JEVEXA_SANITIZE_ENGINE_NAME?.(usage?.tier || result.tier || 'Jevexa Fast') || 'Jevexa Fast';
                const costText = socialCharged !== null && socialRemaining !== undefined
                    ? ` (${engineLabel}   Used credit: ${socialCharged}   Remaining credit: ${socialRemaining})`
                    : (socialCharged ? ` (${engineLabel}   Used credit: ${socialCharged})` : '');
                const truncatedNote = result.data?.truncated
                    ? ` ${t('Trimmed to fit the {platform} limit.', { platform })}` : '';
                setStatus(hooksCount
                    ? `${t('Post draft and opening hooks generated!')}${costText}${truncatedNote}`
                    : `${t('Post draft generated (no hook variations returned this time).')}${costText}${truncatedNote}`,
                    'success');
            }
            if (window.innerWidth > 768) postBodyEl?.focus?.();
            window.showToast?.(t('Social post generated!'));
        } catch (err) {
            window.JEVEXA_CLEAR_USED_CREDITS_FOOTER?.(previewContainer, 'socialCreditReceipt');
            const isTimeout = err?.name === 'AbortError';
            const isNetwork = err instanceof TypeError;
            const unconfirmed = isTimeout || isNetwork || err?.unconfirmedSettlement === true;
            let errMsg;
            if (err?.status === 402) {
                // Insufficient credits is a balance problem, not a forced
                // Pro upgrade: point at Boost top-ups as well as plans.
                state.pendingRequest = null;
                errMsg = t('Not enough credits for this generation. Add a Boost top-up or upgrade your plan, then try again.');
            } else if (err?.status === 401) {
                state.pendingRequest = null;
                errMsg = t('Your session has expired — sign in again for Cloud AI.');
            } else if (unconfirmed) {
                // Honest settlement state: never claim "no credits deducted"
                // when the server may still have settled after the abort.
                errMsg = t('We could not confirm whether credits were deducted. Checking your balance — please check your credit history before retrying. Retry uses the same request, so you will not be charged twice for this draft.');
                window.JEVEXA_CREDITS?.fetchBalance?.();
                window.JEVEXA_SYNC_WORKSPACE_CREDITS?.();
            } else if (err?.creditsDeducted === 0) {
                state.pendingRequest = null;
                errMsg = err?.message || t('Social Media AI could not complete this request. No credits were deducted — please retry.');
            } else {
                errMsg = err?.message || t('Social Media AI could not complete this request. Please check your credit balance, then retry.');
            }
            setStatus(errMsg, 'error');
            statusEl?.focus?.();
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
            finishGenerating();
        }
    }

    function addToCalendar() {
        if (!guardUsableDraft()) return;
        const content = postBodyEl ? postBodyEl.value.trim() : '';
        const platform = canonicalSocialPlatform(state.currentPost?.platform || platformSelect?.value);
        // Honour the date the user picked (local YYYY-MM-DD from the date
        // input); fall back to tomorrow. Never derive the date from the
        // number of existing drafts.
        const picked = scheduleDateInput?.value || '';
        const scheduledFor = /^\d{4}-\d{2}-\d{2}$/.test(picked) ? picked : localDateKeyPlusDays(1);
        const validation = validateScheduleDate(scheduledFor, localDateKey(), 365);
        if (!validation.ok) {
            const message = validation.error === 'past'
                ? t('That date is in the past — pick today or a future date.')
                : validation.error === 'too_far'
                    ? t('That date is more than a year ahead — pick a date within the next 365 days.')
                    : t('Please pick a valid schedule date.');
            window.showToast?.(message);
            setStatus(message, 'error');
            scheduleDateInput?.focus?.();
            return;
        }
        const entry = buildCalendarEntry({
            id: state.editingCalendarId || generateUuid(),
            platform,
            body: content,
            hashtags: state.currentPost?.hashtags || [],
            scheduledFor,
            scheduledTime: scheduleTimeInput?.value || '',
            cta: ctaInput?.value?.trim() || state.currentPost?.call_to_action || '',
            bestTime: state.currentPost?.best_time || '',
            status: 'Scheduled',
            isSample: false
        });

        if (state.editingCalendarId) {
            const others = state.scheduledCalendar.filter(item => item.id !== state.editingCalendarId);
            if (isDuplicateCalendarEntry(others, entry)) {
                const message = t('An identical draft is already in the calendar for that date.');
                window.showToast?.(message);
                setStatus(message, 'info');
                return;
            }
            state.scheduledCalendar = updateCalendarEntry(state.scheduledCalendar, state.editingCalendarId, entry);
            state.editingCalendarId = null;
            if (addToCalendarBtn) addToCalendarBtn.innerHTML = '<i class="fas fa-calendar-plus"></i> Add to Calendar';
            saveCachedCalendar();
            renderCalendar();
            setStatus(t('Calendar draft updated for {date}.', { date: entry.scheduledFor }), 'success');
            window.showToast?.(t('Calendar draft updated!'));
            return;
        }

        if (isDuplicateCalendarEntry(state.scheduledCalendar, entry)) {
            const message = t('An identical draft is already in the calendar for that date.');
            window.showToast?.(message);
            setStatus(message, 'info');
            return;
        }
        state.scheduledCalendar.push(entry);
        saveCachedCalendar();
        renderCalendar();
        const beyondView = entry.scheduledFor > localDateKeyPlusDays(state.calendarView === 'month' ? 29 : 6);
        window.showToast?.(t('Post added to Content Calendar for {date} ({platform})!', {
            date: entry.scheduledFor, platform: platform.toUpperCase()
        }));
        setStatus(beyondView
            ? t('Added draft to calendar for {date}. It is beyond the current view but included in exports.', { date: entry.scheduledFor })
            : t('Added draft to calendar for {date}.', { date: entry.scheduledFor }), 'success');
    }

    async function editCalendarEntry(id) {
        const entry = state.scheduledCalendar.find(item => item.id === id);
        if (!entry) return;
        if (entry.is_sample) {
            const message = t('Sample calendar entries cannot be edited — generate your own draft first.');
            window.showToast?.(message);
            setStatus(message, 'info');
            return;
        }
        if (!await confirmOverwrite(t('Loading this calendar draft'))) return;
        snapshotForUndo();
        state.editingCalendarId = entry.id;
        if (platformSelect) platformSelect.value = canonicalSocialPlatform(entry.platform);
        if (scheduleDateInput) scheduleDateInput.value = entry.scheduledFor;
        if (scheduleTimeInput) scheduleTimeInput.value = entry.scheduledTime || '';
        if (ctaInput && entry.cta) ctaInput.value = entry.cta;
        renderPostPreview({
            platform: entry.platform,
            post_body: entry.content,
            hashtags: entry.hashtags || [],
            hooks: [],
            best_time: entry.best_time || '',
            strategy_tip: '',
            call_to_action: entry.cta || ''
        });
        if (addToCalendarBtn) addToCalendarBtn.innerHTML = '<i class="fas fa-check"></i> Save Calendar Changes';
        updateInputCounters();
        setStatus(t('Editing calendar draft for {date} — change the copy or date, then Save Calendar Changes.', { date: entry.scheduledFor }), 'info');
        postBodyEl?.focus?.();
    }

    async function deleteCalendarEntry(id) {
        const entry = state.scheduledCalendar.find(item => item.id === id);
        if (!entry) return;
        const confirmed = typeof window.JEVEXA_CONFIRM === 'function'
            ? await window.JEVEXA_CONFIRM({
                title: t('Delete calendar draft?'),
                message: t('Delete this calendar draft for {date}?', { date: entry.scheduledFor }),
                confirmText: t('Delete'),
                danger: true,
                iconClass: 'fa-trash-can'
            })
            : false;
        if (!confirmed) return;
        state.scheduledCalendar = removeCalendarEntry(state.scheduledCalendar, id);
        if (state.editingCalendarId === id) {
            state.editingCalendarId = null;
            if (addToCalendarBtn) addToCalendarBtn.innerHTML = '<i class="fas fa-calendar-plus"></i> Add to Calendar';
        }
        saveCachedCalendar();
        renderCalendar();
        setStatus(t('Calendar draft deleted.'), 'success');
    }

    function renderCalendar() {
        if (!calendarGrid) return;
        calendarGrid.innerHTML = '';

        const isMonth = state.calendarView === 'month';
        const count = isMonth ? 30 : 7;
        const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
        const safePlatformIcon = (platform) => {
            const plat = canonicalSocialPlatform(platform);
            return plat === 'twitter' ? 'x-twitter' : plat;
        };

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
                        <div class="social-cal-entry status-${escapeHtml(String(scheduledPost.status || 'Draft').toLowerCase())}" tabindex="0" data-entry-id="${escapeHtml(String(scheduledPost.id))}" aria-label="${escapeHtml(`${scheduledPost.platform} draft for ${scheduledPost.scheduledFor}${scheduledPost.is_sample ? ' (Sample)' : ''}`)}" style="padding:6px 8px; border-radius:6px; background:rgba(168,85,247,0.15); border:1px solid rgba(168,85,247,0.3);">
                            <span class="social-cal-platform" style="font-size:11px; font-weight:700; color:#c084fc;"><i class="fab fa-${safePlatformIcon(scheduledPost.platform)}"></i> ${escapeHtml(scheduledPost.platform)}${scheduledPost.scheduledTime ? ` ${escapeHtml(scheduledPost.scheduledTime)}` : ''}${scheduledPost.is_sample ? ' <span class="social-cal-sample" style="color:#fbbf24;">(Sample)</span>' : ''}</span>
                            <p class="social-cal-snippet" style="font-size:11.5px; margin:4px 0 0; line-height:1.3; color:#f1f5f9;">${escapeHtml(formatTopicSnippet(calendarEntryComposed(scheduledPost), isMonth ? 60 : 90))}...</p>
                            ${(scheduledPost.hashtags || []).length ? `<p class="social-cal-hashtags" style="font-size:11px; margin:2px 0 0; color:#38bdf8;">${escapeHtml((scheduledPost.hashtags || []).join(' '))}</p>` : ''}
                            <span class="social-cal-entry-actions">
                                <button type="button" class="btn btn-xs btn-outline social-cal-edit-btn" data-entry-id="${escapeHtml(String(scheduledPost.id))}">${escapeHtml(t('Edit'))}</button>
                                <button type="button" class="btn btn-xs btn-outline social-cal-delete-btn" data-entry-id="${escapeHtml(String(scheduledPost.id))}">${escapeHtml(t('Delete'))}</button>
                            </span>
                        </div>
                    `).join('') : `<span class="social-cal-empty" style="font-size:11px; color:#64748b;">${escapeHtml(t('No post scheduled'))}</span>`}
                </div>
            `;
            calendarGrid.appendChild(dayCard);
        }

        calendarGrid.querySelectorAll('.social-cal-edit-btn').forEach(btn => {
            btn.addEventListener('click', () => editCalendarEntry(btn.dataset.entryId));
        });
        calendarGrid.querySelectorAll('.social-cal-delete-btn').forEach(btn => {
            btn.addEventListener('click', () => deleteCalendarEntry(btn.dataset.entryId));
        });

        // Entries outside the visible window are never invisible-without-note.
        const windowEnd = localDateKeyPlusDays(count - 1);
        const outside = state.scheduledCalendar.filter(entry =>
            entry.scheduledFor < localDateKey() || entry.scheduledFor > windowEnd);
        let note = document.getElementById('socialCalendarNote');
        if (outside.length) {
            if (!note) {
                note = document.createElement('p');
                note.id = 'socialCalendarNote';
                note.className = 'social-calendar-note';
                calendarGrid.parentNode?.insertBefore(note, calendarGrid.nextSibling);
            }
            note.textContent = t('{n} draft(s) fall outside this view (past or further ahead) — they are still included in CSV/JSON exports.', { n: outside.length });
            note.hidden = false;
        } else if (note) {
            note.hidden = true;
        }
    }

    function eraseSocialStorage() {
        try {
            const prefixes = [`${CALENDAR_STORAGE_KEY}:`, `${DRAFT_STORAGE_KEY}:`];
            const keys = [];
            for (let i = 0; i < localStorage.length; i++) {
                const key = localStorage.key(i);
                if (key && (prefixes.some(prefix => key.startsWith(prefix))
                    || key === CALENDAR_STORAGE_KEY || key === DRAFT_STORAGE_KEY)) {
                    keys.push(key);
                }
            }
            keys.forEach(key => localStorage.removeItem(key));
        } catch (_) {}
    }

    function migrateGuestCalendar() {
        // Guest -> login: carry the guest's own (non-sample) drafts into the
        // signed-in calendar instead of letting them vanish.
        try {
            const raw = localStorage.getItem(`${CALENDAR_STORAGE_KEY}:guest`);
            const guestEntries = (raw ? (JSON.parse(raw) || []) : [])
                .map(normalizeCalendarEntry).filter(Boolean)
                .filter(entry => !entry.is_sample);
            let merged = 0;
            for (const entry of guestEntries) {
                if (!isDuplicateCalendarEntry(state.scheduledCalendar, entry)) {
                    state.scheduledCalendar.push(entry);
                    merged++;
                }
            }
            if (merged) {
                saveCachedCalendar();
                setStatus(t('{n} guest calendar draft(s) moved to your account calendar.', { n: merged }), 'success');
            }
            // Carry the guest draft over too when the account has none.
            const guestDraft = localStorage.getItem(`${DRAFT_STORAGE_KEY}:guest`);
            if (guestDraft && !localStorage.getItem(scopedKey(DRAFT_STORAGE_KEY))) {
                localStorage.setItem(scopedKey(DRAFT_STORAGE_KEY), guestDraft);
            }
            localStorage.removeItem(`${CALENDAR_STORAGE_KEY}:guest`);
            localStorage.removeItem(`${DRAFT_STORAGE_KEY}:guest`);
        } catch (_) {}
    }

    let initialized = false;
    function init() {
        if (initialized) return;
        initialized = true;
        bindSafe(backBtn, 'click', () => window.JEVEXA_STUDIO?.closeWorkspaces?.());
        bindSafe(closeBtn, 'click', () => window.JEVEXA_STUDIO?.closeWorkspaces?.());
        bindSafe(form, 'submit', generateSocialPost);
        try { initSocialStudio(); } catch (e) { /* Studio is additive; core drafting must never break */ }
        if (scheduleDateInput) {
            scheduleDateInput.min = localDateKey();
            scheduleDateInput.max = localDateKeyPlusDays(365);
            if (!scheduleDateInput.value) scheduleDateInput.value = localDateKeyPlusDays(1);
        }
        updateInputCounters();

        if (postBodyEl) {
            postBodyEl.addEventListener('input', handleBodyEdited);
        }
        [topicInput, ctaInput].forEach(input => {
            input?.addEventListener('input', () => { updateInputCounters(); saveDraft(); });
        });
        [toneSelect, goalSelect].forEach(select => {
            select?.addEventListener('change', saveDraft);
        });

        // View toggle (7 Days vs 30 Days) — toggle buttons, not fake tabs.
        const setCalendarView = (view) => {
            state.calendarView = view;
            const isMonth = view === 'month';
            calendarViewWeekBtn?.classList.toggle('active', !isMonth);
            calendarViewWeekBtn?.setAttribute('aria-pressed', String(!isMonth));
            calendarViewMonthBtn?.classList.toggle('active', isMonth);
            calendarViewMonthBtn?.setAttribute('aria-pressed', String(isMonth));
            renderCalendar();
        };
        bindSafe(calendarViewWeekBtn, 'click', () => setCalendarView('week'));
        bindSafe(calendarViewMonthBtn, 'click', () => setCalendarView('month'));

        // Preset selector. Do not prefill a preset topic/CTA: a leftover
        // JEVEXA promo closing note must never leak into a user's own post.
        // The placeholder is the default and the select resets after each
        // load, so re-choosing the same preset always fires again.
        if (presetSelect) {
            bindSafe(presetSelect, 'change', async () => {
                const presetKey = presetSelect.value;
                const p = PRESETS[presetKey];
                presetSelect.value = '';
                if (!p) return;
                if (!await confirmOverwrite(t('Loading this preset'))) return;
                snapshotForUndo();
                if (topicInput) topicInput.value = p.topic;
                if (platformSelect) platformSelect.value = p.platform;
                if (toneSelect) toneSelect.value = p.tone;
                if (goalSelect) goalSelect.value = p.goal;
                if (ctaInput) ctaInput.value = p.cta;
                updateInputCounters();
                const preview = deterministicClientSocial(p.topic, p.platform, p.tone, p.goal, p.cta);
                renderPostPreview(preview);
                setStatus(t('Loaded preset "{name}" as a Basic local draft. Generate for Cloud AI or edit it directly.', {
                    name: presetKey.replace(/_/g, ' ')
                }), 'info');
                saveDraft();
            });
        }

        // Copy Post (composed copy incl. hashtags; sample is inert)
        bindSafe(copyPostBtn, 'click', async () => {
            if (!postBodyEl || !guardUsableDraft()) return;
            const fullContent = composedSocialText(postBodyEl.value, state.currentPost?.hashtags || []);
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
            setStatus(ok ? t('Post copied to clipboard.') : 'Copy failed \u2014 select the post text and copy it manually.',
                ok ? 'success' : 'error');
            if (!ok) window.showToast?.('Copy failed \u2014 copy the post text manually.');
        });

        // Export Draft directly
        if (exportDraftBtn) {
            bindSafe(exportDraftBtn, 'click', () => {
                if (!postBodyEl || !guardUsableDraft()) return;
                const platform = canonicalSocialPlatform(state.currentPost?.platform || platformSelect?.value);
                const fullContent = `${postBodyEl.value.trim()}\n\nHashtags: ${(state.currentPost?.hashtags || []).join(' ')}\n\nPlatform: ${platform}\nSuggested Posting Window: ${bestTimeEl?.textContent || 'Peak engagement window'}`;
                const filename = `Social_Draft_${platform}_${localDateKey()}.txt`;
                downloadFile(filename, fullContent, 'text/plain;charset=utf-8;');
                window.showToast?.(t('Draft exported as text file!'));
                setStatus(t('Draft exported to {filename}.', { filename }), 'success');
            });
        }

        // Reactive Platform change: honest — text is not rewritten.
        if (platformSelect) {
            bindSafe(platformSelect, 'change', () => {
                const plat = canonicalSocialPlatform(platformSelect.value);
                const limit = socialPlatformLimit(plat);
                let trimmedNote = '';
                if (state.currentPost) {
                    state.currentPost.platform = plat;
                    state.currentPost.platform_limit = limit;
                    const before = (state.currentPost.hashtags || []).length;
                    state.currentPost.hashtags = capSocialHashtags(state.currentPost.hashtags || [], plat);
                    if (state.currentPost.hashtags.length < before) {
                        trimmedNote = ` ${t('Hashtags trimmed to the {platform} maximum of {n}.', { platform: plat, n: socialHashtagCap(plat) })}`;
                        renderHashtags();
                    }
                }
                updateCharCount();
                saveDraft();
                setStatus(t('Target platform switched to {platform} (limit: {limit} chars). Your draft text was not rewritten — review it or Generate again to re-optimize.', {
                    platform: plat.toUpperCase(), limit
                }) + trimmedNote, 'info');
            });
        }

        // Add to calendar
        bindSafe(addToCalendarBtn, 'click', addToCalendar);

        // Calendar export actions (full composed copy + sample flag)
        bindSafe(exportCalendarCsvBtn, 'click', () => {
            if (!state.scheduledCalendar.length) {
                window.showToast?.(t('No scheduled posts to export. Add drafts to calendar first.'));
                return;
            }
            downloadFile(`Jevexa_Content_Calendar_${localDateKey()}.csv`,
                '\uFEFF' + calendarCsvText(state.scheduledCalendar), 'text/csv;charset=utf-8;');
            window.showToast?.(t('Content Calendar exported to CSV!'));
        });

        bindSafe(exportCalendarJsonBtn, 'click', () => {
            if (!state.scheduledCalendar.length) {
                window.showToast?.(t('No scheduled posts to export. Add drafts to calendar first.'));
                return;
            }
            downloadFile(`Jevexa_Content_Calendar_${localDateKey()}.json`,
                JSON.stringify(state.scheduledCalendar, null, 2), 'application/json');
            window.showToast?.(t('Content Calendar exported to JSON!'));
        });

        // Restore the autosaved draft, or show the labelled sample.
        const restored = restoreDraft(loadDraft());
        if (!state.currentPost) {
            renderPostPreview(DEFAULT_POST);
        }
        if (restored) {
            setStatus(t('Draft restored from your last session.'), 'info');
        }
        renderCalendar();
    }

    window.JEVEXA_SOCIAL = {
        init,
        normalizeCalendarEntry,
        loadCachedCalendar,
        generatePost: generateSocialPost,
        generateLocalDraft: deterministicClientSocial,
        addToCalendar,
        renderCalendar,
        renderPostPreview,
        resetOnLogout: () => {
            // Logout erases user-scoped calendar + draft keys from this
            // device (shared-device privacy), not just the unscoped legacy key.
            state.isGenerating = false;
            state.pendingRequest = null;
            state.undoSnapshot = null;
            state.editingCalendarId = null;
            eraseSocialStorage();
            state.scheduledCalendar = sampleCalendar();
            window.JEVEXA_CLEAR_USED_CREDITS_FOOTER?.(previewContainer, 'socialCreditReceipt');
            if (statusEl) { statusEl.textContent = ''; statusEl.className = 'social-status-msg'; }
            document.getElementById('socialRetryAction')?.remove();
            document.getElementById('socialUndoAction')?.remove();
            renderPostPreview(DEFAULT_POST);
            renderCalendar();
        }
    };

    window.addEventListener('jevexa:auth-changed', event => {
        const next = event.detail?.user?.id || 'guest';
        if (next === workspaceOwner) return;
        const previous = workspaceOwner;
        workspaceOwner = next;
        state.pendingRequest = null;
        state.editingCalendarId = null;
        if (next === 'guest') {
            // Logout: erase the previous user's scoped data from this device.
            eraseSocialStorage();
            state.scheduledCalendar = sampleCalendar();
            renderPostPreview(DEFAULT_POST);
        } else {
            state.scheduledCalendar = loadCachedCalendar() || [];
            if (previous === 'guest') migrateGuestCalendar();
            const restored = restoreDraft(loadDraft());
            if (!restored && state.currentPost?.is_sample !== true) {
                renderPostPreview(DEFAULT_POST);
            }
        }
        renderCalendar();
    });

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
