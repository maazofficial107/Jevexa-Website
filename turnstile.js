/// <reference path="./types/turnstile.d.ts" />
// Preload and silently prewarm Turnstile in the background on chat focus/open.
// Normal sends consume a fresh in-memory single-use token synchronously (0ms)
// without awaiting a challenge; tokens are never persisted to Web Storage.
let turnstileLoader;
let turnstilePending = false;
let persistentChatState = null;
let pageshowBound = false;
let prewarmToken = null;
let prewarmTokenSiteKey = null;
let prewarmTokenExpiresAt = 0;
let prewarmInFlight = null;
let turnstileEpoch = 0;

// r98 (M6): failure must surface in seconds, not ~32s. Script load is
// 3 attempts x 8s + backoff for explicit sends (visible Verifying state);
// a blocked script errors immediately). The passive (no-interaction)
// widget wait is 10s: a token or an interactive prompt normally arrives
// well inside that, and the interactive prompt replaces this timer with
// the long one below, so a user actually solving the check is never cut
// off by the passive bound. Bot protection is unchanged: a token is
// still required and still verified server-side on every send.
const TURNSTILE_SCRIPT_TIMEOUT_MS = 8000;
const TURNSTILE_PASSIVE_TIMEOUT_MS = 10000;
const TURNSTILE_INTERACTIVE_TIMEOUT_MS = 120000;
// Round 3: if the invisible (interaction-only) widget issues no token
// within the passive bound during an EXPLICIT guest send/generate, do
// not dead-end. Escalate to a VISIBLE managed widget (appearance
// 'always') in the dialog so a flagged-but-human user can complete the
// check; wait a generous 60s for that completion before the honest
// error + sign-in alternative. Protection is not weakened: the same
// server-verified token is still required.
const TURNSTILE_VISIBLE_TIMEOUT_MS = 60000;
// After a script-load failure, fail fast for a few seconds instead of
// re-running the whole load sequence: a silent prewarm that just failed
// (ad-blocker/offline) must not make the following send wait through a
// second identical load before showing the honest error + Retry. A
// manual Retry a few seconds later, or the browser 'online' event,
// retries the load for real.
const TURNSTILE_LOAD_FAILURE_COOLDOWN_MS = 6000;
let lastTurnstileLoadFailureAt = 0;
let lastTurnstileLoadError = null;
// Exported for regression tests pinning the fast-failure bounds.
export const TURNSTILE_TIMEOUTS = Object.freeze({
    scriptMs: TURNSTILE_SCRIPT_TIMEOUT_MS,
    passiveMs: TURNSTILE_PASSIVE_TIMEOUT_MS,
    interactiveMs: TURNSTILE_INTERACTIVE_TIMEOUT_MS,
    visibleMs: TURNSTILE_VISIBLE_TIMEOUT_MS,
    loadAttempts: 3,
    loadFailureCooldownMs: TURNSTILE_LOAD_FAILURE_COOLDOWN_MS
});
// Turnstile tokens are single-use and short-lived (~5 min server-side);
// cache a prewarmed token for at most 60s so a stale token is never sent.
const TURNSTILE_PREWARM_TTL_MS = 60000;

function clearPrewarmToken() {
    prewarmToken = null;
    prewarmTokenSiteKey = null;
    prewarmTokenExpiresAt = 0;
}

/** @returns {string|undefined} */
export function consumeCachedTurnstileToken() {
    const config = window.JEVEXA_SUPABASE_CONFIG;
    if (config?.turnstileEnabled !== true || !config.turnstileSiteKey) return undefined;
    if (!prewarmToken || prewarmTokenSiteKey !== config.turnstileSiteKey) return undefined;
    if (Date.now() >= prewarmTokenExpiresAt) {
        clearPrewarmToken();
        return undefined;
    }
    const token = prewarmToken;
    clearPrewarmToken();
    return token;
}

const TURNSTILE_LOAD_ATTEMPTS = TURNSTILE_TIMEOUTS.loadAttempts;
const TURNSTILE_LOAD_BACKOFF_MS = [400, 1200];

