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

    function setStatus(message, state = 'info') {
        status.textContent = message;
        status.dataset.state = state;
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
            setStatus(`Request ${requestId} may still be processing. Keep this page open and check your balance before retrying.`, 'error');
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
                setStatus(result.status === 'missing' ? 'No reservation was recorded.' : `Previous request ${result.status}. Check your credit history for details.`);
                return false;
            }
            setStatus(`Credit reservation pending. If it persists, give support request ID ${requestId}.`);
        } catch {
            setStatus('Your previous request is awaiting confirmation. Check again when your credit history is available.');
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
        throw new Error('Secure request IDs are unavailable. Please use a modern browser over HTTPS.');
    }

    async function getSession() {
        if (typeof supabaseClient === 'undefined' || !supabaseClient?.auth?.getSession) {
            throw new Error('Sign-in is unavailable right now. Please refresh the page and try again.');
        }
        const { data, error } = await supabaseClient.auth.getSession();
        if (error) throw new Error('Could not verify your session. Please sign in again.');
        return data?.session?.access_token ? data.session : null;
    }

    function responseError(response, payload) {
        if (response.status === 402) return payload?.error || 'You do not have enough credits to generate this content.';
        if (response.status === 429) return payload?.error || 'Content generation is busy. Please wait a moment and try again.';
        if (payload?.requestId && [502, 503, 504].includes(response.status)) {
            return `${payload.error || 'The request outcome could not be confirmed.'} Reference: ${payload.requestId}`;
        }
        return payload?.error || 'Content generation is temporarily unavailable. Please try again.';
    }

    let contentProcessingTimer = null;

    function showContentProcessing() {
        if (!output) return;
        output.innerHTML = `
            <div class="content-processing-container" role="status" aria-live="polite">
                <div class="live-status-indicator">
                    <div class="live-status-icon-wrap"><i class="fas fa-globe" id="liveContentIcon"></i></div>
                    <span class="live-status-text" id="liveContentStatusText">Searching the web...</span>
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

        const liveStates = [
            { text: 'Searching the web...', icon: 'fa-globe' },
            { text: 'Analyzing context & tone...', icon: 'fa-brain' },
            { text: 'Synthesizing & generating...', icon: 'fa-pen-nib' }
        ];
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
        // Remove the processing placeholder itself; otherwise a guest-limit
        // or error response leaves "Searching the web..." on screen forever.
        if (output && output.querySelector('.content-processing-container')) {
            output.textContent = 'Your generated content will appear here.';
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
            if (Date.now() - Number(parsed.startedAt) >= GUEST_CONTENT_WINDOW_MS) return 0;
            const val = Number(parsed.count) || 0;
            return Math.max(0, Math.min(GUEST_CONTENT_MAX_TRIES, val));
        } catch (_) { return 0; }
    }

    function setGuestContentTriesUsed(count) {
        const clamped = Math.max(0, Math.min(GUEST_CONTENT_MAX_TRIES, Number(count) || 0));
        try {
            let startedAt = Date.now();
            try {
                const prev = JSON.parse(localStorage.getItem(GUEST_CONTENT_TRIES_KEY) || 'null');
                if (prev?.startedAt && Date.now() - Number(prev.startedAt) < GUEST_CONTENT_WINDOW_MS) startedAt = Number(prev.startedAt);
            } catch (_) {}
            localStorage.setItem(GUEST_CONTENT_TRIES_KEY, JSON.stringify({ count: clamped, startedAt }));
        } catch (_) {}
        return clamped;
    }

    async function syncGuestContentBanner(knownUsed) {
        const banner = document.getElementById('contentGuestBanner');
        const textEl = document.getElementById('contentGuestText');
        if (!banner || !textEl) return;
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
            if (Number.isFinite(serverUsed)) setGuestContentTriesUsed(serverUsed);
        } catch (_) { /* offline: fall back to local counter */ }
        const used = getGuestContentTriesUsed();
        const rem = Math.max(0, GUEST_CONTENT_MAX_TRIES - used);
        banner.hidden = false;
        textEl.innerHTML = rem > 0
            ? `Free guest preview: <strong>${rem} of ${GUEST_CONTENT_MAX_TRIES}</strong> tries remaining · Sign up for 100 free credits`
            : `All <strong>${GUEST_CONTENT_MAX_TRIES}</strong> free guest tries used · Tries reset after 24 hours, or sign up free for 100 welcome credits`;
    }
    void syncGuestContentBanner();
    window.addEventListener('jevexa:auth-changed', () => { void syncGuestContentBanner(); });

    // Every error path that tells the user to retry must show a real Retry
    // button; the brief stays in the form so nothing typed is lost.
    function showContentRetry() {
        let retryContainer = document.getElementById('contentRetryAction');
        if (!retryContainer && output?.parentNode) {
            retryContainer = document.createElement('div');
            retryContainer.id = 'contentRetryAction';
            retryContainer.className = 'content-retry-action';
            retryContainer.innerHTML = '<button type="button" class="btn btn-secondary retry-btn"><i class="fas fa-rotate-right"></i> Retry Generation</button>';
            output.parentNode.insertBefore(retryContainer, output.nextSibling);
            bindSafe(retryContainer.querySelector('button'), 'click', () => {
                retryContainer.remove();
                form.dispatchEvent(new Event('submit', { cancelable: true }));
            });
        }
        return retryContainer;
    }

    bindSafe(form, 'submit', async event => {
        event.preventDefault();
        if (requestInFlight) return;
        requestInFlight = true;
        generateButton.disabled = true;

        const existingRetry = document.getElementById('contentRetryAction');
        if (existingRetry) existingRetry.remove();

        if (window.JEVEXA_CONNECTIVITY?.isOnline() === false || (typeof navigator !== 'undefined' && !navigator.onLine)) {
            requestInFlight = false;
            generateButton.disabled = false;
            setStatus('You are currently offline. Please check your internet connection before generating content.', 'error');
            if (typeof window.showToast === 'function') {
                window.showToast('⚠️ You are currently offline. Please reconnect to generate content.');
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
            setStatus(error?.message || 'Could not verify your session.', 'error');
            return;
        }
        if (!session) {
            const triesUsed = getGuestContentTriesUsed();
            const trimmedGuestTopic = topicInput.value.trim();
            if (triesUsed >= GUEST_CONTENT_MAX_TRIES) {
                requestInFlight = false;
                generateButton.disabled = false;
                if (typeof window.storePendingServiceIntent === 'function') window.storePendingServiceIntent('content');
                const msg = 'You have used all 3 free guest tries! Create a free account for 100 welcome credits.';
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
                setStatus('Please enter a topic or brief before generating content.', 'error');
                return;
            }
            let guestReqId;
            try { guestReqId = createRequestId(); } catch (err) {
                requestInFlight = false;
                generateButton.disabled = false;
                setStatus(err.message, 'error');
                return;
            }
            copyButton.disabled = true;
            downloadButton.disabled = true;
            if (downloadMdButton) downloadMdButton.disabled = true;
            showContentProcessing();
            setStatus(`Generating guest preview (${GUEST_CONTENT_MAX_TRIES - triesUsed} tries left)…`, 'info');
            const guestCtrl = new AbortController();
            let guestTimer;
            try {
                // Acquire the security-check token BEFORE starting the request
                // timeout: aborting mid-check surfaced as a fake
                // "Security check cancelled." the user never chose.
                const postGuestContent = async (turnstileToken) => {
                    clearTimeout(guestTimer);
                    guestTimer = setTimeout(() => guestCtrl.abort(), 30000);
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
                        setStatus(payload.error || 'Free guest tries used! Sign up free for 100 credits.', 'info');
                        window.openAuthModal?.('signup');
                        return;
                    }
                    throw new Error(payload?.code === 'turnstile_failed'
                        ? 'Security check failed. Please press Retry to run a fresh check, or sign in free to continue.'
                        : (payload.error || 'Guest content preview could not be completed.'));
                }
                if (!String(payload.content || '').trim()) {
                    throw new Error('Guest content preview returned an empty response. Please try again.');
                }
                const nextUsed = setGuestContentTriesUsed(Number.isFinite(payload.triesUsed) ? payload.triesUsed : triesUsed + 1);
                window.JEVEXA_SET_GUEST_TOOL_COUNT?.('content', nextUsed);
                const rem = Math.max(0, GUEST_CONTENT_MAX_TRIES - nextUsed);
                void syncGuestContentBanner(nextUsed);
                const guestCleanContent = cleanGeneratedContent(payload.content || '');
                output.textContent = guestCleanContent;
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
                    creditsUsed: 0,
                    remainingCredits: null,
                    isGuest: true,
                    timestamp: Date.now()
                });
                window.JEVEXA_RENDER_USED_CREDITS_FOOTER?.(output.parentNode, 0, {
                    id: 'contentCreditReceipt',
                    allowZero: true,
                    tier: 'lite',
                    note: rem > 0 ? `Guest preview · ${rem} free ${rem === 1 ? 'try' : 'tries'} left` : 'Last guest try used · Sign up for 100 free credits'
                });
                setStatus(
                    rem > 0
                        ? `Content generated! (${rem} free guest ${rem === 1 ? 'try' : 'tries'} remaining — sign up for 100 free credits).`
                        : 'Content generated! All 3 free guest tries used — create a free account for 100 welcome credits.',
                    'success'
                );
            } catch (err) {
                clearContentProcessing();
                const guestErrMessage = err?.message || 'Could not generate guest preview.';
                setStatus(err?.name === 'AbortError' ? 'Request timed out. Your brief is kept above — press Retry to try again.'
                    : (/security check/i.test(guestErrMessage) && !/sign in/i.test(guestErrMessage)
                        ? `${guestErrMessage} You can also sign in free to continue.`
                        : guestErrMessage), 'error');
                showContentRetry();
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
            setStatus('You have 0 credits remaining. Please choose a plan or top up to generate content.', 'error');
            if (typeof window.JEVEXA_SHOW_UPGRADE_MODAL === 'function') {
                window.JEVEXA_SHOW_UPGRADE_MODAL('Pro', 'additional AI credits');
            } else if (typeof window.showToast === 'function') {
                window.showToast('You have 0 credits remaining. Please choose a plan to continue.');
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
            setStatus('Please enter a topic or brief before generating content.', 'error');
            return;
        }

        let requestId;
        try {
            requestId = createRequestId();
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
        if (existingReceipt) existingReceipt.hidden = true;
        showContentProcessing();
        setStatus('Generating content…', 'info');
        rememberPendingRequest(session, requestId);

        try {
            let response;
            let lastFetchError = null;
            for (let attempt = 0; attempt < 2; attempt++) {
                const contentController = new AbortController();
                const contentTimeoutId = setTimeout(() => contentController.abort(), 35000);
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
                throw new Error('The content service returned an invalid response. Please try again later.');
            }
            if (!response.ok) {
                clearContentProcessing();
                if (payload?.content && typeof payload.content === 'string' && payload.content.trim()) {
                    output.textContent = cleanGeneratedContent(payload.content);
                    rememberPendingRequest(session, requestId);
                    copyButton.disabled = false;
                    downloadButton.disabled = false;
                    if (downloadMdButton) downloadMdButton.disabled = false;
                    setStatus('Content is ready. Credit settlement is pending.', 'info');
                    if (typeof window.JEVEXA_SETTINGS?.refreshCredits === 'function') {
                        try {
                            await window.JEVEXA_SETTINGS.refreshCredits();
                            window.JEVEXA_SYNC_WORKSPACE_CREDITS?.();
                        } catch { /* ignore */ }
                    }
                    return;
                }
                output.textContent = '';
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
                            setStatus('Previous reservation cleared. Ready to generate.', 'info');
                            return;
                        }
                    } catch (recErr) {
                        console.warn('Immediate content reconciliation notice:', recErr);
                    }
                } else {
                    forgetPendingRequest(session, requestId);
                }
                setStatus(responseError(response, payload), 'error');
                return;
            }
            window.JEVEXA_CONNECTIVITY?.reportSuccess?.();
            const creditUsage = window.JEVEXA_EXTRACT_CREDIT_USAGE?.(payload);
            const remaining = creditUsage?.remaining ?? (
                Number.isFinite(payload.remaining_credits)
                    ? payload.remaining_credits
                    : (Number.isFinite(payload.creditsRemaining) ? payload.creditsRemaining : window.JEVEXA_GET_CREDITS_BALANCE?.() ?? null)
            );
            let used = creditUsage?.used ?? (
                Number.isFinite(payload.credits_used)
                    ? payload.credits_used
                    : (Number.isFinite(payload.creditsCharged)
                        ? payload.creditsCharged
                        : (Number.isFinite(payload.charged_credits) ? payload.charged_credits : null))
            );
            if (used === null && !isNaN(cachedBalance) && Number.isFinite(remaining) && cachedBalance > remaining) {
                used = cachedBalance - remaining;
            }

            if (typeof payload?.content !== 'string' || !payload.content.trim()
                || used === null || used < 0
                || remaining === null || remaining < 0) {
                throw new Error('The content response could not be verified. Please contact JEVEXA Support before retrying.');
            }

            const cleanContent = cleanGeneratedContent(payload.content);
            clearContentProcessing();
            output.textContent = cleanContent;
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
                receipt.innerHTML = `<span>Jevexa Core   ⚡ Used credit: <strong>${used}</strong>   Remaining credit: <strong>${remaining}</strong></span>`;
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
                    balanceMessage = ' Your displayed balance could not be refreshed.';
                }
            }
            setStatus(`Content generated. Jevexa Core   Used credit: ${used}   Remaining credit: ${remaining}.${balanceMessage}`, 'success');
        } catch (error) {
            clearContentProcessing();
            output.textContent = '';
            const isUncertainNetworkFailure = error?.name === 'AbortError' || error?.name === 'TypeError';
            if (!isUncertainNetworkFailure) {
                forgetPendingRequest(session, requestId);
            }
            const msg = error?.name === 'AbortError'
                ? 'The content request timed out. Please check your network and try again.'
                : (error?.message || 'The content request could not be completed.');
            setStatus(`${msg} Reference: ${requestId}`, 'error');
            showContentRetry();
        } finally {
            clearContentProcessing();
            requestInFlight = false;
            generateButton.disabled = false;
        }
    });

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
                if (ok) window.showToast?.('Copied to clipboard');
            }
            if (!ok) throw new Error('Clipboard access was denied.');
            setStatus('Content copied to your clipboard.', 'success');
        } catch {
            setStatus('Copy failed. Select the generated text and copy it manually.', 'error');
            window.showToast?.('Copy failed. Select text manually.');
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
            setStatus('Content downloaded as a text file.', 'success');
        } catch {
            setStatus('Download failed. Please copy the generated text instead.', 'error');
        }
    });

    if (downloadMdButton) {
        bindSafe(downloadMdButton, 'click', () => {
            const text = output.textContent || '';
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
                setStatus('Content downloaded as a Markdown file.', 'success');
            } catch {
                setStatus('Download failed. Please copy the generated text instead.', 'error');
            }
        });
    }

    // Quick Presets
    if (presetsRow) {
        presetsRow.querySelectorAll('.content-preset-chip').forEach(chip => {
            chip.setAttribute('aria-pressed', 'false');
            bindSafe(chip, 'click', () => {
                presetsRow.querySelectorAll('.content-preset-chip').forEach(c => {
                    c.classList.toggle('active', c === chip);
                    c.setAttribute('aria-pressed', String(c === chip));
                });
                if (chip.dataset.topic) topicInput.value = chip.dataset.topic;
                if (chip.dataset.type) typeInput.value = chip.dataset.type;
                if (chip.dataset.tone) toneInput.value = chip.dataset.tone;
                if (chip.dataset.length) lengthInput.value = chip.dataset.length;
                const charCount = document.getElementById('contentCharCount');
                if (charCount) charCount.textContent = `${topicInput.value.length} / 1000`;
                setStatus(`Loaded preset: "${chip.textContent.trim()}". Ready to generate.`, 'info');
                window.showToast?.(`Loaded ${chip.textContent.trim()} preset!`);
            });
        });
    }

    // Reactive Topic Character Counter + explicit limit/truncation warning (no silent truncation)
    const CONTENT_MAX_CHARS = 1000;
    function updateContentCharFeedback(extraWarning = '') {
        const len = topicInput.value.length;
        const charCount = document.getElementById('contentCharCount');
        const charWarn = document.getElementById('contentCharWarning');
        if (charCount) {
            charCount.textContent = `${len} / ${CONTENT_MAX_CHARS}`;
            charCount.style.color = len >= CONTENT_MAX_CHARS ? '#f87171' : (len >= 900 ? '#fbbf24' : '');
        }
        if (charWarn) {
            const msg = extraWarning || (
                len >= CONTENT_MAX_CHARS
                    ? `Character limit reached (${CONTENT_MAX_CHARS} max). Shorten your brief to avoid truncation.`
                    : (len >= 900 ? `${CONTENT_MAX_CHARS - len} characters remaining before the ${CONTENT_MAX_CHARS}-character limit.` : '')
            );
            charWarn.textContent = msg;
            charWarn.hidden = !msg;
        }
    }
    // r98: pre-warm the security check while the guest types so the token is
    // ready before Generate is clicked (same shared widget as chat).
    const prewarmContentTurnstile = () => { try { void window.JEVEXA_PREWARM_TURNSTILE?.(); } catch { /* send path surfaces errors */ } };
    bindSafe(topicInput, 'focus', prewarmContentTurnstile);
    bindSafe(topicInput, 'input', () => { updateContentCharFeedback(); prewarmContentTurnstile(); });
    bindSafe(topicInput, 'paste', (e) => {
        const pasted = e.clipboardData?.getData('text') || '';
        const selectedLen = Math.max(0, (topicInput.selectionEnd || 0) - (topicInput.selectionStart || 0));
        const projected = topicInput.value.length - selectedLen + pasted.length;
        if (projected > CONTENT_MAX_CHARS) {
            const dropped = projected - CONTENT_MAX_CHARS;
            setTimeout(() => updateContentCharFeedback(`Pasted text exceeded 1,000 characters — ${dropped} character(s) were trimmed. Review your brief before generating.`), 0);
            setStatus(`Brief exceeded 1,000 characters (${dropped} trimmed). Please review before generating.`, 'error');
        }
    });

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
            setStatus('Item removed from content history.', 'info');
            window.showToast?.('History item removed.');
        } catch (e) {
            console.warn('Could not delete content history item:', e);
        }
    }

    async function clearContentHistory() {
        const confirmed = typeof window.JEVEXA_CONFIRM === 'function'
            ? await window.JEVEXA_CONFIRM({
                title: 'Clear content history?',
                message: 'Clear all saved content generation history?',
                confirmText: 'Clear History',
                danger: true,
                iconClass: 'fa-trash-can'
            })
            : false;
        if (!confirmed) return;
        try {
            localStorage.removeItem(HISTORY_STORAGE_KEY);
            updateHistoryUI();
            renderHistoryDrawer();
            setStatus('Content history cleared.', 'info');
            window.showToast?.('Content history cleared.');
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
        if (historyFooterCount) historyFooterCount.textContent = `${history.length} saved item${history.length === 1 ? '' : 's'}`;
    }

    function renderHistoryDrawer() {
        if (!historyList) return;
        const history = loadContentHistory();
        if (history.length === 0) {
            historyList.innerHTML = '<div style="text-align:center; padding:32px 16px; color:var(--text-muted);"><i class="fas fa-file-circle-question" style="font-size:2rem; margin-bottom:8px; opacity:0.6; display:block;"></i>No saved content generations yet.<br>Generate articles, captions, or emails to build your history.</div>';
            return;
        }

        historyList.innerHTML = history.map(item => {
            const dateStr = new Date(item.timestamp).toLocaleDateString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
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
                    <button type="button" class="btn btn-xs btn-primary restore-content-history-btn" data-history-id="${safeId}"><i class="fas fa-arrow-rotate-left"></i> Restore</button>
                    <button type="button" class="btn btn-xs btn-outline delete-content-history-btn" data-history-id="${safeId}" style="color:#ef4444;"><i class="fas fa-trash-can"></i></button>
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
                    const charCount = document.getElementById('contentCharCount');
                    if (charCount) charCount.textContent = `${topicInput.value.length} / 1000`;
                    output.textContent = cleanGeneratedContent(item.content || '');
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
                    setStatus(`Restored generation "${(item.topic || '').slice(0, 30)}…" from history.`, 'success');
                    window.showToast?.('Restored from history!');
                }
            });
        });

        historyList.querySelectorAll('.delete-content-history-btn').forEach(btn => {
            bindSafe(btn, 'click', () => {
                deleteContentHistoryItem(btn.dataset.historyId);
            });
        });
    }

    function openHistoryDrawer() {
        if (!historyDrawer) return;
        renderHistoryDrawer();
        historyDrawer.hidden = false;
        historyDrawer.removeAttribute('hidden');
        historyDrawer.setAttribute('aria-hidden', 'false');
        historyDrawer.classList.add('open');
    }

    function closeHistoryDrawer() {
        if (!historyDrawer) return;
        historyDrawer.classList.remove('open');
        historyDrawer.setAttribute('hidden', '');
        historyDrawer.setAttribute('aria-hidden', 'true');
        historyDrawer.hidden = true;
    }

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
            requestInFlight = false;
            if (generateButton) generateButton.disabled = false;
            if (topicInput) topicInput.value = '';
            const charCount = document.getElementById('contentCharCount');
            if (charCount) charCount.textContent = '0 / 1000';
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
