(() => {
    if (window.__JEVEXA_CONTENT_BOUND) return;
    window.__JEVEXA_CONTENT_BOUND = true;
    const bindSafe = (target, type, handler, options) => {
        if (window.JEVEXA_SAFE_INTERACTION?.bind) {
            window.JEVEXA_SAFE_INTERACTION.bind(target, type, handler, options);
        } else {
            target?.addEventListener(type, handler, options?.listenerOptions);
        }
    };
    // r179 Regional Core: manual timezone / formats / number locale via
    // script.js window.JEVEXA_REGIONAL; device-zone fallback if absent.
    const regionalDate = (value, options) =>
        window.JEVEXA_REGIONAL?.formatDate?.(value, options) ?? new Date(value).toLocaleDateString(undefined, options);
    const regionalDateTime = (value, options) =>
        window.JEVEXA_REGIONAL?.formatDateTime?.(value, options) ?? new Date(value).toLocaleString(undefined, options);
    const regionalTime = (value, options) =>
        window.JEVEXA_REGIONAL?.formatTime?.(value, options) ?? new Date(value).toLocaleTimeString(undefined, options);
    const regionalNumber = (value, options) =>
        window.JEVEXA_REGIONAL?.formatNumber?.(value, options) ?? Number(value).toLocaleString(undefined, options);
    function initContentEngine() {
        const form = document.getElementById('contentForm');
    const topicInput = document.getElementById('contentTopic');
    const typeInput = document.getElementById('contentType');
    const toneInput = document.getElementById('contentTone');
    const lengthInput = document.getElementById('contentLength');
    const generateButton = document.getElementById('contentGenerate');
    const status = document.getElementById('contentStatus');
    const output = document.getElementById('contentOutput');
    const copyButton = document.getElementById('contentCopy');
    const downloadButton = document.getElementById('contentDownload');
    const downloadMdButton = document.getElementById('contentDownloadMd');
    const historyButton = document.getElementById('contentHistoryBtn');
    const historyCountBadge = document.getElementById('contentHistoryCount');
    const historyDrawer = document.getElementById('contentHistoryDrawer');
    const historyCloseBtn = document.getElementById('contentHistoryClose');
    const historyBackdrop = document.getElementById('contentHistoryBackdrop');
    const historyList = document.getElementById('contentHistoryList');
    const historyClearBtn = document.getElementById('contentClearHistoryBtn');
    const historyFooterCount = document.getElementById('contentHistoryFooterCount');
    const presetsRow = document.getElementById('contentPresetsRow');

    if (!form || !topicInput || !typeInput || !toneInput || !lengthInput
        || !generateButton || !status || !output || !copyButton || !downloadButton) {
        return;
    }

    let requestInFlight = false;

    // r150: every dynamic string goes through the shared i18n engine
    // (English source string is the dictionary key, {name} placeholders).
    function t(source, params) {
        if (typeof window.JEVEXA_I18N?.t === 'function') return window.JEVEXA_I18N.t(source, params);
        let out = source;
        if (params) Object.keys(params).forEach(k => { out = out.split(`{${k}}`).join(String(params[k])); });
        return out;
    }

    // Client deadlines must sit ABOVE the server cascade deadlines
    // (guest 60s, signed-in tool 90s in worker-reliability.mjs) plus a
    // safety margin, otherwise a slow-but-successful generation is
    // aborted client-side first and the guest try / reservation is lost
    // with no output. Turnstile token acquisition happens before the
    // guest timer starts, so it never eats into this budget.
    const GUEST_CONTENT_TIMEOUT_MS = 75000;
    const SIGNED_CONTENT_TIMEOUT_MS = 105000;
    // Output token caps (worker.js CONTENT_MAX_TOKENS; guest Long is
    // capped lower). Disclosed in the UI and used as the fallback limit
    // in truncation notices when the server sends no explicit limit.
    const SIGNED_CONTENT_TOKEN_CAPS = { short: 300, medium: 700, long: 1200 };
    const GUEST_CONTENT_TOKEN_CAPS = { short: 300, medium: 700, long: 750 };

    // Last successfully generated output (display text + raw markdown).
    // A failed regeneration must never destroy it.
    let lastOutputText = '';
    let lastOutputRaw = '';
    // Failed request eligible for an idempotent retry: retrying the
    // exact same brief reuses the requestId so a guest try / credit
    // reservation is never burned twice for one request. Editing the
    // brief makes it a new request with a fresh id.
    let lastFailedRequest = null;

    function formSnapshot() {
        return {
            topic: topicInput.value.trim(),
            type: typeInput.value,
            tone: toneInput.value,
            length: lengthInput.value
        };
    }

    function sameSnapshot(a, b) {
        return Boolean(a && b && a.topic === b.topic && a.type === b.type
            && a.tone === b.tone && a.length === b.length);
    }

    function requestIdFor(snapshot) {
        if (lastFailedRequest && sameSnapshot(lastFailedRequest.snapshot, snapshot)) {
            return lastFailedRequest.requestId;
        }
        return createRequestId();
    }

    function setStatus(message, state = 'info') {
        status.textContent = message;
        status.dataset.state = state;
    }

    // Lock every generation parameter while a request runs so the brief
    // on screen always matches the request in flight. The Generate
    // button's whole box is pinned (flex none + captured width/height as
    // min AND max) so it can never balloon into a tall purple block.
    // First-attempt difference: only the first generation inserts the
    // skeleton into the output panel (a retry keeps the previous result
    // + a note), which grows the grid row and stretches the flex-column
    // form; pinning height alone left width/min-height free and, worse,
    // captured an already-stretched offsetHeight verbatim. So the
    // captured height is clamped to the design height (48px, mirrored
    // as height/min/max in styles.css) and the pin is re-applied when
    // the skeleton is inserted (showContentProcessing). The label never
    // changes during loading and white-space:nowrap keeps it one line,
    // so no label change can resize the button either.
    const GENERATE_BUTTON_MAX_HEIGHT_PX = 48;
    let pinnedGenerateBox = null;
    function pinGenerateButton() {
        if (!pinnedGenerateBox) {
            const h = generateButton.offsetHeight || 0;
            const w = generateButton.offsetWidth || 0;
            pinnedGenerateBox = {
                height: h > 0 ? Math.min(h, GENERATE_BUTTON_MAX_HEIGHT_PX) : GENERATE_BUTTON_MAX_HEIGHT_PX,
                width: w > 0 ? w : 0
            };
        }
        const { height, width } = pinnedGenerateBox;
        generateButton.style.flex = '0 0 auto'; // flex: none
        generateButton.style.flexGrow = '0';
        generateButton.style.flexShrink = '0';
        generateButton.style.boxSizing = 'border-box';
        generateButton.style.whiteSpace = 'nowrap';
        generateButton.style.height = `${height}px`;
        generateButton.style.minHeight = `${height}px`;
        generateButton.style.maxHeight = `${height}px`;
        if (width > 0) {
            generateButton.style.width = `${width}px`;
            generateButton.style.minWidth = `${width}px`;
            generateButton.style.maxWidth = `${width}px`;
        }
    }
    function unpinGenerateButton() {
        pinnedGenerateBox = null;
        generateButton.style.flex = '';
        generateButton.style.flexGrow = '';
        generateButton.style.flexShrink = '';
        generateButton.style.boxSizing = '';
        generateButton.style.whiteSpace = '';
        generateButton.style.height = '';
        generateButton.style.minHeight = '';
        generateButton.style.maxHeight = '';
        generateButton.style.width = '';
        generateButton.style.minWidth = '';
        generateButton.style.maxWidth = '';
    }
    function setGeneratingUI(active) {
        generateButton.disabled = active;
        topicInput.disabled = active;
        typeInput.disabled = active;
        toneInput.disabled = active;
        lengthInput.disabled = active;
        presetsRow?.querySelectorAll('.content-preset-chip').forEach(chip => { chip.disabled = active; });
        form.setAttribute('aria-busy', String(active));
        output.setAttribute('aria-busy', String(active));
        if (active) pinGenerateButton();
        else unpinGenerateButton();
    }

    function capturePreviousOutput() {
        if (lastOutputText) return lastOutputText;
        const current = (output.textContent || '').trim();
        if (current && !output.querySelector('.content-processing-container')) return output.textContent;
        return '';
    }

    // Restore the previous result after a failed regeneration and make
    // Copy/Download usable again. Returns true when something was kept.
    function restorePreviousOutput(previousText) {
        const text = previousText || lastOutputText;
        if (!text) {
            if (output.querySelector('.content-processing-container')) output.textContent = '';
            copyButton.disabled = true;
            downloadButton.disabled = true;
            if (downloadMdButton) downloadMdButton.disabled = true;
            return false;
        }
        output.textContent = text;
        copyButton.disabled = false;
        downloadButton.disabled = false;
        if (downloadMdButton) downloadMdButton.disabled = false;
        return true;
    }

    function clearTruncationNotice() {
        document.getElementById('contentTruncationNotice')?.remove();
    }

    // Consume truncation metadata defensively: the backend may send any
    // of truncated / outputTruncated / finishReason / truncation{...}
    // plus an explicit limit. Never present a cut-off reply as complete.
    function showTruncationNoticeIfNeeded(payload, { guest = false, length = 'medium' } = {}) {
        clearTruncationNotice();
        const finish = String(payload?.finishReason || payload?.finish_reason || payload?.truncation?.finishReason || '');
        const truncated = payload?.truncated === true
            || payload?.outputTruncated === true
            || payload?.truncation?.truncated === true
            || finish === 'length' || finish === 'MAX_TOKENS';
        if (!truncated) return false;
        const caps = guest ? GUEST_CONTENT_TOKEN_CAPS : SIGNED_CONTENT_TOKEN_CAPS;
        const limit = [payload?.outputTokenLimit, payload?.maxOutputTokens, payload?.outputLimit,
            payload?.tokenLimit, payload?.truncation?.limit, payload?.truncation?.outputTokenLimit]
            .find(v => Number.isFinite(v) && v > 0) || caps[length] || caps.medium;
        const notice = document.createElement('p');
        notice.id = 'contentTruncationNotice';
        notice.className = 'content-truncation-notice';
        notice.setAttribute('role', 'status');
        notice.setAttribute('aria-live', 'polite');
        notice.style.cssText = 'margin-top:10px;font-size:13px;color:#fbbf24;';
        notice.textContent = t('This result was cut off at the {limit}-token output limit for this length. Choose a shorter length or split your brief to get a complete result.', { limit });
        output.parentNode?.insertBefore(notice, output.nextSibling);
        return true;
    }

    // The output pane is a <pre>, so markdown emphasis would show as raw
    // ** / __ marks. Strip only the formatting marks and keep every word,
    // number, and fact from the generated text exactly as written.
    function cleanGeneratedContent(raw) {
        let text = typeof raw === 'string' ? raw : '';
        if (typeof window.JEVEXA_SANITIZE_MARKDOWN_TEXT === 'function') {
            text = window.JEVEXA_SANITIZE_MARKDOWN_TEXT(text, { keepHr: true });
        }
        return text
            .replace(/\r\n?/g, '\n')
            .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
            .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)')
            .replace(/(\*\*\*|___)(.+?)\1/g, '$2')
            .replace(/(\*\*|__)(.+?)\1/g, '$2')
            .replace(/(^|[\s(])\*([^*\n]+?)\*(?=[\s).,;:!?]|$)/gm, '$1$2')
            .replace(/(^|[\s(])_([^_\n]+?)_(?=[\s).,;:!?]|$)/gm, '$1$2')
            .replace(/~~(.+?)~~/g, '$1')
            .replace(/`([^`\n]+)`/g, '$1')
            .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '')
            .replace(/^[ \t]*>[ \t]?/gm, '')
            .replace(/\*\*/g, '')
            .trim();
    }

    function pendingRequestKey(userId) {
        return `jevexa_${userId}_pending_content_request`;
    }

    function rememberPendingRequest(session, requestId) {
        if (!session?.user?.id) return false;
        try {
            localStorage.setItem(pendingRequestKey(session.user.id), requestId);
            return true;
        } catch (error) {
            console.error('Could not persist pending content request:', error);
            setStatus(t('Request {requestId} may still be processing. Keep this page open and check your balance before retrying.', { requestId }), 'error');
            return false;
        }
    }

    function forgetPendingRequest(session, requestId) {
        if (!session?.user?.id) return;
        try {
            const key = pendingRequestKey(session.user.id);
            if (localStorage.getItem(key) === requestId) localStorage.removeItem(key);
        } catch (error) {
            console.error('Could not clear pending content request:', error);
        }
    }

    async function reconcilePendingRequest(session) {
        if (!session?.user?.id) return false;
        let requestId;
        try {
            requestId = localStorage.getItem(pendingRequestKey(session.user.id));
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
                forgetPendingRequest(session, requestId);
                setStatus(result.status === 'missing' ? t('No reservation was recorded.') : t('Previous request {status}. Check your credit history for details.', { status: result.status }));
                return false;
            }
            setStatus(t('Credit reservation pending. If it persists, give support request ID {requestId}.', { requestId }));
        } catch {
            setStatus(t('Your previous request is awaiting confirmation. Check again when your credit history is available.'));
        }
        return true;
    }

    function createRequestId() {
        if (window.crypto?.randomUUID) return window.crypto.randomUUID();
        if (window.crypto?.getRandomValues) {
            const bytes = new Uint8Array(16);
            window.crypto.getRandomValues(bytes);
            bytes[6] = (bytes[6] & 0x0f) | 0x40;
            bytes[8] = (bytes[8] & 0x3f) | 0x80;
            const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
            return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
        }
        throw new Error(t('Secure request IDs are unavailable. Please use a modern browser over HTTPS.'));
    }

    async function getSessionOnce() {
        const client = (typeof supabaseClient !== 'undefined' ? supabaseClient : null)
            || window.supabaseClient;
        if (!client?.auth?.getSession) {
            throw new Error(t('Sign-in is unavailable right now. Please refresh the page and try again.'));
        }
        const { data, error } = await client.auth.getSession();
        if (error) throw new Error(t('Could not verify your session. Please sign in again.'));
        return data?.session?.access_token ? data.session : null;
    }

    // NEW-02: a session/config init failure must not dead-end the tool.
    // One Supabase recovery attempt (config + CDN reload, if the host
    // page provides it), then getSession is retried exactly once; a
    // guest with no session returns null above and never triggers this.
    async function getSession() {
        try {
            return await getSessionOnce();
        } catch (firstError) {
            if (typeof window.JEVEXA_ATTEMPT_SUPABASE_RECOVERY !== 'function') {
                throw firstError;
            }
            try { await window.JEVEXA_ATTEMPT_SUPABASE_RECOVERY(); } catch (_) { /* retry decides */ }
            return getSessionOnce();
        }
    }

    // NEW-02: known server error strings (exact dictionary keys) are
    // translated; unknown server text passes through unchanged.
    function serverErrorText(message, fallback) {
        return (typeof message === 'string' && message.trim()) ? t(message) : fallback;
    }

    function responseError(response, payload) {
        if (response.status === 402) return serverErrorText(payload?.error, t('You do not have enough credits to generate this content.'));
        if (response.status === 429) return serverErrorText(payload?.error, t('Content generation is busy. Please wait a moment and try again.'));
        if (payload?.requestId && [502, 503, 504].includes(response.status)) {
            return t('{message} Reference: {requestId}', { message: serverErrorText(payload.error, t('The request outcome could not be confirmed.')), requestId: payload.requestId });
        }
        return serverErrorText(payload?.error, t('Content generation is temporarily unavailable. Please try again.'));
    }

    let contentProcessingTimer = null;

    // Honest processing states only: Content Generation performs no web
    // search on either route, so no state may claim it does. When a
    // previous result exists it stays visible (with a small note above
    // it) instead of being replaced by the placeholder.
    function showContentProcessing(previousText = '') {
        if (!output) return;
        // Re-apply the Generate pin at the exact moment the first-attempt
        // skeleton grows the panel (idempotent: keeps the dims captured
        // at submit, never re-captures a stretched box).
        if (requestInFlight) pinGenerateButton();
        const liveStates = [
            { text: t('Preparing your brief…'), icon: 'fa-pen-nib' },
            { text: t('Generating your content…'), icon: 'fa-wand-magic-sparkles' },
            { text: t('Finishing your draft…'), icon: 'fa-file-lines' }
        ];
        if (previousText) {
            output.textContent = previousText;
            let note = document.getElementById('contentProcessingNote');
            if (!note) {
                note = document.createElement('p');
                note.id = 'contentProcessingNote';
                note.className = 'content-processing-note';
                note.setAttribute('role', 'status');
                note.setAttribute('aria-live', 'polite');
                note.style.cssText = 'margin:0 0 10px;font-size:13px;color:var(--text-muted);';
                output.parentNode?.insertBefore(note, output);
            }
            note.textContent = t('Generating a new version — your previous result stays below until the new one is ready.');
            note.hidden = false;
        } else {
            output.innerHTML = `
            <div class="content-processing-container" role="status" aria-live="polite">
                <div class="live-status-indicator">
                    <div class="live-status-icon-wrap"><i class="fas ${liveStates[0].icon}" id="liveContentIcon"></i></div>
                    <span class="live-status-text" id="liveContentStatusText"></span>
                    <div class="live-status-dots" aria-hidden="true"><span></span><span></span><span></span></div>
                </div>
                <div class="content-skeleton-lines" aria-hidden="true">
                    <div class="content-skeleton-bar"></div>
                    <div class="content-skeleton-bar"></div>
                    <div class="content-skeleton-bar"></div>
                    <div class="content-skeleton-bar"></div>
                </div>
            </div>
        `;
            const firstText = document.getElementById('liveContentStatusText');
            if (firstText) firstText.textContent = liveStates[0].text;
        }
        let stateIdx = 0;
        if (contentProcessingTimer) clearInterval(contentProcessingTimer);
        contentProcessingTimer = setInterval(() => {
            stateIdx = (stateIdx + 1) % liveStates.length;
            const textEl = document.getElementById('liveContentStatusText');
            const iconEl = document.getElementById('liveContentIcon');
            if (textEl && iconEl) {
                textEl.classList.add('fade-out');
                setTimeout(() => {
                    if (!contentProcessingTimer || !textEl.isConnected || !iconEl.isConnected) return;
                    textEl.textContent = liveStates[stateIdx].text;
                    iconEl.className = `fas ${liveStates[stateIdx].icon}`;
                    textEl.classList.remove('fade-out');
                    textEl.classList.add('fade-in');
                }, 180);
            }
        }, 1800);
    }

    function clearContentProcessing() {
        if (contentProcessingTimer) {
            clearInterval(contentProcessingTimer);
            contentProcessingTimer = null;
        }
        document.getElementById('contentProcessingNote')?.remove();
        // Remove the processing placeholder itself; otherwise a guest-limit
        // or error response leaves a processing state on screen forever.
        // Empty output lets the CSS empty-state text show exactly once.
        if (output && output.querySelector('.content-processing-container')) {
            output.textContent = '';
        }
    }
    window.clearContentProcessing = clearContentProcessing;

    function requestOutcomeIsUncertain(response, payload) {
        return Boolean(payload?.requestId && (
            (response.status === 409 && payload.status === 'reserved')
            || /held|uncertain|outcome could not be confirmed/i.test(payload.error || '')
        ));
    }

    const GUEST_CONTENT_TRIES_KEY = 'jevexa_guest_content_tries_used';
    const GUEST_CONTENT_MAX_TRIES = 3;

    const GUEST_CONTENT_WINDOW_MS = 24 * 60 * 60 * 1000;
    function getGuestContentTriesUsed() {
        try {
            const raw = localStorage.getItem(GUEST_CONTENT_TRIES_KEY);
            if (!raw) return 0;
            const parsed = JSON.parse(raw);
            // Legacy plain-number values had no expiry and locked guests out
            // forever; treat them as expired so visitors get a fresh window.
            if (!parsed || typeof parsed !== 'object' || !parsed.startedAt) return 0;
            // A server-supplied expiry wins: the local window must never
            // outlive the server window it mirrors.
            if (Number.isFinite(Number(parsed.expiresAt)) && Number(parsed.expiresAt) > 0
                && Date.now() >= Number(parsed.expiresAt)) return 0;
            if (Date.now() - Number(parsed.startedAt) >= GUEST_CONTENT_WINDOW_MS) return 0;
            const val = Number(parsed.count) || 0;
            return Math.max(0, Math.min(GUEST_CONTENT_MAX_TRIES, val));
        } catch (_) { return 0; }
    }

    function setGuestContentTriesUsed(count, serverWindow = null) {
        const clamped = Math.max(0, Math.min(GUEST_CONTENT_MAX_TRIES, Number(count) || 0));
        try {
            if (clamped === 0) {
                // Server says the window reset: drop the local lock
                // entirely instead of restarting a fresh 24h lock.
                localStorage.removeItem(GUEST_CONTENT_TRIES_KEY);
                return clamped;
            }
            let startedAt = Date.now();
            let expiresAt = null;
            try {
                const prev = JSON.parse(localStorage.getItem(GUEST_CONTENT_TRIES_KEY) || 'null');
                // Only keep the old window start while the count is
                // still growing inside it. A lower server count means
                // the server window reset/rolled over, so anchoring to
                // the old start would lock the guest out past the
                // server window.
                if (prev?.startedAt && clamped >= (Number(prev.count) || 0)
                    && Date.now() - Number(prev.startedAt) < GUEST_CONTENT_WINDOW_MS) {
                    startedAt = Number(prev.startedAt);
                    if (Number.isFinite(Number(prev.expiresAt)) && Number(prev.expiresAt) > Date.now()) {
                        expiresAt = Number(prev.expiresAt);
                    }
                }
            } catch (_) {}
            const serverExpiry = [serverWindow?.expiresAt, serverWindow?.resetAt, serverWindow?.windowEndsAt]
                .map(v => (typeof v === 'string' ? Date.parse(v) : Number(v)))
                .find(v => Number.isFinite(v) && v > Date.now());
            if (serverExpiry) expiresAt = serverExpiry;
            localStorage.setItem(GUEST_CONTENT_TRIES_KEY,
                JSON.stringify(expiresAt ? { count: clamped, startedAt, expiresAt } : { count: clamped, startedAt }));
        } catch (_) {}
        return clamped;
    }

    // Render the guest banner + header pill number from known local
    // state immediately; the async server sync then corrects it. The
    // pill must never sit on a numberless '…' while we already know.
    function renderGuestContentStateImmediately() {
        const used = getGuestContentTriesUsed();
        const rem = Math.max(0, GUEST_CONTENT_MAX_TRIES - used);
        window.JEVEXA_SET_GUEST_TOOL_COUNT?.('content', used);
        if (!window.currentUser) {
            const pillVal = document.querySelector('#contentWorkspaceCredits .workspace-credits-val');
            if (pillVal && ['—', '…', '...', ''].includes(pillVal.textContent.trim())) {
                pillVal.textContent = String(rem);
                const label = pillVal.nextElementSibling;
                if (label) label.textContent = t('guest tries left');
            }
            renderGuestBanner(used);
        }
        return used;
    }

    function renderGuestBanner(used) {
        const banner = document.getElementById('contentGuestBanner');
        const textEl = document.getElementById('contentGuestText');
        if (!banner || !textEl) return;
        const rem = Math.max(0, GUEST_CONTENT_MAX_TRIES - used);
        banner.hidden = false;
        textEl.innerHTML = rem > 0
            ? t('Free guest preview: <strong>{rem} of {max}</strong> tries remaining · Sign up for 100 free credits', { rem, max: GUEST_CONTENT_MAX_TRIES })
            : t('All <strong>{max}</strong> free guest tries used · Tries reset after 24 hours, or sign up free for 100 welcome credits', { max: GUEST_CONTENT_MAX_TRIES });
    }

    async function syncGuestContentBanner(knownUsed) {
        const banner = document.getElementById('contentGuestBanner');
        const textEl = document.getElementById('contentGuestText');
        if (!banner || !textEl) return;
        // Known state first (no numberless pill/banner), server corrects.
        if (Number.isFinite(knownUsed)) {
            window.JEVEXA_SET_GUEST_TOOL_COUNT?.('content', knownUsed);
            if (!window.currentUser) renderGuestBanner(knownUsed);
        } else {
            renderGuestContentStateImmediately();
        }
        let session = null;
        try { session = await getSession(); } catch (_) {}
        if (session) {
            banner.hidden = true;
            return;
        }
        // Server cookie is authoritative; localStorage can desync when
        // one store is cleared or expires before the other.
        try {
            const statusPayload = Number.isFinite(knownUsed) ? null
                : typeof window.JEVEXA_GET_GUEST_STATUS === 'function'
                ? await window.JEVEXA_GET_GUEST_STATUS(true)
                : await (async () => {
                    const statusRes = await fetch('/api/guest/status', { headers: { 'Accept': 'application/json' } });
                    return statusRes.ok ? await statusRes.json().catch(() => null) : null;
                })();
            const serverUsed = statusPayload?.content?.triesUsed;
            if (Number.isFinite(serverUsed)) {
                setGuestContentTriesUsed(serverUsed, statusPayload.content);
                window.JEVEXA_SET_GUEST_TOOL_COUNT?.('content', serverUsed);
            }
        } catch (_) { /* offline: fall back to local counter */ }
        renderGuestBanner(getGuestContentTriesUsed());
    }
    void syncGuestContentBanner();
    window.addEventListener('jevexa:auth-changed', () => { void syncGuestContentBanner(); });

    // Every error path that tells the user to retry must show a real,
    // contextual Retry button naming the brief it will resend; the
    // brief stays in the form so nothing typed is lost. Resubmitting
    // the unchanged brief reuses the failed requestId (see
    // requestIdFor), so a retry never burns a second guest try or
    // credit reservation for the same request.
    function showContentRetry(snapshot = lastFailedRequest?.snapshot) {
        document.getElementById('contentRetryAction')?.remove();
        if (!output?.parentNode || !snapshot?.topic) return null;
        const retryContainer = document.createElement('div');
        retryContainer.id = 'contentRetryAction';
        retryContainer.className = 'content-retry-action';
        // padding-inline matches the output panel's text inset (16px) so
        // the prompt is not flush/clipped at the panel's left edge; the
        // container sits below the <pre>, outside its padding.
        retryContainer.style.cssText = 'margin-top:12px;display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:4px 16px;box-sizing:border-box;max-width:100%;';
        const context = document.createElement('span');
        context.className = 'content-retry-context';
        context.style.cssText = 'font-size:13px;color:var(--text-muted);min-width:0;overflow-wrap:anywhere;';
        const topicPreview = snapshot.topic.length > 60 ? `${snapshot.topic.slice(0, 60)}…` : snapshot.topic;
        context.textContent = t('Retry generation for “{topic}”?', { topic: topicPreview });
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn btn-secondary retry-btn';
        button.style.cssText = 'flex:0 0 auto;flex-shrink:0;';
        button.innerHTML = '<i class="fas fa-rotate-right" aria-hidden="true"></i> ';
        button.appendChild(document.createTextNode(t('Retry Generation')));
        button.setAttribute('aria-label', t('Retry generation for “{topic}”', { topic: topicPreview }));
        retryContainer.appendChild(context);
        retryContainer.appendChild(button);
        const notice = document.getElementById('contentTruncationNotice');
        output.parentNode.insertBefore(retryContainer, notice ? notice.nextSibling : output.nextSibling);
        bindSafe(button, 'click', () => {
            retryContainer.remove();
            form.dispatchEvent(new Event('submit', { cancelable: true }));
        });
        return retryContainer;
    }

    // Branded inline validation instead of the browser bubble: novalidate
    // on the form, an inline message wired via aria-describedby, focus
    // moved to the field. No guest try / credit is touched on failure.
    form.noValidate = true;
    form.setAttribute('novalidate', '');
    let topicError = document.getElementById('contentTopicError');
    if (!topicError) {
        topicError = document.createElement('small');
        topicError.id = 'contentTopicError';
        topicError.setAttribute('role', 'alert');
        topicError.style.cssText = 'display:none;color:#fca5a5;margin-top:4px;font-weight:500;';
        topicInput.parentNode?.insertBefore(topicError, topicInput.nextSibling);
    }
    const describedBy = (topicInput.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
    if (!describedBy.includes('contentTopicError')) {
        describedBy.push('contentTopicError');
        topicInput.setAttribute('aria-describedby', describedBy.join(' '));
    }
    // Single inline message ONLY. This used to also setStatus() the same
    // text, duplicating it below the guest-preview bar, and the input
    // handler cleared only the inline copy so the status copy went
    // stale after valid text was typed. clearTopicError now also drops
    // a status line that is exactly this validation message.
    let lastTopicValidationMessage = '';
    function clearTopicError() {
        topicError.textContent = '';
        topicError.style.display = 'none';
        topicError.hidden = true;
        topicInput.removeAttribute('aria-invalid');
        if (lastTopicValidationMessage && status.textContent === lastTopicValidationMessage) {
            setStatus('', 'info');
        }
        lastTopicValidationMessage = '';
    }
    function validateTopic() {
        if (topicInput.value.trim()) {
            clearTopicError();
            return true;
        }
        const message = t('Please enter a topic or brief before generating content.');
        lastTopicValidationMessage = message;
        topicError.textContent = message;
        topicError.hidden = false;
        topicError.style.display = 'block';
        topicInput.setAttribute('aria-invalid', 'true');
        if (status.textContent === message) setStatus('', 'info');
        topicInput.focus({ preventScroll: true });
        return false;
    }
    clearTopicError();

    // Disclose the real output caps, including the lower guest Long cap,
    // next to the Length control instead of silently truncating.
    let lengthHelp = document.getElementById('contentLengthHelp');
    if (!lengthHelp) {
        lengthHelp = document.createElement('small');
        lengthHelp.id = 'contentLengthHelp';
        lengthHelp.style.cssText = 'display:block;margin-top:5px;color:var(--text-muted);font-size:11.5px;';
        lengthInput.parentNode?.appendChild(lengthHelp);
    }
    function updateLengthHelp() {
        const length = lengthInput.value || 'medium';
        lengthHelp.textContent = t('Up to {signed} tokens signed in · {guest} tokens in guest preview.', {
            signed: SIGNED_CONTENT_TOKEN_CAPS[length] || SIGNED_CONTENT_TOKEN_CAPS.medium,
            guest: GUEST_CONTENT_TOKEN_CAPS[length] || GUEST_CONTENT_TOKEN_CAPS.medium
        });
    }
    updateLengthHelp();
    bindSafe(lengthInput, 'change', updateLengthHelp);

    let activePreviousOutput = '';

    bindSafe(form, 'submit', async event => {
        event.preventDefault();
        if (requestInFlight) return;
        if (!validateTopic()) return;
        requestInFlight = true;
        activePreviousOutput = capturePreviousOutput();
        clearTruncationNotice();
        setGeneratingUI(true);
        try {
            await runContentSubmit();
        } finally {
            requestInFlight = false;
            setGeneratingUI(false);
        }
    });

    async function runContentSubmit() {

        const existingRetry = document.getElementById('contentRetryAction');
        if (existingRetry) existingRetry.remove();

        if (window.JEVEXA_CONNECTIVITY?.isOnline() === false || (typeof navigator !== 'undefined' && !navigator.onLine)) {
            requestInFlight = false;
            generateButton.disabled = false;
            setStatus(t('You are currently offline. Please check your internet connection before generating content.'), 'error');
            if (typeof window.showToast === 'function') {
                window.showToast(t('⚠️ You are currently offline. Please reconnect to generate content.'));
            }
            window.JEVEXA_CONNECTIVITY?.checkNow?.({ notifyToast: false });
            return;
        }

        let session;
        try {
            session = await getSession();
        } catch (error) {
            requestInFlight = false;
            generateButton.disabled = false;
            setStatus(error?.message || t('Could not verify your session.'), 'error');
            // Still failing after the recovery retry: contextual Retry
            // naming the kept brief, never a dead-end status line.
            showContentRetry(formSnapshot());
            return;
        }
        if (!session) {
            const triesUsed = getGuestContentTriesUsed();
            const trimmedGuestTopic = topicInput.value.trim();
            if (triesUsed >= GUEST_CONTENT_MAX_TRIES) {
                requestInFlight = false;
                generateButton.disabled = false;
                if (typeof window.storePendingServiceIntent === 'function') window.storePendingServiceIntent('content');
                const msg = t('You have used all 3 free guest tries! Create a free account for 100 welcome credits.');
                if (typeof window.showToast === 'function') window.showToast(msg);
                setStatus(msg, 'info');
                if (typeof window.openAuthModal === 'function') window.openAuthModal('signup');
                else if (typeof window.openLogin === 'function') window.openLogin();
                return;
            }
            if (!trimmedGuestTopic) {
                requestInFlight = false;
                generateButton.disabled = false;
                if (window.matchMedia('(pointer:fine)').matches) topicInput.focus({preventScroll:true});
                validateTopic(); // single inline message, never duplicated into status
                return;
            }
            const guestSnapshot = formSnapshot();
            let guestReqId;
            try { guestReqId = requestIdFor(guestSnapshot); } catch (err) {
                requestInFlight = false;
                generateButton.disabled = false;
                setStatus(err.message, 'error');
                return;
            }
            copyButton.disabled = true;
            downloadButton.disabled = true;
            if (downloadMdButton) downloadMdButton.disabled = true;
            // Processing UI starts only once the security check passes
            // and the request is actually sent (QA-N06: no routine
            // verifying text; a cancelled check leaves the brief and
            // previous result untouched, with a contextual Retry).
            const guestCtrl = new AbortController();
            let guestTimer;
            try {
                // Acquire the security-check token BEFORE starting the request
                // timeout: aborting mid-check surfaced as a fake
                // "Security check cancelled." the user never chose.
                const postGuestContent = async (turnstileToken) => {
                    clearTimeout(guestTimer);
                    showContentProcessing(activePreviousOutput);
                    setStatus(t('Generating guest preview ({rem} tries left)…', { rem: GUEST_CONTENT_MAX_TRIES - triesUsed }), 'info');
                    guestTimer = setTimeout(() => guestCtrl.abort(), GUEST_CONTENT_TIMEOUT_MS);
                    const response = await fetch('/api/guest/content', {
                        method: 'POST',
                        signal: guestCtrl.signal,
                        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': guestReqId },
                        body: JSON.stringify({
                            turnstileToken,
                            topic: trimmedGuestTopic,
                            type: typeInput.value,
                            tone: toneInput.value,
                            length: lengthInput.value,
                            requestId: guestReqId
                        })
                    });
                    return { res: response, payload: await response.json().catch(() => ({})) };
                };
                const turnstileToken = await window.JEVEXA_REQUEST_TURNSTILE?.('content');
                let { res, payload } = await postGuestContent(turnstileToken);
                // Single silent retry with a FRESH token on 403
                // turnstile_failed (expired/duplicate prewarm token race),
                // mirroring chat. Content previously dead-ended here even
                // though a fresh check would pass. Same requestId, guest
                // try only claimed server-side after verification passes.
                if (res.status === 403 && payload?.code === 'turnstile_failed' && !guestCtrl.signal.aborted) {
                    try { console.warn('[turnstile] guest content failed', String(payload?.reason || 'unknown').slice(0, 64)); } catch { /* ignore */ }
                    const freshToken = await window.JEVEXA_REQUEST_TURNSTILE?.('content');
                    if (freshToken) ({ res, payload } = await postGuestContent(freshToken));
                }
                clearContentProcessing();
                if (!res.ok) {
                    if (payload?.code === 'guest_limit_reached') {
                        setGuestContentTriesUsed(GUEST_CONTENT_MAX_TRIES);
                        window.JEVEXA_SET_GUEST_TOOL_COUNT?.('content', GUEST_CONTENT_MAX_TRIES);
                        void syncGuestContentBanner();
                        if (typeof window.storePendingServiceIntent === 'function') window.storePendingServiceIntent('content');
                        lastFailedRequest = null;
                        restorePreviousOutput(activePreviousOutput);
                        setStatus(serverErrorText(payload.error, t('Free guest tries used! Sign up free for 100 credits.')), 'info');
                        window.openAuthModal?.('signup');
                        return;
                    }
                    throw new Error(payload?.code === 'turnstile_failed'
                        ? t('Security check failed. Please press Retry to run a fresh check, or sign in free to continue.')
                        : serverErrorText(payload.error, t('Guest content preview could not be completed.')));
                }
                if (!String(payload.content || '').trim()) {
                    throw new Error(t('Guest content preview returned an empty response. Please try again.'));
                }
                const nextUsed = setGuestContentTriesUsed(Number.isFinite(payload.triesUsed) ? payload.triesUsed : triesUsed + 1);
                window.JEVEXA_SET_GUEST_TOOL_COUNT?.('content', nextUsed);
                const rem = Math.max(0, GUEST_CONTENT_MAX_TRIES - nextUsed);
                void syncGuestContentBanner(nextUsed);
                const guestCleanContent = cleanGeneratedContent(payload.content || '');
                lastFailedRequest = null;
                lastOutputText = guestCleanContent;
                lastOutputRaw = String(payload.content || '');
                output.textContent = guestCleanContent;
                const guestTruncated = showTruncationNoticeIfNeeded(payload, { guest: true, length: guestSnapshot.length });
                copyButton.disabled = false;
                downloadButton.disabled = false;
                if (downloadMdButton) downloadMdButton.disabled = false;
                saveContentHistoryItem({
                    id: `guest_${Date.now()}`,
                    topic: trimmedGuestTopic,
                    type: typeInput.value,
                    tone: toneInput.value,
                    length: lengthInput.value,
                    content: guestCleanContent,
                    contentRaw: lastOutputRaw,
                    creditsUsed: 0,
                    remainingCredits: null,
                    isGuest: true,
                    timestamp: Date.now()
                });
                window.JEVEXA_RENDER_USED_CREDITS_FOOTER?.(output.parentNode, 0, {
                    id: 'contentCreditReceipt',
                    allowZero: true,
                    tier: 'lite',
                    note: rem > 0 ? t('Guest preview · {rem} free {tryWord} left', { rem, tryWord: rem === 1 ? t('try') : t('tries') }) : t('Last guest try used · Sign up for 100 free credits')
                });
                setStatus(
                    (rem > 0
                        ? t('Content generated! ({rem} free guest {tryWord} remaining — sign up for 100 free credits).', { rem, tryWord: rem === 1 ? t('try') : t('tries') })
                        : t('Content generated! All 3 free guest tries used — create a free account for 100 welcome credits.'))
                    + (guestTruncated ? ` ${t('The result was cut off at the output limit — see the notice below the result.')}` : ''),
                    'success'
                );
            } catch (err) {
                clearContentProcessing();
                // Cancel / failure consumes no guest try locally; only a
                // successful generation decrements. Retry of the same
                // brief reuses this requestId.
                lastFailedRequest = { requestId: guestReqId, snapshot: guestSnapshot, kind: 'guest' };
                const keptPrevious = restorePreviousOutput(activePreviousOutput);
                const guestErrMessage = err?.message || t('Could not generate guest preview.');
                setStatus(err?.name === 'AbortError'
                    ? t('Request timed out. Your brief is kept above{kept} — press Retry to try again with the same request reference, so no extra guest try is used for this request.', { kept: keptPrevious ? t(' and your previous result is kept below') : '' })
                    : (/security check/i.test(guestErrMessage) && !/sign in/i.test(guestErrMessage)
                        ? `${guestErrMessage} ${t('Your brief is kept above. You can also sign in free to continue.')}`
                        : guestErrMessage), 'error');
                showContentRetry(guestSnapshot);
            } finally {
                clearTimeout(guestTimer);
                requestInFlight = false;
                generateButton.disabled = false;
            }
            return;
        }

        const countEl = document.getElementById('creditsCount');
        const cachedBalance = countEl ? parseFloat(countEl.textContent.replace(/,/g, '')) : NaN;
        if (!isNaN(cachedBalance) && cachedBalance <= 0) {
            requestInFlight = false;
            generateButton.disabled = false;
            setStatus(t('You have 0 credits remaining. Please choose a plan or top up to generate content.'), 'error');
            if (typeof window.JEVEXA_SHOW_UPGRADE_MODAL === 'function') {
                window.JEVEXA_SHOW_UPGRADE_MODAL('Pro', 'additional AI credits');
            } else if (typeof window.showToast === 'function') {
                window.showToast(t('You have 0 credits remaining. Please choose a plan to continue.'));
            }
            return;
        }

        if (await reconcilePendingRequest(session)) {
            requestInFlight = false;
            generateButton.disabled = false;
            return;
        }

        const trimmedTopic = topicInput.value.trim();
        if (!trimmedTopic) {
            requestInFlight = false;
            generateButton.disabled = false;
            if (window.matchMedia('(pointer:fine)').matches) topicInput.focus({preventScroll:true});
            validateTopic(); // single inline message, never duplicated into status
            return;
        }

        const signedSnapshot = formSnapshot();
        let requestId;
        try {
            requestId = requestIdFor(signedSnapshot);
        } catch (error) {
            requestInFlight = false;
            generateButton.disabled = false;
            setStatus(error.message, 'error');
            return;
        }

        const requestBody = {
            topic: trimmedTopic,
            type: typeInput.value,
            tone: toneInput.value,
            length: lengthInput.value,
            requestId
        };
        copyButton.disabled = true;
        downloadButton.disabled = true;
        if (downloadMdButton) downloadMdButton.disabled = true;
        const existingReceipt = document.getElementById('contentCreditReceipt');
        if (existingReceipt && !activePreviousOutput) existingReceipt.hidden = true;
        showContentProcessing(activePreviousOutput);
        setStatus(t('Generating content…'), 'info');
        rememberPendingRequest(session, requestId);

        try {
            let response;
            let lastFetchError = null;
            for (let attempt = 0; attempt < 2; attempt++) {
                const contentController = new AbortController();
                const contentTimeoutId = setTimeout(() => contentController.abort(), SIGNED_CONTENT_TIMEOUT_MS);
                try {
                    response = await fetch('/api/content', {
                        method: 'POST',
                        signal: contentController.signal,
                        headers: {
                            'Content-Type': 'application/json',
                            'Authorization': `Bearer ${session.access_token}`,
                            'Idempotency-Key': requestId
                        },
                        body: JSON.stringify(requestBody)
                    });
                    lastFetchError = null;
                    if (response.ok || (response.status >= 400 && response.status < 500)) {
                        break;
                    }
                    if (attempt === 0 && [502, 503, 504].includes(response.status)) {
                        await new Promise(r => setTimeout(r, 600));
                        continue;
                    }
                    break;
                } catch (fetchErr) {
                    lastFetchError = fetchErr;
                    if (fetchErr?.name === 'AbortError') throw fetchErr;
                    if (attempt === 0) {
                        await new Promise(r => setTimeout(r, 600));
                        continue;
                    }
                    throw fetchErr;
                } finally {
                    clearTimeout(contentTimeoutId);
                }
            }
            if (!response && lastFetchError) throw lastFetchError;
            let payload;
            try {
                payload = await response.json();
            } catch {
                throw new Error(t('The content service returned an invalid response. Please try again later.'));
            }
            if (!response.ok) {
                clearContentProcessing();
                if (payload?.unconfirmedSettlement) {
                    // P1: output is withheld until settlement confirms.
                    // Previous result stays; no Retry until reconciliation
                    // clears, so the same request is never double-sent.
                    rememberPendingRequest(session, requestId);
                    lastFailedRequest = { requestId, snapshot: signedSnapshot, kind: 'signed' };
                    restorePreviousOutput(activePreviousOutput);
                    setStatus(t('Credit settlement is pending. Please check your history before retrying.'), 'error');
                    return;
                }
                if (requestOutcomeIsUncertain(response, payload)) {
                    rememberPendingRequest(session, payload.requestId);
                    try {
                        const recRes = await fetch('/api/credits/reconcile', {
                            method: 'POST',
                            headers: {
                                'Content-Type': 'application/json',
                                'Authorization': `Bearer ${session.access_token}`
                            },
                            body: JSON.stringify({ requestId: payload.requestId || requestId })
                        });
                        const recData = await recRes.json().catch(() => ({}));
                        if (recData?.released) {
                            forgetPendingRequest(session, requestId);
                            lastFailedRequest = { requestId, snapshot: signedSnapshot, kind: 'signed' };
                            restorePreviousOutput(activePreviousOutput);
                            setStatus(t('Previous reservation cleared. Press Retry to generate again with the same request reference.'), 'info');
                            showContentRetry(signedSnapshot);
                            return;
                        }
                    } catch (recErr) {
                        console.warn('Immediate content reconciliation notice:', recErr);
                    }
                } else {
                    forgetPendingRequest(session, requestId);
                }
                // Signed-in HTTP errors get the same contextual Retry as
                // every other failure; brief + previous result are kept
                // and the retry reuses this requestId.
                lastFailedRequest = { requestId, snapshot: signedSnapshot, kind: 'signed' };
                restorePreviousOutput(activePreviousOutput);
                setStatus(responseError(response, payload), 'error');
                if (!requestOutcomeIsUncertain(response, payload)) showContentRetry(signedSnapshot);
                return;
            }
            window.JEVEXA_CONNECTIVITY?.reportSuccess?.();
            const creditUsage = window.JEVEXA_EXTRACT_CREDIT_USAGE?.(payload);
            const remaining = creditUsage?.remaining ?? (
                Number.isFinite(payload.remaining_credits)
                    ? payload.remaining_credits
                    : (Number.isFinite(payload.creditsRemaining) ? payload.creditsRemaining : window.JEVEXA_GET_CREDITS_BALANCE?.() ?? null)
            );
            // Settlement-only: credits used comes from the server
            // settlement fields, never inferred from a balance delta
            // (concurrent charges/refunds would be misattributed).
            const used = creditUsage?.used ?? (
                Number.isFinite(payload.credits_used)
                    ? payload.credits_used
                    : (Number.isFinite(payload.creditsCharged)
                        ? payload.creditsCharged
                        : (Number.isFinite(payload.charged_credits) ? payload.charged_credits : null))
            );

            if (typeof payload?.content !== 'string' || !payload.content.trim()
                || used === null || used < 0
                || remaining === null || remaining < 0) {
                throw new Error(t('The content response could not be verified. Please contact JEVEXA Support before retrying.'));
            }

            const cleanContent = cleanGeneratedContent(payload.content);
            clearContentProcessing();
            lastFailedRequest = null;
            lastOutputText = cleanContent;
            lastOutputRaw = String(payload.content || '');
            output.textContent = cleanContent;
            const signedTruncated = showTruncationNoticeIfNeeded(payload, { guest: false, length: signedSnapshot.length });
            if (typeof window.JEVEXA_RENDER_USED_CREDITS_FOOTER === 'function') {
                window.JEVEXA_RENDER_USED_CREDITS_FOOTER(output.parentNode, used, {
                    id: 'contentCreditReceipt',
                    className: 'content-credit-receipt',
                    remaining,
                    allowZero: true,
                    tier: creditUsage?.tier || payload?.tier
                });
            } else {
                let receipt = document.getElementById('contentCreditReceipt');
                if (!receipt) {
                    receipt = document.createElement('div');
                    receipt.id = 'contentCreditReceipt';
                    receipt.className = 'content-credit-receipt';
                    receipt.setAttribute('role', 'status');
                    receipt.setAttribute('aria-live', 'polite');
                    output.parentNode.appendChild(receipt);
                }
                receipt.dataset.usedCredits = String(used);
                receipt.dataset.remainingCredits = String(remaining);
                receipt.innerHTML = `<span>Jevexa Fast   ⚡ Used credit: <strong>${used}</strong>   Remaining credit: <strong>${remaining}</strong></span>`;
                receipt.hidden = false;
                receipt.removeAttribute('hidden');
            }

            const retryContainer = document.getElementById('contentRetryAction');
            if (retryContainer) retryContainer.remove();

            forgetPendingRequest(session, requestId);
            copyButton.disabled = false;
            downloadButton.disabled = false;
            if (downloadMdButton) downloadMdButton.disabled = false;
            saveContentHistoryItem({
                id: requestId || String(Date.now()),
                topic: topicInput.value.trim(),
                type: typeInput.value,
                tone: toneInput.value,
                length: lengthInput.value,
                content: cleanContent,
                contentRaw: lastOutputRaw,
                creditsUsed: used,
                remainingCredits: remaining,
                timestamp: Date.now()
            });
            if (remaining !== null) {
                const countEl = document.getElementById('creditsCount');
                if (countEl) countEl.textContent = String(remaining);
                const settingsBal = document.getElementById('settingsBalance');
                if (settingsBal) settingsBal.textContent = String(remaining);
                window.JEVEXA_SYNC_WORKSPACE_CREDITS?.();
                window.JEVEXA_UPDATE_CREDIT_BALANCE?.(remaining);
            }
            let balanceMessage = '';
            if (typeof window.JEVEXA_SETTINGS?.refreshCredits === 'function') {
                try {
                    await window.JEVEXA_SETTINGS.refreshCredits();
                    window.JEVEXA_SYNC_WORKSPACE_CREDITS?.();
                } catch {
                    balanceMessage = ` ${t('Your displayed balance could not be refreshed.')}`;
                }
            }
            setStatus(t('Content generated. Jevexa Fast   Used credit: {used}   Remaining credit: {remaining}.', { used, remaining })
                + balanceMessage
                + (signedTruncated ? ` ${t('The result was cut off at the output limit — see the notice below the result.')}` : ''), 'success');
        } catch (error) {
            clearContentProcessing();
            const isUncertainNetworkFailure = error?.name === 'AbortError' || error?.name === 'TypeError';
            if (!isUncertainNetworkFailure) {
                forgetPendingRequest(session, requestId);
            }
            lastFailedRequest = { requestId, snapshot: signedSnapshot, kind: 'signed' };
            const keptPrevious = restorePreviousOutput(activePreviousOutput);
            const msg = error?.name === 'AbortError'
                ? t('The content request timed out. Your brief is kept above{kept} — press Retry to try again with the same request reference.', { kept: keptPrevious ? t(' and your previous result is kept below') : '' })
                : (error?.message || t('The content request could not be completed.'));
            setStatus(t('{message} Reference: {requestId}', { message: msg, requestId }), 'error');
            showContentRetry(signedSnapshot);
        } finally {
            clearContentProcessing();
        }
    }

    bindSafe(copyButton, 'click', async () => {
        const text = output.textContent || '';
        if (!text) return;
        try {
            let ok = false;
            if (typeof window.JEVEXA_COPY_TO_CLIPBOARD === 'function') {
                ok = await window.JEVEXA_COPY_TO_CLIPBOARD(text, {
                    button: copyButton,
                    copiedHtml: '<i class="fas fa-check" aria-hidden="true"></i> Copied!',
                    toastMessage: 'Copied to clipboard'
                });
            } else {
                if (navigator.clipboard?.writeText && window.isSecureContext) {
                    await navigator.clipboard.writeText(text);
                    ok = true;
                } else {
                    const temporaryInput = document.createElement('textarea');
                    temporaryInput.value = text;
                    temporaryInput.setAttribute('readonly', '');
                    temporaryInput.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0;pointer-events:none;';
                    document.body.appendChild(temporaryInput);
                    try {
                        temporaryInput.select();
                        ok = document.execCommand('copy');
                    } finally {
                        temporaryInput.remove();
                    }
                }
                if (ok) window.showToast?.(t('Copied to clipboard'));
            }
            if (!ok) throw new Error('Clipboard access was denied.');
            setStatus(t('Content copied to your clipboard.'), 'success');
        } catch {
            setStatus(t('Copy failed. Select the generated text and copy it manually.'), 'error');
            window.showToast?.(t('Copy failed. Select text manually.'));
        }
    });

    bindSafe(downloadButton, 'click', () => {
        const text = output.textContent || '';
        if (!text) return;
        try {
            const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
            const objectUrl = URL.createObjectURL(blob);
            const link = document.createElement('a');
            const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
            link.href = objectUrl;
            link.download = `jevexa-content-${timestamp}.txt`;
            document.body.appendChild(link);
            link.click();
            link.remove();
            window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
            void window.JEVEXA_ARCHIVE_EXPORT?.(link.download, text, 'text/plain', 'content_engine');
            setStatus(t('Content downloaded as a text file.'), 'success');
        } catch {
            setStatus(t('Download failed. Please copy the generated text instead.'), 'error');
        }
    });

    if (downloadMdButton) {
        bindSafe(downloadMdButton, 'click', () => {
            // Real markdown: the raw generated markdown (headings, bold,
            // lists, links intact), not the markdown-stripped display
            // text. Falls back to display text only for legacy history
            // items saved before raw markdown was stored.
            const text = lastOutputRaw || output.textContent || '';
            if (!text) return;
            try {
                const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
                const objectUrl = URL.createObjectURL(blob);
                const link = document.createElement('a');
                const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
                link.href = objectUrl;
                link.download = `jevexa-content-${timestamp}.md`;
                document.body.appendChild(link);
                link.click();
                link.remove();
                window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
                void window.JEVEXA_ARCHIVE_EXPORT?.(link.download, text, 'text/markdown', 'content_engine');
                setStatus(t('Content downloaded as a Markdown file.'), 'success');
            } catch {
                setStatus(t('Download failed. Please copy the generated text instead.'), 'error');
            }
        });
    }

    // Self-contained accessible confirm. Root cause of the broken
    // preset flow: the shared window.JEVEXA_CONFIRM (script.js) delegates
    // to openChatConfirmModal in the lazy-loaded credits.js, which needs
    // #chatConfirmModal inside the chatbot markup; on the tool page that
    // modal is unavailable, so it toasted "Confirmation is unavailable
    // right now. Nothing was changed." and cancelled. Content therefore
    // renders its own dialog (no shared-file edit): role=alertdialog,
    // aria-modal, labelled/described, focus trapped between the two
    // buttons, Escape/backdrop = No, focus returns to the trigger.
    let contentConfirmOpen = false;
    function contentConfirm({ title, message, confirmText, danger = false, trigger = null }) {
        if (contentConfirmOpen) return Promise.resolve(false);
        contentConfirmOpen = true;
        return new Promise(resolve => {
            const returnFocus = trigger || document.activeElement;
            const overlay = document.createElement('div');
            overlay.id = 'contentConfirmOverlay';
            overlay.className = 'content-confirm-overlay';
            overlay.style.cssText = 'position:fixed;inset:0;z-index:100000;display:flex;align-items:center;justify-content:center;padding:20px;box-sizing:border-box;background:rgba(4,6,18,0.66);';
            const dialog = document.createElement('div');
            dialog.id = 'contentConfirmDialog';
            dialog.className = 'content-confirm-dialog';
            dialog.setAttribute('role', 'alertdialog');
            dialog.setAttribute('aria-modal', 'true');
            dialog.setAttribute('aria-labelledby', 'contentConfirmTitle');
            dialog.setAttribute('aria-describedby', 'contentConfirmMessage');
            dialog.style.cssText = 'max-width:420px;width:100%;box-sizing:border-box;padding:22px;border-radius:16px;border:1px solid var(--border,rgba(148,163,184,0.35));background:var(--surface,#12162e);color:var(--text,#f1f5f9);box-shadow:0 24px 60px rgba(0,0,0,0.5);';
            const titleEl = document.createElement('h3');
            titleEl.id = 'contentConfirmTitle';
            titleEl.style.cssText = 'margin:0 0 8px;font-size:17px;';
            titleEl.textContent = title;
            const messageEl = document.createElement('p');
            messageEl.id = 'contentConfirmMessage';
            messageEl.style.cssText = 'margin:0 0 18px;font-size:14px;line-height:1.55;color:var(--text-muted,#a8b0c8);overflow-wrap:anywhere;';
            messageEl.textContent = message;
            const actions = document.createElement('div');
            actions.style.cssText = 'display:flex;gap:10px;justify-content:flex-end;flex-wrap:wrap;';
            const cancelButton = document.createElement('button');
            cancelButton.type = 'button';
            cancelButton.id = 'contentConfirmCancel';
            cancelButton.className = 'btn btn-secondary content-confirm-cancel';
            cancelButton.textContent = t('Cancel');
            const confirmButton = document.createElement('button');
            confirmButton.type = 'button';
            confirmButton.id = 'contentConfirmYes';
            confirmButton.className = danger ? 'btn content-confirm-yes' : 'btn btn-primary content-confirm-yes';
            if (danger) confirmButton.style.cssText = 'background:#dc2626;color:#fff;';
            confirmButton.textContent = confirmText;
            actions.appendChild(cancelButton);
            actions.appendChild(confirmButton);
            dialog.appendChild(titleEl);
            dialog.appendChild(messageEl);
            dialog.appendChild(actions);
            overlay.appendChild(dialog);
            let settled = false;
            const settle = value => {
                if (settled) return;
                settled = true;
                contentConfirmOpen = false;
                overlay.remove();
                if (returnFocus?.focus) returnFocus.focus({ preventScroll: true });
                resolve(value);
            };
            bindSafe(confirmButton, 'click', () => settle(true));
            bindSafe(cancelButton, 'click', () => settle(false));
            bindSafe(overlay, 'click', event => { if (event.target === overlay) settle(false); });
            bindSafe(overlay, 'keydown', event => {
                if (event.key === 'Escape' || event.key === 'Esc') {
                    event.preventDefault();
                    settle(false);
                } else if (event.key === 'Tab') {
                    const first = cancelButton;
                    const last = confirmButton;
                    if (event.shiftKey && document.activeElement === first) {
                        event.preventDefault();
                        last.focus({ preventScroll: true });
                    } else if (!event.shiftKey && document.activeElement === last) {
                        event.preventDefault();
                        first.focus({ preventScroll: true });
                    }
                }
            });
            document.body.appendChild(overlay);
            // Destructive actions start on Cancel; a preset replace
            // starts on the confirm button the user just asked for.
            (danger ? cancelButton : confirmButton).focus({ preventScroll: true });
        });
    }

    // Quick Presets. A preset must never silently overwrite what the
    // user typed or selected: when the brief/type/tone differ from the
    // last baseline (initial / preset / history restore), applying a
    // preset needs explicit confirmation (dialog above). The user's
    // Length selection is always preserved: a preset never overwrites
    // it, so length alone never triggers the confirm either.
    let presetBaseline = null;
    function markFormBaseline() {
        presetBaseline = {
            topic: topicInput.value,
            type: typeInput.value,
            tone: toneInput.value,
            length: lengthInput.value
        };
    }
    markFormBaseline();
    if (presetsRow) {
        presetsRow.querySelectorAll('.content-preset-chip').forEach(chip => {
            chip.setAttribute('aria-pressed', 'false');
            bindSafe(chip, 'click', async () => {
                if (requestInFlight || contentConfirmOpen) return;
                const presetName = chip.textContent.trim();
                const wouldChange = [];
                if (chip.dataset.topic && chip.dataset.topic !== topicInput.value) wouldChange.push('topic');
                if (chip.dataset.type && chip.dataset.type !== typeInput.value) wouldChange.push('type');
                if (chip.dataset.tone && chip.dataset.tone !== toneInput.value) wouldChange.push('tone');
                const userModified = Boolean(presetBaseline) && (
                    topicInput.value !== presetBaseline.topic
                    || typeInput.value !== presetBaseline.type
                    || toneInput.value !== presetBaseline.tone
                );
                if (userModified && wouldChange.length) {
                    const confirmed = await contentConfirm({
                        title: t('Replace your brief?'),
                        message: t('Replace your current brief and settings with the “{preset}” preset?{lengthNote}', { preset: presetName, lengthNote: '' }),
                        confirmText: t('Replace with preset'),
                        danger: false,
                        trigger: chip
                    });
                    if (!confirmed) {
                        setStatus(t('Preset not applied — your brief is unchanged.'), 'info');
                        return;
                    }
                }
                presetsRow.querySelectorAll('.content-preset-chip').forEach(c => {
                    c.classList.toggle('active', c === chip);
                    c.setAttribute('aria-pressed', String(c === chip));
                });
                if (chip.dataset.topic) topicInput.value = chip.dataset.topic;
                if (chip.dataset.type) typeInput.value = chip.dataset.type;
                if (chip.dataset.tone) toneInput.value = chip.dataset.tone;
                // Length preserved: chip.dataset.length is not applied.
                markFormBaseline();
                clearTopicError();
                updateContentCharFeedback();
                updateLengthHelp();
                setStatus(t('Loaded preset: “{preset}”.{lengthNote} Ready to generate.', { preset: presetName, lengthNote: '' }), 'info');
                window.showToast?.(t('Loaded {preset} preset!', { preset: presetName }));
            });
        });
    }

    // Reactive Topic Character Counter + explicit limit/truncation
    // warning (no silent truncation). Exactly ONE warning element: the
    // paste path no longer duplicates it into the status banner. The
    // warning is recomputed from the current length on every input, so
    // shortening the brief clears a stale trim warning immediately.
    const CONTENT_MAX_CHARS = 1000;
    let lastCharWarnKey = '';
    function updateContentCharFeedback(extraWarning = '') {
        const len = topicInput.value.length;
        const charCount = document.getElementById('contentCharCount');
        const charWarn = document.getElementById('contentCharWarning');
        if (charCount) {
            charCount.textContent = `${len} / ${CONTENT_MAX_CHARS}`;
            charCount.style.color = len >= CONTENT_MAX_CHARS ? '#f87171' : (len >= 900 ? '#fbbf24' : '');
            // The counter itself must not chatter to screen readers on
            // every keystroke; the warning below announces thresholds.
            charCount.setAttribute('aria-live', 'off');
        }
        if (charWarn) {
            let msg = '';
            let warnKey = 'ok';
            if (extraWarning) {
                msg = extraWarning;
                warnKey = `extra:${extraWarning}`;
            } else if (len >= CONTENT_MAX_CHARS) {
                msg = t('Character limit reached ({max} max). Shorten your brief to avoid truncation.', { max: CONTENT_MAX_CHARS });
                warnKey = 'limit';
            } else if (len >= 900) {
                msg = t('{remaining} characters remaining before the {max}-character limit.', { remaining: CONTENT_MAX_CHARS - len, max: CONTENT_MAX_CHARS });
                // Announce in buckets, not per keystroke.
                warnKey = `near:${Math.ceil((CONTENT_MAX_CHARS - len) / 25)}`;
            }
            if (warnKey !== lastCharWarnKey || charWarn.textContent !== msg) {
                charWarn.textContent = msg;
                lastCharWarnKey = warnKey;
            }
            charWarn.hidden = !msg;
            // Inline display in the markup would otherwise override
            // [hidden] and leave a stale warning on screen.
            charWarn.style.display = msg ? 'block' : 'none';
        }
    }
    // r98: pre-warm the security check while the guest types so the token is
    // ready before Generate is clicked (same shared widget as chat).
    const prewarmContentTurnstile = () => { try { void window.JEVEXA_PREWARM_TURNSTILE?.('content'); } catch { /* send path surfaces errors */ } };
    bindSafe(topicInput, 'focus', prewarmContentTurnstile);
    bindSafe(topicInput, 'input', () => {
        if (topicInput.value.trim()) clearTopicError();
        updateContentCharFeedback();
        prewarmContentTurnstile();
    });
    bindSafe(topicInput, 'paste', (e) => {
        const pasted = e.clipboardData?.getData('text') || '';
        const selectedLen = Math.max(0, (topicInput.selectionEnd || 0) - (topicInput.selectionStart || 0));
        const projected = topicInput.value.length - selectedLen + pasted.length;
        if (projected > CONTENT_MAX_CHARS) {
            const dropped = projected - CONTENT_MAX_CHARS;
            // Single warning only (the char-warning element); no
            // duplicate status banner for the same event.
            setTimeout(() => updateContentCharFeedback(t('Pasted text exceeded 1,000 characters — {dropped} character(s) were trimmed. Review your brief before generating.', { dropped })), 0);
        }
    });
    // Browser back / bfcache restore can resurrect a brief whose counter
    // still shows the pre-navigation value; resync from the textarea.
    bindSafe(window, 'pageshow', () => {
        updateContentCharFeedback();
        updateLengthHelp();
        renderGuestContentStateImmediately();
    });
    updateContentCharFeedback();

    // Content History Management
    const HISTORY_STORAGE_KEY = 'jevexa_content_history';

    function loadContentHistory() {
        try {
            const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
            return raw ? JSON.parse(raw) : [];
        } catch {
            return [];
        }
    }

    function saveContentHistoryItem(item) {
        try {
            const history = loadContentHistory();
            history.unshift(item);
            // Cap at 50 items
            if (history.length > 50) history.length = 50;
            localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(history));
            updateHistoryUI();
        } catch (e) {
            console.warn('Could not persist content history item:', e);
        }
    }

    function deleteContentHistoryItem(itemId) {
        try {
            let history = loadContentHistory();
            history = history.filter(h => h.id !== itemId);
            localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(history));
            updateHistoryUI();
            renderHistoryDrawer();
            setStatus(t('Item removed from content history.'), 'info');
            window.showToast?.(t('History item removed.'));
        } catch (e) {
            console.warn('Could not delete content history item:', e);
        }
    }

    async function clearContentHistory() {
        // Same self-contained dialog as presets: the shared confirm is
        // unavailable on the tool page (see contentConfirm above).
        const confirmed = await contentConfirm({
            title: t('Clear content history?'),
            message: t('Clear all saved content generation history?'),
            confirmText: t('Clear History'),
            danger: true,
            trigger: historyClearBtn
        });
        if (!confirmed) return;
        try {
            localStorage.removeItem(HISTORY_STORAGE_KEY);
            updateHistoryUI();
            renderHistoryDrawer();
            setStatus(t('Content history cleared.'), 'info');
            window.showToast?.(t('Content history cleared.'));
        } catch (e) {
            console.warn('Could not clear content history:', e);
        }
    }

    function escapeContentHtml(str) {
        return String(str || '').replace(/[&<>"']/g, c => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        })[c]);
    }

    function updateHistoryUI() {
        const history = loadContentHistory();
        if (historyCountBadge) historyCountBadge.textContent = history.length ? '(' + history.length + ')' : '';
        if (historyFooterCount) {
            historyFooterCount.textContent = history.length === 1
                ? t('{count} saved item', { count: history.length })
                : t('{count} saved items', { count: history.length });
        }
        // Clear History is meaningless (and misleading) when empty.
        if (historyClearBtn) historyClearBtn.disabled = history.length === 0;
    }

    function renderHistoryDrawer() {
        if (!historyList) return;
        const history = loadContentHistory();
        if (history.length === 0) {
            const empty = document.createElement('div');
            empty.style.cssText = 'text-align:center; padding:32px 16px; color:var(--text-muted);';
            empty.innerHTML = '<i class="fas fa-file-circle-question" aria-hidden="true" style="font-size:2rem; margin-bottom:8px; opacity:0.6; display:block;"></i>';
            empty.appendChild(document.createTextNode(t('No saved content generations yet.')));
            empty.appendChild(document.createElement('br'));
            empty.appendChild(document.createTextNode(t('Generate articles, captions, or emails to build your history.')));
            historyList.textContent = '';
            historyList.appendChild(empty);
            updateHistoryUI();
            return;
        }

        historyList.innerHTML = history.map(item => {
            const dateStr = regionalDateTime(item.timestamp, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
            const preview = escapeContentHtml(cleanGeneratedContent(item.content || '').slice(0, 140));
            const safeTopic = escapeContentHtml((item.topic || 'Untitled').slice(0, 48));
            const safeType = escapeContentHtml(item.type || 'content');
            const safeTone = escapeContentHtml(item.tone || 'standard');
            const safeId = escapeContentHtml(item.id);
            return `
            <div class="content-history-item glass" data-history-id="${safeId}" style="padding:14px; margin-bottom:12px; border-radius:10px; border:1px solid var(--border); background:rgba(255,255,255,0.03);">
                <div style="display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:6px;">
                    <div>
                        <strong style="color:var(--text-heading); font-size:13.5px;">${safeTopic}</strong>
                        <div style="font-size:11px; color:var(--text-muted); margin-top:2px;">
                            <span style="text-transform:uppercase; font-weight:600; color:var(--primary);">${safeType}</span> • ${safeTone} • ${escapeContentHtml(dateStr)}
                        </div>
                    </div>
                    <span style="font-size:11px; color:#38bdf8; background:rgba(56,189,248,0.1); padding:2px 6px; border-radius:4px;">⚡ ${Number(item.creditsUsed) || 0} credits</span>
                </div>
                <p style="font-size:12px; line-height:1.5; color:var(--text-body); margin:8px 0 10px; max-height:48px; overflow:hidden; text-overflow:ellipsis;">${preview}…</p>
                <div style="display:flex; gap:8px;">
                    <button type="button" class="btn btn-xs btn-primary restore-content-history-btn" data-history-id="${safeId}" aria-label="${escapeContentHtml(t('Restore history item: {topic}', { topic: (item.topic || 'Untitled').slice(0, 48) }))}"><i class="fas fa-arrow-rotate-left" aria-hidden="true"></i> ${escapeContentHtml(t('Restore'))}</button>
                    <button type="button" class="btn btn-xs btn-outline delete-content-history-btn" data-history-id="${safeId}" style="color:#ef4444;" aria-label="${escapeContentHtml(t('Delete history item: {topic}', { topic: (item.topic || 'Untitled').slice(0, 48) }))}"><i class="fas fa-trash-can" aria-hidden="true"></i></button>
                </div>
            </div>`;
        }).join('');

        historyList.querySelectorAll('.restore-content-history-btn').forEach(btn => {
            bindSafe(btn, 'click', () => {
                const id = btn.dataset.historyId;
                const item = loadContentHistory().find(h => h.id === id);
                if (item) {
                    if (item.topic) topicInput.value = item.topic;
                    if (item.type) typeInput.value = item.type;
                    if (item.tone) toneInput.value = item.tone;
                    if (item.length) lengthInput.value = item.length;
                    markFormBaseline();
                    clearTopicError();
                    updateContentCharFeedback();
                    updateLengthHelp();
                    clearTruncationNotice();
                    lastOutputText = cleanGeneratedContent(item.content || '');
                    lastOutputRaw = typeof item.contentRaw === 'string' ? item.contentRaw : '';
                    output.textContent = lastOutputText;
                    if (Number.isFinite(item.creditsUsed) && item.creditsUsed > 0) {
                        const histRemaining = Number.isFinite(item.remainingCredits) && item.remainingCredits >= 0
                            ? item.remainingCredits
                            : (window.JEVEXA_GET_CREDITS_BALANCE?.() ?? null);
                        if (typeof window.JEVEXA_RENDER_USED_CREDITS_FOOTER === 'function') {
                            window.JEVEXA_RENDER_USED_CREDITS_FOOTER(output.parentNode, item.creditsUsed, {
                                id: 'contentCreditReceipt',
                                className: 'content-credit-receipt',
                                remaining: histRemaining,
                                fallbackToLiveBalance: false
                            });
                        } else {
                            let receipt = document.getElementById('contentCreditReceipt');
                            if (!receipt) {
                                receipt = document.createElement('div');
                                receipt.id = 'contentCreditReceipt';
                                receipt.className = 'content-credit-receipt';
                                receipt.setAttribute('role', 'status');
                                receipt.setAttribute('aria-live', 'polite');
                                output.parentNode.appendChild(receipt);
                            }
                            receipt.dataset.usedCredits = String(item.creditsUsed);
                            const remLabel = histRemaining !== null ? histRemaining : '—';
                            receipt.innerHTML = `<span>⚡ Used credit: <strong>${item.creditsUsed}</strong> &nbsp;·&nbsp; Remaining credit: <strong>${remLabel}</strong></span>`;
                            receipt.hidden = false;
                            receipt.removeAttribute('hidden');
                        }
                    } else {
                        window.JEVEXA_CLEAR_USED_CREDITS_FOOTER?.(output.parentNode, 'contentCreditReceipt');
                    }
                    copyButton.disabled = false;
                    downloadButton.disabled = false;
                    if (downloadMdButton) downloadMdButton.disabled = false;
                    closeHistoryDrawer();
                    setStatus(t('Restored generation “{topic}…” from history.', { topic: (item.topic || '').slice(0, 30) }), 'success');
                    window.showToast?.(t('Restored from history!'));
                }
            });
        });

        historyList.querySelectorAll('.delete-content-history-btn').forEach(btn => {
            bindSafe(btn, 'click', () => {
                deleteContentHistoryItem(btn.dataset.historyId);
            });
        });
    }

    // History drawer is a modal dialog: role/aria-modal/label, focus
    // moves in on open, Tab is trapped inside, focus returns to the
    // History button on close.
    let historyReturnFocus = null;
    if (historyDrawer) {
        historyDrawer.setAttribute('role', 'dialog');
        historyDrawer.setAttribute('aria-modal', 'true');
        historyDrawer.setAttribute('aria-label', t('Content History'));
    }
    function openHistoryDrawer() {
        if (!historyDrawer) return;
        historyReturnFocus = document.activeElement || historyButton;
        renderHistoryDrawer();
        updateHistoryUI();
        historyDrawer.hidden = false;
        historyDrawer.removeAttribute('hidden');
        historyDrawer.setAttribute('aria-hidden', 'false');
        historyDrawer.classList.add('open');
        (historyCloseBtn || historyDrawer.querySelector('button'))?.focus?.({ preventScroll: true });
    }

    function closeHistoryDrawer() {
        if (!historyDrawer) return;
        const wasOpen = historyDrawer.classList.contains('open') || !historyDrawer.hidden;
        historyDrawer.classList.remove('open');
        historyDrawer.setAttribute('hidden', '');
        historyDrawer.setAttribute('aria-hidden', 'true');
        historyDrawer.hidden = true;
        if (wasOpen && historyReturnFocus?.focus) historyReturnFocus.focus({ preventScroll: true });
        historyReturnFocus = null;
    }
    bindSafe(historyDrawer, 'keydown', (e) => {
        if (e.key !== 'Tab' || !historyDrawer || historyDrawer.hidden) return;
        const focusables = Array.from(historyDrawer.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'))
            .filter(el => !el.hidden);
        if (!focusables.length) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus({ preventScroll: true });
        } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus({ preventScroll: true });
        }
    });

    if (historyButton) bindSafe(historyButton, 'click', openHistoryDrawer);
    if (historyCloseBtn) bindSafe(historyCloseBtn, 'click', closeHistoryDrawer);
    if (historyBackdrop) bindSafe(historyBackdrop, 'click', closeHistoryDrawer);
    if (historyClearBtn) bindSafe(historyClearBtn, 'click', clearContentHistory);
    bindSafe(document, 'keydown', (e) => {
        if ((e.key === 'Escape' || e.key === 'Esc') && historyDrawer && (historyDrawer.classList.contains('open') || !historyDrawer.hidden)) {
            closeHistoryDrawer();
        }
    });
    window.closeContentHistoryDrawer = closeHistoryDrawer;
    window.openContentHistoryDrawer = openHistoryDrawer;
    window.JEVEXA_CONTENT = {
        resetOnLogout: () => {
            clearContentProcessing();
            clearTruncationNotice();
            document.getElementById('contentRetryAction')?.remove();
            requestInFlight = false;
            lastFailedRequest = null;
            lastOutputText = '';
            lastOutputRaw = '';
            activePreviousOutput = '';
            setGeneratingUI(false);
            if (topicInput) topicInput.value = '';
            markFormBaseline();
            clearTopicError();
            updateContentCharFeedback();
            if (output) output.textContent = '';
            const contentReceipt = document.getElementById('contentCreditReceipt');
            if (contentReceipt) contentReceipt.hidden = true;
            if (copyButton) copyButton.disabled = true;
            if (downloadButton) downloadButton.disabled = true;
            if (downloadMdButton) downloadMdButton.disabled = true;
            setStatus('', 'info');
            try { localStorage.removeItem(HISTORY_STORAGE_KEY); } catch (_) {}
            closeHistoryDrawer();
            updateHistoryUI();
            renderHistoryDrawer();
            void syncGuestContentBanner();
        }
    };
    updateHistoryUI();
    renderGuestContentStateImmediately();

        window.JEVEXA_RECONCILE_CONTENT = async () => {
            try {
                const session = await getSession();
                if (session) {
                    await reconcilePendingRequest(session);
                }
            } catch (_) {}
        };
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initContentEngine);
    } else {
        initContentEngine();
    }
})();