// Proactive load state so UI/support can explain a blocked security check
// ("script could not load — ad-blocker/offline") instead of a generic fail.
// Status: idle | loading | ready | failed. No token or site key is exposed.
let turnstileLoadState = { status: 'idle', attempts: 0, lastErrorAt: null };
function setTurnstileLoadState(status, attempts = turnstileLoadState.attempts) {
    turnstileLoadState = {
        status,
        attempts,
        lastErrorAt: status === 'failed' ? Date.now() : turnstileLoadState.lastErrorAt
    };
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function'
        && typeof CustomEvent === 'function') {
        try {
            window.dispatchEvent(new CustomEvent('jevexa:turnstile-state', {
                detail: { ...turnstileLoadState }
            }));
        } catch { /* State exposure must never break the check itself. */ }
    }
}
export function getTurnstileLoadState() {
    return { ...turnstileLoadState };
}

function loadTurnstileOnce() {
    return new Promise((resolve, reject) => {
        if (window.turnstile?.render) return resolve(window.turnstile);
        const script = document.createElement('script');
        let settled = false;
        const timer = setTimeout(fail, TURNSTILE_SCRIPT_TIMEOUT_MS);
        function fail() {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            script.remove();
            reject(new Error('Security check could not load. Allow challenges.cloudflare.com (disable ad-blocker for this site), check your connection, then press Retry.'));
        }
        script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
        script.async = true;
        script.onerror = fail;
        script.onload = () => {
            if (!window.turnstile?.render) return fail();
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(window.turnstile);
        };
        document.head.appendChild(script);
    });
}

function loadTurnstile({ force = false } = {}) {
    if (window.turnstile?.render) {
        setTurnstileLoadState('ready');
        return Promise.resolve(window.turnstile);
    }
    if (!force && !turnstileLoader && lastTurnstileLoadError
        && Date.now() - lastTurnstileLoadFailureAt < TURNSTILE_LOAD_FAILURE_COOLDOWN_MS) {
        // Just failed (e.g. silent prewarm with a blocked script): surface
        // the same honest error immediately instead of hanging the send
        // through a second full load sequence.
        return Promise.reject(lastTurnstileLoadError);
    }
    if (!turnstileLoader) {
        setTurnstileLoadState('loading', 0);
        // Bounded retry: a single transient script failure (network blip,
        // late ad-blocker decision) must not permanently block guest chat.
        // The security check itself is unchanged — a token is still
        // required and still verified server-side.
        turnstileLoader = (async () => {
            let lastError;
            for (let attempt = 0; attempt < TURNSTILE_LOAD_ATTEMPTS; attempt++) {
                setTurnstileLoadState('loading', attempt + 1);
                try {
                    // Each attempt re-injects a fresh script element (the
                    // failed one is removed in loadTurnstileOnce).
                    const api = await loadTurnstileOnce();
                    lastTurnstileLoadError = null;
                    lastTurnstileLoadFailureAt = 0;
                    setTurnstileLoadState('ready', attempt + 1);
                    return api;
                } catch (error) {
                    lastError = error;
                    const backoff = TURNSTILE_LOAD_BACKOFF_MS[attempt];
                    if (backoff) await new Promise(r => setTimeout(r, backoff));
                }
            }
            // Reset so the next user action retries from scratch instead of
            // being permanently blocked by one transient failure.
            turnstileLoader = null;
            lastTurnstileLoadError = lastError;
            lastTurnstileLoadFailureAt = Date.now();
            setTurnstileLoadState('failed', TURNSTILE_LOAD_ATTEMPTS);
            throw lastError;
        })();
    }
    return turnstileLoader;
}

/** @returns {boolean} */
export function isTurnstilePending() {
    return turnstilePending;
}

function hideDialogSafely(dialog, previousFocus) {
    if (!dialog) return;
    if (dialog.open) {
        try { dialog.close(); } catch { /* Ignore close errors on disconnected nodes. */ }
    }
    dialog.classList.add('is-turnstile-stealth');
    dialog.setAttribute('aria-hidden', 'true');
    if (previousFocus instanceof HTMLElement && previousFocus.isConnected && previousFocus !== document.body) {
        previousFocus.focus({ preventScroll: true });
    }
}

/** @param {{ remove?: boolean }} [options] */
export function resetChatTurnstile({ remove = false } = {}) {
    turnstileEpoch += 1;
    clearPrewarmToken();
    prewarmInFlight = null;
    if (!persistentChatState) return;
    const state = persistentChatState;
    if (state.activeCallbacks) {
        const pendingCancel = state.activeCallbacks.cancel;
        state.activeCallbacks = null;
        pendingCancel?.();
    }
    hideDialogSafely(state.dialog, state.previousFocus);
    if (state.widgetId != null) {
        if (remove) {
            try { window.turnstile?.remove?.(state.widgetId); } catch { /* Ignore widget cleanup issues. */ }
            state.dialog.remove();
            persistentChatState = null;
            return;
        }
        try { window.turnstile?.reset?.(state.widgetId); } catch { /* Ignore widget reset issues. */ }
        state.needsReset = false;
    } else if (remove) {
        state.dialog.remove();
        persistentChatState = null;
    }
}

