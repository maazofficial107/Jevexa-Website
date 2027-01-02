/// <reference path="./types/turnstile.d.ts" />
/* Authenticated credit controls for the existing JEVEXA account and chatbot UI. */
(function () {
    // Idempotent init: a duplicate bundle inclusion must not double-bind
    // every handler (toggles would open+close instantly).
    if (window.__JEVEXA_CHAT_INIT__) return;
    window.__JEVEXA_CHAT_INIT__ = true;
    const bindSafe = (target, type, handler, options) => {
        if (window.JEVEXA_SAFE_INTERACTION?.bind) {
            window.JEVEXA_SAFE_INTERACTION.bind(target, type, handler, options);
        } else {
            target?.addEventListener(type, handler, options?.listenerOptions);
        }
    };
    // r150: dynamic strings go through the existing i18n mechanism
    // (English source string = dictionary key, {param} substitution).
    // English fallback is safe when i18n is absent/not yet loaded.
    const chatT = (text, params) => {
        try { return window.JEVEXA_I18N?.t ? window.JEVEXA_I18N.t(text, params) : text; }
        catch (_) { return text; }
    };
    /* r150-pure:start */
    // Settlement-only credits: an exact "credits used" figure may come
    // ONLY from a settlement record field, never from a balance delta
    // (concurrent charge/refund/Boost/other-tab activity would be
    // misattributed to this reply). Absent record -> null -> show nothing.
    function settlementCreditsUsed(record) {
        if (!record || typeof record !== 'object' || record.unconfirmedSettlement) return null;
        for (const key of ['charged_credits', 'credits_used', 'creditsUsed', 'creditsCharged']) {
            const value = record[key];
            if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
            if (typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim())) return Number(value.trim());
        }
        return null;
    }
    function settlementRemainingCredits(record) {
        if (!record || typeof record !== 'object') return null;
        for (const key of ['remaining_credits', 'remainingCredits', 'creditsRemaining']) {
            const value = record[key];
            if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
        }
        return null;
    }
    const R150_TIER_ORDER = ['lite', 'pro', 'max', 'ultra'];
    // Forged/over-plan engine selection is clamped to the known maximum
    // at send time. When the plan is unknown (lookup failed) there is no
    // clamp: the server gate decides instead of hard-locking a payer.
    function clampTierToMaximum(selected, maximum, planUnknown) {
        const sel = R150_TIER_ORDER.includes(selected) ? selected : 'lite';
        if (planUnknown) return sel;
        const maxIdx = Math.max(0, R150_TIER_ORDER.indexOf(maximum));
        return R150_TIER_ORDER.indexOf(sel) > maxIdx ? R150_TIER_ORDER[maxIdx] : sel;
    }
    // Exact required-plan label: engines Smart=Lite+, Deep=Pro+,
    // Expert=Max+; reasoning Medium=Lite+, High=Pro+, Extended=Ultra.
    function requiredPlanLabel(kind, value) {
        const engine = { pro: 'Lite+', max: 'Pro+', ultra: 'Max+' };
        const thinking = { medium: 'Lite+', high: 'Pro+', maximum: 'Ultra' };
        return (kind === 'thinking' ? thinking[value] : engine[value]) || 'Lite+';
    }
    // Visible plan pill on each engine row: Fast=Free, Smart=Lite+,
    // Deep=Pro+, Expert=Max+ (never the internal tier key, e.g. the
    // Expert row must not read 'Ultra' — that is Extended thinking).
    function enginePlanPillLabel(value) {
        return value === 'lite' ? 'Free' : requiredPlanLabel('engine', value);
    }
    const THINKING_SUBTITLES = {
        instant: 'Ultra-Fast Responses',
        low: 'Efficient Reasoning',
        medium: 'Balanced Performance',
        high: 'Advanced Reasoning',
        maximum: 'Longest Reasoning'
    };
    // History download URLs are trusted only when same-origin under
    // /api/files/ (or a blob: URL this page created). External,
    // protocol-relative and javascript: URLs from stored history meta
    // are rejected; the objectKey path remains available.
    function isAllowedHistoryDownloadUrl(url, origin) {
        const raw = String(url || '').trim();
        if (!raw) return false;
        if (raw.startsWith('blob:')) return true;
        try {
            const parsed = new URL(raw, origin || 'https://jevexaai.com');
            const base = new URL(origin || 'https://jevexaai.com');
            return parsed.origin === base.origin
                && (parsed.pathname === '/api/files/download' || parsed.pathname.startsWith('/api/files/'));
        } catch (_) { return false; }
    }
    function sanitizeHistoryDownloadUrl(url, origin) {
        return isAllowedHistoryDownloadUrl(url, origin) ? String(url).trim() : '';
    }
    // Insufficient-credits copy distinguishes the ENGINE tier (rate)
    // from the account PLAN and names Boost as a top-up route.
    function insufficientCreditsMessage({ engineLabel, minimum, balance }) {
        return 'Not enough credits for ' + engineLabel + '. This message needs at least '
            + minimum + ' credits and your balance is ' + balance
            + '. Add a Boost pack or upgrade your plan to continue — no credits were used.';
    }
    // Attachment caps are rechecked at push time against the live
    // pending list, so overlapping intake can never exceed them.
    function attachmentPushAllowance(pendingCount, preparedCount, maxFiles) {
        return Math.max(0, Math.min(preparedCount, maxFiles - pendingCount));
    }
    /* r150-pure:end */
    const input = document.getElementById('chatInput');
    const sendButton = document.getElementById('chatSend');
    // r125: inline SVG send/stop icons (icon-font glyph was invisible
    // under layered CSS, leaving a blank white circle while generating).
    const SEND_ICON_SVG = '<svg class="jv-composer-icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg>';
    const STOP_ICON_SVG = '<svg class="jv-composer-icon jv-stop-icon" viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true" focusable="false"><rect x="5" y="5" width="14" height="14" rx="2"/></svg>';
    const messages = document.getElementById('chatMessages');
    const status = document.getElementById('chatCreditStatus');
    const upgradeLink = document.getElementById('chatCreditUpgrade');
    const tierSelect = document.getElementById('chatTier');
    const thinkingSelect = document.getElementById('chatThinking');
    const selectorControls = {
        tier: {
            input: tierSelect,
            trigger: document.getElementById('chatTierTrigger'),
            menu: document.getElementById('chatTierOptions'),
            label: 'Engine'
        },
        thinking: {
            input: thinkingSelect,
            trigger: document.getElementById('chatThinkingTrigger'),
            menu: document.getElementById('chatThinkingOptions'),
            label: 'Reasoning'
        },
        theme: {
            input: document.getElementById('chatTheme'),
            trigger: document.getElementById('chatThemeTrigger'),
            menu: document.getElementById('chatThemeOptions'),
            label: 'Theme'
        },
        density: {
            input: document.getElementById('chatDensity'),
            trigger: document.getElementById('chatDensityTrigger'),
            menu: document.getElementById('chatDensityOptions'),
            label: 'Density'
        }
    };
    const fileInput = document.getElementById('chatFileInput');
    const attachButton = document.getElementById('chatAttachButton');
    const attachmentList = document.getElementById('chatAttachmentList');
    const turnstileNotice = document.getElementById('chatTurnstileNotice');
    const turnstileNoticeText = document.getElementById('chatTurnstileNoticeText');
    let turnstileRetryButton = document.getElementById('chatTurnstileRetry');
    const warmingMessage = 'AI assistant is warming up — please try again shortly.';
    // Only application-generated notices are filtered. Never rewrite a user's prompt or an answer.
    function publicChatNotice(value) {
        const text = String((value && typeof value === 'object' ? (value?.message || value?.code || '') : value) || '');
        return /\b(?:groq|openrouter|gemini|openai|gpt-oss|llama|mistral|anthropic|deepseek|qwen)\b|[\w.-]+\/[\w.-]+-[\w.-]+/i.test(text)
            ? 'Jevexa AI could not complete this request as configured. Please try again.'
            : text;
    }

    function getChatRecoveryMessage(error, fallback) {
        if (error?.name === 'AbortError') return 'The request timed out. Your message is kept above — press Retry to send it again.';
        const detail = String(error?.message || '');
        if (/failed to fetch|network error|load failed/i.test(detail)
            || (typeof navigator !== 'undefined' && !navigator.onLine)) {
            return 'Could not connect to Jevexa AI. Your message is kept above — check your connection, then press Retry.';
        }
        return publicChatNotice(detail) || fallback;
    }
    function isTurnstileError(error) {
        return error?.payload?.code === 'turnstile_failed'
            || /security (?:check|verification)/i.test(String(error?.message || ''));
    }
    function handleTurnstileNoticeRetry() {
        const failedRow = [...(messages?.querySelectorAll('.message.user.is-failed') || [])].pop();
        const retryButton = failedRow?.querySelector('[data-chat-action="retry-user"]');
        if (retryButton) retryButton.click();
        else if (input?.value.trim()) handleSend();
    }
    function ensureTurnstileNoticeRetry() {
        if (!turnstileNotice) return null;
        if (!turnstileRetryButton?.isConnected) {
            turnstileRetryButton = document.createElement('button');
            turnstileRetryButton.type = 'button';
            turnstileRetryButton.id = 'chatTurnstileRetry';
            turnstileRetryButton.textContent = 'Retry';
            turnstileNotice.appendChild(turnstileRetryButton);
            bindSafe(turnstileRetryButton, 'click', handleTurnstileNoticeRetry);
        }
        turnstileRetryButton.hidden = false;
        turnstileRetryButton.style.display = '';
        return turnstileRetryButton;
    }
    function removeTurnstileNoticeRetry() {
        // Structurally single Retry: remove (not merely hide) the notice
        // button whenever the failed bubble carries its own Retry, so no
        // CSS/cache state can resurrect a second identical control.
        turnstileRetryButton?.remove();
    }
    function showTurnstileNotice(message) {
        if (!turnstileNotice || !turnstileNoticeText) return;
        turnstileNoticeText.textContent = message;
        const bubbleRetry = document.querySelector('[data-chat-action="retry-user"], [data-chat-action="retry"]');
        if (bubbleRetry) removeTurnstileNoticeRetry();
        else ensureTurnstileNoticeRetry();
        turnstileNotice.hidden = false;
    }
    // r150 (QA-N06): the composer banner is NEVER used for a verifying
    // state — terminal error + Retry only. A routine send shows no
    // verifying text anywhere; only a token wait past ~4s (delayed
    // fallback, owner spec) switches the single Thinking pill once.
    function clearTurnstileNotice() {
        if (turnstileNotice) turnstileNotice.hidden = true;
        if (turnstileNoticeText) turnstileNoticeText.textContent = '';
        if (typeof turnstileRetryButton !== 'undefined' && turnstileRetryButton) turnstileRetryButton.hidden = true;
    }
    // r131: terminal states (cancel/fail/success) must never leave the
    // stale "Verifying security check…" banner behind (live r130: banner
    // stayed >10s after Cancelled + prompt restored). Clears ONLY the
    // verifying state — an honest error notice with Retry replaces it
    // and must stay visible.
    function clearStaleVerifyingNotice() {
        if (/^Verifying security check/.test(turnstileNoticeText?.textContent || '')) {
            clearTurnstileNotice();
        }
    }
    // r98 (M6): acquire the Turnstile token BEFORE the first POST. The
    // server requires a token on guest and signed-in chat whenever the
    // check is enabled, so firing tokenless first was a guaranteed 403
    // round-trip and, on a cold/blocked check, a 30-40s hang before the
    // honest error. Fast path stays 0ms: a prewarmed in-memory token is
    // consumed synchronously. Otherwise await the in-flight prewarm for
    // a bounded ~5s, then fall through to the explicit request (which
    // may show the interactive check). Total wait is bounded by the
    // turnstile.js script/passive timeouts. Throws the honest security
    // error on failure — callers keep the message/tries and show Retry;
    // no tokenless send and no fake success. The single 403 retry with
    // the same requestId remains as a fallback for an expired-token race.
    const TURNSTILE_PREWARM_AWAIT_MS = 5000;
    const TURNSTILE_VERIFYING_PILL_DELAY_MS = 4000;
    // r132: prewarm refresh — a cached token lives 60s (turnstile.js
    // TTL); refresh at TTL-10s while chat is open and the composer is
    // focused or holds a draft, so a normal send stays on the 0ms
    // cached path. turnstile.js replaces a token inside its last 10s
    // on prewarm; the old token is discarded unused, never reused.
    const TURNSTILE_PREWARM_REFRESH_MS = 50000;
    let turnstilePrewarmRefreshTimer = null;
    function scheduleTurnstilePrewarmRefresh() {
        if (turnstilePrewarmRefreshTimer !== null) clearTimeout(turnstilePrewarmRefreshTimer);
        turnstilePrewarmRefreshTimer = setTimeout(() => {
            turnstilePrewarmRefreshTimer = null;
            const chatOpen = document.getElementById('chatbotWindow')?.classList.contains('open');
            const composerActive = document.activeElement === input || Boolean(input?.value.trim());
            if (!chatOpen || !composerActive) return;
            if (window.JEVEXA_SUPABASE_CONFIG?.turnstileEnabled === true
                && typeof window.JEVEXA_PREWARM_TURNSTILE === 'function') {
                void window.JEVEXA_PREWARM_TURNSTILE('chat');
            }
            scheduleTurnstilePrewarmRefresh();
        }, TURNSTILE_PREWARM_REFRESH_MS);
    }
    // r119: outer watchdog backstop — abort the underlying check so a
    // stuck widget reaches a terminal honest state and Retry is never
    // poisoned by a predecessor that never settles.
    const TURNSTILE_ACQUIRE_WATCHDOG_MS = 100000;
    async function acquireChatTurnstileToken(signal) {
        if (window.JEVEXA_SUPABASE_CONFIG?.turnstileEnabled !== true) return undefined;
        const cached = window.JEVEXA_CONSUME_CACHED_TURNSTILE_TOKEN?.('chat');
        if (cached) return cached;
        // r150 (QA-N06): routine send (token within ~4s) NEVER shows
        // verifying text anywhere — banner, pill, retry or resend. Only
        // the delayed fallback past ~4s switches the one pill once;
        // terminal failure surfaces as error + Retry with draft kept.
        let verifyingPillTimer = setTimeout(() => {
            verifyingPillTimer = null;
            if (signal?.aborted) return;
            const typingEl = document.getElementById('typingMsg');
            if (!typingEl || typingEl.dataset.phase === 'generating') return;
            typingEl.dataset.phase = 'verifying';
            const textEl = document.getElementById('liveChatStatusText');
            const iconEl = document.getElementById('liveChatIcon');
            if (textEl) textEl.textContent = 'Verifying security check…';
            if (iconEl) iconEl.className = 'fas fa-shield-halved';
        }, TURNSTILE_VERIFYING_PILL_DELAY_MS);
        try {
            return await acquireChatTurnstileTokenInner(signal);
        } finally {
            if (verifyingPillTimer !== null) clearTimeout(verifyingPillTimer);
        }
    }
    async function acquireChatTurnstileTokenInner(signal) {
        if (typeof window.JEVEXA_PREWARM_TURNSTILE === 'function') {
            let timer = null;
            try {
                await Promise.race([
                    Promise.resolve(window.JEVEXA_PREWARM_TURNSTILE('chat')).catch(() => {}),
                    new Promise(resolve => { timer = setTimeout(resolve, TURNSTILE_PREWARM_AWAIT_MS); })
                ]);
            } finally {
                if (timer !== null) clearTimeout(timer);
            }
            if (signal?.aborted) { clearTurnstileNotice(); throw new Error('Security check cancelled.'); }
            const afterPrewarm = window.JEVEXA_CONSUME_CACHED_TURNSTILE_TOKEN?.('chat');
            if (afterPrewarm) { clearTurnstileNotice(); return afterPrewarm; }
        }
        if (typeof window.JEVEXA_REQUEST_TURNSTILE !== 'function') {
            clearTurnstileNotice();
            throw new Error('Security check unavailable. Please try again.');
        }
        const watchdog = new AbortController();
        const forwardAbort = () => watchdog.abort();
        if (signal?.aborted) watchdog.abort();
        else signal?.addEventListener('abort', forwardAbort, { once: true });
        let watchdogTimer = null;
        try {
            const token = await Promise.race([
                window.JEVEXA_REQUEST_TURNSTILE('chat', watchdog.signal),
                new Promise((_, reject) => {
                    watchdogTimer = setTimeout(() => {
                        watchdog.abort();
                        const err = new Error('Security check could not verify this browser in time, so press Retry or sign in free to continue — your message was not sent and no guest try was used.');
                        err.code = 'turnstile_watchdog_timeout';
                        reject(err);
                    }, TURNSTILE_ACQUIRE_WATCHDOG_MS);
                })
            ]);
            clearTurnstileNotice();
            return token;
        } catch (err) {
            clearTurnstileNotice();
            throw err;
        } finally {
            if (watchdogTimer !== null) clearTimeout(watchdogTimer);
            signal?.removeEventListener('abort', forwardAbort);
        }
    }
    // r98 (S-a): client read-idle bound for SSE streams. The server sends
    // a heartbeat every 15s, so 25s with zero bytes means the connection
    // is dead/stalled, not a slow first token. On stall the reader is
    // cancelled and a non-AbortError with no HTTP status is thrown, so
    // signed-in recovery reconciles the SAME requestId (no duplicate
    // charge path) and guest recovery keeps the try + offers Retry.
    const STREAM_READ_IDLE_TIMEOUT_MS = 25000;
    function readStreamChunk(reader) {
        let timer = null;
        const idle = new Promise((_, reject) => {
            timer = setTimeout(() => {
                const err = new Error('The connection stalled. Your message is kept above — press Retry to send it again.');
                err.code = 'stream_stalled';
                void reader.cancel().catch(() => {});
                reject(err);
            }, STREAM_READ_IDLE_TIMEOUT_MS);
        });
        return Promise.race([reader.read(), idle]).finally(() => {
            if (timer !== null) clearTimeout(timer);
        });
    }
    const maxRenderedMessages = 32;
    let sending = false;
    const isSendingRef = { current: false };
    function setSendingLock(active) {
        sending = Boolean(active);
        isSendingRef.current = sending;
        if (typeof syncImagePickerUI === 'function') {
            try { syncImagePickerUI(); } catch (_) {}
        }
        updateSendButtonState();
    }
    // r132 (QA-L04): Send is disabled + dimmed with an empty composer
    // (attachment-only sends stay enabled); the stop state while
    // generating is never disabled.
    function updateSendButtonState() {
        if (!sendButton) return;
        const hasDraft = Boolean(input?.value.trim())
            || pendingAttachments.length > 0;
        const disabled = !sending && !hasDraft;
        sendButton.disabled = disabled;
        sendButton.style.opacity = disabled ? '0.45' : '';
        sendButton.setAttribute('aria-disabled', String(disabled));
    }
    // r165 (C4): never reopen a dismissed mobile keyboard. Refocus the
    // composer after reply/stop/voice only when it is already focused,
    // the keyboard is already open, or the pointer is fine (desktop).
    function refocusChatInputIfKeyboardOpen() {
        if (!input) return;
        const coarse = Boolean(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
        const kbOpen = Boolean(window.__jvKeyboardOpen)
            || Boolean(document.getElementById('chatbotWindow')?.classList.contains('chat-keyboard-open'));
        if (document.activeElement === input || kbOpen || !coarse) {
            input.focus({ preventScroll: true });
        }
    }
    let ambiguousRequestId = null;
    const conversation = [];
    let chatSessions = [];
    let activeChatId = null;
    const pendingAttachments = [];
    // r150 (CB-M2): in-memory attachment draft per failed message
    // (clientId -> snapshot). Never persisted (holds file data).
    const retryAttachmentDrafts = new Map();
    let currentUserPlan = 'free';
    let currentPlanKnown = false;
    // r150 (CB-M4): a signed-in user whose plan lookup has not succeeded
    // is UNKNOWN, not Free. Gates defer to the server (which enforces
    // plan/tier authoritatively) instead of hard-locking a paying user
    // on a transient lookup error. Guests are known-Free via lockChatTiers.
    function planLookupUnknown() {
        return !currentPlanKnown && Boolean(activeAuthUserId || historyUserId);
    }
    // Image creation (owner-approved flat pricing, unchanged): Standard
    // 12 credits on Lite+, Quality 45 credits on Pro+. Guest/Free: none.
    const IMAGE_QUALITY_OPTIONS = {
        standard: { credits: 12, label: 'Standard', requiredPlan: 'Lite', plans: ['lite', 'starter', 'pro', 'max', 'business', 'ultra'] },
        quality: { credits: 45, label: 'Quality', requiredPlan: 'Pro', plans: ['pro', 'max', 'business', 'ultra'] }
    };
    const IMAGE_ASPECT_RATIOS = ['1:1', '16:9', '9:16', '4:3', '3:4'];
    const IMAGE_COMING_SOON_NOTICE = 'Image generation is coming soon on paid plans (Standard 12 / Quality 45). No credits were used. You can still chat or ask for an image prompt.';
    let imageMode = false;
    let imageQuality = 'standard';
    let imageAspectRatio = '1:1';
    // Explicit regenerate/retry request: quality+aspect travel with the
    // resend instead of relying on prompt sniffing.
    let pendingImageRequest = null;
    function imageGenerationFlagOn() {
        return window.JEVEXA_SUPABASE_CONFIG?.imageGenerationEnabled === true;
    }
    function imageQualityOption(quality = imageQuality) {
        return IMAGE_QUALITY_OPTIONS[quality] || IMAGE_QUALITY_OPTIONS.standard;
    }
    function imagePlanEligible(quality = imageQuality) {
        if (!activeAuthUserId) return false;
        if (planLookupUnknown()) return true; // server image gate decides
        return imageQualityOption(quality).plans.includes(String(currentUserPlan || 'free').toLowerCase());
    }
    function imagePriceLabel(quality = imageQuality) {
        const opt = imageQualityOption(quality);
        return `${opt.label} image · ${opt.credits} credits`;
    }
    function syncImagePickerUI() {
        const flagOn = imageGenerationFlagOn();
        const anyEligible = imagePlanEligible('standard');
        const sub = 'Standard 12 credits · Lite+ | Quality 45 · Pro+';
        document.querySelectorAll('#chatCreateImageRow, #chatCreateImage').forEach(row => {
            const locked = !flagOn || !anyEligible;
            row.classList.toggle('is-locked', locked);
            row.setAttribute('aria-disabled', String(locked));
            row.disabled = sending;
            const subEl = row.querySelector('.chat-create-image-sub');
            if (subEl) subEl.textContent = sub;
            const pillEl = row.querySelector('.chat-create-image-pill');
            if (pillEl) {
                // r125 Design 2: one status pill only, never lock + pill.
                pillEl.textContent = !flagOn ? 'Coming soon' : (!anyEligible ? 'Lite+' : '');
                pillEl.hidden = flagOn && anyEligible;
            }
            const lockEl = row.querySelector('.chat-create-image-lock');
            if (lockEl) lockEl.hidden = !locked;
        });
        const bar = document.getElementById('chatImageModeBar');
        if (bar) bar.hidden = !imageMode;
        document.querySelectorAll('[data-image-quality]').forEach(btn => {
            const q = btn.dataset.imageQuality;
            const eligible = flagOn && imagePlanEligible(q);
            btn.classList.toggle('is-locked', !eligible);
            btn.classList.toggle('is-selected', q === imageQuality);
            btn.setAttribute('aria-checked', String(q === imageQuality));
            btn.setAttribute('aria-disabled', String(!eligible));
            const lock = btn.querySelector('.chat-image-lock');
            if (lock) lock.hidden = eligible;
        });
        const aspect = document.getElementById('chatImageAspect');
        if (aspect && aspect.value !== imageAspectRatio) aspect.value = imageAspectRatio;
        const price = document.getElementById('chatImageModePrice');
        if (price) price.textContent = imagePriceLabel() + (flagOn ? '' : ' · coming soon — no credits used');
        updateComposerCreditEstimate();
    }
    function showImageUpgrade(quality = imageQuality, trigger = null) {
        const opt = imageQualityOption(quality);
        const msg = `${opt.label} image generation requires ${opt.requiredPlan} or higher (${opt.credits} credits per image). No credits were used.`;
        setStatus(msg, true);
        window.showToast?.(msg);
        if (typeof window.JEVEXA_SHOW_UPGRADE_MODAL === 'function') {
            window.JEVEXA_SHOW_UPGRADE_MODAL(opt.requiredPlan, `${opt.label} image generation (${opt.credits} credits)`, trigger || document.getElementById('chatCreateImageRow'));
        }
        return msg;
    }
    function showImageComingSoon() {
        setStatus(IMAGE_COMING_SOON_NOTICE, true);
        window.showToast?.(IMAGE_COMING_SOON_NOTICE);
    }
    // Returns true when image mode was entered.
    function activateImageMode(trigger = null) {
        if (sending) { setStatus('Wait for the current reply to finish first.', true); return false; }
        if (!imageGenerationFlagOn()) { showImageComingSoon(); syncImagePickerUI(); return false; }
        if (!imagePlanEligible('standard')) { showImageUpgrade('standard', trigger); syncImagePickerUI(); return false; }
        if (!imagePlanEligible(imageQuality)) imageQuality = 'standard';
        imageMode = true;
        syncImagePickerUI();
        setStatus(`${imagePriceLabel()} · ${imageAspectRatio} · describe the image, then send.`);
        input?.focus({ preventScroll: true });
        return true;
    }
    function deactivateImageMode() {
        imageMode = false;
        pendingImageRequest = null;
        syncImagePickerUI();
    }
    let historyUserId = null;
    let activeAuthUserId = null;
    let cachedAuthSession = null;
    let maximumChatTier = 'lite';
    let currentTier = 'lite';
    let maximumThinkingLevel = 'low';
    let currentThinkingLevel = 'instant';
    let webSearchEnabled = false;
    let lastTurnCreditUsage = null;
    const accountTiers = { free: 'lite', starter: 'pro', lite: 'pro', pro: 'max', business: 'ultra', max: 'ultra', ultra: 'ultra' };
    const tierOrder = ['lite', 'pro', 'max', 'ultra'];
    const thinkingOrder = ['instant', 'low', 'medium', 'high', 'maximum'];
    // Approved reasoning unlocking: Guest/Free Instant+Low, Lite +Medium,
    // Pro/Max +High, Ultra +Extended (matches server gate exactly).
    const thinkingMaximumByPlan = { free: 'low', starter: 'medium', lite: 'medium', pro: 'high', business: 'high', max: 'high', ultra: 'maximum' };
    const activeThinkingCeilings = window.JEVEXA_CREDIT_POLICY?.thinkingCeilings || thinkingMaximumByPlan;
    const thinkingRequiredPlan = { medium: 'Lite', high: 'Pro', maximum: 'Ultra' };
    // r98 (M8): one shared required-plan truth for locked rows. Engine
    // Pro unlocks on Lite+, Max on Pro+, Ultra on Max+ (the old inline
    // maps told users to buy Max/Ultra — one plan too high). Reasoning
    // Medium=Lite+, High=Pro+, Extended=Ultra was already correct.
    const engineRequiredPlan = { pro: 'Lite', max: 'Pro', ultra: 'Max' };
    function requiredPlanFor(kind, value) {
        return kind === 'thinking'
            ? thinkingRequiredPlan[value] || 'Lite'
            : engineRequiredPlan[value] || 'Lite';
    }
    // r98 (M9): Escape closes only the topmost layer. Several document
    // keydown handlers exist (lightbox, confirm, settings, history menu,
    // sidebar drawer; select/plus menus already win via capture phase).
    // stopPropagation does not stop sibling listeners on the same node,
    // so each handler checks this priority list, bails if a higher layer
    // is open, and uses stopImmediatePropagation when it acts.
    const ESCAPE_LAYER_PRIORITY = ['upgrade', 'login', 'popover', 'plusMenu', 'lightbox', 'confirm', 'settings', 'historyMenu', 'sidebar'];
    function topEscapeLayer() {
        // r132: upgrade/sign-in modals sit above the plus menu — the
        // first Escape closes the modal, never the menu behind it.
        const upgrade = document.getElementById('upgradeModal');
        if (upgrade && !upgrade.hidden && upgrade.classList.contains('is-open')) return 'upgrade';
        const login = document.getElementById('loginModal');
        if (login && login.classList.contains('open')) return 'login';
        // r118: native popover (Tools panel) and plus menu are next;
        // Escape must close only them, never fall through to page nav.
        if (document.querySelector('#chatToolPanel:popover-open')) return 'popover';
        const plus = document.getElementById('chatPlusMenu');
        if (plus && !plus.hidden) return 'plusMenu';
        const lightbox = document.getElementById('chatImageLightbox');
        if (lightbox && !lightbox.hidden) return 'lightbox';
        const confirm = document.getElementById('chatConfirmModal');
        if (confirm && !confirm.hidden && confirm.classList.contains('open')) return 'confirm';
        const settings = document.getElementById('chatCustomizationModal');
        if (settings && !settings.hidden && settings.classList.contains('open')) return 'settings';
        if (document.querySelector('.chat-history-dropdown-menu')) return 'historyMenu';
        const win = document.getElementById('chatbotWindow');
        if (win?.classList.contains('chat-history-open')) return 'sidebar';
        return null;
    }
    function isTopEscapeLayer(name) {
        const top = topEscapeLayer();
        return top === null || ESCAPE_LAYER_PRIORITY.indexOf(name) <= ESCAPE_LAYER_PRIORITY.indexOf(top);
    }
    function canonicalThinkingPref(value) {
        const raw = String(value || '').trim().toLowerCase();
        const mapped = { off: 'instant', none: 'instant', standard: 'medium', max: 'maximum' }[raw] || raw;
        return thinkingOrder.includes(mapped) ? mapped : 'instant';
    }

    function webSearchKey(userId) {
        return userId ? `jevexa_${userId}_web_search` : null;
    }

    function getStoredWebSearchPref(userId) {
        const key = webSearchKey(userId);
        if (!key) return false;
        try {
            return localStorage.getItem(key) === 'true';
        } catch (_) {
            return false;
        }
    }

    function saveWebSearchPref(userId, enabled) {
        const key = webSearchKey(userId);
        if (!key) return;
        try {
            localStorage.setItem(key, String(Boolean(enabled)));
        } catch (_) {}
    }

    function getActiveEngineLabel(tier = currentTier) {
        const labels = {
            lite: 'Jevexa Fast',
            pro: 'Jevexa Smart',
            max: 'Jevexa Deep',
            ultra: 'Jevexa Expert'
        };
        return labels[(tier || 'lite').toLowerCase()] || 'Jevexa Fast';
    }

    function getPublicResponseBrandLabel(tier = currentTier) {
        // Single label map (getActiveEngineLabel); r148 names Fast/Smart/
        // Deep/Expert, internal tier keys unchanged.
        return getActiveEngineLabel(tier);
    }

    const ENGINE_MULTIPLIERS = { lite: '1.0x', pro: '2.5x', max: '5.0x', ultra: '8.0x' };
    function getEngineLabelWithMultiplier(tier = currentTier) {
        const key = (tier || 'lite').toLowerCase();
        return getPublicResponseBrandLabel(key) + ' ' + (ENGINE_MULTIPLIERS[key] || '1.0x');
    }

    function updateComposerCreditEstimate() {
        // r125 (owner 03:30 PKT): the decimal draft-estimate footer line
        // is removed entirely — no changing numbers, no layout jitter.
        // The stable mistake disclaimer under the composer is the footer.
        // Flat-charge disclosure stays where the charge is chosen: the
        // + menu (+6 search, image 12/45) and the image mode bar price.
        // Kept as a no-op so every existing caller stays safe; if a stale
        // cached page still has the element, clear it.
        const el = document.getElementById('chatCreditEstimate');
        if (el) { el.textContent = ''; el.hidden = true; }
    }

    function getCachedRemainingCredits() {
        return window.JEVEXA_GET_CREDITS_BALANCE?.() ?? null;
    }

    const GUEST_CHAT_TRIES_KEY = 'jevexa_guest_chat_tries_used';
    const GUEST_CHAT_MAX_TRIES = 3;

    const GUEST_CHAT_WINDOW_MS = 24 * 60 * 60 * 1000;
    function formatMinimalStatus({ tier = currentTier, webSearch = webSearchEnabled } = {}) {
        // r125 v3: remaining credits live once in the header (minimal
        // "⚡ 11,810"), used credits once under each reply. The footer
        // status stays a short transient line only — no duplication.
        const engine = getActiveEngineLabel(tier);
        // r171: guest tries are shown ONCE — the meta line under the
        // reply (or the prompt row before the first message). The
        // composer status stays neutral, exactly like signed-in.
        if (!activeAuthUserId) {
            return `${engine}   Ready`;
        }
        const enginePrefix = (webSearch && isWebSearchAllowed()) ? `${engine} (Web Search)` : engine;
        return `${enginePrefix}   Ready`;
    }

    function updateChatHeaderTitle(overrideTitle = null) {
        const titleEl = document.getElementById('chatbotTitle');
        if (!titleEl) return;
        const badgeEl = document.getElementById('chatHeaderEmblemBadge');
        if (typeof overrideTitle === 'string' && overrideTitle.trim()) {
            const cleanOverride = overrideTitle.trim();
            titleEl.textContent = /^new\s+chat$/i.test(cleanOverride) ? 'Jevexa AI' : cleanOverride;
            badgeEl?.classList.toggle('is-active-thread', !/^new\s+chat$/i.test(cleanOverride));
            return;
        }
        const activeSess = activeChatId ? chatSessions.find(item => item.id === activeChatId) : null;
        if (activeSess?.title && activeSess.title.trim() && !/^new\s+chat$/i.test(activeSess.title.trim())) {
            titleEl.textContent = activeSess.title.trim();
            badgeEl?.classList.add('is-active-thread');
        } else {
            const firstUserMsg = conversation.find(m => m?.role === 'user' && typeof m.text === 'string' && m.text.trim());
            if (firstUserMsg) {
                titleEl.textContent = firstUserMsg.text.trim().slice(0, 42);
                badgeEl?.classList.add('is-active-thread');
            } else {
                titleEl.textContent = 'Jevexa AI';
                badgeEl?.classList.remove('is-active-thread');
            }
        }
    }

    function isWebSearchAllowed() {
        if (!activeAuthUserId) return false;
        if (planLookupUnknown()) return true; // server quota gate decides
        return !['free', 'lite', 'starter'].includes(currentUserPlan)
            && ['pro', 'max', 'ultra'].includes(maximumChatTier);
    }

    function syncWebSearchUI() {
        const btn = document.getElementById('chatWebSearchBtn');
        const badge = document.getElementById('chatComposerWebBadge');
        const allowed = isWebSearchAllowed();
        if (!allowed && webSearchEnabled) {
            webSearchEnabled = false;
        }
        if (btn) {
            btn.dataset.locked = String(!allowed);
            btn.setAttribute('aria-disabled', String(!allowed));
            btn.classList.toggle('is-locked', !allowed);
            btn.setAttribute('aria-pressed', String(webSearchEnabled));
            btn.classList.toggle('active', webSearchEnabled);
            const labelEl = btn.querySelector('.chat-web-search-label') || btn.querySelector('span:not(.chat-web-search-pill)');
            if (labelEl) {
                labelEl.textContent = 'Web Search';
            }
            const subEl = btn.querySelector('.chat-web-search-sub');
            if (subEl) {
                subEl.innerHTML = !allowed
                    ? 'Current info from the web · +6 credits per search query<small class="chat-plus-sub-line">Pro 15/day · Max 50/day · Ultra 150/day</small>'
                    : 'Current info from the web · +6 credits per search query (a reply may run several)';
            }
            const pillEl = btn.querySelector('.chat-web-search-pill');
            if (pillEl) {
                if (!allowed) {
                    pillEl.innerHTML = '<svg class="jv-composer-icon jv-composer-icon-sm" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>Pro+';
                    pillEl.className = 'chat-web-search-pill is-lock';
                    pillEl.hidden = false;
                } else if (webSearchEnabled) {
                    pillEl.textContent = 'Live';
                    pillEl.className = 'chat-web-search-pill is-live';
                    pillEl.hidden = false;
                } else {
                    pillEl.textContent = '';
                    pillEl.className = 'chat-web-search-pill';
                    pillEl.hidden = true;
                }
            }
            btn.title = !allowed
                ? 'Web Search · Requires Pro (15/day), Max (50/day), or Ultra (150/day) · +6 credits per search query (a reply may run several)'
                : (webSearchEnabled
                    ? 'Web Search ON (+6 credits per search query; a reply may run several) · Click to turn off'
                    : 'Web Search (+6 credits per search query; a reply may run several) · Click to enable');
            btn.setAttribute(
                'aria-label',
                !allowed
                    ? 'Web Search, locked. Requires Pro (15/day), Max (50/day), or Ultra (150/day), +6 credits per search query. Click to view upgrade options.'
                    : `Web Search (+6 credits per search query; a reply may run several): ${webSearchEnabled ? 'Active' : 'Off'}`
            );
        }
        if (badge) {
            badge.hidden = !webSearchEnabled;
            badge.textContent = webSearchEnabled ? 'Live Web Search active (+6 credits per search query)' : '';
        }
        updateComposerCreditEstimate();
    }

    const PLAN_MEMORY_CONFIG = {
        free: { maxMemories: 5, maxMemoryChars: 200, maxHistoryMessages: 6, label: 'Free Plan' },
        lite: { maxMemories: 15, maxMemoryChars: 350, maxHistoryMessages: 12, label: 'Lite Plan' },
        starter: { maxMemories: 15, maxMemoryChars: 350, maxHistoryMessages: 12, label: 'Lite Plan' },
        pro: { maxMemories: 35, maxMemoryChars: 500, maxHistoryMessages: 20, label: 'Pro Plan' },
        max: { maxMemories: 75, maxMemoryChars: 800, maxHistoryMessages: 32, label: 'Max Plan' },
        business: { maxMemories: 75, maxMemoryChars: 800, maxHistoryMessages: 32, label: 'Max Plan' },
        ultra: { maxMemories: 150, maxMemoryChars: 1200, maxHistoryMessages: 50, label: 'Ultra Plan' }
    };

    function getUserPlanMemoryLimits() {
        const planKey = (currentUserPlan || 'free').toLowerCase();
        return PLAN_MEMORY_CONFIG[planKey] || PLAN_MEMORY_CONFIG.free;
    }

    const DEFAULT_CHAT_SETTINGS = Object.freeze({
        aboutUser: '',
        responseStyle: '',
        language: 'auto',
        tone: 'default',
        behavior: 'standard',
        codeDepth: 'full',
        density: 'comfortable',
        theme: 'dark',
        reducedMotion: false,
        defaultTier: 'lite',
        showWelcomePrompts: true,
        enterToSend: true,
        streamReplies: true,
        defaultThinking: 'instant',
        autoScroll: true,
        showTimestamps: true,
        markdownEnabled: true,
        mathEnabled: true,
        codeWrap: false,
        voiceURI: '',
        voiceRate: 1,
        voiceAutoPlay: false,
        notifyToasts: true,
        notifySound: false,
        notifyErrors: true,
        saveHistory: true,
        fontSize: 'md',
        highContrast: false
    });

    let chatCustomSettings = { ...DEFAULT_CHAT_SETTINGS };

    let userMemories = [];
    let memoryRevision = 0;
    const memoryWrites = new Map();
    let renamingSessionId = null;
    let openMenuSessionId = null;
    let chatViewFilter = 'active';
    let renderedStartOffset = 0;
    let activeSpeechRecognition = null;
    let activeSpeakingRowIndex = null;
    let isListeningVoice = false;

    function notifyChat(message, { isError = false } = {}) {
        if (!message) return;
        if (isError && chatCustomSettings.notifyErrors === false) return;
        if (!isError && chatCustomSettings.notifyToasts === false) return;
        if (typeof window.showToast === 'function') window.showToast(message);
    }

    function playCompletionChime() {
        if (!chatCustomSettings.notifySound) return;
        try {
            const AudioCtx = window.AudioContext || window.webkitAudioContext;
            if (!AudioCtx) return;
            const ctx = new AudioCtx();
            const now = ctx.currentTime;
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(587.33, now);
            osc.frequency.exponentialRampToValueAtTime(880, now + 0.14);
            gain.gain.setValueAtTime(0.001, now);
            gain.gain.exponentialRampToValueAtTime(0.07, now + 0.03);
            gain.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start(now);
            osc.stop(now + 0.3);
            osc.onended = () => { try { void ctx.close(); } catch (_) {} };
        } catch (_) {}
    }

    function stopSpeechPlayback() {
        try {
            if (typeof window.speechSynthesis !== 'undefined') window.speechSynthesis.cancel();
        } catch (_) {}
        activeSpeakingRowIndex = null;
        messages?.querySelectorAll('[data-chat-action="speak"].is-speaking').forEach(btn => {
            btn.classList.remove('is-speaking');
            btn.setAttribute('aria-label', 'Read aloud');
            btn.title = 'Read aloud';
            btn.innerHTML = '<i class="fas fa-volume-high" aria-hidden="true"></i><span>Read</span>';
        });
    }

    function stripMarkdownForSpeech(raw) {
        return String(raw || '')
            .replace(/```[\s\S]*?```/g, ' code block omitted. ')
            .replace(/`([^`]+)`/g, '$1')
            .replace(/\$\$[\s\S]*?\$\$/g, ' math expression. ')
            .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
            .replace(/[*_~#>|]+/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 3500);
    }

    function speakTextAloud(rawText, rowBtn = null, msgIndex = null) {
        if (typeof window.speechSynthesis === 'undefined' || typeof window.SpeechSynthesisUtterance === 'undefined') {
            setStatus('Text-to-Speech is not supported in this browser.');
            return;
        }
        if (rowBtn && activeSpeakingRowIndex === msgIndex) {
            stopSpeechPlayback();
            return;
        }
        stopSpeechPlayback();
        const plain = stripMarkdownForSpeech(rawText);
        if (!plain) return;
        try {
            const utter = new SpeechSynthesisUtterance(plain);
            const rate = Number(chatCustomSettings.voiceRate);
            utter.rate = Number.isFinite(rate) ? Math.min(1.8, Math.max(0.7, rate)) : 1;
            const voices = window.speechSynthesis.getVoices() || [];
            if (chatCustomSettings.voiceURI) {
                const chosen = voices.find(v => v.voiceURI === chatCustomSettings.voiceURI);
                if (chosen) utter.voice = chosen;
            }
            activeSpeakingRowIndex = msgIndex;
            if (rowBtn) {
                rowBtn.classList.add('is-speaking');
                rowBtn.setAttribute('aria-label', 'Stop reading aloud');
                rowBtn.title = 'Stop reading';
                rowBtn.innerHTML = '<i class="fas fa-volume-xmark" aria-hidden="true"></i><span>Stop</span>';
            }
            utter.onend = () => { if (activeSpeakingRowIndex === msgIndex) stopSpeechPlayback(); };
            utter.onerror = (event) => { if (activeSpeakingRowIndex === msgIndex) stopSpeechPlayback(); if (event?.error && event.error !== 'canceled' && event.error !== 'interrupted') setStatus('Text-to-Speech failed — this message could not be read aloud in your browser.'); };
            window.speechSynthesis.speak(utter);
        } catch (_) {
            stopSpeechPlayback();
            setStatus('Text-to-Speech failed — this message could not be read aloud in your browser.');
        }
    }

    function stopVoiceRecognition() {
        isListeningVoice = false;
        if (activeSpeechRecognition) {
            try { activeSpeechRecognition.stop(); } catch (_) {}
            activeSpeechRecognition = null;
        }
        const btn = document.getElementById('chatVoiceBtn');
        const bar = document.getElementById('chatVoiceStatusBar');
        if (btn) {
            btn.classList.remove('is-listening');
            btn.setAttribute('aria-pressed', 'false');
            btn.setAttribute('aria-label', 'Voice input (speech to text)');
            btn.innerHTML = '<svg class="jv-composer-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><path d="M12 19v3"/></svg>';
        }
        if (bar) bar.hidden = true;
    }

    function updateSidebarProfile(user = (typeof currentUser !== 'undefined' ? currentUser : null)) {
        const avatarEl = document.getElementById('chatProfileAvatar');
        const nameEl = document.getElementById('chatProfileName');
        const planEl = document.getElementById('chatProfilePlan');
        const actionBtn = document.getElementById('chatProfileActionBtn');
        if (!nameEl && !planEl && !avatarEl) return;
        const resolvedUser = user?.id ? user : (activeAuthUserId ? { id: activeAuthUserId, email: window.currentUser?.email || '', user_metadata: window.currentUser?.user_metadata || {} } : null);
        if (resolvedUser) {
            const fullName = typeof resolvedUser.user_metadata?.full_name === 'string' ? resolvedUser.user_metadata.full_name.trim() : '';
            const email = typeof resolvedUser.email === 'string' ? resolvedUser.email.trim() : '';
            const displayName = fullName || (email ? email.split('@')[0] : 'Account');
            const initials = displayName.split(/\s+/).filter(Boolean).slice(0, 2).map(p => p[0].toUpperCase()).join('') || 'U';
            const planLabel = (PLAN_MEMORY_CONFIG[(currentUserPlan || 'free').toLowerCase()] || PLAN_MEMORY_CONFIG.free).label;
            if (avatarEl) {
                const rawAvatar = String(resolvedUser.user_metadata?.avatar_url || '').trim();
                const safeAvatar = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(rawAvatar)
                    ? rawAvatar
                    : (() => { try { const u = new URL(rawAvatar); return u.protocol === 'https:' ? u.href : ''; } catch (_) { return ''; } })();
                avatarEl.textContent = initials;
                if (safeAvatar) {
                    const img = document.createElement('img');
                    img.src = safeAvatar;
                    img.alt = '';
                    img.referrerPolicy = 'no-referrer';
                    img.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;border-radius:inherit';
                    img.onerror = () => img.remove();
                    avatarEl.style.position = 'relative';
                    avatarEl.style.overflow = 'hidden';
                    avatarEl.appendChild(img);
                }
                avatarEl.classList.add('is-signed-in');
            }
            if (nameEl) nameEl.textContent = displayName.slice(0, 32);
            if (planEl) planEl.textContent = email ? `${planLabel} · ${email}` : planLabel;
            if (actionBtn) {
                actionBtn.setAttribute('aria-label', 'Open account settings');
                actionBtn.title = 'Open settings';
                actionBtn.innerHTML = '<i class="fas fa-sliders" aria-hidden="true"></i>';
            }
        } else {
            if (avatarEl) {
                avatarEl.textContent = 'G';
                avatarEl.classList.remove('is-signed-in');
            }
            // r126: localize through the dictionary directly; setting
            // the English source after i18n rendered left "Guest
            // Preview" English under Urdu/Arabic.
            const tr = (s) => window.JEVEXA_I18N?.t ? window.JEVEXA_I18N.t(s) : s;
            if (nameEl) nameEl.textContent = tr('Guest Preview');
            if (planEl) planEl.textContent = tr('Sign in');
            if (actionBtn) {
                actionBtn.setAttribute('aria-label', 'Sign in to account');
                actionBtn.title = 'Sign in';
                actionBtn.innerHTML = '<i class="fas fa-arrow-right" aria-hidden="true"></i>';
            }
        }
    }

    if (!window.__jevexaChatSettingsUpdatedBound) {
        window.__jevexaChatSettingsUpdatedBound = true;
        window.addEventListener('jevexa-chat-settings-updated', () => {
            try {
                if (typeof loadCustomSettings === 'function') loadCustomSettings(typeof activeAuthUserId !== 'undefined' ? activeAuthUserId : (window.currentUser?.id || null));
                if (typeof applyCustomSettingsToUI === 'function') applyCustomSettingsToUI();
            } catch (_) {}
        });
    }
    if (!window.__jevexaProfileUpdatedBound) {
        window.__jevexaProfileUpdatedBound = true;
        window.addEventListener('jevexa-profile-updated', event => {
            updateSidebarProfile(event.detail?.user || null);
        });
    }
    if (!window.__jevexaLanguageSidebarBound) {
        window.__jevexaLanguageSidebarBound = true;
        // r127: dynamic sidebar labels (Guest Preview / Free preview) are
        // written through tr() at profile-render time; i18n's text-node
        // pass then treats the translated value as a new English source,
        // so switching back to Auto left the sidebar in Urdu until
        // reload. Re-render the profile on every language change so the
        // labels follow immediately in both directions.
        window.addEventListener('jevexa-language-changed', () => {
            try { updateSidebarProfile(); } catch (_) {}
            // r179: welcome heading greeting follows the UI language too.
            try { updateChatWelcomeHeading(); } catch (_) {}
        });
    }

    function formatDateGroupLabel(ts) {
        const ms = Number(ts) || Date.now();
        // Day boundaries in the user's effective timezone (Settings choice).
        const dayKey = window.JEVEXA_TIME?.dayKey;
        if (dayKey) {
            const key = dayKey(ms);
            if (key === dayKey(Date.now())) return 'Today';
            if (key === dayKey(Date.now() - 86_400_000)) return 'Yesterday';
        }
        const age = Date.now() - ms;
        if (age < 7 * 86_400_000) return 'Previous 7 Days';
        if (age < 30 * 86_400_000) return 'Previous 30 Days';
        return 'Older';
    }

    function formatMessageTimestamp(ts) {
        const ms = Number(ts);
        if (!Number.isFinite(ms) || ms <= 0) return '';
        try {
            const time = window.JEVEXA_TIME;
            const sameDay = time ? time.dayKey(ms) === time.dayKey(Date.now())
                : new Date(ms).toDateString() === new Date().toDateString();
            if (time) {
                return sameDay
                    ? time.formatTime(ms, { hour: 'numeric', minute: '2-digit' })
                    : time.formatDateTime(ms, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
            }
            const d = new Date(ms);
            return sameDay
                ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
                : d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
        } catch {
            return '';
        }
    }

    function downloadTextFile(filename, content, mimeType = 'text/plain;charset=utf-8') {
        const safeName = String(filename || 'jevexa-chat.txt').replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 80);
        const blob = new Blob([content], { type: mimeType });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = safeName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => { try { URL.revokeObjectURL(url); } catch (_) {} }, 1500);
    }

    function sessionToMarkdown(session) {
        const title = session?.title || 'Jevexa AI Chat';
        const exported = new Date().toISOString();
        const lines = [`# ${title}`, '', `_Exported from JEVEXA AI Studio on ${exported}_`, ''];
        for (const msg of (Array.isArray(session?.messages) ? session.messages : [])) {
            const who = msg.role === 'user' ? 'You' : (msg.meta?.tier ? getActiveEngineLabel(msg.meta.tier) : 'Jevexa AI');
            const ts = msg.meta?.createdAt ? ` · ${new Date(msg.meta.createdAt).toLocaleString()}` : '';
            lines.push(`## ${who}${ts}`, '', String(msg.text || ''), '');
            if (Array.isArray(msg.meta?.sources) && msg.meta.sources.length) {
                lines.push('**Sources:**');
                for (const s of msg.meta.sources) {
                    if (s?.url && /^https?:\/\//i.test(s.url)) lines.push(`- [${s.title || s.url}](${s.url})`);
                }
                lines.push('');
            }
            lines.push('---', '');
        }
        return lines.join('\n');
    }

    function selectorOptions(name) {
        return Array.from(selectorControls[name]?.menu?.querySelectorAll('[role="option"]') || []).filter(option => !option.dataset.group || option.dataset.group === name);
    }

    function updateSelectorDisplay(name) {
        const control = selectorControls[name];
        if (!control?.input || !control.trigger || !control.menu) return;
        const options = selectorOptions(name);
        const selected = options.find(option => option.dataset.value === control.input.value);
        options.forEach(option => {
            const isSelected = option === selected;
            const locked = option.dataset.locked === 'true';
            option.setAttribute('aria-selected', String(isSelected));
            option.removeAttribute('aria-disabled');
            // r150: thinking subtitles are the owner's exact spec,
            // enforced here regardless of static markup drift.
            if (name === 'thinking' && THINKING_SUBTITLES[option.dataset.value]) {
                const subEl = option.querySelector('.chat-option-sub');
                if (subEl) subEl.textContent = chatT(THINKING_SUBTITLES[option.dataset.value]);
            }
            // Loop2: engine plan pill is owner truth (Expert=Max+),
            // enforced on every render so stale markup / a one-time
            // relocation write can never leave 'Ultra' on the Expert
            // row. Extended thinking keeps its correct 'Ultra' pill.
            if (name === 'tier') {
                const planEl = option.querySelector('.chat-option-plan');
                if (planEl) {
                    const pill = enginePlanPillLabel(option.dataset.value);
                    planEl.textContent = pill === 'Free' ? chatT(pill) : pill;
                }
            }
            const optionSubtitle = name === 'thinking'
                ? (THINKING_SUBTITLES[option.dataset.value] || '')
                : '';
            option.setAttribute('aria-label', locked
                ? `${option.dataset.label || option.textContent.trim()}${optionSubtitle ? ' — ' + chatT(optionSubtitle) : ''}${name === 'thinking' ? ' reasoning' : ''}, locked. Requires ${requiredPlanLabel(name === 'thinking' ? 'thinking' : 'engine', option.dataset.value)} plan.`
                : `${option.dataset.label || option.textContent.trim()}${optionSubtitle ? ' — ' + chatT(optionSubtitle) : ''}`);
            option.classList.toggle('is-locked', locked);
            const state = option.querySelector('.chat-option-state');
            // r96 menu polish: grey SVG lock / white SVG check, no emoji.
            if (state) state.innerHTML = locked
                ? '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>'
                : isSelected
                    ? '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M20 6 9 17l-5-5"/></svg>'
                    : '';
        });
        const value = control.trigger.querySelector('.chat-select-value');
        if (value) {
            value.textContent = selected?.dataset.label || control.label;
            if (name === 'tier') {
                value.dataset.compact = selected?.dataset.shortLabel || value.textContent;
            }
        }
        const mirror = document.querySelector('[data-selector="' + name + '"] span');
        if (mirror) mirror.textContent = name === 'tier'
            ? getPublicResponseBrandLabel(selected?.dataset.value)
            : 'Reasoning · ' + value.textContent;
        const engine = document.getElementById('studioEngine');
        if (name === 'tier' && engine) engine.textContent = value.textContent;
        control.trigger.setAttribute('aria-label', `${control.label}: ${selected?.dataset.label || 'Choose'}`);
        if (name === 'tier') {
            const topLabel = document.querySelector('.chat-model-top-label');
            if (topLabel) topLabel.textContent = 'Jevexa ' + (selected?.dataset.label || 'Fast 1.0x');
        }
    }

    function positionChatSelectMenu(name) {
        const control = selectorControls[name];
        if (!control?.menu || !control.trigger || control.menu.hidden) return;
        const triggerRect = (control.anchor || control.trigger).getBoundingClientRect();
        const vw = (window.visualViewport ? window.visualViewport.width : window.innerWidth) || 360;
        const vh = (window.visualViewport ? window.visualViewport.height : window.innerHeight) || 640;
        const vTop = (window.visualViewport ? window.visualViewport.offsetTop : 0) || 0;
        const vLeft = (window.visualViewport ? window.visualViewport.offsetLeft : 0) || 0;
        const margin = 8;

        const portalTarget = document.getElementById('chatbotWindow') || document.body;
        if (control.menu.parentElement !== portalTarget) {
            portalTarget.appendChild(control.menu);
        }

        control.menu.style.position = 'fixed';
        control.menu.style.zIndex = '100005';
        control.menu.style.maxWidth = `calc(${Math.round(vw)}px - 16px)`;
        control.menu.style.maxHeight = `calc(${Math.round(Math.min(vh * 0.84, 580))}px)`;
        control.menu.style.overflowY = 'auto';
        control.menu.style.overscrollBehavior = 'contain';
        control.menu.style.webkitOverflowScrolling = 'touch';

        control.menu.style.width = Math.min(name === 'tier' ? 320 : 280, vw - 2 * margin) + 'px'; // r98h owner: compact professional menus
        const menuWidth = control.menu.offsetWidth;
        const maxMenuHeight = Math.min(vh * 0.84, 580, vh - 2 * margin);
        const menuHeight = Math.min(Math.max(120, control.menu.scrollHeight || control.menu.offsetHeight || 180), Math.max(120, maxMenuHeight));

        const spaceAbove = triggerRect.top - vTop - margin;
        const spaceBelow = (vTop + vh) - triggerRect.bottom - margin;

        let top;
        if (name === 'tier') {
            // r97: engine menu opens BELOW top-left model selector.
            control.menu.dataset.placement = 'below';
            top = triggerRect.bottom + 8;
            if (top + menuHeight > vTop + vh - margin) top = Math.max(vTop + margin, vTop + vh - menuHeight - margin);
        } else if (name === 'thinking') {
            // r98h owner: open DOWNWARD from the click trigger like GPT
            // whenever it fits below (centred empty-state composer);
            // flip above only when docked at the bottom with no room,
            // so the menu never clips off-screen.
            if (spaceBelow >= menuHeight + 8) {
                control.menu.dataset.placement = 'below';
                top = triggerRect.bottom + 8;
            } else {
                control.menu.dataset.placement = 'above';
                top = Math.max(vTop + margin, triggerRect.top - menuHeight - 8);
            }
        } else if (spaceAbove >= menuHeight || spaceAbove >= spaceBelow) {
            control.menu.dataset.placement = 'above';
            top = triggerRect.top - menuHeight - 6;
            if (top < vTop + margin) top = vTop + margin;
        } else {
            control.menu.dataset.placement = 'below';
            top = triggerRect.bottom + 6;
            if (top + menuHeight > vTop + vh - margin) {
                top = Math.max(vTop + margin, vTop + vh - menuHeight - margin);
            }
        }

        let left = name === 'thinking' ? triggerRect.right - menuWidth : triggerRect.left;

        if (left + menuWidth > vLeft + vw - margin) {
            left = vLeft + vw - menuWidth - margin;
        }
        if (left < vLeft + margin) {
            left = vLeft + margin;
        }

        // !important: legacy mobile CSS pins .chat-select-menu with
        // top:auto!important / left:12px!important, which silently beat
        // these inline values and left the menu stuck at the screen top
        // once the composer docked at the bottom (r98 mobile GPT-dock).
        control.menu.style.setProperty('top', `${Math.round(top)}px`, 'important');
        control.menu.style.setProperty('left', `${Math.round(left)}px`, 'important');
        control.menu.style.setProperty('right', 'auto', 'important');
        control.menu.style.setProperty('bottom', 'auto', 'important');
    }

    function closeSelector(name, returnFocus = false) {
        const control = selectorControls[name];
        if (!control?.menu || !control.trigger) return;
        control.menu.hidden = true;
        control.trigger.setAttribute('aria-expanded', 'false');
        const anchor = control.anchor || control.trigger;
        anchor.setAttribute('aria-expanded', 'false');
        control.anchor = null;
        if (returnFocus) anchor.focus({ preventScroll: true });
    }

    function closeOtherSelectors(exceptName) {
        Object.keys(selectorControls).forEach(name => {
            if (name !== exceptName) closeSelector(name);
        });
    }

    function openSelector(name, focusSelected = true, anchor = null) {
        const control = selectorControls[name];
        if (!control?.menu || !control.trigger) return;
        closeOtherSelectors(name);
        control.anchor = anchor;
        anchor?.setAttribute('aria-expanded', 'true');
        control.menu.hidden = false;
        control.trigger.setAttribute('aria-expanded', 'true');
        positionChatSelectMenu(name);
        requestAnimationFrame(() => {
            positionChatSelectMenu(name);
        });
        if (focusSelected) {
            const isTouch = Boolean(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
            if (!isTouch) {
                const selected = selectorOptions(name).find(option => option.dataset.value === control.input?.value);
                (selected || selectorOptions(name)[0])?.focus({ preventScroll: true });
            }
        }
    }

    function setSelectorValue(name, value, dispatchChange = false) {
        const control = selectorControls[name];
        if (!control?.input || !selectorOptions(name).some(option => option.dataset.value === value)) return false;
        control.input.value = value;
        updateSelectorDisplay(name);
        if (dispatchChange) control.input.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
    }

    function selectOption(name, option) {
        const control = selectorControls[name];
        if (!control?.input || !option) return;
        const value = option.dataset.value;

        // Defensive: Ensure maximum values are valid before comparison
        const currentMaximumChatTier = typeof maximumChatTier === 'string' && maximumChatTier.length > 0 ? maximumChatTier : 'lite';
        const currentMaximumThinkingLevel = thinkingOrder.includes(maximumThinkingLevel) ? maximumThinkingLevel : 'low';

        const isLocked = option.dataset.locked === 'true'
            || (name === 'tier' && tierOrder.indexOf(value) > tierOrder.indexOf(currentMaximumChatTier))
            || (name === 'thinking' && thinkingOrder.indexOf(value) > thinkingOrder.indexOf(currentMaximumThinkingLevel));
        if (isLocked) {
            const requiredPlan = requiredPlanFor(name, value);
            // Capture the visible anchor before closeSelector clears it
            // (the tier trigger itself is hidden/disabled behind the
            // model top button — r98 M8).
            const visibleAnchor = control.anchor || control.trigger;
            closeSelector(name);
            if (typeof window.JEVEXA_SHOW_UPGRADE_MODAL === 'function') {
                window.JEVEXA_SHOW_UPGRADE_MODAL(requiredPlan, name === 'thinking' ? `${option.dataset.label} thinking` : (option.dataset.label || control.label), visibleAnchor);
            } else if (typeof window.showToast === 'function') {
                window.showToast(`Upgrade to ${requiredPlan} Plan to unlock this feature.`);
            } else {
                setStatus(`Upgrade to ${requiredPlan} Plan to unlock this feature.`);
            }
            if (typeof window.JEVEXA_SHOW_UPGRADE_MODAL !== 'function') visibleAnchor.focus({ preventScroll: true });
            return;
        }
        control.input.value = value;
        control.input.dispatchEvent(new Event('change', { bubbles: true }));
        updateSelectorDisplay(name);
        closeSelector(name, true);
    }

    function wireCustomSelector(name) {
        const control = selectorControls[name];
        if (!control?.trigger || !control.menu) return;
        control.trigger.addEventListener('click', (event) => {
            event?.stopPropagation?.();
            if (control.menu.hidden) openSelector(name);
            else closeSelector(name);
        });
        control.trigger.addEventListener('keydown', event => {
            if (!['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) return;
            event.preventDefault();
            openSelector(name);
        });
        control.menu.addEventListener('click', event => {
            const target = event.target instanceof Element ? event.target.closest('[role="option"]') : null;
            if (target && control.menu.contains(target)) {
                event?.stopPropagation?.();
                selectOption(target.dataset.group || name, target);
            }
        });
        control.menu.addEventListener('keydown', event => {
            const options = Array.from(control.menu.querySelectorAll('[role="option"]')).filter(option => !option.closest('[hidden]'));
            const currentIndex = options.indexOf(event.target);
            let nextIndex = currentIndex;
            if (event.key === 'ArrowDown') nextIndex = (currentIndex + 1 + options.length) % options.length;
            else if (event.key === 'ArrowUp') nextIndex = (currentIndex - 1 + options.length) % options.length;
            else if (event.key === 'Home') nextIndex = 0;
            else if (event.key === 'End') nextIndex = options.length - 1;
            else if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                closeSelector(name, true);
                return;
            } else if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                selectOption(options[currentIndex]?.dataset.group || name, options[currentIndex]);
                return;
            } else return;
            event.preventDefault();
            options[nextIndex]?.focus({ preventScroll: true });
        });
        updateSelectorDisplay(name);
    }

    Object.keys(selectorControls).forEach(wireCustomSelector);
    function handleOutsideSelectClick(event) {
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest('.chat-select, .chat-select-menu, [data-selector], .chat-model-top-btn')) return;
        Object.keys(selectorControls).forEach(name => closeSelector(name));
    }
    document.addEventListener('pointerdown', handleOutsideSelectClick, { capture: true, passive: true });

    const repositionOpenSelectors = () => {
        Object.keys(selectorControls).forEach(name => {
            if (selectorControls[name]?.menu && !selectorControls[name].menu.hidden) {
                positionChatSelectMenu(name);
            }
        });
    };
    let selectorPositionFrame = 0;
    const scheduleSelectorReposition = () => {
        if (selectorPositionFrame) return;
        if (!document.querySelector('.chat-select-menu:not([hidden])')) return;
        selectorPositionFrame = window.requestAnimationFrame(() => {
            selectorPositionFrame = 0;
            if (document.querySelector('.chat-select-menu:not([hidden])')) repositionOpenSelectors();
        });
    };
    window.addEventListener('resize', scheduleSelectorReposition, { passive: true });
    if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', scheduleSelectorReposition, { passive: true });
        window.visualViewport.addEventListener('scroll', scheduleSelectorReposition, { passive: true });
    }
    messages?.addEventListener('scroll', scheduleSelectorReposition, { passive: true });

    window.JEVEXA_CLOSE_SELECTORS = () => {
        Object.keys(selectorControls).forEach(name => closeSelector(name));
    };
    window.JEVEXA_POSITION_SELECTORS = repositionOpenSelectors;

    function appendSearchHighlight(element, text, query) {
        const lowerText = text.toLowerCase();
        const matchIndex = query ? lowerText.indexOf(query) : -1;
        if (matchIndex < 0) {
            element.textContent = text;
            return;
        }
        element.append(document.createTextNode(text.slice(0, matchIndex)));
        const match = document.createElement('mark');
        match.textContent = text.slice(matchIndex, matchIndex + query.length);
        element.append(match, document.createTextNode(text.slice(matchIndex + query.length)));
    }

    function updateChatWelcome(user = (typeof currentUser !== 'undefined' ? currentUser : null)) {
        updateSidebarProfile(user);
        updateChatWelcomeHeading(user);
    }

    // r179: time-aware welcome heading. Uses the regional module when
    // present (window.JEVEXA_REGIONAL.greetingText(lang, key, name) /
    // greetingKey(hour)); otherwise falls back to the dictionary
    // greeting for the local hour in the effective timezone. The name
    // is the account display name only — never email-derived.
    function updateChatWelcomeHeading(user) {
        const heading = document.getElementById('chatWelcomeTitle');
        if (!heading) return;
        try {
            const resolvedUser = user?.id ? user
                : (typeof currentUser !== 'undefined' && currentUser?.id ? currentUser : null);
            const fullName = String(resolvedUser?.user_metadata?.full_name
                || resolvedUser?.user_metadata?.name || '').trim();
            const firstName = fullName ? fullName.split(/\s+/)[0].slice(0, 40) : '';
            const lang = window.JEVEXA_I18N?.getLanguage?.() || 'en';
            let hour = new Date().getHours();
            try {
                const zone = window.JEVEXA_REGIONAL?.effectiveZone?.()
                    || window.JEVEXA_TIME?.effectiveZone?.();
                if (zone) {
                    const part = new Intl.DateTimeFormat('en-GB', {
                        timeZone: zone, hour: '2-digit', hourCycle: 'h23'
                    }).formatToParts(new Date()).find(p => p.type === 'hour');
                    const parsedHour = Number(part?.value);
                    if (Number.isInteger(parsedHour) && parsedHour >= 0 && parsedHour <= 23) {
                        hour = parsedHour;
                    }
                }
            } catch (_) { /* browser-local hour stays */ }
            let text = '';
            const regional = window.JEVEXA_REGIONAL;
            if (regional?.greeting) {
                // Regional engine owns language + timezone + the
                // greeting on/off preference; "" means greeting off,
                // so the static heading stays untouched.
                try { text = String(regional.greeting(firstName) || '').trim(); }
                catch (_) { text = ''; }
                if (!text) return;
            } else if (regional?.greetingText && regional?.greetingKey) {
                try {
                    text = String(regional.greetingText(lang, regional.greetingKey(hour), { name: firstName }) || '').trim();
                } catch (_) { text = ''; }
            }
            if (!text) {
                const key = hour >= 5 && hour < 12 ? 'Good morning'
                    : hour >= 12 && hour < 17 ? 'Good afternoon' : 'Good evening';
                const greeting = chatT(key);
                text = firstName ? `${greeting}, ${firstName}` : greeting;
            }
            // The heading is written already-localized; keep the i18n
            // text-node pass from treating it as an English source.
            heading.setAttribute('data-i18n-skip', '');
            if (heading.textContent !== text) heading.textContent = text;
        } catch (_) { /* static heading stays */ }
    }

    function syncChatDefaults() {
        for (const [id, order, max, current] of [
            ['chatDefaultTierSelect', tierOrder, maximumChatTier, chatCustomSettings.defaultTier],
            ['chatDefaultThinking', thinkingOrder, maximumThinkingLevel, canonicalThinkingPref(chatCustomSettings.defaultThinking)]
        ]) {
            const select = document.getElementById(id);
            if (!select) continue;
            for (const option of select.options) option.disabled = order.indexOf(option.value) > order.indexOf(max);
            select.value = order.includes(current) && order.indexOf(current) <= order.indexOf(max) ? current : (id === 'chatDefaultThinking' ? max : order[0]);
        }
    }

    function lockChatTiers() {
        if (!tierSelect) return;
        maximumChatTier = 'lite';
        currentTier = 'lite';
        tierSelect.value = 'lite';
        selectorOptions('tier').forEach(option => {
            option.dataset.locked = String(option.dataset.value !== 'lite');
        });
        updateSelectorDisplay('tier');
        tierSelect.setAttribute('aria-label', 'AI chat tier. Sign in to confirm your maximum tier.');
        if (thinkingSelect) {
            // Guest reasoning: Instant + Low unlocked, Medium+ locked.
            maximumThinkingLevel = 'low';
            const guestLevel = canonicalThinkingPref(chatCustomSettings.defaultThinking);
            currentThinkingLevel = thinkingOrder.indexOf(guestLevel) <= thinkingOrder.indexOf('low') ? guestLevel : 'instant';
            thinkingSelect.value = currentThinkingLevel;
            selectorOptions('thinking').forEach(option => {
                option.dataset.locked = String(thinkingOrder.indexOf(option.dataset.value) > thinkingOrder.indexOf('low'));
            });
            updateSelectorDisplay('thinking');
        }
        webSearchEnabled = false;
        syncWebSearchUI();
    }

    function clearAccountChatState() {
        const prevUserId = historyUserId || activeAuthUserId;
        if (prevUserId && activeChatId && conversation.length > 0) {
            const activeSess = chatSessions.find(item => item.id === activeChatId);
            if (activeSess) {
                activeSess.messages = conversation.slice(-100);
                activeSess.updatedAt = Date.now();
                saveChatSessions();
            }
        }
        saveChatDraft(prevUserId);
        abortInFlightChatRequest();
        stopSpeechPlayback();
        stopVoiceRecognition();
        conversation.length = 0;
        chatSessions = [];
        activeChatId = null;
        historyUserId = null;
        activeAuthUserId = null;
        cachedAuthSession = null;
        ambiguousRequestId = null;
        lastTurnCreditUsage = null;
        currentUserPlan = 'free';
        currentPlanKnown = false;
        planLookupAttempts = 0;
        if (planLookupRetryTimer !== null) { clearTimeout(planLookupRetryTimer); planLookupRetryTimer = null; }
        imageMode = false;
        pendingImageRequest = null;
        renamingSessionId = null;
        openMenuSessionId = null;
        chatViewFilter = 'active';
        renderedStartOffset = 0;
        userMemories = [];
        memoryRevision++;
        const memoryDraft = /** @type {HTMLInputElement | null} */ (document.getElementById('chatNewMemoryInput'));
        if (memoryDraft) memoryDraft.value = '';
        loadCustomSettings(null);
        // Phase-3 QA: a settings snapshot from the previous account must
        // never be restored/saved under the next account via Cancel.
        try { window.JEVEXA_INVALIDATE_SETTINGS_SNAPSHOT?.(); } catch (_) {}
        document.querySelectorAll('.chat-history-dropdown-menu').forEach(el => el.remove());
        const confirmModal = document.getElementById('chatConfirmModal');
        if (confirmModal) {
            confirmModal.classList.remove('open');
            confirmModal.hidden = true;
            confirmModal.setAttribute('aria-hidden', 'true');
        }
        messages?.querySelectorAll('.message:not([data-chat-welcome])').forEach(message => message.remove());
        const welcome = messages?.querySelector('[data-chat-welcome]');
        if (welcome) welcome.hidden = false;
        const emptyState = document.getElementById('chatEmptyState');
        if (emptyState) emptyState.hidden = false;
        clearTurnstileNotice();
        pendingAttachments.length = 0;
        renderAttachments();
        lockChatTiers();
        applyCustomSettingsToUI();
        renderMemoriesUI();
        renderChatHistory();
        updateChatWelcome(null);
        updateChatHeaderTitle('Jevexa AI');
        if (input) {
            input.value = '';
            input.style.height = 'auto';
        }
        restoreChatDraft(null);
        syncImagePickerUI();
        setStatus('Please sign in to use the AI chatbot.');
    }

    function conversationKey(userId) {
        return `jevexa_${userId}_chat_sessions`;
    }

    function activeChatKey(userId) {
        return `jevexa_${userId}_active_chat_id`;
    }

    function explicitNewChatKey(userId) {
        return `jevexa_${userId}_explicit_new_chat`;
    }

    // Final-master A1: local deletion tombstones. Without them, a stale
    // tab/device (or a failed cloud DELETE) re-uploads a deleted chat on
    // the next merge, because absence remotely looked like "not uploaded".
    // Tombstones are per-account, capped, and expire after 90 days.
    // Cross-device server tombstones ship with the prepared migration;
    // these stop same-device/tab resurrection immediately.
    function tombstoneKey(userId) {
        return `jevexa_${userId}_chat_tombstones`;
    }
    function readTombstones(userId) {
        if (!userId) return { ids: {}, clearedBefore: 0 };
        try {
            const parsed = JSON.parse(localStorage.getItem(tombstoneKey(userId)) || 'null');
            if (parsed && typeof parsed === 'object') {
                const cutoff = Date.now() - 90 * 24 * 60 * 60 * 1000;
                const ids = {};
                for (const [id, at] of Object.entries(parsed.ids || {})) {
                    if (Number(at) > cutoff) ids[id] = Number(at);
                }
                return { ids, clearedBefore: Number(parsed.clearedBefore) || 0 };
            }
        } catch (_) {}
        return { ids: {}, clearedBefore: 0 };
    }
    function writeTombstones(userId, tomb) {
        if (!userId) return;
        try {
            const entries = Object.entries(tomb.ids).sort((a, b) => b[1] - a[1]).slice(0, 200);
            localStorage.setItem(tombstoneKey(userId), JSON.stringify({
                ids: Object.fromEntries(entries),
                clearedBefore: tomb.clearedBefore || 0
            }));
        } catch (_) {}
    }
    function recordChatTombstone(userId, sessionId) {
        if (!userId || !sessionId) return;
        const tomb = readTombstones(userId);
        tomb.ids[sessionId] = Date.now();
        writeTombstones(userId, tomb);
    }
    function recordClearAllWatermark(userId) {
        if (!userId) return;
        const tomb = readTombstones(userId);
        tomb.clearedBefore = Date.now();
        writeTombstones(userId, tomb);
    }
    function isChatTombstoned(tomb, session) {
        if (!session?.id) return false;
        if (tomb.ids[session.id]) return true;
        return tomb.clearedBefore > 0 && Number(session.updatedAt || 0) <= tomb.clearedBefore;
    }

    // r120 C-05: consume SERVER tombstones/watermark from sync
    // responses so a chat/memory deleted on another device is purged
    // here and can never be re-uploaded by this stale device.
    // Assumed contract (coordinator reconciles with Specialist B):
    //   GET /api/chat/sessions -> { ok, sessions, tombstones?:
    //     { ids: [id | {id, deleted_at}], clearedBefore: ms|ISO } }
    //   GET /api/memories -> { ok, memories, tombstones?:
    //     { ids: [id | {id, deleted_at}], clearedBefore: ms|ISO } }
    // Alternate field spellings are accepted defensively. Absent
    // tombstones (pre-migration server) degrade to local-only
    // behaviour exactly as before — nothing is purged on absence.
    function parseTombstoneTimestamp(value) {
        if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
            return value < 1e12 ? Math.round(value * 1000) : Math.round(value);
        }
        if (typeof value === 'string' && value.trim()) {
            const numeric = Number(value);
            if (Number.isFinite(numeric) && numeric > 0) return parseTombstoneTimestamp(numeric);
            const parsed = Date.parse(value);
            if (Number.isFinite(parsed) && parsed > 0) return parsed;
        }
        return 0;
    }
    function parseServerTombstones(data, kind) {
        const empty = { ids: {}, clearedBefore: 0, present: false };
        if (!data || typeof data !== 'object') return empty;
        const idKeys = kind === 'memory'
            ? ['memoryIds', 'memory_ids', 'deletedMemoryIds']
            : ['chatIds', 'sessionIds', 'chat_ids', 'session_ids', 'deletedChatIds'];
        const containers = [data.tombstones, data[kind === 'memory' ? 'memoryTombstones' : 'chatTombstones'], data.tombstone ? [data.tombstone] : null];
        const lists = [];
        let clearedBefore = 0;
        let present = false;
        const readWatermark = source => {
            if (!source || typeof source !== 'object') return;
            for (const key of ['clearedBefore', 'cleared_before', 'clearAllWatermark', 'clear_all_watermark', 'watermark',
                kind === 'memory' ? 'memoryClearedBefore' : 'chatClearedBefore']) {
                const at = parseTombstoneTimestamp(source[key]);
                if (at > clearedBefore) { clearedBefore = at; present = true; }
            }
        };
        readWatermark(data);
        for (const container of containers) {
            if (Array.isArray(container)) { lists.push(container); present = true; continue; }
            if (!container || typeof container !== 'object') continue;
            present = true;
            readWatermark(container);
            if (Array.isArray(container.ids)) lists.push(container.ids);
            for (const key of idKeys) if (Array.isArray(container[key])) lists.push(container[key]);
        }
        for (const key of [...idKeys, 'deletedIds']) {
            if (Array.isArray(data[key])) { lists.push(data[key]); present = true; }
        }
        const ids = {};
        for (const list of lists) {
            for (const entry of list.slice(0, 500)) {
                const id = typeof entry === 'string' ? entry
                    : (entry?.id || entry?.session_id || entry?.sessionId || entry?.memory_id || entry?.memoryId);
                if (typeof id !== 'string' || !id.trim()) continue;
                const at = parseTombstoneTimestamp(
                    entry?.deleted_at ?? entry?.deletedAt ?? entry?.at) || Date.now();
                const cleanId = id.trim().slice(0, 128);
                ids[cleanId] = Math.max(ids[cleanId] || 0, at);
            }
        }
        return { ids, clearedBefore, present };
    }
    window.JEVEXA_PARSE_SERVER_TOMBSTONES = parseServerTombstones;

    // Merge server chat tombstones into the local store and purge any
    // local sessions they cover. Returns the merged tombstone state.
    function applyServerChatTombstones(userId, data) {
        const tomb = readTombstones(userId);
        if (!userId) return tomb;
        const server = parseServerTombstones(data, 'chat');
        if (!server.present) return tomb;
        for (const [id, at] of Object.entries(server.ids)) {
            tomb.ids[id] = Math.max(tomb.ids[id] || 0, at);
        }
        if (server.clearedBefore > tomb.clearedBefore) tomb.clearedBefore = server.clearedBefore;
        writeTombstones(userId, tomb);
        if (historyUserId === userId && chatSessions.length) {
            const before = chatSessions.length;
            const activeSession = activeChatId ? chatSessions.find(s => s.id === activeChatId) : null;
            const activePurged = Boolean(activeSession && isChatTombstoned(tomb, activeSession));
            chatSessions = chatSessions.filter(s => !isChatTombstoned(tomb, s));
            if (chatSessions.length !== before) {
                if (activePurged && !sending) {
                    activeChatId = null;
                    conversation.length = 0;
                    messages?.querySelectorAll('.message:not([data-chat-welcome])').forEach(m => m.remove());
                    const welcome = messages?.querySelector('[data-chat-welcome]');
                    if (welcome) welcome.hidden = false;
                    const emptyState = document.getElementById('chatEmptyState');
                    if (emptyState) emptyState.hidden = false;
                    try { localStorage.removeItem(activeChatKey(userId)); } catch (_) {}
                }
                saveChatSessions();
            }
        }
        return tomb;
    }

    // Merge server memory tombstones locally and purge covered
    // memories so they leave display AND chat use on this device.
    function applyServerMemoryTombstones(userId, data) {
        if (!userId) return readMemoryTombstones(userId);
        const server = parseServerTombstones(data, 'memory');
        if (!server.present) return readMemoryTombstones(userId);
        recordMemoryTombstones(userId, Object.keys(server.ids));
        const watermarkKey = `jevexa_${userId}_memory_cleared_before`;
        let watermark = 0;
        try { watermark = Number(localStorage.getItem(watermarkKey)) || 0; } catch (_) {}
        if (server.clearedBefore > watermark) {
            watermark = server.clearedBefore;
            try { localStorage.setItem(watermarkKey, String(watermark)); } catch (_) {}
        }
        const tombIds = readMemoryTombstones(userId);
        if (historyUserId === userId && userMemories.length) {
            const before = userMemories.length;
            userMemories = userMemories.filter(mem => {
                if (mem?.id != null && tombIds.has(String(mem.id))) return false;
                if (watermark > 0) {
                    const at = parseTombstoneTimestamp(
                        mem?.updatedAt ?? mem?.updated_at ?? mem?.createdAt ?? mem?.created_at);
                    if (at > 0 && at <= watermark) return false;
                }
                return true;
            });
            if (userMemories.length !== before) saveMemories(userId);
        }
        return tombIds;
    }

    function draftKey(userId, chatId = activeChatId) {
        const bucket = chatId || 'new';
        return userId ? `jevexa_${userId}_chat_draft_${bucket}` : `jevexa_guest_chat_draft_${bucket}`;
    }

    function saveChatDraft(userIdOverride = undefined) {
        if (!input) return;
        const uid = userIdOverride !== undefined
            ? userIdOverride
            : (historyUserId || activeAuthUserId || getPersistedUserId());
        // Guests always start with an empty input (C6: never store a guest draft).
        // It could never be restored
        // (privacy restore below), so writing it only left unsent text
        // readable in storage on a shared browser.
        if (!uid) return;
        const key = draftKey(uid);
        // Final-master A3: Save History OFF means unsent draft text is not
        // written to history storage either (the settings hint promises it).
        if (typeof chatCustomSettings !== 'undefined' && chatCustomSettings?.saveHistory === false) {
            try { localStorage.removeItem(key); } catch (_) {}
            return;
        }
        try {
            const val = input.value;
            if (val && val.length > 0) {
                localStorage.setItem(key, val.slice(0, 16000));
            } else {
                localStorage.removeItem(key);
            }
        } catch (_) {}
    }

    function restoreChatDraft(userIdOverride = undefined, force = false) {
        if (!input) return;
        const uid = userIdOverride !== undefined
            ? userIdOverride
            : (historyUserId || activeAuthUserId || getPersistedUserId());
        if (!uid) {
            // Guest: remove any legacy stored draft, start clean.
            try { localStorage.removeItem(draftKey(null)); } catch (_) {}
            input.value = '';
            input.style.height = '';
            input.closest('.chat-composer-dock')?.classList.remove('is-multiline');
            updateSendButtonState();
            return;
        }
        try {
            const savedDraft = localStorage.getItem(draftKey(uid));
            if (typeof savedDraft === 'string' && (force || (savedDraft.length > 0 && !input.value))) {
                input.value = savedDraft;
                resizeChatInput();
            } else if (force) {
                input.value = '';
                resizeChatInput();
            }
        } catch (_) {}
    }

    function clearChatDraft(userIdOverride = undefined) {
        const uid = userIdOverride !== undefined
            ? userIdOverride
            : (historyUserId || activeAuthUserId || getPersistedUserId());
        try {
            localStorage.removeItem(draftKey(uid));
        } catch (_) {}
    }

    function getPersistedUserId() {
        try {
            const cached = localStorage.getItem('jevexa_persisted_session');
            if (cached) {
                const parsed = JSON.parse(cached);
                const exp = Number(parsed?.expires_at || parsed?.expiresAt || 0);
                if (parsed?.user?.id && (!exp || exp * 1000 > Date.now())) return parsed.user.id;
            }
            for (let i = 0; i < localStorage.length; i++) {
                const key = localStorage.key(i);
                if (key && key.startsWith('sb-') && key.endsWith('-auth-token')) {
                    const val = localStorage.getItem(key);
                    if (val) {
                        const parsed = JSON.parse(val);
                        const user = parsed?.user || parsed?.currentSession?.user;
                        const exp = Number(parsed?.expires_at || parsed?.currentSession?.expires_at || 0);
                        if (user?.id && (!exp || exp * 1000 > Date.now())) return user.id;
                    }
                }
            }
        } catch (_) {}
        return null;
    }

    function positionChatDropdownMenu(menu, triggerBtn) {
        if (!menu || !triggerBtn) return;
        const triggerRect = triggerBtn.getBoundingClientRect();
        const menuWidth = Math.max(154, menu.offsetWidth || 154);
        const menuHeight = Math.max(168, menu.offsetHeight || 168);
        const vw = window.innerWidth || document.documentElement.clientWidth || 360;
        const vh = window.innerHeight || document.documentElement.clientHeight || 640;
        const margin = 8;

        const spaceBelow = vh - triggerRect.bottom - margin;
        const spaceAbove = triggerRect.top - margin;

        let top;
        if (spaceBelow < menuHeight && spaceAbove >= spaceBelow) {
            menu.classList.add('menu-dropup');
            top = triggerRect.top - menuHeight - 4;
        } else {
            menu.classList.remove('menu-dropup');
            top = triggerRect.bottom + 4;
        }

        let left = triggerRect.right - menuWidth;

        // Viewport collision bounds enforcement
        if (left + menuWidth > vw - margin) {
            left = vw - menuWidth - margin;
        }
        if (left < margin) {
            left = margin;
        }
        top = Math.max(margin, Math.min(vh - menuHeight - margin, top));

        menu.style.position = 'fixed';
        menu.style.top = `${Math.round(top)}px`;
        menu.style.left = `${Math.round(left)}px`;
        menu.style.zIndex = '99999';
    }

    let activeConfirmClose = null;
    function openChatConfirmModal(options = {}) {
        const {
            title = 'Delete chat?',
            message = 'This will permanently delete this conversation and its history.',
            confirmText = 'Delete',
            cancelText = 'Cancel',
            danger = true,
            iconClass = 'fa-trash-can',
            onConfirm,
            onCancel
        } = options;

        const modal = document.getElementById('chatConfirmModal');
        if (!modal) {
            // r118 fail-safe: a destructive action must NEVER run
            // unconfirmed because the confirm UI is missing.
            if (typeof window.showToast === 'function') window.showToast('⚠ Confirmation is unavailable right now. Nothing was changed.');
            if (typeof onCancel === 'function') onCancel();
            return;
        }

        const titleEl = document.getElementById('chatConfirmTitle');
        const msgEl = document.getElementById('chatConfirmMessage');
        const okBtn = document.getElementById('chatConfirmOkBtn');
        const cancelBtn = document.getElementById('chatConfirmCancelBtn');
        const iconEl = document.getElementById('chatConfirmIcon');
        const iconWrap = document.getElementById('chatConfirmIconWrap');
        const dialog = modal.querySelector('.chat-confirm-dialog');

        if (titleEl) titleEl.textContent = title;
        if (msgEl) msgEl.textContent = message;
        if (okBtn) {
            okBtn.textContent = confirmText;
            okBtn.className = danger ? 'chat-confirm-btn chat-confirm-danger' : 'chat-confirm-btn chat-confirm-primary';
        }
        if (cancelBtn) cancelBtn.textContent = cancelText;
        if (iconEl && iconClass) iconEl.className = `fas ${iconClass}`;
        if (iconWrap) {
            iconWrap.className = danger ? 'chat-confirm-icon-wrap' : 'chat-confirm-icon-wrap is-primary';
        }

        const originalParent = modal.parentElement;
        const originalNextSibling = modal.nextSibling;
        if (originalParent && originalParent !== document.body) {
            document.body.appendChild(modal);
        }

        const prevFocus = document.activeElement;

        const closeModal = () => {
            if (activeConfirmClose === closeModal) activeConfirmClose = null;
            modal.classList.remove('open');
            modal.hidden = true;
            modal.setAttribute('aria-hidden', 'true');
            document.removeEventListener('keydown', handleKey);
            if (originalParent && originalParent.isConnected && modal.parentElement !== originalParent) {
                if (originalNextSibling && originalNextSibling.parentElement === originalParent) {
                    originalParent.insertBefore(modal, originalNextSibling);
                } else {
                    originalParent.appendChild(modal);
                }
            }
            if (prevFocus && typeof prevFocus.focus === 'function') {
                try { prevFocus.focus(); } catch (_) {}
            }
        };

        const handleConfirm = () => {
            closeModal();
            if (typeof onConfirm === 'function') onConfirm();
        };

        const handleCancel = () => {
            closeModal();
            if (typeof onCancel === 'function') onCancel();
        };

        const handleKey = (e) => {
            // Phase-3 QA: never act on keys while the dialog is hidden or
            // focus is outside it — a leaked listener must not confirm a
            // destructive action invisibly.
            if (modal.hidden) return;
            if (e.key === 'Escape' && isTopEscapeLayer('confirm')) {
                e.preventDefault();
                e.stopImmediatePropagation();
                handleCancel();
            } else if (e.key === 'Enter') {
                if (!modal.contains(document.activeElement)) return;
                if (document.activeElement === cancelBtn) {
                    e.preventDefault();
                    handleCancel();
                } else {
                    e.preventDefault();
                    handleConfirm();
                }
            } else if (e.key === 'Tab') {
                const focusables = [cancelBtn, okBtn].filter(Boolean);
                if (!focusables.length) return;
                const first = focusables[0];
                const last = focusables[focusables.length - 1];
                if (e.shiftKey && document.activeElement === first) {
                    e.preventDefault();
                    last.focus();
                } else if (!e.shiftKey && document.activeElement === last) {
                    e.preventDefault();
                    first.focus();
                }
            }
        };

        if (okBtn) {
            okBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                handleConfirm();
            };
        }
        if (cancelBtn) {
            cancelBtn.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                handleCancel();
            };
        }
        const backdrop = document.getElementById('chatConfirmBackdrop');
        if (backdrop) {
            backdrop.onclick = (e) => {
                e.preventDefault();
                e.stopPropagation();
                handleCancel();
            };
        }

        modal.hidden = false;
        modal.setAttribute('aria-hidden', 'false');
        void modal.offsetWidth;
        modal.classList.add('open');
        document.addEventListener('keydown', handleKey);
        activeConfirmClose = closeModal;

        setTimeout(() => {
            (cancelBtn || okBtn || dialog)?.focus();
        }, 20);
    }
    window.openChatConfirmModal = openChatConfirmModal;
    window.closeChatConfirmModal = () => {
        // Phase-3 QA: run the modal's own cleanup (removes the document
        // keydown listener, restores DOM position/focus) instead of only
        // hiding it — hiding alone left Enter wired to onConfirm.
        if (typeof activeConfirmClose === 'function') { activeConfirmClose(); return; }
        const modal = document.getElementById('chatConfirmModal');
        if (modal) {
            modal.classList.remove('open');
            modal.hidden = true;
            modal.setAttribute('aria-hidden', 'true');
        }
    };
    window.closeChatMenu = closeChatMenu;

    function closeChatMenu() {
        if (openMenuSessionId) {
            openMenuSessionId = null;
            document.querySelectorAll('.chat-history-dropdown-menu').forEach(el => el.remove());
            document.querySelectorAll('.chat-history-row.menu-open, .chat-history-actions.menu-open').forEach(el => el.classList.remove('menu-open'));
            document.querySelectorAll('.chat-history-menu-btn[aria-expanded="true"]').forEach(el => el.setAttribute('aria-expanded', 'false'));
        }
    }

    function renderDropdownMenu(session, triggerBtn, actions) {
        document.querySelectorAll('.chat-history-dropdown-menu').forEach(el => el.remove());
        const menu = document.createElement('div');
        menu.className = 'chat-history-dropdown-menu';
        menu.setAttribute('role', 'menu');
        menu.setAttribute('aria-label', 'Chat actions');
        // Final-master a11y: Escape closes and returns focus to the
        // trigger; Arrow keys move between menu items.
        menu.addEventListener('keydown', e => {
            const items = [...menu.querySelectorAll('.chat-menu-item')];
            const idx = items.indexOf(document.activeElement);
            if (e.key === 'Escape') {
                e.preventDefault();
                closeChatMenu();
                triggerBtn?.focus({ preventScroll: true });
            } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                items[(idx + 1) % items.length]?.focus();
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                items[(idx - 1 + items.length) % items.length]?.focus();
            } else if (e.key === 'Home') {
                e.preventDefault(); items[0]?.focus();
            } else if (e.key === 'End') {
                e.preventDefault(); items[items.length - 1]?.focus();
            }
        });

        // 1. Pin / Unpin
        const pinBtn = document.createElement('button');
        pinBtn.type = 'button';
        pinBtn.className = 'chat-menu-item chat-menu-pin';
        pinBtn.setAttribute('role', 'menuitem');
        pinBtn.innerHTML = `<i class="fas ${session.pinned ? 'fa-thumbtack-slash' : 'fa-thumbtack'}"></i><span>${session.pinned ? 'Unpin' : 'Pin'}</span>`;
        bindSafe(pinBtn, 'click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            session.pinned = !session.pinned;
            session.metaUpdatedAt = Date.now();
            closeChatMenu();
            saveChatSessions();
            if (historyUserId) void syncChatSessionToServer('PUT', session);
            if (typeof window.showToast === 'function') {
                window.showToast(session.pinned ? 'Chat pinned to top' : 'Chat unpinned', { confirmation: true });
            }
        }, { debounceMs: 0 });

        // 2. Rename
        const renameBtn = document.createElement('button');
        renameBtn.type = 'button';
        renameBtn.className = 'chat-menu-item chat-menu-rename chat-history-rename';
        renameBtn.setAttribute('role', 'menuitem');
        renameBtn.innerHTML = '<i class="fas fa-pencil"></i><span>Rename</span>';
        bindSafe(renameBtn, 'click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            closeChatMenu();
            if (triggerBtn.closest('.studio-row')) {
                showHistorySearch();
                document.getElementById('chatHistorySearch').value = '';
                document.querySelector('#chatSidebarViewTabs [data-chat-view="active"]')?.click();
            }
            renamingSessionId = session.id;
            renderChatHistory();
        }, { debounceMs: 0 });

        // 3. Share
        const shareBtn = document.createElement('button');
        shareBtn.type = 'button';
        shareBtn.className = 'chat-menu-item chat-menu-share';
        shareBtn.setAttribute('role', 'menuitem');
        shareBtn.innerHTML = '<i class="fas fa-arrow-up-from-bracket"></i><span>Share chatbot</span>';
        bindSafe(shareBtn, 'click', async (e) => {
            e.preventDefault();
            e.stopPropagation();
            closeChatMenu();
            const shareUrl = `${window.location.origin}/tools/ai-chatbot`;
            // Privacy (C4): never include the chat title or any message
            // text in a share payload, and never claim a per-chat link
            // exists — this shares the chatbot itself, not the conversation.
            const shareTitle = 'JEVEXA AI Chatbot';
            const shareText = `${shareTitle} — Jevexa AI Studio\n${shareUrl}`;

            if (navigator.share && typeof navigator.share === 'function') {
                try {
                    await navigator.share({
                        title: shareTitle,
                        text: shareText,
                        url: shareUrl
                    });
                    if (typeof window.showToast === 'function') window.showToast('✓ Chatbot link shared');
                    return;
                } catch (shareErr) {
                    if (shareErr?.name === 'AbortError') return;
                }
            }

            try {
                let copied = false;
                if (typeof window.JEVEXA_COPY_TO_CLIPBOARD === 'function') {
                    copied = await window.JEVEXA_COPY_TO_CLIPBOARD(shareText, {
                        toastMessage: '✓ Chatbot link copied to clipboard'
                    });
                } else if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                    await navigator.clipboard.writeText(shareText);
                    copied = true;
                    window.showToast?.('✓ Chatbot link copied to clipboard', { confirmation: true });
                }
                if (!copied) {
                    const ta = document.createElement('textarea');
                    ta.value = shareText;
                    ta.setAttribute('readonly', '');
                    ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0;pointer-events:none;';
                    document.body.appendChild(ta);
                    ta.select();
                    copied = Boolean(document.execCommand('copy'));
                    ta.remove();
                    if (copied) window.showToast?.('✓ Chatbot link copied to clipboard', { confirmation: true });
                }
                if (!copied) setStatus('Could not copy link to clipboard.');
            } catch (_) {
                if (typeof window.showToast === 'function') window.showToast('Could not copy link to clipboard');
            }
        }, { debounceMs: 0 });

        // 3b. Archive / Unarchive
        const archiveBtn = document.createElement('button');
        archiveBtn.type = 'button';
        archiveBtn.className = 'chat-menu-item chat-menu-archive';
        archiveBtn.setAttribute('role', 'menuitem');
        archiveBtn.innerHTML = `<i class="fas fa-box-archive" aria-hidden="true"></i><span>${session.archived ? 'Unarchive' : 'Archive'}</span>`;
        bindSafe(archiveBtn, 'click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            session.archived = !session.archived;
            if (session.archived) session.pinned = false;
            session.metaUpdatedAt = Date.now();
            closeChatMenu();
            if (session.archived && session.id === activeChatId && chatViewFilter === 'active') {
                createChatSession();
            }
            saveChatSessions();
            if (historyUserId) void syncChatSessionToServer('PUT', session);
            notifyChat(session.archived ? 'Chat archived' : 'Chat restored from archive');
        }, { debounceMs: 0 });

        // 3c. Export Markdown
        const exportMdBtn = document.createElement('button');
        exportMdBtn.type = 'button';
        exportMdBtn.className = 'chat-menu-item chat-menu-export';
        exportMdBtn.setAttribute('role', 'menuitem');
        exportMdBtn.innerHTML = '<i class="fas fa-download" aria-hidden="true"></i><span>Export (.md)</span>';
        bindSafe(exportMdBtn, 'click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            closeChatMenu();
            downloadTextFile(`${session.title || 'jevexa-chat'}.md`, sessionToMarkdown(session), 'text/markdown;charset=utf-8');
            notifyChat('Conversation exported as Markdown');
        }, { debounceMs: 0 });

        // 4. Delete (Custom themed In-App confirmation modal, zero native window.confirm)
        const deleteBtn = document.createElement('button');
        deleteBtn.type = 'button';
        deleteBtn.className = 'chat-menu-item chat-menu-delete chat-history-delete-btn chat-history-delete';
        deleteBtn.setAttribute('role', 'menuitem');
        deleteBtn.innerHTML = '<i class="fas fa-trash-can"></i><span>Delete</span>';
        bindSafe(deleteBtn, 'click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            closeChatMenu();
            const chatTitle = session.title || 'New chat';
            openChatConfirmModal({
                title: 'Delete chat?',
                message: `Are you sure you want to delete "${chatTitle}"? This action cannot be undone.`,
                confirmText: 'Delete',
                danger: true,
                onConfirm: () => {
                    // Final-master A2: deleting the active chat mid-stream
                    // must cancel the reply, or completion re-persists it.
                    if (session.id === activeChatId) abortInFlightChatRequest();
                    recordChatTombstone(historyUserId, session.id);
                    chatSessions = chatSessions.filter(item => item.id !== session.id);
                    if (session.id === activeChatId) {
                        activeChatId = null;
                        conversation.length = 0;
                        messages?.querySelectorAll('.message:not([data-chat-welcome])').forEach(message => message.remove());
                        const welcome = messages?.querySelector('[data-chat-welcome]');
                        if (welcome) welcome.hidden = false;
                        const emptyState = document.getElementById('chatEmptyState');
                        if (emptyState) emptyState.hidden = false;
                        updateChatWelcome();
                    }
                    saveChatSessions();
                    void syncChatSessionToServer('DELETE', { id: session.id });
                    if (typeof window.showToast === 'function') window.showToast('Chat deleted');
                }
            });
        }, { debounceMs: 0 });

        menu.append(pinBtn, renameBtn, archiveBtn, exportMdBtn, shareBtn, deleteBtn);

        // Mount as floating portal to body to guarantee zero parent clipping/overflow cutoffs
        const portalTarget = document.body || actions;
        portalTarget.appendChild(menu);

        // Viewport-aware collision positioning with auto flip above / below
        positionChatDropdownMenu(menu, triggerBtn);
        requestAnimationFrame(() => {
            positionChatDropdownMenu(menu, triggerBtn);
        });
    }

    function showAllHistory() {
        // r119: View All shows the chats themselves — clear any search
        // filter, return to Active, open the sidebar/drawer, scroll to
        // top and focus the list heading (search stays on its icon).
        const searchInput = document.getElementById('chatHistorySearch');
        if (searchInput && searchInput.value) searchInput.value = '';
        chatViewFilter = 'active';
        document.querySelectorAll('[data-chat-view]').forEach(el => {
            const active = el.dataset.chatView === 'active';
            el.classList.toggle('active', active);
            el.setAttribute('aria-selected', String(active));
        });
        const win = document.getElementById('chatbotWindow');
        if (win?.dataset.sidebarMinimized === 'true') document.getElementById('chatSidebarExpandBtn')?.click();
        if (window.innerWidth < 768 && win && !win.classList.contains('chat-history-open')) {
            document.getElementById('chatSidebarDrawerBtn')?.click();
        }
        renderChatHistory();
        if (!chatSessions.length) {
            // r120: View All with zero chats must not feel like a no-op.
            notifyChat(activeAuthUserId
                ? 'No saved chats yet. Start a new chat and it will appear here.'
                : "No saved chats yet — guest chats aren't saved. Sign in free to keep your history.");
        }
        const list = document.getElementById('chatHistoryList');
        if (list) list.scrollTop = 0;
        document.getElementById('chatHistoryHeading')?.setAttribute('tabindex', '-1');
        document.getElementById('chatHistoryHeading')?.focus({ preventScroll: true });
    }

    function showHistorySearch() {
        const win = document.getElementById('chatbotWindow');
        if (win.dataset.sidebarMinimized === 'true') document.getElementById('chatSidebarExpandBtn').click();
        if (window.innerWidth < 768 && !win.classList.contains('chat-history-open')) {
            document.getElementById('chatSidebarDrawerBtn').click();
        }
        document.getElementById('chatHistorySearch')?.focus();
    }

    function renderRecentConversations() {
        const list = document.getElementById('studioRecentList');
        if (!list) return;
        const recent = chatSessions.filter(s => !s.archived && s.messages?.length)
            .sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 3);
        list.replaceChildren();
        if (!recent.length) {
            const empty = document.createElement('p');
            empty.textContent = activeAuthUserId ? 'Start a chat to see your conversations here.'
                : 'Sign in to save your conversations and pick up where you left off.';
            list.append(empty);
            return;
        }
        for (const session of recent) {
            const row = document.createElement('div');
            row.className = 'studio-row chat-history-menu-wrap';
            const open = document.createElement('button');
            open.type = 'button';
            open.innerHTML = '<i class="fas fa-message" aria-hidden="true"></i><span><strong></strong><small></small></span><time></time>';
            open.querySelector('strong').textContent = session.title || 'New chat';
            open.querySelector('small').textContent = session.messages.at(-1)?.text?.slice(0, 120) || '';
            const date = new Date(session.updatedAt);
            if (Number.isFinite(date.getTime())) {
                const time = open.querySelector('time');
                time.dateTime = date.toISOString();
                time.textContent = formatMessageTimestamp(date.getTime());
            }
            open.addEventListener('click', () => selectChatSession(session.id));
            const more = document.createElement('button');
            more.type = 'button';
            more.className = 'chat-history-menu-btn';
            more.setAttribute('aria-label', 'Chat actions for ' + (session.title || 'chat'));
            more.setAttribute('aria-haspopup', 'menu');
            more.setAttribute('aria-expanded', 'false');
            more.innerHTML = '<i class="fas fa-ellipsis" aria-hidden="true"></i>';
            more.addEventListener('click', e => {
                e.stopPropagation();
                const wasOpen = openMenuSessionId === session.id;
                closeChatMenu();
                if (wasOpen) return;
                openMenuSessionId = session.id;
                more.setAttribute('aria-expanded', 'true');
                renderDropdownMenu(session, more, row);
            });
            row.append(open, more);
            list.append(row);
        }
    }

    function renderChatHistory() {
        renderRecentConversations();
        // Clean up any stale floating portal menus
        document.querySelectorAll('.chat-history-dropdown-menu').forEach(el => el.remove());

        const list = document.getElementById('chatHistoryList');
        if (!list) return;
        if (!list.dataset.menuScrollBound) {
            list.dataset.menuScrollBound = 'true';
            list.addEventListener('scroll', closeChatMenu, { passive: true });
        }
        const sidebar = document.getElementById('chatSidebar');
        if (sidebar && !sidebar.dataset.menuScrollBound) {
            sidebar.dataset.menuScrollBound = 'true';
            sidebar.addEventListener('scroll', closeChatMenu, { passive: true });
        }
        const searchInput = document.getElementById('chatHistorySearch');
        const query = searchInput?.value.trim().toLowerCase() || '';
        const emptyState = document.getElementById('chatHistoryEmpty');
        const countBadge = document.getElementById('chatHistoryCount');
        const clearBtn = document.getElementById('chatHistorySearchClear');
        if (clearBtn) clearBtn.hidden = !query;

        const savedScrollTop = list.scrollTop;
        list.replaceChildren();
        const archivedTotal = chatSessions.filter(s => Boolean(s?.archived)).length;
        const archivedBadge = document.getElementById('chatArchivedCount');
        if (archivedBadge) {
            archivedBadge.textContent = String(archivedTotal);
            archivedBadge.hidden = archivedTotal === 0;
        }
        const headingEl = document.getElementById('chatHistoryHeading');
        if (headingEl) {
            // Update only the label span; setting textContent on the heading
            // itself would destroy the View All button inside it.
            const headingLabel = headingEl.querySelector('span');
            const headingText = chatViewFilter === 'archived' ? 'Archived chats' : 'Recent chats';
            if (headingLabel) headingLabel.textContent = headingText;
            else headingEl.textContent = headingText;
        }

        const matchingSessions = chatSessions
            .filter(session => chatViewFilter === 'archived' ? Boolean(session?.archived) : !session?.archived)
            .map(session => ({
                session,
                preview: [...session.messages].reverse().find(item => item.role === 'user')?.text || ''
            }))
            .filter(({ session, preview }) => !query
                || `${session.title} ${preview}`.toLowerCase().includes(query)
                || (Array.isArray(session.messages)
                    && session.messages.some(m => typeof m?.text === 'string'
                        && m.text.slice(0, 4000).toLowerCase().includes(query))))
            .sort((a, b) => {
                const aPinned = Boolean(a.session.pinned);
                const bPinned = Boolean(b.session.pinned);
                if (aPinned !== bPinned) return bPinned ? 1 : -1;
                return b.session.updatedAt - a.session.updatedAt;
            });

        if (countBadge) {
            if (query) {
                countBadge.hidden = false;
                countBadge.textContent = matchingSessions.length === 1 ? '1 chat found' : `${matchingSessions.length} chats found`;
            } else {
                countBadge.hidden = true;
            }
        }

        let lastGroupLabel = '';
        matchingSessions.forEach(({ session, preview }) => {
            if (!query) {
                const groupLabel = chatViewFilter === 'archived'
                    ? 'Archived'
                    : (session.pinned ? 'Pinned' : formatDateGroupLabel(session.updatedAt));
                if (groupLabel !== lastGroupLabel) {
                    lastGroupLabel = groupLabel;
                    const groupEl = document.createElement('div');
                    groupEl.className = 'chat-history-group-label';
                    groupEl.setAttribute('role', 'presentation');
                    groupEl.textContent = groupLabel;
                    list.appendChild(groupEl);
                }
            }
            const row = document.createElement('div');
            row.className = `chat-history-row${session.id === activeChatId ? ' active' : ''}${session.pinned ? ' is-pinned' : ''}${openMenuSessionId === session.id ? ' menu-open' : ''}`;
            row.setAttribute('role', 'listitem');

            if (renamingSessionId === session.id) {
                // Inline rename editing mode
                const renameBox = document.createElement('div');
                renameBox.className = 'chat-history-rename-box';
                const input = document.createElement('input');
                input.type = 'text';
                input.className = 'chat-history-rename-input';
                input.value = session.title || 'New chat';
                input.maxLength = 48; // matches server title slice(0, 48) — no silent truncation (C9)
                input.setAttribute('aria-label', 'Edit chat title');

                const saveBtn = document.createElement('button');
                saveBtn.type = 'button';
                saveBtn.className = 'chat-history-rename-btn chat-history-rename-save';
                saveBtn.setAttribute('aria-label', 'Save title');
                saveBtn.title = 'Save title';
                saveBtn.innerHTML = '<i class="fas fa-check"></i>';

                const cancelBtn = document.createElement('button');
                cancelBtn.type = 'button';
                cancelBtn.className = 'chat-history-rename-btn chat-history-rename-cancel';
                cancelBtn.setAttribute('aria-label', 'Cancel rename');
                cancelBtn.title = 'Cancel';
                cancelBtn.innerHTML = '<i class="fas fa-xmark"></i>';

                const doSave = () => {
                    const newTitle = input.value.trim() || 'New chat';
                    session.title = newTitle;
                    session.metaUpdatedAt = Date.now();
                    renamingSessionId = null;
                    saveChatSessions();
                    if (historyUserId) void syncChatSessionToServer('PUT', session);
                    if (session.id === activeChatId) updateChatHeaderTitle(newTitle);
                };

                const doCancel = () => {
                    renamingSessionId = null;
                    renderChatHistory();
                };

                bindSafe(saveBtn, 'click', doSave);
                bindSafe(cancelBtn, 'click', doCancel);
                input.addEventListener('keydown', e => {
                    if (e.key === 'Enter') { e.preventDefault(); doSave(); }
                    else if (e.key === 'Escape') { e.preventDefault(); doCancel(); }
                });

                renameBox.append(input, saveBtn, cancelBtn);
                row.appendChild(renameBox);
                list.appendChild(row);

                setTimeout(() => {
                    input.focus();
                    input.select();
                }, 20);
                return;
            }

            // Normal mode - Single-line clean title only (no preview/snippet line below)
            const select = document.createElement('button');
            select.type = 'button';
            select.className = 'chat-history-select';
            select.setAttribute('aria-label', `${session.pinned ? '[Pinned] ' : ''}${session.title || 'New chat'}`);
            select.setAttribute('aria-current', session.id === activeChatId ? 'true' : 'false');
            select.title = session.title || 'New chat';

            const title = document.createElement('span');
            title.className = 'chat-history-title';

            if (session.pinned) {
                const pinIcon = document.createElement('i');
                pinIcon.className = 'fas fa-thumbtack chat-pinned-indicator';
                pinIcon.setAttribute('aria-hidden', 'true');
                pinIcon.title = 'Pinned chat';
                title.appendChild(pinIcon);
            }

            const titleText = document.createElement('span');
            titleText.className = 'chat-history-title-text';
            appendSearchHighlight(titleText, session.title || 'New chat', query);
            title.appendChild(titleText);

            select.appendChild(title);
            const activity = formatMessageTimestamp(session.updatedAt);
            if (activity) {
                const time = document.createElement('time');
                time.dateTime = new Date(Number(session.updatedAt)).toISOString();
                time.textContent = activity;
                select.appendChild(time);
            }
            bindSafe(select, 'click', () => selectChatSession(session.id));

            // Three-dots menu actions container
            const actions = document.createElement('div');
            actions.className = `chat-history-actions chat-history-menu-wrap${openMenuSessionId === session.id ? ' menu-open' : ''}`;

            const menuBtn = document.createElement('button');
            menuBtn.type = 'button';
            menuBtn.className = 'chat-history-action-btn chat-history-menu-btn';
            menuBtn.setAttribute('aria-label', `Chat actions for ${session.title || 'chat'}`);
            menuBtn.setAttribute('aria-haspopup', 'menu');
            menuBtn.setAttribute('aria-expanded', String(openMenuSessionId === session.id));
            menuBtn.title = 'More options';
            menuBtn.innerHTML = '<i class="fas fa-ellipsis"></i>';

            bindSafe(menuBtn, 'click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (openMenuSessionId === session.id) {
                    closeChatMenu();
                } else {
                    closeChatMenu();
                    openMenuSessionId = session.id;
                    row.classList.add('menu-open');
                    actions.classList.add('menu-open');
                    menuBtn.setAttribute('aria-expanded', 'true');
                    renderDropdownMenu(session, menuBtn, actions);
                }
            }, { debounceMs: 0 });

            if (openMenuSessionId === session.id) {
                renderDropdownMenu(session, menuBtn, actions);
            }

            actions.appendChild(menuBtn);
            row.append(select, actions);
            list.appendChild(row);
        });

        if (emptyState) {
            emptyState.hidden = matchingSessions.length > 0;
            emptyState.textContent = query
                ? `No chats match “${query}”. Clear the search to see all chats.`
                : (chatViewFilter === 'archived'
                    ? 'No archived chats. Archived conversations will appear here.'
                    : (activeAuthUserId
                        ? 'No saved chats yet. Start a new chat and it will appear here.'
                        : "No saved chats yet — guest chats aren't saved. Sign in free to keep your history."));
        }
        list.scrollTop = savedScrollTop;
    }

    bindSafe(document, 'click', (e) => {
        if (openMenuSessionId && !e.target.closest('.chat-history-menu-wrap') && !e.target.closest('.chat-history-dropdown-menu')) {
            closeChatMenu();
        }
    }, { getKey: () => document, debounceMs: 0, preventDefaultOnDebounce: false });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && openMenuSessionId && isTopEscapeLayer('historyMenu')) {
            e.preventDefault();
            e.stopImmediatePropagation();
            closeChatMenu();
        }
    });
    window.addEventListener('resize', closeChatMenu, { passive: true });
    window.addEventListener('scroll', closeChatMenu, { passive: true });

    function stripAttachmentPreviewFields(attachments) {
        if (!Array.isArray(attachments)) return attachments;
        return attachments.map(att => {
            if (!att || typeof att !== 'object') return att;
            const { data: _d, previewUrl: _p, previewDataUrl: _pd, ...rest } = att;
            return rest;
        });
    }

    function stripMessageTransientMedia(msg) {
        if (!msg || !msg.meta || typeof msg.meta !== 'object') return msg;
        let changed = false;
        let nextMeta = msg.meta;
        if (nextMeta.imageDataUrl) {
            const { imageDataUrl: _omit, ...restMeta } = nextMeta;
            nextMeta = restMeta;
            changed = true;
        }
        if (Array.isArray(nextMeta.attachments) && nextMeta.attachments.some(a => a && (a.data || a.previewUrl || a.previewDataUrl))) {
            nextMeta = { ...nextMeta, attachments: stripAttachmentPreviewFields(nextMeta.attachments) };
            changed = true;
        }
        return changed ? { ...msg, meta: nextMeta } : msg;
    }

    // Archived results keep only the object key locally: the heavy
    // dataUrl is redundant once cloud download/preview can rehydrate it.
    function stripArchivedImageDataUrls(sessionsList) {
        if (!Array.isArray(sessionsList)) return [];
        return sessionsList.map(sess => {
            if (!sess || !Array.isArray(sess.messages)) return sess;
            let changed = false;
            const messages = sess.messages.map(msg => {
                const meta = msg?.meta;
                if (meta && meta.imageObjectKey && (meta.imageDataUrl || Array.isArray(meta.images))) {
                    changed = true;
                    const { imageDataUrl: _omit, images: _imgs, ...restMeta } = meta;
                    return { ...msg, meta: restMeta };
                }
                return msg;
            });
            return changed ? { ...sess, messages } : sess;
        });
    }

    function stripHeavyImagePayloadsFromSessions(sessionsList, preserveNewestCount = 1) {
        if (!Array.isArray(sessionsList)) return [];
        return sessionsList.map((sess, sIdx) => {
            if (!sess || !Array.isArray(sess.messages)) return sess;
            const cleanedMessages = sess.messages.map(msg => {
                if (sIdx < preserveNewestCount && msg?.meta?.imageDataUrl && !msg.meta.imageObjectKey) {
                    if (Array.isArray(msg.meta.attachments) && msg.meta.attachments.some(a => a && (a.data || a.previewUrl || a.previewDataUrl))) {
                        return { ...msg, meta: { ...msg.meta, attachments: stripAttachmentPreviewFields(msg.meta.attachments) } };
                    }
                    return msg;
                }
                return stripMessageTransientMedia(msg);
            });
            return { ...sess, messages: cleanedMessages };
        });
    }

    function sanitizeSessionForRemoteSync(payload) {
        if (!payload || typeof payload !== 'object' || !Array.isArray(payload.messages)) return payload;
        return {
            ...payload,
            messages: payload.messages.map(stripMessageTransientMedia)
        };
    }

    function saveChatSessions({ render = true } = {}) {
        // C6: guest chats are not saved (shipped privacy promise) —
        // nothing guest-side is written to storage.
        if (!historyUserId) return true;
        if (chatCustomSettings.saveHistory === false) {
            if (render) renderChatHistory();
            return true;
        }
        try {
            localStorage.setItem(conversationKey(historyUserId), JSON.stringify(stripArchivedImageDataUrls(chatSessions.slice(0, 50))));
            if (render) renderChatHistory();
            return true;
        } catch (error) {
            if (error?.name === 'QuotaExceededError' || (error?.code === 22) || (error?.code === 1014) || error?.name === 'NS_ERROR_DOM_QUOTA_REACHED') {
                // First shed heavy base64 image blobs from older local sessions before dropping sessions
                try {
                    const compactOlder = stripHeavyImagePayloadsFromSessions(chatSessions.slice(0, 50), 1);
                    localStorage.setItem(conversationKey(historyUserId), JSON.stringify(compactOlder));
                    if (render) renderChatHistory();
                    return true;
                } catch {}
                try {
                    const compactAll = stripHeavyImagePayloadsFromSessions(chatSessions.slice(0, 50), 0);
                    localStorage.setItem(conversationKey(historyUserId), JSON.stringify(compactAll));
                    if (render) renderChatHistory();
                    return true;
                } catch {}
                // Final-master B5: prune oldest by updatedAt, never the
                // active or pinned chats, and tell the user it happened.
                const sorted = [...chatSessions].sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
                const pruneCount = Math.max(1, Math.ceil(sorted.length / 3));
                const droppable = sorted.filter(s => s.id !== activeChatId && !s.pinned);
                const dropIds = new Set(droppable.slice(-pruneCount).map(s => s.id));
                chatSessions = sorted.filter(s => !dropIds.has(s.id));
                if (typeof window.showToast === 'function' && dropIds.size) {
                    window.showToast(`Storage was full — ${dropIds.size} oldest conversation${dropIds.size === 1 ? '' : 's'} removed from this device.`);
                }
                try {
                    localStorage.setItem(conversationKey(historyUserId), JSON.stringify(stripHeavyImagePayloadsFromSessions(chatSessions.slice(0, 50), 0)));
                    if (render) renderChatHistory();
                    console.warn('Chat storage was full; pruned oldest sessions.');
                    return true;
                } catch {
                    console.warn('Could not persist chat sessions after pruning; keeping session active in memory.');
                }
            } else {
                console.warn('Chat storage unavailable; keeping session active in memory:', error?.message || error);
            }
            if (render) renderChatHistory();
            return false; // r150: total persistence failure is not success
        }
    }

    function renderLoadEarlierControl() {
        if (!messages) return;
        messages.querySelector('.chat-load-earlier-wrap')?.remove();
        if (renderedStartOffset <= 0) return;
        const wrap = document.createElement('div');
        wrap.className = 'chat-load-earlier-wrap';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.id = 'chatLoadEarlierBtn';
        btn.className = 'chat-load-earlier-btn';
        btn.innerHTML = `<i class="fas fa-clock-rotate-left" aria-hidden="true"></i><span>Load earlier messages (${renderedStartOffset} remaining)</span>`;
        btn.addEventListener('click', () => {
            const prevHeight = messages.scrollHeight;
            const prevTop = messages.scrollTop;
            const nextStart = Math.max(0, renderedStartOffset - 24);
            const slice = conversation.slice(nextStart, renderedStartOffset);
            const anchor = wrap.nextSibling;
            slice.forEach((item, offsetIdx) => {
                const idx = nextStart + offsetIdx;
                const histMeta = item.meta ? { ...item.meta, _fromHistory: true } : null;
                const row = appendMessage(item.text, item.role === 'user', idx, histMeta, { skipPrune: true, skipScroll: true, insertBefore: anchor });
                if (row) row.closest?.('.message')?.classList.remove('is-streaming');
            });
            renderedStartOffset = nextStart;
            renderLoadEarlierControl();
            const delta = messages.scrollHeight - prevHeight;
            messages.scrollTop = prevTop + delta;
        });
        wrap.appendChild(btn);
        const welcome = messages.querySelector('[data-chat-welcome]');
        if (welcome && welcome.nextSibling) messages.insertBefore(wrap, welcome.nextSibling);
        else messages.prepend(wrap);
    }

    function hydrateChatSessionToCanvas(session) {
        if (!session) return;
        if (activeChatId !== session.id) saveChatDraft();
        clearTurnstileNotice();
        stopSpeechPlayback();
        stopVoiceRecognition();
        revokeAllChatBlobUrls();
        activeChatId = session.id;
        webSearchEnabled = isWebSearchAllowed()
            ? (typeof session.webSearch === 'boolean' ? session.webSearch : getStoredWebSearchPref(historyUserId || activeAuthUserId))
            : false;
        syncWebSearchUI();
        updateChatHeaderTitle(session.title || 'Jevexa AI');
        setStatus(formatMinimalStatus());
        if (historyUserId) {
            try {
                localStorage.removeItem(explicitNewChatKey(historyUserId));
                localStorage.setItem(activeChatKey(historyUserId), session.id);
            } catch (_) {}
        }
        conversation.splice(0, conversation.length, ...(Array.isArray(session.messages) ? session.messages : []));
        messages?.querySelectorAll('.message:not([data-chat-welcome]), .chat-load-earlier-wrap').forEach(node => node.remove());
        const welcome = messages?.querySelector('[data-chat-welcome]');
        if (welcome) welcome.hidden = conversation.length > 0;
        renderedStartOffset = Math.max(0, conversation.length - maxRenderedMessages);
        conversation.slice(renderedStartOffset).forEach((item, localIdx) => {
            const index = renderedStartOffset + localIdx;
            const histMeta = item.meta ? { ...item.meta, _fromHistory: true } : null;
            appendMessage(item.text, item.role === 'user', index, histMeta, { skipPrune: true });
        });
        renderLoadEarlierControl();
        const emptyState = document.getElementById('chatEmptyState');
        if (emptyState) emptyState.hidden = conversation.length > 0;
        updateChatWelcome();
        renderChatHistory();
        restoreChatDraft(undefined, true);
    }

    function createChatSession() {
        saveChatDraft();
        abortInFlightChatRequest();
        saveChatDraft(); // cancelled prompt returns to its own chat bucket
        // Loop2: a security-error banner belongs to the previous chat.
        // New Chat clears banner + Retry so the composer shell returns
        // to the single-line bar; failed-send draft/tries preservation
        // inside the same chat is untouched (only leaving it clears).
        clearTurnstileNotice();
        stopSpeechPlayback();
        stopVoiceRecognition();
        revokeAllChatBlobUrls();
        activeChatId = null;
        renderedStartOffset = 0;
        lastTurnCreditUsage = null;
        conversation.length = 0;
        const uid = historyUserId || activeAuthUserId;
        if (uid) {
            try {
                localStorage.removeItem(activeChatKey(uid));
                localStorage.setItem(explicitNewChatKey(uid), 'true');
            } catch (_) {}
        }
        messages?.querySelectorAll('.message:not([data-chat-welcome]), .chat-load-earlier-wrap').forEach(message => message.remove());
        const welcome = messages?.querySelector('[data-chat-welcome]');
        if (welcome) welcome.hidden = false;
        const emptyState = document.getElementById('chatEmptyState');
        if (emptyState) emptyState.hidden = false;
        if (chatCustomSettings.defaultTier && tierSelect && tierOrder.indexOf(chatCustomSettings.defaultTier) <= tierOrder.indexOf(maximumChatTier)) {
            tierSelect.value = chatCustomSettings.defaultTier;
            currentTier = chatCustomSettings.defaultTier;
            updateSelectorDisplay('tier');
        }
        updateChatWelcome();
        pendingAttachments.length = 0;
        renderAttachments();
        webSearchEnabled = isWebSearchAllowed() ? getStoredWebSearchPref(historyUserId || activeAuthUserId) : false;
        syncWebSearchUI();
        renderChatHistory();
        updateChatHeaderTitle('Jevexa AI');
        setStatus(formatMinimalStatus());
        // r171: fresh chat = count returns to the prompt row (single source).
        if (!activeAuthUserId) renderGuestChatIndicator();
        restoreChatDraft(undefined, true);
        if (input && !input.value.trim()) {
            input.style.height = '';
            input.closest('.chat-composer-dock')?.classList.remove('is-multiline');
        }
        resizeChatInput();
        if (!window.matchMedia?.('(pointer: coarse)').matches) document.getElementById('chatInput')?.focus({ preventScroll: true });
    }

    function selectChatSession(sessionId) {
        abortInFlightChatRequest();
        if (pendingAttachments.length > 0 && sessionId !== activeChatId) {
            pendingAttachments.length = 0;
            renderAttachments();
            setStatus('Attachments from the previous chat were removed.');
        }
        const session = chatSessions.find(item => item.id === sessionId);
        if (!session) return;
        if (activeChatId && activeChatId !== sessionId && conversation.length > 0) {
            const currentSession = chatSessions.find(item => item.id === activeChatId);
            if (currentSession) {
                currentSession.messages = conversation.slice(-100);
                currentSession.updatedAt = Date.now();
            }
        }
        hydrateChatSessionToCanvas(session);

        if (window.innerWidth <= 767) {
            document.getElementById('chatSidebar')?.classList.remove('open');
            document.getElementById('chatbotWindow')?.classList.remove('chat-history-open');
        }
    }

    // Serialized per-session Supabase sync queue to prevent out-of-order race conditions
    const sessionSyncQueue = new Map();
    async function syncChatSessionToServer(method, payload, { keepalive = false } = {}) {
        if (!historyUserId || typeof window.supabaseClient?.auth?.getSession !== 'function') return;
        // Phase-3 QA: Save History OFF means no history storage writes,
        // cloud included. Deletions still go through.
        if (method !== 'DELETE' && chatCustomSettings.saveHistory === false) return;
        const ownerId = historyUserId;
        const queueKey = ownerId;
        const prev = sessionSyncQueue.get(queueKey) || Promise.resolve();
        const next = prev.then(async () => {
            // Final-master A3: re-check at execution time — a PUT queued
            // while Save History was ON must not upload after toggling OFF.
            if (method !== 'DELETE' && chatCustomSettings.saveHistory === false) return true;
            try {
                const session = await getSession().catch(() => null);
                if (session?.user?.id !== ownerId || historyUserId !== ownerId || !session.access_token) return;
                const url = method === 'DELETE'
                    ? (payload?.all ? '/api/chat/sessions?all=true' : `/api/chat/sessions?id=${encodeURIComponent(payload.id)}`)
                    : '/api/chat/sessions';
                const remotePayload = method === 'DELETE' ? undefined : sanitizeSessionForRemoteSync(payload);
                // r120 C-05: deletions carry their tombstone explicitly
                // so the server can record it (pre-migration servers
                // ignore the DELETE body; the query string is unchanged).
                let deleteBody;
                if (method === 'DELETE') {
                    const tomb = readTombstones(ownerId);
                    deleteBody = payload?.all
                        ? { all: true, clearedBefore: tomb.clearedBefore || Date.now() }
                        : { id: payload.id, deletedAt: tomb.ids[payload.id] || Date.now() };
                }
                const response = await fetch(url, {
                    method,
                    keepalive: Boolean(keepalive),
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${session.access_token}`
                    },
                    body: method === 'DELETE' ? JSON.stringify(deleteBody) : JSON.stringify({ session: remotePayload })
                });
                const syncResult = await response.json().catch(() => null);
                if (syncResult) applyServerChatTombstones(ownerId, syncResult);
                if (!response.ok) throw new Error('Cloud sync unavailable');
                return true;
            } catch {
                if (historyUserId === ownerId) setStatus(method === 'DELETE' ? 'Cloud deletion is unconfirmed. Reconnect and check your history.' : 'Saved on this device. Cloud sync is pending.');
                return false;
            }
        });
        sessionSyncQueue.set(queueKey, next);
        next.finally(() => { if (sessionSyncQueue.get(queueKey) === next) sessionSyncQueue.delete(queueKey); });
        return next;
    }

    async function fetchRemoteChatSessions(userId) {
        if (!userId) return;
        try {
            const session = await getSession().catch(() => null);
            if (session?.user?.id !== userId || !session.access_token || historyUserId !== userId) return;
            const res = await fetch('/api/chat/sessions', {
                headers: { 'Authorization': `Bearer ${session.access_token}` }
            });
            if (!res.ok) return;
            const data = await res.json().catch(() => null);
            if (!data?.ok || !Array.isArray(data.sessions)) return;
            if (historyUserId !== userId) return;

            // r120 C-05: server tombstones/watermark purge local
            // copies first; the merge below then cannot resurrect or
            // re-upload anything deleted on another device.
            const tomb = applyServerChatTombstones(userId, data);
            chatSessions = chatSessions.filter(s => !isChatTombstoned(tomb, s));
            const byId = new Map(chatSessions.map(s => [s.id, s]));
            const remoteById = new Map();
            let changed = false;
            for (const remote of data.sessions) {
                if (!remote?.id || !Array.isArray(remote.messages)) continue;
                if (isChatTombstoned(tomb, remote)) continue;
                remoteById.set(remote.id, remote);
                const local = byId.get(remote.id);
                const remoteUpdated = Number(remote.updatedAt) || 0;
                const localUpdated = Number(local?.updatedAt || 0);
                const remoteLen = remote.messages.length;
                const localLen = Array.isArray(local?.messages) ? local.messages.length : 0;
                if (local && remoteUpdated === localUpdated && remoteLen <= localLen
                    && (Boolean(remote.pinned) !== Boolean(local.pinned)
                        || Boolean(remote.archived) !== Boolean(local.archived)
                        || (typeof remote.title === 'string' && remote.title !== local.title))) {
                    // Final-master B7: flag/title-only change from another
                    // device — adopt metadata, keep local messages.
                    local.pinned = Boolean(remote.pinned);
                    local.archived = Boolean(remote.archived ?? local.archived);
                    if (typeof remote.title === 'string' && remote.title) local.title = remote.title.slice(0, 48);
                    changed = true;
                } else if (!local || remoteUpdated > localUpdated || (remoteUpdated === localUpdated && remoteLen > localLen)) {
                    byId.set(remote.id, {
                        id: remote.id,
                        title: typeof remote.title === 'string' ? remote.title.slice(0, 48) : 'New chat',
                        updatedAt: remoteUpdated || Date.now(),
                        pinned: Boolean(remote.pinned),
                        archived: Boolean(remote.archived ?? local?.archived),
                        languageOverride: remote.languageOverride || null,
                        ...(typeof local?.webSearch === 'boolean' ? { webSearch: local.webSearch } : {}),
                        messages: remote.messages.slice(-100).filter(m => m && ['user', 'assistant'].includes(m.role) && typeof m.text === 'string')
                    });
                    changed = true;
                }
            }

            // Push any local-only or newer local sessions up to Supabase so logout->login across devices never loses them
            for (const localSess of chatSessions) {
                if (!localSess?.id || !Array.isArray(localSess.messages) || localSess.messages.length === 0) continue;
                if (isChatTombstoned(tomb, localSess)) continue;
                const remoteMatch = remoteById.get(localSess.id);
                if (!remoteMatch || Number(localSess.updatedAt || 0) > Number(remoteMatch.updatedAt || 0)) {
                    void syncChatSessionToServer('PUT', localSess);
                }
            }

            if (changed) {
                chatSessions = Array.from(byId.values())
                    .sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0))
                    .slice(0, 30);
                saveChatSessions();

                let savedActiveId = null;
                let explicitNew = false;
                try {
                    savedActiveId = localStorage.getItem(activeChatKey(userId));
                    explicitNew = localStorage.getItem(explicitNewChatKey(userId)) === 'true';
                } catch (_) {}

                if (sending) return; // B2: never hydrate over a live stream
                const targetId = activeChatId || savedActiveId;
                const activeMatch = targetId ? chatSessions.find(s => s.id === targetId) : null;
                if (activeMatch && activeMatch.messages.length > conversation.length) {
                    hydrateChatSessionToCanvas(activeMatch);
                } else if (!activeChatId && conversation.length === 0 && !explicitNew) {
                    const candidate = activeMatch || chatSessions.find(s => Array.isArray(s.messages) && s.messages.length > 0);
                    if (candidate) {
                        hydrateChatSessionToCanvas(candidate);
                    }
                }
            }
        } catch (_) {}
    }

    function persistConversation(userId) {
        if (chatCustomSettings.saveHistory === false) return true;
        try {
            if (!activeChatId) {
                activeChatId = crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
                chatSessions.unshift({ id: activeChatId, title: 'New chat', updatedAt: Date.now(), pinned: false, archived: false, webSearch: webSearchEnabled, messages: [] });
            }
            const session = chatSessions.find(item => item.id === activeChatId);
            if (!session) return false;
            session.messages = conversation.slice(-100);
            session.updatedAt = Date.now();
            session.webSearch = webSearchEnabled;
            const firstUserText = session.messages.find(item => item.role === 'user')?.text;
            if (firstUserText && (!session.title || session.title === 'New chat')) {
                session.title = firstUserText.slice(0, 48);
            }
            if (userId) {
                try {
                    localStorage.removeItem(explicitNewChatKey(userId));
                    localStorage.setItem(activeChatKey(userId), activeChatId);
                } catch (_) {}
            }
            const saved = saveChatSessions();
            if (userId) void syncChatSessionToServer('PUT', session);
            return saved;
        } catch (error) {
            console.error('Could not save chat history:', error);
            return false;
        }
    }

    function loadConversation(userId, force = false) {
        if (!userId) return;
        if (historyUserId === userId && !force && (chatSessions.length > 0 || conversation.length > 0 || sending)) {
            // Final-master B2: never wipe an unsaved in-progress chat
            // (e.g. Save History OFF) on tab refocus/resume.
            restoreChatDraft(userId);
            return;
        }
        historyUserId = userId;
        activeAuthUserId = userId;
        conversation.length = 0;
        activeChatId = null;
        chatSessions = [];
        messages?.querySelectorAll('.message:not([data-chat-welcome])').forEach(message => message.remove());
        try {
            const saved = JSON.parse(localStorage.getItem(conversationKey(userId)) || '[]');
            if (!Array.isArray(saved)) throw new Error('Saved chat sessions are invalid');
            chatSessions = saved.filter(item => item && typeof item.id === 'string'
                && Array.isArray(item.messages) && typeof item.updatedAt === 'number')
                .slice(0, 30)
                .map(item => ({
                    id: item.id,
                    title: typeof item.title === 'string' ? item.title.slice(0, 48) : 'New chat',
                    updatedAt: item.updatedAt,
                    pinned: Boolean(item.pinned),
                    archived: Boolean(item.archived),
                    languageOverride: item.languageOverride || null,
                    ...(typeof item.webSearch === 'boolean' ? { webSearch: item.webSearch } : {}),
                    messages: item.messages.slice(-100).filter(message =>
                        message && ['user', 'assistant'].includes(message.role)
                        && typeof message.text === 'string' && message.text.length <= 16000
                    ).map(message => (
                        message.meta && typeof message.meta === 'object'
                            ? { role: message.role, text: message.text, meta: message.meta }
                            : { role: message.role, text: message.text }
                    ))
                }));
            const legacy = JSON.parse(localStorage.getItem(`jevexa_${userId}_chat_history`) || '[]');
            if (!chatSessions.length && Array.isArray(legacy) && legacy.length) {
                chatSessions = [{
                    id: crypto.randomUUID?.() || `${Date.now()}-legacy`,
                    title: legacy.find(item => item?.role === 'user')?.text?.slice(0, 48) || 'Previous chat',
                    updatedAt: Date.now(),
                    pinned: false,
                    messages: legacy.filter(item => item && ['user', 'assistant'].includes(item.role)
                        && typeof item.text === 'string' && item.text.length <= 16000).slice(-100)
                }];
            }

            let savedActiveId = null;
            let explicitNew = false;
            try {
                savedActiveId = localStorage.getItem(activeChatKey(userId));
                explicitNew = localStorage.getItem(explicitNewChatKey(userId)) === 'true';
            } catch (_) {}

            const activeToRestore = (savedActiveId && chatSessions.find(s => s.id === savedActiveId && s.messages.length > 0))
                || (!explicitNew && savedActiveId && chatSessions.find(s => s.id === savedActiveId))
                || (!explicitNew && chatSessions.find(s => Array.isArray(s.messages) && s.messages.length > 0));

            if (activeToRestore && activeToRestore.messages.length > 0) {
                hydrateChatSessionToCanvas(activeToRestore);
            } else {
                activeChatId = null;
                conversation.length = 0;
                messages?.querySelectorAll('.message:not([data-chat-welcome])').forEach(message => message.remove());
                const welcome = messages?.querySelector('[data-chat-welcome]');
                if (welcome) welcome.hidden = false;
                const emptyState = document.getElementById('chatEmptyState');
                if (emptyState) emptyState.hidden = false;
                updateChatWelcome();
                updateChatHeaderTitle('Jevexa AI');
            }
            loadCustomSettings(userId);
            loadMemories(userId);
            renderChatHistory();
            restoreChatDraft(userId);
        } catch (error) {
            console.warn('Chat history restore notice:', error?.message || error);
            chatSessions = [];
            activeChatId = null;
            conversation.length = 0;
            loadCustomSettings(userId);
            loadMemories(userId);
            renderChatHistory();
            restoreChatDraft(userId);
        }
    }

    let planLookupRetryTimer = null;
    let planLookupAttempts = 0;
    function applyUnknownPlanState(session) {
        // r150 (CB-M4): lookup failed / row missing / plan unrecognised.
        // Keep the plan UNKNOWN: unlock the pickers and defer every gate
        // to the server instead of presenting a paying user as Free.
        currentPlanKnown = false;
        maximumChatTier = 'ultra';
        maximumThinkingLevel = 'maximum';
        selectorOptions('tier').forEach(option => { option.dataset.locked = 'false'; });
        selectorOptions('thinking').forEach(option => { option.dataset.locked = 'false'; });
        updateSelectorDisplay('tier');
        updateSelectorDisplay('thinking');
        syncChatDefaults();
        syncWebSearchUI();
        syncImagePickerUI();
        setStatus(chatT('Could not confirm your plan yet — your account limits will be checked when you send.'));
        // Bounded retry while the same user stays signed in.
        if (planLookupAttempts < 3 && session?.user?.id) {
            planLookupAttempts += 1;
            if (planLookupRetryTimer !== null) clearTimeout(planLookupRetryTimer);
            planLookupRetryTimer = setTimeout(() => {
                planLookupRetryTimer = null;
                if (activeAuthUserId === session.user.id || historyUserId === session.user.id) {
                    void refreshTierAccess(session);
                }
            }, planLookupAttempts * 2000);
        }
    }
    async function refreshTierAccess(session) {
        if (!tierSelect) return;
        try {
            const { data, error } = await supabaseClient.from('user_credits')
                .select('plan,balance').eq('user_id', session.user.id).maybeSingle();
            const planKey = (data?.plan || '').trim().toLowerCase();
            // r150 (CB-M4): an error, a missing wallet row, or an
            // unrecognised plan is NOT confirmed Free.
            if (error || !data || !accountTiers[planKey]) {
                console.warn('Chat plan lookup unconfirmed:', error?.message || planKey || 'missing row');
                applyUnknownPlanState(session);
                return;
            }
            planLookupAttempts = 0;
            if (planLookupRetryTimer !== null) { clearTimeout(planLookupRetryTimer); planLookupRetryTimer = null; }
            let maximumTier = 'lite';
            currentUserPlan = planKey;
            currentPlanKnown = true;
            renderMemoriesUI();
            updateSidebarProfile(session.user);
            maximumTier = accountTiers[currentUserPlan];
            const maximumIndex = Math.max(0, tierOrder.indexOf(maximumTier));
            maximumChatTier = maximumTier;
            selectorOptions('tier').forEach(option => {
                const optionIndex = tierOrder.indexOf(option.dataset.value);
                const locked = optionIndex > maximumIndex;
                option.dataset.locked = String(locked);
            });
            if (tierOrder.indexOf(tierSelect.value) > maximumIndex) tierSelect.value = maximumTier;
            currentTier = tierSelect.value;
            updateSelectorDisplay('tier');
            tierSelect.setAttribute('aria-label', `AI chat tier. Your maximum tier is ${maximumTier}.`);
            if (thinkingSelect) {
                maximumThinkingLevel = activeThinkingCeilings[currentUserPlan] || thinkingMaximumByPlan[currentUserPlan] || 'low';
                const thinkingMaximumIndex = thinkingOrder.indexOf(maximumThinkingLevel);
                selectorOptions('thinking').forEach(option => {
                    const optionIndex = thinkingOrder.indexOf(option.dataset.value);
                    const locked = optionIndex > thinkingMaximumIndex;
                    option.dataset.locked = String(locked);
                });
                thinkingSelect.value = canonicalThinkingPref(chatCustomSettings.defaultThinking);
                if (thinkingOrder.indexOf(thinkingSelect.value) > thinkingMaximumIndex) {
                    thinkingSelect.value = maximumThinkingLevel;
                }
                currentThinkingLevel = thinkingSelect.value;
                updateSelectorDisplay('thinking');
            }
            syncChatDefaults();
            const activeSess = activeChatId ? chatSessions.find(item => item.id === activeChatId) : null;
            if (isWebSearchAllowed()) {
                webSearchEnabled = typeof activeSess?.webSearch === 'boolean'
                    ? activeSess.webSearch
                    : getStoredWebSearchPref(session.user.id);
            } else {
                webSearchEnabled = false;
            }
            syncWebSearchUI();
            syncImagePickerUI();
            setStatus(formatMinimalStatus());
        } catch (tierErr) {
            console.warn('Chat plan lookup unconfirmed:', tierErr?.message || tierErr);
            applyUnknownPlanState(session);
        }
    }

    function customSettingsKey(userId) {
        return userId ? `jevexa_${userId}_chat_settings` : 'jevexa_chat_settings_global';
    }

    function memoriesKey(userId) {
        return userId ? `jevexa_${userId}_memories` : 'jevexa_memories_global';
    }
    // Final-master: deleted-memory tombstones stop a failed/offline cloud
    // DELETE from resurrecting the memory on the next server merge.
    function memoryTombstoneKey(userId) {
        return `jevexa_${userId}_memory_tombstones`;
    }
    function readMemoryTombstones(userId) {
        if (!userId) return new Set();
        try {
            const parsed = JSON.parse(localStorage.getItem(memoryTombstoneKey(userId)) || '[]');
            if (Array.isArray(parsed)) return new Set(parsed.filter(x => typeof x === 'string').slice(0, 500));
        } catch (_) {}
        return new Set();
    }
    function recordMemoryTombstones(userId, ids) {
        if (!userId) return;
        const set = readMemoryTombstones(userId);
        ids.forEach(id => { if (id) set.add(String(id)); });
        try {
            localStorage.setItem(memoryTombstoneKey(userId), JSON.stringify([...set].slice(-500)));
        } catch (_) {}
    }

    // r132: guest device allowlist for the shared mirror. Device
    // preferences (appearance, chat behaviour, voice, notifications,
    // defaults, tone enums) persist for guests on this browser;
    // personal content never does: aboutUser, responseStyle and
    // memories stay out, and language keeps its own device keys.
    // Keep in sync with the mirror merge in script.js.
    const GUEST_DEVICE_SETTINGS_FIELDS = [
        'theme', 'density', 'fontSize', 'highContrast', 'reducedMotion',
        'showWelcomePrompts', 'enterToSend', 'saveHistory', 'streamReplies',
        'autoScroll', 'showTimestamps', 'markdownEnabled', 'mathEnabled',
        'codeWrap', 'voiceURI', 'voiceRate', 'voiceAutoPlay',
        'notifyToasts', 'notifySound', 'notifyErrors',
        'defaultTier', 'defaultThinking', 'tone', 'behavior', 'codeDepth'
    ];
    function stripPersonalSettings(settings) {
        // S14/r132: allowlist, not denylist — return ONLY allowlisted
        // keys actually present. Consumers merge over
        // DEFAULT_CHAT_SETTINGS (loadCustomSettings), so absent keys
        // take defaults and no personal field can leak to a guest or
        // the next account on this browser.
        const src = settings && typeof settings === 'object' ? settings : {};
        const clean = {};
        GUEST_DEVICE_SETTINGS_FIELDS
            .forEach(field => { if (src[field] !== undefined) clean[field] = src[field]; });
        return clean;
    }

    // r124: language truth must not depend on the i18n engine having
    // loaded. On tool routes the i18n script was stripped with the
    // pricing section, so window.JEVEXA_I18N never existed in chat and
    // every adoption/persist guard silently no-opped (stored Roman
    // Urdu site-wide, Auto displayed, explicit Auto never cleared).
    // These helpers read/write the same device keys directly.
    const LANGUAGE_CODES = ['auto','en','roman_urdu','urdu','hindi','es','fr','de','ar'];
    function storedLanguageChoice() {
        try {
            const main = localStorage.getItem('jevexa_language');
            if (LANGUAGE_CODES.includes(main)) return main;
            const guest = localStorage.getItem('jevexa_language_guest');
            if (LANGUAGE_CODES.includes(guest)) return guest;
        } catch (_) {}
        return null;
    }
    function persistLanguageChoice(code) {
        const value = LANGUAGE_CODES.includes(code) ? code : 'auto';
        try {
            localStorage.setItem('jevexa_language', value);
            localStorage.setItem('jevexa_language_guest', value);
            localStorage.setItem('jevexa_language_updated_at', String(Date.now()));
        } catch (_) {}
        if (window.JEVEXA_I18N) {
            // r132: aria-busy on the language select until the
            // dictionary load/apply settles.
            const langSelect = document.getElementById('chatLanguageSelect');
            langSelect?.setAttribute('aria-busy', 'true');
            // r127: immediate apply must not fail silently (stored choice
            // rendered only after reload). Retry once, then toast honestly;
            // the persisted choice itself is never rolled back.
            void window.JEVEXA_I18N.setLanguage(value, { userChoice: true })
                .then(result => result?.ok ? result
                    : window.JEVEXA_I18N.setLanguage(value, { userChoice: true }))
                .then(result => {
                    if (!result?.ok) window.showToast?.('Language saved — it will apply on reload if it did not change now.');
                })
                .catch(() => window.showToast?.('Language saved — it will apply on reload if it did not change now.'))
                .finally(() => langSelect?.removeAttribute('aria-busy'));
        }
    }
    function adoptStoredLanguage() {
        const stored = window.JEVEXA_I18N ? window.JEVEXA_I18N.getPreference() : storedLanguageChoice();
        if (stored && LANGUAGE_CODES.includes(stored)) chatCustomSettings.language = stored;
    }

    function loadCustomSettings(userId) {
        // r107: account copy (user_metadata.personalization) fills/merges
        // into the local working copy so a new device restores preferences.
        try {
            if (userId && window.currentUser?.id === userId) {
                window.JEVEXA_SYNC_PERSONALIZATION_FROM_ACCOUNT?.(window.currentUser);
            }
        } catch (_) {}
        chatCustomSettings = { ...DEFAULT_CHAT_SETTINGS };
        const globalKey = customSettingsKey(null);
        // S14: a signed-in account never inherits the shared global
        // mirror — defaults + account personalization merge instead.
        const keysToTry = userId ? [customSettingsKey(userId)] : [globalKey];
        for (const k of keysToTry) {
            try {
                const raw = localStorage.getItem(k);
                if (raw) {
                    const parsed = JSON.parse(raw);
                    if (parsed && typeof parsed === 'object') {
                        const normalized = k === globalKey ? stripPersonalSettings(parsed) : parsed;
                        chatCustomSettings = { ...DEFAULT_CHAT_SETTINGS, ...normalized };
                        break;
                    }
                }
            } catch (_) {}
        }
        chatCustomSettings.defaultThinking = canonicalThinkingPref(chatCustomSettings.defaultThinking);
        // r132 (QA-M06): with no stored chat theme, seed from the site
        // theme instead of forcing dark over a Light site. An explicit
        // stored chat choice always wins.
        try {
            const storedRawForTheme = localStorage.getItem(customSettingsKey(userId || null));
            const storedParsedForTheme = storedRawForTheme ? JSON.parse(storedRawForTheme) : null;
            if (!storedParsedForTheme || storedParsedForTheme.theme === undefined) {
                let siteTheme = null;
                try {
                    const appearance = JSON.parse(localStorage.getItem('jevexa_appearance_global') || '{}');
                    if (['dark', 'light', 'system'].includes(appearance?.theme)) siteTheme = appearance.theme;
                } catch (_) {}
                if (!siteTheme) {
                    const saved = localStorage.getItem('jevexaTheme');
                    if (['dark', 'light', 'system'].includes(saved)) siteTheme = saved;
                }
                if (!siteTheme) {
                    const attr = document.documentElement.getAttribute('data-jevexa-theme');
                    if (attr === 'light' || attr === 'dark') siteTheme = attr;
                }
                if (siteTheme) chatCustomSettings.theme = siteTheme;
            }
        } catch (_) {}
        // Final-master: with no stored choice, follow the OS
        // reduced-motion preference instead of defaulting to motion on.
        try {
            const storedRaw = localStorage.getItem(customSettingsKey(userId || null));
            const storedParsed = storedRaw ? JSON.parse(storedRaw) : null;
            if (!storedParsed || storedParsed.reducedMotion === undefined) {
                chatCustomSettings.reducedMotion = Boolean(
                    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
            }
        } catch (_) {}
        // r120: a persisted-but-unconfirmed uid (stale session in this
        // browser profile, credits.js lazy-loaded after the auth event)
        // must not pin the chat language to that account's stale/default
        // value while the site interface already follows the guest's
        // persisted choice. Only a confirmed signed-in user
        // (window.currentUser matches) owns the language; otherwise the
        // i18n preference is the single truth for guest + interface.
        if (!window.JEVEXA_I18N) {
            adoptStoredLanguage();
        } else if (!userId || window.currentUser?.id !== userId
            || window.JEVEXA_I18N.getChoiceUpdatedAt() > 0
            || (window.JEVEXA_I18N.getPreference() !== 'auto' && (!chatCustomSettings.language || chatCustomSettings.language === 'auto'))) {
            chatCustomSettings.language = window.JEVEXA_I18N.getPreference();
        }
        applyCustomSettingsToUI();
    }

    // r98 (M7): returns true only when the settings actually persisted,
    // so the Done toast can match reality (quota/private-mode failures
    // previously still toasted "Settings saved successfully").
    let personalizationSyncTimer = null;
    function queuePersonalizationAccountSync(userId) {
        if (!userId || typeof window.supabaseClient?.auth?.updateUser !== 'function') return;
        if (personalizationSyncTimer) clearTimeout(personalizationSyncTimer);
        personalizationSyncTimer = setTimeout(() => {
            personalizationSyncTimer = null;
            // Phase-3 QA: account may have switched inside the debounce
            // window — never write one account's personalization into
            // another account's session.
            if (window.currentUser?.id !== userId) return;
            try {
                const meta = window.currentUser?.user_metadata || {};
                const personalization = {
                    language: chatCustomSettings.language || 'auto',
                    tone: chatCustomSettings.tone || 'default',
                    behavior: chatCustomSettings.behavior || 'standard',
                    codeDepth: chatCustomSettings.codeDepth || 'full',
                    aboutUser: (chatCustomSettings.aboutUser || '').trim().slice(0, 1000),
                    responseStyle: (chatCustomSettings.responseStyle || '').trim().slice(0, 1000)
                };
                window.supabaseClient.auth.updateUser({
                    data: { ...meta, language: personalization.language, personalization,
                        personalization_updated_at: Date.now() }
                }).then(({ data, error }) => {
                    // r160: Supabase resolves with {error} instead of
                    // rejecting — inspect it so a failed account sync is
                    // never silently presented as full success. The local
                    // save already succeeded; only cross-device sync failed.
                    if (error) throw error;
                    if (data?.user && window.currentUser?.id === userId) window.currentUser = data.user;
                }).catch(() => {
                    if (window.currentUser?.id === userId) {
                        window.showToast?.(chatT('Saved on this device. Account sync failed — personalization may not follow you to other devices.'));
                    }
                });
            } catch (_) {}
        }, 1200);
    }
    function saveCustomSettings(userId) {
        try {
            const key = customSettingsKey(userId || null);
            // Final-master: only a personalization-field change bumps the
            // personalization timestamp. Bumping it on every appearance
            // save made local look newer and blocked account merges.
            let prevStored = {};
            try { prevStored = JSON.parse(localStorage.getItem(key) || '{}'); } catch (_) {}
            const personalFields = ['language','tone','behavior','codeDepth','aboutUser','responseStyle'];
            const personalChanged = personalFields.some(f =>
                String(chatCustomSettings[f] ?? '') !== String(prevStored[f] ?? ''));
            const trimmed = { ...chatCustomSettings, aboutUser: (chatCustomSettings.aboutUser || '').trim(), responseStyle: (chatCustomSettings.responseStyle || '').trim(),
                _personalizationUpdatedAt: personalChanged ? Date.now() : (Number(prevStored._personalizationUpdatedAt) || Date.now()) };
            const payload = userId ? trimmed : stripPersonalSettings(trimmed);
            localStorage.setItem(key, JSON.stringify(payload));
            if (userId) localStorage.setItem(customSettingsKey(null), JSON.stringify(stripPersonalSettings(trimmed)));
            // Keep main Settings appearance + account personalization in sync.
            try { window.JEVEXA_SYNC_APPEARANCE_FROM_CHAT?.(trimmed); } catch (_) {}
            // r122: also sync when account metadata still holds a
            // different language (prevStored already matched the choice,
            // so personalChanged was false and stale metadata Auto won
            // on reload). Confirmed user only.
            const metaLangDiffers = Boolean(userId && window.currentUser?.id === userId
                && window.currentUser?.user_metadata?.language
                && window.currentUser.user_metadata.language !== chatCustomSettings.language);
            if (personalChanged || metaLangDiffers) queuePersonalizationAccountSync(userId);
            return true;
        } catch (_) {
            return false;
        }
    }

    function populateVoicePicker() {
        const select = document.getElementById('chatVoiceSelect');
        if (!select || typeof window.speechSynthesis === 'undefined') return;
        const voices = window.speechSynthesis.getVoices() || [];
        const currentVal = chatCustomSettings.voiceURI || '';
        select.replaceChildren();
        const defOpt = document.createElement('option');
        defOpt.value = '';
        defOpt.textContent = 'System Default Voice';
        select.appendChild(defOpt);
        voices.slice(0, 60).forEach(v => {
            const opt = document.createElement('option');
            opt.value = v.voiceURI;
            opt.textContent = `${v.name} (${v.lang})`;
            select.appendChild(opt);
        });
        select.value = currentVal;
    }

    function updateVoiceSupportBanner() {
        const titleEl = document.getElementById('chatVoiceSupportTitle');
        const descEl = document.getElementById('chatVoiceSupportDesc');
        if (!titleEl || !descEl) return;
        const hasStt = Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
        const hasTts = Boolean(typeof window.speechSynthesis !== 'undefined' && typeof window.SpeechSynthesisUtterance !== 'undefined');
        if (hasStt && hasTts) {
            titleEl.textContent = 'Voice input & read-aloud supported';
            descEl.textContent = 'Both Speech-to-Text dictation and Text-to-Speech playback are ready in this browser.';
        } else if (hasTts) {
            titleEl.textContent = 'Read-aloud supported · Dictation unavailable';
            descEl.textContent = 'Text-to-Speech works here; microphone dictation requires a Chromium or Safari browser.';
        } else if (hasStt) {
            titleEl.textContent = 'Dictation supported · Read-aloud unavailable';
            descEl.textContent = 'Microphone dictation is ready; Text-to-Speech is unavailable in this browser.';
        } else {
            titleEl.textContent = 'Voice APIs unavailable in this browser';
            descEl.textContent = 'Try Chrome, Edge, or Safari over HTTPS to use voice input and speech playback.';
        }
    }

    // r132 (QA-M01): the mirroring banner must match the language mode —
    // Auto shows the Active copy, a fixed language shows the fixed note.
    function updateMirrorBanner() {
        const banner = document.getElementById('chatMirrorBanner')
            || document.querySelector('#pane-language .chat-info-callout');
        if (!banner) return;
        // r133: read the live i18n preference first — on a language
        // switch chatCustomSettings may still hold the previous value.
        const preference = window.JEVEXA_I18N?.getPreference
            ? window.JEVEXA_I18N.getPreference()
            : (chatCustomSettings.language || 'auto');
        const fixed = (preference || 'auto') !== 'auto';
        const titleEl = banner.querySelector('strong');
        const bodyEl = banner.querySelector('p');
        const t = (text) => window.JEVEXA_I18N?.t ? window.JEVEXA_I18N.t(text) : text;
        if (titleEl) {
            titleEl.textContent = fixed
                ? t('Fixed language selected — replies stay in your chosen language.')
                : t('Automatic Multilingual Mirroring Active');
        }
        if (bodyEl) bodyEl.hidden = fixed;
        banner.hidden = false;
    }
    // r133: the banner title is written pre-translated via t(), so i18n's
    // text-node pass later treats that translation as a new English
    // source and a language switch (e.g. Roman Urdu -> Urdu) left this
    // one line in the old language. Re-run on every language change,
    // mirroring the r127 sidebar fix.
    if (!window.__jevexaMirrorBannerBound) {
        window.__jevexaMirrorBannerBound = true;
        window.addEventListener('jevexa-language-changed', () => {
            try { updateMirrorBanner(); } catch (_) {}
        });
    }
    // r132 (QA-N04): "n / 1,000" counters under the instruction fields.
    function updateInstructionCounters() {
        const pairs = [
            ['chatCustomAbout', 'chatAboutCounter'],
            ['chatCustomResponse', 'chatStyleCounter']
        ];
        pairs.forEach(([fieldId, counterId]) => {
            const field = document.getElementById(fieldId);
            const counter = document.getElementById(counterId)
                || document.querySelector(`[data-counter-for="${fieldId}"]`);
            if (!field || !counter) return;
            const n = String(field.value || '').length;
            counter.textContent = `${n.toLocaleString('en-US')} / 1,000`;
        });
    }
    // r132 (QA-H03): guest Privacy gating — all six account-data
    // controls disabled with the sign-in note; signed-in unchanged.
    // Called on settings open and on every auth-driven UI sync.
    function syncGuestPrivacyGating() {
        const guestLocked = !historyUserId;
        ['chatSaveHistoryToggle', 'chatExportAllJsonBtn', 'chatExportAllMdBtn',
            'chatImportJsonBtn', 'chatClearMemoriesBtn', 'chatPrivacyClearAllBtn',
            'chatSettingsClearAllBtn'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.disabled = guestLocked;
        });
        ['chatGuestPrivacyNote', 'chatGuestAppearanceNote'].forEach(id => {
            const note = document.getElementById(id);
            if (note) note.hidden = !guestLocked;
        });
    }

    function applyCustomSettingsToUI() {
        const chatbotWin = document.getElementById('chatbotWindow');
        if (chatbotWin) {
            chatbotWin.setAttribute('data-chat-density', chatCustomSettings.density || 'comfortable');
            chatbotWin.setAttribute('data-chat-theme', chatCustomSettings.theme || 'dark');
            chatbotWin.setAttribute('data-chat-font-size', chatCustomSettings.fontSize || 'md');
            chatbotWin.setAttribute('data-chat-contrast', chatCustomSettings.highContrast ? 'high' : 'normal');
            chatbotWin.setAttribute('data-chat-code-wrap', chatCustomSettings.codeWrap ? 'on' : 'off');
            chatbotWin.setAttribute('data-chat-timestamps', chatCustomSettings.showTimestamps === false ? 'off' : 'on');
        }
        // r132 (QA-H02): OFF hides every prompt starter — the welcome
        // cards AND the Tools-panel quick-prompt chips.
        const promptsHidden = chatCustomSettings.showWelcomePrompts === false;
        const chipsEl = document.getElementById('chatWelcomeChips');
        if (chipsEl) chipsEl.hidden = promptsHidden;
        document.querySelectorAll('#chatToolPanel .chat-welcome-chip').forEach(chip => {
            chip.hidden = promptsHidden;
        });
        const quickPromptsDetails = document.querySelector('#chatToolPanel details');
        if (quickPromptsDetails && quickPromptsDetails.querySelector('.chat-welcome-chip')) {
            quickPromptsDetails.hidden = promptsHidden;
        }

        const densityInput = document.getElementById('chatDensity');
        if (densityInput) {
            densityInput.value = chatCustomSettings.density || 'comfortable';
            updateSelectorDisplay('density');
        }
        const setVal = (id, v) => { const el = document.getElementById(id); if (el && document.activeElement !== el) el.value = v; };
        const setChk = (id, v) => { const el = document.getElementById(id); if (el) el.checked = Boolean(v); };

        setVal('chatCustomAbout', chatCustomSettings.aboutUser || '');
        setVal('chatCustomResponse', chatCustomSettings.responseStyle || '');
        setVal('chatLanguageSelect', chatCustomSettings.language || 'auto');
        setVal('chatToneSelect', chatCustomSettings.tone || 'default');
        setVal('chatBehaviorSelect', chatCustomSettings.behavior || 'standard');
        setVal('chatCodeDepthSelect', chatCustomSettings.codeDepth || 'full');
        setVal('chatModalThemeSelect', chatCustomSettings.theme || 'dark');
        syncChatDefaults();
        setVal('chatModalDensitySelect', chatCustomSettings.density || 'comfortable');
        setVal('chatFontSizeSelect', chatCustomSettings.fontSize || 'md');
        setVal('chatVoiceRateRange', String(Number(chatCustomSettings.voiceRate) || 1));
        const rateLbl = document.getElementById('chatVoiceRateValue');
        if (rateLbl) rateLbl.textContent = `${(Number(chatCustomSettings.voiceRate) || 1).toFixed(2).replace(/\.00$/, '.0')}x`;
        setVal('chatVoiceSelect', chatCustomSettings.voiceURI || '');

        setChk('chatModalReducedMotion', chatCustomSettings.reducedMotion);
        setChk('chatShowWelcomePromptsToggle', chatCustomSettings.showWelcomePrompts !== false);
        setChk('chatStreamToggle', chatCustomSettings.streamReplies !== false);
        setChk('chatEnterToSendToggle', chatCustomSettings.enterToSend !== false);
        setChk('chatAutoScrollToggle', chatCustomSettings.autoScroll !== false);
        setChk('chatShowTimestampsToggle', chatCustomSettings.showTimestamps !== false);
        setChk('chatMarkdownEnabledToggle', chatCustomSettings.markdownEnabled !== false);
        setChk('chatMathEnabledToggle', chatCustomSettings.mathEnabled !== false);
        setChk('chatCodeWrapToggle', chatCustomSettings.codeWrap);
        setChk('chatVoiceAutoPlayToggle', chatCustomSettings.voiceAutoPlay);
        setChk('chatNotifyToastsToggle', chatCustomSettings.notifyToasts !== false);
        setChk('chatNotifySoundToggle', chatCustomSettings.notifySound);
        setChk('chatNotifyErrorsToggle', chatCustomSettings.notifyErrors !== false);
        setChk('chatSaveHistoryToggle', chatCustomSettings.saveHistory !== false);
        setChk('chatHighContrastToggle', chatCustomSettings.highContrast);

        const aboutEngine = document.getElementById('chatAboutActiveEngine');
        // r132: About shows the multiplier like the header (Fast 1.0x).
        if (aboutEngine) aboutEngine.textContent = getEngineLabelWithMultiplier(currentTier);
        updateMirrorBanner();
        updateInstructionCounters();
        syncGuestPrivacyGating();

        document.documentElement.classList.toggle('jevexa-reduce-motion', Boolean(chatCustomSettings.reducedMotion));
    }

    function loadMemories(userId) {
        const revision = ++memoryRevision;
        userMemories = [];
        if (userId) {
            try {
                const raw = localStorage.getItem(memoriesKey(userId));
                if (raw) {
                    const parsed = JSON.parse(raw);
                    if (Array.isArray(parsed)) {
                        // r120 C-05: locally tombstoned memories leave
                        // display/chat use immediately, not just merge.
                        const localTomb = readMemoryTombstones(userId);
                        userMemories = parsed.filter(m => m && typeof m.content === 'string'
                            && m.content.trim().length > 0
                            && !(m.id != null && localTomb.has(String(m.id))));
                    }
                }
            } catch (_) {}
        }
        renderMemoriesUI();

        if (userId && typeof window.supabaseClient?.auth?.getSession === 'function') {
            window.supabaseClient.auth.getSession().then(({ data: { session } }) => {
                if (session?.access_token && session.user?.id === userId && historyUserId === userId && revision === memoryRevision) {
                    fetch('/api/memories', {
                        headers: { 'Authorization': `Bearer ${session.access_token}` }
                    }).then(res => res.json()).then(data => {
                        if (historyUserId !== userId || revision !== memoryRevision) return;
                        if (data?.ok && Array.isArray(data.memories)) {
                            // r120 C-05: server tombstones purge local
                            // memories even when the server list is
                            // empty (everything was deleted elsewhere).
                            const memTomb = applyServerMemoryTombstones(userId, data);
                            const existingIds = new Set(userMemories.map(m => m.id));
                            let updated = false;
                            data.memories.forEach(serverMem => {
                                if (memTomb.has(String(serverMem.id))) {
                                    void syncMemoryToServer('DELETE', { id: serverMem.id });
                                    return;
                                }
                                if (!existingIds.has(serverMem.id)) {
                                    userMemories.push(serverMem);
                                    updated = true;
                                }
                            });
                            if (updated) {
                                saveMemories(userId);
                            }
                        }
                    }).catch(() => {});
                }
            }).catch(() => {});
        }
    }

    function saveMemories(userId) {
        if (userId !== historyUserId) return;
        memoryRevision++;
        if (userId) {
            try {
                const key = memoriesKey(userId);
                localStorage.setItem(key, JSON.stringify(userMemories));
            } catch (_) {}
        }
        renderMemoriesUI();
    }

    function renderMemoriesUI() {
        const limits = getUserPlanMemoryLimits();
        const badge = document.getElementById('chatMemoryBadge');
        if (badge) badge.remove();
        const modalCount = document.getElementById('chatModalMemoryCount');
        const planPill = document.getElementById('chatMemoryPlanPill');
        const usageText = document.getElementById('chatMemoryUsageText');
        const progressBar = document.getElementById('chatMemoryProgressBar');
        const planHint = document.getElementById('chatMemoryPlanHint');
        const list = document.getElementById('chatMemoryList');

        const totalCount = userMemories.length;

        if (modalCount) modalCount.textContent = String(totalCount);
        if (planPill) planPill.textContent = historyUserId ? limits.label : 'Guest preview';
        if (usageText) usageText.textContent = `${totalCount} / ${limits.maxMemories} memories used`;
        if (progressBar) {
            const pct = Math.min(100, Math.round((totalCount / limits.maxMemories) * 100));
            progressBar.style.width = `${pct}%`;
            progressBar.setAttribute('aria-valuenow', String(totalCount));
            progressBar.setAttribute('aria-valuemax', String(limits.maxMemories));
        }
        if (planHint) {
            if (totalCount >= limits.maxMemories) {
                planHint.textContent = `Memory capacity reached (${limits.maxMemories}/${limits.maxMemories}). Upgrade to unlock more slots & deeper context.`;
                planHint.style.color = '#fca5a5';
            } else {
                planHint.textContent = `Max ${limits.maxMemoryChars} chars per memory. Higher plans unlock up to 150 memory slots & deeper chat context.`;
                planHint.style.color = '';
            }
        }

        if (!list) return;
        list.replaceChildren();

        if (userMemories.length === 0) {
            const emptyP = document.createElement('p');
            emptyP.className = 'chat-memory-empty';
            emptyP.textContent = 'No memories saved yet. Add details you want Jevexa AI to remember across chats.';
            list.appendChild(emptyP);
            return;
        }

        userMemories.forEach(mem => {
            const item = document.createElement('div');
            item.className = `chat-memory-item${mem.enabled === false ? ' disabled' : ''}`;

            const toggle = document.createElement('input');
            toggle.type = 'checkbox';
            toggle.checked = mem.enabled !== false;
            toggle.setAttribute('aria-label', `Toggle memory: ${mem.content}`);
            toggle.title = mem.enabled === false ? 'Click to enable' : 'Click to disable';
            bindSafe(toggle, 'change', () => {
                mem.enabled = toggle.checked;
                saveMemories(historyUserId);
                syncMemoryToServer('PUT', { id: mem.id, enabled: mem.enabled });
            });

            const textSpan = document.createElement('span');
            textSpan.className = 'chat-memory-text';
            textSpan.textContent = mem.content;

            const actions = document.createElement('div');
            actions.className = 'chat-memory-actions';

            const editBtn = document.createElement('button');
            editBtn.type = 'button';
            editBtn.className = 'chat-memory-btn';
            editBtn.setAttribute('aria-label', 'Edit memory');
            editBtn.title = 'Edit memory';
            editBtn.innerHTML = '<i class="fas fa-pencil"></i>';
            bindSafe(editBtn, 'click', () => {
                if (item.querySelector('.chat-memory-edit-input')) return;
                const editor = document.createElement('input');
                editor.type = 'text';
                editor.className = 'chat-memory-edit-input';
                editor.value = mem.content;
                editor.maxLength = limits.maxMemoryChars;
                editor.setAttribute('aria-label', 'Edit saved memory');
                editor.style.cssText = 'flex:1;min-width:0;padding:6px 10px;border-radius:8px;border:1px solid rgba(139,92,246,0.5);background:rgba(15,23,42,0.85);color:#fff;font-size:12px;';

                let finished = false;
                const commit = saveChanges => {
                    if (finished) return;
                    finished = true;
                    const trimmed = editor.value.trim();
                    if (saveChanges && trimmed && trimmed !== mem.content) {
                        mem.content = trimmed.slice(0, limits.maxMemoryChars);
                        mem.updatedAt = Date.now();
                        saveMemories(historyUserId);
                        syncMemoryToServer('PUT', { id: mem.id, content: mem.content });
                    } else {
                        renderMemoriesUI();
                    }
                };

                editor.addEventListener('keydown', ev => {
                    if (ev.key === 'Enter') {
                        ev.preventDefault();
                        ev.stopPropagation();
                        commit(true);
                    } else if (ev.key === 'Escape') {
                        ev.preventDefault();
                        ev.stopPropagation();
                        commit(false);
                    }
                });
                editor.addEventListener('blur', () => commit(true));

                textSpan.replaceWith(editor);
                editor.focus();
                editor.select();
            });

            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'chat-memory-btn chat-memory-del';
            delBtn.setAttribute('aria-label', 'Delete memory');
            delBtn.title = 'Delete memory';
            delBtn.innerHTML = '<i class="fas fa-trash-can"></i>';
            bindSafe(delBtn, 'click', () => {
                recordMemoryTombstones(historyUserId, [mem.id]);
                userMemories = userMemories.filter(m => m.id !== mem.id);
                saveMemories(historyUserId);
                syncMemoryToServer('DELETE', { id: mem.id });
            });

            actions.append(editBtn, delBtn);
            item.append(toggle, textSpan, actions);
            list.appendChild(item);
        });
    }

    async function syncMemoryToServer(method, body) {
        if (!historyUserId || typeof window.supabaseClient?.auth?.getSession !== 'function') return;
        const owner = historyUserId;
        // Keep edits and deletes behind creation of the same device-generated UUID.
        const previous = memoryWrites.get(owner) || Promise.resolve();
        const next = previous.then(async () => {
            if (historyUserId !== owner) return;
            const { data: { session } } = await window.supabaseClient.auth.getSession();
            if (historyUserId !== owner || session?.user?.id !== owner || !session.access_token) return;
            // r120 C-05: DELETE carries its tombstone timestamp;
            // pre-migration servers ignore the extra field.
            const requestBody = method === 'DELETE'
                ? { ...body, deletedAt: Date.now() } : body;
            const response = await fetch('/api/memories', {
                method,
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.access_token}` },
                body: JSON.stringify(requestBody)
            });
            const syncResult = await response.json().catch(() => null);
            if (syncResult) applyServerMemoryTombstones(owner, syncResult);
            if (!response.ok) throw new Error('Memory sync failed');
        }).catch(() => {
            if (historyUserId === owner) setStatus('Memory change saved on this device. Cloud update unconfirmed.');
        });
        memoryWrites.set(owner, next);
        await next;
        if (memoryWrites.get(owner) === next) memoryWrites.delete(owner);
    }

    function getActiveMemoriesList() {
        const limits = getUserPlanMemoryLimits();
        const memTomb = historyUserId ? readMemoryTombstones(historyUserId) : new Set();
        return userMemories
            .filter(m => m && m.enabled !== false && typeof m.content === 'string' && m.content.trim()
                && !(m.id != null && memTomb.has(String(m.id))))
            .slice(0, limits.maxMemories)
            .map(m => m.content.trim());
    }

    function getActiveCustomSettings() {
        const activeSess = chatSessions.find(item => item.id === activeChatId);
        const settings = {
            aboutUser: chatCustomSettings.aboutUser || '',
            responseStyle: chatCustomSettings.responseStyle || '',
            language: chatCustomSettings.language || 'auto',
            tone: chatCustomSettings.tone || 'default',
            behavior: chatCustomSettings.behavior || 'standard',
            codeDepth: chatCustomSettings.codeDepth || 'full'
        };
        // A saved Preferred language setting always outranks a stale
        // per-session switch; the override only applies in Auto mode.
        if (activeSess && activeSess.languageOverride && (!settings.language || settings.language === 'auto')) {
            settings.language = activeSess.languageOverride;
        }
        return settings;
    }

    // r179: minimal client context for the chatbot — timezone, browser
    // locale and UI language preference only. No city, IP location or
    // GPS ever leaves the browser; the server validates every field
    // and computes local date/time from its own clock.
    function chatClientContext() {
        let timezone = '';
        try {
            timezone = window.JEVEXA_REGIONAL?.effectiveZone?.()
                || window.JEVEXA_TIME?.effectiveZone?.()
                || Intl.DateTimeFormat().resolvedOptions().timeZone || '';
        } catch (_) { timezone = ''; }
        let locale = '';
        try { locale = navigator.language || ''; } catch (_) { locale = ''; }
        let uiLanguage = 'auto';
        try { uiLanguage = window.JEVEXA_I18N?.getPreference?.() || 'auto'; } catch (_) { uiLanguage = 'auto'; }
        return {
            timezone: String(timezone || '').slice(0, 64),
            locale: String(locale || '').slice(0, 35),
            uiLanguage: String(uiLanguage || 'auto').slice(0, 20)
        };
    }

    function initChatSidebarResizer() {
        const resizer = document.getElementById('chatSidebarResizer');
        const chatbotWin = document.getElementById('chatbotWindow');
        if (!resizer || !chatbotWin) return;

        const MIN_WIDTH = 220;
        const DEFAULT_WIDTH = 260;
        const getMaxWidth = () => Math.min(480, Math.floor(window.innerWidth * 0.45));

        const applyWidth = value => {
            const width = Math.max(MIN_WIDTH, Math.min(getMaxWidth(), Math.round(value)));
            chatbotWin.style.setProperty('--chat-sidebar-width', `${width}px`);
            resizer.setAttribute('aria-valuenow', String(width));
            resizer.setAttribute('aria-valuemax', String(Math.max(MIN_WIDTH, getMaxWidth())));
            return width;
        };
        applyWidth(DEFAULT_WIDTH);
        resizer.addEventListener('keydown', event => {
            const width = Number(resizer.getAttribute('aria-valuenow'));
            const widths = { ArrowLeft: width - 10, ArrowRight: width + 10, Home: MIN_WIDTH, End: getMaxWidth() };
            if (!Object.hasOwn(widths, event.key)) return;
            event.preventDefault();
            const adjusted = applyWidth(widths[event.key]);
            try { localStorage.setItem('jevexa_chat_sidebar_width', String(adjusted)); } catch (_) {}
        });
        try {
            const savedWidth = parseInt(localStorage.getItem('jevexa_chat_sidebar_width'), 10);
            if (savedWidth && savedWidth >= MIN_WIDTH && savedWidth <= getMaxWidth()) {
                applyWidth(savedWidth);
            }
        } catch (_) {}

        let isDragging = false;
        let startX = 0;
        let startWidth = DEFAULT_WIDTH;

        const onPointerDown = event => {
            if (window.innerWidth <= 767) return;
            isDragging = true;
            startX = event.clientX;
            const currentComputed = parseInt(getComputedStyle(chatbotWin).getPropertyValue('--chat-sidebar-width'), 10) || DEFAULT_WIDTH;
            startWidth = currentComputed;
            resizer.classList.add('is-resizing');
            document.body.classList.add('chat-is-resizing');
            window.addEventListener('pointermove', onPointerMove);
            window.addEventListener('pointerup', onPointerUp);
            window.addEventListener('pointercancel', onPointerUp);
        };

        const onPointerMove = event => {
            if (!isDragging) return;
            const deltaX = event.clientX - startX;
            const maxWidth = getMaxWidth();
            const newWidth = Math.max(MIN_WIDTH, Math.min(maxWidth, startWidth + deltaX));
            applyWidth(newWidth);
        };

        const onPointerUp = () => {
            if (!isDragging) return;
            isDragging = false;
            resizer.classList.remove('is-resizing');
            document.body.classList.remove('chat-is-resizing');
            window.removeEventListener('pointermove', onPointerMove);
            window.removeEventListener('pointerup', onPointerUp);
            window.removeEventListener('pointercancel', onPointerUp);
            try {
                const finalWidth = parseInt(getComputedStyle(chatbotWin).getPropertyValue('--chat-sidebar-width'), 10) || DEFAULT_WIDTH;
                localStorage.setItem('jevexa_chat_sidebar_width', String(finalWidth));
            } catch (_) {}
        };

        const onDoubleClick = () => {
            if (window.innerWidth <= 767) return;
            applyWidth(DEFAULT_WIDTH);
            try {
                localStorage.setItem('jevexa_chat_sidebar_width', String(DEFAULT_WIDTH));
            } catch (_) {}
        };

        resizer.addEventListener('pointerdown', onPointerDown);
        resizer.addEventListener('dblclick', onDoubleClick);
    }

    function initVirtualViewportTracking() {
        // r165 (C2/C3/S5): script.js owns the visual viewport (always
        // loaded, baseline captured at load, vars scoped to the chat
        // window). Here we only hook its rAF-coalesced event for the
        // chat-specific work, using the single scroll-follow owner
        // (scrollChatToBottom + userScrolledUpDuringStream).
        if (window.__jvViewportInit && typeof window.JEVEXA_UPDATE_VIEWPORT === 'function') {
            if (!window.__jvViewportHookInit) {
                window.__jvViewportHookInit = true;
                let hookFrame = 0;
                document.addEventListener('jv:viewport', event => {
                    if (hookFrame) return;
                    hookFrame = requestAnimationFrame(() => {
                        hookFrame = 0;
                        if (event.detail?.kbOpen) scrollChatToBottom(false);
                        if (document.querySelector('.chat-select-menu:not([hidden])')) repositionOpenSelectors();
                        if (typeof resizeChatInput === 'function') resizeChatInput();
                    });
                });
            }
            window.JEVEXA_UPDATE_VIEWPORT();
            return;
        }
        if (window.__jvViewportInit) return;
        window.__jvViewportInit = true;
        const chatbotWin = document.getElementById('chatbotWindow');
        const chatInput = document.getElementById('chatInput');
        const chatMessages = document.getElementById('chatMessages');
        const root = document.documentElement;
        let nearBottom = true;
        chatMessages?.addEventListener('scroll', () => {
            nearBottom = chatMessages.scrollHeight - chatMessages.scrollTop - chatMessages.clientHeight < 120;
        }, { passive: true });
        function scrollToBottom(smooth = false) {
            if (!chatMessages) return;
            const target = chatMessages.scrollHeight - chatMessages.clientHeight;
            if (target > 0) chatMessages.scrollTo({ top: target, behavior: smooth ? 'smooth' : 'auto' });
            nearBottom = true;
        }
        window.JEVEXA_SCROLL_TO_BOTTOM = scrollToBottom;
        let baselineH = 0, baselineW = 0, lastKey = '', frame = 0, settleTimer = 0;
        const editable = () => document.activeElement?.matches?.('input,textarea,select,[contenteditable="true"]');
        // r98 (S-c): the chat keyboard inset must only react to the chat
        // composer area — typing in settings/confirm modal inputs used to
        // toggle chat-keyboard-open behind the modal.
        const chatEditable = () => {
            const el = document.activeElement;
            return !!editable() && !!chatbotWin?.contains(el)
                && !el.closest('#chatCustomizationModal, #chatConfirmModal');
        };
        function readVV() {
            const vv = window.visualViewport;
            return vv ? { h: vv.height, top: vv.offsetTop || 0, left: vv.offsetLeft || 0, w: vv.width, scale: vv.scale || 1 }
                      : { h: window.innerHeight, top: 0, left: 0, w: window.innerWidth, scale: 1 };
        }
        function updateViewport() {
            const v = readVV();
            const widthBucket = Math.round(v.w / 40);
            const isEditable = !!editable();
            // r98 (S-c): never capture the no-keyboard baseline while an
            // editable is focused — the visual viewport may already be
            // keyboard-shrunk (first open with restored focus, rotation
            // with keyboard open), which made the inset compute as 0.
            // Width changes still re-baseline, but only from a
            // keyboard-closed measurement; until then fall back to
            // innerHeight (unchanged by the keyboard on iOS; on Android
            // resize-mode it equals the shrunk height, i.e. no worse
            // than before) and refine on the first closed measurement.
            if (widthBucket !== baselineW) {
                baselineW = widthBucket;
                baselineH = isEditable ? Math.max(v.h, window.innerHeight || 0) : v.h;
            }
            if (!isEditable && v.scale <= 1.01 && v.h >= baselineH * 0.9) baselineH = Math.min(Math.max(baselineH, v.h), Math.max(window.innerHeight || 0, v.h));
            if (!baselineH) baselineH = isEditable ? Math.max(v.h, window.innerHeight || 0) : v.h;
            const kb = chatEditable() && v.scale <= 1.01 ? Math.min(Math.max(baselineH - v.h, 0), baselineH * 0.75) : 0;
            // r169: browser chrome returning shrinks vv by ~60-110px with
            // the keyboard closed; a real keyboard is far taller. The old
            // 80px/15% rule false-fired and hid the disclaimer.
            const kbOpen = kb > Math.max(120, baselineH * 0.22);
            const key = [Math.round(v.h), Math.round(v.top), Math.round(v.left), Math.round(v.w), Math.round(kb)].join(':');
            if (key === lastKey) return;
            lastKey = key;
            // r165 (C3): scope vars to the chat window, not :root, so
            // keyboard-animation frames do not invalidate the whole
            // document's styles.
            const varTarget = chatbotWin || document.documentElement;
            varTarget.style.setProperty('--vvh', `${Math.round(v.h)}px`);
            varTarget.style.setProperty('--vvh-top', `${Math.round(v.top)}px`);
            varTarget.style.setProperty('--vv-left', `${Math.round(v.left)}px`);
            varTarget.style.setProperty('--vv-width', `${Math.round(v.w)}px`);
            varTarget.style.setProperty('--kb-height', `${Math.round(kb)}px`);
            varTarget.style.setProperty('--keyboard-inset-bottom', `${Math.round(kb)}px`);
            root.classList.toggle('kb-open', kbOpen);
            chatbotWin?.classList.toggle('chat-keyboard-open', kbOpen);
            if (kbOpen && nearBottom) requestAnimationFrame(() => scrollToBottom(false));
            if (document.querySelector('.chat-select-menu:not([hidden])')) repositionOpenSelectors();
            // Composer height depends on dock width: rotation/resize/
            // keyboard changes must recalculate or long text clips.
            if (typeof resizeChatInput === 'function') resizeChatInput();
        }
        function scheduleViewportUpdate() {
            if (frame) return;
            frame = requestAnimationFrame(() => { frame = 0; updateViewport(); });
        }
        function resetViewport() {
            clearTimeout(settleTimer);
            if (editable()) document.activeElement.blur();
            lastKey = '';
            baselineH = 0;
            root.classList.remove('kb-open');
            chatbotWin?.classList.remove('chat-keyboard-open');
            chatbotWin?.style.removeProperty('height');
            chatbotWin?.style.removeProperty('top');
            scheduleViewportUpdate();
        }
        if (chatInput) chatInput.addEventListener('focus', scheduleViewportUpdate, { passive: true });
        window.JEVEXA_UPDATE_VIEWPORT = updateViewport;
        window.JEVEXA_RESET_VIEWPORT = resetViewport;
        if (window.visualViewport) {
            window.visualViewport.addEventListener('resize', scheduleViewportUpdate, { passive: true });
            window.visualViewport.addEventListener('scroll', scheduleViewportUpdate, { passive: true });
        }
        window.addEventListener('resize', scheduleViewportUpdate, { passive: true });
        window.addEventListener('orientationchange', () => { baselineH = 0; [0,150,350].forEach(ms => setTimeout(scheduleViewportUpdate, ms)); });
        document.addEventListener('focusin', scheduleViewportUpdate, { passive: true });
        document.addEventListener('focusout', () => { clearTimeout(settleTimer); settleTimer = setTimeout(() => { [0, 180, 450].forEach(ms => setTimeout(scheduleViewportUpdate, ms)); }, 60); }, { passive: true });
        window.addEventListener('pageshow', scheduleViewportUpdate, { passive: true });
        updateViewport();
    }

    function initStudioNavigation() {
        const win = document.getElementById('chatbotWindow');
        if (!win) return;
        const full = win.querySelector('[data-studio="fullscreen"]');
        if (full) full.hidden = !document.fullscreenEnabled;
        const starters = {
            build: 'Help me build an application. Start with the requirements, then propose a working prototype. My idea is ',
            research: 'Research this topic, separate evidence from assumptions and identify sources to verify: ',
            project: 'Create a project brief with requirements, milestones and acceptance tests for ',
            agent: 'Design an AI agent with tools, safeguards and a test plan for '
        };
        win.querySelectorAll('[data-selector]').forEach(button => {
            button.addEventListener('click', () => {
                const name = button.dataset.selector;
                if (selectorControls[name].menu.hidden) openSelector(name, true, button);
                else closeSelector(name, true);
            });
        });
        win.querySelectorAll('[data-studio]').forEach(button => {
            button.addEventListener('click', async event => {
                const action = button.dataset.studio;
                if (action === 'history') {
                    event.stopPropagation();
                    showAllHistory();
                    return;
                }
                if (win.classList.contains('chat-history-open')) document.getElementById('chatSidebarClose').click();
                if (action === 'fullscreen') {
                    try {
                        if (document.fullscreenElement) await document.exitFullscreen();
                        else await win.requestFullscreen();
                    } catch { notifyChat('Fullscreen is unavailable in this browser.', { isError: true }); }
                } else if (action === 'models') {
                    openSelector('tier');
                } else if (action === 'knowledge') {
                    document.getElementById('chatToolPanel')?.showPopover();
                } else if (action === 'attach') {
                    button.closest('[popover]')?.hidePopover();
                    attachButton?.click();
                } else if (action === 'memory') {
                    button.closest('[popover]')?.hidePopover();
                    document.getElementById('chatHeaderSettingsBtn')?.click();
                    document.querySelector('.chat-custom-tab[data-tab="memory"]')?.click();
                } else {
                    const starter = starters[action];
                    if (starter && !input.value.startsWith(starter)) {
                        input.value = starter + input.value;
                        input.dispatchEvent(new Event('input'));
                    }
                    input.focus({ preventScroll: true });
                }
            });
        });
        document.getElementById('chatEmptyState')?.addEventListener('scroll', closeChatMenu, { passive: true });
        renderRecentConversations();
    }

    function initChatSidebarDrawer() {
        const toggleBtn = document.getElementById('chatSidebarDrawerBtn');
        const closeBtn = document.getElementById('chatSidebarClose');
        const sidebar = document.getElementById('chatSidebar');
        const chatbotWin = document.getElementById('chatbotWindow');

        // r166 QA: drawer layout = portrait phone OR landscape phone
        // (coarse pointer, short height) — matches the S4 CSS, else the
        // landscape drawer could never open.
        const isDrawerLayout = () => window.innerWidth <= 767
            || Boolean(window.matchMedia
                && window.matchMedia('(orientation: landscape) and (max-height: 500px) and (pointer: coarse)').matches);
        const syncDrawerA11y = (isOpen) => {
            toggleBtn?.setAttribute('aria-expanded', String(!!isOpen));
            if (sidebar) {
                if (isDrawerLayout() && !isOpen) sidebar.setAttribute('inert', '');
                else sidebar.removeAttribute('inert');
            }
        };
        const toggleSidebar = () => {
            if (isDrawerLayout()) {
                const isOpen = sidebar?.classList.toggle('open') || false;
                chatbotWin?.classList.toggle('chat-history-open', isOpen);
                syncDrawerA11y(isOpen);
                if (isOpen) closeBtn?.focus({ preventScroll: true });
            }
        };

        const closeSidebar = (restoreFocus = false) => {
            if (isDrawerLayout()) {
                sidebar?.classList.remove('open');
                chatbotWin?.classList.remove('chat-history-open');
                syncDrawerA11y(false);
                if (restoreFocus) toggleBtn?.focus({ preventScroll: true });
            }
        };
        syncDrawerA11y(false);

        bindSafe(toggleBtn, 'click', toggleSidebar);
        bindSafe(closeBtn, 'click', closeSidebar);
        let resizeFrame = 0;
        window.addEventListener('resize', () => {
            if (resizeFrame) return;
            resizeFrame = window.requestAnimationFrame(() => {
                resizeFrame = 0;
                if (!isDrawerLayout()) {
                    sidebar?.classList.remove('open');
                    chatbotWin?.classList.remove('chat-history-open');
                    syncDrawerA11y(false);
                }
            });
        }, { passive: true });

        // r165 (S3): scrim tap must close the drawer WITHOUT the tap
        // falling through to the composer (which opened the keyboard).
        // Capture-phase pointerdown + preventDefault stops focus.
        chatbotWin?.addEventListener('pointerdown', (e) => {
            if (isDrawerLayout() && chatbotWin?.classList.contains('chat-history-open')) {
                if (!sidebar?.contains(e.target) && !toggleBtn?.contains(e.target)) {
                    e.preventDefault();
                    e.stopPropagation();
                    closeSidebar();
                }
            }
        }, { capture: true });
        bindSafe(chatbotWin, 'click', (e) => {
            if (isDrawerLayout() && chatbotWin?.classList.contains('chat-history-open')) {
                if (e.target === chatbotWin || (!sidebar?.contains(e.target) && !toggleBtn?.contains(e.target))) {
                    closeSidebar();
                }
            }
        });

        document.addEventListener('keydown', (e) => {
            if ((e.key === 'Escape' || e.key === 'Esc') && chatbotWin?.classList.contains('chat-history-open') && isTopEscapeLayer('sidebar')) {
                e.preventDefault();
                e.stopImmediatePropagation();
                closeSidebar(true);
            }
        });
    }

    function clearAllConversations() {
        if (!conversation.length && (!chatSessions || chatSessions.length === 0)) {
            setStatus('Chat history is already empty.');
            return;
        }
        openChatConfirmModal({
            title: 'Clear all conversations?',
            message: 'Clear all saved conversations from this device and your cloud history on all devices? Drafts for these chats are also removed. Memories and settings are kept. This cannot be undone.',
            confirmText: 'Clear All',
            danger: true,
            onConfirm: () => {
                abortInFlightChatRequest();
                recordClearAllWatermark(historyUserId);
                conversation.splice(0, conversation.length);
                chatSessions = [];
                activeChatId = null;
                if (historyUserId) {
                    try {
                        localStorage.removeItem(conversationKey(historyUserId));
                        localStorage.removeItem(`jevexa_${historyUserId}_chat_history`);
                        localStorage.removeItem(activeChatKey(historyUserId));
                        const draftPrefix = `jevexa_${historyUserId}_chat_draft_`;
                        for (let i = localStorage.length - 1; i >= 0; i--) {
                            const k = localStorage.key(i);
                            if (k && k.startsWith(draftPrefix)) localStorage.removeItem(k);
                        }
                    } catch (error) {
                        console.warn('Could not clear chat sessions from storage:', error);
                    }
                } else {
                    try {
                        localStorage.removeItem('jevexa_chat_history');
                        localStorage.removeItem('jevexa_chat_sessions');
                        localStorage.removeItem('jevexa_guest_chat_sessions');
                    } catch (error) {
                        console.warn('Could not clear chat sessions from storage:', error);
                    }
                }
                createChatSession();
                renderChatHistory();
                void syncChatSessionToServer('DELETE', { all: true }).then((ok) => {
                    if (typeof window.showToast !== 'function') return;
                    window.showToast(ok === false
                        ? 'Cleared on this device. Cloud deletion is unconfirmed — reconnect and check your history.'
                        : 'All conversations cleared');
                });
            }
        });
    }

    function initChatCustomizationSuite() {
        const modal = document.getElementById('chatCustomizationModal');
        const openBtn = document.getElementById('chatOpenCustomizationBtn');
        const headerSettingsBtn = document.getElementById('chatHeaderSettingsBtn');
        const closeBtn = document.getElementById('chatCustomClose');
        const saveBtn = document.getElementById('chatCustomSaveBtn');
        const saveStatus = document.getElementById('chatCustomSaveStatus');

        if (!modal) return;

        let closeTimer = null;
        let openFrame = null;
        let returnFocus = null;

        let settingsSnapshotOnOpen = null;
        const openModal = () => {
            // r120: re-adopt the persisted interface language on open so
            // a stale-uid boot can never show Auto while the site is
            // already in the guest's chosen language.
            if (!window.JEVEXA_I18N) {
                adoptStoredLanguage();
            } else if (!historyUserId || window.currentUser?.id !== historyUserId
                || window.JEVEXA_I18N.getChoiceUpdatedAt() > 0
                || (window.JEVEXA_I18N.getPreference() !== 'auto' && (!chatCustomSettings.language || chatCustomSettings.language === 'auto'))) {
                chatCustomSettings.language = window.JEVEXA_I18N.getPreference();
            }
            settingsSnapshotOnOpen = JSON.stringify({ ownerId: historyUserId || null, settings: chatCustomSettings, composerThinking: currentThinkingLevel });
            if (closeTimer) {
                clearTimeout(closeTimer);
                closeTimer = null;
            }
            applyCustomSettingsToUI();
            // r98: guest Memory + Custom Instructions cannot persist or
            // reach the model (privacy design) — lock them honestly
            // instead of accepting input that silently vanishes.
            const guestLocked = !historyUserId;
            ['chatGuestMemoryLock', 'chatGuestInstructionsLock'].forEach(id => {
                const note = document.getElementById(id);
                if (note) note.hidden = !guestLocked;
            });
            ['chatNewMemoryInput', 'chatAddMemoryBtn', 'chatCustomAbout', 'chatCustomResponse'].forEach(id => {
                const el = document.getElementById(id);
                if (el) el.disabled = guestLocked;
            });
            syncGuestPrivacyGating();
            updateInstructionCounters();
            updateMirrorBanner();
            modal.querySelector('.chat-custom-tab[data-tab="general"]')?.click();
            // r135: reopening Settings must show the selected (General)
            // tab — the nav/body kept their previous scroll position, so
            // at short heights General was selected but scrolled off-screen.
            const settingsNav = modal.querySelector('.chat-custom-nav');
            if (settingsNav) { settingsNav.scrollTop = 0; settingsNav.scrollLeft = 0; }
            const settingsBody = modal.querySelector('.chat-custom-body');
            if (settingsBody) settingsBody.scrollTop = 0;
            const searchInput = document.getElementById('chatSettingsSearch');
            if (searchInput) searchInput.value = '';
            const searchResults = document.getElementById('chatSettingsSearchResults');
            if (searchResults) searchResults.hidden = true;
            renderMemoriesUI();
            populateVoicePicker();
            updateVoiceSupportBanner();
            if (!modal.contains(document.activeElement)) returnFocus = document.activeElement;
            modal.hidden = false;
            modal.setAttribute('aria-hidden', 'false');
            modal.style.display = 'flex';
            openFrame = requestAnimationFrame(() => {
                openFrame = null;
                modal.classList.add('open');
                closeBtn?.focus({ preventScroll: true });
            });
        };

        const closeModal = () => {
            if (openFrame !== null) {
                cancelAnimationFrame(openFrame);
                openFrame = null;
            }
            if (closeTimer) {
                clearTimeout(closeTimer);
                closeTimer = null;
            }
            modal.classList.remove('open');
            if (modal.contains(document.activeElement)) {
                const chatWin = document.getElementById('chatbotWindow');
                const chatInput = document.getElementById('chatInput');
                if (chatWin?.classList.contains('open') && chatInput
                    && !(returnFocus instanceof HTMLElement && chatWin.contains(returnFocus))) {
                    chatInput.focus({ preventScroll: true });
                } else if (returnFocus instanceof HTMLElement) {
                    returnFocus.focus({ preventScroll: true });
                }
            }
            returnFocus = null;
            modal.setAttribute('aria-hidden', 'true');
            closeTimer = setTimeout(() => {
                if (!modal.classList.contains('open')) {
                    modal.hidden = true;
                    modal.style.display = 'none';
                }
                closeTimer = null;
            }, 220);
        };
        window.closeChatCustomizationModal = closeModal;

        bindSafe(openBtn, 'click', openModal);
        if (headerSettingsBtn) bindSafe(headerSettingsBtn, 'click', openModal);
        bindSafe(closeBtn, 'click', closeModal);
        bindSafe(modal, 'click', (e) => {
            if (e.target === modal) closeModal();
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && !modal.hidden && modal.classList.contains('open') && isTopEscapeLayer('settings')) {
                e.preventDefault();
                e.stopImmediatePropagation();
                closeModal();
            }
        });

        // r98 (M9): theme/density/reduced-motion selects are bound once
        // via liveControls -> syncSettingsFromInputs below (which reads
        // these same inputs and persists the theme/motion mirror keys).
        // The former extra bindSafe handlers here double-fired every
        // change; removed so each control has a single owner.

        let lastSettingsSourceEl = null;
        const syncSettingsFromInputs = () => {
            const sourceEl = lastSettingsSourceEl;
            lastSettingsSourceEl = null;
            const prevLang = chatCustomSettings.language;
            chatCustomSettings.aboutUser = document.getElementById('chatCustomAbout')?.value || '';
            chatCustomSettings.responseStyle = document.getElementById('chatCustomResponse')?.value || '';
            chatCustomSettings.language = document.getElementById('chatLanguageSelect')?.value || 'auto';
            // r122: touching the language select is an explicit choice
            // even when the value equals the in-memory one (stale-uid /
            // account-metadata states can make prevLang lie). Record it
            // timestamped + device-mirrored so reload cannot revert it.
            // r126: Done/live-save also heals stored≠displayed
            // divergence. If the select already shows Auto while the
            // device keys still hold Roman Urdu, no change event ever
            // fires for the language select, so the divergence (and
            // the Roman Urdu site copy) survived every Done press.
            if (chatCustomSettings.language !== prevLang || sourceEl?.id === 'chatLanguageSelect'
                || storedLanguageChoice() !== chatCustomSettings.language) {
                const activeSess = chatSessions.find(item => item.id === activeChatId);
                if (activeSess) delete activeSess.languageOverride;
                // r126: language-only timestamp so applyAuthState can
                // pair value+time (shared personalization timestamp is
                // bumped by tone/about saves and must not speak for
                // language).
                chatCustomSettings._languageUpdatedAt = Date.now();
                persistLanguageChoice(chatCustomSettings.language);
            }
            chatCustomSettings.tone = document.getElementById('chatToneSelect')?.value || 'default';
            chatCustomSettings.behavior = document.getElementById('chatBehaviorSelect')?.value || 'standard';
            chatCustomSettings.codeDepth = document.getElementById('chatCodeDepthSelect')?.value || 'full';
            chatCustomSettings.theme = document.getElementById('chatModalThemeSelect')?.value || chatCustomSettings.theme || 'dark';
            // r98: only the tier select itself may change the saved
            // default; a plan-clamped display value must not overwrite
            // a higher saved preference on unrelated setting changes.
            if (sourceEl?.id === 'chatDefaultTierSelect') {
                chatCustomSettings.defaultTier = sourceEl.value || 'lite';
            }
            // r132: default thinking is a settings value until Done —
            // it must not leak into the composer (or survive Cancel).
            if (sourceEl?.id === 'chatDefaultThinking') {
                chatCustomSettings.defaultThinking = canonicalThinkingPref(sourceEl.value);
            }
            chatCustomSettings.density = document.getElementById('chatModalDensitySelect')?.value || 'comfortable';
            chatCustomSettings.reducedMotion = Boolean(document.getElementById('chatModalReducedMotion')?.checked);
            chatCustomSettings.showWelcomePrompts = document.getElementById('chatShowWelcomePromptsToggle')?.checked !== false;
            chatCustomSettings.streamReplies = document.getElementById('chatStreamToggle')?.checked !== false;
            chatCustomSettings.enterToSend = document.getElementById('chatEnterToSendToggle')?.checked !== false;
            chatCustomSettings.autoScroll = document.getElementById('chatAutoScrollToggle')?.checked !== false;
            chatCustomSettings.showTimestamps = document.getElementById('chatShowTimestampsToggle')?.checked !== false;
            chatCustomSettings.markdownEnabled = document.getElementById('chatMarkdownEnabledToggle')?.checked !== false;
            chatCustomSettings.mathEnabled = document.getElementById('chatMathEnabledToggle')?.checked !== false;
            chatCustomSettings.codeWrap = Boolean(document.getElementById('chatCodeWrapToggle')?.checked);
            // r98: same guard for voice — a picker that has not loaded
            // the saved voice yet must not wipe it on unrelated changes.
            if (sourceEl?.id === 'chatVoiceSelect') {
                chatCustomSettings.voiceURI = sourceEl.value || '';
            }
            const nextRate = Number(document.getElementById('chatVoiceRateRange')?.value);
            if (Number.isFinite(nextRate)) chatCustomSettings.voiceRate = Math.min(1.8, Math.max(0.7, nextRate));
            chatCustomSettings.voiceAutoPlay = Boolean(document.getElementById('chatVoiceAutoPlayToggle')?.checked);
            chatCustomSettings.notifyToasts = document.getElementById('chatNotifyToastsToggle')?.checked !== false;
            chatCustomSettings.notifySound = Boolean(document.getElementById('chatNotifySoundToggle')?.checked);
            chatCustomSettings.notifyErrors = document.getElementById('chatNotifyErrorsToggle')?.checked !== false;
            chatCustomSettings.saveHistory = document.getElementById('chatSaveHistoryToggle')?.checked !== false;
            chatCustomSettings.fontSize = document.getElementById('chatFontSizeSelect')?.value || 'md';
            chatCustomSettings.highContrast = Boolean(document.getElementById('chatHighContrastToggle')?.checked);

            if (historyUserId) {
                try {
                    localStorage.setItem(`jevexa_${historyUserId}_chat_theme`, chatCustomSettings.theme);
                    localStorage.setItem(`jevexa_${historyUserId}_chat_reduced_motion`, String(chatCustomSettings.reducedMotion));
                    localStorage.setItem(`jevexa_${historyUserId}_reduce_motion`, String(chatCustomSettings.reducedMotion));
                } catch (_) {}
            }

            const prevFmt = sourceEl && ['chatMarkdownEnabledToggle', 'chatMathEnabledToggle'].includes(sourceEl.id);
            const saved = saveCustomSettings(historyUserId);
            applyCustomSettingsToUI();
            // S3: honest live-save semantics — show saved state on each
            // change, not only when Done is pressed.
            if (saveStatus) saveStatus.textContent = saved ? '✓ Saved' : '⚠ Not saved on this device';
            if (prevFmt && activeChatId) {
                const cur = chatSessions.find(s => s.id === activeChatId);
                if (cur) hydrateChatSessionToCanvas(cur);
            }
            return saved;
        };

        const liveControls = [
            'chatLanguageSelect',
            'chatToneSelect',
            'chatBehaviorSelect',
            'chatCodeDepthSelect',
            'chatModalThemeSelect',
            'chatDefaultTierSelect',
            'chatDefaultThinking',
            'chatModalDensitySelect',
            'chatModalReducedMotion',
            'chatShowWelcomePromptsToggle',
            'chatStreamToggle',
            'chatEnterToSendToggle',
            'chatAutoScrollToggle',
            'chatShowTimestampsToggle',
            'chatMarkdownEnabledToggle',
            'chatMathEnabledToggle',
            'chatCodeWrapToggle',
            'chatVoiceSelect',
            'chatVoiceRateRange',
            'chatVoiceAutoPlayToggle',
            'chatNotifyToastsToggle',
            'chatNotifySoundToggle',
            'chatNotifyErrorsToggle',
            'chatSaveHistoryToggle',
            'chatFontSizeSelect',
            'chatHighContrastToggle',
            'chatCustomAbout',
            'chatCustomResponse'
        ];
        liveControls.forEach(id => {
            const el = document.getElementById(id);
            if (!el) return;
            const evtName = (el.tagName === 'SELECT' || el.type === 'checkbox') ? 'change' : 'input';
            bindSafe(el, evtName, () => { lastSettingsSourceEl = el; syncSettingsFromInputs(); });
        });
        // r132: warm dictionaries + fonts when the language select is
        // about to be used (focus/hover/open), so choosing a language
        // does not wait on a cold dictionary download. Prefetch is
        // low-priority; the i18n engine still owns loading/applying.
        let languagePreloadDone = false;
        const preloadLanguageAssets = () => {
            if (languagePreloadDone || !window.JEVEXA_I18N?.registry) return;
            languagePreloadDone = true;
            // Font stylesheets only: prefetching all 7 dictionaries
            // (~766KB) on hover would waste mobile data; the chosen
            // dictionary loads on select, font in parallel (i18n.js).
            Object.values(window.JEVEXA_I18N.registry).forEach(meta => {
                if (meta?.font) {
                    const fontLink = document.createElement('link');
                    fontLink.rel = 'prefetch';
                    fontLink.as = 'style';
                    fontLink.href = `https://fonts.googleapis.com/css2?family=${meta.font}&display=swap`;
                    document.head.appendChild(fontLink);
                }
            });
        };
        const languageSelectEl = document.getElementById('chatLanguageSelect');
        ['focus', 'mouseover', 'pointerdown'].forEach(evt => {
            languageSelectEl?.addEventListener(evt, preloadLanguageAssets, { passive: true });
        });
        // r132 (QA-N04): counters track typing even before any save.
        ['chatCustomAbout', 'chatCustomResponse'].forEach(id => {
            document.getElementById(id)?.addEventListener('input', updateInstructionCounters);
        });

        // Voice settings actions
        if (typeof window.speechSynthesis !== 'undefined' && typeof window.speechSynthesis.addEventListener === 'function') {
            window.speechSynthesis.addEventListener('voiceschanged', populateVoicePicker);
        }
        bindSafe(document.getElementById('chatTestVoiceBtn'), 'click', () => {
            speakTextAloud('Hello! This is a preview of your Jevexa AI voice playback settings.');
        });
        bindSafe(document.getElementById('chatCheckMicBtn'), 'click', async () => {
            try {
                if (navigator.permissions?.query) {
                    const perm = await navigator.permissions.query({ name: /** @type {PermissionName} */ ('microphone') });
                    notifyChat(`Microphone permission: ${perm.state}`);
                    setStatus(`Microphone permission: ${perm.state}`);
                } else {
                    notifyChat('Click the microphone button in the composer to grant permission.');
                }
            } catch {
                notifyChat('Click the microphone button in the composer to check browser mic access.');
            }
        });
        bindSafe(document.getElementById('chatTestSoundBtn'), 'click', () => {
            const prev = chatCustomSettings.notifySound;
            chatCustomSettings.notifySound = true;
            playCompletionChime();
            chatCustomSettings.notifySound = prev;
        });

        // Privacy export/import/delete controls
        bindSafe(document.getElementById('chatExportAllJsonBtn'), 'click', () => {
            if (!historyUserId && !chatSessions.length) {
                notifyChat('No saved conversations to export. Sign in free to save and export chats.', { isError: true });
                return;
            }
            const payload = {
                exportedAt: new Date().toISOString(),
                app: 'Jevexa AI Studio v2.0',
                settings: { ...chatCustomSettings },
                memories: userMemories,
                memories_source: historyUserId ? 'account memories loaded in this browser (cloud merge on load)' : 'guest — no memories stored',
                memories_note: 'Account export in Settings merges cloud memories directly; this chat backup contains memories loaded in this browser.',
                sessions: chatSessions
            };
            downloadTextFile(`jevexa-chat-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(payload, null, 2), 'application/json');
            notifyChat('Exported all conversations & settings (JSON)');
        });
        bindSafe(document.getElementById('chatExportAllMdBtn'), 'click', () => {
            if (!historyUserId && !chatSessions.length) {
                notifyChat('No saved conversations to export. Sign in free to save and export chats.', { isError: true });
                return;
            }
            const md = chatSessions.map(sessionToMarkdown).join('\n\n') || '# Jevexa AI Chats\n\nNo saved conversations.';
            downloadTextFile(`jevexa-chats-${new Date().toISOString().slice(0, 10)}.md`, md, 'text/markdown;charset=utf-8');
            notifyChat('Exported all conversations (Markdown)');
        });
        const importInput = /** @type {HTMLInputElement | null} */ (document.getElementById('chatImportJsonInput'));
        bindSafe(document.getElementById('chatImportJsonBtn'), 'click', () => {
            // r98: importing as guest / with Save History off wrote
            // nothing yet toasted success. Block honestly up front.
            if (!historyUserId) {
                notifyChat('Sign in free to import conversations — guest chats are not saved.', { isError: true });
                return;
            }
            if (chatCustomSettings.saveHistory === false) {
                notifyChat('Turn on Save History first, then import your backup.', { isError: true });
                return;
            }
            importInput?.click();
        });
        importInput?.addEventListener('change', async () => {
            const file = importInput.files?.[0];
            importInput.value = '';
            if (!file) return;
            if (file.size > 5 * 1024 * 1024) {
                notifyChat('Backup file must be under 5 MB.', { isError: true });
                return;
            }
            try {
                const parsed = JSON.parse(await file.text());
                const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.sessions) ? parsed.sessions : null);
                if (!list) throw new Error('Invalid backup format.');
                const existingIds = new Set(chatSessions.map(s => s.id));
                let added = 0;
                let skippedImport = 0;
                const stagedSessions = [];
                for (const item of list.slice(0, 50)) {
                    if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !Array.isArray(item.messages)) { skippedImport++; continue; }
                    const safeId = item.id.trim().slice(0, 80);
                    if (!safeId || safeId === '__proto__' || safeId === 'constructor' || safeId === 'prototype' || existingIds.has(safeId)) { skippedImport++; continue; }
                    const cleanMsgs = item.messages.slice(-100)
                        .filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string')
                        .map(m => ({ role: m.role, text: m.text.slice(0, 16000) }));
                    if (!cleanMsgs.length) { skippedImport++; continue; }
                    stagedSessions.push({
                        id: safeId,
                        title: typeof item.title === 'string' && item.title.trim() ? item.title.trim().slice(0, 48) : 'Imported chat',
                        updatedAt: Number.isFinite(item.updatedAt) ? item.updatedAt : Date.now(),
                        pinned: Boolean(item.pinned),
                        archived: Boolean(item.archived),
                        messages: cleanMsgs
                    });
                    existingIds.add(safeId);
                    added++;
                }
                // Apply only after the whole file validated (no partial
                // import), restore tombstoned ids explicitly, sync cloud.
                if (stagedSessions.length) {
                    const tomb = readTombstones(historyUserId);
                    stagedSessions.forEach(sess => delete tomb.ids[sess.id]);
                    writeTombstones(historyUserId, tomb);
                    chatSessions.push(...stagedSessions);
                }
                chatSessions.sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
                saveChatSessions();
                stagedSessions.forEach(sess => { void syncChatSessionToServer('PUT', sess); });
                // r98: Export includes settings + memories; Import now
                // restores them too instead of silently dropping them.
                let restoredExtras = false;
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                    if (parsed.settings && typeof parsed.settings === 'object') {
                        const clean = {};
                        // S12: enum fields accept only known values; a
                        // crafted backup cannot put settings into an
                        // invalid state the UI cannot represent.
                        const ENUM_SETTINGS = {
                            language: ['auto','en','roman_urdu','urdu','hindi','es','fr','de','ar'],
                            tone: ['default','friendly','concise','detailed','technical','professional','casual'],
                            behavior: ['standard','analytical','tutor','direct','creative'],
                            codeDepth: ['full','snippets','architecture'],
                            density: ['comfortable','compact'],
                            theme: ['dark','light','system'],
                            defaultTier: ['lite','pro','max','ultra'],
                            defaultThinking: ['instant','low','medium','high','maximum'],
                            fontSize: ['sm','md','lg','xl']
                        };
                        Object.keys(DEFAULT_CHAT_SETTINGS).forEach(k => {
                            if (k in parsed.settings && typeof parsed.settings[k] === typeof DEFAULT_CHAT_SETTINGS[k]) {
                                if (ENUM_SETTINGS[k] && !ENUM_SETTINGS[k].includes(parsed.settings[k])) return;
                                clean[k] = typeof parsed.settings[k] === 'string' ? parsed.settings[k].slice(0, 1000) : parsed.settings[k];
                            }
                        });
                        chatCustomSettings = { ...chatCustomSettings, ...clean };
                        saveCustomSettings(historyUserId);
                        applyCustomSettingsToUI();
                        restoredExtras = true;
                    }
                    if (Array.isArray(parsed.memories)) {
                        const limits = getUserPlanMemoryLimits();
                        const seen = new Set(userMemories.map(m => String(m?.content || m?.text || '').toLowerCase()));
                        parsed.memories.slice(0, limits.maxMemories).forEach(m => {
                            const rawText = typeof m?.content === 'string' ? m.content : (typeof m?.text === 'string' ? m.text : '');
                            const text = rawText.trim().slice(0, limits.maxMemoryChars);
                            if (text && !seen.has(text.toLowerCase()) && userMemories.length < limits.maxMemories) {
                                userMemories.push({ id: null, content: text, enabled: m?.enabled !== false, createdAt: Number.isFinite(m.createdAt) ? m.createdAt : Date.now() });
                                seen.add(text.toLowerCase());
                                restoredExtras = true;
                            }
                        });
                        saveMemories(historyUserId);
                        renderMemoriesUI();
                    }
                }
                renderChatHistory();
                notifyChat(added > 0
                    ? `Imported ${added} conversation${added === 1 ? '' : 's'}${restoredExtras ? ' + settings/memories' : ''}${skippedImport ? ` (${skippedImport} skipped)` : ''}`
                    : (restoredExtras ? 'Settings/memories restored from backup' : 'No new conversations found in backup'));
            } catch {
                notifyChat('Could not import backup JSON file.', { isError: true });
            }
        });
        bindSafe(document.getElementById('chatClearMemoriesBtn'), 'click', () => {
            if (!userMemories.length) { notifyChat('No saved memories to clear.'); return; }
            openChatConfirmModal({
                title: 'Delete all memories?',
                message: 'This permanently deletes all saved personalization memories from this device and cloud.',
                confirmText: 'Delete Memories',
                danger: true,
                onConfirm: () => {
                    const toDelete = [...userMemories];
                    recordMemoryTombstones(historyUserId, toDelete.map(m => m?.id));
                    userMemories = [];
                    saveMemories(historyUserId);
                    toDelete.forEach(m => { if (m?.id) void syncMemoryToServer('DELETE', { id: m.id }); });
                    notifyChat('All memories cleared');
                }
            });
        });
        bindSafe(document.getElementById('chatPrivacyClearAllBtn'), 'click', () => {
            closeModal();
            clearAllConversations();
        });
        bindSafe(document.getElementById('chatAboutSupportBtn'), 'click', () => {
            closeModal();
            window.JEVEXA_OPEN_SUPPORT?.();
        });

        // S3: Cancel reverts every settings field to the snapshot taken
        // when the modal opened (live-save otherwise persists each
        // change immediately). Side-effect actions already taken
        // (memory/history deletion, import) are not undone.
        window.JEVEXA_INVALIDATE_SETTINGS_SNAPSHOT = () => {
            settingsSnapshotOnOpen = null;
            if (!modal.hidden) closeModal();
        };
        bindSafe(document.getElementById('chatCustomCancelBtn'), 'click', () => {
            if (settingsSnapshotOnOpen !== null) {
                try {
                    const parsedSnap = JSON.parse(settingsSnapshotOnOpen);
                    const snapshot = parsedSnap.settings || parsedSnap;
                    // S-02: a snapshot taken as guest/other account must
                    // never restore over the current account's settings.
                    if ((parsedSnap.ownerId || null) !== (historyUserId || null)) {
                        settingsSnapshotOnOpen = null;
                        closeModal();
                        return;
                    }
                    const langChanged = snapshot.language !== chatCustomSettings.language;
                    chatCustomSettings = { ...chatCustomSettings, ...snapshot };
                    // r132: Cancel also restores the composer reasoning
                    // level captured on open (the old handler leaked it).
                    if (typeof parsedSnap.composerThinking === 'string'
                        && thinkingOrder.includes(parsedSnap.composerThinking)) {
                        currentThinkingLevel = parsedSnap.composerThinking;
                        if (thinkingSelect) thinkingSelect.value = currentThinkingLevel;
                        updateSelectorDisplay('thinking');
                    }
                    saveCustomSettings(historyUserId);
                    applyCustomSettingsToUI();
                    if (langChanged) persistLanguageChoice(chatCustomSettings.language || 'auto');
                } catch (_) {}
                settingsSnapshotOnOpen = null;
            }
            closeModal();
        });

        bindSafe(saveBtn, 'click', () => {
            // r126: stored≠displayed language divergence healed by this
            // Done counts as a change for the honest saved toast.
            const langDiverged = storedLanguageChoice()
                !== (document.getElementById('chatLanguageSelect')?.value || 'auto');
            const saved = syncSettingsFromInputs();
            // r132: Done is when the reasoning default reaches the
            // composer (clamped to the plan ceiling). The engine
            // default is "for new chats" and applies in
            // createChatSession, never mid-chat.
            const doneThinking = canonicalThinkingPref(chatCustomSettings.defaultThinking);
            currentThinkingLevel = thinkingOrder.indexOf(doneThinking) <= thinkingOrder.indexOf(maximumThinkingLevel)
                ? doneThinking : maximumThinkingLevel;
            if (thinkingSelect) thinkingSelect.value = currentThinkingLevel;
            updateSelectorDisplay('thinking');
            const changed = langDiverged || (settingsSnapshotOnOpen !== null
                && JSON.stringify(chatCustomSettings) !== JSON.stringify(JSON.parse(settingsSnapshotOnOpen).settings || {}));
            settingsSnapshotOnOpen = null;
            if (changed) {
                if (saved) {
                    if (saveStatus) {
                        saveStatus.textContent = '✓ Saved';
                        setTimeout(() => { if (saveStatus) saveStatus.textContent = ''; }, 2000);
                    }
                    if (typeof window.showToast === 'function') {
                        window.showToast(historyUserId ? '✓ Settings saved successfully' : '✓ Settings saved on this device', { confirmation: true });
                    }
                } else {
                    // r98 (M7): persistence failed (quota/private mode) —
                    // say so instead of a false success toast. Settings
                    // still apply for this session only.
                    if (saveStatus) {
                        saveStatus.textContent = '⚠ Not saved on this device';
                        setTimeout(() => { if (saveStatus) saveStatus.textContent = ''; }, 4000);
                    }
                    if (typeof window.showToast === 'function') {
                        window.showToast('⚠ Settings could not be saved on this device. They apply for this session only.');
                    }
                }
            }
            closeModal();
        });

        const clearHistoryBtn = document.getElementById('chatSettingsClearAllBtn');
        if (clearHistoryBtn) {
            bindSafe(clearHistoryBtn, 'click', () => {
                closeModal();
                clearAllConversations();
            });
        }

        const tabs = Array.from(modal.querySelectorAll('.chat-custom-tab'));
        const panes = modal.querySelectorAll('.chat-custom-pane');
        const activateTab = (tab) => {
            const targetTab = tab.dataset.tab;
            tabs.forEach(t => {
                const active = t === tab;
                t.classList.toggle('active', active);
                t.setAttribute('aria-selected', String(active));
            });
            panes.forEach(p => {
                const match = p.id === `pane-${targetTab}`;
                p.classList.toggle('active', match);
                p.hidden = !match;
            });
            // r135: keep the selected tab visible inside the nav scroller
            // (vertical desktop rail / horizontal mobile strip) without
            // scrolling the page or dialog behind it.
            const nav = tab.parentElement;
            if (nav) {
                if (nav.scrollHeight > nav.clientHeight) {
                    if (tab.offsetTop < nav.scrollTop) nav.scrollTop = tab.offsetTop;
                    else if (tab.offsetTop + tab.offsetHeight > nav.scrollTop + nav.clientHeight) {
                        nav.scrollTop = tab.offsetTop + tab.offsetHeight - nav.clientHeight;
                    }
                }
                if (nav.scrollWidth > nav.clientWidth) {
                    if (tab.offsetLeft < nav.scrollLeft) nav.scrollLeft = tab.offsetLeft;
                    else if (tab.offsetLeft + tab.offsetWidth > nav.scrollLeft + nav.clientWidth) {
                        nav.scrollLeft = tab.offsetLeft + tab.offsetWidth - nav.clientWidth;
                    }
                }
            }
        };
        tabs.forEach((tab, idx) => {
            bindSafe(tab, 'click', () => activateTab(tab));
            tab.addEventListener('keydown', (e) => {
                let nextIdx = -1;
                if (e.key === 'ArrowDown' || e.key === 'ArrowRight') nextIdx = (idx + 1) % tabs.length;
                else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') nextIdx = (idx - 1 + tabs.length) % tabs.length;
                if (nextIdx >= 0) {
                    e.preventDefault();
                    activateTab(tabs[nextIdx]);
                    tabs[nextIdx].focus();
                }
            });
        });

        // r118: in-chat Settings search (account Settings already had
        // one). Index is built from the live panes so labels always
        // match what the user sees, in the active language.
        (function initChatSettingsSearch() {
            const input = document.getElementById('chatSettingsSearch');
            const results = document.getElementById('chatSettingsSearchResults');
            if (!input || !results) return;
            const norm = v => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
            let entries = [];
            const buildIndex = () => {
                entries = [];
                tabs.forEach(tab => {
                    const pane = document.getElementById(`pane-${tab.dataset.tab}`);
                    if (!pane) return;
                    const tabLabel = tab.textContent.trim().replace(/\s+/g, ' ');
                    entries.push({ label: tabLabel, tab, target: null, hay: norm(tabLabel) });
                    pane.querySelectorAll('label, h4, button, .chat-settings-section-head p').forEach(el => {
                        // r135: truncate at a word boundary with an ellipsis —
                        // a raw 90-char slice cut words mid-letter ("histo")
                        // and read as a dangling-dash glitch in results.
                        const rawLabel = el.textContent.trim().replace(/\s+/g, ' ');
                        const label = rawLabel.length > 90
                            ? rawLabel.slice(0, 89).replace(/\s+\S*$/, '') + '…'
                            : rawLabel;
                        if (label.length < 3) return;
                        const forId = el.getAttribute?.('for');
                        entries.push({ label, tab, target: forId ? document.getElementById(forId) : el, hay: norm(`${tabLabel} ${label}`) });
                    });
                });
            };
            let activeIdx = -1;
            let current = [];
            const closeResults = () => { results.hidden = true; input.setAttribute('aria-expanded', 'false'); activeIdx = -1; };
            const jump = (entry) => {
                if (!entry) return;
                activateTab(entry.tab);
                closeResults();
                input.value = '';
                const target = entry.target;
                if (target?.scrollIntoView) {
                    target.scrollIntoView({ block: 'center', behavior: 'smooth' });
                    target.classList?.add('chat-settings-search-hit');
                    setTimeout(() => target.classList?.remove('chat-settings-search-hit'), 1800);
                    if (typeof target.focus === 'function') target.focus({ preventScroll: true });
                } else entry.tab.focus({ preventScroll: true });
            };
            const renderResults = () => {
                const q = norm(input.value.trim());
                if (!q) { closeResults(); return; }
                if (!entries.length) buildIndex();
                const tokens = q.split(/\s+/);
                const seen = new Set();
                current = entries.filter(e => tokens.every(t => e.hay.includes(t)))
                    .filter(e => { const k = e.tab.dataset.tab + '|' + e.label; if (seen.has(k)) return false; seen.add(k); return true; })
                    .slice(0, 8);
                results.replaceChildren();
                if (!current.length) {
                    const empty = document.createElement('div');
                    empty.className = 'chat-settings-search-empty';
                    empty.textContent = 'No settings found.';
                    results.appendChild(empty);
                } else {
                    current.forEach((entry, i) => {
                        const item = document.createElement('button');
                        item.type = 'button';
                        item.className = 'chat-settings-search-item';
                        item.setAttribute('role', 'option');
                        item.id = `chatSettingsSearchItem-${i}`;
                        const main = document.createElement('span');
                        main.className = 'chat-settings-search-main';
                        main.textContent = entry.label;
                        const where = document.createElement('small');
                        where.className = 'chat-settings-search-where';
                        where.textContent = entry.tab.textContent.trim().replace(/\s+/g, ' ');
                        item.append(main, where);
                        item.addEventListener('click', () => jump(entry));
                        results.appendChild(item);
                    });
                }
                results.hidden = false;
                input.setAttribute('aria-expanded', 'true');
                activeIdx = current.length ? 0 : -1;
            };
            input.addEventListener('input', renderResults);
            input.addEventListener('focus', () => { buildIndex(); renderResults(); });
            input.addEventListener('keydown', (e) => {
                // r135: first Escape clears the query and restores the full
                // tab list (focus stays in search); Escape with an empty
                // query bubbles so the document handler closes Settings.
                if (e.key === 'Escape' && input.value) {
                    e.preventDefault(); e.stopPropagation();
                    input.value = ''; closeResults(); input.focus({ preventScroll: true });
                    return;
                }
                if (results.hidden || !current.length) return;
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault();
                    activeIdx = (activeIdx + (e.key === 'ArrowDown' ? 1 : -1) + current.length) % current.length;
                    results.querySelectorAll('.chat-settings-search-item').forEach((el, i) =>
                        el.classList.toggle('active', i === activeIdx));
                    input.setAttribute('aria-activedescendant', `chatSettingsSearchItem-${activeIdx}`);
                } else if (e.key === 'Enter') {
                    e.preventDefault();
                    jump(current[Math.max(0, activeIdx)]);
                }
            });
            document.addEventListener('pointerdown', (e) => {
                if (!results.hidden && !e.target.closest?.('.chat-settings-search-wrap')) closeResults();
            }, { passive: true });
        })();

        const addMemoryBtn = document.getElementById('chatAddMemoryBtn');
        const newMemoryInput = /** @type {HTMLInputElement | null} */ (document.getElementById('chatNewMemoryInput'));
        const submitMemoryEntry = () => {
            const limits = getUserPlanMemoryLimits();
            const text = newMemoryInput?.value.trim();
            if (!text) return;
            if (text.length > limits.maxMemoryChars) {
                // No silent truncation (S6): keep the text, say the cap.
                const msg = `Memory is ${text.length} characters — your plan allows ${limits.maxMemoryChars} per memory. Shorten it or upgrade.`;
                if (typeof window.showToast === 'function') window.showToast(msg);
                else { const st = document.getElementById('chatCustomSaveStatus'); if (st) st.textContent = msg; }
                newMemoryInput?.focus();
                return;
            }
            if (userMemories.length >= limits.maxMemories) {
                if (typeof window.JEVEXA_SHOW_UPGRADE_MODAL === 'function') {
                    window.JEVEXA_SHOW_UPGRADE_MODAL('Pro', 'expanded AI memory slots');
                } else if (typeof window.showToast === 'function') {
                    window.showToast(`Memory limit reached (${limits.maxMemories}). Upgrade plan for more slots.`);
                } else {
                    const statusText = document.getElementById('chatCustomSaveStatus');
                    if (statusText) statusText.textContent = `Memory limit reached (${limits.maxMemories}). Upgrade to store more.`;
                }
                return;
            }
            const newMem = {
                id: createRequestId(),
                content: text.slice(0, limits.maxMemoryChars),
                enabled: true,
                createdAt: Date.now()
            };
            userMemories.unshift(newMem);
            if (newMemoryInput) newMemoryInput.value = '';
            saveMemories(historyUserId);
            syncMemoryToServer('POST', { id: newMem.id, content: newMem.content });
        };
        bindSafe(addMemoryBtn, 'click', submitMemoryEntry);
        newMemoryInput?.addEventListener('keydown', e => {
            if (e.key === 'Enter') {
                e.preventDefault();
                submitMemoryEntry();
            }
        });
    }

    function getChatbotOnlineState() {
        if (window.JEVEXA_CONNECTIVITY && typeof window.JEVEXA_CONNECTIVITY.isOnline === 'function') {
            return window.JEVEXA_CONNECTIVITY.isOnline();
        }
        return typeof navigator === 'undefined' || navigator.onLine !== false;
    }

    function setChatHeaderConnLabel(statusText, onlineLabel) {
        if (!statusText) return;
        const onlineNow = getChatbotOnlineState();
        statusText.dataset.connState = onlineNow ? 'online' : 'offline';
        statusText.textContent = onlineNow ? onlineLabel : 'Offline';
    }

    async function initializeChatSession(explicitSession = null) {
        try {
            const session = await getSession();
            const resolvedSession = session || (explicitSession?.user?.id ? explicitSession : null);
            const statusText = document.getElementById('chatbotStatusText') || document.querySelector('.chatbot-info .status');
            if (!resolvedSession?.user?.id) {
                setChatHeaderConnLabel(statusText, 'AI chat • Guest preview · Sign in free for full access');
                lockChatTiers();
                updateChatWelcome(null);
                return;
            }
            setChatHeaderConnLabel(statusText, 'AI chat • Online');
            loadConversation(resolvedSession.user.id);
            updateChatWelcome(resolvedSession.user);
            if (resolvedSession.access_token) {
                await refreshTierAccess(resolvedSession);
                void reconcilePendingRequest(resolvedSession);
                void fetchRemoteChatSessions(resolvedSession.user.id);
            }
            try {
                // Phase-3 QA: chat_settings (account-synced, updated by
                // Account Settings too) is the source of truth; the
                // legacy mirror keys are fallback only, never override.
                const savedTheme = localStorage.getItem(`jevexa_${resolvedSession.user.id}_chat_theme`);
                const theme = ['dark', 'light', 'system'].includes(chatCustomSettings.theme)
                    ? chatCustomSettings.theme
                    : (['dark', 'light', 'system'].includes(savedTheme) ? savedTheme : 'dark');
                chatCustomSettings.theme = theme;
                setSelectorValue('theme', theme);
                const modalThemeEl = document.getElementById('chatModalThemeSelect');
                if (modalThemeEl) modalThemeEl.value = theme;
                document.getElementById('chatbotWindow')?.setAttribute('data-chat-theme', theme);
                const reducedMotionEl = document.getElementById('chatModalReducedMotion');
                if (reducedMotionEl) {
                    reducedMotionEl.checked = Boolean(chatCustomSettings.reducedMotion);
                    document.documentElement.classList.toggle(
                        'jevexa-reduce-motion',
                        reducedMotionEl.checked
                    );
                }
            } catch (error) {
                console.warn('Could not restore chat settings:', error);
            }
        } catch (error) {
            console.warn('Chat session init:', error?.message || error);
        }
    }

    function formatFileSize(bytes) {
        if (!bytes || bytes < 1024) return `${bytes || 0} B`;
        if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
        return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    }

    function getFileIcon(type, name) {
        const ext = (name || '').split('.').pop().toLowerCase();
        if ((type && type.startsWith('image/')) || ['jpg', 'jpeg', 'png', 'webp', 'gif'].includes(ext)) {
            return 'fa-image';
        }
        if (type === 'application/pdf' || ext === 'pdf') {
            return 'fa-file-pdf';
        }
        if ((type && type.includes('zip')) || ext === 'zip') {
            return 'fa-file-zipper';
        }
        if ((type && type.includes('spreadsheet')) || ext === 'xlsx') {
            return 'fa-file-excel';
        }
        if (type === 'text/csv' || type === 'text/tab-separated-values' || ['csv', 'tsv'].includes(ext)) {
            return 'fa-file-csv';
        }
        if (['js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'py', 'html', 'htm', 'css', 'sql', 'json', 'xml', 'yaml', 'yml'].includes(ext)) {
            return 'fa-file-code';
        }
        if (['txt', 'md', 'markdown', 'log'].includes(ext) || (type && type.startsWith('text/'))) {
            return 'fa-file-lines';
        }
        return 'fa-file';
    }

    function renderAttachments() {
        if (!attachmentList) return;
        attachmentList.replaceChildren();
        pendingAttachments.forEach((attachment, index) => {
            const isImg = typeof attachment.type === 'string' && attachment.type.startsWith('image/') && isValidGeneratedImageDataUrl(attachment.data);
            const chip = document.createElement('span');
            chip.className = isImg ? 'chat-attachment-chip is-image' : 'chat-attachment-chip';
            if (isImg) {
                const thumb = document.createElement('img');
                thumb.className = 'chat-attachment-chip-thumb';
                thumb.src = attachment.data;
                thumb.alt = String(attachment.name || 'Attached image').slice(0, 80);
                thumb.decoding = 'async';
                chip.appendChild(thumb);
            } else {
                const icon = document.createElement('i');
                icon.className = `fas ${getFileIcon(attachment.type, attachment.name)}`;
                chip.appendChild(icon);
            }
            const label = document.createElement('span');
            label.className = 'chip-name';
            label.textContent = attachment.name;
            const size = document.createElement('span');
            size.className = 'chip-size';
            size.textContent = `(${formatFileSize(attachment.size || 0)})`;
            const remove = document.createElement('button');
            remove.type = 'button';
            remove.setAttribute('aria-label', `Remove ${attachment.name}`);
            remove.textContent = '×';
            bindSafe(remove, 'click', () => {
                pendingAttachments.splice(index, 1);
                renderAttachments();
            });
            chip.append(label, size, remove);
            attachmentList.appendChild(chip);
        });
        attachmentList.hidden = pendingAttachments.length === 0;
        updateSendButtonState();
        updateComposerCreditEstimate();
    }

    const PLAN_UPLOAD_CONFIG = {
        free: { name: 'Free', isPaid: false, maxFiles: 5, maxFileSize: 5 * 1024 * 1024, maxBatchSize: 25 * 1024 * 1024 },
        lite: { name: 'Lite', isPaid: true, maxFiles: 5, maxFileSize: 10 * 1024 * 1024, maxBatchSize: 50 * 1024 * 1024 },
        starter: { name: 'Lite', isPaid: true, maxFiles: 5, maxFileSize: 10 * 1024 * 1024, maxBatchSize: 50 * 1024 * 1024 },
        pro: { name: 'Pro', isPaid: true, maxFiles: 8, maxFileSize: 25 * 1024 * 1024, maxBatchSize: 200 * 1024 * 1024 },
        max: { name: 'Max', isPaid: true, maxFiles: 12, maxFileSize: 50 * 1024 * 1024, maxBatchSize: 600 * 1024 * 1024 },
        business: { name: 'Max', isPaid: true, maxFiles: 12, maxFileSize: 50 * 1024 * 1024, maxBatchSize: 600 * 1024 * 1024 },
        ultra: { name: 'Ultra', isPaid: true, maxFiles: 20, maxFileSize: 100 * 1024 * 1024, maxBatchSize: 2000 * 1024 * 1024 }
    };

    // Storage-backed transport (P2-04): images/PDFs above the inline-safe
    // threshold upload raw via POST /api/files/chat and travel as stored
    // references; small files keep the existing inline base64 path. ZIP and
    // other inline types remain bounded by the ~24MiB JSON transport cap.
    const INLINE_SAFE_BYTES = 8 * 1024 * 1024;
    const PDF_PROCESSING_LIMIT_BYTES = 50 * 1024 * 1024;
    function needsStoredUpload(att) {
        return Boolean(att)
            && (att.type === 'application/pdf' || String(att.type || '').startsWith('image/'))
            && Number(att.size) > INLINE_SAFE_BYTES;
    }

    async function uploadStoredChatAttachment(session, att, requestId, { batchCount = 1, batchBytes = 0, signal = null } = {}) {
        let body = att.file || null;
        if (!body && typeof att.data === 'string' && att.data.includes(',')) {
            const base64 = att.data.slice(att.data.indexOf(',') + 1);
            const binary = atob(base64);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
            body = bytes;
        }
        if (!body) throw new Error(`Could not read ${att.name || 'the attached file'} for upload.`);
        const response = await fetch('/api/files/chat', {
            method: 'POST',
            signal: signal || undefined,
            headers: {
                'Content-Type': att.type,
                'Authorization': `Bearer ${session.access_token}`,
                'X-File-Name': encodeURIComponent(att.name || 'upload'),
                'X-Request-Id': requestId,
                'X-File-Size': String(att.size || 0),
                'X-Batch-Count': String(batchCount),
                'X-Batch-Bytes': String(batchBytes || att.size || 0)
            },
            body
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || !payload?.stored?.objectKey) {
            const error = new Error(publicChatNotice(payload.error) || 'Could not upload the attached file. Please try again.');
            error.status = response.status;
            error.payload = payload;
            throw error;
        }
        return payload.stored;
    }

    async function cleanupStoredChatUploads(session, refs) {
        // Best-effort orphan cleanup after a failed upload batch/chat send.
        for (const ref of refs || []) {
            if (!ref?.fileId || !session?.access_token) continue;
            try {
                await fetch(`/api/files/${encodeURIComponent(ref.fileId)}`, {
                    method: 'DELETE',
                    headers: { 'Authorization': `Bearer ${session.access_token}` }
                });
            } catch (_) { /* cleanup is best-effort */ }
        }
    }

    function isPaidPlanActive() {
        if (planLookupUnknown()) return true; // server attachment gate decides
        const plan = (currentUserPlan || 'free').toLowerCase();
        return plan !== 'free' && plan !== '' && plan !== 'starter_free';
    }

    function getCurrentPlanConfig() {
        if (planLookupUnknown()) return PLAN_UPLOAD_CONFIG.pro;
        const plan = (currentUserPlan || 'free').toLowerCase();
        return PLAN_UPLOAD_CONFIG[plan] || PLAN_UPLOAD_CONFIG.free;
    }

    // r132: guests cannot send attachments (paid-feature gate at send),
    // so never accept files they cannot use — honest sign-in notice at
    // attach time instead of a blocked send later.
    function guestAttachmentBlocked() {
        if (activeAuthUserId || getPersistedUserId()) return false;
        const msg = 'Sign in or create a free account for 100 credits to attach files to your message.';
        setStatus(msg, true);
        if (typeof window.showToast === 'function') window.showToast(msg);
        return true;
    }
    // r150 (CB-M3): attachment intake is serialized through one queue.
    // Overlapping paste+drop can no longer both pass a stale cap check,
    // and a send during a read waits for the queue (see handleSend).
    let attachmentIntakeQueue = Promise.resolve();
    let attachmentIntakePending = 0;
    function addAttachments(files) {
        const list = Array.from(files || []);
        if (!list.length) return Promise.resolve();
        attachmentIntakePending += 1;
        const run = attachmentIntakeQueue.then(async () => {
            try {
                await addAttachmentsInner(list);
            } catch (error) {
                // Errors are surfaced, never silent (drop/paste callers
                // previously had no catch at all).
                console.error('Could not read chat attachment:', error);
                setStatus(chatT('Could not read the selected attachment. Please try again.'), true);
                window.showToast?.(chatT('Could not read the selected attachment. Please try again.'));
            } finally {
                attachmentIntakePending -= 1;
            }
        });
        attachmentIntakeQueue = run.catch(() => {});
        return run;
    }
    async function addAttachmentsInner(files) {
        if (files?.length && guestAttachmentBlocked()) return;
        const isPaid = isPaidPlanActive();
        const planConfig = getCurrentPlanConfig();
        const maxFiles = isPaid ? planConfig.maxFiles : 5; // Free plan allows up to 5 images

        if (pendingAttachments.length + files.length > maxFiles) {
            setStatus(isPaid
                ? `Your ${planConfig.name} plan allows up to ${maxFiles} files per message.`
                : 'Free plan allows up to 5 images per message. Upgrade to attach more.');
            return;
        }
        const prepared = [];
        const skippedFiles = []; // Final-master B4: per-file results, valid files are kept
        let runningBatchBytes = pendingAttachments.reduce((sum, item) => sum + (item.size || 0), 0);
        let runningInlineBytes = pendingAttachments
            .filter(item => !needsStoredUpload(item))
            .reduce((sum, item) => sum + (item.size || 0), 0);
        const maxTransportRawBytes = 24 * 1024 * 1024;
        const imageTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
        const paidFileTypes = [
            'application/pdf', 'application/zip', 'application/x-zip-compressed',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            'text/plain', 'text/markdown', 'text/csv', 'text/tab-separated-values',
            'application/json', 'text/json', 'application/xml', 'text/xml',
            'application/x-yaml', 'text/yaml', 'text/javascript', 'application/javascript',
            'text/html', 'text/css', 'text/x-python', 'application/sql', 'text/sql'
        ];
        const paidTextExts = ['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'xml', 'yaml', 'yml', 'log', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'py', 'html', 'htm', 'css', 'sql'];
        const extensionTypes = {
            jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
            pdf: 'application/pdf', zip: 'application/zip',
            xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            txt: 'text/plain', md: 'text/markdown', markdown: 'text/markdown', log: 'text/plain',
            csv: 'text/csv', tsv: 'text/tab-separated-values', json: 'application/json',
            xml: 'application/xml', yaml: 'text/yaml', yml: 'text/yaml',
            js: 'text/javascript', mjs: 'text/javascript', cjs: 'text/javascript',
            ts: 'text/plain', tsx: 'text/plain', jsx: 'text/plain',
            py: 'text/x-python', html: 'text/html', htm: 'text/html', css: 'text/css', sql: 'application/sql'
        };

        for (const file of files) {
            if (!file.size) {
                setStatus(`${file.name || 'Selected file'} is empty (0 bytes) and was skipped.`);
                continue;
            }
            const extension = (file.name || '').split('.').pop().toLowerCase();
            const type = (file.type || extensionTypes[extension] || '').toLowerCase();
            const isImage = imageTypes.includes(type) || ['jpg', 'jpeg', 'png', 'webp', 'gif'].includes(extension);

            // Free Plan: Images only (max 5, max 5 MB each). Block PDFs, ZIPs, and other doc types with upgrade modal.
            if (!isPaid) {
                if (!isImage) {
                    setStatus('PDF and ZIP uploads require a Paid plan. Upgrade to unlock document, spreadsheet, and archive files.', true);
                    if (typeof window.JEVEXA_SHOW_UPGRADE_MODAL === 'function') {
                        window.JEVEXA_SHOW_UPGRADE_MODAL('Lite', 'PDF, XLSX, CSV & file uploads', attachButton);
                    }
                    notifyChat('Upgrade to a Paid plan (Lite, Pro, Max, or Ultra) to upload documents and spreadsheets.');
                    skippedFiles.push(file.name || 'file');
                    continue;
                }
                if (file.size > 5 * 1024 * 1024) {
                    setStatus(`${file.name} is too large. Free plan images must be under 5 MB.`);
                    skippedFiles.push(file.name || 'file');
                    continue;
                }
            } else {
                // Paid Plans: Images + PDF + ZIP + XLSX + text/CSV/JSON/code files with progressive tier limits
                const isPaidFileType = isImage || paidFileTypes.includes(type) || ['pdf', 'zip', 'xlsx', ...paidTextExts].includes(extension);
                if (!isPaidFileType) {
                    setStatus('Supported files are JPEG, PNG, WebP, GIF, PDF, ZIP, XLSX, CSV, TSV, TXT, MD, JSON, YAML, XML, and code files.');
                    skippedFiles.push(file.name || 'file');
                    continue;
                }
                if (paidTextExts.includes(extension) && file.size > 2 * 1024 * 1024) {
                    setStatus(`${file.name} is too large. Text and CSV documents must be under 2 MB.`);
                    skippedFiles.push(file.name || 'file');
                    continue;
                }
                if (extension === 'xlsx' && file.size > 15 * 1024 * 1024) {
                    setStatus(`${file.name} is too large. Spreadsheets (.xlsx) must be under 15 MB.`);
                    skippedFiles.push(file.name || 'file');
                    continue;
                }
                if (file.size > planConfig.maxFileSize) {
                    const mbLimit = Math.round(planConfig.maxFileSize / (1024 * 1024));
                    setStatus(`${file.name} (${formatFileSize(file.size)}) exceeds your ${planConfig.name} plan limit of ${mbLimit} MB per file.`);
                    skippedFiles.push(file.name || 'file');
                    continue;
                }
            }
            const normalizedTypeEarly = (type === 'application/x-zip-compressed' || extension === 'zip')
                ? 'application/zip'
                : (extensionTypes[extension] || type || 'application/octet-stream');
            if (normalizedTypeEarly === 'application/pdf' && file.size > PDF_PROCESSING_LIMIT_BYTES) {
                setStatus(`${file.name} is too large. PDF processing is currently limited to 50 MB per document.`);
                skippedFiles.push(file.name || 'file');
                continue;
            }
            const storedUpload = needsStoredUpload({ type: normalizedTypeEarly, size: file.size });
            if (runningBatchBytes + file.size > planConfig.maxBatchSize) {
                const batchMb = Math.round(planConfig.maxBatchSize / (1024 * 1024));
                setStatus(`Total attachment size exceeds your ${planConfig.name} plan batch limit of ${batchMb} MB per message. Remove a file or split into multiple messages.`);
                skippedFiles.push(file.name || 'file');
                continue;
            }
            if (!storedUpload && runningInlineBytes + file.size > maxTransportRawBytes) {
                const batchMb = Math.round(maxTransportRawBytes / (1024 * 1024));
                setStatus(`Total inline chat attachment size exceeds the ${batchMb} MB transport limit (~32 MiB JSON/Base64 payload). ZIP and other inline files stay on this path; compress, remove a file, or split into multiple messages.`);
                skippedFiles.push(file.name || 'file');
                continue;
            }
            runningBatchBytes += file.size;
            if (!storedUpload) runningInlineBytes += file.size;

            if (isImage || (isPaid && (paidFileTypes.includes(type) || ['pdf', 'zip', 'xlsx', ...paidTextExts].includes(extension)))) {
                const normalizedType = (type === 'application/x-zip-compressed' || extension === 'zip')
                    ? 'application/zip'
                    : (extensionTypes[extension] || type || 'application/octet-stream');
                // r150 (CB-M3): one unreadable file skips only itself;
                // the rest of the batch is kept and the skip is named.
                let fileData = '';
                if (!needsStoredUpload({ type: normalizedType, size: file.size })) {
                    try {
                        fileData = await new Promise((resolve, reject) => {
                            const reader = new FileReader();
                            reader.onload = () => {
                                const result = String(reader.result || '');
                                const base64 = result.slice(result.indexOf(',') + 1);
                                resolve(`data:${normalizedType};base64,${base64}`);
                            };
                            reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
                            reader.onabort = () => reject(new Error(`Could not read ${file.name}.`));
                            reader.readAsDataURL(file);
                        });
                    } catch (_) {
                        skippedFiles.push(file.name || 'file');
                        continue;
                    }
                }
                prepared.push({
                    name: file.name,
                    size: file.size,
                    type: normalizedType,
                    // Large image/PDF: keep the File for raw storage-backed
                    // upload at send time instead of a huge base64 string.
                    ...(needsStoredUpload({ type: normalizedType, size: file.size }) ? { file } : {}),
                    data: fileData
                });
            }
        }
        // r150 (CB-M3): recheck the file cap against the LIVE pending
        // list at push time; excess files are named as skipped.
        const allowance = attachmentPushAllowance(pendingAttachments.length, prepared.length, maxFiles);
        if (allowance < prepared.length) {
            skippedFiles.push(...prepared.slice(allowance).map(item => item.name || 'file'));
            prepared.length = allowance;
        }
        pendingAttachments.push(...prepared);
        renderAttachments();
        if (skippedFiles.length && prepared.length) {
            setStatus(chatT('{count} attachment(s) ready. Skipped: {files}.', { count: prepared.length, files: skippedFiles.join(', ') }));
        } else if (skippedFiles.length) {
            setStatus(chatT('Could not attach: {files}.', { files: skippedFiles.join(', ') }), true);
        } else if (pendingAttachments.length) {
            setStatus(chatT('{count} attachment(s) ready.', { count: pendingAttachments.length }));
        }
    }

    function syncHeaderCredits() {
        const badge = document.getElementById('chatWorkspaceCredits');
        if (!badge) return;
        let signedIn = false;
        try { signedIn = Boolean(activeAuthUserId); } catch (_) { signedIn = false; }
        // Guest: no fake balance — guest tries are shown in the sign-in row.
        badge.hidden = !signedIn;
        if (!signedIn) return;
        const bal = getCachedRemainingCredits();
        const val = badge.querySelector('.workspace-credits-val');
        if (Number.isFinite(bal)) {
            const display = window.JEVEXA_FORMAT_CREDITS ? window.JEVEXA_FORMAT_CREDITS(bal) : String(Math.round(bal));
            if (val) val.textContent = display;
            badge.setAttribute('aria-label', display + ' credits remaining');
            badge.title = display + ' credits remaining';
        }
    }
    function setStatus(message, showUpgrade = false) {
        if (!status) return;
        status.textContent = message;
        if (upgradeLink) upgradeLink.hidden = !showUpgrade;
        syncHeaderCredits();
        updateComposerCreditEstimate();
    }

    async function refreshDisplayedCredits() {
        try {
            await window.JEVEXA_SETTINGS?.refreshCredits?.();
            window.JEVEXA_SYNC_WORKSPACE_CREDITS?.();
        } catch (error) {
            console.error('Credit balance refresh failed:', error);
        }
    }

    let userScrolledUpDuringStream = false;

    function isScrolledNearBottom(threshold = 120) {
        if (!messages) return true;
        return (messages.scrollHeight - messages.scrollTop - messages.clientHeight) <= threshold;
    }

    function updateScrollBottomButton() {
        const scrollBottomBtn = document.getElementById('chatScrollBottom');
        if (!messages || !scrollBottomBtn) return;
        const distance = messages.scrollHeight - messages.scrollTop - messages.clientHeight;
        if (distance > 140) {
            scrollBottomBtn.hidden = false;
            scrollBottomBtn.classList.add('visible');
        } else {
            scrollBottomBtn.hidden = true;
            scrollBottomBtn.classList.remove('visible');
        }
    }

    // r172: in short-height landscape the messages viewport is only
    // ~216px tall (844x390), so scrolling a short first exchange to the
    // very bottom pushed the user's bubble under the opaque header /
    // Sign-in pill (bubble y6, pill y12-48) and hid it. Anchor the
    // latest user bubble just below the header controls instead, as
    // long as the exchange is short enough that the reply stays
    // substantially visible; a long reply still follows the bottom so
    // its end is never hidden. Explicit scroll-to-bottom button and
    // manual scrolling are untouched.
    function chatAutoScrollTarget() {
        const bottom = Math.max(0, messages.scrollHeight - messages.clientHeight);
        if (!window.matchMedia?.('(orientation: landscape) and (max-height: 500px)').matches) {
            return { target: bottom, anchor: null };
        }
        const bubbles = messages.querySelectorAll('.message.user .msg-content');
        const bubble = bubbles[bubbles.length - 1];
        if (!bubble) return { target: bottom, anchor: null };
        const messagesRect = messages.getBoundingClientRect();
        const bubbleRect = bubble.getBoundingClientRect();
        const bubbleTop = bubbleRect.top - messagesRect.top + messages.scrollTop;
        let safeTop = messagesRect.top;
        for (const selector of ['#chatSignInButton', '.chat-new-top-btn', '.chat-model-top-btn']) {
            const control = document.querySelector(`#chatbotWindow ${selector}`);
            if (!control) continue;
            const rect = control.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0) safeTop = Math.max(safeTop, rect.bottom);
        }
        const anchor = Math.min(bottom, Math.max(0,
            bubbleTop - (safeTop + 8 - messagesRect.top)));
        const bots = messages.querySelectorAll('.message.bot:not([data-chat-welcome])');
        const bot = bots[bots.length - 1];
        if (bot) {
            const exchangeBottom = bot.getBoundingClientRect().bottom
                - messagesRect.top + messages.scrollTop;
            if (exchangeBottom - bubbleTop > Math.max(messages.clientHeight, 180) + 140) {
                return { target: bottom, anchor };
            }
        }
        return { target: anchor, anchor };
    }

    function scrollChatToBottom(force = false) {
        if (!messages) return;
        const { target, anchor } = chatAutoScrollTarget();
        if (force) {
            userScrolledUpDuringStream = false;
            messages.scrollTo({
                top: target,
                behavior: 'auto'
            });
            updateScrollBottomButton();
            return;
        }
        // Follow when already near the bottom, or still parked at the
        // r172 anchor while a reply grows past it into a long reply
        // (then target is the bottom). A manual scroll-up moves away
        // from both, so reading position is never hijacked.
        const parkedAtAnchor = anchor !== null
            && Math.abs(messages.scrollTop - anchor) <= 2;
        if (!userScrolledUpDuringStream && (isScrolledNearBottom(140) || parkedAtAnchor)) {
            messages.scrollTop = target;
            updateScrollBottomButton();
        }
    }

    function escapeMarkdownHtml(str) {
        return String(str).replace(/[&<>"']/g, character => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        })[character]);
    }

    function applyInlineMarkdown(escapedText, phNonce = '') {
        if (!escapedText) return '';
        const inlineCodes = [];
        let out = escapedText.replace(/`([^`\n]+)`/g, (_m, code) => {
            const idx = inlineCodes.length;
            inlineCodes.push(`<code>${code}</code>`);
            return `@@JEVEXA_INLINE_CODE_${phNonce}_${idx}@@`;
        });
        out = out
            .replace(/~~([^~\n]+)~~/g, '<del>$1</del>')
            .replace(/\*\*\*([^*\n]+)\*\*\*/g, '<strong><em>$1</em></strong>')
            .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
            .replace(/\*([^*\n]+)\*/g, '<em>$1</em>')
            // C10: __bold__ / _italic_ with word boundaries so snake_case
            // identifiers (e.g. user_id_value) are never mangled.
            .replace(/(^|[^\w])__([^_\n]+)__(?![\w])/g, '$1<strong>$2</strong>')
            .replace(/(^|[^\w])_([^_\n]+)_(?![\w])/g, '$1<em>$2</em>')
            .replace(/(^|\s)\*{3,}(?=\s|$)/g, '$1')
            .replace(/!\[([^\]]*)\]\((https?:\/\/[^\s<>"')]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">Image: $1</a>')
            .replace(/\[([^\]]+)\]\((#[a-zA-Z0-9_-]+)\)/g, '<a href="$2">$1</a>')
            .replace(/\[([^\]]+)\]\((https?:\/\/[^\s<>"')]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
            // C10: bare http(s) autolinks. Input is already HTML-escaped;
            // lookbehind excludes URLs already inside href="..." or tag
            // text, trailing sentence punctuation stays outside the link.
            .replace(/(?<![\w"'=/>])(https?:\/\/[^\s<>"')]+[^\s<>"').,;:!?])/g, (match) => {
                // Escaped quotes (&quot; / &#39;) terminate the URL — they
                // were quote characters in the source text, not URL data.
                const cut = match.search(/&quot|&#39/);
                const url = cut === -1 ? match : match.slice(0, cut);
                const rest = cut === -1 ? '' : match.slice(cut);
                if (!/^https?:\/\/[^\s/]+\.[^\s/]+/.test(url)) return match;
                return `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>${rest}`;
            });
        return out.replace(new RegExp(`@@JEVEXA_INLINE_CODE_${phNonce}_(\\d+)@@`, 'g'), (_m, idx) => inlineCodes[Number(idx)] || '');
    }

    function splitTableRow(line) {
        // Final-master C3: honor escaped pipes (\|) and pipes inside
        // inline code spans instead of splitting cells on them.
        const trimmed = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '');
        const cells = [];
        let current = '';
        let inCode = false;
        for (let i = 0; i < trimmed.length; i++) {
            const ch = trimmed[i];
            if (ch === '\\' && trimmed[i + 1] === '|') { current += '|'; i++; continue; }
            if (ch === '`') inCode = !inCode;
            if (ch === '|' && !inCode) { cells.push(current.trim()); current = ''; continue; }
            current += ch;
        }
        cells.push(current.trim());
        return cells;
    }

    function isTableSeparatorLine(line) {
        const trimmed = line.trim();
        if (!trimmed.includes('|') && !trimmed.includes('-')) return false;
        const cells = splitTableRow(trimmed);
        return cells.length >= 1 && cells.every(c => /^:?-{3,}:?$/.test(c));
    }

    function getTableAlignments(sepLine) {
        return splitTableRow(sepLine).map(cell => {
            if (cell.startsWith(':') && cell.endsWith(':')) return 'center';
            if (cell.endsWith(':')) return 'right';
            return 'left';
        });
    }

    function highlightCodeTokens(escapedCode, lang) {
        const cleanLang = String(lang || '').toLowerCase();
        if (!escapedCode || !cleanLang || cleanLang === 'text' || cleanLang === 'txt' || cleanLang === 'plain' || cleanLang === 'plaintext') {
            return escapedCode;
        }
        const tokenPlaceholders = [];
        const saveToken = (cls, text) => {
            const idx = tokenPlaceholders.length;
            tokenPlaceholders.push(`<span class="${cls}">${text}</span>`);
            return `@@JEV_TOK_${idx}@@`;
        };
        let out = escapedCode
            // Strings (HTML-escaped quotes are &quot; or &#39; or backticks)
            .replace(/(&quot;(?:\\.|(?!&quot;)[^\\\n])*?&quot;|&#39;(?:\\.|(?!&#39;)[^\\\n])*?&#39;|`[^`\n]*?`)/g, m => saveToken('tok-str', m))
            // Line comments (// or # or --)
            .replace(/(\/\/[^\n]*|(?<=^|\s)#[^\n]*|--[^\n]*)/gm, m => saveToken('tok-com', m));
        // Keywords
        out = out.replace(/\b(const|let|var|function|async|await|return|if|else|for|while|switch|case|break|continue|import|export|from|default|class|extends|new|try|catch|finally|throw|typeof|instanceof|def|elif|with|as|pass|yield|lambda|SELECT|FROM|WHERE|INSERT|INTO|VALUES|UPDATE|SET|DELETE|CREATE|TABLE|ALTER|JOIN|ON|GROUP|BY|ORDER|LIMIT|AND|OR|NOT|NULL|TRUE|FALSE|true|false|null|undefined|None|True|False)\b/g, '<span class="tok-kw">$1</span>');
        // Numbers
        out = out.replace(/\b(\d+(?:\.\d+)?)\b/g, '<span class="tok-num">$1</span>');
        return out.replace(/@@JEV_TOK_(\d+)@@/g, (_m, idx) => tokenPlaceholders[Number(idx)] || '');
    }

    function readBraceGroup(str, startIdx) {
        if (str[startIdx] !== '{') return null;
        let depth = 0;
        for (let i = startIdx; i < str.length; i++) {
            if (str[i] === '{') depth++;
            else if (str[i] === '}') {
                depth--;
                if (depth === 0) {
                    return { content: str.slice(startIdx + 1, i), endIdx: i + 1 };
                }
            }
        }
        return null;
    }

    function transformMathCommands(str, greek) {
        let out = '';
        for (let i = 0; i < str.length; ) {
            if (str.startsWith('\\frac{', i)) {
                const num = readBraceGroup(str, i + 5);
                if (num && str[num.endIdx] === '{') {
                    const den = readBraceGroup(str, num.endIdx);
                    if (den) {
                        out += `<span class="chat-math-frac"><span class="chat-math-num">${transformMathCommands(num.content, greek)}</span><span class="chat-math-den">${transformMathCommands(den.content, greek)}</span></span>`;
                        i = den.endIdx;
                        continue;
                    }
                }
            } else if (str.startsWith('\\sqrt{', i)) {
                const rad = readBraceGroup(str, i + 5);
                if (rad) {
                    out += `<span class="chat-math-sqrt">√<span class="chat-math-rad">${transformMathCommands(rad.content, greek)}</span></span>`;
                    i = rad.endIdx;
                    continue;
                }
            } else if (str.startsWith('\\text{', i)) {
                const txt = readBraceGroup(str, i + 5);
                if (txt) {
                    out += `<span class="chat-math-text">${txt.content}</span>`;
                    i = txt.endIdx;
                    continue;
                }
            }
            out += str[i];
            i++;
        }
        return out;
    }

    function renderSafeMath(escapedExpr, display = false) {
        let m = String(escapedExpr || '').trim();
        if (!m) return '';
        const greek = {
            alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε',
            zeta: 'ζ', eta: 'η', theta: 'θ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ',
            pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', phi: 'φ', varphi: 'φ', chi: 'χ',
            psi: 'ψ', omega: 'ω', Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ',
            Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
            infty: '∞', sum: '∑', prod: '∏', int: '∫', partial: '∂', nabla: '∇',
            pm: '±', mp: '∓', times: '×', div: '÷', cdot: '·', le: '≤', leq: '≤',
            ge: '≥', geq: '≥', ne: '≠', neq: '≠', approx: '≈', equiv: '≡',
            to: '→', rightarrow: '→', leftarrow: '←', Rightarrow: '⇒', iff: '⇔',
            forall: '∀', exists: '∃', in: '∈', notin: '∉', subset: '⊂', subseteq: '⊆',
            cup: '∪', cap: '∩', therefore: '∴', because: '∵', ldots: '…', cdots: '⋯',
            deg: '°', angle: '∠', perp: '⊥', parallel: '∥'
        };
        m = transformMathCommands(m, greek);
        m = m.replace(/\\([a-zA-Z]+)/g, (_full, name) => greek[name] || name);
        m = m.replace(/\^\{([^{}]+)\}/g, '<sup>$1</sup>').replace(/\^([a-zA-Z0-9+-])/g, '<sup>$1</sup>');
        m = m.replace(/_\{([^{}]+)\}/g, '<sub>$1</sub>').replace(/_([a-zA-Z0-9+-])/g, '<sub>$1</sub>');
        m = m.replace(/[{}]/g, '');
        return display
            ? `<div class="chat-math-display" role="math">${m}</div>`
            : `<span class="chat-math-inline" role="math">${m}</span>`;
    }

    function renderMarkdown(text, { streaming = false } = {}) {
        if (!text) return '';
        let sourceText = String(text);
        if (typeof chatCustomSettings !== 'undefined' && chatCustomSettings?.markdownEnabled === false) {
            return `<p class="chat-plain-text">${escapeMarkdownHtml(sourceText).replace(/\r?\n/g, '<br>')}</p>`;
        }
        const codeBlocks = [];
        const mathBlocks = [];
        // Per-render nonce (C5): literal "@@JEVEXA_CODE_BLOCK_0@@" typed by
        // a user/model can never collide with a real placeholder.
        const phNonce = Math.random().toString(36).slice(2, 10);

        // 1. Extract closed fenced code blocks first so inner formatting isn't mangled
        let placeholderText = sourceText.replace(/```([a-zA-Z0-9_+-]*)\r?\n([\s\S]*?)```/g, (_match, lang, code) => {
            const index = codeBlocks.length;
            codeBlocks.push({ lang: lang ? lang.trim() : 'text', code, unclosed: false });
            return `\n@@JEVEXA_CODE_BLOCK_${phNonce}_${index}@@\n`;
        });

        // Support trailing unclosed code fence smoothly during live SSE streaming
        if (streaming) {
            placeholderText = placeholderText.replace(/```([a-zA-Z0-9_+-]*)\r?\n([\s\S]*)$/, (_match, lang, code) => {
                const index = codeBlocks.length;
                codeBlocks.push({ lang: lang ? lang.trim() : 'text', code, unclosed: true });
                return `\n@@JEVEXA_CODE_BLOCK_${phNonce}_${index}@@\n`;
            });
        }

        // Extract display & inline math outside code blocks when enabled
        if (typeof chatCustomSettings === 'undefined' || chatCustomSettings?.mathEnabled !== false) {
            placeholderText = placeholderText.replace(/\$\$([\s\S]+?)\$\$/g, (_m, expr) => {
                const idx = mathBlocks.length;
                mathBlocks.push({ display: true, expr });
                return `\n@@JEVEXA_MATH_${phNonce}_${idx}@@\n`;
            });
            placeholderText = placeholderText.replace(/\\\[([\s\S]+?)\\\]/g, (_m, expr) => {
                const idx = mathBlocks.length;
                mathBlocks.push({ display: true, expr });
                return `\n@@JEVEXA_MATH_${phNonce}_${idx}@@\n`;
            });
            placeholderText = placeholderText.replace(/\\\(([^\\\n]+?)\\\)/g, (_m, expr) => {
                const idx = mathBlocks.length;
                mathBlocks.push({ display: false, expr });
                return `@@JEVEXA_MATH_${phNonce}_${idx}@@`;
            });
            // Match $expr$ only when non-currency (must contain math cue or non-space letter/operator and not start with digit only price)
            placeholderText = placeholderText.replace(/(?<![\w\\$])\$(?!\s|\d+(?:[.,]\d+)?(?:\s|\/|$))([^\n$]{1,120}?)(?<!\s)\$(?![\w\d])/g, (full, expr) => {
                if (/`/.test(expr) || /^[\d,.\s]+$/.test(expr)) return full;
                const idx = mathBlocks.length;
                mathBlocks.push({ display: false, expr });
                return `@@JEVEXA_MATH_${phNonce}_${idx}@@`;
            });
        }

        // 2. Escape HTML special characters to prevent XSS
        const escaped = escapeMarkdownHtml(placeholderText);

        // 3. Block-level parsing (headings, tables, lists, blockquotes, hr, grouped paragraphs)
        const lines = escaped.split(/\r?\n/);
        const output = [];
        // C10: list stack for nested lists (level from indentation).
        const listStack = [];
        let paragraphLines = [];
        let blockquoteLines = [];

        const flushParagraph = () => {
            if (paragraphLines.length > 0) {
                output.push(`<p>${paragraphLines.map(l => applyInlineMarkdown(l, phNonce)).join('<br>')}</p>`);
                paragraphLines = [];
            }
        };

        const flushBlockquote = () => {
            if (blockquoteLines.length > 0) {
                output.push(`<blockquote>${blockquoteLines.map(l => applyInlineMarkdown(l, phNonce)).join('<br>')}</blockquote>`);
                blockquoteLines = [];
            }
        };

        const closeLists = () => {
            while (listStack.length) {
                const top = listStack.pop();
                if (top.liOpen) output.push('</li>');
                output.push(top.type === 'ul' ? '</ul>' : '</ol>');
            }
        };
        const openListItem = (type, level, itemHtml, startNum = 1) => {
            flushParagraph();
            flushBlockquote();
            // Close deeper levels first.
            while (listStack.length && listStack[listStack.length - 1].level > level) {
                const top = listStack.pop();
                if (top.liOpen) output.push('</li>');
                output.push(top.type === 'ul' ? '</ul>' : '</ol>');
            }
            const top = listStack[listStack.length - 1];
            if (top && top.level === level && top.type !== type) {
                if (top.liOpen) output.push('</li>');
                output.push(top.type === 'ul' ? '</ul>' : '</ol>');
                listStack.pop();
            }
            if (!listStack.length || listStack[listStack.length - 1].level < level) {
                // Open missing levels; nested list sits inside parent <li>.
                const from = listStack.length ? listStack[listStack.length - 1].level + 1 : 0;
                for (let lv = from; lv <= level; lv++) {
                    output.push(type === 'ul' ? '<ul>'
                        : (lv === level && startNum > 1 ? `<ol start="${startNum}">` : '<ol>'));
                    listStack.push({ type, level: lv, liOpen: false });
                }
            } else if (listStack[listStack.length - 1].liOpen) {
                output.push('</li>');
                listStack[listStack.length - 1].liOpen = false;
            }
            output.push(`<li>${itemHtml}`);
            listStack[listStack.length - 1].liOpen = true;
        };

        const flushAllBlocks = () => {
            flushParagraph();
            flushBlockquote();
            closeLists();
        };

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            const trimmed = line.trim();

            if (!trimmed) {
                flushAllBlocks();
                continue;
            }

            if (new RegExp(`^@@JEVEXA_CODE_BLOCK_${phNonce}_(\\d+)@@$`).test(trimmed)) {
                flushAllBlocks();
                output.push(trimmed);
                continue;
            }

            // Markdown Tables: header row followed by | --- | separator row
            if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) {
                flushAllBlocks();
                const headers = splitTableRow(trimmed);
                const alignments = getTableAlignments(lines[i + 1]);
                const bodyRows = [];
                i += 2;
                while (i < lines.length) {
                    const rowTrimmed = lines[i].trim();
                    if (!rowTrimmed || !rowTrimmed.includes('|') || new RegExp(`^@@JEVEXA_CODE_BLOCK_${phNonce}_\\d+@@$`).test(rowTrimmed)) {
                        i -= 1;
                        break;
                    }
                    bodyRows.push(splitTableRow(rowTrimmed));
                    i += 1;
                }
                const colCount = Math.max(headers.length, alignments.length);
                const thHtml = Array.from({ length: colCount }, (_, colIdx) => {
                    const align = alignments[colIdx] || 'left';
                    return `<th style="text-align:${align}">${applyInlineMarkdown(headers[colIdx] || '', phNonce)}</th>`;
                }).join('');
                const trHtml = bodyRows.map(cells => {
                    const tds = Array.from({ length: colCount }, (_, colIdx) => {
                        const align = alignments[colIdx] || 'left';
                        return `<td style="text-align:${align}">${applyInlineMarkdown(cells[colIdx] || '', phNonce)}</td>`;
                    }).join('');
                    return `<tr>${tds}</tr>`;
                }).join('');
                output.push(`<div class="chat-table-wrap"><table class="chat-md-table"><thead><tr>${thHtml}</tr></thead>${trHtml ? `<tbody>${trHtml}</tbody>` : ''}</table></div>`);
                continue;
            }

            // Headings
            if (/^######\s+(.+)$/.test(trimmed)) {
                flushAllBlocks();
                output.push(`<h6 class="chat-h6">${applyInlineMarkdown(trimmed.replace(/^######\s+/, ''), phNonce)}</h6>`);
                continue;
            }
            if (/^#####\s+(.+)$/.test(trimmed)) {
                flushAllBlocks();
                output.push(`<h6 class="chat-h5">${applyInlineMarkdown(trimmed.replace(/^#####\s+/, ''), phNonce)}</h6>`);
                continue;
            }
            if (/^####\s+(.+)$/.test(trimmed)) {
                flushAllBlocks();
                output.push(`<h5 class="chat-h4">${applyInlineMarkdown(trimmed.replace(/^####\s+/, ''), phNonce)}</h5>`);
                continue;
            }
            if (/^###\s+(.+)$/.test(trimmed)) {
                flushAllBlocks();
                output.push(`<h4 class="chat-h3">${applyInlineMarkdown(trimmed.replace(/^###\s+/, ''), phNonce)}</h4>`);
                continue;
            }
            if (/^##\s+(.+)$/.test(trimmed)) {
                flushAllBlocks();
                output.push(`<h3 class="chat-h2">${applyInlineMarkdown(trimmed.replace(/^##\s+/, ''), phNonce)}</h3>`);
                continue;
            }
            if (/^#\s+(.+)$/.test(trimmed)) {
                flushAllBlocks();
                output.push(`<h2 class="chat-h1">${applyInlineMarkdown(trimmed.replace(/^#\s+/, ''), phNonce)}</h2>`);
                continue;
            }

            // Blockquotes (grouped consecutive > lines)
            if (/^&gt;\s*(.*)$/.test(trimmed)) {
                flushParagraph();
                closeLists();
                blockquoteLines.push(trimmed.replace(/^&gt;\s*/, ''));
                continue;
            }

            // Horizontal rule
            if (/^(?:---|\*\*\*|___)$/.test(trimmed)) {
                flushAllBlocks();
                output.push('<hr class="chat-divider">');
                continue;
            }

            // Unordered list item (indentation = nesting level, C10)
            const ulMatch = line.match(/^(\s*)[-*•]\s+(.+)$/);
            if (ulMatch) {
                const level = Math.min(2, Math.floor(ulMatch[1].replace(/\t/g, '  ').length / 2));
                let itemText = ulMatch[2];
                // C10: task list items render a disabled checkbox.
                const taskMatch = itemText.match(/^\[( |x|X)\]\s+(.+)$/);
                if (taskMatch) {
                    const checked = taskMatch[1].toLowerCase() === 'x';
                    openListItem('ul', level,
                        `<input type="checkbox" class="chat-task-check" disabled${checked ? ' checked' : ''} aria-label="${checked ? 'Completed task' : 'Pending task'}"> ${applyInlineMarkdown(taskMatch[2], phNonce)}`);
                } else {
                    openListItem('ul', level, applyInlineMarkdown(itemText, phNonce));
                }
                continue;
            }

            // Ordered list item (indentation = nesting level, C10)
            const olMatch = line.match(/^(\s*)(\d+)[.)]\s+(.+)$/);
            if (olMatch) {
                const level = Math.min(2, Math.floor(olMatch[1].replace(/\t/g, '  ').length / 2));
                openListItem('ol', level, applyInlineMarkdown(olMatch[3], phNonce), Number(olMatch[2]));
                continue;
            }

            // Regular paragraph line (grouped cleanly)
            flushBlockquote();
            closeLists();
            paragraphLines.push(line);
        }
        flushAllBlocks();

        let rendered = output.join('');

        // 4. Reinsert math blocks safely (already HTML-escaped on extraction)
        if (mathBlocks.length > 0) {
            rendered = rendered.replace(new RegExp(`@@JEVEXA_MATH_${phNonce}_(\\d+)@@`, 'g'), (_m, idx) => {
                const item = mathBlocks[Number(idx)];
                if (!item) return '';
                return renderSafeMath(escapeMarkdownHtml(item.expr), item.display);
            });
        }

        // 5. Reinsert code blocks with header and copy button
        rendered = rendered.replace(new RegExp(`@@JEVEXA_CODE_BLOCK_${phNonce}_(\\d+)@@`, 'g'), (_match, idx) => {
            const block = codeBlocks[Number(idx)];
            if (!block) return '';
            const safeCode = escapeMarkdownHtml(block.code);
            const langLabel = escapeMarkdownHtml(block.lang || 'code');
            const highlighted = streaming ? safeCode : highlightCodeTokens(safeCode, block.lang);
            return `<div class="chat-code-block"><div class="chat-code-header"><span class="chat-code-lang">${langLabel}</span><button type="button" class="chat-code-copy" aria-label="Copy code"><i class="far fa-copy" aria-hidden="true"></i> <span>Copy</span></button></div><pre><code class="language-${langLabel}">${highlighted}</code></pre></div>`;
        });

        return rendered;
    }

    function trimConversationToMax(maxMessages = 100) {
        if (conversation.length <= maxMessages) return;
        const dropCount = conversation.length - maxMessages;
        conversation.splice(0, dropCount);
        if (!messages) return;
        const rendered = Array.from(messages.querySelectorAll('.message:not([data-chat-welcome])'));
        rendered.forEach(node => {
            const oldIdx = Number(node.dataset.messageIndex);
            if (!Number.isInteger(oldIdx)) return;
            const newIdx = oldIdx - dropCount;
            if (newIdx < 0) {
                node.remove();
            } else {
                node.dataset.messageIndex = String(newIdx);
            }
        });
    }

    function buildTimestampElement(meta) {
        const label = formatMessageTimestamp(meta?.createdAt);
        if (!label) return null;
        const ts = document.createElement('span');
        ts.className = 'chat-msg-timestamp';
        ts.textContent = label;
        try { ts.title = new Date(meta.createdAt).toLocaleString(); } catch (_) {}
        return ts;
    }

    function buildUserActionButtons() {
        const meta = arguments[0] || null;
        const actions = document.createElement('div');
        actions.className = 'chat-message-actions chat-user-actions';
        if (meta?.sendStatus === 'failed') {
            const pill = document.createElement('span');
            pill.className = 'chat-send-status-pill is-failed';
            pill.setAttribute('role', 'alert');
            pill.textContent = /cancel/i.test(String(meta?.sendError || '')) ? 'Cancelled' : (meta?.sendError ? 'Failed' : 'Not sent');
            if (meta?.sendError) pill.title = publicChatNotice(meta.sendError).slice(0, 200);
            const retry = document.createElement('button');
            retry.type = 'button';
            retry.className = 'chat-action-btn chat-user-retry-btn';
            retry.dataset.chatAction = 'retry-user';
            retry.dataset.retryPrompt = String(meta?.retryPrompt || '').slice(0, 12000);
            retry.setAttribute('aria-label', 'Retry sending message');
            retry.title = 'Retry message';
            retry.innerHTML = '<i class="fas fa-arrow-rotate-left" aria-hidden="true"></i><span>Retry</span>';
            actions.append(pill, retry);
        }
        // The acknowledgement rebuilds these actions. Avoid initializing locale formatters on submit.
        const ts = meta?.sendStatus === 'sending' ? null : buildTimestampElement(meta);
        if (ts) actions.appendChild(ts);
        const copy = document.createElement('button');
        copy.type = 'button';
        copy.className = 'chat-action-btn';
        copy.dataset.chatAction = 'copy-user';
        copy.setAttribute('aria-label', 'Copy message');
        copy.title = 'Copy prompt';
        copy.innerHTML = '<i class="far fa-copy" aria-hidden="true"></i><span>Copy</span>';
        const edit = document.createElement('button');
        edit.type = 'button';
        edit.className = 'chat-action-btn';
        edit.dataset.chatAction = 'edit-user';
        edit.setAttribute('aria-label', 'Edit message');
        edit.title = 'Edit & resubmit';
        edit.innerHTML = '<i class="fas fa-pen" aria-hidden="true"></i><span>Edit</span>';
        actions.append(copy, edit);
        return actions;
    }

    function setUserMessageSendStatus(index, status, { errorText = '', retryPrompt = '' } = {}) {
        if (!Number.isInteger(index) || index < 0) return;
        const msg = conversation[index];
        if (msg && msg.role === 'user') {
            msg.meta = msg.meta && typeof msg.meta === 'object' ? msg.meta : {};
            if (status === 'sent') {
                delete msg.meta.sendStatus;
                delete msg.meta.sendError;
                delete msg.meta.retryPrompt;
            } else {
                msg.meta.sendStatus = status;
                if (errorText) msg.meta.sendError = String(errorText).slice(0, 240);
                else delete msg.meta.sendError;
                if (retryPrompt) msg.meta.retryPrompt = String(retryPrompt).slice(0, 12000);
            }
        }
        const row = messages?.querySelector(`.message.user[data-message-index="${index}"]`);
        if (!row) return;
        if (status === 'sent') {
            row.removeAttribute('data-send-status');
            row.classList.remove('is-sending', 'is-failed');
        } else {
            row.dataset.sendStatus = status;
            row.classList.toggle('is-sending', status === 'sending');
            row.classList.toggle('is-failed', status === 'failed');
        }
        const col = row.querySelector('.msg-user-col');
        const oldActions = col?.querySelector('.chat-user-actions');
        if (col && oldActions) {
            const nextMeta = msg?.meta || (status === 'sent' ? null : { sendStatus: status, sendError: errorText, retryPrompt });
            oldActions.replaceWith(buildUserActionButtons(nextMeta));
        }
    }

    function buildBotActionButtons(meta = null, ephemeral = false) {
        const actions = document.createElement('div');
        actions.className = 'chat-message-actions chat-bot-actions';
        const copy = document.createElement('button');
        copy.type = 'button';
        copy.className = 'chat-action-btn';
        copy.dataset.chatAction = 'copy';
        copy.setAttribute('aria-label', 'Copy response');
        copy.title = 'Copy response';
        copy.innerHTML = '<i class="far fa-copy" aria-hidden="true"></i><span>Copy</span>';
        const speak = document.createElement('button');
        speak.type = 'button';
        speak.className = 'chat-action-btn';
        speak.dataset.chatAction = 'speak';
        speak.setAttribute('aria-label', 'Read aloud');
        speak.title = 'Read aloud';
        speak.innerHTML = '<i class="fas fa-volume-high" aria-hidden="true"></i><span>Read</span>';
        const regenerate = document.createElement('button');
        regenerate.type = 'button';
        regenerate.className = 'chat-action-btn';
        regenerate.dataset.chatAction = 'regenerate';
        regenerate.setAttribute('aria-label', 'Regenerate response');
        regenerate.title = 'Regenerate response';
        const regenQuality = meta?.isImageGeneration
            ? (meta.imageQuality === 'quality' || Number(meta.creditsUsed) === 45 ? 'quality' : 'standard') : null;
        regenerate.innerHTML = regenQuality
            ? `<i class="fas fa-rotate-right" aria-hidden="true"></i><span>Regenerate · ${imageQualityOption(regenQuality).credits} credits</span>`
            : '<i class="fas fa-rotate-right" aria-hidden="true"></i><span>Regenerate</span>';
        if (!regenQuality && typeof meta?.note === 'string' && /free tr/i.test(meta.note)) {
            regenerate.setAttribute('aria-label', 'Regenerate response (uses 1 guest try)');
            regenerate.title = 'Regenerate · 1 guest try';
        }
        if (regenQuality) {
            regenerate.setAttribute('aria-label', `Regenerate image for ${imageQualityOption(regenQuality).credits} credits`);
            regenerate.title = `Regenerate image (${imageQualityOption(regenQuality).credits} credits)`;
        }
        const up = document.createElement('button');
        up.type = 'button';
        up.className = `chat-action-btn chat-feedback-btn${meta?.feedback === 'up' ? ' is-active is-positive' : ''}`;
        up.dataset.chatAction = 'feedback-up';
        up.setAttribute('aria-label', 'Good response');
        up.setAttribute('aria-pressed', String(meta?.feedback === 'up'));
        up.title = 'Helpful response';
        up.innerHTML = '<i class="fas fa-thumbs-up" aria-hidden="true"></i>';
        const down = document.createElement('button');
        down.type = 'button';
        down.className = `chat-action-btn chat-feedback-btn${meta?.feedback === 'down' ? ' is-active is-negative' : ''}`;
        down.dataset.chatAction = 'feedback-down';
        down.setAttribute('aria-label', 'Poor response');
        down.setAttribute('aria-pressed', String(meta?.feedback === 'down'));
        down.title = 'Needs improvement';
        down.innerHTML = '<i class="fas fa-thumbs-down" aria-hidden="true"></i>';
        if (ephemeral) actions.append(copy);
        else actions.append(copy, speak, regenerate);
        if (meta?.truncated || meta?.stoppedEarly) {
            const cont = document.createElement('button');
            cont.type = 'button';
            cont.className = 'chat-action-btn chat-continue-btn';
            cont.dataset.chatAction = 'continue';
            cont.setAttribute('aria-label', 'Continue generating');
            cont.title = 'Continue from where the answer stopped';
            cont.innerHTML = '<i class="fas fa-forward" aria-hidden="true"></i><span>Continue</span>';
            actions.appendChild(cont);
        }
        if (meta?.failedPrompt) {
            const retry = document.createElement('button');
            retry.type = 'button';
            retry.className = 'chat-action-btn chat-retry-btn';
            retry.dataset.chatAction = 'retry';
            retry.dataset.retryPrompt = String(meta.failedPrompt).slice(0, 12000);
            retry.setAttribute('aria-label', 'Retry failed prompt');
            retry.title = 'Retry prompt';
            retry.innerHTML = '<i class="fas fa-arrow-rotate-left" aria-hidden="true"></i><span>Retry</span>';
            actions.appendChild(retry);
        }
        if (!ephemeral) actions.append(up, down);
        const ts = buildTimestampElement(meta);
        if (ts) actions.appendChild(ts);
        return actions;
    }

    function buildSourcesStrip(sources = []) {
        if (!Array.isArray(sources) || sources.length === 0) return null;
        const safeItems = sources.filter(s => s && typeof s.url === 'string' && /^https?:\/\/[^\s<>"')]+$/i.test(s.url)).slice(0, 8);
        if (!safeItems.length) return null;
        const wrap = document.createElement('div');
        wrap.className = 'chat-sources-strip';
        wrap.setAttribute('aria-label', 'Web sources');
        const label = document.createElement('span');
        label.className = 'chat-sources-label';
        label.innerHTML = '<i class="fas fa-globe" aria-hidden="true"></i> Sources';
        wrap.appendChild(label);
        safeItems.forEach((item, idx) => {
            const a = document.createElement('a');
            a.className = 'chat-source-pill';
            a.href = item.url;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            let host = '';
            try { host = new URL(item.url).hostname.replace(/^www\./i, ''); } catch { host = 'source'; }
            const titleText = typeof item.title === 'string' && item.title.trim() ? item.title.trim().slice(0, 46) : host;
            a.textContent = `${idx + 1}. ${titleText}`;
            a.title = `${item.title || host} — ${item.url}`;
            wrap.appendChild(a);
        });
        return wrap;
    }

    function applyBotMetaStatus(content, meta) {
        if (!content || !meta) return;
        content.querySelectorAll('.chat-web-grounded-badge, .chat-credit-receipt, .chat-sources-strip, .studio-route, .chat-used-credits, .chat-capability-notice, .chat-verify-indicator').forEach(el => el.remove());
        // r169 GPT-clean: ONE muted meta line (model · exact credits).
        const metaUsed = settlementCreditsUsed(meta);
        const isGuestMeta = typeof meta.note === 'string' && /guest preview|free guest try|free tr|last free/i.test(meta.note);
        if (tierOrder.includes(meta.tier)) {
            const route = document.createElement('small');
            route.className = 'studio-route';
            // Never invent a reasoning label: only show depth when the
            // server actually reported a valid applied thinking level.
            const hasThinkingLevel = typeof meta.thinkingLevel === 'string'
                && thinkingOrder.includes(canonicalThinkingPref(meta.thinkingLevel))
                && meta.thinkingLevel.trim() !== '';
            const depth = hasThinkingLevel
                ? selectorOptions('thinking').find(option => option.dataset.value === canonicalThinkingPref(meta.thinkingLevel))
                : null;
            // Instant is the default fast path; naming it on every reply is
            // clutter. Show reasoning only when Low+ actually ran.
            const showDepth = depth && canonicalThinkingPref(meta.thinkingLevel) !== 'instant';
            route.textContent = [getEngineLabelWithMultiplier(meta.tier), showDepth && 'Reasoning ' + depth.dataset.label, meta.fallbackUsed === true && 'backup model answered']
                .filter(Boolean).join(' · ');
            const usedPart = isGuestMeta ? meta.note
                : (metaUsed !== null && metaUsed >= 0
                    ? chatT(metaUsed === 1 ? '{count} credit used' : '{count} credits used', { count: String(Number((() => { const exactUsed = metaUsed; return exactUsed; })().toFixed(4))) })
                    : null);
            if (usedPart) {
                const usedSpan = document.createElement('span');
                usedSpan.className = 'chat-used-credits';
                usedSpan.textContent = usedPart;
                route.appendChild(usedSpan);
            }
            content.append(route);
        }

        // r150 (CB-M1): settlement record only — never a live-balance
        // fallback presented as this reply's exact charge/remaining.
        let used = settlementCreditsUsed(meta);
        let remaining = settlementRemainingCredits(meta);

        const webGrounded = Boolean(meta.webSearch);
        const webSurcharge = Number(meta.webSearchSurcharge) || 6;
        // Phase-3 QA: historical meta must not present an old remaining
        // balance as current when opening an old chat.
        if (used !== null && remaining !== null && !meta._fromHistory) {
            setStatus(formatMinimalStatus({ tier: meta.tier || currentTier, webSearch: webGrounded, used, remaining }));
        }
        // Badge only when there is no sources strip to say it already
        // (badge + verified line + sources would say the same thing thrice).
        if (webGrounded && !(Array.isArray(meta.sources) && meta.sources.length)) {
            const webBadge = document.createElement('div');
            webBadge.className = 'chat-web-grounded-badge';
            webBadge.title = `Real-time web grounding applied (+${webSurcharge} credits)`;
            webBadge.innerHTML = `<i class="fas fa-globe" aria-hidden="true"></i><span>Web Grounded</span>`;
            content.appendChild(webBadge);
        }
        if (meta?.notice) {
            const noticeEl = document.createElement('div');
            noticeEl.className = 'chat-capability-notice';
            noticeEl.setAttribute('role', 'status');
            noticeEl.style.cssText = 'margin-top:8px;padding:7px 10px;border-radius:8px;font-size:0.78rem;line-height:1.4;background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.32);color:#fde68a;';
            noticeEl.textContent = publicChatNotice(meta.notice);
            content.appendChild(noticeEl);
        }
        const sourcesEl = buildSourcesStrip(meta.sources);
        // Honest verification indicator, shown only when it means something:
        // green tick ONLY with real source links (never a correctness
        // guarantee); amber only when live search was requested/needed but
        // produced no sources (failed/empty/unavailable) — that is the
        // factual/current-claim-without-source case we can actually detect.
        // Search off (guest, greetings, code, creative) renders nothing:
        // the composer disclaimer already covers general fallibility, and a
        // per-message warning on "Hello!" is noise, not honesty.
        const searchState = meta.searchStatus?.state;
        const verifyEl = document.createElement('div');
        if (meta?.isError) {
            verifyEl.className = 'chat-verify-indicator is-error';
            verifyEl.textContent = '✕ Error — not verified';
            content.appendChild(verifyEl);
        } else if (sourcesEl) {
            verifyEl.className = 'chat-verify-indicator is-verified';
            verifyEl.textContent = '✓ Sources · live search';
            content.appendChild(verifyEl);
        } else if (searchState && searchState !== 'off' && searchState !== 'grounded'
            && !meta.isImageGeneration && !meta.stoppedEarly) {
            verifyEl.className = 'chat-verify-indicator is-unverified';
            verifyEl.textContent = '⚠ No live sources — may be outdated';
            content.appendChild(verifyEl);
        }
        if (sourcesEl) content.appendChild(sourcesEl);
        // r125 v3: used credits render as tiny muted metadata under the
        // reply; remaining credits live once in the header. Exact values
        // are also stored as data-* attributes for test introspection.
        if (used === null) {
            content.querySelector('.chat-used-credits')?.remove();
            delete content.dataset.usedCredits;
        }
        if (used !== null && used >= 0) {
            content.dataset.usedCredits = String(used);
            if (remaining !== null && remaining >= 0) {
                content.dataset.remainingCredits = String(remaining);
            }
            // r125 v3: tiny muted exact-charge metadata under the reply.
            // Exact backend/settlement amount only (rounded for display);
            // replaces the route label so engine/reasoning are not
            // duplicated in every message. Failed/guest runs: 0 honest.
            // Exact settlement value as charged (decimals kept, e.g.
            // 0.1); never rounded up into a different charge.
            // r169: exact charge already shown in the single .studio-route
            // meta line above; no second credits line (GPT-clean).
            if (remaining !== null && remaining >= 0 && !meta._fromHistory) {
                window.JEVEXA_UPDATE_CREDIT_BALANCE?.(remaining);
                syncHeaderCredits();
            }
        }
    }

    function createStreamingMessageRow(index = conversation.length) {
        if (!messages) return null;
        const row = document.createElement('div');
        row.className = 'message bot is-streaming';
        row.dataset.messageIndex = String(index);
        const avatar = document.createElement('div');
        avatar.className = 'msg-avatar';
        const icon = document.createElement('i');
        icon.className = 'fas fa-wand-magic-sparkles';
        avatar.appendChild(icon);
        const col = document.createElement('div');
        col.className = 'msg-bot-col';
        const content = document.createElement('div');
        content.className = 'msg-content';
        const body = document.createElement('div');
        body.className = 'msg-body';
        content.appendChild(body);
        col.appendChild(content);
        row.append(avatar, col);
        messages.appendChild(row);
        const renderedMessages = messages.querySelectorAll('.message:not([data-chat-welcome])');
        for (let i = 0; i < renderedMessages.length - maxRenderedMessages; i += 1) {
            renderedMessages[i].remove();
        }
        const welcome = messages.querySelector('[data-chat-welcome]');
        if (welcome) welcome.hidden = true;
        const emptyState = document.getElementById('chatEmptyState');
        if (emptyState) emptyState.hidden = true;
        return { row, col, content, body };
    }

    function detectClientImageIntent(message, attachments = []) {
        const raw = typeof message === 'string' ? message.trim() : '';
        if (!raw) return false;
        if (/^(?:\/image|\/img|\/imagine|\/draw|\/pic)\s+\S/i.test(raw)) return true;
        if (/^(?:how\s+(?:do|can|to|does|should|would)|what\s+(?:is|are)|why\s+(?:is|are|do|does)|explain\s+|define\s+|compare\s+|difference\s+between|tell\s+me\s+(?:how|what|why)|can\s+you\s+explain)\b/i.test(raw)) return false;
        if (/\b(?:how\s+to\s+(?:create|generate|make|draw|design)|kaise\s+banate\s+hain|kaise\s+bante\s+hain|kaise\s+karte\s+hain|code\s+to\s+(?:create|generate|draw|render)|svg\s+code|html\s+code|css\s+(?:art|code)|<img\b)\b/i.test(raw)) return false;
        if (/\b(?:write|give|show|create|generate|build|make)\s+(?:me\s+)?(?:a\s+|an\s+|the\s+)?(?:prompt|midjourney\s+prompt|dall-?e\s+prompt|stable\s+diffusion\s+prompt|code|script|html|css|svg\s+code|react\s+component|component|function|program|tutorial|guide|article|blog|email|essay|sql|json|table|regex|ascii\s+art|mermaid)\b/i.test(raw)) return false;
        if (/\b(?:draw\s+(?:a\s+)?conclusion|draw\s+conclusions|draw\s+attention|draw\s+(?:a\s+)?parallel|draw\s+(?:a\s+)?comparison|draw\s+up\s+(?:a\s+)?(?:plan|contract|list)|big\s+picture|mental\s+picture|picture\s+this|take\s+a\s+(?:photo|picture|screenshot))\b/i.test(raw)) return false;
        const hasAtts = Array.isArray(attachments) && attachments.length > 0;
        if (hasAtts
            && /\b(?:describe|analyze|analyse|summarize|summarise|read|extract|ocr|what\s+is\s+in|what's\s+in|review|check|inspect|transcribe|explain)\b/i.test(raw)
            && !/\b(?:transform|restyle|reimagine|convert|turn\s+this|generate\s+(?:a\s+|an\s+)?new|create\s+(?:a\s+|an\s+)?new|make\s+(?:a\s+|an\s+)?new)\b/i.test(raw)) {
            return false;
        }
        const enVerbNoun = /(?:^|\b)(?:generate|create|make|draw|paint|sketch|design|render|illustrate|craft|produce|visualize|imagine)(?:\s+(?:me|us|for\s+me))?(?:\s+(?:a|an|the|some|one|1))?(?:\s+[a-z0-9.,'-]+){0,6}\s+(?:image|images|img|pic|pics|picture|pictures|photo|photos|photograph|photographs|illustration|illustrations|artwork|portrait|portraits|logo|logos|icon|icons|wallpaper|wallpapers|poster|posters|avatar|avatars|thumbnail|thumbnails|banner|banners|caricature|cartoon|painting|drawing|sketch|sticker|emblem|mascot)\b/i;
        const enDrawSubject = /^(?:please\s+|can\s+you\s+|could\s+you\s+|hey\s+|hi\s+)?(?:draw|paint|sketch)\s+(?:me\s+)?(?:a|an|the|some)?\s*(?!conclusion|conclusions|parallel|comparison|attention|up|card|breath|line|table|chart|graph|diagram|flowchart|code)\S.{2,}/i;
        const enShowGiveWant = /\b(?:show\s+me|give\s+me|i\s+(?:want|need))\s+(?:a|an)\s+(?:[a-z0-9-]+\s+){0,4}(?:pic|picture|photo|photograph|image|illustration|drawing|painting|portrait|logo|wallpaper|poster|artwork)\s+(?:of|for|showing|with|in)\b/i;
        const enLeadingNoun = /^(?:an?\s+)?(?:image|pic|picture|photo|photograph|illustration|portrait|wallpaper|poster|logo|artwork|drawing|painting)\s+(?:of|for|showing|depicting)\s+\S.{2,}/i;
        const romanUrduNoun = /\b(?:tasveer|tasweer|tasvir|tasveerein|tasviren|pic|pics|photo|photos|image|images|picture|pictures|sketch|logo|poster|wallpaper|cartoon|drawing|painting|portrait|dp|avatar)\b/i;
        const romanUrduVerb = /\b(?:banao|bana\s*do|banado|bnao|bna\s*do|bnado|banaye|banayein|bana\s*dein|banadein|bana\s*den|banaden|taiyar\s*karo|tayar\s*karo|taiyar\s*kardo|tayar\s*kardo|dikhao|dikha\s*do|dikhado|draw\s*karo|create\s*karo|generate\s*karo|make\s*karo|design\s*karo)\b/i;
        const urduNoun = /(?:تصویر|تصویریں|فوٹو|امیج|پکچر|لوگو|خاکہ|پوسٹر)/;
        const urduVerb = /(?:بناؤ|بناو|بنا\s*دو|بنادو|بنائیں|بنا\s*دیں|بنادیں|تیار\s*کرو|دکھاؤ|دکھا\s*دو)/;
        return enVerbNoun.test(raw) || enDrawSubject.test(raw) || enShowGiveWant.test(raw) || enLeadingNoun.test(raw)
            || (romanUrduNoun.test(raw) && romanUrduVerb.test(raw))
            || (urduNoun.test(raw) && urduVerb.test(raw));
    }
    window.JEVEXA_DETECT_IMAGE_INTENT = detectClientImageIntent;

    function isValidGeneratedImageDataUrl(url) {
        return typeof url === 'string' && /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(url.trim());
    }

    // ===== Chat Attachment Blob Lifecycle & Lightbox =====
    const activeChatBlobUrls = new Set();
    let chatLightboxEl = null;
    let chatLightboxReturnFocus = null;
    let chatLightboxBlobUrl = '';
    let chatLightboxOpenToken = 0;

    function registerChatBlobUrl(url) {
        if (typeof url === 'string' && url.startsWith('blob:')) {
            activeChatBlobUrls.add(url);
        }
        return url;
    }

    function revokeChatBlobUrl(url) {
        if (typeof url === 'string' && activeChatBlobUrls.has(url)) {
            activeChatBlobUrls.delete(url);
            try { URL.revokeObjectURL(url); } catch (_) {}
        }
    }

    function revokeAllChatBlobUrls() {
        for (const url of activeChatBlobUrls) {
            try { URL.revokeObjectURL(url); } catch (_) {}
        }
        activeChatBlobUrls.clear();
        if (chatLightboxBlobUrl) {
            try { URL.revokeObjectURL(chatLightboxBlobUrl); } catch (_) {}
            chatLightboxBlobUrl = '';
        }
    }

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('pagehide', revokeAllChatBlobUrls, { passive: true });
        window.addEventListener('beforeunload', revokeAllChatBlobUrls, { passive: true });
    }

    function isImageAttachmentRecord(att) {
        if (!att || typeof att !== 'object') return false;
        const mime = String(att.mimeType || att.type || '').toLowerCase();
        if (mime.startsWith('image/')) return true;
        if (att.category === 'image') return true;
        const name = String(att.fileName || att.name || '').toLowerCase();
        return /\.(?:png|jpe?g|webp|gif)$/.test(name);
    }

    function closeChatImageLightbox() {
        chatLightboxOpenToken += 1;
        if (!chatLightboxEl) return;
        chatLightboxEl.hidden = true;
        chatLightboxEl.setAttribute('aria-hidden', 'true');
        const img = chatLightboxEl.querySelector('.chat-lightbox-img');
        if (img) img.removeAttribute('src');
        if (chatLightboxBlobUrl) {
            try { URL.revokeObjectURL(chatLightboxBlobUrl); } catch (_) {}
            chatLightboxBlobUrl = '';
        }
        const prev = chatLightboxReturnFocus;
        chatLightboxReturnFocus = null;
        if (prev && typeof prev.focus === 'function') {
            try { prev.focus({ preventScroll: true }); } catch (_) {}
        }
    }

    function ensureChatImageLightbox() {
        if (chatLightboxEl && document.body.contains(chatLightboxEl)) return chatLightboxEl;
        const el = document.createElement('div');
        el.id = 'chatImageLightbox';
        el.className = 'chat-lightbox';
        el.setAttribute('role', 'dialog');
        el.setAttribute('aria-modal', 'true');
        el.setAttribute('aria-label', 'Image preview');
        el.setAttribute('aria-hidden', 'true');
        el.hidden = true;
        el.innerHTML = `
            <div class="chat-lightbox-backdrop" data-lightbox-close></div>
            <div class="chat-lightbox-panel">
                <div class="chat-lightbox-header">
                    <span class="chat-lightbox-title" id="chatLightboxTitle">Image Preview</span>
                    <div class="chat-lightbox-actions">
                        <a class="chat-lightbox-btn" id="chatLightboxOpen" target="_blank" rel="noopener noreferrer" aria-label="Open image in new tab">
                            <i class="fas fa-arrow-up-right-from-square" aria-hidden="true"></i><span>Open</span>
                        </a>
                        <button type="button" class="chat-lightbox-btn" id="chatLightboxDownload" aria-label="Download image">
                            <i class="fas fa-download" aria-hidden="true"></i><span>Download</span>
                        </button>
                        <button type="button" class="chat-lightbox-close" data-lightbox-close aria-label="Close preview">
                            <i class="fas fa-xmark" aria-hidden="true"></i>
                        </button>
                    </div>
                </div>
                <div class="chat-lightbox-body">
                    <img class="chat-lightbox-img" id="chatLightboxImg" alt="Attached image preview" />
                </div>
            </div>
        `;
        el.addEventListener('click', (e) => {
            if (e.target instanceof Element && e.target.closest('[data-lightbox-close]')) {
                e.preventDefault();
                closeChatImageLightbox();
            }
        });
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Tab' && chatLightboxEl && !chatLightboxEl.hidden) {
                const focusables = [...chatLightboxEl.querySelectorAll('button:not(:disabled), a[href]')]
                    .filter(el => el.getClientRects().length);
                if (focusables.length) {
                    const first = focusables[0];
                    const last = focusables[focusables.length - 1];
                    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
                    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
                    else if (!chatLightboxEl.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
                }
                return;
            }
            if (e.key === 'Escape' && chatLightboxEl && !chatLightboxEl.hidden) {
                e.preventDefault();
                e.stopImmediatePropagation();
                closeChatImageLightbox();
            }
        });
        document.body.appendChild(el);
        chatLightboxEl = el;
        return el;
    }

    function dataUrlToBlob(dataUrl) {
        const match = String(dataUrl || '').match(/^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=]+)$/i);
        if (!match) return null;
        const mime = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
        const bin = atob(match[2]);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return new Blob([bytes], { type: mime });
    }

    async function openChatImageLightbox({ src = '', name = 'image', downloadUrl = '', objectKey = '', mimeType = 'image/png', trigger = null } = {}) {
        downloadUrl = sanitizeHistoryDownloadUrl(downloadUrl, window.location?.origin);
        const token = ++chatLightboxOpenToken;
        const lb = ensureChatImageLightbox();
        chatLightboxReturnFocus = trigger || document.activeElement;
        const imgEl = lb.querySelector('#chatLightboxImg');
        const titleEl = lb.querySelector('#chatLightboxTitle');
        const openEl = lb.querySelector('#chatLightboxOpen');
        const dlBtn = lb.querySelector('#chatLightboxDownload');
        if (titleEl) titleEl.textContent = String(name || 'Image preview').slice(0, 80);

        if (chatLightboxBlobUrl) {
            try { URL.revokeObjectURL(chatLightboxBlobUrl); } catch (_) {}
            chatLightboxBlobUrl = '';
        }

        let displaySrc = src;
        if (!displaySrc && (downloadUrl || objectKey) && typeof window.JEVEXA_FETCH_CLOUD_FILE_BLOB === 'function') {
            try {
                const blob = await window.JEVEXA_FETCH_CLOUD_FILE_BLOB(downloadUrl, { objectKey, inline: true });
                if (token !== chatLightboxOpenToken) return;
                chatLightboxBlobUrl = URL.createObjectURL(blob);
                displaySrc = chatLightboxBlobUrl;
            } catch (err) {
                if (token !== chatLightboxOpenToken) return;
                window.showToast?.(err?.message || 'Could not load image preview.');
                return;
            }
        }
        if (token !== chatLightboxOpenToken || !displaySrc) return;
        let openHref = displaySrc;
        if (isValidGeneratedImageDataUrl(displaySrc)) {
            try {
                const dataBlob = dataUrlToBlob(displaySrc);
                if (dataBlob) {
                    chatLightboxBlobUrl = URL.createObjectURL(dataBlob);
                    openHref = chatLightboxBlobUrl;
                }
            } catch (_) {}
        }
        if (imgEl) {
            imgEl.src = displaySrc;
            imgEl.alt = String(name || 'Image preview').slice(0, 120);
        }
        if (openEl) {
            openEl.href = openHref;
            openEl.hidden = !openHref || isValidGeneratedImageDataUrl(openHref);
        }
        if (dlBtn) {
            dlBtn.onclick = async () => {
                try {
                    if (isValidGeneratedImageDataUrl(displaySrc)) {
                        downloadGeneratedImageDataUrl(displaySrc, name);
                    } else if ((downloadUrl || objectKey) && typeof window.JEVEXA_DOWNLOAD_CLOUD_FILE === 'function') {
                        await window.JEVEXA_DOWNLOAD_CLOUD_FILE(downloadUrl, name || 'jevexa-image.png', objectKey);
                    } else if (displaySrc.startsWith('blob:')) {
                        const a = document.createElement('a');
                        a.href = displaySrc;
                        a.download = String(name || 'jevexa-image.png').replace(/[\r\n"]/g, '').slice(0, 120);
                        document.body.appendChild(a);
                        a.click();
                        a.remove();
                    }
                    window.showToast?.('Image downloaded!');
                } catch (err) {
                    window.showToast?.(err?.message || 'Could not download image.');
                }
            };
        }
        lb.hidden = false;
        lb.setAttribute('aria-hidden', 'false');
        lb.querySelector('.chat-lightbox-close')?.focus({ preventScroll: true });
    }

    async function hydrateCloudImageThumb(imgEl, cardEl, { downloadUrl = '', objectKey = '', fileName = 'image' } = {}) {
        if (!imgEl || !cardEl) return;
        downloadUrl = sanitizeHistoryDownloadUrl(downloadUrl, window.location?.origin);
        if (!downloadUrl && !objectKey) return;
        if (typeof window.JEVEXA_FETCH_CLOUD_FILE_BLOB !== 'function') return;
        cardEl.classList.add('is-loading');
        try {
            const blob = await window.JEVEXA_FETCH_CLOUD_FILE_BLOB(downloadUrl, { objectKey, inline: true });
            if (!document.body.contains(imgEl)) return;
            const blobUrl = registerChatBlobUrl(URL.createObjectURL(blob));
            imgEl.src = blobUrl;
            imgEl.dataset.resolvedSrc = blobUrl;
            cardEl.classList.remove('is-loading');
            cardEl.classList.add('is-loaded');
        } catch {
            if (!document.body.contains(cardEl)) return;
            cardEl.classList.remove('is-loading');
            cardEl.classList.add('is-error');
            const fallback = document.createElement('span');
            fallback.className = 'chat-att-fallback';
            fallback.innerHTML = `<i class="fas fa-image" aria-hidden="true"></i><span>${escapeMarkdownHtml(String(fileName || 'Image').slice(0, 40))}</span>`;
            imgEl.replaceWith(fallback);
        }
    }

    function buildMessageAttachmentsElement(attachments = [], options = {}) {
        if (!Array.isArray(attachments) || attachments.length === 0) return null;
        const wrap = document.createElement('div');
        wrap.className = options.isUser ? 'chat-msg-attachments is-user' : 'chat-msg-attachments';
        attachments.forEach((att, idx) => {
            if (!att || typeof att !== 'object') return;
            const fileName = String(att.fileName || att.name || 'attachment').slice(0, 120);
            const mimeType = String(att.mimeType || att.type || '').toLowerCase();
            const sizeBytes = Number(att.sizeBytes || att.size || 0);
            const downloadUrl = sanitizeHistoryDownloadUrl(
                att.downloadUrl || (att.id ? `/api/files/${encodeURIComponent(att.id)}/download` : (att.objectKey ? `/api/files/download?key=${encodeURIComponent(att.objectKey)}` : '')),
                window.location?.origin);
            const objectKey = String(att.objectKey || '').trim();
            const inlineSrc = isValidGeneratedImageDataUrl(att.previewUrl || att.previewDataUrl || att.data)
                ? String(att.previewUrl || att.previewDataUrl || att.data).trim()
                : '';

            if (isImageAttachmentRecord(att)) {
                const card = document.createElement('div');
                card.className = 'chat-att-image-card';
                card.dataset.attIndex = String(idx);
                if (att.id) card.dataset.fileId = String(att.id);
                if (objectKey) card.dataset.objectKey = objectKey;
                if (downloadUrl) card.dataset.downloadUrl = downloadUrl;

                const openBtn = document.createElement('button');
                openBtn.type = 'button';
                openBtn.className = 'chat-att-image-btn';
                openBtn.setAttribute('aria-label', `Preview ${fileName}`);

                const img = document.createElement('img');
                img.className = 'chat-att-image-thumb';
                img.alt = fileName;
                img.loading = 'lazy';
                img.decoding = 'async';
                if (inlineSrc) {
                    img.src = inlineSrc;
                    img.dataset.resolvedSrc = inlineSrc;
                    card.classList.add('is-loaded');
                }
                openBtn.appendChild(img);

                const overlay = document.createElement('div');
                overlay.className = 'chat-att-image-overlay';
                const cap = document.createElement('span');
                cap.className = 'chat-att-image-name';
                cap.textContent = fileName;
                const dlBtn = document.createElement('button');
                dlBtn.type = 'button';
                dlBtn.className = 'chat-att-dl-btn';
                dlBtn.setAttribute('aria-label', `Download ${fileName}`);
                dlBtn.title = `Download ${fileName}`;
                dlBtn.innerHTML = '<i class="fas fa-download" aria-hidden="true"></i>';
                dlBtn.addEventListener('click', async (ev) => {
                    ev.preventDefault();
                    ev.stopPropagation();
                    const curDl = card.dataset.downloadUrl || downloadUrl;
                    const curKey = card.dataset.objectKey || objectKey;
                    const curSrc = img.dataset.resolvedSrc || inlineSrc;
                    try {
                        if (curSrc && isValidGeneratedImageDataUrl(curSrc)) {
                            downloadGeneratedImageDataUrl(curSrc, fileName);
                        } else if ((curDl || curKey) && typeof window.JEVEXA_DOWNLOAD_CLOUD_FILE === 'function') {
                            await window.JEVEXA_DOWNLOAD_CLOUD_FILE(curDl, fileName, curKey);
                        } else if (curSrc && curSrc.startsWith('blob:')) {
                            const a = document.createElement('a');
                            a.href = curSrc;
                            a.download = String(fileName || 'jevexa-image.png').replace(/[\r\n"]/g, '').slice(0, 120);
                            document.body.appendChild(a);
                            a.click();
                            a.remove();
                        } else {
                            throw new Error('Image is still uploading or unavailable.');
                        }
                        window.showToast?.('Image downloaded!');
                    } catch (err) {
                        window.showToast?.(err?.message || 'Could not download image.');
                    }
                });
                overlay.append(cap, dlBtn);

                openBtn.addEventListener('click', (ev) => {
                    ev.preventDefault();
                    ev.stopPropagation();
                    void openChatImageLightbox({
                        src: img.dataset.resolvedSrc || inlineSrc,
                        name: fileName,
                        downloadUrl: card.dataset.downloadUrl || downloadUrl,
                        objectKey: card.dataset.objectKey || objectKey,
                        mimeType,
                        trigger: openBtn
                    });
                });

                card.append(openBtn, overlay);
                wrap.appendChild(card);

                if (!inlineSrc && (downloadUrl || objectKey)) {
                    void hydrateCloudImageThumb(img, card, { downloadUrl, objectKey, fileName });
                }
            } else {
                const pill = document.createElement('button');
                pill.type = 'button';
                pill.className = 'chat-att-file-pill';
                pill.dataset.attIndex = String(idx);
                if (downloadUrl) pill.dataset.downloadUrl = downloadUrl;
                if (objectKey) pill.dataset.objectKey = objectKey;
                pill.setAttribute('aria-label', `Download ${fileName}`);
                pill.innerHTML = `<i class="fas ${getFileIcon(mimeType, fileName)}" aria-hidden="true"></i><span class="chat-att-file-name">${escapeMarkdownHtml(fileName)}</span>${sizeBytes > 0 ? `<span class="chat-att-file-size">${escapeMarkdownHtml(formatFileSize(sizeBytes))}</span>` : ''}<i class="fas fa-download chat-att-file-dl" aria-hidden="true"></i>`;
                pill.addEventListener('click', async (ev) => {
                    ev.preventDefault();
                    ev.stopPropagation();
                    const curDl = pill.dataset.downloadUrl || downloadUrl;
                    const curKey = pill.dataset.objectKey || objectKey;
                    if (!curDl && !curKey) return;
                    try {
                        await window.JEVEXA_DOWNLOAD_CLOUD_FILE?.(curDl, fileName, curKey);
                        window.showToast?.('File downloaded!');
                    } catch (err) {
                        window.showToast?.(err?.message || 'Could not download file.');
                    }
                });
                wrap.appendChild(pill);
            }
        });
        return wrap.childElementCount > 0 ? wrap : null;
    }

    function buildRegenerateImageButton(meta) {
        const quality = meta?.imageQuality === 'quality' || Number(meta?.creditsUsed) === 45 ? 'quality' : 'standard';
        const credits = imageQualityOption(quality).credits;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'chat-image-download-btn chat-image-regenerate-btn';
        btn.dataset.chatAction = 'regenerate-image';
        btn.dataset.imagePrompt = String(meta?.imagePrompt || '').slice(0, 1000);
        btn.dataset.imageQuality = quality;
        btn.dataset.imageAspectRatio = IMAGE_ASPECT_RATIOS.includes(meta?.imageAspectRatio) ? meta.imageAspectRatio : '1:1';
        btn.setAttribute('aria-label', `Regenerate image for ${credits} credits`);
        btn.innerHTML = `<i class="fas fa-rotate-right" aria-hidden="true"></i><span>Regenerate · ${credits} credits</span>`;
        return btn;
    }

    function buildGeneratedImageElement(meta, captionText) {
        const wrap = document.createElement('div');
        wrap.className = 'chat-generated-image-wrap';
        const archiveWarning = () => {
            if (meta?.imageObjectKey || meta?.imageDownloadUrl) return null;
            const warn = document.createElement('p');
            warn.className = 'chat-generated-image-archive-warning';
            warn.setAttribute('role', 'status');
            warn.textContent = isValidGeneratedImageDataUrl(meta?.imageDataUrl)
                ? 'This image could not be archived to your library — download it now to keep it.'
                : 'This image was not archived and is no longer available here — regenerate it to create a new copy.';
            return warn;
        };

        if (isValidGeneratedImageDataUrl(meta?.imageDataUrl)) {
            const frame = document.createElement('div');
            frame.className = 'chat-generated-image-frame';

            const img = document.createElement('img');
            img.className = 'chat-generated-image';
            img.src = meta.imageDataUrl.trim();
            img.alt = meta.imagePrompt ? `AI generated image: ${String(meta.imagePrompt).slice(0, 140)}` : 'AI generated image';
            img.loading = 'eager';
            img.decoding = 'async';
            frame.appendChild(img);
            wrap.appendChild(frame);

            const actions = document.createElement('div');
            actions.className = 'chat-generated-image-actions';

            const dlBtn = document.createElement('button');
            dlBtn.type = 'button';
            dlBtn.className = 'chat-image-download-btn';
            dlBtn.dataset.chatAction = 'download-image';
            dlBtn.setAttribute('aria-label', 'Download generated image');
            dlBtn.innerHTML = '<i class="fas fa-download" aria-hidden="true"></i><span>Download</span>';
            actions.appendChild(dlBtn);

            if (meta.imagePrompt) {
                const badge = document.createElement('span');
                badge.className = 'chat-generated-image-badge';
                badge.textContent = 'AI Image';
                actions.appendChild(badge);
            }
            wrap.appendChild(actions);

            if (meta.imagePrompt) actions.appendChild(buildRegenerateImageButton(meta));
            const warn = archiveWarning();
            if (warn) wrap.appendChild(warn);
            if (captionText && captionText.trim()) {
                const cap = document.createElement('p');
                cap.className = 'chat-generated-image-caption';
                cap.textContent = captionText.trim();
                wrap.appendChild(cap);
            }
            return wrap;
        }

        const restored = document.createElement('div');
        restored.className = 'chat-generated-image-restored';

        if (meta?.imageDownloadUrl || meta?.imageObjectKey) {
            const thumbCard = document.createElement('div');
            thumbCard.className = 'chat-att-image-card chat-generated-thumb-card';
            if (meta.imageDownloadUrl) thumbCard.dataset.downloadUrl = sanitizeHistoryDownloadUrl(meta.imageDownloadUrl, window.location?.origin);
            if (meta.imageObjectKey) thumbCard.dataset.objectKey = String(meta.imageObjectKey);
            const openBtn = document.createElement('button');
            openBtn.type = 'button';
            openBtn.className = 'chat-att-image-btn';
            openBtn.setAttribute('aria-label', meta?.imagePrompt ? `Preview generated image: ${String(meta.imagePrompt).slice(0, 80)}` : 'Preview generated image');
            const img = document.createElement('img');
            img.className = 'chat-generated-image';
            img.alt = meta?.imagePrompt ? `AI generated image: ${String(meta.imagePrompt).slice(0, 140)}` : 'AI generated image';
            img.loading = 'lazy';
            img.decoding = 'async';
            openBtn.appendChild(img);
            openBtn.addEventListener('click', (ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                void openChatImageLightbox({
                    src: img.dataset.resolvedSrc || '',
                    name: meta?.imagePrompt ? String(meta.imagePrompt).slice(0, 60) : 'jevexa-generated-image',
                    downloadUrl: meta.imageDownloadUrl || '',
                    objectKey: meta.imageObjectKey || '',
                    mimeType: meta.imageMimeType || 'image/png',
                    trigger: openBtn
                });
            });
            thumbCard.appendChild(openBtn);
            restored.appendChild(thumbCard);
            void hydrateCloudImageThumb(img, thumbCard, {
                downloadUrl: meta.imageDownloadUrl || '',
                objectKey: meta.imageObjectKey || '',
                fileName: meta?.imagePrompt ? String(meta.imagePrompt).slice(0, 40) : 'Generated image'
            });
        } else {
            const info = document.createElement('div');
            info.className = 'chat-generated-image-restored-text';
            info.innerHTML = `<i class="fas fa-image" aria-hidden="true"></i><span>${escapeMarkdownHtml(meta?.imagePrompt ? `Generated image: ${String(meta.imagePrompt).slice(0, 160)}` : (captionText || 'Generated AI image'))}</span>`;
            restored.appendChild(info);
        }

        const restoredActions = document.createElement('div');
        restoredActions.className = 'chat-generated-image-actions';
        if (meta?.imageDownloadUrl || meta?.imageObjectKey) {
            const dlBtn = document.createElement('button');
            dlBtn.type = 'button';
            dlBtn.className = 'chat-image-download-btn';
            dlBtn.dataset.chatAction = 'download-image';
            if (meta.imageDownloadUrl) dlBtn.dataset.downloadUrl = sanitizeHistoryDownloadUrl(meta.imageDownloadUrl, window.location?.origin);
            if (meta.imageObjectKey) dlBtn.dataset.objectKey = String(meta.imageObjectKey);
            dlBtn.innerHTML = '<i class="fas fa-download" aria-hidden="true"></i><span>Download</span>';
            restoredActions.appendChild(dlBtn);
        }
        if (meta?.imagePrompt) restoredActions.appendChild(buildRegenerateImageButton(meta));
        if (restoredActions.childElementCount) restored.appendChild(restoredActions);
        const warn = archiveWarning();
        if (warn) restored.appendChild(warn);
        wrap.appendChild(restored);
        return wrap;
    }

    function downloadGeneratedImageDataUrl(dataUrl, promptText = '') {
        if (!isValidGeneratedImageDataUrl(dataUrl)) {
            throw new Error('Image data is unavailable for download.');
        }
        const match = dataUrl.trim().match(/^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=]+)$/i);
        if (!match) throw new Error('Invalid image format.');
        const mime = match[1].toLowerCase();
        const ext = mime === 'image/jpeg' || mime === 'image/jpg' ? 'jpg' : (mime === 'image/webp' ? 'webp' : (mime === 'image/gif' ? 'gif' : 'png'));
        const slug = String(promptText || 'jevexa-image')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 32) || 'jevexa-image';
        const filename = `${slug}-${Date.now()}.${ext}`;

        const binary = atob(match[2]);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
        }
        const blob = new Blob([bytes], { type: mime });
        const objectUrl = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = objectUrl;
        link.download = filename;
        link.rel = 'noopener';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
        return filename;
    }

    // C11: screen-reader announcements for completed responses/errors
    // only — never per streaming token. The message log itself is
    // aria-live="off" so streaming DOM mutations stay silent.
    function announceChat(message) {
        const announcer = document.getElementById('chatAnnouncer');
        if (!announcer) return;
        announcer.textContent = '';
        setTimeout(() => { announcer.textContent = message; }, 40);
    }

    function appendMessage(text, user = false, index = conversation.length, meta = null, options = {}) {
        if (!messages) return;
        const row = document.createElement('div');
        row.setAttribute('role', 'article');
        row.setAttribute('aria-label', user ? 'Your message' : 'Jevexa response');
        const sendStatus = user && meta?.sendStatus ? String(meta.sendStatus) : '';
        row.className = `message ${user ? 'user' : 'bot'}${meta?.isError ? ' is-error' : ''}${sendStatus ? ` is-${sendStatus}` : ''}`;
        if (sendStatus) row.dataset.sendStatus = sendStatus;
        // Final-master A5: error bubbles that are not part of the
        // conversation get index -1 so they can never alias the next
        // real message (copy/speak/regenerate/feedback read by index).
        const ephemeral = Boolean(meta?.ephemeral);
        if (ephemeral) row.dataset.ephemeral = 'true';
        row.dataset.messageIndex = String(ephemeral ? -1 : index);
        const avatar = document.createElement('div');
        avatar.className = 'msg-avatar';
        const icon = document.createElement('i');
        icon.className = `fas fa-${user ? 'user' : 'wand-magic-sparkles'}`;
        avatar.appendChild(icon);
        const content = document.createElement('div');
        content.className = 'msg-content';
        const body = document.createElement('div');
        body.className = 'msg-body';
        if (!user && meta?.isImageGeneration) {
            body.appendChild(buildGeneratedImageElement(meta, text));
        } else {
            if (user && Array.isArray(meta?.attachments) && meta.attachments.length > 0) {
                const attGrid = buildMessageAttachmentsElement(meta.attachments, { isUser: true });
                if (attGrid) body.appendChild(attGrid);
                const isOnlyFallbackText = typeof text === 'string' && /^Attached:\s+/i.test(text.trim());
                if (!isOnlyFallbackText && String(text || '').trim()) {
                    const textWrap = document.createElement('div');
                    textWrap.className = 'chat-user-text';
                    textWrap.innerHTML = renderMarkdown(text);
                    body.appendChild(textWrap);
                }
            } else {
                body.innerHTML = renderMarkdown(text);
            }
        }
        content.appendChild(body);
        if (user) {
            const col = document.createElement('div');
            col.className = 'msg-user-col';
            col.append(content, buildUserActionButtons(meta));
            row.append(avatar, col);
        } else {
            const col = document.createElement('div');
            col.className = 'msg-bot-col';
            applyBotMetaStatus(content, meta);
            col.append(content, buildBotActionButtons(meta, ephemeral));
            row.append(avatar, col);
        }
        if (options.insertBefore && options.insertBefore.parentNode === messages) {
            messages.insertBefore(row, options.insertBefore);
        } else {
            messages.appendChild(row);
        }
        if (!options.skipPrune) {
            const renderedMessages = messages.querySelectorAll('.message:not([data-chat-welcome])');
            if (renderedMessages.length > maxRenderedMessages) {
                const pruneCount = renderedMessages.length - maxRenderedMessages;
                for (let idx = 0; idx < pruneCount; idx += 1) {
                    renderedMessages[idx].remove();
                }
                renderedStartOffset = Math.min(conversation.length, renderedStartOffset + pruneCount);
                renderLoadEarlierControl();
            }
        }
        const welcome = messages.querySelector('[data-chat-welcome]');
        if (welcome) welcome.hidden = true;
        const emptyState = document.getElementById('chatEmptyState');
        if (emptyState) emptyState.hidden = true;
        if (!options.skipScroll) scrollChatToBottom(user);
        // C11: announce live completed assistant responses/errors once.
        // History hydration passes skipPrune/skipScroll and stays silent.
        if (!user && !options.skipPrune && !options.skipScroll) {
            announceChat(meta?.isError ? 'The response failed. Please retry.' : 'Response complete.');
        }
        return content;
    }

    let activeChatAbortController = null;
    let activeChatRequestId = null;
    let activeStreamFinalizeFn = null;
    let typingStatusTimer = null;
    let typingPhaseTimeouts = [];
    let imageProgressState = null;

    function clearTypingTimers() {
        if (typingStatusTimer) {
            clearInterval(typingStatusTimer);
            typingStatusTimer = null;
        }
        if (Array.isArray(typingPhaseTimeouts)) {
            typingPhaseTimeouts.forEach(t => clearTimeout(t));
            typingPhaseTimeouts = [];
        }
    }

    function stopImageProgressAnimation() {
        if (!imageProgressState) return;
        if (imageProgressState.rafId !== null) {
            cancelAnimationFrame(imageProgressState.rafId);
            imageProgressState.rafId = null;
        }
        if (imageProgressState.fallbackInterval !== null) {
            clearInterval(imageProgressState.fallbackInterval);
            imageProgressState.fallbackInterval = null;
        }
    }

    function removeImageProgressCard() {
        stopImageProgressAnimation();
        imageProgressState = null;
        messages?.querySelectorAll('.live-image-progress-msg, #imageProgressMsg').forEach(el => el.remove());
    }

    function applyImageProgressDom(pct, stageLabel) {
        const clamped = Math.max(1, Math.min(100, Math.round(pct)));
        const pctEl = document.getElementById('liveImageProgressPercent');
        const fillEl = document.getElementById('liveImageProgressFill');
        const stageEl = document.getElementById('liveImageProgressStage');
        const barEl = document.getElementById('liveImageProgressBar');
        if (pctEl) pctEl.textContent = `${clamped}%`;
        if (fillEl) fillEl.style.width = `${clamped}%`;
        if (barEl) barEl.setAttribute('aria-valuenow', String(clamped));
        if (stageEl && stageLabel && stageEl.textContent !== stageLabel) {
            stageEl.textContent = stageLabel;
        }
    }

    function showImageProgressCard(promptText = '', aspectRatio = '1:1') {
        if (!messages) return;
        if (imageProgressState && document.getElementById('imageProgressMsg')) return;
        removeTyping();
        removeImageProgressCard();

        const row = document.createElement('div');
        row.className = 'message bot live-image-progress-msg';
        row.id = 'imageProgressMsg';
        // C11: no live region on the row — percent text updates every
        // frame. Only the stage label below is a status announcement.

        const safePromptPreview = escapeMarkdownHtml(String(promptText || 'Your custom image').trim().slice(0, 96));
        // Placeholder matches the requested image shape exactly, so the
        // arriving image replaces it without a layout jump.
        const safeAspect = IMAGE_ASPECT_RATIOS.includes(aspectRatio) ? aspectRatio : '1:1';
        const canvasAspect = safeAspect.replace(':', ' / ');
        row.innerHTML = `
            <div class="msg-avatar"><i class="fas fa-wand-magic-sparkles"></i></div>
            <div class="msg-bot-col">
                <div class="msg-content chat-image-loader-card">
                    <div class="chat-image-loader-canvas" aria-hidden="true" data-aspect="${safeAspect}" style="aspect-ratio:${canvasAspect}">
                        <div class="chat-image-loader-aurora"></div>
                        <div class="chat-image-loader-shimmer"></div>
                        <div class="chat-image-loader-center">
                            <div class="chat-image-loader-orb">
                                <span class="chat-image-loader-ring"></span>
                                <i class="fas fa-palette"></i>
                            </div>
                            <div class="chat-image-loader-pct" id="liveImageProgressPercent">1%</div>
                            <div class="chat-image-loader-stage" id="liveImageProgressStage" role="status">Creating your image…</div>
                        </div>
                    </div>
                    <div class="chat-image-loader-meta">
                        <div class="chat-image-loader-prompt" title="${safePromptPreview}">${safePromptPreview}</div>
                        <div class="chat-image-loader-bar" id="liveImageProgressBar" role="progressbar" aria-valuemin="1" aria-valuemax="100" aria-valuenow="1">
                            <div class="chat-image-loader-bar-fill" id="liveImageProgressFill" style="width:1%"></div>
                        </div>
                    </div>
                </div>
            </div>
        `;
        messages.appendChild(row);
        const welcome = messages.querySelector('[data-chat-welcome]');
        if (welcome) welcome.hidden = true;
        const emptyState = document.getElementById('chatEmptyState');
        if (emptyState) emptyState.hidden = true;
        scrollChatToBottom(false);

        const state = {
            startedAt: Date.now(),
            currentPercent: 1,
            floorPercent: 1,
            stageText: 'Creating your image…',
            hasExplicitStage: false,
            rafId: null,
            fallbackInterval: null
        };
        imageProgressState = state;

        const tick = () => {
            if (imageProgressState !== state) return;
            const elapsed = Math.max(0, Date.now() - state.startedAt);
            const curvePct = 1 + Math.floor(98 * (1 - Math.exp(-elapsed / 5200)));
            const targetPct = Math.min(95, Math.max(state.currentPercent, state.floorPercent, curvePct));
            if (targetPct > state.currentPercent) {
                state.currentPercent = targetPct;
            }
            // Stage copy stays neutral until the server confirms a phase
            // (updateImageProgressStage); percent is only a progress hint.
            applyImageProgressDom(state.currentPercent, state.stageText);
            if (state.currentPercent >= 95) {
                if (state.fallbackInterval !== null) {
                    clearInterval(state.fallbackInterval);
                    state.fallbackInterval = null;
                }
                if (state.rafId !== null) {
                    cancelAnimationFrame(state.rafId);
                    state.rafId = null;
                }
                return;
            }
            if (typeof requestAnimationFrame === 'function') {
                state.rafId = requestAnimationFrame(tick);
            }
        };

        if (typeof requestAnimationFrame === 'function') {
            state.rafId = requestAnimationFrame(tick);
        }
        state.fallbackInterval = setInterval(tick, 140);
    }

    function updateImageProgressStage(statusEvt) {
        if (!statusEvt || !imageProgressState) return;
        const phaseMap = {
            image_preparing: { text: 'Preparing prompt...', floor: 8 },
            image_connecting: { text: 'Connecting visual model...', floor: 24 },
            image_rendering: { text: 'Rendering image...', floor: 46 },
            image_failover: { text: 'Retrying image generation…', floor: 62 },
            image_credits: { text: 'Finishing...', floor: 92 }
        };
        const info = phaseMap[statusEvt.phase];
        if (!info) return;
        imageProgressState.hasExplicitStage = true;
        imageProgressState.stageText = info.text;
        imageProgressState.floorPercent = Math.max(imageProgressState.floorPercent, info.floor);
        imageProgressState.currentPercent = Math.min(95, Math.max(imageProgressState.currentPercent, info.floor));
        applyImageProgressDom(imageProgressState.currentPercent, imageProgressState.stageText);
    }

    async function completeImageProgressCard() {
        if (!imageProgressState) return;
        const state = imageProgressState;
        stopImageProgressAnimation();
        state.currentPercent = 100;
        applyImageProgressDom(100, 'Image ready!');
        const reducedMotion = typeof window.matchMedia === 'function'
            && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (!reducedMotion) {
            await new Promise(resolve => setTimeout(resolve, 160));
        }
        removeImageProgressCard();
    }

    function abortInFlightChatRequest() {
        const pendingIndex = conversation.findIndex(m => m.meta?.clientId && m.meta.clientId === activeChatRequestId && m.meta.sendStatus === 'sending');
        if (pendingIndex >= 0) {
            const pendingMeta = conversation[pendingIndex].meta || {};
            const prompt = typeof pendingMeta.retryPrompt === 'string'
                ? pendingMeta.retryPrompt : conversation[pendingIndex].text;
            setUserMessageSendStatus(pendingIndex, 'failed', { errorText: 'Cancelled', retryPrompt: prompt });
            const draft = retryAttachmentDrafts.get(pendingMeta.clientId);
            if (draft?.length && pendingAttachments.length === 0) {
                pendingAttachments.push(...draft);
                renderAttachments();
            }
            if (input && !input.value && prompt) input.value = prompt;
        }
        if (typeof activeStreamFinalizeFn === 'function') {
            try { activeStreamFinalizeFn(); } catch {}
            activeStreamFinalizeFn = null;
        }
        if (activeChatAbortController) {
            try {
                activeChatAbortController.abort();
            } catch {}
            activeChatAbortController = null;
        }
        activeChatRequestId = null;
        clearStaleVerifyingNotice();
        removeTyping();
        removeImageProgressCard();
        setSendingLock(false);
        if (sendButton) {
            sendButton.classList.remove('chat-stop-btn');
            sendButton.setAttribute('aria-label', 'Send message');
            sendButton.title = 'Send message';
            sendButton.innerHTML = SEND_ICON_SVG;
        }
        if (input) input.disabled = false;
        if (attachButton) attachButton.disabled = false;
        updateSendButtonState();
    }
    window.abortChatRequest = abortInFlightChatRequest;

    // r125/r132 send-phase state machine: exactly one honest phase at a
    // time. The pill always starts Thinking (QA-N06: no verifying text
    // on a fast send); a token wait past ~4s switches this one pill to
    // Verifying, dispatch returns it to Thinking, and only a server ack
    // may say Generating.
    function setLiveStatusText(text, icon) {
        const textEl = document.getElementById('liveChatStatusText');
        const iconEl = document.getElementById('liveChatIcon');
        if (textEl) textEl.textContent = text;
        if (iconEl && icon) iconEl.className = 'fas ' + icon;
    }
    function showTyping(options = {}) {
        if (!messages) return;
        removeTyping();
        const phase = 'thinking';
        const isSearchingWeb = Boolean(webSearchEnabled && isWebSearchAllowed());
        const initial = isSearchingWeb
            ? { text: 'Searching the web...', icon: 'fa-globe' }
            : { text: 'Thinking...', icon: 'fa-brain' };
        const typing = document.createElement('div');
        typing.className = 'message bot live-typing-msg';
        typing.id = 'typingMsg';
        typing.setAttribute('role', 'status');
        typing.setAttribute('aria-live', 'polite');
        typing.dataset.phase = phase;
        typing.innerHTML = `
            <div class="msg-avatar"><i class="fas fa-wand-magic-sparkles"></i></div>
            <div class="msg-content live-status-bubble">
                <div class="live-status-indicator">
                    <div class="live-status-icon-wrap"><i class="fas ${initial.icon}" id="liveChatIcon"></i></div>
                    <span class="live-status-text" id="liveChatStatusText">${initial.text}</span>
                    <div class="live-status-dots" aria-hidden="true">
                        <span class="live-dot"></span>
                        <span class="live-dot"></span>
                        <span class="live-dot"></span>
                    </div>
                </div>
            </div>
        `;
        messages.appendChild(typing);
        if (!options?.skipScroll) scrollChatToBottom(false);
        clearTypingTimers();
    }

    function removeTyping() {
        clearTypingTimers();
        const typingEl = messages?.querySelector('#typingMsg');
        if (typingEl) {
            typingEl.remove();
        }
        const allTyping = messages?.querySelectorAll('.live-typing-msg, #typingMsg');
        allTyping?.forEach(el => el.remove());
        removeImageProgressCard();
    }
    window.removeChatTyping = removeTyping;

    function createRequestId() {
        if (crypto.randomUUID) return crypto.randomUUID();
        const bytes = crypto.getRandomValues(new Uint8Array(16));
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
        return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }

    function cacheAuthSession(session) {
        if (session?.access_token && session?.user?.id) {
            cachedAuthSession = session;
        } else if (session === null) {
            cachedAuthSession = null;
        }
    }

    function getCachedFreshSession() {
        const s = cachedAuthSession;
        if (!s?.access_token || !s?.user?.id) return null;
        if (activeAuthUserId && s.user.id !== activeAuthUserId) return null;
        if (Number.isFinite(Number(s.expires_at)) && Number(s.expires_at) > 0) {
            if (Number(s.expires_at) * 1000 - Date.now() < 30000) return null;
        }
        return s;
    }

    function hasPendingCreditRequestKey(userId) {
        if (ambiguousRequestId) return true;
        if (!userId) return false;
        try {
            return Boolean(localStorage.getItem(pendingRequestKey(userId)));
        } catch {
            return false;
        }
    }

    async function getSession() {
        if (!window.JEVEXA_SUPABASE_READY) {
            throw new Error('Account and AI chat features are temporarily unavailable. Please try again later.');
        }
        const { data, error } = typeof window.JEVEXA_GET_SESSION === 'function'
            ? await window.JEVEXA_GET_SESSION({ timeoutMs: 4000, maxRetries: 2 })
            : await supabaseClient.auth.getSession();
        if (error) throw new Error('Could not verify your sign-in. Please sign in again.');
        if (!data?.session?.access_token) {
            cachedAuthSession = null;
            return null;
        }
        cacheAuthSession(data.session);
        return data.session;
    }

    function pendingRequestKey(userId) {
        return `jevexa_${userId}_pending_credit_request`;
    }

    function rememberPendingRequest(session, requestId) {
        ambiguousRequestId = requestId;
        try {
            localStorage.setItem(pendingRequestKey(session.user.id), requestId);
            localStorage.setItem(pendingRequestKey(session.user.id) + '_time', String(Date.now()));
        } catch (error) {
            console.warn('Could not persist pending credit request to storage:', error);
        }
    }

    function forgetPendingRequest(session) {
        ambiguousRequestId = null;
        try {
            const uid = session?.user?.id || historyUserId || activeAuthUserId;
            if (uid) {
                localStorage.removeItem(pendingRequestKey(uid));
                localStorage.removeItem(pendingRequestKey(uid) + '_time');
            }
        } catch (error) {
            console.error('Could not clear pending credit request:', error);
        }
    }

    async function reconcilePendingRequest(session) {
        if (!session?.user?.id) return false;
        let requestId;
        try {
            requestId = ambiguousRequestId || localStorage.getItem(pendingRequestKey(session.user.id));
            if (!requestId) return false;
            const res = await fetch('/api/credits/reconcile', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
                body: JSON.stringify({ requestId }),
                signal: AbortSignal.timeout(10000)
            });
            if (!res.ok) throw new Error('History unavailable');
            const result = await res.json();
            if (['missing', 'settled', 'released'].includes(result.status)) {
                forgetPendingRequest(session);
                setStatus(result.status === 'missing' ? 'No reservation was recorded.' : `Previous request ${result.status}. Check your credit history for details.`);
                return false;
            }
            setStatus(`Credit reservation pending. If it persists, give support request ID ${requestId}.`);
        } catch {
            setStatus('Your previous request is awaiting confirmation. Check again when your credit history is available.');
        }
        return true;
    }

    async function requestJson(url, session, options = {}, retries = 1) {
        let lastError;
        for (let attempt = 0; attempt <= retries; attempt++) {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 35000);
            if (options.signal) {
                if (options.signal.aborted) {
                    clearTimeout(timeoutId);
                    controller.abort();
                } else {
                    options.signal.addEventListener('abort', () => controller.abort(), { once: true });
                }
            }
            try {
                const response = await fetch(url, {
                    ...options,
                    signal: controller.signal,
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: session?.access_token ? `Bearer ${session.access_token}` : '',
                        ...(options.headers || {})
                    }
                });
                clearTimeout(timeoutId);
                const payload = await response.json().catch(() => ({}));
                if (!response.ok) {
                    const error = new Error(publicChatNotice(payload.error) || 'The request could not be completed.');
                    error.status = response.status;
                    error.payload = payload;
                    if (response.status >= 400 && response.status < 500) {
                        throw error;
                    }
                    if (attempt < retries) {
                        await new Promise(r => setTimeout(r, 600 * (attempt + 1)));
                        continue;
                    }
                    throw error;
                }
                return payload;
            } catch (err) {
                clearTimeout(timeoutId);
                lastError = err;
                if (err?.name === 'AbortError' || (err?.status && err.status < 500)) {
                    throw err;
                }
                if (attempt < retries) {
                    await new Promise(r => setTimeout(r, 600 * (attempt + 1)));
                    continue;
                }
                throw err;
            }
        }
        throw lastError;
    }

    async function streamChatRequest(url, session, bodyObj, { signal, requestId, onStatus, onToken, onHeaders, stream = true } = {}) {
        const controller = new AbortController();
        // Bound strictly to pre-header connection only; cleared immediately on response
        // headers or first SSE chunk so a slow upstream first token never times out.
        let preHeaderTimer = setTimeout(() => controller.abort(), 60000);
        const clearPreHeaderTimer = () => {
            if (preHeaderTimer !== null) {
                clearTimeout(preHeaderTimer);
                preHeaderTimer = null;
            }
        };
        const onExternalAbort = () => controller.abort();
        if (signal) {
            if (signal.aborted) controller.abort();
            else signal.addEventListener('abort', onExternalAbort, { once: true });
        }

        try {
            let response;
            try {
                response = await fetch(url, {
                    method: 'POST',
                    signal: controller.signal,
                    headers: {
                        'Content-Type': 'application/json',
                        'Accept': stream ? 'text/event-stream, application/json' : 'application/json',
                        'Idempotency-Key': requestId,
                        Authorization: session?.access_token ? `Bearer ${session.access_token}` : ''
                    },
                    body: JSON.stringify({ ...bodyObj, requestId, stream })
                });
            } catch (netErr) {
                // The first request may already have redeemed a single-use token.
                // Reconcile its request ID instead of submitting that token again.
                if (bodyObj.turnstileToken || netErr?.name === 'AbortError' || signal?.aborted || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
                    throw netErr;
                }
                await new Promise(r => setTimeout(r, 350));
                response = await fetch(url, {
                    method: 'POST',
                    signal: controller.signal,
                    headers: {
                        'Content-Type': 'application/json',
                        'Accept': stream ? 'text/event-stream, application/json' : 'application/json',
                        'Idempotency-Key': requestId,
                        Authorization: session?.access_token ? `Bearer ${session.access_token}` : ''
                    },
                    body: JSON.stringify({ ...bodyObj, requestId, stream })
                });
            }
            // Headers received: permanently cancel all fallback timers for this stream.
            clearPreHeaderTimer();

            const contentType = (response.headers.get('Content-Type') || '').toLowerCase();
            if (!response.ok) {
                const payload = await response.json().catch(() => ({}));
                const error = new Error(publicChatNotice(payload.error) || 'The request could not be completed.');
                error.status = response.status;
                error.payload = payload;
                throw error;
            }

            onHeaders?.();
            if (contentType.includes('text/event-stream') && response.body) {
                const reader = response.body.getReader();
                const decoder = new TextDecoder();
                let buffer = '';
                let currentEvent = 'message';
                let finalResult = null;
                let streamErrorPayload = null;
                let receivedText = false;

                const dispatchEvent = (evtName, rawData) => {
                    if (!rawData || finalResult || streamErrorPayload) return;
                    let parsedData;
                    try { parsedData = JSON.parse(rawData); } catch { return; }
                    if (evtName === 'status') {
                        onStatus?.(parsedData);
                    } else if (evtName === 'token') {
                        if (typeof parsedData.text === 'string' && parsedData.text.length > 0) {
                            receivedText ||= Boolean(parsedData.text.trim());
                            onToken?.(parsedData.text);
                        }
                    } else if (evtName === 'done') {
                        finalResult = parsedData;
                    } else if (evtName === 'error') {
                        streamErrorPayload = parsedData;
                    }
                };

                try {
                    while (true) {
                        const { value, done } = await readStreamChunk(reader) // r98 S-a read-idle bound;
                        if (done) {
                            buffer += decoder.decode();
                            if (buffer.trim()) {
                                buffer += '\n';
                            }
                        } else {
                            clearPreHeaderTimer();
                            buffer += decoder.decode(value, { stream: true });
                        }
                        let nlIdx;
                        while ((nlIdx = buffer.indexOf('\n')) !== -1) {
                            const line = buffer.slice(0, nlIdx).replace(/\r$/, '');
                            buffer = buffer.slice(nlIdx + 1);
                            if (line === '') {
                                currentEvent = 'message';
                            } else if (line.startsWith('event:')) {
                                currentEvent = line.slice(6).trim() || 'message';
                            } else if (line.startsWith('data:')) {
                                dispatchEvent(currentEvent, line.slice(5).trim());
                            }
                        }
                        // The terminal SSE event is authoritative even if a proxy keeps the connection open.
                        if (finalResult || streamErrorPayload) {
                            if (!done) void reader.cancel().catch(() => {});
                            break;
                        }
                        if (done) break;
                    }
                } finally {
                    reader.releaseLock();
                }

                if (streamErrorPayload) {
                    const err = new Error(publicChatNotice(streamErrorPayload.error) || 'Streaming error occurred.');
                    err.status = Number.isInteger(streamErrorPayload.status) ? streamErrorPayload.status : 502;
                    err.payload = streamErrorPayload;
                    throw err;
                }
                if (finalResult && (receivedText || finalResult.reply?.trim() || finalResult.imageDataUrl)) {
                    return finalResult;
                }
                throw new Error('Stream ended before completion.');
            }

            const jsonPayload = await response.json().catch(() => ({}));
            if (!jsonPayload?.reply && !jsonPayload?.imageDataUrl) throw new Error('The response was incomplete.');
            return jsonPayload;
        } catch (error) {
            if (controller.signal.aborted && !signal?.aborted) {
                throw new Error('Could not reach Jevexa AI in time. Please try again.');
            }
            throw error;
        } finally {
            clearPreHeaderTimer();
            if (signal) signal.removeEventListener('abort', onExternalAbort);
        }
    }

    function getGuestChatTriesUsed() {
        try {
            const raw = localStorage.getItem(GUEST_CHAT_TRIES_KEY);
            if (!raw) return 0;
            const parsed = JSON.parse(raw);
            // Legacy plain-number values had no expiry; treat as expired.
            if (!parsed || typeof parsed !== 'object' || !parsed.startedAt) return 0;
            if (Date.now() - Number(parsed.startedAt) >= GUEST_CHAT_WINDOW_MS) return 0;
            return Math.max(0, Math.min(GUEST_CHAT_MAX_TRIES, Number(parsed.count) || 0));
        } catch (_) { return 0; }
    }

    function setGuestChatTriesUsed(count, { resetWindow = false } = {}) {
        const clamped = Math.max(0, Math.min(GUEST_CHAT_MAX_TRIES, Number(count) || 0));
        try {
            let startedAt = Date.now();
            if (!resetWindow) {
                try {
                    const prev = JSON.parse(localStorage.getItem(GUEST_CHAT_TRIES_KEY) || 'null');
                    if (prev?.startedAt && Date.now() - Number(prev.startedAt) < GUEST_CHAT_WINDOW_MS) startedAt = Number(prev.startedAt);
                } catch (_) {}
            }
            localStorage.setItem(GUEST_CHAT_TRIES_KEY, JSON.stringify({ count: clamped, startedAt }));
        } catch (_) {}
        renderGuestChatIndicator();
        return clamped;
    }

    function renderGuestChatIndicator() {
        const promptText = document.getElementById('chatGuestTryText');
        const used = getGuestChatTriesUsed();
        const rem = Math.max(0, GUEST_CHAT_MAX_TRIES - used);
        if (promptText) {
            promptText.title = 'Guest preview is limited to 3 free AI Chat tries per 24 hours. The timer starts with the first try.';
            // r171: the count lives in ONE place. Before the first
            // message it is this prompt row; once the conversation has
            // started the meta line under the latest reply carries it,
            // so the prompt row keeps only the sign-in prompt text.
            const conversationStarted = conversation.some(m => m?.role === 'user' || m?.role === 'assistant')
                || document.getElementById('chatEmptyState')?.hidden === true;
            promptText.textContent = conversationStarted
                ? 'Free preview'
                : rem > 0
                    ? `Free preview: ${rem} of ${GUEST_CHAT_MAX_TRIES} guest tries left`
                    : 'Free guest tries used (3/3) · Tries reset after 24 hours, or sign up free for 100 welcome credits';
        }
    }

    async function syncGuestChatIndicator() {
        renderGuestChatIndicator();
        // Server IP quota is authoritative; localStorage can desync when
        // one store is cleared or expires before the other.
        try {
            const statusPayload = typeof window.JEVEXA_GET_GUEST_STATUS === 'function'
                ? await window.JEVEXA_GET_GUEST_STATUS()
                : await (async () => {
                    const statusRes = await fetch('/api/guest/status', { headers: { 'Accept': 'application/json' } });
                    return statusRes.ok ? await statusRes.json().catch(() => null) : null;
                })();
            const serverUsed = statusPayload?.chat?.triesUsed;
            if (Number.isFinite(serverUsed) && serverUsed !== getGuestChatTriesUsed()) {
                // r150: a lower server count means the window reset —
                // restart the local window so the indicator cannot
                // under-report tries until reload.
                setGuestChatTriesUsed(serverUsed, { resetWindow: serverUsed < getGuestChatTriesUsed() });
            } else {
                renderGuestChatIndicator();
            }
        } catch (_) { /* offline: keep local counter */ }
    }
    if (!getPersistedUserId()) void syncGuestChatIndicator();
    // r150: refresh the guest indicator when returning to the tab and
    // periodically, so a server-side reset shows without a reload.
    const refreshGuestIndicatorIfGuest = () => {
        if (!activeAuthUserId && !getPersistedUserId()
            && (!document.visibilityState || document.visibilityState === 'visible')) {
            void syncGuestChatIndicator();
        }
    };
    window.addEventListener('focus', refreshGuestIndicatorIfGuest);
    document.addEventListener('visibilitychange', refreshGuestIndicatorIfGuest);
    setInterval(refreshGuestIndicatorIfGuest, 60000);

    let sendWaitingForIntake = false;
    async function handleSend(options = {}) {
        const started = performance.now();
        if (isSendingRef.current || sending || sendWaitingForIntake) {
            return;
        }
        // r150 (CB-M3): a send during attachment intake waits for the
        // read to finish (honest status) instead of sending without the
        // files and attaching them to the next message.
        if (attachmentIntakePending > 0) {
            sendWaitingForIntake = true;
            setStatus(chatT('Attaching file(s)…'));
            try { await attachmentIntakeQueue; } catch (_) {}
            sendWaitingForIntake = false;
            if (isSendingRef.current || sending) return;
        }
        // r150: guest tries refresh from the server before a limit block,
        // so a reset window is honoured without a reload.
        if (!getCachedFreshSession() && !getPersistedUserId()
            && getGuestChatTriesUsed() >= GUEST_CHAT_MAX_TRIES) {
            await syncGuestChatIndicator();
            if (isSendingRef.current || sending) return;
        }
        const text = input?.value.trim();
        if (!text && pendingAttachments.length === 0) return;
        if (text.length > 12000) {
            // Matches the server 413 limit; fail here with the draft kept
            // instead of after an optimistic bubble (C7).
            setStatus('Your message is too long (12,000 characters maximum). Please shorten it.', true);
            input?.focus();
            return;
        }

        const explicitImage = pendingImageRequest;
        pendingImageRequest = null;
        if (explicitImage) {
            imageQuality = explicitImage.quality === 'quality' ? 'quality' : 'standard';
            imageAspectRatio = IMAGE_ASPECT_RATIOS.includes(explicitImage.aspectRatio) ? explicitImage.aspectRatio : '1:1';
            imageMode = true;
        }
        const isImageRequest = imageMode || detectClientImageIntent(text, pendingAttachments);
        const isLikelyImagePrompt = isImageRequest;
        const imageRequestQuality = imageQuality;
        const imageRequestAspect = imageAspectRatio;
        if (isImageRequest && !imageGenerationFlagOn()) {
            showImageComingSoon();
            syncImagePickerUI();
            return;
        }
        if (isImageRequest) {
            // Guest/Free and locked-quality gates run BEFORE the
            // optimistic bubble and any guest-try accounting.
            if (!getCachedFreshSession() && !getPersistedUserId()) {
                showImageUpgrade(imageRequestQuality);
                syncImagePickerUI();
                return;
            }
            if (currentPlanKnown && !imagePlanEligible(imageRequestQuality)) {
                showImageUpgrade(imageRequestQuality);
                syncImagePickerUI();
                return;
            }
        }

        if (!getChatbotOnlineState()) {
            setStatus('You are currently offline. Please check your internet connection before sending.', true);
            if (typeof window.showToast === 'function') {
                window.showToast('⚠️ You are currently offline. Please reconnect to send messages.');
            }
            window.JEVEXA_CONNECTIVITY?.checkNow?.({ notifyToast: false });
            return;
        }

        // Fast-path: read cached fresh auth session synchronously so we commit the
        // optimistic user bubble, clear the composer, and show the thinking indicator
        // in the SAME synchronous tick (<16ms) before any async auth/Turnstile work.
        let session = getCachedFreshSession();
        const rawAttachments = pendingAttachments.map(item => ({ ...item }));
        const hasPersistedUser = Boolean(session || getPersistedUserId());

        // Synchronous pre-flight gates before committing an optimistic bubble:
        if (session) {
            const isPaidNow = isPaidPlanActive();
            if (!isPaidNow && rawAttachments.some(item => !item.type.startsWith('image/'))) {
                setStatus('PDF and ZIP uploads require a Paid plan. Upgrade to unlock document and archive files.', true);
                if (typeof window.JEVEXA_SHOW_UPGRADE_MODAL === 'function') {
                    window.JEVEXA_SHOW_UPGRADE_MODAL('Lite', 'PDF & ZIP file uploads', attachButton);
                }
                return;
            }
        } else if (!hasPersistedUser) {
            const triesUsedNow = getGuestChatTriesUsed();
            const isPaidFeatureNow = (tierSelect?.value && tierSelect.value !== 'lite') || rawAttachments.length > 0 || Boolean(webSearchEnabled);
            if (triesUsedNow >= GUEST_CHAT_MAX_TRIES || isPaidFeatureNow) {
                if (typeof window.storePendingServiceIntent === 'function') {
                    window.storePendingServiceIntent('chatbot');
                }
                const promptMsg = isPaidFeatureNow && triesUsedNow < GUEST_CHAT_MAX_TRIES
                    ? 'Sign in or create a free account for 100 credits to use attachments or higher engines. Live Web Search requires Pro, Max, or Ultra (+6 credits per search query).'
                    : 'You have used all 3 free guest chat tries! Create a free account for 100 welcome credits.';
                if (typeof window.showToast === 'function') window.showToast(promptMsg);
                setStatus(promptMsg, true);
                if (typeof window.openAuthModal === 'function') window.openAuthModal('signup');
                else if (typeof window.openLogin === 'function') window.openLogin();
                return;
            }
        }

        clearTurnstileNotice();

        // Edit/regenerate truncation runs ONLY here, after every
        // synchronous send guard above has accepted the send. A blocked
        // send (offline, guest limit, paid-feature gate, image gate)
        // therefore never deletes the existing conversation (C1).
        if (typeof options.onAccepted === 'function') options.onAccepted();

        // --- SYNCHRONOUS OPTIMISTIC SEND COMMIT (same tick, zero awaits) ---
        const attachments = rawAttachments;
        const displayText = text || `Attached: ${attachments.map(item => item.name).join(', ')}`;
        // r150 (CB-M2): retry resends the ORIGINAL text (empty for an
        // attachment-only message) plus its attachments — never the
        // literal "Attached: <filename>" display fallback.
        const retryPromptText = text;
        // r150: forged/over-plan tier is clamped at send (known plan);
        // unknown plan defers to the server gate.
        const selectedTier = clampTierToMaximum(tierSelect?.value || 'lite', maximumChatTier, planLookupUnknown());
        if (tierSelect && tierSelect.value !== selectedTier) {
            tierSelect.value = selectedTier;
            currentTier = selectedTier;
            updateSelectorDisplay('tier');
        }
        const storedAttMeta = attachments.map(att => ({
            fileName: att.name,
            mimeType: att.type,
            sizeBytes: att.size || 0,
            category: att.type === 'application/pdf' ? 'pdf' : (att.type?.startsWith('image/') ? 'image' : 'export')
        }));
        const optimisticAttMeta = attachments.map(att => ({
            fileName: att.name,
            mimeType: att.type,
            sizeBytes: att.size || 0,
            category: att.type === 'application/pdf' ? 'pdf' : (att.type?.startsWith('image/') ? 'image' : 'export'),
            ...(att.type?.startsWith('image/') && isValidGeneratedImageDataUrl(att.data) ? { previewUrl: att.data } : {})
        }));
        const requestId = createRequestId();
        const timing = { submitMs: 0 };
        const elapsed = () => Math.round(performance.now() - started);
        const debugTimingEnabled = (() => {
            try {
                return Boolean(
                    window.JEVEXA_DEBUG_CHAT === true
                    || localStorage.getItem('jevexa_debug') === '1'
                    || /[?&]debug=1\b/.test(location.search)
                );
            } catch {
                return false;
            }
        })();
        const logPhase = (phase, ms = elapsed()) => {
            timing[phase] = ms;
            try { window.__JEVEXA_LAST_CHAT_TIMING = { ...timing }; } catch (_) {}
            if (debugTimingEnabled) {
                console.debug('[jevexa-chat-timing]', phase, `${ms}ms`, { requestId });
            }
        };
        const preferences = { thinkingLevel: (() => { const v = canonicalThinkingPref(thinkingSelect?.value); return thinkingOrder.indexOf(v) <= thinkingOrder.indexOf(maximumThinkingLevel) ? v : maximumThinkingLevel; })(), webSearch: webSearchEnabled, stream: chatCustomSettings.streamReplies !== false };
        const userMeta = {
            clientId: requestId,
            createdAt: Date.now(),
            sendStatus: 'sending',
            retryPrompt: retryPromptText,
            ...(isImageRequest ? { imageMode: true, imageQuality: imageRequestQuality, imageAspectRatio: imageRequestAspect } : {}),
            ...(storedAttMeta.length > 0 ? { attachments: storedAttMeta } : {})
        };

        // Lock synchronously right away so rapid double-Enter never double-submits
        setSendingLock(true);
        activeChatRequestId = requestId;
        userScrolledUpDuringStream = false;
        if (sendButton) {
            sendButton.disabled = false;
            sendButton.classList.add('chat-stop-btn');
            sendButton.setAttribute('aria-label', 'Stop generation');
            sendButton.title = 'Stop generation';
            sendButton.innerHTML = STOP_ICON_SVG;
        }
        // Keep focus and allow drafting while the submission lock guards Enter.
        if (attachButton) attachButton.disabled = true;

        // Clear composer & reset textarea height immediately
        if (input) {
            input.value = '';
            input.style.height = '';
            input.closest('.chat-composer-dock')?.classList.remove('is-multiline');
        }
        clearChatDraft();
        try { localStorage.removeItem(draftKey(historyUserId || activeAuthUserId || getPersistedUserId(), null)); } catch (_) {}
        // Final-master: snapshot attachments so a failed send restores
        // them instead of silently discarding the user's files.
        const attachmentsSnapshot = pendingAttachments.slice();
        if (attachmentsSnapshot.length) retryAttachmentDrafts.set(requestId, attachmentsSnapshot.slice());
        pendingAttachments.length = 0;
        if (rawAttachments.length) renderAttachments();
        // setStatus below updates the estimate even for text-only messages.

        // Append optimistic user message bubble immediately with status: "sending"
        conversation.push({
            role: 'user',
            text: displayText,
            meta: userMeta
        });
        trimConversationToMax(100);
        const userMsgIndex = conversation.length - 1;
        appendMessage(displayText, true, userMsgIndex, {
            createdAt: userMeta.createdAt,
            sendStatus: 'sending',
            retryPrompt: retryPromptText,
            ...(optimisticAttMeta.length > 0 ? { attachments: optimisticAttMeta } : {})
        }, { skipScroll: true });

        timing.insertMs = elapsed();
        requestAnimationFrame(() => { timing.frameMs = elapsed(); });
        const showDispatch = () => {
            clearTurnstileNotice();
            // r125: token acquired + request dispatching — verifying phase
            // ends everywhere at once (pill, notice, footer status).
            const typingEl = document.getElementById('typingMsg');
            if (typingEl?.dataset.phase === 'verifying') {
                typingEl.dataset.phase = 'thinking';
                setLiveStatusText(webSearchEnabled && isWebSearchAllowed() ? 'Searching the web...' : 'Thinking...',
                    webSearchEnabled && isWebSearchAllowed() ? 'fa-globe' : 'fa-brain');
            }
            setStatus(formatMinimalStatus({ tier: selectedTier, webSearch: Boolean(isWebSearchAllowed() && webSearchEnabled) }));
            logPhase('fetchStart');
            timing.dispatchMs = timing.fetchStart;
        };
        const acknowledge = () => {
            if (conversation[userMsgIndex]?.meta?.clientId !== requestId) return;
            logPhase('firstByte');
            timing.headersMs = timing.firstByte - timing.dispatchMs;
            // Server acknowledged: only now may the pill say Generating.
            const typingEl = document.getElementById('typingMsg');
            if (typingEl) typingEl.dataset.phase = 'generating';
            setLiveStatusText('Generating response...', 'fa-wand-magic-sparkles');
            setUserMessageSendStatus(userMsgIndex, 'sent');
        };
        const reportTiming = server => {
            timing.totalMs = elapsed();
            const el = document.getElementById('chatLatency');
            if (!el) return;
            const t = (text) => window.JEVEXA_I18N?.t ? window.JEVEXA_I18N.t(text) : text;
            const phaseLabel = (key) => {
                const words = key.replace(/Ms$/, '').replace(/[A-Z]/g, c => ' ' + c.toLowerCase()).trim();
                return words.split(' ').map(word => t(word)).join(' ');
            };
            el.textContent = `${t('Last request on this page')}: ` + Object.entries({ ...timing, ...server })
                .filter(([, value]) => Number.isFinite(value))
                .map(([key, value]) => phaseLabel(key) + ' ' + value + ' ms').join(' · ');
        };

        // Show lightweight thinking / image-progress indicator in the same tick
        if (isLikelyImagePrompt) {
            showImageProgressCard(displayText, imageRequestAspect);
        } else {
            showTyping({ skipScroll: true, phase: 'thinking' });
        }
        // Coalesce scroll-to-bottom into the next paint frame to avoid forced sync reflow before fetch dispatch
        if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => scrollChatToBottom(true));
        } else {
            scrollChatToBottom(true);
        }
        setStatus(formatMinimalStatus({ tier: selectedTier, webSearch: Boolean(isWebSearchAllowed() && webSearchEnabled) }));

        const restoreDraftIfEmpty = () => {
            // The failed bubble keeps the message with its own Retry button,
            // so the text must NOT also be copied back into the composer
            // (audit 2026-12-25: message appeared in both places). Only
            // restore when no failed bubble holds it.
            const failedBubble = messages?.querySelector(
                `.message.user.is-failed[data-message-index="${userMsgIndex}"]`);
            if (failedBubble) return;
            if (input && !input.value.trim() && text) {
                input.value = text;
                input.style.height = '';
                resizeChatInput();
                updateComposerCreditEstimate();
            }
        };
        // Image failures restore the draft AND explicit image mode so a
        // resend is an image request again (not prompt sniffing), even
        // though the failed bubble also holds the message.
        const restoreAttachments = () => {
            if (attachmentsSnapshot.length && pendingAttachments.length === 0) {
                pendingAttachments.push(...attachmentsSnapshot);
                renderAttachments();
            }
        };
        const restoreImageDraft = () => {
            restoreAttachments();
            if (!isImageRequest) { restoreDraftIfEmpty(); return; }
            imageMode = true;
            imageQuality = imageRequestQuality;
            imageAspectRatio = imageRequestAspect;
            if (input && !input.value.trim() && text) {
                input.value = text;
                input.style.height = '';
                resizeChatInput();
            }
            syncImagePickerUI();
        };

        const releaseComposerLock = () => {
            if (activeChatRequestId && activeChatRequestId !== requestId) return;
            activeChatRequestId = null;
            setSendingLock(false);
            if (sendButton) {
                sendButton.classList.remove('chat-stop-btn');
                sendButton.setAttribute('aria-label', 'Send message');
                sendButton.title = 'Send message';
                sendButton.innerHTML = SEND_ICON_SVG;
            }
            if (input) {
                input.disabled = false;
                const modalOpen = document.querySelector('#chatCustomizationModal.open, #chatConfirmModal.open');
                const chatOpen = document.getElementById('chatbotWindow')?.classList.contains('open');
                const focusInChat = !document.activeElement || document.activeElement === document.body
                    || document.getElementById('chatbotWindow')?.contains(document.activeElement);
                if (chatOpen && !modalOpen && focusInChat) refocusChatInputIfKeyboardOpen();
            }
            if (attachButton) attachButton.disabled = false;
            updateSendButtonState();
        };

        // Finish the input event before preparing history, serialization and network I/O.
        // A microtask runs before paint without adding a timer or a network round trip.
        await Promise.resolve();
        if (activeChatRequestId !== requestId) return;

        // Resolve session asynchronously ONLY if cache was cold (bubble is already painted!)
        if (!session) {
            try {
                session = await getSession();
            } catch {
                session = null;
            }
        }
        // r98o: a signed-in user (persisted identity/plan on screen) whose
        // token expired must NEVER fall into the guest-tries path. Refresh
        // once; if that fails, ask to sign in again — not "guest tries used".
        if (!session && hasPersistedUser) {
            // Silent refresh first (stored refresh token). Only a truly
            // invalid refresh token reaches the sign-in prompt below.
            try {
                const refreshed = await window.JEVEXA_REFRESH_SESSION?.();
                if (refreshed?.access_token) {
                    session = refreshed;
                    cacheAuthSession(session);
                    window.JEVEXA_SYNC_CHAT_AUTH?.(session.user, session);
                    void refreshDisplayedCredits?.();
                }
            } catch (_) {}
            if (!session) {
                removeTyping();
                removeImageProgressCard();
                // Preserve the draft for one-tap send after sign-in and
                // clear the stale signed-in UI (plan/credits/profile).
                try { sessionStorage.setItem('jevexa_pending_chat_prompt', text || retryPromptText || ''); } catch (_) {}
                if (window.JEVEXA_LAST_AUTH_FAILURE === 'unavailable') {
                    window.JEVEXA_CLEAR_AUTH_UI_UNAVAILABLE?.();
                } else {
                    window.JEVEXA_CLEAR_STALE_AUTH?.();
                }
                const promptMsg = window.JEVEXA_LAST_AUTH_FAILURE === 'unavailable'
                    ? 'Could not verify your sign-in (connection problem). Your message is saved — reconnect and tap send.'
                    : 'Your sign-in session expired. Sign in again — your message is saved and ready to send.';
                setUserMessageSendStatus(userMsgIndex, 'failed', { errorText: promptMsg, retryPrompt: retryPromptText });
                restoreImageDraft();
                if (input && text) { input.value = text; resizeChatInput(); }
                if (typeof window.showToast === 'function') window.showToast(promptMsg);
                setStatus(promptMsg, true);
                releaseComposerLock();
                if (typeof window.openAuthModal === 'function') window.openAuthModal('login');
                else if (typeof window.openLogin === 'function') window.openLogin();
                return;
            }
        }

        if (activeChatRequestId !== requestId) return;
        if (!session) {
            const triesUsed = getGuestChatTriesUsed();
            const isPaidFeature = (selectedTier !== 'lite') || attachments.length > 0 || Boolean(webSearchEnabled);
            if (triesUsed >= GUEST_CHAT_MAX_TRIES || isPaidFeature) {
                removeTyping();
                removeImageProgressCard();
                const promptMsg = isPaidFeature && triesUsed < GUEST_CHAT_MAX_TRIES
                    ? 'Sign in or create a free account for 100 credits to use attachments or higher engines. Live Web Search requires Pro, Max, or Ultra (+6 credits per search query).'
                    : 'You have used all 3 free guest chat tries! Create a free account for 100 welcome credits.';
                setUserMessageSendStatus(userMsgIndex, 'failed', { errorText: promptMsg, retryPrompt: retryPromptText });
                restoreImageDraft();
                if (typeof window.storePendingServiceIntent === 'function') {
                    window.storePendingServiceIntent('chatbot');
                }
                if (typeof window.showToast === 'function') window.showToast(promptMsg);
                setStatus(promptMsg, true);
                releaseComposerLock();
                if (typeof window.openAuthModal === 'function') window.openAuthModal('signup');
                else if (typeof window.openLogin === 'function') window.openLogin();
                return;
            }

            // Bounded guest preview request via /api/guest/chat (no credits charged)
            const guestHistory = conversation.slice(0, userMsgIndex).filter(m => !m.meta?.sendStatus)
                .slice(-4).map(m => ({ role: m.role, text: m.text }));

            const guestCtrl = new AbortController();
            activeChatAbortController = guestCtrl;
            activeChatRequestId = requestId;
            let guestTimer = null;
            let guestStreamBubble = null;
            let guestStreamText = '';
            let guestStreamRaf = null;
            let guestLastRenderAt = 0;
            const clearGuestTimer = () => {
                if (guestTimer !== null) {
                    clearTimeout(guestTimer);
                    guestTimer = null;
                }
            };
            const clearGuestStream = (removeBubble = false) => {
                if (guestStreamRaf !== null) {
                    cancelAnimationFrame(guestStreamRaf);
                    clearTimeout(guestStreamRaf);
                    guestStreamRaf = null;
                }
                if (removeBubble && guestStreamBubble?.row?.isConnected) guestStreamBubble.row.remove();
                guestStreamBubble = null;
                guestStreamText = '';
            };
            const finalizeGuestStream = () => {
                clearGuestStream(true);
                if (activeStreamFinalizeFn === finalizeGuestStream) activeStreamFinalizeFn = null;
            };
            activeStreamFinalizeFn = finalizeGuestStream;
            const renderGuestStream = (final = false) => {
                if (!guestStreamBubble) return;
                guestStreamBubble.body.innerHTML = renderMarkdown(guestStreamText, { streaming: !final });
                if (chatCustomSettings.autoScroll !== false && !userScrolledUpDuringStream) scrollChatToBottom(false);
            };
            const readGuestResponse = async (response) => {
                const contentType = (response.headers.get('Content-Type') || '').toLowerCase();
                if (!contentType.includes('text/event-stream') || !response.body) {
                    return { payload: await response.json().catch(() => ({})), streamError: false };
                }

                const reader = response.body.getReader();
                const decoder = new TextDecoder();
                let buffer = '';
                let currentEvent = 'message';
                let payload = null;
                let streamError = false;
                const dispatch = (eventName, rawData) => {
                    if (!rawData || payload) return;
                    let data;
                    try { data = JSON.parse(rawData); } catch { return; }
                    if (eventName === 'token' && typeof data.text === 'string' && data.text) {
                        if (!guestStreamBubble) {
                            removeTyping();
                            setUserMessageSendStatus(userMsgIndex, 'sent');
                            setStatus(formatMinimalStatus({ tier: 'lite' }));
                            guestStreamBubble = createStreamingMessageRow(conversation.length);
                        }
                        guestStreamText += data.text;
                        if (guestStreamText === data.text) { guestLastRenderAt = Date.now(); renderGuestStream(); }
                        else if (guestStreamRaf === null) {
                            // C13: same ~20fps coalescing as auth streaming.
                            const wait = Math.max(0, 50 - (Date.now() - guestLastRenderAt));
                            guestStreamRaf = setTimeout(() => {
                                guestStreamRaf = requestAnimationFrame(() => {
                                    guestStreamRaf = null;
                                    guestLastRenderAt = Date.now();
                                    renderGuestStream();
                                });
                            }, wait);
                        }
                    } else if (eventName === 'done') {
                        payload = data;
                    } else if (eventName === 'error') {
                        payload = data;
                        streamError = true;
                    }
                };

                try {
                    while (true) {
                        const { value, done } = await readStreamChunk(reader) // r98 S-a read-idle bound;
                        if (done) {
                            buffer += decoder.decode();
                            if (buffer.trim()) buffer += '\n';
                        } else {
                            buffer += decoder.decode(value, { stream: true });
                        }
                        let newline;
                        while ((newline = buffer.indexOf('\n')) !== -1) {
                            const line = buffer.slice(0, newline).replace(/\r$/, '');
                            buffer = buffer.slice(newline + 1);
                            if (!line) {
                                currentEvent = 'message';
                            } else if (line.startsWith('event:')) {
                                currentEvent = line.slice(6).trim() || 'message';
                            } else if (line.startsWith('data:')) {
                                dispatch(currentEvent, line.slice(5).trim());
                            }
                        }
                        if (payload || done) {
                            if (!done) void reader.cancel().catch(() => {});
                            break;
                        }
                    }
                } finally {
                    reader.releaseLock();
                }
                if (!payload) throw new Error('The AI response was incomplete. Please try again.');
                return { payload, streamError };
            };
            try {
                const needsCheck = window.JEVEXA_SUPABASE_CONFIG?.turnstileEnabled === true;
                const postGuest = async (token) => {
                    clearGuestTimer();
                    guestTimer = setTimeout(() => guestCtrl.abort(), 60000);
                    showDispatch();
                    const response = await fetch('/api/guest/chat', {
                        method: 'POST',
                        signal: guestCtrl.signal,
                        headers: {
                            'Content-Type': 'application/json',
                            'Accept': 'text/event-stream, application/json',
                            'Idempotency-Key': requestId
                        },
                        body: JSON.stringify({ message: text, history: guestHistory, requestId, stream: true, thinkingLevel: preferences.thinkingLevel, customSettings: (() => { const s = getActiveCustomSettings(); return { language: s.language, tone: s.tone, behavior: s.behavior, codeDepth: s.codeDepth }; })(), clientContext: chatClientContext(), ...(token ? { turnstileToken: token } : {}) })
                    });
                    if (response.ok) acknowledge();
                    return response;
                };
                // r98 (M6): token BEFORE the first POST (bounded prewarm
                // await, then explicit check). A failure here throws into
                // the catch below: message kept, guest try NOT consumed
                // (tries only increment on a successful payload), honest
                // security notice + Retry. The guest request timer starts
                // inside postGuest, so check time never eats it.
                const turnstileToken = needsCheck
                    ? await acquireChatTurnstileToken(guestCtrl.signal)
                    : undefined;
                if (guestCtrl.signal.aborted || activeChatRequestId !== requestId) return;
                let res = await postGuest(turnstileToken);
                if (activeChatRequestId !== requestId) return;
                let { payload, streamError } = await readGuestResponse(res);
                // Single silent retry ONLY if the server actually returns 403 turnstile_failed.
                if ((res.status === 403 || streamError) && payload?.code === 'turnstile_failed' && needsCheck && !guestCtrl.signal.aborted) {
                    clearGuestTimer();
                    const freshToken = await window.JEVEXA_REQUEST_TURNSTILE?.('chat', guestCtrl.signal);
                    if (guestCtrl.signal.aborted || activeChatRequestId !== requestId) return;
                    if (freshToken) {
                        clearGuestStream(true);
                        res = await postGuest(freshToken);
                        if (activeChatRequestId !== requestId) return;
                        ({ payload, streamError } = await readGuestResponse(res));
                    }
                }
                if (needsCheck && typeof window.JEVEXA_PREWARM_TURNSTILE === 'function') {
                    void window.JEVEXA_PREWARM_TURNSTILE('chat');
                    scheduleTurnstilePrewarmRefresh();
                }
                if (activeChatRequestId !== requestId) return;
                reportTiming(payload?.timing);
                removeTyping();
                removeImageProgressCard();
                if (!res.ok || streamError) {
                    if (payload?.code === 'guest_limit_reached') {
                        clearGuestStream(true);
                        setGuestChatTriesUsed(GUEST_CHAT_MAX_TRIES);
                        window.JEVEXA_SET_GUEST_TOOL_COUNT?.('chat', GUEST_CHAT_MAX_TRIES);
                        if (typeof window.storePendingServiceIntent === 'function') window.storePendingServiceIntent('chatbot');
                        const limitMsg = publicChatNotice(payload.error) || 'Free guest tries used! Sign up free for 100 welcome credits.';
                        setUserMessageSendStatus(userMsgIndex, 'failed', { errorText: limitMsg, retryPrompt: retryPromptText });
                        restoreImageDraft();
                        setStatus(limitMsg, true);
                        window.openAuthModal?.('signup');
                        return;
                    }
                    const guestErr = new Error(publicChatNotice(payload.error) || 'Could not reach AI assistant right now.');
                    guestErr.status = Number.isInteger(payload?.status) ? payload.status : res.status;
                    guestErr.payload = payload;
                    throw guestErr;
                }
                const replyText = typeof payload?.reply === 'string' ? payload.reply.trim() : guestStreamText.trim();
                if (!replyText) throw new Error('The AI response was incomplete. Please try again.');
                setUserMessageSendStatus(userMsgIndex, 'sent');
                const nextUsed = setGuestChatTriesUsed(Number.isFinite(payload.triesUsed) ? payload.triesUsed : triesUsed + 1);
                window.JEVEXA_SET_GUEST_TOOL_COUNT?.('chat', nextUsed);
                const rem = Math.max(0, GUEST_CHAT_MAX_TRIES - nextUsed);
                const guestNote = rem > 0
                    ? `${rem} free ${rem === 1 ? 'try' : 'tries'} left`
                    : 'Last free try used';
                const botMeta = {
                    tier: 'lite', modelName: 'Jevexa Fast', creditsUsed: 0, note: guestNote,
                    ...(typeof payload?.thinkingLevel === 'string' && payload.thinkingLevel
                        ? { thinkingLevel: payload.thinkingLevel } : {}),
                    ...(typeof payload?.notice === 'string' && payload.notice.trim()
                        ? { notice: publicChatNotice(payload.notice.trim()) } : {}),
                    ...(Array.isArray(payload?.degradedCapabilities) && payload.degradedCapabilities.length
                        ? { degradedCapabilities: payload.degradedCapabilities } : {}),
                    ...(payload?.reasoningStatus ? { reasoningStatus: payload.reasoningStatus } : {}),
                    ...(payload?.searchStatus ? { searchStatus: payload.searchStatus } : {}),
                    ...(payload?.appliedReasoning ? { appliedReasoning: payload.appliedReasoning } : {}),
                    ...(payload?.requestedThinkingLevel ? { requestedThinkingLevel: payload.requestedThinkingLevel } : {}),
                    ...(payload?.authorizedThinkingLevel ? { authorizedThinkingLevel: payload.authorizedThinkingLevel } : {}),
                    ...(Number.isFinite(payload?.attemptCount) ? { attemptCount: payload.attemptCount } : {})
                };
                conversation.push({ role: 'assistant', text: replyText, meta: botMeta });
                trimConversationToMax(100);
                if (guestStreamBubble) {
                    if (guestStreamRaf !== null) {
                        cancelAnimationFrame(guestStreamRaf);
                        guestStreamRaf = null;
                    }
                    guestStreamBubble.row.classList.remove('is-streaming');
                    guestStreamBubble.row.dataset.messageIndex = String(conversation.length - 1);
                    guestStreamBubble.body.innerHTML = renderMarkdown(replyText, { streaming: false });
                    applyBotMetaStatus(guestStreamBubble.content, botMeta);
                    (guestStreamBubble.col || guestStreamBubble.content).appendChild(buildBotActionButtons(botMeta));
                    if (chatCustomSettings.autoScroll !== false && !userScrolledUpDuringStream) scrollChatToBottom(false);
                } else {
                    appendMessage(replyText, false, conversation.length - 1, botMeta);
                }
                // r171: count shows once, in the meta line above; the
                // composer status is neutral like signed-in.
                setStatus(formatMinimalStatus({ tier: 'lite' }));
                playCompletionChime();
                if (chatCustomSettings.voiceAutoPlay && replyText) speakTextAloud(replyText, null, conversation.length - 1);
            } catch (err) {
                if (activeChatRequestId !== requestId) return;
                removeTyping();
                removeImageProgressCard();
                reportTiming();
                if (err?.name === 'AbortError' || guestCtrl.signal.aborted) {
                    clearGuestStream(true);
                    return;
                }
                clearGuestStream(true);
                const recoveryMessage = getChatRecoveryMessage(err, 'Guest preview unavailable. Please try again.');
                setUserMessageSendStatus(userMsgIndex, 'failed', { errorText: recoveryMessage, retryPrompt: retryPromptText });
                restoreImageDraft();
                const turnstileFailure = isTurnstileError(err);
                setStatus(recoveryMessage, !turnstileFailure);
                if (turnstileFailure) {
                    try { window.JEVEXA_RESET_TURNSTILE?.(); } catch (_) {}
                    // Diagnostic reason code only (e.g. timeout-or-duplicate,
                    // invalid-context) — never the token.
                    try { console.warn('[turnstile] guest chat failed', String(err?.payload?.reason || err?.turnstileErrorCode || err?.code || 'unknown').slice(0, 64)); } catch { /* ignore */ }
                    showTurnstileNotice(/sign in/i.test(recoveryMessage) ? recoveryMessage : `${recoveryMessage} You can also sign in free to continue.`);
                }
                else window.showToast?.(recoveryMessage);
            } finally {
                // r131: every guest terminal state clears a stale
                // verifying banner (cancel early-returns included);
                // a newer in-flight request owns the banner instead.
                if (!activeChatRequestId || activeChatRequestId === requestId) clearStaleVerifyingNotice();
                clearGuestTimer();
                clearGuestStream(false);
                if (activeStreamFinalizeFn === finalizeGuestStream) activeStreamFinalizeFn = null;
                if (activeChatAbortController === guestCtrl) {
                    activeChatAbortController = null;
                    activeChatRequestId = null;
                }
                releaseComposerLock();
            }
            return;
        }

        // Gate non-image attachments for signed-in session that hydrated after optimistic commit
        const isPaid = isPaidPlanActive();
        if (!isPaid && attachments.some(item => !item.type.startsWith('image/'))) {
            removeTyping();
            removeImageProgressCard();
            const gateMsg = 'PDF and ZIP uploads require a Paid plan. Upgrade to unlock document and archive files.';
            setUserMessageSendStatus(userMsgIndex, 'failed', { errorText: gateMsg, retryPrompt: retryPromptText });
            restoreImageDraft();
            setStatus(gateMsg, true);
            releaseComposerLock();
            if (typeof window.JEVEXA_SHOW_UPGRADE_MODAL === 'function') {
                window.JEVEXA_SHOW_UPGRADE_MODAL('Lite', 'PDF & ZIP file uploads', attachButton);
            }
            return;
        }

        // Guarantee active session and user ID
        historyUserId = session.user.id;
        activeAuthUserId = session.user.id;
        try {
            localStorage.removeItem(explicitNewChatKey(historyUserId));
        } catch (_) {}
        if (!input?.value) clearChatDraft(historyUserId);
        if (!activeChatId) {
            activeChatId = crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
            chatSessions.unshift({
                id: activeChatId,
                title: (text || 'New chat').slice(0, 48),
                updatedAt: Date.now(),
                pinned: false,
                messages: []
            });
        }
        try {
            localStorage.setItem(activeChatKey(historyUserId), activeChatId);
        } catch (_) {}

        // Defer synchronous localStorage serialization + single sidebar render until after the
        // optimistic bubble paints and /api/chat dispatches. Competing cloud PUT sync runs on
        // completion in persistConversation() so it never fights /api/chat for bandwidth.
        const activeSess = chatSessions.find(item => item.id === activeChatId);
        if (activeSess) {
            activeSess.messages = conversation.slice(-100).map(m => {
                if (m?.role === 'user' && m?.meta?.sendStatus) {
                    const cleanMeta = { ...m.meta };
                    delete cleanMeta.sendStatus;
                    delete cleanMeta.sendError;
                    delete cleanMeta.retryPrompt;
                    return { ...m, meta: cleanMeta };
                }
                return m;
            });
            activeSess.updatedAt = Date.now();
            if (!activeSess.title || activeSess.title === 'New chat') {
                activeSess.title = (text || 'New chat').slice(0, 48);
            }
            const deferPersist = () => {
                saveChatSessions({ render: false });
                renderChatHistory();
            };
            if (typeof window.setTimeout === 'function') window.setTimeout(deferPersist, 0);
            else deferPersist();
        } else {
            renderChatHistory();
        }

        // Only reconcile when a pending/interrupted credit request key actually exists
        // (avoids an unnecessary async hop before /api/chat dispatch on normal sends).
        if (hasPendingCreditRequestKey(session.user.id)) {
            try {
                const pending = await reconcilePendingRequest(session);
                if (activeChatRequestId !== requestId) return;
                if (pending) {
                    removeTyping();
                    removeImageProgressCard();
                    setUserMessageSendStatus(userMsgIndex, 'failed', { errorText: 'Previous request still reconciling.', retryPrompt: retryPromptText });
                    restoreImageDraft();
                    releaseComposerLock();
                    return;
                }
            } catch (_) {}
        }

        if (activeChatRequestId !== requestId) return;
        // r98 (M6): the token is acquired just before dispatch (below),
        // after the credit gate and any uploads, so it is fresh and a
        // blocked send never wastes a single-use token. A prewarmed
        // token still makes that a 0ms synchronous consume.
        const turnstileEnabledNow = window.JEVEXA_SUPABASE_CONFIG?.turnstileEnabled === true;

        // Setup unique AbortController and RequestId for this exact send
        const currentAbortController = new AbortController();
        activeChatAbortController = currentAbortController;
        activeChatRequestId = requestId;

        // Storage-backed upload for large image/PDF attachments (P2-04).
        // Duplicate-click guard: handleSend's synchronous sending lock
        // (isSendingRef/sending, set before any await) already prevents a
        // second submit while uploads are in flight.
        const uploadedStoredRefs = [];
        let chatAttachments = attachments.map(att => ({
            name: att.name, type: att.type, size: att.size || 0, data: att.data || ''
        }));
        const largeAttachments = attachments.filter(att => needsStoredUpload(att));
        if (largeAttachments.length > 0) {
            const batchBytes = attachments.reduce((sum, att) => sum + (att.size || 0), 0);
            const storedByAttachment = new Map();
            try {
                setStatus('Uploading attached file(s)…');
                for (const att of largeAttachments) {
                    if (currentAbortController.signal.aborted || activeChatRequestId !== requestId) {
                        throw new Error('Upload cancelled.');
                    }
                    const storedRef = await uploadStoredChatAttachment(session, att, requestId, {
                        batchCount: attachments.length,
                        batchBytes,
                        signal: currentAbortController.signal
                    });
                    uploadedStoredRefs.push(storedRef);
                    storedByAttachment.set(att, storedRef);
                }
            } catch (uploadError) {
                await cleanupStoredChatUploads(session, uploadedStoredRefs);
                removeTyping();
                removeImageProgressCard();
                if (currentAbortController.signal.aborted || activeChatRequestId !== requestId) return;
                const uploadMsg = publicChatNotice(uploadError?.message) || 'Could not upload the attached file. Please try again.';
                setUserMessageSendStatus(userMsgIndex, 'failed', { errorText: uploadMsg, retryPrompt: retryPromptText });
                setStatus(uploadMsg, true);
                appendMessage(uploadMsg, false, -1, { isError: true, ephemeral: true, failedPrompt: displayText, createdAt: Date.now() });
                restoreImageDraft();
                if (activeChatAbortController === currentAbortController) activeChatAbortController = null;
                releaseComposerLock();
                await refreshDisplayedCredits();
                return;
            }
            chatAttachments = attachments.map(att => {
                const storedRef = storedByAttachment.get(att);
                return storedRef
                    ? {
                        name: storedRef.name || att.name,
                        type: storedRef.mimeType || att.type,
                        mimeType: storedRef.mimeType || att.type,
                        stored: true,
                        objectKey: storedRef.objectKey,
                        fileId: storedRef.fileId,
                        requestId: storedRef.requestId || requestId,
                        sizeBytes: storedRef.sizeBytes || att.size || 0
                    }
                    : { name: att.name, type: att.type, size: att.size || 0, data: att.data || '' };
            });
        }

        try {
            const planLimits = getUserPlanMemoryLimits();
            const historyForApi = conversation.slice(0, -1).slice(-planLimits.maxHistoryMessages)
                .filter(m => m.meta?.sendStatus !== 'failed')
                .map(({ role, text }) => ({ role, text }));
            const effectiveWebSearch = isWebSearchAllowed() && Boolean(preferences.webSearch);
            const chatPayload = {
                message: isImageRequest && !/^\/(?:image|img|imagine|draw|pic)\s+/i.test(text)
                    ? `/image ${text}` : text,
                ...(isImageRequest ? {
                    imageMode: true,
                    mode: 'image',
                    imageQuality: imageRequestQuality,
                    imageAspectRatio: imageRequestAspect,
                    aspectRatio: imageRequestAspect
                } : {}),
                tier: selectedTier,
                thinkingLevel: preferences.thinkingLevel,
                webSearch: effectiveWebSearch,
                attachments: chatAttachments,
                history: historyForApi,
                customSettings: getActiveCustomSettings(),
                clientContext: chatClientContext(),
                memories: getActiveMemoriesList()
            };

            // Fast-path: check cached balance synchronously instead of blocking /api/chat
            // behind serial /api/credits/quote + Supabase wallet roundtrips (~1.2s dead-pause).
            // The Worker enforces authoritative atomic credit reservation on /api/chat.
            const minRequiredFallback = isImageRequest ? imageQualityOption(imageRequestQuality).credits : 0.1;
            const cachedBalance = getCachedRemainingCredits();
            // r171: a first-turn Instant pure greeting is deterministic
            // and zero-credit on the server, so a zero cached balance
            // must not block it here. Mirror of the server gate; if this
            // ever drifts wider, the server reserve still decides.
            const isPureGreeting = selectedTier === 'lite'
                && preferences.thinkingLevel === 'instant'
                && !effectiveWebSearch
                && chatAttachments.length === 0
                && historyForApi.length === 0
                && /^(hi+|hello+|hey+|hola|buenos\s+d[ií]as|buenas\s+(?:tardes|noches)|hallo|guten\s+(?:morgen|tag|abend)|bonjour|bonsoir|salut|namaste|नमस्ते|सुप्रभात|good\s+(?:morning|afternoon|evening)|salam|aoa|assalam(?:\s*o\s*alaikum|u\s*alaikum)?|السلام علیکم|السلام عليكم|وعليكم السلام|وعلیکم السلام|سلام|مرحبا|أهلا|اهلا)[!.\s]*$/i.test(text.trim());
            if (!isPureGreeting && Number.isFinite(cachedBalance) && cachedBalance < minRequiredFallback) {
                removeTyping();
                removeImageProgressCard();
                const requiredPlanName = currentPlanKnown && currentUserPlan === 'free' ? 'Lite' : 'Pro';
                const warningMsg = chatT('Not enough credits for {engine}. This message needs at least {minimum} credits and your balance is {balance}. Add a Boost pack or upgrade your plan to continue — no credits were used.',
                    { engine: getEngineLabelWithMultiplier(selectedTier), minimum: minRequiredFallback, balance: cachedBalance });
                setUserMessageSendStatus(userMsgIndex, 'failed', { errorText: 'Insufficient credits.', retryPrompt: retryPromptText });
                setStatus(warningMsg, true);
                const shownWarning = isImageRequest
                    ? `${warningMsg} 0 credits charged — no credits were used.` : warningMsg;
                conversation.push({ role: 'assistant', text: shownWarning, meta: { isError: true, failedPrompt: displayText, createdAt: Date.now() } });
                trimConversationToMax(100);
                appendMessage(shownWarning, false, conversation.length - 1, { isError: true, failedPrompt: displayText, createdAt: Date.now() });
                restoreImageDraft();
                persistConversation(session.user.id);
                if (typeof window.JEVEXA_SHOW_UPGRADE_MODAL === 'function') {
                    window.JEVEXA_SHOW_UPGRADE_MODAL(requiredPlanName, 'additional AI credits');
                }
                return;
            }

            let streamedText = '';
            let streamBubble = null;
            let rafId = null;
            let streamFinalized = false;

            const flushStreamRender = (isFinal = false) => {
                if (!streamBubble) return;
                streamBubble.body.innerHTML = renderMarkdown(streamedText, { streaming: !isFinal });
                if (chatCustomSettings.autoScroll !== false && !userScrolledUpDuringStream) {
                    scrollChatToBottom(false);
                }
            };

            // C13: cap streaming markdown re-renders at ~20fps. Full
            // reparse+innerHTML per animation frame (60fps) wasted CPU
            // on long replies; 50ms coalescing is visually identical.
            let lastStreamRenderAt = 0;
            const scheduleStreamRender = () => {
                if (rafId !== null) return;
                rafId = requestAnimationFrame(() => {
                    rafId = null;
                    const wait = 50 - (Date.now() - lastStreamRenderAt);
                    if (wait > 0) {
                        rafId = setTimeout(() => {
                            rafId = null;
                            lastStreamRenderAt = Date.now();
                            flushStreamRender(false);
                        }, wait);
                        return;
                    }
                    lastStreamRenderAt = Date.now();
                    flushStreamRender(false);
                });
            };

            const ownFinalizeFn = () => {
                if (rafId !== null) {
                    cancelAnimationFrame(rafId);
                    clearTimeout(rafId);
                    rafId = null;
                }
                if (streamBubble && !streamFinalized) {
                    streamFinalized = true;
                    streamBubble.row.classList.remove('is-streaming');
                    const partial = streamedText.trim();
                    if (partial) {
                        streamBubble.body.innerHTML = renderMarkdown(partial, { streaming: false });
                        const partialRem = getCachedRemainingCredits();
                        const partialMeta = {
                            tier: selectedTier,
                            // r150: no settlement record exists for a
                            // stopped partial here, so no credits-used
                            // figure is shown or persisted (never a
                            // hardcoded/inferred exact amount).
                            createdAt: Date.now(),
                            ...(Number.isFinite(partialRem) && partialRem >= 0 ? { remainingCredits: partialRem } : {}),
                            stoppedEarly: true
                        };
                        conversation.push({ role: 'assistant', text: partial, meta: partialMeta });
                        trimConversationToMax(100);
                        streamBubble.row.dataset.messageIndex = String(conversation.length - 1);
                        applyBotMetaStatus(streamBubble.content, partialMeta);
                        (streamBubble.col || streamBubble.content).appendChild(buildBotActionButtons(partialMeta));
                        persistConversation(session.user.id);
                    } else {
                        streamBubble.row.remove();
                    }
                }
            };
            activeStreamFinalizeFn = ownFinalizeFn;

            try {
                const callChatStream = (payloadObj) => streamChatRequest('/api/chat', session, payloadObj, {
                    stream: preferences.stream,
                    onHeaders: acknowledge,
                    signal: currentAbortController.signal,
                    requestId,
                    onStatus: (statusEvt) => {
                        if (statusEvt?.isImageGeneration) {
                            if (!imageProgressState) {
                                showImageProgressCard(displayText, imageRequestAspect);
                            }
                            updateImageProgressStage(statusEvt);
                        } else if (statusEvt?.phase === 'retrying') {
                            const statusEl = document.getElementById('liveChatStatusText');
                            if (statusEl) statusEl.textContent = 'Thinking...';
                        } else if (statusEvt?.phase === 'thinking') {
                            const statusEl = document.getElementById('liveChatStatusText');
                            if (statusEl) statusEl.textContent = 'Thinking...';
                        }
                    },
                    onToken: (delta) => {
                        if (currentAbortController.signal.aborted) return;
                        if (!streamBubble) {
                            logPhase('firstToken');
                            timing.firstTokenMs = timing.firstToken;
                            timing.requestToFirstTokenMs = timing.firstTokenMs - timing.dispatchMs;
                            removeTyping();
                            if (conversation[userMsgIndex]?.meta?.sendStatus === 'sending') {
                                setUserMessageSendStatus(userMsgIndex, 'sent');
                            }
                            setStatus(formatMinimalStatus({
                                tier: selectedTier,
                                webSearch: Boolean(isWebSearchAllowed() && preferences.webSearch)
                            }));
                            streamBubble = createStreamingMessageRow(conversation.length);
                            streamedText = delta;
                            flushStreamRender();
                            return;
                        }
                        streamedText += delta;
                        scheduleStreamRender();
                    }
                });
                let result;
                try {
                    // r98 (M6): token before the first POST — no tokenless
                    // guaranteed-403 fire. Failure throws to the outer
                    // catch (security notice, message kept, no charge).
                    // The 403 retry below remains only for an
                    // expired-token race, with the same requestId.
                    if (turnstileEnabledNow) {
                        chatPayload.turnstileToken = await acquireChatTurnstileToken(currentAbortController.signal);
                        if (currentAbortController.signal.aborted || activeChatRequestId !== requestId) return;
                    }
                    showDispatch();
                    result = await callChatStream(chatPayload);
                } catch (firstErr) {
                    const isExpiredTurnstile = firstErr?.status === 403 && firstErr?.payload?.code === 'turnstile_failed';
                    if (isExpiredTurnstile && turnstileEnabledNow && !currentAbortController.signal.aborted && activeChatRequestId === requestId) {
                        const freshToken = await window.JEVEXA_REQUEST_TURNSTILE?.('chat', currentAbortController.signal);
                        if (currentAbortController.signal.aborted || activeChatRequestId !== requestId) return;
                        if (!freshToken) throw firstErr;
                        result = await callChatStream({ ...chatPayload, turnstileToken: freshToken });
                    } else {
                        throw firstErr;
                    }
                } finally {
                    if (turnstileEnabledNow && typeof window.JEVEXA_PREWARM_TURNSTILE === 'function') {
                        void window.JEVEXA_PREWARM_TURNSTILE('chat');
                        scheduleTurnstilePrewarmRefresh();
                    }
                }

                if (rafId !== null) {
                    cancelAnimationFrame(rafId);
                    rafId = null;
                }
                if (activeStreamFinalizeFn === ownFinalizeFn) activeStreamFinalizeFn = null;

                if (currentAbortController.signal.aborted || activeChatAbortController !== currentAbortController || (activeChatRequestId && activeChatRequestId !== requestId)) {
                    removeTyping();
                    return;
                }

                reportTiming(result?.timing);
                if (result?.isImageGeneration && (result?.imageDataUrl || result?.imageDownloadUrl)) {
                    await completeImageProgressCard();
                } else {
                    removeTyping();
                }
                setUserMessageSendStatus(userMsgIndex, 'sent');
                window.JEVEXA_CONNECTIVITY?.reportSuccess?.();
                const replyText = String(result.reply || streamedText || '').trim();
                // r150 (CB-M1): settlement record ONLY. No balance-delta
                // inference is rendered or persisted as an exact charge;
                // absent settlement -> no credits-used figure at all.
                let remaining = settlementRemainingCredits(result);
                let usedCreditsMeta = settlementCreditsUsed(result);
                retryAttachmentDrafts.delete(requestId);
                const resolvedMeta = {
                    ...result,
                    tier: String(result?.tier || selectedTier),
                    ...(usedCreditsMeta !== null ? { creditsUsed: usedCreditsMeta } : {}),
                    ...(Number.isFinite(remaining) && remaining >= 0 ? { remainingCredits: remaining } : {})
                };
                if (usedCreditsMeta === null) {
                    delete resolvedMeta.creditsUsed;
                    delete resolvedMeta.credits_used;
                    delete resolvedMeta.creditsCharged;
                    delete resolvedMeta.charged_credits;
                }
                const replyMeta = { createdAt: Date.now() };
                if (usedCreditsMeta !== null && usedCreditsMeta >= 0) replyMeta.creditsUsed = usedCreditsMeta;
                if (remaining !== null && remaining >= 0) replyMeta.remainingCredits = remaining;
                if (resolvedMeta.tier) replyMeta.tier = resolvedMeta.tier;
                if (typeof result?.thinkingLevel === 'string') replyMeta.thinkingLevel = result.thinkingLevel;
                replyMeta.modelName = getPublicResponseBrandLabel(resolvedMeta.tier);
                if (result?.webSearch) {
                    replyMeta.webSearch = true;
                    replyMeta.webSearchSurcharge = Number(result.webSearchSurcharge) || 2;
                    if (Array.isArray(result.sources) && result.sources.length > 0) {
                        replyMeta.sources = result.sources.filter(s => s && typeof s.url === 'string' && /^https?:\/\//i.test(s.url)).slice(0, 8);
                    }
                }
                if (result?.truncated === true) replyMeta.truncated = true;
                if (typeof result?.notice === 'string' && result.notice.trim()) replyMeta.notice = publicChatNotice(result.notice.trim());
                if (result?.fallbackUsed === true) replyMeta.fallbackUsed = true;
                if (Array.isArray(result?.degradedCapabilities) && result.degradedCapabilities.length) replyMeta.degradedCapabilities = result.degradedCapabilities;
                if (result?.reasoningStatus) replyMeta.reasoningStatus = result.reasoningStatus;
                if (result?.searchStatus) replyMeta.searchStatus = result.searchStatus;
                if (result?.appliedReasoning) replyMeta.appliedReasoning = result.appliedReasoning;
                if (result?.requestedThinkingLevel) replyMeta.requestedThinkingLevel = result.requestedThinkingLevel;
                if (result?.authorizedThinkingLevel) replyMeta.authorizedThinkingLevel = result.authorizedThinkingLevel;
                if (Number.isFinite(result?.attemptCount)) replyMeta.attemptCount = result.attemptCount;
                if (Number.isFinite(result?.reservedCredits)) replyMeta.reservedCredits = result.reservedCredits;
                if (Number.isFinite(result?.releasedCredits)) replyMeta.releasedCredits = result.releasedCredits;
                resolvedMeta.createdAt = replyMeta.createdAt;
                if (replyMeta.sources) resolvedMeta.sources = replyMeta.sources;
                if (replyMeta.truncated) resolvedMeta.truncated = true;
                if (replyMeta.notice) resolvedMeta.notice = replyMeta.notice;
                if (result?.isImageGeneration) {
                    replyMeta.isImageGeneration = true;
                    replyMeta.imageQuality = result.imageQuality === 'quality' || result.imageQuality === 'standard'
                        ? result.imageQuality : imageRequestQuality;
                    replyMeta.imageAspectRatio = IMAGE_ASPECT_RATIOS.includes(result.imageAspectRatio)
                        ? result.imageAspectRatio : imageRequestAspect;
                    if (result.imageDataUrl) replyMeta.imageDataUrl = result.imageDataUrl;
                    if (result.imageMimeType) replyMeta.imageMimeType = result.imageMimeType;
                    if (result.imagePrompt) replyMeta.imagePrompt = result.imagePrompt;
                    if (result.imageFileId) replyMeta.imageFileId = result.imageFileId;
                    if (result.imageObjectKey) replyMeta.imageObjectKey = result.imageObjectKey;
                    if (result.imageDownloadUrl) replyMeta.imageDownloadUrl = result.imageDownloadUrl;
                    if (!result.imageObjectKey && !result.imageDownloadUrl) replyMeta.imageArchiveWarning = true;
                    if (typeof result.fileStorageWarning === 'string' && result.fileStorageWarning) {
                        replyMeta.imageArchiveWarning = true;
                    }
                    Object.assign(resolvedMeta, {
                        imageQuality: replyMeta.imageQuality,
                        imageAspectRatio: replyMeta.imageAspectRatio,
                        ...(replyMeta.imageArchiveWarning ? { imageArchiveWarning: true } : {})
                    });
                    imageMode = false;
                    syncImagePickerUI();
                }
                // Attach only R2 object keys + metadata to the preceding user message (never base64 bytes)
                // and patch the live DOM bubble so Download/Lightbox work immediately without reload.
                if (Array.isArray(result?.uploadedFiles) && result.uploadedFiles.length > 0 && conversation.length > 0) {
                    const lastUserMsg = conversation[userMsgIndex]?.role === 'user'
                        ? conversation[userMsgIndex]
                        : conversation[conversation.length - 1];
                    if (lastUserMsg && lastUserMsg.role === 'user') {
                        const cleanUploaded = result.uploadedFiles.map(f => ({
                            id: f.id,
                            objectKey: f.objectKey,
                            fileName: f.fileName,
                            mimeType: f.mimeType,
                            category: f.category,
                            sizeBytes: f.sizeBytes,
                            downloadUrl: f.downloadUrl
                        }));
                        lastUserMsg.meta = {
                            ...(lastUserMsg.meta && typeof lastUserMsg.meta === 'object' ? lastUserMsg.meta : {}),
                            attachments: cleanUploaded
                        };
                        const userRowEl = messages?.querySelector(`.message.user[data-message-index="${userMsgIndex}"]`);
                        if (userRowEl) {
                            cleanUploaded.forEach((f, idx) => {
                                const card = userRowEl.querySelector(`[data-att-index="${idx}"]`);
                                if (card) {
                                    if (f.id) card.dataset.fileId = String(f.id);
                                    if (f.objectKey) card.dataset.objectKey = String(f.objectKey);
                                    if (f.downloadUrl) card.dataset.downloadUrl = sanitizeHistoryDownloadUrl(f.downloadUrl, window.location?.origin);
                                }
                            });
                        }
                    }
                }
                conversation.push({
                    role: 'assistant',
                    text: replyText,
                    ...(Object.keys(replyMeta).length ? { meta: replyMeta } : {})
                });
                trimConversationToMax(100);
                const assistantMsgIndex = conversation.length - 1;

                if (result?.switchedLanguage && activeSess) {
                    activeSess.languageOverride = result.switchedLanguage === 'auto' ? null : result.switchedLanguage;
                }

                let renderedBotContent = null;
                if (streamBubble) {
                    // C13: a queued throttled frame must not overwrite the
                    // final highlighted render after completion.
                    if (rafId !== null) { cancelAnimationFrame(rafId); clearTimeout(rafId); rafId = null; }
                    streamFinalized = true;
                    announceChat('Response complete.');
                    streamBubble.row.classList.remove('is-streaming');
                    streamBubble.row.dataset.messageIndex = String(assistantMsgIndex);
                    streamBubble.body.innerHTML = renderMarkdown(replyText, { streaming: false });
                    applyBotMetaStatus(streamBubble.content, resolvedMeta);
                    renderedBotContent = streamBubble.content;
                    (streamBubble.col || streamBubble.content).appendChild(buildBotActionButtons(resolvedMeta));
                    if (chatCustomSettings.autoScroll !== false && !userScrolledUpDuringStream) scrollChatToBottom(false);
                } else {
                    renderedBotContent = appendMessage(replyText, false, assistantMsgIndex, resolvedMeta);
                }
                playCompletionChime();
                if (chatCustomSettings.voiceAutoPlay && replyText && !result?.isImageGeneration) {
                    speakTextAloud(replyText, null, assistantMsgIndex);
                }

                persistConversation(session.user.id);
                updateChatHeaderTitle();
                if (remaining !== null) {
                    const countEl = document.getElementById('creditsCount');
                    if (countEl) countEl.textContent = window.JEVEXA_FORMAT_CREDITS ? window.JEVEXA_FORMAT_CREDITS(remaining) : String(Math.round(remaining));
                    const settingsBal = document.getElementById('settingsBalance');
                    if (settingsBal) settingsBal.textContent = window.JEVEXA_FORMAT_CREDITS ? window.JEVEXA_FORMAT_CREDITS(remaining) : String(Math.round(remaining));
                    try {
                        localStorage.setItem('jevexa_persisted_credits', String(remaining));
                    } catch (_) {}
                    window.JEVEXA_SYNC_WORKSPACE_CREDITS?.();
                    window.JEVEXA_UPDATE_CREDIT_BALANCE?.(remaining);
                }
                if (usedCreditsMeta !== null && usedCreditsMeta >= 0 && Number.isFinite(remaining) && remaining >= 0) {
                    lastTurnCreditUsage = { used: usedCreditsMeta, remaining };
                }
                setStatus(formatMinimalStatus({
                    tier: selectedTier,
                    webSearch: Boolean(result?.webSearch),
                    used: usedCreditsMeta,
                    remaining: remaining !== null ? remaining : undefined
                }));
                if (remaining !== null && usedCreditsMeta !== null && remaining >= 0 && usedCreditsMeta >= 0) {
                    if (activeChatAbortController === currentAbortController) {
                        activeChatAbortController = null;
                        activeChatRequestId = null;
                    }
                    setSendingLock(false);
                    if (sendButton) {
                        sendButton.classList.remove('chat-stop-btn');
                        sendButton.setAttribute('aria-label', 'Send message');
                        sendButton.title = 'Send message';
                        sendButton.innerHTML = SEND_ICON_SVG;
                    }
                    if (input) input.disabled = false;
                    if (attachButton) attachButton.disabled = false;
                    updateSendButtonState();
                    void refreshDisplayedCredits();
                    return;
                }
                await refreshDisplayedCredits();
                const postRefreshRemaining = getCachedRemainingCredits();
                const finalRemaining = (remaining !== null && remaining >= 0)
                    ? remaining
                    : (Number.isFinite(postRefreshRemaining) && postRefreshRemaining >= 0 ? postRefreshRemaining : null);
                if (remaining === null && finalRemaining !== null) {
                    if (usedCreditsMeta !== null) resolvedMeta.creditsUsed = usedCreditsMeta;
                    resolvedMeta.remainingCredits = finalRemaining;
                    if (conversation[assistantMsgIndex]?.meta) {
                        if (usedCreditsMeta !== null) conversation[assistantMsgIndex].meta.creditsUsed = usedCreditsMeta;
                        conversation[assistantMsgIndex].meta.remainingCredits = finalRemaining;
                    }
                    if (renderedBotContent) {
                        applyBotMetaStatus(renderedBotContent, resolvedMeta);
                    }
                    persistConversation(session.user.id);
                }
                if (usedCreditsMeta !== null && usedCreditsMeta >= 0 && Number.isFinite(finalRemaining) && finalRemaining >= 0) {
                    lastTurnCreditUsage = { used: usedCreditsMeta, remaining: finalRemaining };
                    setStatus(formatMinimalStatus({
                        tier: selectedTier,
                        webSearch: Boolean(result?.webSearch),
                        used: usedCreditsMeta,
                        remaining: finalRemaining
                    }));
                }
            } catch (error) {
                if (rafId !== null) {
                    cancelAnimationFrame(rafId);
                    rafId = null;
                }
                if (activeChatRequestId !== requestId) return;
                if (activeStreamFinalizeFn === ownFinalizeFn) activeStreamFinalizeFn = null;
                // Every image error states the charge outcome explicitly,
                // driven by the server `released` field when present.
                const imageChargeLine = () => {
                    if (error.payload?.released === true) return '0 credits charged — reserved credits were released.';
                    if (error.payload?.released === false) return 'Credit hold is being reconciled — do not resend yet; check your balance and history first.';
                    if (['image_plan_required', 'image_generation_unavailable', 'safety_blocked'].includes(error.payload?.code)) {
                        return '0 credits charged — no credits were used.';
                    }
                    return 'Charge status was not confirmed by the server — check your balance before retrying.';
                };
                const withImageChargeLine = (msg) => {
                    if (!isImageRequest || typeof msg !== 'string' || !msg) return msg;
                    if (/0 credits charged|credits were released|being reconciled|not confirmed by the server/i.test(msg)) return msg;
                    return `${msg} ${imageChargeLine()}`;
                };
                const appendImageError = (msg, ...rest) => appendMessage(withImageChargeLine(msg), ...rest);
                const setImageErrorStatus = (msg, ...rest) => setStatus(withImageChargeLine(msg), ...rest);

                if (error?.name === 'AbortError' || currentAbortController.signal.aborted || (activeChatRequestId && activeChatRequestId !== requestId)) {
                    void cleanupStoredChatUploads(session, uploadedStoredRefs);
                    removeTyping();
                    return;
                }
                if (streamBubble && !streamFinalized) {
                    streamFinalized = true;
                    streamBubble.row.classList.remove('is-streaming');
                    streamBubble.row.remove();
                    streamBubble = null;
                }
                removeTyping();
                await refreshDisplayedCredits();
                if (error.payload?.unconfirmedSettlement) {
                    // P1: output is withheld until settlement confirms.
                    rememberPendingRequest(session, requestId);
                    setUserMessageSendStatus(userMsgIndex, 'failed', { errorText: 'Credit settlement is pending. Please check your history before retrying.', retryPrompt: retryPromptText });
                    restoreImageDraft();
                    setImageErrorStatus('Credit settlement is pending. Please check your history before retrying.', true);
                    await refreshDisplayedCredits();
                    return;
                }
                // Stored uploads are orphaned on a failed send (the
                // unconfirmed-reply branch above already returned, keeping
                // its file): clean up best-effort.
                void cleanupStoredChatUploads(session, uploadedStoredRefs);
                if (error.payload?.code === 'web_search_daily_limit') {
                    // P2-01: daily search quota is a clean rejection, never
                    // an uncertain reservation — even when released === false
                    // (pre-reservation). SSE errors reach this same catch via
                    // streamChatRequest's error payload.
                    const quotaMsg = publicChatNotice(error.message)
                        || 'Daily web search limit reached. Your web search allowance resets at 00:00 UTC. No credits were charged for this request; try again after the reset, turn off Web Search, or upgrade your plan.';
                    setUserMessageSendStatus(userMsgIndex, 'failed', { errorText: quotaMsg, retryPrompt: retryPromptText });
                    setImageErrorStatus(quotaMsg, true);
                    appendImageError(quotaMsg, false, -1, { isError: true, ephemeral: true, failedPrompt: displayText, createdAt: Date.now() });
                    restoreImageDraft();
                    await refreshDisplayedCredits();
                } else if (isTurnstileError(error)) {
                    const message = error.payload?.code === 'turnstile_failed'
                        ? 'Security verification expired. Please retry the security check.'
                        : (error.message || 'Security verification is temporarily unavailable. Please try again.');
                    setUserMessageSendStatus(userMsgIndex, 'failed', { errorText: message, retryPrompt: retryPromptText });
                    setImageErrorStatus(message);
                    // r150: discard any cached/failed token so Retry
                    // always acquires a FRESH token; draft+attachments
                    // are preserved and no credit was consumed client-side.
                    try { window.JEVEXA_RESET_TURNSTILE?.(); } catch (_) {}
                    showTurnstileNotice(message);
                    restoreImageDraft();
                } else if (!Number.isInteger(error.status)) {
                    setUserMessageSendStatus(userMsgIndex, 'failed', { errorText: 'Connection interrupted.', retryPrompt: retryPromptText });
                    window.JEVEXA_CONNECTIVITY?.reportNetworkFailure?.();
                    rememberPendingRequest(session, requestId);
                    setImageErrorStatus('Connection interrupted — checking request status…');
                    appendImageError('Connection interrupted. Verifying your request…');
                    try {
                        const stillPending = await reconcilePendingRequest(session);
                        if (!stillPending) {
                            await refreshDisplayedCredits();
                            restoreImageDraft();
                        }
                    } catch {
                        rememberPendingRequest(session, requestId);
                        setImageErrorStatus('Could not verify the interrupted request. Check your credit history.');
                        restoreImageDraft();
                    }
                } else if (error.status === 401) {
                    cachedAuthSession = null;
                    try { sessionStorage.setItem('jevexa_pending_chat_prompt', text || retryPromptText || ''); } catch (_) {}
                    const refreshed401 = await window.JEVEXA_REFRESH_SESSION?.().catch(() => null);
                    if (!refreshed401) {
                        if (window.JEVEXA_LAST_AUTH_FAILURE === 'unavailable') {
                            window.JEVEXA_CLEAR_AUTH_UI_UNAVAILABLE?.();
                        } else {
                            window.JEVEXA_CLEAR_STALE_AUTH?.();
                        }
                    }
                    else { cacheAuthSession(refreshed401); window.JEVEXA_SYNC_CHAT_AUTH?.(refreshed401.user, refreshed401); }
                    setUserMessageSendStatus(userMsgIndex, 'failed', { errorText: error.message || 'Session expired.', retryPrompt: retryPromptText });
                    setImageErrorStatus(error.message || 'Your session expired. Please sign in again.', true);
                    appendImageError(error.message || 'Your session expired. Please sign in again.');
                    restoreImageDraft();
                } else if (error.status === 402) {
                    const balanceNow = getCachedRemainingCredits();
                    const insufficientMsg = chatT('Not enough credits for {engine}. Your balance is {balance}. Add a Boost pack or upgrade your plan to continue — no credits were used.',
                        { engine: getEngineLabelWithMultiplier(selectedTier), balance: Number.isFinite(balanceNow) ? balanceNow : '—' });
                    setUserMessageSendStatus(userMsgIndex, 'failed', { errorText: insufficientMsg, retryPrompt: retryPromptText });
                    setImageErrorStatus(insufficientMsg, true);
                    appendImageError(insufficientMsg, false, -1, { isError: true, ephemeral: true, failedPrompt: displayText, createdAt: Date.now() });
                    restoreImageDraft();
                } else if (error.payload?.code === 'image_plan_required') {
                    const planQuality = error.payload.imageQuality === 'quality' ? 'quality' : imageRequestQuality;
                    const message = withImageChargeLine(publicChatNotice(error.message)
                        || `${imageQualityOption(planQuality).label} image generation requires ${imageQualityOption(planQuality).requiredPlan} or higher.`);
                    setUserMessageSendStatus(userMsgIndex, 'failed', { errorText: message, retryPrompt: retryPromptText });
                    setImageErrorStatus(message, true);
                    appendImageError(message, false, -1, { isError: true, ephemeral: true, failedPrompt: displayText, createdAt: Date.now() });
                    restoreImageDraft();
                    showImageUpgrade(planQuality);
                } else if (error.status === 403 && error.payload?.code === 'tier_required') {
                    setUserMessageSendStatus(userMsgIndex, 'failed', { errorText: error.message || 'Plan upgrade required.', retryPrompt: retryPromptText });
                    setImageErrorStatus(error.message, true);
                    appendImageError(error.message);
                    restoreImageDraft();
                } else if (error.payload?.requestId && (error.payload.released === false || /reservation.*held/i.test(error.message))) {
                    setUserMessageSendStatus(userMsgIndex, 'failed', { errorText: 'Request interrupted.', retryPrompt: retryPromptText });
                    rememberPendingRequest(session, requestId);
                    await reconcilePendingRequest(session);
                    restoreImageDraft();
                } else if (error.status === 409 && error.payload?.status === 'reserved') {
                    setUserMessageSendStatus(userMsgIndex, 'failed', { errorText: 'Still processing.', retryPrompt: retryPromptText });
                    rememberPendingRequest(session, requestId);
                    const message = `Your request is still processing. Do not submit it again.`;
                    setImageErrorStatus(message);
                    appendImageError(message, false, -1, { isError: true, ephemeral: true, failedPrompt: displayText, createdAt: Date.now() });
                    restoreImageDraft();
                } else if (error.payload?.code === 'image_generation_unavailable') {
                    setUserMessageSendStatus(userMsgIndex, 'failed', { errorText: IMAGE_COMING_SOON_NOTICE, retryPrompt: retryPromptText });
                    setImageErrorStatus(IMAGE_COMING_SOON_NOTICE, true);
                    appendImageError(IMAGE_COMING_SOON_NOTICE, false, -1, { isError: true, ephemeral: true, failedPrompt: displayText, createdAt: Date.now() });
                    restoreImageDraft();
                } else if (error.status === 503) {
                    setImageErrorStatus(warmingMessage);
                    const isPricingConfigNotice = error.message && /pricing.*not configured|tier pricing|could not be confirmed/i.test(error.message);
                    const cleanMessage = isPricingConfigNotice
                        ? 'AI assistant is temporarily busy. Please try sending your message again.'
                        : (error.message && error.message !== 'Credit service is not configured.' ? error.message : warmingMessage);
                    if (cleanMessage !== warmingMessage) {
                        setImageErrorStatus(cleanMessage, !isPricingConfigNotice);
                    }
                    setUserMessageSendStatus(userMsgIndex, 'failed', { errorText: cleanMessage, retryPrompt: retryPromptText });
                    appendImageError(cleanMessage, false, -1, { isError: true, ephemeral: true, failedPrompt: displayText, createdAt: Date.now() });
                    restoreImageDraft();
                } else if (error.status === 429) {
                    const notice = error.payload?.code === 'image_quota_unavailable'
                        ? error.message
                        : 'Rate limited. Wait 60 seconds before sending another message.';
                    setUserMessageSendStatus(userMsgIndex, 'failed', { errorText: withImageChargeLine(notice), retryPrompt: retryPromptText });
                    setImageErrorStatus(notice);
                    appendImageError(notice, false, -1, { isError: true, ephemeral: true, failedPrompt: displayText, createdAt: Date.now() });
                    restoreImageDraft();
                } else {
                    const message = error.message || (error.status >= 500
                        ? 'The AI assistant could not complete that request. Please try again shortly.'
                        : 'An error occurred.');
                    setUserMessageSendStatus(userMsgIndex, 'failed', { errorText: message, retryPrompt: retryPromptText });
                    setImageErrorStatus(message, true);
                    appendImageError(message, false, -1, { isError: true, ephemeral: true, failedPrompt: displayText, createdAt: Date.now() });
                    restoreImageDraft();
                }
            }
        } catch (error) {
            clearStaleVerifyingNotice();
            removeTyping();
            const baseMessage = error?.message || 'The AI assistant encountered an error. Please try again shortly.';
            const message = isImageRequest && !/0 credits charged|credits were released/i.test(baseMessage)
                ? `${baseMessage} Charge status was not confirmed by the server — check your balance before retrying.` : baseMessage;
            setUserMessageSendStatus(userMsgIndex, 'failed', { errorText: message, retryPrompt: retryPromptText });
            setStatus(message, true);
            appendMessage(message, false, -1, { isError: true, ephemeral: true, failedPrompt: displayText, createdAt: Date.now() });
            restoreImageDraft();
        } finally {
            if (activeChatAbortController === currentAbortController) {
                activeStreamFinalizeFn = null;
                activeChatAbortController = null;
                clearStaleVerifyingNotice();
                removeTyping();
                releaseComposerLock();
            } else if (!activeChatRequestId) {
                // r131: cancelled before this finally ran (abort handler
                // already nulled the controller) — still clear stale
                // verifying banner; a newer request would own it.
                clearStaleVerifyingNotice();
            }
        }
    }

    bindSafe(document, 'click', event => {
        const target = event.target instanceof Element ? event.target : null;
        const button = target?.closest('#chatSend, #chatWelcomeChips .chat-welcome-chip, #chatToolPanel .chat-welcome-chip');
        if (!button || button.matches('a, [popovertarget]')) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (button.dataset.starter) {
            input.value = input.value || button.dataset.starter;
            input.dispatchEvent(new Event('input'));
            if (document.activeElement !== input) input.focus();
            return;
        }
        if (button.id === 'chatSend' && sending) {
            abortInFlightChatRequest();
            setStatus('Generation stopped.');
            // Only refocus if keyboard still open / input kept focus /
            // fine pointer — never reopen a dismissed keyboard.
            if (window.__jvKeyboardOpen || document.activeElement === input
                || !window.matchMedia?.('(pointer: coarse)').matches) {
                refocusChatInputIfKeyboardOpen();
            }
            return;
        }
        if (button.matches('.chat-welcome-chip') && input) {
            if (sending) return;
            if (input.value.trim()) {
                setStatus('Your draft is kept — send or clear it before using a suggestion.', true);
                input.focus();
                return;
            }
            button.closest('[popover]')?.hidePopover();
            input.value = button.dataset.prompt || button.textContent.trim();
        }
        handleSend();
    }, {
        matches: event => event.target instanceof Element
            && Boolean(event.target.closest('#chatSend, #chatWelcomeChips .chat-welcome-chip, #chatToolPanel .chat-welcome-chip')),
        getKey: event => event.target instanceof Element
            ? event.target.closest('#chatSend, #chatWelcomeChips .chat-welcome-chip, #chatToolPanel .chat-welcome-chip') || document
            : document,
        listenerOptions: true
    });

    bindSafe(turnstileRetryButton, 'click', handleTurnstileNoticeRetry);

    document.addEventListener('keydown', event => {
        if (event.target !== input || event.key !== 'Enter') return;
        if (event.isComposing || event.nativeEvent?.isComposing || event.keyCode === 229) return;
        const enterToSend = chatCustomSettings.enterToSend !== false;
        const shouldSend = enterToSend
            ? !event.shiftKey
            : (event.ctrlKey || event.metaKey);
        if (!shouldSend) {
            // r92: Shift+Enter (or Enter when enter-to-send is off) must
            // insert a real newline; do not rely on native behaviour.
            event.preventDefault();
            event.stopImmediatePropagation();
            const start = input.selectionStart ?? input.value.length;
            const end = input.selectionEnd ?? start;
            input.setRangeText('\n', start, end, 'end');
            input.dispatchEvent(new Event('input', { bubbles: true }));
            return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        if (isSendingRef.current || sending) return;
        handleSend();
    }, true);

    // r165 (S2): tapping +/Instant/model/send while typing must not
    // steal focus and collapse the keyboard (GPT/Gemini keep it open).
    // preventDefault on pointerdown blocks the focus change; the
    // click still fires. Only while the composer is focused, so
    // desktop keyboard/focus semantics are unchanged.
    document.getElementById('chatbotWindow')?.addEventListener('pointerdown', event => {
        if (document.activeElement !== input) return;
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest('#chatPlusButton, .chat-select-trigger, .chat-model-top-btn, .chat-composer-dock button, .chat-select-menu button')) {
            event.preventDefault();
        }
    }, { capture: true });
    // Draft persistence and quotes must work before idle viewport initialization.
    // r165 stability: typing must stay lag-free. Draft persistence is
    // debounced (localStorage write per keystroke janked low-end
    // phones); send/blur paths still save immediately via their own
    // saveChatDraft() calls, and the timer reads the live value.
    let draftSaveTimer = 0;
    input?.addEventListener('input', () => {
        const follow = isScrolledNearBottom();
        updateSendButtonState();
        resizeChatInput();
        if (follow && messages) messages.scrollTop = chatAutoScrollTarget().target;
        updateScrollBottomButton();
        clearTimeout(draftSaveTimer);
        draftSaveTimer = setTimeout(() => saveChatDraft(), 300);
        updateComposerCreditEstimate();
    });
    input?.addEventListener('blur', () => {
        clearTimeout(draftSaveTimer);
        saveChatDraft();
    });

    // r98 (M6): prewarm the security check as soon as chat opens (and on
    // focus/input) so a fresh single-use token is already cached when
    // Send is pressed. prewarmChatTurnstile dedupes internally (valid
    // cached token / in-flight), so repeat triggers are cheap; they are
    // intentionally not { once: true } so an expired/consumed token is
    // re-warmed on the next focus/keystroke instead of at Send time.
    let turnstilePreloadLinksAdded = false;
    const triggerTurnstilePrewarm = () => {
        if (window.JEVEXA_SUPABASE_CONFIG?.turnstileEnabled !== true) return;
        scheduleTurnstilePrewarmRefresh();
        if (typeof window.JEVEXA_PREWARM_TURNSTILE === 'function') {
            void window.JEVEXA_PREWARM_TURNSTILE('chat');
            return;
        }
        if (window.turnstile?.render || turnstilePreloadLinksAdded) return;
        turnstilePreloadLinksAdded = true;
        for (const [rel, href] of [
            ['modulepreload', '/assets/js/turnstile.min.js?v=r180-20270102'],
            ['preload', 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit']
        ]) {
            const link = document.createElement('link');
            link.rel = rel;
            link.as = 'script';
            link.href = href;
            document.head.appendChild(link);
        }
    };
    input?.addEventListener('focus', triggerTurnstilePrewarm);
    input?.addEventListener('input', triggerTurnstilePrewarm);
    updateSendButtonState();
    // r132: returning to the tab/window re-warms a token that expired
    // while away, instead of paying the check at Send time.
    const reprewarmOnReturn = () => {
        if (document.visibilityState && document.visibilityState !== 'visible') return;
        if (!document.getElementById('chatbotWindow')?.classList.contains('open')) return;
        triggerTurnstilePrewarm();
    };
    window.addEventListener('focus', reprewarmOnReturn);
    document.addEventListener('visibilitychange', reprewarmOnReturn);
    const chatbotWindowEl = document.getElementById('chatbotWindow');
    if (chatbotWindowEl?.classList.contains('open')) {
        if (typeof window.requestIdleCallback === 'function') {
            window.requestIdleCallback(triggerTurnstilePrewarm, { timeout: 1500 });
        } else {
            window.setTimeout(triggerTurnstilePrewarm, 250);
        }
    }
    if (chatbotWindowEl && typeof MutationObserver === 'function') {
        // Chat can be opened from many entry points (launcher, tool
        // routes, welcome chips) owned by other modules; observing the
        // open class covers all of them without coupling to each caller.
        let wasChatOpen = chatbotWindowEl.classList.contains('open');
        new MutationObserver(() => {
            const isChatOpen = chatbotWindowEl.classList.contains('open');
            if (isChatOpen && !wasChatOpen) {
                triggerTurnstilePrewarm();
                // Restored long draft was measured while hidden (width 0).
                requestAnimationFrame(() => resizeChatInput());
            }
            wasChatOpen = isChatOpen;
        }).observe(chatbotWindowEl, { attributes: true, attributeFilter: ['class'] });
    }

    function resizeChatInput() {
        if (!input) return;
        const dock = input.closest('.chat-composer-dock');
        // r150: an empty composer is always the single-line bar (New Chat
        // must not inherit the previous draft's tall height/multiline).
        if (!input.value.trim()) {
            dock?.classList.remove('is-multiline');
            input.style.height = '';
            input.style.setProperty('--chat-input-h', '');
            updateSendButtonState();
            return;
        }
        if (!input.clientWidth) return;
        // Measure in single-line layout first, then expand: multiline gets
        // the full dock width so no line is clipped in a narrow column.
        dock?.classList.remove('is-multiline');
        input.style.height = 'auto';
        // Empty composer is always single-line (tablet measure could
        // otherwise latch multiline from a transient narrow layout).
        const multiline = Boolean(input.value.trim()) &&
            (input.value.includes('\n') || input.scrollHeight > 48);
        dock?.classList.toggle('is-multiline', multiline);
        updateSendButtonState();
        input.style.height = 'auto';
        input.style.height = `${Math.min(input.scrollHeight, 160)}px`;
        input.style.setProperty('--chat-input-h', input.style.height);
    }

    async function writeClipboardText(text) {
        if (typeof window.JEVEXA_COPY_TO_CLIPBOARD === 'function') {
            const ok = await window.JEVEXA_COPY_TO_CLIPBOARD(text, { silent: true });
            if (ok) return true;
        }
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            try {
                await navigator.clipboard.writeText(text);
                return true;
            } catch (_) {}
        }
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0;pointer-events:none;font-size:16px;';
        document.body.appendChild(ta);
        ta.focus({ preventScroll: true });
        ta.select();
        let ok = false;
        try { ok = document.execCommand('copy'); } catch (_) {}
        ta.remove();
        if (!ok) throw new Error('Clipboard unavailable');
        return true;
    }

    async function copyButtonWithFeedback(button, text, statusMsg, copiedHtml = '<i class="fas fa-check" aria-hidden="true"></i><span>Copied!</span>') {
        const originalHtml = (button.dataset.origHtml || button.innerHTML).replace(/<span class="px-ripple"[^>]*><\/span>/g, '');
        button.dataset.origHtml = originalHtml;
        await writeClipboardText(text);
        button.innerHTML = copiedHtml;
        button.classList.add('copied', 'is-copied');
        if (button._copyTimer) clearTimeout(button._copyTimer);
        button._copyTimer = setTimeout(() => {
            button.innerHTML = originalHtml;
            button.classList.remove('copied', 'is-copied');
            button._copyTimer = null;
        }, 2000);
        if (typeof window.showToast === 'function') {
            window.showToast('Copied to clipboard');
        }
        if (statusMsg) setStatus(statusMsg);
    }

    function startInlineUserEdit(row, index) {
        if (!row || !Number.isInteger(index) || index < 0) return;
        const msgContent = row.querySelector('.msg-content');
        const msgBody = row.querySelector('.msg-body');
        const userActions = row.querySelector('.chat-user-actions');
        if (!msgContent || !msgBody) return;
        if (row.querySelector('.chat-user-edit-box')) return;

        const rawText = typeof conversation[index]?.text === 'string'
            ? conversation[index].text
            : (msgBody.textContent || '');

        row.classList.add('is-editing');
        msgBody.hidden = true;
        if (userActions) userActions.hidden = true;

        const editBox = document.createElement('div');
        editBox.className = 'chat-user-edit-box';

        const textarea = document.createElement('textarea');
        textarea.className = 'chat-user-edit-textarea';
        textarea.rows = 2;
        textarea.value = rawText;
        textarea.setAttribute('aria-label', 'Edit your message');

        const controls = document.createElement('div');
        controls.className = 'chat-user-edit-actions';

        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'chat-user-edit-cancel';
        cancelBtn.textContent = 'Cancel';

        const saveBtn = document.createElement('button');
        saveBtn.type = 'button';
        saveBtn.className = 'chat-user-edit-save';
        saveBtn.innerHTML = '<i class="fas fa-paper-plane" aria-hidden="true"></i> <span>Save &amp; Submit</span>';

        const autoSize = () => {
            textarea.style.height = 'auto';
            textarea.style.height = `${Math.min(260, Math.max(52, textarea.scrollHeight))}px`;
        };

        const cleanupEdit = () => {
            editBox.remove();
            msgBody.hidden = false;
            if (userActions) userActions.hidden = false;
            row.classList.remove('is-editing');
        };

        const commitEdit = () => {
            const editedText = textarea.value.trim();
            if (!editedText) {
                setStatus('Message cannot be empty.', true);
                textarea.focus();
                return;
            }
            if (input && input.value.trim() && input.value.trim() !== editedText) {
                setStatus('Your draft is kept — send or clear it before editing.', true);
                return;
            }
            cleanupEdit();
            if (input) input.value = editedText;
            // Truncate only once handleSend accepts (C1): if the send is
            // blocked, the original conversation stays fully intact and
            // the edited text remains in the composer.
            handleSend({
                onAccepted: () => {
                    abortInFlightChatRequest();
                    conversation.splice(index);
                    messages?.querySelectorAll('.message:not([data-chat-welcome])').forEach(message => {
                        if (Number(message.dataset.messageIndex) >= index) message.remove();
                    });
                    persistConversation(historyUserId);
                }
            });
        };

        textarea.addEventListener('input', autoSize);
        textarea.addEventListener('keydown', ev => {
            if (ev.key === 'Escape') {
                ev.preventDefault();
                ev.stopPropagation();
                cleanupEdit();
            } else if (ev.key === 'Enter' && !ev.isComposing) {
                // r132 (QA-M08): same rule as the composer — Shift+Enter
                // is always a newline; Enter sends only when
                // enter-to-send is ON; Ctrl/Cmd+Enter sends when OFF.
                const enterToSend = chatCustomSettings.enterToSend !== false;
                const shouldSend = enterToSend
                    ? !ev.shiftKey
                    : (ev.ctrlKey || ev.metaKey);
                if (!shouldSend) return; // native newline
                ev.preventDefault();
                ev.stopPropagation();
                commitEdit();
            }
        });
        bindSafe(cancelBtn, 'click', e => {
            e.preventDefault();
            e.stopPropagation();
            cleanupEdit();
        });
        bindSafe(saveBtn, 'click', e => {
            e.preventDefault();
            e.stopPropagation();
            commitEdit();
        });

        controls.append(cancelBtn, saveBtn);
        editBox.append(textarea, controls);
        msgContent.appendChild(editBox);
        autoSize();
        textarea.focus();
        textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    }

    function regenerateImageExplicit({ prompt, quality, aspectRatio, trigger = null } = {}) {
        if (sending || isSendingRef.current) { setStatus('Wait for the current reply to finish first.', true); return false; }
        if (input && input.value.trim()) {
            setStatus('Your draft is kept — send or clear it before regenerating.', true);
            input.focus();
            return false;
        }
        const cleanPrompt = String(prompt || '').trim();
        if (!cleanPrompt || !input) return false;
        const q = quality === 'quality' ? 'quality' : 'standard';
        if (!imageGenerationFlagOn()) { showImageComingSoon(); syncImagePickerUI(); return false; }
        if (!imagePlanEligible(q)) { showImageUpgrade(q, trigger); syncImagePickerUI(); return false; }
        pendingImageRequest = {
            quality: q,
            aspectRatio: IMAGE_ASPECT_RATIOS.includes(aspectRatio) ? aspectRatio : '1:1'
        };
        imageQuality = q;
        imageAspectRatio = pendingImageRequest.aspectRatio;
        imageMode = true;
        input.value = cleanPrompt;
        input.style.height = '';
        resizeChatInput();
        syncImagePickerUI();
        handleSend();
        return true;
    }

    bindSafe(messages, 'click', async event => {
        const copyCodeBtn = event.target.closest('.chat-code-copy');
        if (copyCodeBtn) {
            const block = copyCodeBtn.closest('.chat-code-block');
            const codeEl = block?.querySelector('code');
            if (codeEl) {
                try {
                    await copyButtonWithFeedback(
                        copyCodeBtn,
                        codeEl.textContent || '',
                        'Code copied to clipboard.',
                        '<i class="fas fa-check" aria-hidden="true"></i> <span>Copied!</span>'
                    );
                } catch {
                    setStatus('Could not copy code on your device.');
                }
            }
            return;
        }
        const button = event.target.closest('[data-chat-action]');
        if (!button) return;
        const row = button.closest('.message');
        const index = Number(row?.dataset.messageIndex);
        const action = button.dataset.chatAction;

        if (action === 'copy-user') {
            const rawPrompt = conversation[index]?.text || row?.querySelector('.msg-body')?.textContent || '';
            try {
                await copyButtonWithFeedback(button, rawPrompt, 'Prompt copied to clipboard.');
            } catch (error) {
                console.error('Could not copy user prompt:', error);
                setStatus('Could not copy this prompt on your device.');
            }
            return;
        }
        if (action === 'edit-user') {
            startInlineUserEdit(row, index);
            return;
        }
        if (action === 'copy') {
            const rawReply = conversation[index]?.text || row?.querySelector('.msg-body, .msg-content p')?.textContent || '';
            try {
                await copyButtonWithFeedback(button, rawReply, 'Response copied.');
            } catch (error) {
                console.error('Could not copy chat response:', error);
                setStatus('Could not copy this response on your device.');
            }
            return;
        }
        if (action === 'download-image') {
            const imgMeta = conversation[index]?.meta;
            const imgSrc = imgMeta?.imageDataUrl || row?.querySelector('.chat-generated-image')?.getAttribute('src') || '';
            const cloudUrl = sanitizeHistoryDownloadUrl(button.dataset.downloadUrl || imgMeta?.imageDownloadUrl || '', window.location?.origin);
            const cloudKey = button.dataset.objectKey || imgMeta?.imageObjectKey || '';
            try {
                if (imgSrc) {
                    downloadGeneratedImageDataUrl(imgSrc, imgMeta?.imagePrompt || '');
                } else if ((cloudUrl || cloudKey) && typeof window.JEVEXA_DOWNLOAD_CLOUD_FILE === 'function') {
                    const ext = imgMeta?.imageMimeType === 'image/jpeg' ? 'jpg' : (imgMeta?.imageMimeType === 'image/webp' ? 'webp' : 'png');
                    await window.JEVEXA_DOWNLOAD_CLOUD_FILE(cloudUrl, `jevexa-image-${imgMeta?.imageFileId || 'download'}.${ext}`, cloudKey);
                } else {
                    throw new Error('Image data is unavailable for download.');
                }
                if (typeof window.showToast === 'function') {
                    window.showToast('Image downloaded!');
                }
            } catch (dlErr) {
                console.error('Could not download generated image:', dlErr);
                setStatus('Could not download this image on your device.');
            }
            return;
        }
        if (action === 'regenerate-image') {
            const meta = conversation[index]?.meta || {};
            regenerateImageExplicit({
                prompt: button.dataset.imagePrompt || meta.imagePrompt || '',
                quality: button.dataset.imageQuality || meta.imageQuality,
                aspectRatio: button.dataset.imageAspectRatio || meta.imageAspectRatio,
                trigger: button
            });
            return;
        }
        if (action === 'speak') {
            const rawReply = conversation[index]?.text || row?.querySelector('.msg-body')?.textContent || '';
            speakTextAloud(rawReply, button, index);
            return;
        }
        if (action === 'feedback-up' || action === 'feedback-down') {
            const rating = action === 'feedback-up' ? 'up' : 'down';
            const msgObj = conversation[index];
            if (!msgObj || msgObj.role !== 'assistant') return;
            msgObj.meta = msgObj.meta && typeof msgObj.meta === 'object' ? msgObj.meta : {};
            const prevRating = msgObj.meta.feedback || null;
            const nextRating = prevRating === rating ? null : rating;
            if (nextRating) msgObj.meta.feedback = nextRating;
            else delete msgObj.meta.feedback;
            const actionWrap = button.closest('.chat-message-actions');
            const upBtn = actionWrap?.querySelector('[data-chat-action="feedback-up"]');
            const downBtn = actionWrap?.querySelector('[data-chat-action="feedback-down"]');
            if (upBtn) {
                const active = nextRating === 'up';
                upBtn.classList.toggle('is-active', active);
                upBtn.classList.toggle('is-positive', active);
                upBtn.setAttribute('aria-pressed', String(active));
            }
            if (downBtn) {
                const active = nextRating === 'down';
                downBtn.classList.toggle('is-active', active);
                downBtn.classList.toggle('is-negative', active);
                downBtn.setAttribute('aria-pressed', String(active));
            }
            if (historyUserId) persistConversation(historyUserId);
            void (async () => {
                let ok = false;
                try {
                    const session = getCachedFreshSession();
                    const res = await fetch('/api/chat/feedback', {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {})
                        },
                        body: JSON.stringify({
                            rating: nextRating || 'clear',
                            tier: msgObj.meta?.tier || currentTier,
                            messageIndex: index,
                            sessionId: activeChatId || undefined,
                            messageCreatedAt: Number(msgObj.meta?.createdAt) || undefined
                        })
                    });
                    ok = res.ok;
                } catch (_) { ok = false; }
                if (!ok) {
                    // Final-master C1: never claim feedback was recorded
                    // when the server rejected it; revert the toggle.
                    if (prevRating) msgObj.meta.feedback = prevRating;
                    else delete msgObj.meta.feedback;
                    if (upBtn) { upBtn.classList.toggle('is-active', prevRating === 'up'); upBtn.setAttribute('aria-pressed', String(prevRating === 'up')); }
                    if (downBtn) { downBtn.classList.toggle('is-active', prevRating === 'down'); downBtn.setAttribute('aria-pressed', String(prevRating === 'down')); }
                    setStatus('Feedback could not be recorded. Please try again.', true);
                    return;
                }
                notifyChat(nextRating === 'up' ? 'Thanks for the positive feedback!' : (nextRating === 'down' ? 'Feedback recorded — thank you' : 'Feedback cleared'));
            })();
            return;
        }
        if (action === 'continue') {
            if (sending) { setStatus('Wait for the current reply to finish first.', true); return; }
            if (input && input.value.trim()) { setStatus('Your draft is kept — send or clear it first.', true); input.focus(); return; }
            if (input) {
                input.value = 'Please continue from exactly where you stopped above, without repeating earlier content.';
                handleSend();
            }
            return;
        }
        if (action === 'retry-user') {
            if (sending) { setStatus('Wait for the current reply to finish first.', true); return; }
            const failedMeta = conversation[index]?.meta || null;
            const promptToRetry = typeof failedMeta?.retryPrompt === 'string'
                ? failedMeta.retryPrompt
                : (button.dataset.retryPrompt || '');
            // A draft restored by the failure itself is not a conflict.
            if (input && input.value.trim() && input.value.trim() !== promptToRetry.trim()) {
                setStatus('Your draft is kept — send or clear it before retrying.', true); input.focus(); return;
            }
            const draftAttachments = failedMeta?.clientId
                ? (retryAttachmentDrafts.get(failedMeta.clientId) || []) : [];
            const hadAttachments = draftAttachments.length > 0
                || (Array.isArray(failedMeta?.attachments) && failedMeta.attachments.length > 0);
            if (hadAttachments && !draftAttachments.length && pendingAttachments.length === 0) {
                // File data is not persisted in history; never silently
                // resend without the attachment or as "Attached: x".
                setStatus(chatT('Please re-attach your file(s), then press Retry — your message is kept.'), true);
                return;
            }
            if (!promptToRetry && !draftAttachments.length && pendingAttachments.length === 0) return;
            if (failedMeta?.imageMode) {
                pendingImageRequest = {
                    quality: failedMeta.imageQuality === 'quality' ? 'quality' : 'standard',
                    aspectRatio: IMAGE_ASPECT_RATIOS.includes(failedMeta.imageAspectRatio) ? failedMeta.imageAspectRatio : '1:1'
                };
            }
            if (draftAttachments.length) {
                pendingAttachments.length = 0;
                pendingAttachments.push(...draftAttachments);
                renderAttachments();
            }
            if (input) {
                input.value = promptToRetry;
                input.style.height = '';
                resizeChatInput();
            }
            // r150 (CB-M2): the failed message + its error bubble are
            // removed ONLY once handleSend accepts the resend; a blocked
            // retry leaves both fully intact.
            handleSend({
                onAccepted: () => {
                    let removedRows = 0;
                    const nextMsg = conversation[index + 1];
                    if (nextMsg && nextMsg.role === 'assistant' && nextMsg.meta?.isError) {
                        conversation.splice(index + 1, 1);
                        removedRows++;
                        row?.nextElementSibling?.classList?.contains('bot')
                            && row.nextElementSibling.remove();
                    }
                    if (Number.isInteger(index) && conversation[index]?.role === 'user') {
                        conversation.splice(index, 1);
                        removedRows++;
                    }
                    row?.remove();
                    messages?.querySelectorAll('.message:not([data-chat-welcome])').forEach(el => {
                        const idx = Number(el.dataset.messageIndex);
                        if (Number.isInteger(idx) && idx > index) {
                            el.dataset.messageIndex = String(idx - removedRows);
                        }
                    });
                }
            });
            return;
        }
        if (action === 'retry') {
            if (sending) { setStatus('Wait for the current reply to finish first.', true); return; }
            let promptToRetry = button.dataset.retryPrompt || '';
            const attachmentOnly = /^Attached:\s+/i.test(promptToRetry.trim());
            if (attachmentOnly) {
                if (pendingAttachments.length === 0) {
                    setStatus(chatT('Please re-attach your file(s), then press Retry — your message is kept.'), true);
                    return;
                }
                promptToRetry = ''; // send the attachment, not the label
            }
            if (input && input.value.trim() && input.value.trim() !== promptToRetry.trim()) {
                setStatus('Your draft is kept — send or clear it before retrying.', true); input.focus(); return;
            }
            if ((promptToRetry || pendingAttachments.length) && input) {
                input.value = promptToRetry;
                resizeChatInput();
                handleSend({ onAccepted: () => row?.remove() });
            }
            return;
        }
        if (action === 'regenerate' && conversation[index]?.meta?.isImageGeneration) {
            const meta = conversation[index].meta;
            regenerateImageExplicit({
                prompt: meta.imagePrompt || conversation[index - 1]?.text || '',
                quality: meta.imageQuality,
                aspectRatio: meta.imageAspectRatio,
                trigger: button
            });
            return;
        }
        if (action === 'regenerate' && Number.isInteger(index) && index > 0) {
            if (sending) { setStatus('Wait for the current reply to finish first.', true); return; }
            if (input && input.value.trim()) { setStatus('Your draft is kept — send or clear it before regenerating.', true); input.focus(); return; }
            const userIndex = index - 1;
            const userMessage = conversation[userIndex];
            if (userMessage?.role !== 'user') return;
            const targetText = userMessage.text;
            if (input) input.value = targetText;
            // Truncate only once handleSend accepts (C1).
            handleSend({
                onAccepted: () => {
                    abortInFlightChatRequest();
                    conversation.splice(userIndex);
                    messages.querySelectorAll('.message:not([data-chat-welcome])').forEach(message => {
                        if (Number(message.dataset.messageIndex) >= userIndex) message.remove();
                    });
                    persistConversation(historyUserId);
                }
            });
        }
    }, {
        getKey: event => event.target instanceof Element
            ? event.target.closest('[data-chat-action], .chat-code-copy') || messages
            : messages
    });

    // r91 clean typer bar: [+] left opens Attach / Web Search / Tools /
    // Engine; inline bar keeps only reasoning + mic + send on the right.
    // Existing controls move into the menu so handlers/state stay intact.
    (function initChatPlusMenu() {
        const plusBtn = document.getElementById('chatPlusButton');
        const plusMenu = document.getElementById('chatPlusMenu');
        if (!plusBtn || !plusMenu) {
            // No relocation will happen: mark ready so CSS never hides
            // the static controls waiting for a relocation that is absent.
            document.body.classList.add('jv-chat-ready');
            return;
        }
        // r125 Design 2 (owner-approved): every + menu row shares one
        // structure — tinted 42px icon tile, title, muted subtitle,
        // right-side status. Relocated composer buttons keep their ids,
        // handlers and state; only their inner layout is rebuilt.
        const buildPlusRow = (btn, { tile, title, subtitle, statusHtml = '' }) => {
            if (!btn || btn.classList.contains('chat-plus-row')) return;
            btn.classList.add('chat-plus-row');
            const icon = btn.querySelector(':scope > svg, :scope > i');
            const tileEl = document.createElement('span');
            tileEl.className = 'chat-plus-tile ' + tile;
            tileEl.setAttribute('aria-hidden', 'true');
            if (icon) tileEl.appendChild(icon);
            const main = document.createElement('span');
            main.className = 'chat-plus-main';
            const titleEl = document.createElement('span');
            titleEl.className = 'chat-plus-title';
            titleEl.textContent = title;
            const subEl = document.createElement('small');
            subEl.className = 'chat-plus-sub';
            subEl.textContent = subtitle;
            main.append(titleEl, subEl);
            btn.replaceChildren(tileEl, main);
            if (statusHtml) {
                const statusEl = document.createElement('span');
                statusEl.className = 'chat-plus-status';
                statusEl.setAttribute('aria-hidden', 'true');
                statusEl.innerHTML = statusHtml;
                btn.appendChild(statusEl);
            }
        };
        const webBtn = document.getElementById('chatWebSearchBtn');
        const toolBtn = document.getElementById('chatToolButton');
        buildPlusRow(attachButton, { tile: 'is-blue', title: 'Attach file', subtitle: 'Add a document to your message' });
        if (webBtn && !webBtn.classList.contains('chat-plus-row')) {
            webBtn.classList.add('chat-plus-row');
            const icon = webBtn.querySelector(':scope > svg');
            const tileEl = document.createElement('span');
            tileEl.className = 'chat-plus-tile is-teal';
            tileEl.setAttribute('aria-hidden', 'true');
            if (icon) tileEl.appendChild(icon);
            webBtn.prepend(tileEl);
            const main = webBtn.querySelector('.chat-web-search-main');
            if (main) main.classList.add('chat-plus-main');
            const label = webBtn.querySelector('.chat-web-search-label');
            if (label) label.classList.add('chat-plus-title');
            const sub = webBtn.querySelector('.chat-web-search-sub');
            if (sub) sub.classList.add('chat-plus-sub');
        }
        buildPlusRow(toolBtn, { tile: 'is-amber', title: 'Tools', subtitle: 'Open all 10 AI tools', statusHtml: '<span class="chat-plus-chevron">›</span>' });
        if (attachButton) plusMenu.appendChild(attachButton);
        if (webBtn) plusMenu.appendChild(webBtn);
        if (toolBtn) plusMenu.appendChild(toolBtn);
        // r97 Qwen-style layout (owner screenshot): model selector
        // top-left opens Kimi-style engine menu below it; composer right
        // Instant dropdown holds reasoning levels only. Jevexa brand.
        const tierWrap = document.querySelector('.chat-select[data-chat-select="tier"]');
        const thinkingMenu = document.getElementById('chatThinkingOptions');
        const tierMenu = document.getElementById('chatTierOptions');
        if (thinkingMenu && tierMenu && tierWrap) {
            const tDesc = (text) => window.JEVEXA_I18N?.t ? window.JEVEXA_I18N.t(text) : text;
            const engineDesc = {
                lite: tDesc('Fastest everyday answers'),
                pro: tDesc('Smarter balanced quality'),
                max: tDesc('Deeper analysis & code'),
                ultra: tDesc('Strongest expert-level reasoning')
            };
            // r98 (M8): menu plan labels derive from the shared
            // required-plan maps so labels and upgrade modal can never
            // disagree (engine Pro=Lite+, Max=Pro+, Ultra=Max+).
            const enginePlan = { lite: enginePlanPillLabel('lite'), pro: enginePlanPillLabel('pro'), max: enginePlanPillLabel('max'), ultra: enginePlanPillLabel('ultra') };
            const thinkingPlan = { instant: '', low: '', medium: `${thinkingRequiredPlan.medium}+`, high: `${thinkingRequiredPlan.high}+`, maximum: thinkingRequiredPlan.maximum };
            tierMenu.classList.add('chat-kimi-menu');
            tierMenu.querySelectorAll('[role="option"]').forEach(o => {
                o.dataset.group = 'tier';
                const title = o.querySelector('.chat-option-title');
                if (title) title.textContent = title.textContent.replace(/\(([^)]+)\)/, '$1');
                const sub = o.querySelector('.chat-option-sub');
                if (sub) sub.textContent = engineDesc[o.dataset.value] || '';
                if (!o.querySelector('.chat-option-plan')) {
                    const plan = document.createElement('span');
                    plan.className = 'chat-option-plan';
                    plan.textContent = enginePlan[o.dataset.value] || '';
                    o.insertBefore(plan, o.querySelector('.chat-option-state'));
                }
            });
            thinkingMenu.querySelectorAll('[role="option"]').forEach(o => {
                o.dataset.group = 'thinking';
                const title = o.querySelector('.chat-option-title');
                const match = title?.textContent.match(/^(.*?)\s*\(([^)]+)\)$/);
                if (title && match) title.textContent = match[1];
                const planText = thinkingPlan[o.dataset.value] || '';
                if (planText && !o.querySelector('.chat-option-plan')) {
                    const plan = document.createElement('span');
                    plan.className = 'chat-option-plan';
                    plan.textContent = planText;
                    o.insertBefore(plan, o.querySelector('.chat-option-state'));
                }
            });
            tierWrap.hidden = true;
            const main = document.querySelector('#chatbotWindow .chat-main');
            if (main && !main.querySelector('.chat-model-top-btn')) {
                const topBtn = document.createElement('button');
                topBtn.type = 'button';
                topBtn.className = 'chat-model-top-btn';
                topBtn.setAttribute('aria-haspopup', 'listbox');
                topBtn.setAttribute('aria-controls', 'chatTierOptions');
                topBtn.setAttribute('aria-expanded', 'false');
                topBtn.innerHTML = '<span class="chat-model-top-label">Jevexa Fast 1.0x</span><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
                topBtn.addEventListener('click', (event) => {
                    event.stopPropagation();
                    if (selectorControls.tier.menu.hidden) openSelector('tier', true, topBtn);
                    else closeSelector('tier', true);
                });
                main.appendChild(topBtn);
            }
            // r169: GPT-style New Chat icon top-right (mobile + desktop).
            if (main && !main.querySelector('.chat-new-top-btn')) {
                const newBtn = document.createElement('button');
                newBtn.type = 'button';
                newBtn.className = 'chat-new-top-btn';
                newBtn.setAttribute('aria-label', 'New chat');
                newBtn.title = 'New chat';
                // r170: GPT-style compose icon (square + pencil) — instantly
                // readable as "new chat", unlike a bare pencil.
                newBtn.innerHTML = '<svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.4 2.6a2.1 2.1 0 0 1 3 3L12 15l-4 1 1-4Z"/></svg>';
                newBtn.addEventListener('click', () => {
                    document.getElementById('chatNewConversation')?.click();
                });
                main.appendChild(newBtn);
            }
            if (main?.querySelector('.chat-model-top-btn')) {
                // r98 (M8): the model top button is the visible engine
                // trigger; the hidden composer tier trigger must not stay
                // keyboard-focusable / screen-reader visible.
                tierWrap.setAttribute('aria-hidden', 'true');
                const tierTrigger = selectorControls.tier.trigger;
                if (tierTrigger) {
                    tierTrigger.disabled = true;
                    tierTrigger.tabIndex = -1;
                }
            }
            updateSelectorDisplay('thinking');
            updateSelectorDisplay('tier');
        }
        // r98 (M3): composer DOM relocation is complete — CSS can now
        // reveal the final bar / stop hiding pre-relocation duplicates.
        document.body.classList.add('jv-chat-ready');
        // r167: clamp the + menu inside the visual viewport at every
        // height. CSS anchored it above the dock with no top clamp, so
        // short windows (845x362) pushed the first rows off-screen
        // (measured top:-63). Same pattern as positionChatSelectMenu.
        const positionPlusMenu = () => {
            if (plusMenu.hidden) return;
            const vv = window.visualViewport;
            const vw = vv ? vv.width : window.innerWidth;
            const vh = vv ? vv.height : window.innerHeight;
            const vTop = vv ? vv.offsetTop : 0;
            const vLeft = vv ? vv.offsetLeft : 0;
            const margin = 8;
            const dock = plusBtn.closest('.chat-composer-dock') || plusBtn;
            const dockRect = dock.getBoundingClientRect();
            plusMenu.style.setProperty('position', 'fixed', 'important');
            plusMenu.style.setProperty('z-index', '100005', 'important');
            plusMenu.style.setProperty('max-height', `${Math.max(120, Math.round(vh - 2 * margin))}px`, 'important');
            plusMenu.style.setProperty('overflow-y', 'auto', 'important');
            plusMenu.style.setProperty('overscroll-behavior', 'contain', 'important');
            const menuWidth = plusMenu.offsetWidth;
            const menuHeight = Math.min(plusMenu.scrollHeight || plusMenu.offsetHeight, vh - 2 * margin);
            let top = dockRect.top - menuHeight - 10;
            if (top < vTop + margin) top = vTop + margin;
            if (top + menuHeight > vTop + vh - margin) top = Math.max(vTop + margin, vTop + vh - menuHeight - margin);
            let left = dockRect.left;
            if (left + menuWidth > vLeft + vw - margin) left = vLeft + vw - menuWidth - margin;
            if (left < vLeft + margin) left = vLeft + margin;
            plusMenu.style.setProperty('top', `${Math.round(top)}px`, 'important');
            plusMenu.style.setProperty('left', `${Math.round(left)}px`, 'important');
            plusMenu.style.setProperty('right', 'auto', 'important');
            plusMenu.style.setProperty('bottom', 'auto', 'important');
            // A transformed/filtered ancestor makes fixed positioning
            // relative to that ancestor, not the viewport (measured:
            // inline top:8 rendered at top:133 on short desktop).
            // Measure the real rect and shift by the delta once.
            const actual = plusMenu.getBoundingClientRect();
            const dx = Math.round(left - actual.left);
            const dy = Math.round(top - actual.top);
            if (dx || dy) {
                plusMenu.style.setProperty('top', `${Math.round(top + dy)}px`, 'important');
                plusMenu.style.setProperty('left', `${Math.round(left + dx)}px`, 'important');
            }
        };
        const setOpen = (open) => {
            if (open) syncImagePickerUI();
            plusMenu.hidden = !open;
            plusBtn.setAttribute('aria-expanded', String(open));
            if (open) {
                plusMenu.querySelectorAll('button').forEach(btn => btn.setAttribute('role', 'menuitem'));
                positionPlusMenu();
                requestAnimationFrame(positionPlusMenu);
            }
        };
        window.addEventListener('resize', positionPlusMenu, { passive: true });
        window.visualViewport?.addEventListener('resize', positionPlusMenu, { passive: true });
        window.JEVEXA_CLOSE_PLUS_MENU = () => setOpen(false);
        plusMenu.addEventListener('keydown', (event) => {
            const items = [...plusMenu.querySelectorAll('button:not([disabled])')];
            const idx = items.indexOf(document.activeElement);
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const next = event.key === 'ArrowDown'
                    ? items[(idx + 1 + items.length) % items.length]
                    : items[(idx - 1 + items.length) % items.length];
                next?.focus({ preventScroll: true });
            } else if (event.key === 'Home') { event.preventDefault(); items[0]?.focus({ preventScroll: true }); }
            else if (event.key === 'End') { event.preventDefault(); items[items.length - 1]?.focus({ preventScroll: true }); }
        });
        plusBtn.addEventListener('click', (event) => {
            event.stopPropagation();
            setOpen(plusMenu.hidden);
        });
        plusMenu.addEventListener('click', (event) => {
            const target = event.target instanceof Element ? event.target : null;
            // Engine picker stays open; action rows close the menu.
            if (target?.closest('#chatAttachButton, #chatWebSearchBtn, #chatToolButton, #chatCreateImageRow')) setOpen(false);
        });
        document.addEventListener('pointerdown', (event) => {
            if (plusMenu.hidden) return;
            const target = event.target instanceof Element ? event.target : null;
            if (target?.closest('#chatPlusMenu, #chatPlusButton, .chat-select-menu')) return;
            setOpen(false);
        }, { capture: true, passive: true });
        document.addEventListener('keydown', (event) => {
            // Menu must exist: theme/density have no menu element in the
            // DOM, and !undefined === true would always "find" theme,
            // swallow Escape here, and block plus/settings/drawer close.
            if (event.key === 'Escape') {
                // r132: a modal above the menu owns this Escape.
                if (['upgrade', 'login'].includes(topEscapeLayer())) return;
                const toolPanelEl = document.getElementById('chatToolPanel');
                if (toolPanelEl?.matches(':popover-open')) {
                    // r118: close only the Tools popover; draft + page stay.
                    event.preventDefault();
                    event.stopImmediatePropagation();
                    try { toolPanelEl.hidePopover(); } catch (_) {}
                    document.getElementById('chatToolButton')?.focus({ preventScroll: true });
                    return;
                }
            }
            const openSelectorName = Object.keys(selectorControls).find(name => selectorControls[name].menu && !selectorControls[name].menu.hidden);
            if (event.key === 'Escape' && openSelectorName) {
                // Close only the open selector; focus returns to its own
                // anchor (engine top button or Instant), never a guess.
                event.preventDefault();
                event.stopImmediatePropagation();
                closeSelector(openSelectorName, true);
                return;
            }
            if (event.key === 'Escape' && !plusMenu.hidden) {
                // r92: Escape closes the menu only, never the chat/page.
                event.preventDefault();
                event.stopImmediatePropagation();
                setOpen(false);
                plusBtn.focus({ preventScroll: true });
            }
        }, true);
    })();

    const toolPanel = document.getElementById('chatToolPanel');
    const imagePicker = document.getElementById('chatImagePicker');
    const createImage = document.getElementById('chatCreateImage');
    toolPanel?.addEventListener('beforetoggle', () => {
        if (imagePicker) imagePicker.disabled = sending;
        syncImagePickerUI();
    });
    imagePicker?.addEventListener('click', () => {
        toolPanel.hidePopover();
        const accept = fileInput.accept;
        fileInput.accept = 'image/jpeg,image/png,image/webp,image/gif';
        try { attachButton.click(); } finally { fileInput.accept = accept; }
    });
    createImage?.addEventListener('click', () => {
        toolPanel?.hidePopover();
        activateImageMode(createImage);
    });
    document.getElementById('chatCreateImageRow')?.addEventListener('click', (event) => {
        activateImageMode(event.currentTarget);
    });
    document.querySelectorAll('[data-image-quality]').forEach(btn => {
        btn.addEventListener('click', () => {
            const q = btn.dataset.imageQuality === 'quality' ? 'quality' : 'standard';
            if (!imageGenerationFlagOn()) { showImageComingSoon(); syncImagePickerUI(); return; }
            if (!imagePlanEligible(q)) { showImageUpgrade(q, btn); syncImagePickerUI(); return; }
            imageQuality = q;
            imageMode = true;
            syncImagePickerUI();
            setStatus(`${imagePriceLabel()} · ${imageAspectRatio} · describe the image, then send.`);
            input?.focus({ preventScroll: true });
        });
    });
    document.getElementById('chatImageAspect')?.addEventListener('change', (event) => {
        imageAspectRatio = IMAGE_ASPECT_RATIOS.includes(event.target.value) ? event.target.value : '1:1';
        syncImagePickerUI();
    });
    document.getElementById('chatImageModeClose')?.addEventListener('click', () => {
        deactivateImageMode();
        input?.focus({ preventScroll: true });
    });
    syncImagePickerUI();

    bindSafe(attachButton, 'click', async () => {
        if (guestAttachmentBlocked()) return;
        try {
            fileInput?.click();
        } catch (error) {
            console.error('Attach button error:', error);
        }
    });
    const scrollBottomBtn = document.getElementById('chatScrollBottom');
    if (messages && scrollBottomBtn) {
        messages.addEventListener('scroll', () => {
            const nearBottom = isScrolledNearBottom(120);
            if (!nearBottom && sending) {
                userScrolledUpDuringStream = true;
            } else if (nearBottom) {
                userScrolledUpDuringStream = false;
            }
            updateScrollBottomButton();
        }, { passive: true });

        bindSafe(scrollBottomBtn, 'click', () => {
            userScrolledUpDuringStream = false;
            messages.scrollTo({ top: messages.scrollHeight, behavior: 'smooth' });
            scrollBottomBtn.hidden = true;
            scrollBottomBtn.classList.remove('visible');
        });
    }
    function resumeChatSession(force = false) {
        const uid = historyUserId || activeAuthUserId || getPersistedUserId();
        if (uid) {
            loadConversation(uid, force);
            renderChatHistory();
            const statusText = document.getElementById('chatbotStatusText') || document.querySelector('.chatbot-info .status');
            if (statusText && (statusText.textContent.includes('Sign-in') || statusText.textContent === 'Offline')) {
                setChatHeaderConnLabel(statusText, 'AI chat • Online');
            }
            const signInPrompt = document.getElementById('chatSignInPrompt');
            if (signInPrompt) signInPrompt.hidden = true;
        }
    }
    window.JEVEXA_RESUME_CHAT = resumeChatSession;

    // Early synchronous hydration from persisted auth to prevent blank/stale hydration flash
    const earlyPersistedUid = getPersistedUserId();
    if (earlyPersistedUid) {
        try {
            historyUserId = earlyPersistedUid;
            activeAuthUserId = earlyPersistedUid;
            loadConversation(earlyPersistedUid, false);
            const statusText = document.getElementById('chatbotStatusText') || document.querySelector('.chatbot-info .status');
            setChatHeaderConnLabel(statusText, 'AI chat • Online');
            const signInPrompt = document.getElementById('chatSignInPrompt');
            if (signInPrompt) signInPrompt.hidden = true;
        } catch (e) {
            console.warn('Early chat hydration notice:', e);
        }
    } else {
        restoreChatDraft(null);
    }

    function flushChatStateBeforeUnload() {
        saveChatDraft();
        if (sending && typeof activeStreamFinalizeFn === 'function') {
            try { activeStreamFinalizeFn(); } catch (_) {}
        } else if (activeChatId && conversation.length > 0 && chatCustomSettings.saveHistory !== false) {
            const activeSess = chatSessions.find(item => item.id === activeChatId);
            if (activeSess) {
                activeSess.messages = conversation.slice(-100);
                activeSess.updatedAt = Date.now();
                saveChatSessions();
                if (historyUserId) {
                    try {
                        localStorage.setItem(activeChatKey(historyUserId), activeChatId);
                    } catch (_) {}
                    void syncChatSessionToServer('PUT', activeSess, { keepalive: true });
                }
            }
        }
    }
    window.addEventListener('pagehide', flushChatStateBeforeUnload);
    window.addEventListener('beforeunload', flushChatStateBeforeUnload);

    window.JEVEXA_SYNC_CHAT_AUTH = (user, explicitSession = null) => {
        const userId = user?.id || explicitSession?.user?.id || null;
        if (activeAuthUserId && activeAuthUserId !== userId) clearAccountChatState();
        activeAuthUserId = userId;
        if (userId) {
            if (explicitSession?.access_token) cacheAuthSession(explicitSession);
        } else {
            cachedAuthSession = null;
        }
        const statusText = document.getElementById('chatbotStatusText') || document.querySelector('.chatbot-info .status');
        setChatHeaderConnLabel(statusText, userId ? 'AI chat • Online' : 'AI chat • Guest preview · Sign in free for full access');
        updateChatWelcome(user || explicitSession?.user || null);
        if (userId) {
            const signInPrompt = document.getElementById('chatSignInPrompt');
            if (signInPrompt) signInPrompt.hidden = true;
            loadConversation(userId);
            void initializeChatSession(explicitSession || { user: user || { id: userId } });
            try {
                const pendingPrompt = sessionStorage.getItem('jevexa_pending_chat_prompt');
                const chatInput = document.getElementById('chatInput');
                if (pendingPrompt && chatInput && !chatInput.value.trim()) {
                    chatInput.value = pendingPrompt;
                    sessionStorage.removeItem('jevexa_pending_chat_prompt');
                    window.showToast?.('Signed in — your saved message is ready. Tap send.');
                }
            } catch (_) {}
        } else {
            const signInPrompt = document.getElementById('chatSignInPrompt');
            if (signInPrompt) signInPrompt.hidden = false;
            syncGuestChatIndicator();
            lockChatTiers();
        }
    };
    window.addEventListener('jevexa:auth-changed', (evt) => {
        window.JEVEXA_SYNC_CHAT_AUTH?.(evt?.detail?.user || null);
    });

    window.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
            const chatbotWin = document.getElementById('chatbotWindow');
            if (chatbotWin && chatbotWin.classList.contains('open')) {
                resumeChatSession(false);
            }
        }
    });

    window.addEventListener('storage', event => {
        if (event.key && historyUserId && (event.key.includes(historyUserId) || event.key === 'jevexa_persisted_credits')) {
            const chatbotWin = document.getElementById('chatbotWindow');
            if (chatbotWin && chatbotWin.classList.contains('open')) {
                resumeChatSession(false);
            }
        }
    });

    function initChatSidebarMinimize() {
        const chatbotWin = document.getElementById('chatbotWindow');
        const collapseBtn = document.getElementById('chatSidebarCollapseBtn');
        const expandBtn = document.getElementById('chatSidebarExpandBtn');
        if (!chatbotWin || !collapseBtn || !expandBtn) return;

        const applyMinimized = (minimized) => {
            const active = Boolean(minimized) && window.innerWidth >= 768;
            chatbotWin.setAttribute('data-sidebar-minimized', active ? 'true' : 'false');
            collapseBtn.setAttribute('aria-expanded', String(!active));
            expandBtn.setAttribute('aria-expanded', String(!active));
            expandBtn.hidden = !active;
            // r150: exactly one toggle icon — the in-sidebar collapse
            // button is hidden (not just faded) while collapsed.
            collapseBtn.hidden = active;
            collapseBtn.tabIndex = active ? -1 : 0;
        };

        try {
            applyMinimized(localStorage.getItem('jevexa_chat_sidebar_minimized') === 'true');
        } catch (_) {}

        const toggleMinimized = () => {
            const next = chatbotWin.getAttribute('data-sidebar-minimized') !== 'true';
            applyMinimized(next);
            try { localStorage.setItem('jevexa_chat_sidebar_minimized', String(next)); } catch (_) {}
        };

        bindSafe(collapseBtn, 'click', toggleMinimized);
        bindSafe(expandBtn, 'click', toggleMinimized);
        window.addEventListener('resize', () => {
            if (window.innerWidth < 768) {
                chatbotWin.setAttribute('data-sidebar-minimized', 'false');
                expandBtn.hidden = true;
            } else {
                try { applyMinimized(localStorage.getItem('jevexa_chat_sidebar_minimized') === 'true'); } catch (_) {}
            }
        }, { passive: true });
        return toggleMinimized;
    }

    function initVoiceInput() {
        const voiceBtn = document.getElementById('chatVoiceBtn');
        const stopInline = document.getElementById('chatVoiceStopInline');
        const bar = document.getElementById('chatVoiceStatusBar');
        const textEl = document.getElementById('chatVoiceStatusText');
        if (!voiceBtn) return;

        const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!SpeechRec) {
            voiceBtn.dataset.voiceSupported = 'false';
            voiceBtn.title = 'Voice input unavailable in this browser (use Chrome, Edge, or Safari)';
        }

        const startListening = () => {
            if (!SpeechRec) {
                setStatus('Voice input is not supported in this browser. Try Chrome, Edge, or Safari.');
                notifyChat('Voice input is not supported in this browser.', { isError: true });
                return;
            }
            if (isListeningVoice) {
                stopVoiceRecognition();
                return;
            }
            try {
                const rec = new SpeechRec();
                rec.continuous = true;
                rec.interimResults = true;
                const langPref = chatCustomSettings.language || 'auto';
                const speechLangMap = {
                    en: 'en-US',
                    urdu: 'ur-PK',
                    roman_urdu: 'ur-PK',
                    hindi: 'hi-IN',
                    es: 'es-ES',
                    fr: 'fr-FR',
                    de: 'de-DE',
                    ar: 'ar-SA'
                };
                rec.lang = speechLangMap[langPref] || (navigator.language || 'en-US');

                const baseValue = input?.value ? `${input.value.trimEnd()} ` : '';
                let finalTranscript = '';

                rec.onstart = () => {
                    isListeningVoice = true;
                    voiceBtn.classList.add('is-listening');
                    voiceBtn.setAttribute('aria-pressed', 'true');
                    voiceBtn.setAttribute('aria-label', 'Stop voice recording');
                    voiceBtn.innerHTML = '<svg class="jv-composer-icon" viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true" focusable="false"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>';
                    if (bar) bar.hidden = false;
                    if (textEl) textEl.textContent = 'Listening… speak your prompt';
                };
                rec.onresult = (event) => {
                    let interim = '';
                    for (let i = event.resultIndex; i < event.results.length; i++) {
                        const transcript = event.results[i][0]?.transcript || '';
                        if (event.results[i].isFinal) finalTranscript += transcript;
                        else interim += transcript;
                    }
                    if (input) {
                        input.value = `${baseValue}${finalTranscript}${interim}`.trimStart();
                        resizeChatInput();
                        saveChatDraft();
                        updateComposerCreditEstimate();
                    }
                    if (textEl) textEl.textContent = interim ? `Heard: "${interim.slice(-60)}"` : 'Listening… speak your prompt';
                };
                rec.onerror = (event) => {
                    const errCode = event?.error || '';
                    if (errCode === 'not-allowed' || errCode === 'permission-denied' || errCode === 'service-not-allowed') {
                        setStatus('Microphone access denied. Allow microphone permission in your browser settings, then try again.');
                        notifyChat('Microphone permission denied', { isError: true });
                    } else if (errCode === 'audio-capture') {
                        setStatus('No microphone was found. Connect a microphone and try again.');
                        notifyChat('No microphone found', { isError: true });
                    } else if (errCode === 'network') {
                        setStatus('Voice recognition needs a network connection in this browser. Check your connection and try again.');
                        notifyChat('Voice recognition network error', { isError: true });
                    } else if (errCode === 'no-speech') {
                        setStatus('No speech was heard. Tap the microphone and speak again.');
                    } else if (errCode !== 'aborted') {
                        setStatus('Voice recognition stopped. Please try again.');
                    }
                    stopVoiceRecognition();
                };
                rec.onend = () => {
                    stopVoiceRecognition();
                    refocusChatInputIfKeyboardOpen();
                };
                activeSpeechRecognition = rec;
                rec.start();
            } catch {
                stopVoiceRecognition();
                setStatus('Could not start microphone recognition.');
            }
        };

        bindSafe(voiceBtn, 'click', startListening);
        if (stopInline) bindSafe(stopInline, 'click', stopVoiceRecognition);
    }

    let heavyChatInitDone = false;
    initVirtualViewportTracking();
    function ensureHeavyChatInit() {
        if (heavyChatInitDone) return;
        heavyChatInitDone = true;
        initChatSidebarDrawer();
        initStudioNavigation();
        initChatSidebarResizer();
        const toggleSidebarMin = initChatSidebarMinimize();
        initChatCustomizationSuite();
        initVoiceInput();
        initVirtualViewportTracking();
        // Compile the multilingual intent patterns off the first keypress path.
        window.requestIdleCallback?.(() => detectClientImageIntent('Chat'));
        loadCustomSettings(historyUserId || null);
        loadMemories(historyUserId || null);
        updateSidebarProfile();

        // Active / Archived sidebar filter tabs
        const viewTabs = document.querySelectorAll('#chatSidebarViewTabs .chat-view-tab');
        viewTabs.forEach(tab => {
            bindSafe(tab, 'click', () => {
                const next = tab.dataset.chatView === 'archived' ? 'archived' : 'active';
                chatViewFilter = next;
                viewTabs.forEach(t => {
                    const act = t === tab;
                    t.classList.toggle('active', act);
                    t.setAttribute('aria-selected', String(act));
                });
                renderChatHistory();
            });
        });

        // Sidebar profile action button
        bindSafe(document.getElementById('chatProfileActionBtn'), 'click', () => {
            if (activeAuthUserId) {
                document.getElementById('chatOpenCustomizationBtn')?.click();
            } else {
                window.openLogin?.();
            }
        });

        // Global flagship keyboard shortcuts inside open chatbot
        document.addEventListener('keydown', (e) => {
            const win = document.getElementById('chatbotWindow');
            if (!win || !win.classList.contains('open')) return;
            // r98: never fire behind Settings/confirm or while editing a
            // settings field (Ctrl+Shift+N aborted replies mid-typing).
            if (document.getElementById('chatCustomizationModal')?.classList.contains('open')) return;
            if (document.getElementById('chatConfirmModal')?.classList.contains('open')) return;
            const t = e.target;
            if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)
                && t.id !== 'chatInput' && t.id !== 'chatHistorySearchInput') return;
            const mod = e.ctrlKey || e.metaKey;
            if (!mod) return;
            const key = e.key.toLowerCase();
            if (key === 'k' && !e.shiftKey) {
                e.preventDefault();
                showHistorySearch();
            } else if (key === 'n' && e.shiftKey) {
                e.preventDefault();
                createChatSession();
            } else if (key === 's' && e.shiftKey && window.innerWidth >= 768) {
                e.preventDefault();
                toggleSidebarMin?.();
            }
        });
    }

    bindSafe(document.getElementById('chatbotToggle'), 'click', () => {
        ensureHeavyChatInit();
        updateChatWelcome();
        resumeChatSession(false);
        void initializeChatSession();
    });
    if (typeof supabaseClient !== 'undefined' && supabaseClient?.auth?.onAuthStateChange) {
        supabaseClient.auth.onAuthStateChange((_event, session) => {
            window.JEVEXA_SYNC_CHAT_AUTH?.(session?.user || null, session || null);
        });
    }
    if (typeof supabaseClient !== 'undefined' && supabaseClient?.auth?.getSession) {
        window.setTimeout(() => void initializeChatSession(), 0);
    }
    fileInput?.addEventListener('change', async () => {
        try {
            await addAttachments(Array.from(fileInput.files || []));
        } catch (error) {
            console.error('Could not read chat attachment:', error);
            setStatus(error?.message || 'Could not read the selected attachment.');
        } finally {
            fileInput.value = '';
        }
    });

    const dropTarget = document.getElementById('chatForm') || document.getElementById('chatbotWindow');
    if (dropTarget) {
        ['dragenter', 'dragover'].forEach(eventName => {
            dropTarget.addEventListener(eventName, e => {
                e.preventDefault();
                e.stopPropagation();
                dropTarget.classList.add('is-dragover');
            });
        });
        ['dragleave', 'dragend', 'drop'].forEach(eventName => {
            dropTarget.addEventListener(eventName, e => {
                e.preventDefault();
                e.stopPropagation();
                dropTarget.classList.remove('is-dragover');
            });
        });
        dropTarget.addEventListener('drop', async e => {
            const files = Array.from(e.dataTransfer?.files || []);
            if (files.length > 0) {
                try { await addAttachments(files); }
                catch (_) { setStatus(chatT('Could not read the selected attachment. Please try again.'), true); }
            }
        });
    }

    input?.addEventListener('paste', async e => {
        const files = Array.from(e.clipboardData?.files || []);
        if (files.length > 0) {
            e.preventDefault();
            try { await addAttachments(files); }
            catch (_) { setStatus(chatT('Could not read the selected attachment. Please try again.'), true); }
        }
    });

    bindSafe(document.getElementById('chatNewConversation'), 'click', () => {
        createChatSession();
    });

    document.getElementById('chatHistorySearch')?.addEventListener('input', renderChatHistory);
    // r150: Escape in Search Chats clears the query first, then closes
    // the search/drawer — it never falls through to page navigation.
    document.getElementById('chatHistorySearch')?.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        const searchInput = event.currentTarget;
        if (searchInput.value) {
            searchInput.value = '';
            renderChatHistory();
            return;
        }
        searchInput.blur();
        if (window.innerWidth < 768) {
            document.getElementById('chatSidebar')?.classList.remove('open');
            document.getElementById('chatbotWindow')?.classList.remove('chat-history-open');
        }
    });
    bindSafe(document.getElementById('chatHistorySearchClear'), 'click', () => {
        const searchInput = document.getElementById('chatHistorySearch');
        if (searchInput) searchInput.value = '';
        renderChatHistory();
        searchInput?.focus();
    });
    const isChatPath = typeof location !== 'undefined' && /^\/tools\/(?:ai-)?chatbot\/?$/i.test(location.pathname || '');
    if (isChatPath || document.getElementById('chatbotWindow')?.classList.contains('open')) {
        ensureHeavyChatInit();
    } else if (typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(ensureHeavyChatInit, { timeout: 600 });
    } else {
        window.setTimeout(ensureHeavyChatInit, 80);
    }
    document.getElementById('chatDensity')?.addEventListener('change', event => {
        document.getElementById('chatbotWindow')?.setAttribute('data-chat-density', event.target.value);
        chatCustomSettings.density = event.target.value;
        saveCustomSettings(historyUserId);
    });
    document.getElementById('chatTier')?.addEventListener('change', () => {
        const tier = tierSelect.value;
        // Defensive: Ensure maximum values are valid before comparison
        const currentMaximumChatTier = typeof maximumChatTier === 'string' && maximumChatTier.length > 0 ? maximumChatTier : 'lite';
        if (tierOrder.indexOf(tier) > tierOrder.indexOf(currentMaximumChatTier)) {
            tierSelect.value = currentTier;
            updateSelectorDisplay('tier');
            const requiredPlan = requiredPlanFor('tier', tier);
            if (typeof window.JEVEXA_SHOW_UPGRADE_MODAL === 'function') {
                window.JEVEXA_SHOW_UPGRADE_MODAL(requiredPlan, 'this model tier');
            } else if (typeof window.showToast === 'function') {
                window.showToast(`Upgrade to ${requiredPlan} Plan to unlock this model tier.`);
            } else {
                setStatus(`Upgrade to ${requiredPlan} Plan to unlock this model tier.`);
            }
            return;
        }
        currentTier = tier;
        updateSelectorDisplay('tier');
        setStatus(formatMinimalStatus({ tier, webSearch: webSearchEnabled }));
        const statusText = document.getElementById('chatbotStatusText') || document.querySelector('.chatbot-info .status');
        if (statusText && activeAuthUserId) setChatHeaderConnLabel(statusText, 'AI chat • Online');
    });
    document.getElementById('chatThinking')?.addEventListener('change', () => {
        const selected = thinkingSelect.value;
        // Defensive: Ensure maximum values are valid before comparison
        const currentMaximumThinkingLevel = thinkingOrder.includes(maximumThinkingLevel) ? maximumThinkingLevel : 'low';
        if (thinkingOrder.indexOf(selected) > thinkingOrder.indexOf(currentMaximumThinkingLevel)) {
            thinkingSelect.value = currentThinkingLevel;
            updateSelectorDisplay('thinking');
            const requiredPlan = thinkingRequiredPlan[selected] || 'Lite';
            if (typeof window.JEVEXA_SHOW_UPGRADE_MODAL === 'function') {
                window.JEVEXA_SHOW_UPGRADE_MODAL(requiredPlan, 'advanced thinking');
            } else if (typeof window.showToast === 'function') {
                window.showToast(`Upgrade to ${requiredPlan} Plan to unlock this feature.`);
            } else {
                setStatus(`Upgrade to ${requiredPlan} Plan to unlock this feature.`);
            }
            return;
        }
        currentThinkingLevel = selected;
        chatCustomSettings.defaultThinking = selected;
        syncChatDefaults();
        saveCustomSettings(historyUserId);
        updateSelectorDisplay('thinking');
    });
    // r132: chatDefaultThinking is owned by the settings suite
    // (liveControls -> syncSettingsFromInputs, applied on Done,
    // restored on Cancel). The former handler here dispatched a
    // composer change immediately, leaking past Cancel.
    function handleWebSearchButtonActivation(event) {
        if (event) {
            event.preventDefault();
            event.stopPropagation();
        }
        closeOtherSelectors();
        const btn = document.getElementById('chatWebSearchBtn');
        if (!isWebSearchAllowed()) {
            webSearchEnabled = false;
            syncWebSearchUI();
            if (typeof window.JEVEXA_SHOW_UPGRADE_MODAL === 'function') {
                window.JEVEXA_SHOW_UPGRADE_MODAL('Pro', 'Live Web Search', btn);
            } else {
                setStatus('Live Web Search requires Pro ($15/mo · 15/day), Max ($29/mo · 50/day), or Ultra ($49/mo · 150/day), +6 credits per search query.', true);
                window.showToast?.('Live Web Search requires Pro, Max, or Ultra (+6 credits per search query). Visit /pricing to upgrade.');
            }
            return;
        }
        webSearchEnabled = !webSearchEnabled;
        const uid = historyUserId || activeAuthUserId;
        saveWebSearchPref(uid, webSearchEnabled);
        if (activeChatId) {
            const activeSess = chatSessions.find(item => item.id === activeChatId);
            if (activeSess) {
                activeSess.webSearch = webSearchEnabled;
                saveChatSessions();
            }
        }
        syncWebSearchUI();
        setStatus(formatMinimalStatus({ tier: currentTier, webSearch: webSearchEnabled }));
    }

    document.getElementById('chatWebSearchBtn')?.addEventListener('click', handleWebSearchButtonActivation);
    syncWebSearchUI();
    // r98: settings Clear All is bound once in the settings suite; the
    // former fallback binding here opened the confirm modal twice.
    const standaloneClearAllBtn = document.getElementById('chatClearAll');
    if (standaloneClearAllBtn) bindSafe(standaloneClearAllBtn, 'click', () => clearAllConversations());

    bindSafe(document.getElementById('chatbotWindow'), 'click', event => {
        if (event.target === document.getElementById('chatbotWindow')) {
            document.getElementById('chatSidebar')?.classList.remove('open');
            document.getElementById('chatbotWindow')?.classList.remove('chat-history-open');
        }
    }, {
        matches: event => event.target === document.getElementById('chatbotWindow'),
        getKey: () => document.getElementById('chatbotWindow')
    });

    if (upgradeLink) {
        bindSafe(upgradeLink, 'click', (event) => {
            event.preventDefault();
            if (typeof window.JEVEXA_SHOW_UPGRADE_MODAL === 'function') {
                window.JEVEXA_SHOW_UPGRADE_MODAL('Pro', 'AI Chat Credits', upgradeLink);
            } else if (typeof window.JEVEXA_SCROLL_TO_PRICING === 'function') {
                window.JEVEXA_SCROLL_TO_PRICING('pro');
            } else {
                window.JEVEXA_CLOSE_ALL_WORKSPACES?.();
                const pricingSection = document.getElementById('pricing');
                if (pricingSection) pricingSection.scrollIntoView({ behavior: 'smooth' });
            }
        });
    }

    function appendServicePricing(services) {
        const content = document.getElementById('settingsContent');
        // B12 race: this resolves async; if the user switched Settings
        // section meanwhile, the transactions node (Billing only) is
        // gone and the card must not append into the wrong section.
        if (!content || !content.querySelector('#settingsTransactions')
            || content.querySelector('#creditServicePricing')) return;
        const legacyRetiredKeys = new Set([
            'document_ai',
            'social_media',
            'analytics',
            'user_admin',
            'rpa',
            'voice_ai',
            'data_enrichment',
            'enterprise_security'
        ]);
        const visibleServices = (Array.isArray(services) ? services : []).filter(service => {
            const key = typeof service?.service_key === 'string' ? service.service_key.trim().toLowerCase() : '';
            if (legacyRetiredKeys.has(key)) return false;
            if (!service?.enabled || service?.integration_status === 'unavailable') return false;
            if (service?.display_name === 'Legacy service (disabled)') return false;
            return true;
        });
        const card = document.createElement('section');
        card.className = 'settings-card';
        card.id = 'creditServicePricing';
        const heading = document.createElement('div');
        heading.className = 'settings-card-heading';
        heading.innerHTML = '<h3>Service availability &amp; pricing</h3><p>Only connected services can use credits. Variable AI usage is charged from provider-reported tokens.</p>';
        card.appendChild(heading);

        visibleServices.forEach(service => {
            const row = document.createElement('div');
            row.className = 'settings-service-row';
            const name = document.createElement('strong');
            name.textContent = service.display_name;
            const price = document.createElement('span');
            price.textContent = service.service_key === 'team_admin' ? 'Included in plan'
                : Number(service.credits_per_1000_tokens || 1).toFixed(1) + 'x · 1 credit per 1,000 base tokens';
            row.append(name, price);
            card.appendChild(row);
        });
        content.appendChild(card);
    }

    async function loadCreditDetails() {
        const list = document.getElementById('settingsTransactions');
        if (!list) return;
        try {
            const { data: userData, error: userError } = await supabaseClient.auth.getUser();
            if (userError || !userData?.user) throw new Error('Please sign in again to view transactions.');
            const [ledgerResult, reservationResult] = await Promise.all([
                supabaseClient
                    .from('credit_transactions')
                    .select('amount,description,type,service,status,created_at')
                    .eq('user_id', userData.user.id)
                    .order('created_at', { ascending: false })
                    .limit(50),
                supabaseClient
                    .from('credit_reservations')
                    .select('reserved_credits,service,status,created_at,completed_at')
                    .eq('user_id', userData.user.id)
                    .in('status', ['reserved', 'released'])
                    .order('created_at', { ascending: false })
                    .limit(50)
            ]);
            if (ledgerResult.error || reservationResult.error) {
                throw new Error('Transaction history is unavailable right now.');
            }
            // B12 race: section may have switched while loading; never
            // write into a detached/replaced transactions list.
            if (!list.isConnected || document.getElementById('settingsTransactions') !== list) return;
            list.replaceChildren();
            const entries = [
                ...(ledgerResult.data || []).map(transaction => ({
                    description: transaction.description || transaction.type || 'Credit activity',
                    service: transaction.service,
                    status: transaction.status,
                    created_at: transaction.created_at,
                    amount: Number(transaction.amount) || 0
                })),
                ...(reservationResult.data || []).map(reservation => ({
                    description: reservation.status === 'reserved'
                        ? 'AI request credits held'
                        : 'Failed AI request — credits released',
                    service: reservation.service,
                    status: reservation.status,
                    created_at: reservation.status === 'released'
                        ? (reservation.completed_at || reservation.created_at)
                        : reservation.created_at,
                    amountLabel: reservation.status === 'reserved'
                        ? `${reservation.reserved_credits} held`
                        : `${reservation.reserved_credits} released`
                }))
            ].sort((left, right) => (Date.parse(right.created_at || '') || 0) - (Date.parse(left.created_at || '') || 0)).slice(0, 50);
            if (!entries.length) {
                const empty = document.createElement('p');
                empty.className = 'settings-muted';
                empty.textContent = 'No credit transactions yet.';
                list.appendChild(empty);
            } else {
                entries.forEach(transaction => {
                    const row = document.createElement('div');
                    row.className = 'settings-transaction';
                    const label = document.createElement('span');
                    const title = document.createElement('strong');
                    title.textContent = transaction.description || transaction.type || 'Credit activity';
                    const details = document.createElement('small');
                    const date = transaction.created_at ? (window.JEVEXA_TIME?.formatDateTime(transaction.created_at) || new Date(transaction.created_at).toLocaleString()) : 'Date unavailable';
                    details.textContent = [transaction.service, transaction.status, date].filter(Boolean).join(' · ');
                    label.append(title, details);
                    const amount = document.createElement('b');
                    if (transaction.amountLabel) {
                        amount.textContent = transaction.amountLabel;
                    } else {
                        const value = transaction.amount;
                        amount.textContent = `${value > 0 ? '+' : ''}${value}`;
                    }
                    row.append(label, amount);
                    list.appendChild(row);
                });
            }

            try {
                const session = await getSession();
                const pricing = await requestJson('/api/credits/pricing', session);
                appendServicePricing(pricing.services);
            } catch (_) {}
        } catch (error) {
            if (!list.isConnected || document.getElementById('settingsTransactions') !== list) return;
            const message = document.createElement('p');
            message.className = 'settings-muted';
            message.textContent = error?.message || 'Could not load credit details.';
            list.replaceChildren(message);
        }
    }

    window.JEVEXA_RECONCILE_PENDING = async () => {
        try {
            const session = await getSession();
            if (session) {
                await reconcilePendingRequest(session);
                await refreshDisplayedCredits();
            }
        } catch (_) {}
    };

    window.JEVEXA_STOP_CHAT_MEDIA = () => {
        stopSpeechPlayback();
        stopVoiceRecognition();
    };
    window.JEVEXA_CLEAR_ACCOUNT_STATE = clearAccountChatState;

    window.JEVEXA_CREDITS = {
        refreshHistory: loadCreditDetails,
        fetchBalance: refreshDisplayedCredits,
        updateBalance: (newBalance) => {
            if (newBalance !== undefined && newBalance !== null) {
                window.JEVEXA_UPDATE_CREDIT_BALANCE?.(newBalance);
            }
            return refreshDisplayedCredits();
        }
    };
})();
