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
// Loop2 blocker A: the server binds each token to the exact widget
// action ('chat' vs 'content' vs 'auth', mismatch = 403
// invalid-context), so the cached prewarm token's action is tracked
// and only ever consumed by a request for that same action.
let prewarmTokenAction = null;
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
// r150 blank-widget recovery: api.render() can return a widget id while
// the iframe never paints (live guest check: dialog + instruction +
// Cancel, empty widget area for the full visible timeout). A visible
// check that has not painted an iframe within this grace is destroyed
// and freshly re-created (bounded by the escalation cap); if it still
// cannot paint, the render-stage error routes into the fresh-script
// recovery cycle — never a blank dialog sitting until timeout.
const TURNSTILE_BLANK_WIDGET_MS = 5000;
function turnstileWidgetPainted(mount) {
    try {
        if (!mount) return false;
        // A painted managed widget always contains its iframe; an empty
        // container div without one is exactly the blank-dialog failure.
        const frame = mount.querySelector && mount.querySelector('iframe');
        if (!frame) return false;
        const rect = frame.getBoundingClientRect ? frame.getBoundingClientRect() : null;
        return !rect || (rect.width >= 100 && rect.height >= 40);
    } catch { return false; }
}
// r119: absolute deadline for one explicit request. Phase timers used to
// reset each other uncapped (before-interactive replaced the 60s visible
// watchdog with 120s; expired/timeout auto-refresh could loop), so a
// flagged browser could sit in Verifying/Generating for many minutes.
// Every phase is now bounded by this deadline; expiry reaches the
// honest terminal copy + Retry/sign-in. Token still required.
const TURNSTILE_EXPLICIT_DEADLINE_MS = 90000;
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
    blankWidgetMs: TURNSTILE_BLANK_WIDGET_MS,
    loadAttempts: 3,
    loadFailureCooldownMs: TURNSTILE_LOAD_FAILURE_COOLDOWN_MS
});
// Turnstile tokens are single-use and short-lived (~5 min server-side);
// cache a prewarmed token for at most 60s so a stale token is never sent.
const TURNSTILE_PREWARM_TTL_MS = 60000;
// r132: inside the last 10s of TTL a prewarm acquires a FRESH token and
// replaces the cached one (old token discarded unused, never reused),
// so the credits.js TTL-10s refresh timer actually renews the cache.
const TURNSTILE_PREWARM_REFRESH_WINDOW_MS = 10000;
function prewarmTokenFreshEnough(siteKey, action = 'chat') {
    return Boolean(prewarmToken && prewarmTokenSiteKey === siteKey
        && prewarmTokenAction === action
        && Date.now() < prewarmTokenExpiresAt - TURNSTILE_PREWARM_REFRESH_WINDOW_MS);
}
// r132 (QA-M03): widget follows the app theme at render time
// (appearance only; verification behaviour unchanged).
function appWidgetTheme() {
    try {
        const attr = document.documentElement.getAttribute('data-jevexa-theme');
        if (attr === 'light' || attr === 'dark') return attr;
        const chatTheme = document.getElementById('chatbotWindow')?.getAttribute('data-chat-theme');
        if (chatTheme === 'light' || chatTheme === 'dark') return chatTheme;
        const saved = localStorage.getItem('jevexaTheme');
        if (saved === 'light' || saved === 'dark') return saved;
    } catch { /* fall through to auto */ }
    return 'auto';
}

function clearPrewarmToken() {
    prewarmToken = null;
    prewarmTokenSiteKey = null;
    prewarmTokenAction = null;
    prewarmTokenExpiresAt = 0;
}