if (typeof window !== 'undefined') {
    window.JEVEXA_TURNSTILE_STATE = getTurnstileLoadState;
    window.JEVEXA_IS_TURNSTILE_ACTIVE = isTurnstilePending;
    window.JEVEXA_RESET_TURNSTILE = resetChatTurnstile;
    window.JEVEXA_PREWARM_TURNSTILE = prewarmChatTurnstile;
    window.JEVEXA_CONSUME_CACHED_TURNSTILE_TOKEN = consumeCachedTurnstileToken;
    if (!pageshowBound) {
        pageshowBound = true;
        window.addEventListener('pageshow', event => {
            if (event.persisted) resetChatTurnstile({ remove: false });
        });
        window.addEventListener('online', () => {
            // Connectivity returned: a real retry is worthwhile immediately,
            // so clear the fast-fail cooldown before prewarming again.
            lastTurnstileLoadError = null;
            lastTurnstileLoadFailureAt = 0;
            if (turnstileLoadState.status === 'failed') {
                setTurnstileLoadState('idle', 0);
                void prewarmChatTurnstile();
            }
        });
    }
}

function ensurePersistentChatDialog() {
    if (persistentChatState && persistentChatState.dialog.isConnected) {
        return persistentChatState;
    }
    if (persistentChatState && !persistentChatState.dialog.isConnected) {
        if (persistentChatState.widgetId != null) {
            try { window.turnstile?.remove?.(persistentChatState.widgetId); } catch { /* Ignore detached widget cleanup. */ }
        }
        persistentChatState = null;
    }
    const dialog = document.createElement('dialog');
    dialog.id = 'jevexaTurnstileDialog';
    dialog.className = 'jevexa-turnstile-dialog is-turnstile-stealth';
    dialog.setAttribute('aria-labelledby', 'jevexaTurnstileTitle');
    dialog.setAttribute('aria-hidden', 'true');
    dialog.innerHTML = '<h2 id="jevexaTurnstileTitle">Security check</h2>' +
        '<p role="status" class="security-instruction">Complete the check to continue.</p><div class="security-widget"></div>' +
        '<button type="button" class="btn btn-outline">Cancel</button>';
    const mount = dialog.querySelector('.security-widget');
    const instruction = dialog.querySelector('.security-instruction');
    const cancelBtn = dialog.querySelector('button');
    dialog.addEventListener('cancel', event => {
        event.preventDefault();
        persistentChatState?.activeCallbacks?.cancel?.();
    });
    dialog.addEventListener('keydown', event => event.stopPropagation());
    cancelBtn.addEventListener('click', () => persistentChatState?.activeCallbacks?.cancel?.());
    document.body.appendChild(dialog);
    persistentChatState = {
        dialog,
        mount,
        instruction,
        widgetId: null,
        siteKey: null,
        rendered: false,
        needsReset: false,
        previousFocus: null,
        activeCallbacks: null
    };
    return persistentChatState;
}

