/// <reference path="./types/turnstile.d.ts" />
// Preload Turnstile on chat focus, then reuse one interaction-only widget for
// consecutive sends. Tokens are always acquired for the active request only.
let turnstileLoader;
let turnstilePending = false;
let persistentChatState = null;
let pageshowBound = false;

const TURNSTILE_SCRIPT_TIMEOUT_MS = 10000;
const TURNSTILE_PASSIVE_TIMEOUT_MS = 30000;
const TURNSTILE_INTERACTIVE_TIMEOUT_MS = 120000;

function loadTurnstile() {
    if (window.turnstile?.render) return Promise.resolve(window.turnstile);
    if (!turnstileLoader) {
        turnstileLoader = new Promise((resolve, reject) => {
            const script = document.createElement('script');
            const timer = setTimeout(fail, TURNSTILE_SCRIPT_TIMEOUT_MS);
            function fail() {
                clearTimeout(timer);
                script.remove();
                turnstileLoader = null;
                reject(new Error('Security check could not load. Allow challenges.cloudflare.com (disable ad-blocker for this site) and try again.'));
            }
            script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
            script.async = true;
            script.onerror = fail;
            script.onload = () => {
                if (!window.turnstile?.render) return fail();
                clearTimeout(timer);
                resolve(window.turnstile);
            };
            document.head.appendChild(script);
        });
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
    window.JEVEXA_IS_TURNSTILE_ACTIVE = isTurnstilePending;
    window.JEVEXA_RESET_TURNSTILE = resetChatTurnstile;
    window.JEVEXA_PREWARM_TURNSTILE = prewarmChatTurnstile;
    if (!pageshowBound) {
        pageshowBound = true;
        window.addEventListener('pageshow', event => {
            if (event.persisted) resetChatTurnstile({ remove: false });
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
        '<p role="status">Complete the check to continue.</p><div class="security-widget"></div>' +
        '<button type="button" class="btn btn-outline">Cancel</button>';
    const mount = dialog.querySelector('.security-widget');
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
        widgetId: null,
        siteKey: null,
        rendered: false,
        needsReset: false,
        previousFocus: null,
        activeCallbacks: null
    };
    return persistentChatState;
}

async function requestPersistentChatToken(api, siteKey, signal) {
    if (persistentChatState && persistentChatState.siteKey && persistentChatState.siteKey !== siteKey) {
        resetChatTurnstile({ remove: true });
    }
    const state = ensurePersistentChatDialog();
    state.siteKey = siteKey;
    state.previousFocus = document.activeElement;
    let interactiveShown = false;
    let timer;

    const showInteractive = () => {
        if (!state.dialog.isConnected) return;
        interactiveShown = true;
        clearTimeout(timer);
        timer = setTimeout(() => state.activeCallbacks?.fail('Security check timed out. Please try again.'), TURNSTILE_INTERACTIVE_TIMEOUT_MS);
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

    const renderWidget = () => api.render(state.mount, {
        sitekey: siteKey,
        action: 'chat',
        execution: 'execute',
        appearance: 'interaction-only',
        size: 'normal',
        theme: 'auto',
        retry: 'never',
        'refresh-expired': 'never',
        'refresh-timeout': 'never',
        'response-field': false,
        callback: token => state.activeCallbacks?.onToken(token),
        'before-interactive-callback': () => state.activeCallbacks?.showInteractive(),
        'after-interactive-callback': () => {
            state.activeCallbacks?.hideInteractive();
            clearTimeout(timer);
            timer = setTimeout(() => state.activeCallbacks?.fail('Security check timed out. Please try again.'), 5000);
        },
        'error-callback': () => state.activeCallbacks?.fail('Security check failed or expired. Please try again.'),
        'expired-callback': () => state.activeCallbacks?.fail('Security check failed or expired. Please try again.'),
        'timeout-callback': () => state.activeCallbacks?.fail('Security check failed or expired. Please try again.'),
        'unsupported-callback': () => state.activeCallbacks?.fail('Security check failed or expired. Please try again.')
    });

    return await new Promise((resolve, reject) => {
        let settled = false;

        const settle = (fn, value) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener('abort', cancel);
            if (state.activeCallbacks) state.activeCallbacks = null;
            hideInteractive();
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

        const fail = (message = 'Security check failed or expired. Please try again.') => {
            state.needsReset = true;
            resetWidgetQuietly();
            settle(reject, new Error(message));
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

        if (signal?.aborted) return cancel();
        signal?.addEventListener('abort', cancel, { once: true });
        timer = setTimeout(
            () => fail('Security check timed out. Allow challenges.cloudflare.com (disable ad-blocker for this site) and try again.'),
            TURNSTILE_PASSIVE_TIMEOUT_MS
        );
        state.activeCallbacks = { onToken, showInteractive, hideInteractive, fail, cancel };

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
                retry: 'never',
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
    if (turnstilePending || document.getElementById('securityCheckDialog')) return;
    try {
        await loadTurnstile();
    } catch {
        // A send retries loading through the same bounded loader and reports failures inline.
    }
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
    if (turnstilePending) {
        throw new Error('Security check unavailable. Please try again.');
    }
    turnstilePending = true;
    try {
        const api = await loadTurnstile();
        if (signal?.aborted) throw new Error('Security check cancelled.');
        const usePersistentChat = (action === 'chat' || action === 'content')
            && typeof api.reset === 'function'
            && typeof api.execute === 'function';
        if (usePersistentChat) {
            return await requestPersistentChatToken(api, config.turnstileSiteKey, signal);
        }
        return await requestSingleShotToken(api, config.turnstileSiteKey, action, signal);
    } finally {
        turnstilePending = false;
    }
}