/** @returns {string|undefined} */
export function consumeCachedTurnstileToken(action = 'chat') {
    const config = window.JEVEXA_SUPABASE_CONFIG;
    if (config?.turnstileEnabled !== true || !config.turnstileSiteKey) return undefined;
    if (!prewarmToken || prewarmTokenSiteKey !== config.turnstileSiteKey) return undefined;
    // Exact-action binding: a token prewarmed for another surface must
    // never be handed to this one (server 403 invalid-context). Leave
    // it cached — its own surface can still consume it.
    if (prewarmTokenAction !== action) return undefined;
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

// Round 4 diagnostics: stage + code only (never a token/site key), so a
// script-load block, a widget render failure, and a token timeout are
// distinguishable in the console and in support reports.
export function logTurnstileDiagnostic(stage, code) {
    try {
        console.warn('[turnstile]', String(stage).slice(0, 32), String(code ?? 'unknown').slice(0, 64));
    } catch { /* logging must never break the check */ }
}

// NEW-01 (r160): the single-shot auth/checkout dialog must never reuse
// guest copy ("Sign in free to continue" / "press Retry" — auth has no
// Retry button and the user is already signing in). Callers thread a
// context ('login' | 'signup' | 'forgot' | 'checkout'); the default is
// derived from the action so existing guest callers are unchanged
// (chat/content = guest copy exactly as before). Every string below is
// an i18n dictionary key in all 7 locales.
const TURNSTILE_CONTEXT_COPY = Object.freeze({
    guest: Object.freeze({
        initial: 'Complete the check to continue.',
        reloading: 'The security check hit a problem and is reloading. Your request is kept. Sign in free to continue if it keeps failing.',
        terminal: 'Security check failed or expired. Please try again.',
        loadFailed: 'Security check could not load. Allow challenges.cloudflare.com (disable ad-blocker for this site), check your connection, then press Retry.'
    }),
    login: Object.freeze({
        initial: 'Complete the security check below to log in. Your details are kept.',
        reloading: 'The security check hit a problem and is reloading. Your details are kept — please wait, or cancel and press Login again.',
        terminal: 'Security check failed or expired. Your details are kept — press Login again to retry.',
        loadFailed: 'Security check could not load. Allow challenges.cloudflare.com (disable ad-blocker for this site), check your connection, then press Login again.'
    }),
    signup: Object.freeze({
        initial: 'Complete the security check below to create your account. Your details are kept.',
        reloading: 'The security check hit a problem and is reloading. Your details are kept — please wait, or cancel and press Create Account again.',
        terminal: 'Security check failed or expired. Your details are kept — press Create Account again to retry.',
        loadFailed: 'Security check could not load. Allow challenges.cloudflare.com (disable ad-blocker for this site), check your connection, then press Create Account again.'
    }),
    forgot: Object.freeze({
        initial: 'Complete the security check below to send your reset link. Your details are kept.',
        reloading: 'The security check hit a problem and is reloading. Your details are kept — please wait, or cancel and press Send Reset Link again.',
        terminal: 'Security check failed or expired. Your details are kept — press Send Reset Link again to retry.',
        loadFailed: 'Security check could not load. Allow challenges.cloudflare.com (disable ad-blocker for this site), check your connection, then press Send Reset Link again.'
    }),
    checkout: Object.freeze({
        initial: 'Complete the security check below to continue to checkout. Your details are kept.',
        reloading: 'The security check hit a problem and is reloading. Your details are kept — please wait, or cancel and continue to checkout again.',
        terminal: 'Security check failed or expired. Your details are kept — continue to checkout again to retry.',
        loadFailed: 'Security check could not load. Allow challenges.cloudflare.com (disable ad-blocker for this site), check your connection, then continue to checkout again.'
    }),
    auth: Object.freeze({
        initial: 'Complete the security check below to continue. Your details are kept.',
        reloading: 'The security check hit a problem and is reloading. Your details are kept — please wait, or cancel and try again.',
        terminal: 'Security check failed or expired. Your details are kept — please try again.',
        loadFailed: 'Security check could not load. Allow challenges.cloudflare.com (disable ad-blocker for this site), check your connection, then try again.'
    })
});
function resolveTurnstileContext(action, context) {
    if (typeof context === 'string'
        && Object.prototype.hasOwnProperty.call(TURNSTILE_CONTEXT_COPY, context)) {
        return context;
    }
    return (action === 'chat' || action === 'content') ? 'guest' : 'auth';
}
// Cancellation is a first-class outcome, not an error: every cancel
// path (dialog Cancel/Escape, abort signal, recovery dialog) rejects
// with this code so callers can show neutral inline info, never a red
// error toast. The message stays the long-standing dictionary string.
function turnstileCancelledError() {
    const err = new Error('Security check cancelled.');
    err.code = 'turnstile_cancelled';
    return err;
}

export function turnstileLoadError(stage = 'script-load', context) {
    // No context = the long-standing guest wording (press Retry);
    // auth/checkout callers pass their context for resubmit wording.
    const copy = TURNSTILE_CONTEXT_COPY[context === undefined
        ? 'guest' : resolveTurnstileContext('auth', context)];
    const err = new Error(copy.loadFailed);
    err.code = stage === 'module-load' ? 'turnstile_module_load' : 'turnstile_script_load';
    err.turnstileStage = stage;
    return err;
}

let turnstileScriptAttempt = 0;
function loadTurnstileOnce({ reload = false } = {}) {
    return new Promise((resolve, reject) => {
        if (!reload && window.turnstile?.render) return resolve(window.turnstile);
        turnstileScriptAttempt += 1;
        const attempt = turnstileScriptAttempt;
        const script = document.createElement('script');
        let settled = false;
        const timer = setTimeout(() => fail('script-timeout'), TURNSTILE_SCRIPT_TIMEOUT_MS);
        function fail(reason) {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            script.remove();
            logTurnstileDiagnostic('script-load', `${reason} attempt=${attempt}`);
            reject(turnstileLoadError('script-load'));
        }
        // Distinct retry URL per attempt: a blocked/failed script fetch
        // must never be replayed from cache on the next attempt.
        script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
            + (attempt > 1 ? `&retry=${attempt}` : '');
        script.async = true;
        script.onerror = () => fail('script-error');
        script.onload = () => {
            if (!window.turnstile?.render) return fail('render-missing');
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(window.turnstile);
        };
        document.head.appendChild(script);
    });
}

function loadTurnstile({ force = false, reload = false } = {}) {
    if (!reload && window.turnstile?.render) {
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
    if (reload) {
        // Force a genuinely fresh script injection: a previously
        // resolved loader promise must not make reload a no-op.
        turnstileLoader = null;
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
                    const api = await loadTurnstileOnce({ reload });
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
        // Action baked into the currently rendered widget (api.render
        // fixes it; reset/execute cannot change it).
        renderedAction: null,
        needsReset: false,
        previousFocus: null,
        activeCallbacks: null,
        renderGeneration: 0
    };
    return persistentChatState;
}

async function requestPersistentChatToken(api, siteKey, signal, { silentPrewarm = false, action = 'chat', startVisible = false } = {}) {
    if (persistentChatState && persistentChatState.siteKey && persistentChatState.siteKey !== siteKey) {
        resetChatTurnstile({ remove: true });
    }
    const state = ensurePersistentChatDialog();
    state.siteKey = siteKey;
    // Recovery (startVisible) already captured the composer's focus
    // before opening the dialog; overwriting it here would capture the
    // dialog itself and lose focus restore.
    if (!silentPrewarm && !startVisible) state.previousFocus = document.activeElement;
    let interactiveShown = false;
    let visibleEscalated = false;
    let escalationCount = 0;
    let visibleRecoveryCount = 0;
    let visibleRefreshCount = 0;
    let timer;
    let blankTimer = null;
    let deadlineTimer = null;
    // r150: if the dialog is visible but the widget never paints an
    // iframe, destroy + freshly re-create it (escalateToVisible removes
    // the old widget first); exhausted recreations fail as a render
    // error so the caller runs the fresh-script recovery cycle.
    const scheduleBlankWatchdog = () => {
        if (silentPrewarm) return;
        clearTimeout(blankTimer);
        const generation = state.renderGeneration;
        blankTimer = setTimeout(() => {
            if (!state.activeCallbacks || generation !== state.renderGeneration) return;
            if (turnstileWidgetPainted(state.mount)) return;
            logTurnstileDiagnostic('render', 'blank-widget-recreate');
            if (state.instruction) {
                state.instruction.textContent = 'The security check hit a problem and is reloading. Your request is kept. Sign in free to continue if it keeps failing.';
            }
            if (state.activeCallbacks.escalateToVisible?.()) return;
            state.activeCallbacks.fail('Security check could not load. Allow challenges.cloudflare.com (disable ad-blocker for this site), check your connection, then press Retry.', 'blank-widget', 'render');
        }, TURNSTILE_BLANK_WIDGET_MS);
    };
    const deadlineAt = silentPrewarm ? 0 : Date.now() + TURNSTILE_EXPLICIT_DEADLINE_MS;
    const boundedMs = (ms) => silentPrewarm ? ms : Math.max(250, Math.min(ms, deadlineAt - Date.now()));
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
        timer = setTimeout(() => state.activeCallbacks?.fail(FINAL_TIMEOUT_MESSAGE), boundedMs(TURNSTILE_INTERACTIVE_TIMEOUT_MS));
        state.dialog.classList.remove('is-turnstile-stealth');
        state.dialog.removeAttribute('aria-hidden');
        if (!state.dialog.open) {
            state.dialog.showModal();
        }
        scheduleBlankWatchdog();
    };

    const hideInteractive = () => {
        hideDialogSafely(state.dialog, interactiveShown ? state.previousFocus : null);
        interactiveShown = false;
    };

    const renderWidget = (visible = false) => {
        state.renderedAction = action;
        const generation = ++state.renderGeneration;
        const live = () => generation === state.renderGeneration && state.activeCallbacks;
        return api.render(state.mount, {
        sitekey: siteKey,
        action,
        // Invisible fast path defers to execute(); the visible escalation
        // renders a managed widget immediately (appearance 'always') so
        // the user sees a real, completable check — never a stealth box.
        execution: visible ? 'render' : 'execute',
        appearance: visible ? 'always' : 'interaction-only',
        size: visible && typeof window !== 'undefined' && window.innerWidth < 380 ? 'compact' : 'normal',
        theme: appWidgetTheme(),
        retry: 'auto',
        'refresh-expired': 'auto',
        'refresh-timeout': 'auto',
        'response-field': false,
        callback: token => { if (live()) state.activeCallbacks.onToken(token); },
        'before-interactive-callback': () => { if (live()) state.activeCallbacks.showInteractive(); },
        'after-interactive-callback': () => {
            if (!live()) return;
            if (!visibleEscalated) state.activeCallbacks?.hideInteractive();
            clearTimeout(timer);
            timer = setTimeout(() => {
                // Interaction finished but no token arrived: an explicit
                // send escalates to the visible widget before any
                // terminal error (round 4: every failure mode escalates).
                // Render failure there routes to recovery, not terminal.
                if (!silentPrewarm && !visibleEscalated) {
                    if (state.activeCallbacks?.escalateToVisible?.()) return;
                    state.activeCallbacks?.fail('Security check could not load. Allow challenges.cloudflare.com (disable ad-blocker for this site), check your connection, then press Retry.', 'visible-render-failed', 'render');
                    return;
                }
                if (!silentPrewarm && visibleEscalated && state.activeCallbacks?.escalateToVisible?.()) return;
                state.activeCallbacks?.fail(FINAL_TIMEOUT_MESSAGE, 'token-timeout', 'token');
            }, boundedMs(visibleEscalated ? 20000 : 5000));
        },
        // Turnstile passes a diagnostic error code (e.g. 600010); keep it
        // (code only, never a token) so a flagged automated browser is
        // distinguishable from a site misconfiguration in console logs.
        'error-callback': code => { if (live()) state.activeCallbacks.onWidgetError?.(code); },
        'expired-callback': () => { if (live()) state.activeCallbacks.onWidgetError?.('expired'); },
        'timeout-callback': () => { if (live()) state.activeCallbacks.onWidgetError?.('timeout'); },
        'unsupported-callback': () => { if (live()) state.activeCallbacks.onWidgetError?.('unsupported'); }
        });
    };

    return await new Promise((resolve, reject) => {
        let settled = false;
        let callbacks = null;

        const settle = (fn, value) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            clearTimeout(blankTimer);
            if (deadlineTimer !== null) { clearTimeout(deadlineTimer); deadlineTimer = null; }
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
                state.renderedAction = null;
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

        const fail = (message = 'Security check failed or expired. Please try again.', widgetCode, stage = 'widget') => {
            clearPrewarmToken();
            state.needsReset = true;
            resetWidgetQuietly();
            const err = new Error(message);
            err.code = stage === 'render' ? 'turnstile_render_error'
                : stage === 'token' ? 'turnstile_token_timeout'
                : 'turnstile_widget_error';
            err.turnstileStage = stage;
            if (widgetCode != null) err.turnstileErrorCode = String(widgetCode).slice(0, 32);
            logTurnstileDiagnostic(stage, widgetCode ?? err.code);
            settle(reject, err);
            return true;
        };

        const cancel = () => {
            state.needsReset = true;
            resetWidgetQuietly();
            settle(reject, turnstileCancelledError());
        };

        const onToken = token => {
            if (typeof token === 'string' && token.trim() && token.length <= 2048) {
                state.needsReset = true;
                settle(resolve, token);
                return;
            }
            logTurnstileDiagnostic('token', 'invalid-token-callback');
            if (!silentPrewarm && !visibleEscalated) {
                if (escalateToVisible()) return;
                fail('Security check could not load. Allow challenges.cloudflare.com (disable ad-blocker for this site), check your connection, then press Retry.', 'visible-render-failed', 'render');
                return;
            }
            fail('Security check failed or expired. Please try again.', 'invalid-token', 'token');
        };

        // Escalate an explicit send/generate to a VISIBLE managed widget:
        // remove the invisible widget (exactly one widget ever exists),
        // open the dialog first so the check renders in plain sight, then
        // render appearance:'always' and wait generously for completion.
        // Returns false only if the visible widget cannot render at all
        // (e.g. challenges.cloudflare.com network-blocked) — the caller
        // then surfaces the honest could-not-load error + sign-in path.
        const escalateToVisible = () => {
            if (silentPrewarm || settled || escalationCount >= 3) return false;
            escalationCount += 1;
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
            state.renderedAction = null;
            state.mount.replaceChildren();
            try {
                const visibleId = renderWidget(true);
                if (visibleId == null) {
                    logTurnstileDiagnostic('render', 'visible-render-null');
                    return false;
                }
                state.widgetId = visibleId;
                state.rendered = true;
                state.needsReset = false;
            } catch {
                logTurnstileDiagnostic('render', 'visible-render-threw');
                return false;
            }
            timer = setTimeout(() => fail(FINAL_TIMEOUT_MESSAGE, 'visible-timeout', 'token'), boundedMs(TURNSTILE_VISIBLE_TIMEOUT_MS));
            scheduleBlankWatchdog();
            return true;
        };

        const onWidgetError = (widgetCode) => {
            // r150: any widget error/expiry/timeout invalidates a cached
            // prewarm token too — a stale token is never sent or reused.
            clearPrewarmToken();
            // Diagnostic only: error code, never a token/site key.
            logTurnstileDiagnostic('widget-error', `${String(widgetCode ?? 'unknown').slice(0, 32)} ${silentPrewarm ? '(prewarm)' : '(explicit)'}`);
            if (silentPrewarm || settled) {
                return fail('Security check failed or expired. Please try again.', widgetCode);
            }
            if (visibleEscalated && (widgetCode === 'expired' || widgetCode === 'timeout')) {
                // r119: count auto-refresh cycles instead of ignoring
                // them — the absolute deadline bounds the wait, and two
                // refreshes without a token terminal-fail honestly.
                visibleRefreshCount += 1;
                if (visibleRefreshCount <= 2) return true;
                return fail('Security check could not verify this browser in time, so press Retry or sign in free to continue — your message was not sent and no guest try was used.', widgetCode, 'token');
            }
            // First failure on an explicit send: present the visible
            // completable check instead of retrying invisibly. If the
            // visible widget cannot even render, surface a render-stage
            // error so the caller routes into the visible recovery
            // cycle (loading dialog + fresh script) instead of a
            // same-tick dialog flash + terminal error.
            if (!visibleEscalated) {
                if (escalateToVisible()) return true;
                return fail('Security check could not load. Allow challenges.cloudflare.com (disable ad-blocker for this site), check your connection, then press Retry. Sign in free to continue without the guest check.', 'visible-render-failed', 'render');
            }
            // r118 recovery: a visible-widget error used to terminal-fail
            // and Retry re-executed the same poisoned widget. Remove and
            // freshly re-render in-dialog (bounded), keeping the request
            // and draft; token is still required and server-verified.
            if (visibleRecoveryCount < 2) {
                visibleRecoveryCount += 1;
                if (state.instruction) {
                    state.instruction.textContent = 'The security check hit a problem and is reloading. Your request is kept. Sign in free to continue if it keeps failing.';
                }
                if (escalateToVisible()) return true;
            }
            return fail('Security check could not verify this browser. Sign in free to continue, or try another browser or network. Your message was not sent and no guest try was used.', widgetCode);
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
                : 'Security check could not load. Allow challenges.cloudflare.com (disable ad-blocker for this site), check your connection, then press Retry.',
                silentPrewarm ? 'passive-timeout' : 'visible-render-failed',
                silentPrewarm ? 'token' : 'render');
        }, boundedMs(TURNSTILE_PASSIVE_TIMEOUT_MS));
        callbacks = { onToken, showInteractive, hideInteractive, fail, cancel, onWidgetError, escalateToVisible };
        state.activeCallbacks = callbacks;
        if (!silentPrewarm) {
            deadlineTimer = setTimeout(() => {
                fail('Security check could not verify this browser in time, so press Retry or sign in free to continue — your message was not sent and no guest try was used.', 'explicit-deadline', 'token');
            }, TURNSTILE_EXPLICIT_DEADLINE_MS);
        }

        if (startVisible) {
            // Round 4 recovery: the dialog is already visible with a
            // loading instruction; render the managed widget in it now.
            clearTimeout(timer);
            if (!escalateToVisible()) {
                fail('Security check could not load. Allow challenges.cloudflare.com (disable ad-blocker for this site), check your connection, then press Retry.', 'visible-render-failed', 'render');
            }
            return;
        }

        try {
            if (!state.rendered || state.widgetId == null || state.renderedAction !== action) {
                // Cross-action reuse would mint a token for the OLD
                // action (reset/execute cannot change the action baked
                // in at render) and loop on server 403 invalid-context.
                // Remove the widget and render fresh for this action.
                if (state.widgetId != null) {
                    try { api.remove?.(state.widgetId); } catch { /* Ignore broken widget cleanup. */ }
                }
                state.widgetId = null;
                state.rendered = false;
                state.renderedAction = null;
                state.needsReset = false;
                state.mount.replaceChildren();
                const widgetId = renderWidget();
                if (widgetId == null) {
                    logTurnstileDiagnostic('render', 'invisible-render-null');
                    if (!silentPrewarm && escalateToVisible()) return;
                    fail('Security check unavailable. Please try again.', 'render-null', 'render');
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
            state.widgetId = null;
            state.rendered = false;
            state.renderedAction = null;
            state.mount.replaceChildren();
            try {
                const retryId = renderWidget();
                if (retryId == null) {
                    logTurnstileDiagnostic('render', 'invisible-retry-render-null');
                    if (!silentPrewarm && escalateToVisible()) return;
                    fail('Security check unavailable. Please try again.', 'render-null', 'render');
                    return;
                }
                state.widgetId = retryId;
                state.rendered = true;
                state.needsReset = false;
                api.execute(retryId);
            } catch {
                logTurnstileDiagnostic('render', 'invisible-render-threw');
                if (!silentPrewarm && escalateToVisible()) return;
                fail('Security check unavailable. Please try again.', 'render-threw', 'render');
            }
        }
    });
}

async function requestSingleShotToken(api, siteKey, action, signal, context) {
    const copy = TURNSTILE_CONTEXT_COPY[resolveTurnstileContext(action, context)];
    const dialog = document.createElement('dialog');
    dialog.id = 'securityCheckDialog';
    dialog.setAttribute('aria-labelledby', 'securityCheckTitle');
    dialog.innerHTML = '<h2 id="securityCheckTitle">Security check</h2>' +
        '<p role="status">Complete the check to continue.</p><div class="security-widget"></div>' +
        '<button type="button" class="btn btn-outline">Cancel</button>';
    const mount = dialog.querySelector('.security-widget');
    const status = dialog.querySelector('p[role="status"]');
    if (status) status.textContent = copy.initial;
    const previousFocus = document.activeElement;
    document.body.appendChild(dialog);
    let widgetId;
    let timer;
    let blankTimer;
    let cancel;
    try {
        dialog.showModal();
        return await new Promise((resolve, reject) => {
            let settled = false;
            // NEW-01: one bounded in-dialog recreation budget (2) shared
            // by blank-widget, widget error/expired/timeout and invalid
            // token, all inside the 120s overall bound below. The old
            // flow terminal-failed on the first widget error/expired,
            // defeating refresh-expired auto and dead-ending auth.
            let recreations = 0;
            let renderGeneration = 0;
            const fail = (code) => {
                if (settled) return true;
                settled = true;
                clearPrewarmToken();
                logTurnstileDiagnostic('widget-error', String(code ?? 'single-shot').slice(0, 32));
                const err = new Error(copy.terminal);
                err.code = 'turnstile_widget_error';
                err.turnstileStage = 'widget';
                if (code != null) err.turnstileErrorCode = String(code).slice(0, 32);
                reject(err);
                return true;
            };
            const succeed = (token) => {
                if (settled) return;
                settled = true;
                resolve(token);
            };
            cancel = () => { if (!settled) { settled = true; reject(turnstileCancelledError()); } };
            signal?.addEventListener('abort', cancel, { once: true });
            dialog.addEventListener('cancel', cancel, { once: true });
            dialog.addEventListener('keydown', event => event.stopPropagation());
            dialog.querySelector('button').addEventListener('click', cancel, { once: true });
            if (signal?.aborted) return cancel();
            // 120s overall bound for the whole dialog, recreations
            // included — expiry is terminal, never another recreation.
            timer = setTimeout(() => fail('single-shot-timeout'), 120000);
            if (!dialog.open) return fail('dialog-not-open');
            const renderOnce = () => {
                const generation = ++renderGeneration;
                const live = () => generation === renderGeneration && !settled;
                widgetId = api.render(mount, {
                    sitekey: siteKey,
                    action,
                    size: mount.clientWidth < 300 ? 'compact' : 'normal',
                    theme: appWidgetTheme(),
                    retry: 'auto',
                    'refresh-expired': 'auto',
                    'refresh-timeout': 'auto',
                    'response-field': false,
                    callback: token => {
                        if (!live()) return;
                        if (typeof token === 'string' && token.trim() && token.length <= 2048) {
                            succeed(token);
                        } else {
                            logTurnstileDiagnostic('token', 'invalid-token-callback');
                            recreate('invalid-token');
                        }
                    },
                    'error-callback': code => { if (live()) recreate(code ?? 'widget-error'); },
                    'expired-callback': () => { if (live()) recreate('expired'); },
                    'timeout-callback': () => { if (live()) recreate('timeout'); },
                    // Unsupported browser: recreating cannot help.
                    'unsupported-callback': () => { if (live()) fail('unsupported'); }
                });
                if (widgetId == null) throw new Error('render-null');
                // r150 blank-widget recovery: destroy + freshly re-create
                // if no iframe paints; bounded by the same budget, then
                // honest terminal failure — never a blank dialog sitting
                // until the 120s timer.
                clearTimeout(blankTimer);
                blankTimer = setTimeout(() => {
                    if (!live() || turnstileWidgetPainted(mount)) return;
                    logTurnstileDiagnostic('render', 'blank-widget-recreate');
                    recreate('blank-widget');
                }, TURNSTILE_BLANK_WIDGET_MS);
            };
            const recreate = (code) => {
                if (settled) return true;
                clearPrewarmToken();
                logTurnstileDiagnostic('widget-error', String(code ?? 'single-shot').slice(0, 32));
                if (recreations >= 2) return fail(code);
                recreations += 1;
                if (status) status.textContent = copy.reloading;
                try { if (widgetId != null) api.remove?.(widgetId); } catch { /* Ignore broken widget cleanup. */ }
                widgetId = null;
                mount.replaceChildren();
                try { renderOnce(); } catch { return recreate('render-threw'); }
                return true;
            };
            try { renderOnce(); } catch { recreate('render-threw'); }
        });
    } finally {
        clearTimeout(timer);
        clearTimeout(blankTimer);
        signal?.removeEventListener('abort', cancel);
        if (widgetId != null) {
            try { window.turnstile?.remove(widgetId); } catch { /* The dialog may already be closing. */ }
        }
        if (dialog.open) dialog.close();
        dialog.remove();
        if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus({ preventScroll: true });
    }
}

export async function prewarmChatTurnstile(action = 'chat') {
    // Only the guest surfaces prewarm; auth stays single-shot explicit.
    if (action !== 'chat' && action !== 'content') return;
    const config = window.JEVEXA_SUPABASE_CONFIG;
    if (config?.turnstileEnabled !== true || !config.turnstileSiteKey) return;
    if (turnstilePending || prewarmInFlight || document.getElementById('securityCheckDialog')) return;
    if (prewarmTokenFreshEnough(config.turnstileSiteKey, action)) return;

    const epoch = turnstileEpoch;
    const flight = (async () => {
        try {
            const api = await loadTurnstile();
            if (epoch !== turnstileEpoch) return;
            if (typeof api.reset !== 'function' || typeof api.execute !== 'function') return;
            if (turnstilePending || document.getElementById('securityCheckDialog')) return;
            if (prewarmTokenFreshEnough(config.turnstileSiteKey, action)) return;
            turnstilePending = true;
            try {
                const token = await requestPersistentChatToken(api, config.turnstileSiteKey, undefined, { silentPrewarm: true, action });
                if (epoch !== turnstileEpoch) return;
                if (typeof token === 'string' && token.trim() && token.length <= 2048) {
                    prewarmToken = token;
                    prewarmTokenSiteKey = config.turnstileSiteKey;
                    prewarmTokenAction = action;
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

// Round 4: EVERY explicit guest failure mode escalates to the visible
// dialog FIRST — including script-load failure, which previously threw
// before any dialog existed (live: terminal could-not-load within 30s,
// dialog never appeared). The dialog opens with a loading instruction,
// fresh script attempts run inside it (distinct retry URLs, backoff),
// then the visible managed widget renders with a 60s completion wait.
// Only after those attempts are exhausted does the honest terminal
// error surface. If challenges.cloudflare.com is network-blocked in
// that browser, the dialog + attempts prove it.
async function requestVisibleRecoveryToken(action, signal, siteKey) {
    const state = ensurePersistentChatDialog();
    state.siteKey = siteKey;
    state.previousFocus = document.activeElement;
    const showLoadingDialog = () => {
        if (state.instruction) {
            state.instruction.textContent = 'The security check is loading. Please wait — your request is kept.';
        }
        if (state.widgetId != null) {
            try { window.turnstile?.remove?.(state.widgetId); } catch { /* Ignore stale widget cleanup. */ }
        }
        state.widgetId = null;
        state.rendered = false;
        state.renderedAction = null;
        state.needsReset = false;
        state.mount.replaceChildren();
        const loading = document.createElement('p');
        loading.className = 'security-loading';
        loading.setAttribute('role', 'status');
        loading.textContent = 'Loading security check…';
        state.mount.appendChild(loading);
        state.dialog.classList.remove('is-turnstile-stealth');
        state.dialog.removeAttribute('aria-hidden');
        if (state.dialog.isConnected && !state.dialog.open) {
            try { state.dialog.showModal(); } catch { /* Already open as non-modal. */ }
        }
    };
    let rejectCancel;
    const cancelPromise = new Promise((_, reject) => { rejectCancel = reject; });
    const callbacks = {
        cancel: () => rejectCancel(turnstileCancelledError())
    };
    const onAbort = () => callbacks.cancel();
    signal?.addEventListener('abort', onAbort, { once: true });
    state.activeCallbacks = callbacks;
    showLoadingDialog();
    logTurnstileDiagnostic('visible-recovery', 'dialog-shown');
    try {
        for (let cycle = 0; cycle < 2; cycle++) {
            if (signal?.aborted) throw turnstileCancelledError();
            // Fresh load attempts inside the visible dialog. Cycle 2
            // reloads the script even if an api object exists (render
            // failure recovery), always with distinct retry URLs.
            const api = await Promise.race([
                loadTurnstile({ force: true, reload: cycle > 0 }),
                cancelPromise
            ]);
            if (signal?.aborted) throw turnstileCancelledError();
            // Hand the same open dialog to the persistent flow, which
            // renders the visible widget in it (startVisible).
            if (state.activeCallbacks === callbacks) state.activeCallbacks = null;
            try {
                return await requestPersistentChatToken(api, siteKey, signal, { action, startVisible: true });
            } catch (error) {
                if (error?.code === 'turnstile_render_error' && cycle === 0
                    && !signal?.aborted) {
                    logTurnstileDiagnostic('visible-recovery', 'render-retry-fresh-script');
                    state.activeCallbacks = callbacks;
                    showLoadingDialog();
                    continue;
                }
                throw error;
            }
        }
        throw turnstileLoadError('script-load');
    } catch (error) {
        logTurnstileDiagnostic('visible-recovery', error?.code || 'failed');
        throw error;
    } finally {
        signal?.removeEventListener('abort', onAbort);
        if (state.activeCallbacks === callbacks) state.activeCallbacks = null;
        hideDialogSafely(state.dialog, state.previousFocus);
    }
}

/**
 * QA-N06 contract (r150): routine sends must never show verifying text.
 * Callers prewarm silently (prewarmChatTurnstile / { explicit: false },
 * which only consumes a cached/prewarmed token and never opens a dialog
 * or escalates) and call with the default explicit behaviour only for a
 * real send/generate, where failure may escalate to the visible check.
 * The caller's draft/request is never touched here — on failure the
 * caller keeps it and shows error + Retry. Auth/checkout callers pass
 * { context: 'login' | 'signup' | 'forgot' | 'checkout' } so dialog
 * and failure copy names their resubmit action, never guest copy.
 * @type {Window['JEVEXA_REQUEST_TURNSTILE']}
 */
export async function requestTurnstileToken(action, signal, { explicit = true, context } = {}) {
    const resolvedContext = resolveTurnstileContext(action, context);
    if (signal?.aborted) throw turnstileCancelledError();
    const config = window.JEVEXA_SUPABASE_CONFIG;
    const enabled = (action === 'chat' || action === 'content') ? config?.turnstileEnabled : config?.turnstileAuthEnabled;
    if (enabled !== true) return undefined;
    if (!config.turnstileSiteKey || document.getElementById('securityCheckDialog')) {
        logTurnstileDiagnostic('config', !config.turnstileSiteKey ? 'sitekey-missing' : 'dialog-already-open');
        throw new Error('Security check unavailable. Please try again.');
    }
    if (action === 'chat' || action === 'content') {
        const cached = consumeCachedTurnstileToken(action);
        if (cached) return cached;
        if (prewarmInFlight) {
            try { await prewarmInFlight; } catch { /* fall through */ }
            if (signal?.aborted) throw turnstileCancelledError();
            const afterPrewarm = consumeCachedTurnstileToken(action);
            if (afterPrewarm) return afterPrewarm;
        }
        if (!explicit) {
            // Silent attempt only: kick a background prewarm for the next
            // send and report "no token yet" without any dialog/escalation.
            void prewarmChatTurnstile(action);
            return undefined;
        }
    }
    if (turnstilePending) {
        throw new Error('Security check unavailable. Please try again.');
    }
    turnstilePending = true;
    try {
        let api;
        try {
            // Abort-responsive even during the initial script load.
            api = signal
                ? await Promise.race([
                    loadTurnstile({ force: true }),
                    new Promise((_, reject) => signal.addEventListener('abort',
                        () => reject(turnstileCancelledError()), { once: true }))
                ])
                : await loadTurnstile({ force: true });
        } catch (loadError) {
            if (signal?.aborted) throw turnstileCancelledError();
            // Script-load failure on an explicit guest send/generate:
            // visible dialog first, fresh attempts inside it — never a
            // terminal error with no dialog (round 4 root cause).
            if (action === 'chat' || action === 'content') {
                return await requestVisibleRecoveryToken(action, signal, config.turnstileSiteKey);
            }
            // Auth/checkout have no Retry button: name the actual
            // resubmit action for this context instead.
            throw turnstileLoadError('script-load', resolvedContext);
        }
        if (signal?.aborted) throw turnstileCancelledError();
        const usePersistentChat = (action === 'chat' || action === 'content')
            && typeof api.reset === 'function'
            && typeof api.execute === 'function';
        if (usePersistentChat) {
            try {
                return await requestPersistentChatToken(api, config.turnstileSiteKey, signal, { action });
            } catch (error) {
                // Visible-render failure in the normal path: route into
                // the recovery cycle (painted loading dialog + fresh
                // script + visible widget) instead of terminal error
                // after a same-tick dialog flash.
                if (error?.code === 'turnstile_render_error' && !signal?.aborted) {
                    return await requestVisibleRecoveryToken(action, signal, config.turnstileSiteKey);
                }
                throw error;
            }
        }
        return await requestSingleShotToken(api, config.turnstileSiteKey, action, signal, resolvedContext);
    } finally {
        turnstilePending = false;
    }
}