async function requestPersistentChatToken(api, siteKey, signal, { silentPrewarm = false, action = 'chat' } = {}) {
    if (persistentChatState && persistentChatState.siteKey && persistentChatState.siteKey !== siteKey) {
        resetChatTurnstile({ remove: true });
    }
    const state = ensurePersistentChatDialog();
    state.siteKey = siteKey;
    if (!silentPrewarm) state.previousFocus = document.activeElement;
    let interactiveShown = false;
    let visibleEscalated = false;
    let timer;
    const FINAL_TIMEOUT_MESSAGE = 'Security check timed out. Allow challenges.cloudflare.com (disable ad-blocker for this site) and try again.';

    const showInteractive = () => {
        if (silentPrewarm) {
            state.activeCallbacks?.fail('Security check requires interaction.');
            return;
        }
        if (!state.dialog.isConnected) return;
        interactiveShown = true;
        if (state.instruction) state.instruction.textContent = 'Please complete the security check below to continue. Your request is kept.';
        clearTimeout(timer);
        timer = setTimeout(() => state.activeCallbacks?.fail(FINAL_TIMEOUT_MESSAGE), TURNSTILE_INTERACTIVE_TIMEOUT_MS);
        state.dialog.classList.remove('is-turnstile-stealth');
        state.dialog.removeAttribute('aria-hidden');
        if (!state.dialog.open) {
            state.dialog.showModal();
        }
    };

    const hideInteractive = () => {
        hideDialogSafely(state.dialog, interactiveShown ? state.previousFocus : null);
        interactiveShown = false;
    };

    const renderWidget = (visible = false) => api.render(state.mount, {
        sitekey: siteKey,
        action,
        // Invisible fast path defers to execute(); the visible escalation
        // renders a managed widget immediately (appearance 'always') so
        // the user sees a real, completable check — never a stealth box.
        execution: visible ? 'render' : 'execute',
        appearance: visible ? 'always' : 'interaction-only',
        size: visible && typeof window !== 'undefined' && window.innerWidth < 380 ? 'compact' : 'normal',
        theme: 'auto',
        retry: 'auto',
        'refresh-expired': 'auto',
        'refresh-timeout': 'auto',
        'response-field': false,
        callback: token => state.activeCallbacks?.onToken(token),
        'before-interactive-callback': () => state.activeCallbacks?.showInteractive(),
        'after-interactive-callback': () => {
            state.activeCallbacks?.hideInteractive();
            clearTimeout(timer);
            timer = setTimeout(() => state.activeCallbacks?.fail(FINAL_TIMEOUT_MESSAGE), 5000);
        },
        // Turnstile passes a diagnostic error code (e.g. 600010); keep it
        // (code only, never a token) so a flagged automated browser is
        // distinguishable from a site misconfiguration in console logs.
        'error-callback': code => state.activeCallbacks?.onWidgetError?.(code),
        'expired-callback': () => state.activeCallbacks?.onWidgetError?.('expired'),
        'timeout-callback': () => state.activeCallbacks?.onWidgetError?.('timeout'),
        'unsupported-callback': () => state.activeCallbacks?.fail('Security check failed or expired. Please try again.')
    });

    return await new Promise((resolve, reject) => {
        let settled = false;
        let callbacks = null;

        const settle = (fn, value) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener('abort', cancel);
            if (state.activeCallbacks === callbacks) state.activeCallbacks = null;
            hideInteractive();
            if (visibleEscalated) {
                // Remove the visible-mode widget entirely: reusing it in
                // the stealth container would leave a rendered check in a
                // near-invisible box and poison the next fast-path send.
                if (state.widgetId != null) {
                    try { api.remove?.(state.widgetId); } catch { /* Ignore widget cleanup issues. */ }
                }
                state.widgetId = null;
                state.rendered = false;
                state.needsReset = false;
                state.mount.replaceChildren();
                if (state.instruction) state.instruction.textContent = 'Complete the check to continue.';
            }
            fn(value);
        };

        const resetWidgetQuietly = () => {
            if (state.widgetId == null) return;
            try {
                api.reset(state.widgetId);
                state.needsReset = false;
            } catch {
                state.needsReset = true;
            }
        };

        const fail = (message = 'Security check failed or expired. Please try again.', widgetCode) => {
            clearPrewarmToken();
            state.needsReset = true;
            resetWidgetQuietly();
            const err = new Error(message);
            err.code = 'turnstile_widget_error';
            if (widgetCode != null) err.turnstileErrorCode = String(widgetCode).slice(0, 32);
            settle(reject, err);
            return true;
        };

        const cancel = () => {
            state.needsReset = true;
            resetWidgetQuietly();
            settle(reject, new Error('Security check cancelled.'));
        };

        const onToken = token => {
            if (typeof token === 'string' && token.trim() && token.length <= 2048) {
                state.needsReset = true;
                settle(resolve, token);
                return;
            }
            fail();
        };

        // Escalate an explicit send/generate to a VISIBLE managed widget:
        // remove the invisible widget (exactly one widget ever exists),
        // open the dialog first so the check renders in plain sight, then
        // render appearance:'always' and wait generously for completion.
        // Returns false only if the visible widget cannot render at all
        // (e.g. challenges.cloudflare.com network-blocked) — the caller
        // then surfaces the honest could-not-load error + sign-in path.
        const escalateToVisible = () => {
            if (silentPrewarm || settled || visibleEscalated) return false;
            visibleEscalated = true;
            interactiveShown = true;
            clearTimeout(timer);
            if (state.instruction) {
                state.instruction.textContent = 'Please complete the security check below to continue. Your request is kept.';
            }
            state.dialog.classList.remove('is-turnstile-stealth');
            state.dialog.removeAttribute('aria-hidden');
            if (state.dialog.isConnected && !state.dialog.open) {
                try { state.dialog.showModal(); } catch { /* Already open as non-modal. */ }
            }
            try {
                if (state.widgetId != null) api.remove?.(state.widgetId);
            } catch { /* Ignore broken widget cleanup. */ }
            state.widgetId = null;
            state.rendered = false;
            state.mount.replaceChildren();
            try {
                const visibleId = renderWidget(true);
                if (visibleId == null) return false;
                state.widgetId = visibleId;
                state.rendered = true;
                state.needsReset = false;
            } catch {
                return false;
            }
            timer = setTimeout(() => fail(FINAL_TIMEOUT_MESSAGE), TURNSTILE_VISIBLE_TIMEOUT_MS);
            return true;
        };

        const onWidgetError = (widgetCode) => {
            // Diagnostic only: error code, never a token/site key.
            try { console.warn('[turnstile] widget error', String(widgetCode ?? 'unknown').slice(0, 32), silentPrewarm ? '(prewarm)' : '(explicit)'); } catch { /* logging must never break the check */ }
            if (silentPrewarm || settled) {
                return fail('Security check failed or expired. Please try again.', widgetCode);
            }
            if (visibleEscalated && (widgetCode === 'expired' || widgetCode === 'timeout')) {
                // refresh-expired/refresh-timeout 'auto' re-runs the visible
                // widget; the 60s visible timer still bounds the wait.
                return true;
            }
            // First failure on an explicit send: present the visible
            // completable check instead of retrying invisibly. A failure
            // of the visible widget itself is the honest final error.
            if (!visibleEscalated && escalateToVisible()) return true;
            return fail('Security check failed or expired. Please try again.', widgetCode);
        };

        if (signal?.aborted) return cancel();
        signal?.addEventListener('abort', cancel, { once: true });
        timer = setTimeout(() => {
            // Invisible widget issued no token (flagged/blocked browser):
            // an explicit send gets the visible completable check, not a
            // dead-end timeout. Silent prewarm just fails quietly.
            if (!silentPrewarm && escalateToVisible()) return;
            fail(silentPrewarm
                ? 'Security check requires interaction.'
                : 'Security check could not load. Allow challenges.cloudflare.com (disable ad-blocker for this site), check your connection, then press Retry.');
        }, TURNSTILE_PASSIVE_TIMEOUT_MS);
        callbacks = { onToken, showInteractive, hideInteractive, fail, cancel, onWidgetError };
        state.activeCallbacks = callbacks;

        try {
            if (!state.rendered || state.widgetId == null) {
                state.mount.replaceChildren();
                const widgetId = renderWidget();
                if (widgetId == null) {
                    fail('Security check unavailable. Please try again.');
                    return;
                }
                state.widgetId = widgetId;
                state.rendered = true;
                state.needsReset = false;
                api.execute(widgetId);
            } else {
                if (state.needsReset) {
                    api.reset(state.widgetId);
                    state.needsReset = false;
                }
                api.execute(state.widgetId);
            }
        } catch {
            try {
                if (state.widgetId != null) api.remove?.(state.widgetId);
            } catch { /* Ignore broken widget cleanup. */ }
            state.mount.replaceChildren();
            try {
                const retryId = renderWidget();
                if (retryId == null) {
                    fail('Security check unavailable. Please try again.');
                    return;
                }
                state.widgetId = retryId;
                state.rendered = true;
                state.needsReset = false;
                api.execute(retryId);
            } catch {
                fail('Security check unavailable. Please try again.');
            }
        }
    });
}

async function requestSingleShotToken(api, siteKey, action, signal) {
    const dialog = document.createElement('dialog');
    dialog.id = 'securityCheckDialog';
    dialog.setAttribute('aria-labelledby', 'securityCheckTitle');
    dialog.innerHTML = '<h2 id="securityCheckTitle">Security check</h2>' +
        '<p role="status">Complete the check to continue.</p><div class="security-widget"></div>' +
        '<button type="button" class="btn btn-outline">Cancel</button>';
    const mount = dialog.querySelector('.security-widget');
    const previousFocus = document.activeElement;
    document.body.appendChild(dialog);
    let widgetId;
    let timer;
    let cancel;
    try {
        dialog.showModal();
        return await new Promise((resolve, reject) => {
            const fail = () => {
                reject(new Error('Security check failed or expired. Please try again.'));
                return true;
            };
            cancel = () => reject(new Error('Security check cancelled.'));
            signal?.addEventListener('abort', cancel, { once: true });
            dialog.addEventListener('cancel', cancel, { once: true });
            dialog.addEventListener('keydown', event => event.stopPropagation());
            dialog.querySelector('button').addEventListener('click', cancel, { once: true });
            if (signal?.aborted) return cancel();
            timer = setTimeout(fail, 120000);
            if (!dialog.open) return fail();
            widgetId = api.render(mount, {
                sitekey: siteKey,
                action,
                size: mount.clientWidth < 300 ? 'compact' : 'normal',
                theme: 'auto',
                retry: 'auto',
                'refresh-expired': 'auto',
                'response-field': false,
                callback: token => typeof token === 'string' && token.trim() && token.length <= 2048 ? resolve(token) : fail(),
                'error-callback': fail,
                'expired-callback': fail,
                'timeout-callback': fail,
                'unsupported-callback': fail
            });
        });
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        if (widgetId != null) {
            try { window.turnstile?.remove(widgetId); } catch { /* The dialog may already be closing. */ }
        }
        if (dialog.open) dialog.close();
        dialog.remove();
        if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus({ preventScroll: true });
    }
}

export async function prewarmChatTurnstile() {
    const config = window.JEVEXA_SUPABASE_CONFIG;
    if (config?.turnstileEnabled !== true || !config.turnstileSiteKey) return;
    if (turnstilePending || prewarmInFlight || document.getElementById('securityCheckDialog')) return;
    if (prewarmToken && prewarmTokenSiteKey === config.turnstileSiteKey && Date.now() < prewarmTokenExpiresAt) return;

    const epoch = turnstileEpoch;
    const flight = (async () => {
        try {
            const api = await loadTurnstile();
            if (epoch !== turnstileEpoch) return;
            if (typeof api.reset !== 'function' || typeof api.execute !== 'function') return;
            if (turnstilePending || document.getElementById('securityCheckDialog')) return;
            if (prewarmToken && prewarmTokenSiteKey === config.turnstileSiteKey && Date.now() < prewarmTokenExpiresAt) return;
            turnstilePending = true;
            try {
                const token = await requestPersistentChatToken(api, config.turnstileSiteKey, undefined, { silentPrewarm: true });
                if (epoch !== turnstileEpoch) return;
                if (typeof token === 'string' && token.trim() && token.length <= 2048) {
                    prewarmToken = token;
                    prewarmTokenSiteKey = config.turnstileSiteKey;
                    prewarmTokenExpiresAt = Date.now() + TURNSTILE_PREWARM_TTL_MS;
                }
            } finally {
                turnstilePending = false;
            }
        } catch {
            // Silent background prewarm; a real 403/turnstile_failed triggers a single silent retry.
        } finally {
            if (prewarmInFlight === flight) prewarmInFlight = null;
        }
    })();
    prewarmInFlight = flight;
    return prewarmInFlight;
}

/** @type {Window['JEVEXA_REQUEST_TURNSTILE']} */
export async function requestTurnstileToken(action, signal) {
    if (signal?.aborted) throw new Error('Security check cancelled.');
    const config = window.JEVEXA_SUPABASE_CONFIG;
    const enabled = (action === 'chat' || action === 'content') ? config?.turnstileEnabled : config?.turnstileAuthEnabled;
    if (enabled !== true) return undefined;
    if (!config.turnstileSiteKey || document.getElementById('securityCheckDialog')) {
        throw new Error('Security check unavailable. Please try again.');
    }
    if (action === 'chat' || action === 'content') {
        const cached = consumeCachedTurnstileToken();
        if (cached) return cached;
        if (prewarmInFlight) {
            try { await prewarmInFlight; } catch { /* fall through */ }
            if (signal?.aborted) throw new Error('Security check cancelled.');
            const afterPrewarm = consumeCachedTurnstileToken();
            if (afterPrewarm) return afterPrewarm;
        }
    }
    if (turnstilePending) {
        throw new Error('Security check unavailable. Please try again.');
    }
    turnstilePending = true;
    try {
        const api = await loadTurnstile({ force: true });
        if (signal?.aborted) throw new Error('Security check cancelled.');
        const usePersistentChat = (action === 'chat' || action === 'content')
            && typeof api.reset === 'function'
            && typeof api.execute === 'function';
        if (usePersistentChat) {
            return await requestPersistentChatToken(api, config.turnstileSiteKey, signal, { action });
        }
        return await requestSingleShotToken(api, config.turnstileSiteKey, action, signal);
    } finally {
        turnstilePending = false;
    }
}
