/* ===== JEVEXA Premium — Smooth Optimized Script ===== */

/// <reference path="./types/turnstile.d.ts" />
function reportInteractionError(error, message = 'That action could not be completed. Please try again.') {
    console.error('JEVEXA interaction failed:', error);
    try {
        if (typeof showToast === 'function') showToast(message);
    } catch (toastError) {
        console.error('Could not display the interaction error:', toastError);
    }
}

// [r98:safe-interaction:start]
// Shared bind registry (M9): the same target+type+handler can only be bound
// once, however many times init code runs. Capture-phase binds are tracked
// separately because the browser treats them as distinct listeners.
const jevexaSafeBindRegistry = new WeakMap();
window.JEVEXA_SAFE_INTERACTION = {
    bind(target, type, handler, options = {}) {
        if (!target || typeof handler !== 'function') return false;
        const capture = options.listenerOptions === true
            || Boolean(options.listenerOptions?.capture);
        let byType = jevexaSafeBindRegistry.get(target);
        if (!byType) {
            byType = new Map();
            jevexaSafeBindRegistry.set(target, byType);
        }
        const registryKey = `${type}|${capture ? 'capture' : 'bubble'}`;
        let boundHandlers = byType.get(registryKey);
        if (!boundHandlers) {
            boundHandlers = new WeakSet();
            byType.set(registryKey, boundHandlers);
        }
        if (boundHandlers.has(handler)) return false;
        boundHandlers.add(handler);
        const states = new WeakMap();
        // Clicks are not time-debounced by default: legitimate rapid menu /
        // toggle clicks must all land (M9). Async handlers are still
        // busy-locked while their promise is pending, and submits keep a
        // 320ms guard against double submission. Callers can still pass an
        // explicit debounceMs where a control truly needs one.
        const debounceMs = Number.isFinite(options.debounceMs)
            ? Math.max(0, options.debounceMs)
            : type === 'submit' ? 320 : 0;

        target.addEventListener(type, function (event) {
            let key;
            try {
                if (options.matches && !options.matches(event)) return;
                key = options.getKey?.(event)
                    || event.target?.closest?.('button, a, [role="button"], input[type="submit"]')
                    || event.currentTarget;
            } catch (error) {
                reportInteractionError(error, options.errorMessage);
                return;
            }
            if (!key || (typeof key !== 'object' && typeof key !== 'function')) key = target;

            const state = states.get(key) || { busy: false, lastStarted: 0 };
            const now = Date.now();
            if (state.busy || now - state.lastStarted < debounceMs) {
                if ((type === 'click' || type === 'submit') && options.preventDefaultOnDebounce !== false) {
                    event.preventDefault();
                }
                return;
            }

            state.busy = true;
            state.lastStarted = now;
            states.set(key, state);
            const release = () => { state.busy = false; };
            let result;
            try {
                result = handler.call(this, event);
            } catch (error) {
                release();
                reportInteractionError(error, options.errorMessage);
                return;
            }

            if (result && typeof result.then === 'function') {
                Promise.resolve(result)
                    .catch(error => reportInteractionError(error, options.errorMessage))
                    .finally(release);
            } else {
                release();
            }
        }, options.listenerOptions);
        return true;
    }
};
// [r98:safe-interaction:end]

(() => {
    let guestStatusPromise = null;
    let guestStatusCache = null;
    let guestStatusFetchedAt = 0;
    const GUEST_STATUS_TTL_MS = 5000;
    window.JEVEXA_GET_GUEST_STATUS = function getSharedGuestStatus(force = false) {
        const now = Date.now();
        if (!force && guestStatusCache && (now - guestStatusFetchedAt) < GUEST_STATUS_TTL_MS) {
            return Promise.resolve(guestStatusCache);
        }
        if (!force && guestStatusPromise) return guestStatusPromise;
        guestStatusPromise = fetch('/api/guest/status', { headers: { Accept: 'application/json' } })
            .then(async res => {
                if (!res.ok) return null;
                const payload = await res.json().catch(() => null);
                if (payload && typeof payload === 'object') {
                    guestStatusCache = payload;
                    guestStatusFetchedAt = Date.now();
                    window.JEVEXA_SYNC_WORKSPACE_CREDITS?.();
                }
                return payload;
            })
            .catch(() => null)
            .finally(() => { guestStatusPromise = null; });
        return guestStatusPromise;
    };
    window.JEVEXA_GUEST_REMAINING = key => guestStatusCache?.[key]?.remainingTries;
    window.JEVEXA_SET_GUEST_TOOL_COUNT = function updateCachedGuestToolCount(toolKey, triesUsed) {
        if (!guestStatusCache || typeof guestStatusCache !== 'object') guestStatusCache = { triesLimit: 3, chat: {}, content: {} };
        if (!guestStatusCache[toolKey]) guestStatusCache[toolKey] = {};
        const limit = guestStatusCache.triesLimit || 3;
        if (toolKey === 'chat' && guestStatusCache.chat) {
            guestStatusCache.chat.triesUsed = triesUsed;
            guestStatusCache.chat.remainingTries = Math.max(0, limit - triesUsed);
        } else if (toolKey === 'content' && guestStatusCache.content) {
            guestStatusCache.content.triesUsed = triesUsed;
            guestStatusCache.content.remainingTries = Math.max(0, limit - triesUsed);
        }
        window.JEVEXA_SYNC_WORKSPACE_CREDITS?.();
    };
})();

// [r165:viewport-owner:start]
// Single visual-viewport owner for the chatbot, installed by the
// always-loaded script.js. Previously the owner lived only in the
// lazy-loaded credits.js: if that load was slow/failed the chat was
// interactive with no keyboard tracking, and the no-keyboard baseline
// could be captured already keyboard-shrunk (Android resize mode then
// never toggled chat-keyboard-open). Installing here captures the
// baseline at page load, before any focus/keyboard, and credits.js
// only registers a hook (jv:viewport) for resize/menu/scroll work.
// Vars are scoped to #chatbotWindow (not :root) so a keyboard
// animation frame does not invalidate styles for the whole document,
// and each var is written only when its rounded value changes.
(function initJevexaViewportOwner() {
    if (window.__jvViewportInit) return;
    window.__jvViewportInit = true;
    let baselineH = 0;
    let baselineW = 0;
    let frame = 0;
    let settleTimer = 0;
    let lastKbOpen = null;
    let lastKey = '';
    let lastRootMirrorAt = 0;
    const written = Object.create(null);
    const editable = () => {
        const el = document.activeElement;
        return Boolean(el && el.matches && el.matches('input,textarea,select,[contenteditable="true"]'));
    };
    const chatEditable = () => {
        const el = document.activeElement;
        const win = document.getElementById('chatbotWindow');
        return Boolean(editable() && win && win.contains(el)
            && !(el.closest && el.closest('#chatCustomizationModal, #chatConfirmModal')));
    };
    function readVV() {
        const vv = window.visualViewport;
        return vv
            ? { h: vv.height, top: vv.offsetTop || 0, left: vv.offsetLeft || 0, w: vv.width, scale: vv.scale || 1 }
            : { h: window.innerHeight, top: 0, left: 0, w: window.innerWidth, scale: 1 };
    }
    function writeVar(el, name, value) {
        if (written[name] === value) return;
        written[name] = value;
        el.style.setProperty(name, value);
    }
    function updateViewport() {
        const v = readVV();
        const widthBucket = Math.round(v.w / 40);
        const isEditable = editable();
        if (widthBucket !== baselineW) {
            baselineW = widthBucket;
            // Width change (rotation/resize): only trust a
            // keyboard-closed measurement as the new baseline.
            baselineH = isEditable ? Math.max(v.h, window.innerHeight || 0) : v.h;
        }
        if (!isEditable && v.scale <= 1.01 && v.h >= baselineH * 0.9) {
            baselineH = Math.max(baselineH, v.h);
        }
        if (!baselineH) baselineH = isEditable ? Math.max(v.h, window.innerHeight || 0) : v.h;
        const kb = chatEditable() && v.scale <= 1.01
            ? Math.min(Math.max(baselineH - v.h, 0), baselineH * 0.75)
            : 0;
        const kbOpen = kb > 80 || kb > baselineH * 0.15;
        const win = document.getElementById('chatbotWindow');
        const target = win || document.documentElement;
        // Unchanged frame: no style writes, no event, no reflow.
        const key = [Math.round(v.h), Math.round(v.top), Math.round(v.left), Math.round(v.w), Math.round(kb), kbOpen ? 1 : 0].join(':');
        if (key === lastKey) return;
        lastKey = key;
        if (win) win.style.setProperty('--vvh', `${Math.round(v.h)}px`);
        else writeVar(target, '--vvh', `${Math.round(v.h)}px`);
        writeVar(target, '--vvh-top', `${Math.round(v.top)}px`);
        writeVar(target, '--vv-left', `${Math.round(v.left)}px`);
        writeVar(target, '--vv-width', `${Math.round(v.w)}px`);
        writeVar(target, '--kb-height', `${Math.round(kb)}px`);
        writeVar(target, '--keyboard-inset-bottom', `${Math.round(kb)}px`);
        // r166 QA: non-chat surfaces (login/support/upgrade modals,
        // tool workspace) still read --vvh/--vvh-top from :root.
        // Mirror throttled (150ms + on keyboard state change) so
        // keyboard-animation frames still do not invalidate the
        // whole document every frame.
        const nowMs = Date.now();
        if (kbOpen !== lastKbOpen || nowMs - lastRootMirrorAt >= 150) {
            lastRootMirrorAt = nowMs;
            const rootEl = document.documentElement;
            rootEl.style.setProperty('--vvh', `${Math.round(v.h)}px`);
            rootEl.style.setProperty('--vvh-top', `${Math.round(v.top)}px`);
            rootEl.style.setProperty('--keyboard-inset-bottom', `${Math.round(kb)}px`);
        }
        if (kbOpen !== lastKbOpen) {
            lastKbOpen = kbOpen;
            document.documentElement.classList.toggle('kb-open', kbOpen);
            if (win) win.classList.toggle('chat-keyboard-open', kbOpen);
        }
        window.__jvKeyboardOpen = kbOpen;
        window.__jvViewportHeight = v.h;
        document.dispatchEvent(new CustomEvent('jv:viewport', {
            detail: { kbOpen, kb: Math.round(kb), height: v.h, top: v.top, width: v.w }
        }));
    }
    function scheduleViewportUpdate() {
        if (frame) return;
        frame = requestAnimationFrame(() => { frame = 0; updateViewport(); });
    }
    function resetViewport() {
        clearTimeout(settleTimer);
        if (editable()) document.activeElement.blur();
        baselineH = 0;
        baselineW = 0;
        lastKbOpen = null;
        lastKey = '';
        document.documentElement.classList.remove('kb-open');
        const win = document.getElementById('chatbotWindow');
        if (win) {
            win.classList.remove('chat-keyboard-open');
            win.style.removeProperty('height');
            win.style.removeProperty('top');
        }
        scheduleViewportUpdate();
    }
    window.JEVEXA_UPDATE_VIEWPORT = updateViewport;
    window.JEVEXA_RESET_VIEWPORT = resetViewport;
    window.JEVEXA_SCHEDULE_VIEWPORT = scheduleViewportUpdate;
    if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', scheduleViewportUpdate, { passive: true });
        window.visualViewport.addEventListener('scroll', scheduleViewportUpdate, { passive: true });
    }
    window.addEventListener('resize', scheduleViewportUpdate, { passive: true });
    window.addEventListener('orientationchange', () => {
        baselineH = 0;
        baselineW = 0;
        [0, 150, 350].forEach(ms => setTimeout(scheduleViewportUpdate, ms));
    });
    document.addEventListener('focusin', scheduleViewportUpdate, { passive: true });
    document.addEventListener('focusout', () => {
        clearTimeout(settleTimer);
        settleTimer = setTimeout(() => {
            [0, 180, 450].forEach(ms => setTimeout(scheduleViewportUpdate, ms));
        }, 60);
    }, { passive: true });
    window.addEventListener('pageshow', scheduleViewportUpdate, { passive: true });
    // Capture the keyboard-closed baseline now, at load.
    updateViewport();
})();
// [r165:viewport-owner:end]

// [r98:chat-lazy-loader:start]
// M2: chat CSS + credits.js (~84 KB gzip) are no longer eager on every page.
// Homepage auth, pricing and the credit balance display are owned by this
// file (wallet sync + pricing config below), so nothing on the marketing
// surface needs credits.js up front. It loads on first chat intent
// (hover/focus/press of a chat entry, direct chat route, confirm dialog,
// settings transaction history, or a leftover pending-credit request).
// Keep these URLs in step with the versioned asset tags on release bumps.
const JEVEXA_CHAT_CSS_URL = '/assets/chat-flagship.min.css?v=r182-20270102&chat=5';
const JEVEXA_CHAT_JS_URL = '/assets/js/credits.min.js?v=r182-20270102&chat=4';
let chatCssPromise = null;
let chatJsPromise = null;
let chatCssReady = false;
let chatJsReady = false;

function loadChatCss() {
    if (chatCssReady) return Promise.resolve(true);
    if (chatCssPromise) return chatCssPromise;
    // r147: on /tools/ai-chatbot the worker ships chat CSS in <head>
    // (render-blocking); reuse that sheet instead of fetching it again.
    const headChatCss = document.querySelector('link[rel="stylesheet"][href*="/assets/chat-flagship.min.css"]');
    if (headChatCss) {
        chatCssPromise = new Promise(resolve => {
            const done = ok => { chatCssReady = ok; if (!ok) chatCssPromise = null; resolve(ok); };
            if (headChatCss.sheet) done(true);
            else {
                headChatCss.addEventListener('load', () => done(true), { once: true });
                headChatCss.addEventListener('error', () => done(false), { once: true });
            }
        });
        return chatCssPromise;
    }
    chatCssPromise = new Promise(resolve => {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = JEVEXA_CHAT_CSS_URL;
        link.dataset.jevexaChatCss = 'true';
        link.onload = () => { chatCssReady = true; resolve(true); };
        link.onerror = () => { link.remove(); chatCssPromise = null; resolve(false); };
        document.head.appendChild(link);
    });
    return chatCssPromise;
}

function loadChatJs() {
    if (chatJsReady) return Promise.resolve(true);
    if (chatJsPromise) return chatJsPromise;
    chatJsPromise = new Promise(resolve => {
        const script = document.createElement('script');
        script.src = JEVEXA_CHAT_JS_URL;
        script.dataset.jevexaChatJs = 'true';
        script.onload = () => {
            chatJsReady = typeof window.openChatConfirmModal === 'function'
                || Boolean(window.JEVEXA_CREDITS && !window.JEVEXA_CREDITS.__r98Stub);
            if (!chatJsReady) { script.remove(); chatJsPromise = null; }
            resolve(chatJsReady);
        };
        script.onerror = () => { script.remove(); chatJsPromise = null; resolve(false); };
        document.body.appendChild(script);
    });
    return chatJsPromise;
}

function ensureChatAssets({ css = true } = {}) {
    if (chatJsReady && (!css || chatCssReady)) return Promise.resolve(true);
    const parts = [loadChatJs()];
    if (css) parts.push(loadChatCss());
    return Promise.all(parts).then(results => results.every(Boolean));
}
window.JEVEXA_LOAD_CHAT_ASSETS = ensureChatAssets;
window.JEVEXA_CHAT_ASSETS_READY = () => chatCssReady && chatJsReady;

// Open the chat window immediately, but keep its (unstyled) contents hidden
// behind a calm loading surface until CSS+JS arrive, so first open never
// flashes unstyled or duplicate composer controls.
function gateChatWindowUntilStyled() {
    const win = document.getElementById('chatbotWindow');
    if (!win || (chatCssReady && chatJsReady)) return;
    if (win.dataset.chatAssetsLoading === 'true') return;
    win.dataset.chatAssetsLoading = 'true';
    win.setAttribute('aria-busy', 'true');
    // r132 (QA-M05): loading gate follows the saved theme — no dark
    // flash over a Light site.
    const gateTheme = (() => {
        const attr = document.documentElement.getAttribute('data-jevexa-theme');
        if (attr === 'light' || attr === 'dark') return attr;
        try {
            const saved = localStorage.getItem('jevexaTheme');
            if (saved === 'light' || saved === 'dark') return saved;
            if (saved === 'system') {
                return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
            }
        } catch (_) {}
        return 'dark';
    })();
    win.style.backgroundColor = gateTheme === 'light' ? '#ffffff' : '#212121';
    const hiddenChildren = [];
    [...win.children].forEach(child => {
        hiddenChildren.push([child, child.style.visibility]);
        child.style.visibility = 'hidden';
    });
    const loading = document.createElement('div');
    loading.className = 'chat-assets-loading';
    loading.setAttribute('role', 'status');
    loading.textContent = 'Loading Jevexa AI…';
    loading.style.cssText = `position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:${gateTheme === 'light' ? '#171717' : '#ececec'};font:500 15px Inter,system-ui,sans-serif;`;
    win.appendChild(loading);
    void ensureChatAssets().then(ok => {
        delete win.dataset.chatAssetsLoading;
        win.removeAttribute('aria-busy');
        win.style.backgroundColor = '';
        hiddenChildren.forEach(([child, visibility]) => { child.style.visibility = visibility; });
        loading.remove();
        if (!ok) {
            if (typeof showToast === 'function') {
                showToast('AI chat could not load. Check your connection and try again.');
            }
            return;
        }
        if (win.classList.contains('open')) {
            window.JEVEXA_RESUME_CHAT?.();
            window.JEVEXA_UPDATE_VIEWPORT?.();
            if (window.matchMedia?.('(pointer:fine)').matches) {
                document.getElementById('chatInput')?.focus({ preventScroll: true });
            }
        }
    });
}
window.JEVEXA_GATE_CHAT_WINDOW = gateChatWindowUntilStyled;

// r132 (QA-M05): while the aria-modal chat is open, the page <main>
// behind it is inert (keyboard/AT cannot wander behind the dialog);
// removed on close. An observer covers every open/close entry point.
function syncChatMainInert() {
    const main = document.querySelector('main');
    const win = document.getElementById('chatbotWindow');
    if (!main || !win || main.contains(win)) return;
    if (win.classList.contains('open')) main.setAttribute('inert', '');
    else main.removeAttribute('inert');
}
window.JEVEXA_SYNC_CHAT_MAIN_INERT = syncChatMainInert;
(() => {
    const win = document.getElementById('chatbotWindow');
    if (!win) return;
    syncChatMainInert();
    if (typeof MutationObserver === 'function') {
        new MutationObserver(syncChatMainInert)
            .observe(win, { attributes: true, attributeFilter: ['class'] });
    }
})();

// Preload on first chat intent so the click itself opens styled.
const JEVEXA_CHAT_INTENT_SELECTOR = '#chatbotToggle, .chat-tool-link, [data-service-id="chatbot"], [data-jv-nav="chatbot"], a[href="/tools/ai-chatbot"], a[href="/tools/ai-chat"], a[href="/tools/chatbot"]';
['pointerover', 'focusin', 'pointerdown'].forEach(type => {
    document.addEventListener(type, event => {
        if (chatCssReady && chatJsReady) return;
        if (event.target instanceof Element && event.target.closest(JEVEXA_CHAT_INTENT_SELECTOR)) {
            void ensureChatAssets();
        }
    }, { passive: true, capture: true });
});

// Direct chat route (or a leftover pending-credit request from an earlier
// session) is itself chat intent: start loading straight away.
if (/^\/tools\/(?:ai-)?chatbot\/?$/i.test(location.pathname)
    || /^#(?:\/tools\/(?:ai-)?chatbot|chatbot|chatbotWindow|chatTool)$/i.test(location.hash)) {
    void ensureChatAssets();
} else {
    try {
        const hasPendingChatRequest = Object.keys(localStorage)
            .some(key => /^jevexa_.+_pending_credit_request$/.test(key));
        if (hasPendingChatRequest) {
            void ensureChatAssets({ css: false })
                .then(ok => { if (ok) return window.JEVEXA_RECONCILE_PENDING?.(); });
        }
    } catch (_) { /* storage unavailable: nothing to reconcile */ }
}

// Balance refresh after non-chat tool runs must not pull in the whole chat
// payload: script.js already owns the wallet display, so the stub mirrors
// credits.js refreshDisplayedCredits exactly. Transaction history does need
// credits.js, so only that path lazy-loads it (JS only, no chat CSS).
if (!window.JEVEXA_CREDITS) {
    window.JEVEXA_CREDITS = {
        __r98Stub: true,
        fetchBalance: async () => {
            await window.JEVEXA_SETTINGS?.refreshCredits?.();
            window.JEVEXA_SYNC_WORKSPACE_CREDITS?.();
        },
        updateBalance: (newBalance) => {
            if (newBalance !== undefined && newBalance !== null) {
                window.JEVEXA_UPDATE_CREDIT_BALANCE?.(newBalance);
            }
            return window.JEVEXA_CREDITS.fetchBalance();
        },
        refreshHistory: async () => {
            const ok = await ensureChatAssets({ css: false });
            if (ok && window.JEVEXA_CREDITS && !window.JEVEXA_CREDITS.__r98Stub) {
                return window.JEVEXA_CREDITS.refreshHistory();
            }
            const list = document.getElementById('settingsTransactions');
            if (list) list.textContent = 'Transaction history is unavailable right now.';
            if (typeof showToast === 'function') {
                showToast('Transaction history is unavailable right now.');
            }
            return false;
        }
    };
}
// [r98:chat-lazy-loader:end]

// D8: one shared status/error surface for tool modules (status element when
// the tool has one, toast for errors), instead of each module inventing it.
window.JEVEXA_SURFACE_TOOL_STATUS = function surfaceToolStatus(statusEl, message, type = 'info', { toast = false } = {}) {
    if (statusEl) {
        statusEl.textContent = message;
        statusEl.className = `crm-status-msg status-${type}`;
        statusEl.hidden = false;
    }
    if (toast && typeof showToast === 'function') showToast(message);
};

window.JEVEXA_CONFIRM = function showJevexaConfirm(options = {}) {
    return new Promise(resolve => {
        let settled = false;
        const settle = val => {
            if (settled) return;
            settled = true;
            resolve(val);
        };
        const open = () => window.openChatConfirmModal({
            title: options.title || 'Confirm action',
            message: options.message || 'Are you sure you want to continue?',
            confirmText: options.confirmText || 'Confirm',
            cancelText: options.cancelText || 'Cancel',
            danger: options.danger !== false,
            iconClass: options.iconClass || 'fa-triangle-exclamation',
            onConfirm: () => settle(true),
            onCancel: () => settle(false)
        });
        if (typeof window.openChatConfirmModal === 'function') {
            open();
            return;
        }
        // Confirm dialog lives in credits.js; load it (JS only) on demand
        // rather than silently cancelling the user's action.
        void ensureChatAssets({ css: false }).then(ok => {
            if (ok && typeof window.openChatConfirmModal === 'function') {
                open();
            } else {
                if (typeof showToast === 'function') {
                    showToast('That action is unavailable right now. Please try again.');
                }
                settle(false);
            }
        });
    });
};

let userInteracted = false;
window.addEventListener('pointerdown', () => { userInteracted = true; }, { once: true, passive: true });
window.addEventListener('keydown', () => { userInteracted = true; }, { once: true, passive: true });

window.addEventListener('error', event => {
    if (event?.error?.name === 'AbortError' || /ResizeObserver|aborted/i.test(event?.message || '')) return;
    if (userInteracted && event.error) reportInteractionError(event.error, 'Something went wrong. Please refresh and try again.');
    else console.warn('Unhandled runtime error:', event.error || event.message);
});
window.addEventListener('unhandledrejection', event => {
    const reason = event.reason;
    if (reason?.name === 'AbortError' || /ResizeObserver|aborted/i.test(reason?.message || '')) return;
    if (userInteracted && event.reason) reportInteractionError(event.reason, 'Something went wrong. Please try that action again.');
    else console.warn('Unhandled promise rejection:', event.reason);
});
window.JEVEXA_SAFE_INTERACTION.bind(document, 'click', event => {
    const action = event.target instanceof Element
        ? event.target.closest('[data-jevexa-action]')?.dataset.jevexaAction
        : null;
    if (!action) return;
    event.preventDefault();
    if (action === 'close-login') closeLogin(true);
    else if (action === 'login-google') return loginWithGoogle();
    else if (action === 'login-github') return loginWithGithub();
    else if (action === 'toggle-auth-mode') toggleAuthMode();
}, {
    matches: event => event.target instanceof Element
        && Boolean(event.target.closest('[data-jevexa-action]')),
    getKey: event => event.target instanceof Element
        ? event.target.closest('[data-jevexa-action]') || document
        : document
});

function closeAllWorkspacesAndModals() {
    if (typeof closeChatbot === 'function') {
        closeChatbot();
    } else {
        const chatWin = document.getElementById('chatbotWindow');
        if (chatWin) {
            chatWin.classList.remove('open', 'chat-history-open');
            chatWin.setAttribute('aria-hidden', 'true');
        }
        const chatToggle = document.getElementById('chatbotToggle');
        if (chatToggle) {
            chatToggle.classList.remove('hidden');
            chatToggle.setAttribute('aria-hidden', 'false');
            chatToggle.setAttribute('aria-expanded', 'false');
            chatToggle.setAttribute('aria-label', 'Open Jevexa AI');
        }
        document.body.classList.remove('chat-modal-open');
    }
    const chatSidebar = document.getElementById('chatSidebar');
    if (chatSidebar) chatSidebar.classList.remove('open');

    const workspaceIds = [
        'contentWorkspace',
        'crmWorkspace',
        'outreachWorkspace',
        'ocrWorkspace',
        'socialWorkspace',
        'analyticsWorkspace',
        'teamAdminWorkspace',
        'workflowsWorkspace',
        'dataWorkspace'
    ];
    workspaceIds.forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            el.classList.remove('open');
            el.setAttribute('aria-hidden', 'true');
            el.hidden = true;
        }
    });

    const drawerBackdropIds = [
        'crmDrawerBackdrop',
        'crmContactDrawer',
        'crmContactModal',
        'outreachHistoryDrawer',
        'outreachHistoryBackdrop',
        'contentHistoryDrawer',
        'contentHistoryBackdrop',
        'teamInviteModal',
        'teamModalBackdrop',
        'workflowExecModal',
        'chatCustomizationModal',
        'activationModal'
    ];
    drawerBackdropIds.forEach(id => {
        const el = document.getElementById(id);
        if (el) {
            el.classList.remove('open', 'is-open');
            el.setAttribute('aria-hidden', 'true');
            el.hidden = true;
        }
    });

    if (typeof window.clearContentProcessing === 'function') {
        window.clearContentProcessing();
    }
    if (typeof window.closeWorkflowExecModal === 'function') {
        window.closeWorkflowExecModal();
    } else if (typeof window.JEVEXA_WORKFLOWS?.closeExecModal === 'function') {
        window.JEVEXA_WORKFLOWS.closeExecModal();
    }
    if (typeof window.closeChatCustomizationModal === 'function') {
        window.closeChatCustomizationModal();
    }
    window.closeContentHistoryDrawer?.();
    window.JEVEXA_CRM?.closeContactDrawer?.();
    window.JEVEXA_OUTREACH?.closeHistoryDrawer?.();
    window.JEVEXA_TEAM?.closeInvite?.();

    const activationModal = document.getElementById('activationModal');
    if (activationModal) {
        activationModal.classList.remove('open', 'is-open');
        activationModal.setAttribute('aria-hidden', 'true');
        activationModal.hidden = true;
    }

    const upgradeModal = document.getElementById('upgradeModal');
    if (upgradeModal) {
        upgradeModal.classList.remove('is-open');
        upgradeModal.hidden = true;
    }

    const supportModal = document.getElementById('supportModal');
    if (supportModal) supportModal.hidden = true;

    if (typeof closeLogin === 'function') {
        closeLogin();
    } else {
        const loginModal = document.getElementById('loginModal');
        if (loginModal) loginModal.classList.remove('open');
    }

    const accountBackdrop = document.getElementById('jevexaAccountBackdrop');
    if (accountBackdrop) accountBackdrop.style.display = 'none';

    if (typeof closeMobileMenu === 'function') closeMobileMenu();

    document.body.classList.remove('chat-modal-open', 'workspace-open', 'activation-open', 'login-open', 'modal-open', 'menu-open');
    document.documentElement.classList.remove('login-open', 'menu-open');
    document.body.style.removeProperty('overflow');
    document.body.style.removeProperty('top');
    document.documentElement.style.removeProperty('overflow');

    if (window.location.pathname.startsWith('/tools')) {
        try {
            window.history.pushState(null, '', '/');
        } catch (_) {}
    }
    if (typeof window.__jevexaSavedStudioScrollY === 'number') {
        const y = window.__jevexaSavedStudioScrollY;
        window.__jevexaSavedStudioScrollY = null;
        try {
            window.scrollTo({ top: y, left: 0, behavior: 'instant' });
        } catch (_) {
            window.scrollTo(0, y);
        }
    }
}
window.JEVEXA_CLOSE_ALL_WORKSPACES = closeAllWorkspacesAndModals;

function navigateToPricingAndHighlight(plan) {
    closeAllWorkspacesAndModals();
    const pricingSection = document.getElementById('pricing');
    if (!pricingSection) return;
    pricingSection.scrollIntoView({ behavior: 'smooth' });

    const normalized = String(plan || 'pro').toLowerCase().trim();
    const planKeyMap = {
        free: 'starter',
        welcome: 'starter',
        lite: 'starter',
        starter: 'starter',
        pro: 'pro',
        max: 'business',
        business: 'business',
        ultra: 'ultra'
    };
    const planKey = planKeyMap[normalized] || 'pro';
    setTimeout(() => {
        const card = document.querySelector(`.price-card[data-pricing-plan="${planKey}"]`);
        if (card) {
            card.scrollIntoView({ behavior: 'smooth', block: 'center' });
            card.classList.remove('pricing-card-highlight');
            void card.offsetWidth;
            card.classList.add('pricing-card-highlight');
            setTimeout(() => card.classList.remove('pricing-card-highlight'), 2600);
            card.querySelector('button')?.focus({ preventScroll: true });
        }
    }, 350);
}
window.JEVEXA_SCROLL_TO_PRICING = navigateToPricingAndHighlight;

// r132: opening a modal above chat closes the composer plus menu and
// Tools popover first, so nothing stays open behind the modal and the
// first Escape closes the modal itself.
function closeChatMenusBehindModal() {
    try { window.JEVEXA_CLOSE_PLUS_MENU?.(); } catch (_) {}
    try { document.getElementById('chatToolPanel')?.hidePopover?.(); } catch (_) {}
}
window.JEVEXA_CLOSE_CHAT_MENUS = closeChatMenusBehindModal;

function openUpgradeModal(plan, feature, returnFocusElement = document.activeElement) {
    closeChatMenusBehindModal();
    const modal = document.getElementById('upgradeModal');
    if (!modal) {
        showToast(`Upgrade to ${plan} to unlock ${feature}.`);
        return;
    }
    if (window.__jevexaUpgradeCloseTimer !== undefined && window.__jevexaUpgradeCloseTimer !== null) {
        window.clearTimeout(window.__jevexaUpgradeCloseTimer);
        window.__jevexaUpgradeCloseTimer = null;
    }
    const title = document.getElementById('upgradeModalTitle');
    const message = document.getElementById('upgradeModalMessage');
    const planLabel = document.getElementById('upgradeModalPlan');
    const plansLink = document.getElementById('upgradeModalPlans');
    let normalizedPlan = (plan || 'lite').toLowerCase().trim();
    // Earning fix: never upsell a plan the user already has (or a downgrade).
    // Credit-balance / limit hits resolve to the next tier up from the
    // persisted current plan; Ultra users get a one-time Boost instead.
    const planOrder = ['free', 'lite', 'pro', 'max', 'ultra'];
    const planAlias = { starter: 'lite', business: 'max', welcome: 'free' };
    normalizedPlan = planAlias[normalizedPlan] || normalizedPlan;
    let currentPlan = 'free';
    try { currentPlan = (window.JEVEXA_CACHED_PLAN_FOR?.(currentUser?.id) || 'free').toLowerCase().trim(); } catch (_) {}
    currentPlan = planAlias[currentPlan] || currentPlan;
    const isCreditHit = /credits?\b/i.test(feature || '');
    const currentIdx = planOrder.indexOf(currentPlan);
    if (currentIdx >= 0 && planOrder.indexOf(normalizedPlan) <= currentIdx) {
        normalizedPlan = planOrder[Math.min(currentIdx + 1, planOrder.length - 1)];
    }
    if (isCreditHit && currentIdx >= 0 && planOrder.indexOf(normalizedPlan) > currentIdx + 1) {
        normalizedPlan = planOrder[currentIdx + 1];
    }
    const boostLink = document.getElementById('upgradeModalBoost');
    const planPrices = { lite: 5, pro: 15, max: 29, ultra: 49 };
    const isGuestVisitor = !(typeof currentUser !== 'undefined' && currentUser);
    if (boostLink) {
        if (isCreditHit) {
            boostLink.hidden = false;
            boostLink.setAttribute('href', '/checkout?pack=mini');
            boostLink.textContent = 'Top up once — Boost $5';
        } else if (isGuestVisitor) {
            boostLink.hidden = false;
            boostLink.setAttribute('href', '/signup');
            boostLink.textContent = 'Create free account — 100 credits';
        } else {
            boostLink.hidden = true;
        }
    }
    const pricingPlanKey = normalizedPlan === 'max' ? 'business' : (normalizedPlan === 'starter' ? 'lite' : normalizedPlan);
    modal.returnFocusElement = returnFocusElement;
    modal.dataset.requiredPlan = normalizedPlan;
    const cleanPlan = normalizedPlan.charAt(0).toUpperCase() + normalizedPlan.slice(1);
    if (title) title.textContent = `Unlock ${feature}`;
    const paymentsPaused = window.JEVEXA_SUPABASE_CONFIG?.paymentsPaused !== false;
    if (message) {
        const pauseSuffix = paymentsPaused
            ? ' Checkout unavailable. Your Free 100-credit workspace remains active.'
            : '';
        if (/pdf|zip|file|upload/i.test(feature || '')) {
            message.textContent = 'PDF, ZIP, and document archives require a Paid plan (Lite $5/mo, Pro $15/mo, Max $29/mo, or Ultra $49/mo).' + pauseSuffix;
        } else if (/web\s*search/i.test(feature || '')) {
            message.textContent = 'Live Web Search is locked on your current plan: Pro ($15/mo · 15 searches/day), Max ($29/mo · 50/day), or Ultra ($49/mo · 150/day; +6 credits per search query).' + pauseSuffix;
        } else if (/thinking/i.test(feature || '')) {
            message.textContent = (normalizedPlan === 'ultra'
                ? 'Extended reasoning requires Ultra ($49/mo). High reasoning is included on Pro ($15/mo) and Max ($29/mo).'
                : normalizedPlan === 'pro' || normalizedPlan === 'max'
                ? 'High reasoning requires Pro ($15/mo), Max ($29/mo), or Ultra ($49/mo).'
                : 'Medium reasoning requires Lite ($5/mo) or higher. Instant and Low reasoning are included for guests and Free.') + pauseSuffix;
        } else if (isCreditHit) {
            message.textContent = (currentPlan === 'ultra'
                ? 'You are on Ultra, our highest plan. Add a one-time Boost top-up to keep working — no subscription change, no auto-renewal.'
                : `Your credit balance is too low for this run. Upgrade to ${cleanPlan} for a bigger monthly allowance, or add a one-time Boost top-up (from $5, no auto-renewal).`) + pauseSuffix;
        } else {
            message.textContent = `Jevexa ${cleanPlan} ($${planPrices[normalizedPlan] || 5}/mo) unlocks ${feature} and higher engine capacity in your AI workspace.` + pauseSuffix;
        }
    }
    if (planLabel) {
        if (/pdf|zip|file|upload/i.test(feature || '')) {
            planLabel.textContent = 'JEVEXA PAID PLANS';
        } else if (/web\s*search/i.test(feature || '')) {
            planLabel.textContent = 'JEVEXA PRO · MAX · ULTRA';
        } else {
            planLabel.textContent = `JEVEXA ${cleanPlan.toUpperCase()}`;
        }
    }
    if (plansLink) {
        if (isCreditHit && currentPlan === 'ultra') {
            plansLink.setAttribute('href', '/checkout?pack=standard');
            plansLink.textContent = 'Top up with Boost';
            if (boostLink) boostLink.hidden = true;
        } else {
            plansLink.setAttribute('href', `/checkout?plan=${encodeURIComponent(normalizedPlan)}&cycle=monthly`);
            plansLink.textContent = `Upgrade to ${cleanPlan} — $${planPrices[normalizedPlan] || 5}/mo`;
        }
    }
    modal.hidden = false;
    modal.setAttribute('aria-hidden', 'false');
    void modal.offsetWidth;
    modal.classList.add('is-open');
    requestAnimationFrame(() => modal.classList.add('is-open'));
    document.getElementById('upgradeModalClose')?.focus({ preventScroll: true });
}

function initializeUpgradeModal() {
    const modal = document.getElementById('upgradeModal');
    if (!modal || modal.dataset.upgradeInit === 'true') return;
    modal.dataset.upgradeInit = 'true';
    const close = (restoreFocus = true) => {
        modal.classList.remove('is-open');
        modal.setAttribute('aria-hidden', 'true');
        if (window.__jevexaUpgradeCloseTimer !== undefined && window.__jevexaUpgradeCloseTimer !== null) {
            window.clearTimeout(window.__jevexaUpgradeCloseTimer);
        }
        window.__jevexaUpgradeCloseTimer = window.setTimeout(() => {
            modal.hidden = true;
            window.__jevexaUpgradeCloseTimer = null;
            if (restoreFocus) {
                modal.returnFocusElement?.focus?.({ preventScroll: true });
            }
            modal.returnFocusElement = null;
        }, 220);
    };
    window.JEVEXA_SAFE_INTERACTION.bind(
        document.getElementById('upgradeModalClose'),
        'click',
        () => close(true),
        { debounceMs: 50 }
    );
    window.JEVEXA_SAFE_INTERACTION.bind(
        document.getElementById('upgradeModalCloseSecondary'),
        'click',
        () => close(true),
        { debounceMs: 50 }
    );
    window.JEVEXA_SAFE_INTERACTION.bind(
        document.getElementById('upgradeModalPlans'),
        'click',
        (event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
                close(false);
                return;
            }
            event.preventDefault();
            const target = document.getElementById('upgradeModalPlans')?.getAttribute('href') || '/pricing';
            close(false);
            window.location.assign(target);
        },
        { debounceMs: 80 }
    );
    window.JEVEXA_SAFE_INTERACTION.bind(modal, 'click', event => {
        if (event.target === modal) close(true);
    }, { matches: event => event.target === modal, getKey: () => modal, debounceMs: 50 });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && !modal.hidden && modal.classList.contains('is-open')) {
            // r132: topmost layer — capture phase, first press closes
            // this modal only (plus menu behind it is already closed).
            event.preventDefault();
            event.stopImmediatePropagation();
            close();
            return;
        }
        if (event.key !== 'Tab' || modal.hidden) return;
        const focusable = Array.from(modal.querySelectorAll('button:not(:disabled), a[href]'))
            .filter(element => element.getClientRects().length);
        if (!focusable.length) return;
        if (event.shiftKey && document.activeElement === focusable[0]) {
            event.preventDefault();
            focusable[focusable.length - 1].focus();
        } else if (!event.shiftKey && document.activeElement === focusable[focusable.length - 1]) {
            event.preventDefault();
            focusable[0].focus();
        }
    }, true);
}
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initializeUpgradeModal, { once: true });
} else {
    initializeUpgradeModal();
}

window.JEVEXA_SAFE_INTERACTION.bind(document, 'click', event => {
    const link = event.target instanceof Element ? event.target.closest('a[href^="#"]') : null;
    if (!link) return;
    const href = link.getAttribute('href');
    if (!href || href === '#' || href.startsWith('#/')) return;
    if (link.dataset.authAction) return;

    // Strictly ignore feature cards and try links to prevent conflicting smooth-scroll or workspace dismissals
    if (
        link.classList.contains('feature-try-link') ||
        link.closest('.feature-card') ||
        link.dataset.serviceId ||
        link.dataset.serviceNumber ||
        link.matches?.('[class*="-tool-link"]') ||
        link.closest?.('.tool-workspace, #chatbotWindow')
    ) {
        return;
    }

    if (href === '#pricing') {
        if (link.closest('#chatbotWindow, #contentWorkspace, #upgradeModal, #supportModal, #jevexaAccountBackdrop') || document.body.classList.contains('chat-modal-open') || document.body.classList.contains('workspace-open')) {
            event.preventDefault();
            const requiredPlan = link.dataset.plan || link.getAttribute('data-pricing-plan') || 'pro';
            navigateToPricingAndHighlight(requiredPlan);
            return;
        }
    }

    const target = document.querySelector(href);
    if (target) {
        if (document.body.classList.contains('chat-modal-open') || document.body.classList.contains('workspace-open') || window.location.pathname.startsWith('/tools')) {
            event.preventDefault();
            closeAllWorkspacesAndModals();
            if (window.location.pathname.startsWith('/tools')) {
                try {
                    window.history.pushState(null, '', '/' + href);
                } catch (_) {
                    window.location.hash = href;
                }
            }
            setTimeout(() => {
                target.scrollIntoView({ behavior: 'smooth' });
            }, 60);
        }
    }
}, {
    matches: event => {
        if (!(event.target instanceof Element)) return false;
        const link = event.target.closest('a[href^="#"]');
        if (!link) return false;
        if (
            link.classList.contains('feature-try-link') ||
            link.closest('.feature-card') ||
            link.dataset.serviceId ||
            link.dataset.serviceNumber ||
            link.matches?.('[class*="-tool-link"]') ||
            link.closest?.('.tool-workspace, #chatbotWindow')
        ) {
            return false;
        }
        return true;
    },
    getKey: event => event.target instanceof Element ? event.target.closest('a[href^="#"]') || document : document
});

// ===============================

// Supabase Configuration

// ===============================

// Preloader + visible counter timing

let countersReady = false;

let counterObserver = null;

let loadingFinished = false;

function finishLoading() {
    if (loadingFinished) return;
    loadingFinished = true;

    countersReady = true;
    setupCounterObserver();
}
if (document.readyState === 'interactive' || document.readyState === 'complete') {
    finishLoading();
} else if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', finishLoading, { once: true });
} else {
    finishLoading();
}
window.addEventListener('load', finishLoading, { once: true });
window.setTimeout(finishLoading, 2500);

// ===============================
// JEVEXA Professional Authentication System
// ===============================

// Older installations lack the split columns until boost_credits.sql runs.
async function readCreditWallet(userId) {
    const query = fields => supabaseClient.from('user_credits').select(fields).eq('user_id', userId).maybeSingle();
    const result = await query('balance, monthly_allowance, monthly_credits, topup_credits, plan');
    return result.error?.code === '42703' ? query('balance, monthly_allowance, plan') : result;
}

// Credits always display rounded with thousands separators
// (11,810 not 11809.98). Underlying balance/math is never changed.
window.JEVEXA_FORMAT_CREDITS = function formatCredits(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '—';
    return window.JEVEXA_REGIONAL?.formatNumber?.(Math.max(0, Math.round(n)))
        ?? Math.max(0, Math.round(n)).toLocaleString('en-US');
};
function walletBreakdown(wallet) {
    if (wallet.monthly_credits == null || wallet.topup_credits == null) return 'Balance loaded from your account.';
    const label = wallet.plan === 'free' ? 'Welcome' : 'Monthly';
    return label + ': ' + window.JEVEXA_FORMAT_CREDITS(wallet.monthly_credits) + ' | Top-up: ' + window.JEVEXA_FORMAT_CREDITS(wallet.topup_credits);
}

const supabaseConfig = window.JEVEXA_SUPABASE_CONFIG;
const SUPABASE_URL = supabaseConfig?.url;
const SUPABASE_KEY = supabaseConfig?.anonKey;
const hasSupabaseConfig = Boolean(supabaseConfig?.url && supabaseConfig?.anonKey);
const isStaticPreview = location.port !== '8788' && !hasSupabaseConfig && (location.protocol === 'file:' || ['localhost', '127.0.0.1', '::1', '[::1]'].includes(location.hostname));

// Never download a verification module or widget while the relevant switch is off.
const TURNSTILE_MODULE_URL = '/assets/js/turnstile.min.js?v=r182-20270102';
let loadedTurnstileModule = null;
async function loadTurnstileModule(attemptOffset = 0) {
    if (loadedTurnstileModule) return loadedTurnstileModule;
    let lastError;
    for (let attempt = 0; attempt < 3; attempt++) {
        try {
            // A failed dynamic import can be cached by URL in the module
            // map; retry with a distinct query so a transient/stale module
            // fetch cannot permanently dead-end explicit sends.
            const retryIndex = attemptOffset + attempt;
            const url = retryIndex === 0 ? TURNSTILE_MODULE_URL : `${TURNSTILE_MODULE_URL}&retry=${retryIndex}`;
            // Bounded import: a hung module fetch must reach the
            // visible recovery dialog, not hang with no dialog at all.
            loadedTurnstileModule = await Promise.race([
                import(url),
                new Promise((_, reject) => setTimeout(
                    () => reject(new Error('Security check module load timed out.')), 8000))
            ]);
            return loadedTurnstileModule;
        } catch (error) {
            lastError = error;
            try { console.warn('[turnstile] module-load', `attempt=${retryIndex}`); } catch { /* ignore */ }
            if (attempt < 2) await new Promise(resolve => setTimeout(resolve, attempt === 0 ? 400 : 1200));
        }
    }
    throw lastError || new Error('Security check unavailable. Please try again.');
}

// NEW-01 (r160): auth/checkout security-check copy names the actual
// resubmit action (auth has no Retry button) and cancellation is a
// neutral outcome (code 'turnstile_cancelled'), never a red error.
// Strings match turnstile.js context copy and are i18n dictionary keys.
const AUTH_TURNSTILE_COPY = Object.freeze({
    login: Object.freeze({
        loadFailed: 'Security check could not load. Allow challenges.cloudflare.com (disable ad-blocker for this site), check your connection, then press Login again.',
        cancelled: "Security check cancelled — your details are kept. Press Login again when you're ready."
    }),
    signup: Object.freeze({
        loadFailed: 'Security check could not load. Allow challenges.cloudflare.com (disable ad-blocker for this site), check your connection, then press Create Account again.',
        cancelled: "Security check cancelled — your details are kept. Press Create Account again when you're ready."
    }),
    forgot: Object.freeze({
        loadFailed: 'Security check could not load. Allow challenges.cloudflare.com (disable ad-blocker for this site), check your connection, then press Send Reset Link again.',
        cancelled: "Security check cancelled — your details are kept. Press Send Reset Link again when you're ready."
    }),
    checkout: Object.freeze({
        loadFailed: 'Security check could not load. Allow challenges.cloudflare.com (disable ad-blocker for this site), check your connection, then continue to checkout again.',
        cancelled: "Security check cancelled — your details are kept. Continue to checkout again when you're ready."
    }),
    auth: Object.freeze({
        loadFailed: 'Security check could not load. Allow challenges.cloudflare.com (disable ad-blocker for this site), check your connection, then try again.',
        cancelled: "Security check cancelled — your details are kept. Try again when you're ready."
    })
});
function authTurnstileCopy(context) {
    return AUTH_TURNSTILE_COPY[context] || AUTH_TURNSTILE_COPY.auth;
}
function turnstileCancelledError() {
    const err = new Error('Security check cancelled.');
    err.code = 'turnstile_cancelled';
    return err;
}
function isTurnstileCancelled(error) {
    return error?.code === 'turnstile_cancelled'
        || error?.message === 'Security check cancelled.';
}

// Round 4: module-import failure on an explicit guest send/generate
// escalates to a VISIBLE dialog first (loading instruction + Cancel),
// with fresh distinct-URL import attempts inside it — never a terminal
// could-not-load with no dialog. The fallback dialog is removed before
// delegating to the loaded module, which owns its own dialog.
async function loadTurnstileModuleWithVisibleRecovery(signal) {
    const previousFocus = document.activeElement;
    const dialog = document.createElement('dialog');
    dialog.id = 'jevexaTurnstileDialog';
    dialog.className = 'jevexa-turnstile-dialog';
    dialog.setAttribute('aria-labelledby', 'jevexaTurnstileTitle');
    dialog.innerHTML = '<h2 id="jevexaTurnstileTitle">Security check</h2>' +
        '<p role="status" class="security-instruction">The security check is loading. Please wait — your request is kept.</p>' +
        '<div class="security-widget"><p role="status" class="security-loading">Loading security check…</p></div>' +
        '<button type="button" class="btn btn-outline">Cancel</button>';
    document.body.appendChild(dialog);
    let rejectCancel;
    const cancelPromise = new Promise((_, reject) => { rejectCancel = reject; });
    const cancel = () => rejectCancel(turnstileCancelledError());
    dialog.addEventListener('cancel', event => { event.preventDefault(); cancel(); });
    dialog.addEventListener('keydown', event => event.stopPropagation());
    dialog.querySelector('button').addEventListener('click', cancel);
    signal?.addEventListener('abort', cancel, { once: true });
    try {
        if (!dialog.open) dialog.showModal();
        try { console.warn('[turnstile] visible-recovery', 'module-dialog-shown'); } catch { /* ignore */ }
        return await Promise.race([loadTurnstileModule(3), cancelPromise]);
    } finally {
        signal?.removeEventListener('abort', cancel);
        if (dialog.open) { try { dialog.close(); } catch { /* ignore */ } }
        dialog.remove();
        if (previousFocus instanceof HTMLElement && previousFocus.isConnected && previousFocus !== document.body) {
            previousFocus.focus({ preventScroll: true });
        }
    }
}

// Single-flight queue: concurrent explicit calls can never create
// duplicate security dialogs or race the module load; each queued
// call still gets its own fresh single-use token.
let turnstileRequestQueue = Promise.resolve();
/** @type {Window['JEVEXA_REQUEST_TURNSTILE']} */
function requestTurnstileToken(action, signal, options = {}) {
    const run = () => requestTurnstileTokenInner(action, signal, options);
    const result = turnstileRequestQueue.then(run, run);
    turnstileRequestQueue = result.catch(() => {});
    return result;
}

async function requestTurnstileTokenInner(action, signal, options = {}) {
    if (signal?.aborted) throw turnstileCancelledError();
    const config = window.JEVEXA_SUPABASE_CONFIG;
    const enabled = (action === 'chat' || action === 'content') ? config?.turnstileEnabled : config?.turnstileAuthEnabled;
    if (enabled !== true) return undefined;
    let challenge;
    try {
        challenge = signal
            ? await Promise.race([
                loadTurnstileModule(),
                new Promise((_, reject) => signal.addEventListener('abort',
                    () => reject(turnstileCancelledError()), { once: true }))
            ])
            : await loadTurnstileModule();
    } catch (moduleError) {
        if (isTurnstileCancelled(moduleError)) throw turnstileCancelledError();
        if (signal?.aborted) throw turnstileCancelledError();
        if (action !== 'chat' && action !== 'content') {
            const err = new Error(authTurnstileCopy(options?.context).loadFailed);
            err.code = 'turnstile_module_load';
            err.turnstileStage = 'module-load';
            throw err;
        }
        try {
            challenge = await loadTurnstileModuleWithVisibleRecovery(signal);
        } catch (recoveryError) {
            if (isTurnstileCancelled(recoveryError) || signal?.aborted) {
                throw turnstileCancelledError();
            }
            const err = new Error('Security check could not load. Allow challenges.cloudflare.com (disable ad-blocker for this site), check your connection, then press Retry.');
            err.code = 'turnstile_module_load';
            err.turnstileStage = 'module-load';
            throw err;
        }
    }
    return challenge.requestTurnstileToken(action, signal, options);
}
window.JEVEXA_REQUEST_TURNSTILE = requestTurnstileToken;

window.JEVEXA_CONSUME_CACHED_TURNSTILE_TOKEN = (action = 'chat') => {
    if (window.JEVEXA_SUPABASE_CONFIG?.turnstileEnabled !== true) return undefined;
    return loadedTurnstileModule?.consumeCachedTurnstileToken?.(action);
};

// Prewarm is exact-action: chat surfaces pass 'chat', the Content tool
// passes 'content' — the server rejects a token minted for the other
// action (403 invalid-context), so the action must thread through.
window.JEVEXA_PREWARM_TURNSTILE = async (action = 'chat') => {
    if (window.JEVEXA_SUPABASE_CONFIG?.turnstileEnabled !== true) return;
    try {
        const challenge = await loadTurnstileModule();
        await challenge.prewarmChatTurnstile(action);
    } catch {
        // Silent background prewarm; a real server 403 triggers a single retry.
    }
};

async function authCaptchaOptions(context) {
    const captchaToken = await requestTurnstileToken('auth', undefined, { context });
    return captchaToken ? { captchaToken } : {};
}

const checkoutPattern = /^(?:(lite|pro|max|ultra):(monthly|annual)|pack:(mini|standard|power))$/;
let checkoutFromUrl = new URLSearchParams(location.search).get('checkout');
// A plain /login, /signup, /forgot-password or /reset-password visit (no
// checkout param, no auth callback) is a fresh sign-in, not a checkout
// resume: clear any stale stored intent so an old plan summary never
// surprises the user (M4: it leaked into the reset/forgot dialog). The real
// checkout flow arrives with ?checkout=... and email/OAuth callbacks carry
// their own params, so plan preservation through signup/verification and
// ?checkout= resume are unaffected.
const plainAuthEntry = /^\/(login|signup|forgot-password|reset-password)$/.test(location.pathname)
    && !checkoutPattern.test(checkoutFromUrl)
    && !/[?&#](code|access_token|refresh_token|type)=/.test(location.search + location.hash);
if (plainAuthEntry) {
    checkoutFromUrl = null;
    try { sessionStorage.removeItem('jevexa_resume_checkout'); } catch {}
    try {
        localStorage.removeItem('jevexa_resume_checkout');
        localStorage.removeItem('jevexa_resume_checkout_ts');
    } catch {}
}
if (checkoutPattern.test(checkoutFromUrl)) {
    try { sessionStorage.setItem('jevexa_resume_checkout', checkoutFromUrl); } catch {}
    try {
        localStorage.setItem('jevexa_resume_checkout', checkoutFromUrl);
        localStorage.setItem('jevexa_resume_checkout_ts', String(Date.now()));
    } catch {}
} else {
    // Email-verification links open in a new tab/app where sessionStorage is
    // empty; restore a recent intent from localStorage (24h expiry).
    try {
        const savedIntent = localStorage.getItem('jevexa_resume_checkout');
        const savedTs = Number(localStorage.getItem('jevexa_resume_checkout_ts') || '0');
        if (checkoutPattern.test(savedIntent) && Date.now() - savedTs < 24 * 60 * 60 * 1000) {
            checkoutFromUrl = savedIntent;
            sessionStorage.setItem('jevexa_resume_checkout', savedIntent);
        }
    } catch {}
}
function getAuthEmailRedirectUrl() {
    const base = getCanonicalAuthRedirectUrl();
    return checkoutPattern.test(checkoutFromUrl)
        ? base + '/?checkout=' + encodeURIComponent(checkoutFromUrl)
        : base;
}

// [fix-2026-12-23:checkout-plan-summary:start]
// Whitelist-only catalog: the checkout query param is never rendered directly,
// so a crafted ?checkout= value cannot inject markup into the auth dialog.
// Prices/credits mirror the live pricing page (unchanged 2026-12-23).
const JEVEXA_CHECKOUT_PLAN_CATALOG = Object.freeze({
    lite: Object.freeze({ name: 'Lite', credits: '1,000', monthlyPrice: '$5.00/month', annualPrice: '$48.00/year' }),
    pro: Object.freeze({ name: 'Pro', credits: '3,500', monthlyPrice: '$15.00/month', annualPrice: '$144.00/year' }),
    max: Object.freeze({ name: 'Max', credits: '7,500', monthlyPrice: '$29.00/month', annualPrice: '$278.00/year' }),
    ultra: Object.freeze({ name: 'Ultra', credits: '15,000', monthlyPrice: '$49.00/month', annualPrice: '$470.00/year' })
});
const JEVEXA_CHECKOUT_PACK_CATALOG = Object.freeze({
    mini: Object.freeze({ name: 'Mini Boost', credits: '750', price: '$5.00' }),
    standard: Object.freeze({ name: 'Standard Boost', credits: '2,000', price: '$10.00' }),
    power: Object.freeze({ name: 'Power Boost', credits: '5,500', price: '$25.00' })
});
function getCheckoutPlanSummaryText(intent) {
    const packMatch = /^pack:(mini|standard|power)$/.exec(typeof intent === 'string' ? intent : '');
    if (packMatch) {
        const pack = JEVEXA_CHECKOUT_PACK_CATALOG[packMatch[1]];
        return `${pack.name} — One-time · ${pack.price} · ${pack.credits} top-up credits · no subscription, no auto-renewal`;
    }
    const match = /^(lite|pro|max|ultra):(monthly|annual)$/.exec(typeof intent === 'string' ? intent : '');
    if (!match) return '';
    const plan = JEVEXA_CHECKOUT_PLAN_CATALOG[match[1]];
    if (match[2] === 'annual') {
        return `${plan.name} Plan — Annual · ${plan.annualPrice} · ${plan.credits} credits/month, reset monthly`;
    }
    return `${plan.name} Plan — Monthly · ${plan.monthlyPrice} · ${plan.credits} credits/month, reset monthly`;
}
// [fix-2026-12-23:checkout-plan-summary:end]
function syncAuthCheckoutPlanSummary() {
    const summaryEl = document.getElementById('authCheckoutPlanSummary');
    if (!summaryEl) return;
    // M4: never show a checkout summary inside forgot/recovery views, even
    // when a stored intent survived (e.g. recovery-link landing). The intent
    // itself is kept, so resume after sign-in still works.
    const inRecoveryView = authViewMode === 'forgot' || authViewMode === 'recovery'
        || /^\/(forgot-password|reset-password)$/.test(location.pathname);
    const text = inRecoveryView ? '' : getCheckoutPlanSummaryText(checkoutFromUrl);
    // textContent only (never innerHTML): param-derived data stays inert.
    summaryEl.textContent = text ? `You're signing in to continue checkout: ${text}` : '';
    summaryEl.hidden = !text;
    // Checkout banner adds height: compact the dialog so the Terms
    // checkbox and submit stay visible without modal scrolling.
    summaryEl.closest('.login-box')?.classList.toggle('has-checkout-summary', Boolean(text));
}
window.JEVEXA_GET_CHECKOUT_PLAN_SUMMARY_TEXT = getCheckoutPlanSummaryText;
window.JEVEXA_SYNC_AUTH_CHECKOUT_PLAN_SUMMARY = syncAuthCheckoutPlanSummary;
let resumingCheckout = false;
function resumePolarCheckout() {
    if (resumingCheckout) return true;
    if (initialAuthUrlState.hasRecovery || authViewMode === 'recovery') return false;
    let intent = checkoutFromUrl;
    try { intent ||= sessionStorage.getItem('jevexa_resume_checkout'); } catch {}
    const match = checkoutPattern.exec(intent);
    if (!match) {
        if (document.querySelector('[data-auth-entry]') && /^\/(login|signup)$/.test(location.pathname)) {
            location.replace('/');
            return true;
        }
        return false;
    }
    resumingCheckout = true;
    try { sessionStorage.removeItem('jevexa_resume_checkout'); } catch {}
    try { localStorage.removeItem('jevexa_resume_checkout'); localStorage.removeItem('jevexa_resume_checkout_ts'); } catch {}
    location.replace(match[3] ? '/checkout?pack=' + match[3] + '&resume=1' : '/checkout?plan=' + match[1] + '&cycle=' + match[2] + '&resume=1');
    return true;
}

function getCanonicalAuthRedirectUrl() {
    const host = (window.location.hostname || '').toLowerCase();
    if (host === 'jevexaai.com' || host === 'www.jevexaai.com') {
        return 'https://jevexaai.com';
    }
    if (host.endsWith('.workers.dev')) {
        return `https://${window.location.host}`;
    }
    return window.location.origin;
}
window.JEVEXA_AUTH_REDIRECT_URL = getCanonicalAuthRedirectUrl;

// Both reset entry points share the same cooldown. Never persist an address or token.
class ResetWaitError extends Error {}
const resetDeadlines = new Map();
let resetPending = false;
let resetRetryAfter = 0;
async function authFetch(input, init) {
    const response = await fetch(input, init);
    if (response.status === 429 && new URL(response.url, location.origin).pathname === '/auth/v1/recover') {
        const header = response.headers.get('Retry-After');
        if (header) resetRetryAfter = /^\d+$/.test(header) ? Date.now() + Number(header) * 1000 : Date.parse(header) || 0;
    }
    return response;
}

async function requestPasswordReset(email) {
    if (resetPending) throw new ResetWaitError('Reset request already in progress.');
    resetPending = true;
    try {
        const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(email.trim().toLowerCase()));
        const key = 'jevexa_reset_until_' + Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
        let until = resetDeadlines.get(key) || 0;
        try { until = Math.max(until, Number(localStorage.getItem(key)) || 0); } catch (_) {}
        const wait = () => new ResetWaitError('Too many attempts. Wait at least ' + Math.ceil((until - Date.now()) / 1000) + ' seconds. Check your inbox for the newest link first.');
        if (until > Date.now()) throw wait();
        const options = { redirectTo: getCanonicalAuthRedirectUrl(), ...await authCaptchaOptions('forgot') };
        resetRetryAfter = 0;
        const pause = () => {
            until = Math.max(Date.now() + 60000, resetRetryAfter);
            resetDeadlines.set(key, until);
            try { localStorage.setItem(key, String(until)); } catch (_) {}
        };
        pause();
        const { error } = await withTimeout(supabaseClient.auth.resetPasswordForEmail(email, options),
            12000, 'Password reset request timed out. Check your inbox before retrying.');
        if (error && (error.status === 429 || /rate.limit|too many/i.test([error.code, error.message].join(' ')))) {
            pause();
            throw wait();
        }
        if (error) throw error;
        pause();
    } finally {
        resetPending = false;
    }
}

let supabaseClient = null;
function createSupabaseClientInstance() {
    if (supabaseClient) return supabaseClient;
    const cfg = window.JEVEXA_SUPABASE_CONFIG;
    if (cfg?.url && cfg?.anonKey && typeof window.supabase?.createClient === 'function') {
        try {
            supabaseClient = window.supabase.createClient(cfg.url, cfg.anonKey, {
                global: { fetch: authFetch },
                auth: {
                    persistSession: true,
                    autoRefreshToken: true,
                    detectSessionInUrl: true
                }
            });
            window.supabaseClient = supabaseClient;
            window.JEVEXA_SUPABASE_READY = Boolean(supabaseClient);
        } catch {
            console.error('Supabase client initialization failed.');
        }
    }
    return supabaseClient;
}
createSupabaseClientInstance();
window.JEVEXA_SUPABASE_READY = Boolean(supabaseClient);

/**
 * Race a promise against a deadline so slow networks never stall UI transitions.
 */
function withTimeout(promise, timeoutMs = 4000, errorMessage = 'Operation timed out') {
    let timerId = null;
    const timeoutPromise = new Promise((_, reject) => {
        timerId = setTimeout(() => reject(new Error(errorMessage)), timeoutMs);
    });
    return Promise.race([Promise.resolve(promise), timeoutPromise]).finally(() => {
        if (timerId !== null) clearTimeout(timerId);
    });
}
window.JEVEXA_WITH_TIMEOUT = withTimeout;

async function fetchSessionWithTimeoutAndRetry({ timeoutMs = 4000, maxRetries = 2 } = {}) {
    const client = createSupabaseClientInstance();
    if (!client?.auth?.getSession) {
        return { data: { session: null }, error: new Error('Supabase auth unavailable') };
    }
    let lastError = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
            const res = await withTimeout(client.auth.getSession(), timeoutMs, 'Session check timed out');
            if (!res?.error) return res;
            lastError = res.error;
        } catch (err) {
            lastError = err;
        }
        if (attempt < maxRetries) {
            await new Promise(r => setTimeout(r, 400 * (attempt + 1)));
        }
    }
    return { data: { session: null }, error: lastError };
}
window.JEVEXA_GET_SESSION = fetchSessionWithTimeoutAndRetry;

// Batch B (audit 9/10): session expiry validation + expired-vs-
// unavailable distinction. Optimistic signed-in UI may only be restored
// from a persisted cache younger than 7 days, or a stored Supabase
// session whose access token expired at most 30 days ago WITH a
// refresh token present (verification then decides). Anything older,
// timestamp-less, or expired-without-refresh is stale and cleared —
// never rendered as signed-in at any age.
const PERSISTED_SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const STORED_SESSION_MAX_STALE_MS = 30 * 24 * 60 * 60 * 1000;
window.JEVEXA_LAST_AUTH_FAILURE = null; // 'expired' | 'unavailable' | null

function classifyAuthFailure(error) {
    const status = Number(error?.status) || 0;
    const text = [error?.code, error?.name, error?.message]
        .filter(Boolean).join(' ').toLowerCase();
    if (status === 400 || status === 401 || status === 403
        || /invalid_grant|refresh_token|session_not_found|invalid.*token|token.*expired|jwt expired/.test(text)) {
        return 'expired';
    }
    return 'unavailable'; // network, timeout, 429, 5xx: auth service unreachable
}
window.JEVEXA_CLASSIFY_AUTH_FAILURE = classifyAuthFailure;

function storedSessionExpiryMs(sess) {
    if (Number.isFinite(Number(sess?.expires_at)) && Number(sess.expires_at) > 0) {
        return Number(sess.expires_at) * 1000;
    }
    const token = sess?.access_token;
    if (typeof token === 'string') {
        const parts = token.split('.');
        if (parts.length === 3) {
            try {
                const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
                if (Number.isFinite(Number(payload?.exp))) return Number(payload.exp) * 1000;
            } catch (_) {}
        }
    }
    return null;
}

// r98p session root-cause fix: silent refresh using the STORED refresh
// token (refreshSession() with no argument fails when the SDK in-memory
// session was already dropped, which left stale signed-in UI + Failed).
// Batch B: single-flight (parallel callers share one refresh, so the
// rotating refresh token is never raced), a revision guard (a refresh
// resolving after logout/sign-in change is discarded), and failure
// classification — a definitively invalid refresh clears stale auth,
// a network/timeout failure keeps the stored session for retry and
// only reports 'unavailable'.
let refreshInFlightPromise = null;
window.JEVEXA_REFRESH_SESSION = function refreshStoredSession() {
    if (refreshInFlightPromise) return refreshInFlightPromise;
    refreshInFlightPromise = (async () => {
        const client = createSupabaseClientInstance();
        if (!client?.auth?.refreshSession) {
            window.JEVEXA_LAST_AUTH_FAILURE = 'unavailable';
            return null;
        }
        const startRevision = authStateRevision;
        let refreshToken = null;
        try {
            const storageKey = client.auth.storageKey ||
                'sb-' + new URL(SUPABASE_URL).hostname.split('.')[0] + '-auth-token';
            const saved = JSON.parse(localStorage.getItem(storageKey) || 'null');
            refreshToken = saved?.refresh_token || saved?.currentSession?.refresh_token || null;
        } catch (_) {}
        try {
            const call = refreshToken
                ? client.auth.refreshSession({ refresh_token: refreshToken })
                : client.auth.refreshSession();
            const { data, error } = await withTimeout(call, 8000, 'Session refresh timed out');
            if (logoutInFlightPromise || authStateRevision !== startRevision) {
                return null; // superseded by logout / newer auth state
            }
            if (!error && data?.session?.access_token) {
                window.JEVEXA_LAST_AUTH_FAILURE = null;
                applyAuthState(data.session.user);
                return data.session;
            }
            window.JEVEXA_LAST_AUTH_FAILURE = classifyAuthFailure(error);
            if (window.JEVEXA_LAST_AUTH_FAILURE === 'expired') {
                window.JEVEXA_CLEAR_STALE_AUTH();
            }
        } catch (err) {
            if (!logoutInFlightPromise && authStateRevision === startRevision) {
                window.JEVEXA_LAST_AUTH_FAILURE = classifyAuthFailure(err);
                if (window.JEVEXA_LAST_AUTH_FAILURE === 'expired') {
                    window.JEVEXA_CLEAR_STALE_AUTH();
                }
            }
        }
        return null;
    })().finally(() => { refreshInFlightPromise = null; });
    return refreshInFlightPromise;
};
window.JEVEXA_CLEAR_STALE_AUTH = function clearStaleAuth() {
    authStateRevision += 1;
    clearAllPersistedAuthCaches(false, true);
    applyAuthState(null, { signedOut: true });
    resetPostLogoutUi();
};
// Auth service unreachable: clear the optimistic signed-in UI (never
// leave stale signed-in chrome) but keep the stored refresh token so
// a later retry can restore the session without re-login.
window.JEVEXA_CLEAR_AUTH_UI_UNAVAILABLE = function clearAuthUiUnavailable() {
    authStateRevision += 1;
    applyAuthState(null, { preserveStoredSession: true });
    resetPostLogoutUi();
    const retry = () => { void window.JEVEXA_REFRESH_SESSION(); };
    window.addEventListener('online', retry, { once: true });
    document.addEventListener('visibilitychange', function onVisible() {
        if (document.visibilityState === 'visible') {
            document.removeEventListener('visibilitychange', onVisible);
            retry();
        }
    });
};

/**
 * Read current numeric credit balance from DOM or persisted storage as a safe fallback.
 */
window.JEVEXA_GET_CREDITS_BALANCE = function getLiveCreditsBalance() {
    const candidates = [
        document.getElementById('creditsCount')?.dataset?.rawBalance,
        document.getElementById('creditsCount')?.textContent,
        document.getElementById('settingsBalance')?.textContent
    ];
    for (const raw of candidates) {
        if (typeof raw === 'string') {
            const clean = raw.replace(/,/g, '').trim();
            if (/^\d+(?:\.\d+)?$/.test(clean)) return Number(clean);
        }
    }
    try {
        const stored = localStorage.getItem('jevexa_persisted_credits');
        if (stored && /^\d+(?:\.\d+)?$/.test(stored.trim())) return Number(stored.trim());
    } catch (_) {}
    return null;
};

/**
 * Sanitize engine/model label so raw internal provider model names are never exposed.
 */
window.JEVEXA_SANITIZE_ENGINE_NAME = function sanitizeEngineName(raw, fallback = 'Jevexa Fast') {
    if (typeof raw !== 'string') return fallback;
    const trimmed = raw.trim();
    if (!trimmed) return fallback;
    const lower = trimmed.toLowerCase();
    // r148 display names Fast/Smart/Deep/Expert; old names (Core/Pro/Max/
    // Ultra, Deep Reasoning) stay as input aliases so stored history and
    // old server strings relabel to the new names instead of leaking.
    if (lower === 'lite' || lower === 'core' || lower === 'fast' || /core\s*engine|jevexa\s*(?:lite|core|fast)/i.test(trimmed)) return 'Jevexa Fast';
    if (lower === 'pro' || lower === 'smart' || /pro\s*engine|jevexa\s*(?:pro|smart)/i.test(trimmed)) return 'Jevexa Smart';
    if (lower === 'max' || lower === 'deep' || /deep\s*reasoning|jevexa\s*(?:max|deep)/i.test(trimmed)) return 'Jevexa Deep';
    if (lower === 'ultra' || lower === 'expert' || /ultra\s*reasoning|jevexa\s*(?:ultra|expert)/i.test(trimmed)) return 'Jevexa Expert';
    if (/llama|gpt|claude|gemini|qwen|deepseek|mistral|mixtral|groq|openrouter|anthropic|openai|google\//i.test(lower)) {
        return fallback;
    }
    return trimmed;
};

/**
 * Normalize used & remaining credit fields from any Worker service response.
 */
window.JEVEXA_EXTRACT_CREDIT_USAGE = function extractCreditUsage(payload, options = {}) {
    const parseCreditAmount = (val) => {
        if (typeof val === 'number' && Number.isFinite(val) && val >= 0) return val;
        if (typeof val === 'string' && /^\d+(?:\.\d+)?$/.test(val.trim())) return Number(val.trim());
        return null;
    };
    const usedCandidates = [
        payload?.charged_credits,
        payload?.credits_used,
        payload?.creditsUsed,
        payload?.usedCredits,
        payload?.used_credits,
        payload?.creditsCharged
    ];
    let used = null;
    for (const cand of usedCandidates) {
        const parsed = parseCreditAmount(cand);
        if (parsed !== null) {
            used = parsed;
            break;
        }
    }
    const remCandidates = [
        payload?.remaining_credits,
        payload?.remainingCredits,
        payload?.creditsRemaining,
        payload?.balance
    ];
    let remaining = null;
    for (const cand of remCandidates) {
        const parsed = parseCreditAmount(cand);
        if (parsed !== null) {
            remaining = parsed;
            break;
        }
    }
    // No fallback to the previously displayed balance: it may predate this
    // charge and would present a stale remaining figure as current.
    const tier = typeof payload?.tier === 'string' && payload.tier.trim() ? payload.tier.trim() : null;
    const rawModel = typeof payload?.modelName === 'string' && payload.modelName.trim()
        ? payload.modelName.trim()
        : (typeof payload?.model === 'string' && payload.model.trim() ? payload.model.trim() : null);
    const model = rawModel ? window.JEVEXA_SANITIZE_ENGINE_NAME(rawModel, tier ? window.JEVEXA_SANITIZE_ENGINE_NAME(tier) : 'Jevexa Fast') : null;
    return { used, remaining, tier, model };
};

/**
 * Strip stray raw markdown artifacts like standalone or unclosed `***` without harming valid emphasis.
 */
window.JEVEXA_SANITIZE_MARKDOWN_TEXT = function sanitizeMarkdownText(raw, { keepHr = false } = {}) {
    if (typeof raw !== 'string' || !raw) return '';
    let text = raw.replace(/\r\n?/g, '\n');
    // Normalize ***bold italic*** or ***heading*** -> **text** when used as emphasis/callouts
    text = text.replace(/\*{3}([^*\n]+?)\*{3}/g, '**$1**');
    if (!keepHr) {
        // Remove standalone horizontal-rule lines (***, ---, ___) that often look raw in compact AI replies
        text = text.replace(/^[ \t]*(?:\*{3,}|-{3,}|_{3,})[ \t]*$/gm, '');
    }
    // Remove stray inline triple-asterisks left unclosed (e.g. "Note: *** check" or trailing "***")
    text = text.replace(/(^|\s)\*{3,}(?=\s|$)/gm, '$1');
    text = text.replace(/\*{3,}/g, '');
    // Collapse excessive blank lines created by stripped divider lines
    text = text.replace(/\n{3,}/g, '\n\n');
    return text.trim();
};

/**
 * Render or hide a subtle "Used credit" -> "Remaining credit" footer on any metered service output container.
 */
window.JEVEXA_CLEAR_USED_CREDITS_FOOTER = function clearUsedCreditsFooter(container, elementId = '') {
    const existing = elementId
        ? document.getElementById(elementId)
        : container?.querySelector?.('.service-used-credits-footer');
    if (existing) {
        existing.hidden = true;
        existing.setAttribute('hidden', '');
    }
};

window.JEVEXA_RENDER_USED_CREDITS_FOOTER = function renderUsedCreditsFooter(container, creditsUsed, options = {}) {
    const elId = options.id || '';
    const allowZero = options.allowZero !== false;
    const numericUsed = (creditsUsed === null || creditsUsed === undefined || creditsUsed === '')
        ? NaN
        : Number(creditsUsed);
    if (!container || !Number.isFinite(numericUsed) || (!allowZero && numericUsed <= 0) || numericUsed < 0) {
        window.JEVEXA_CLEAR_USED_CREDITS_FOOTER(container, elId);
        return null;
    }
    let footer = elId ? document.getElementById(elId) : container.querySelector('.service-used-credits-footer');
    if (!footer) {
        footer = document.createElement('div');
        if (elId) footer.id = elId;
        footer.className = options.className ? `service-used-credits-footer ${options.className}` : 'service-used-credits-footer';
        footer.setAttribute('role', 'status');
        footer.setAttribute('aria-live', 'polite');
        const anchor = options.insertBefore ? container.querySelector(options.insertBefore) : null;
        if (anchor && anchor.parentNode === container) {
            container.insertBefore(footer, anchor);
        } else {
            container.appendChild(footer);
        }
    }
    const usedVal = numericUsed;
    footer.dataset.usedCredits = String(usedVal);
    footer.replaceChildren();

    const engineName = options.engineLabel ? String(options.engineLabel) : options.model
        ? window.JEVEXA_SANITIZE_ENGINE_NAME(String(options.model))
        : (options.tier ? window.JEVEXA_SANITIZE_ENGINE_NAME(String(options.tier)) : 'Jevexa Fast');
    const engineSpan = document.createElement('span');
    engineSpan.className = 'used-credits-tier';
    engineSpan.textContent = engineName;
    footer.appendChild(engineSpan);

    const appendPart = (node) => {
        footer.appendChild(document.createTextNode('   '));
        footer.appendChild(node);
    };

    const labelSpan = document.createElement('span');
    labelSpan.className = 'used-credits-label';
    const boltIcon = document.createElement('i');
    boltIcon.className = 'fas fa-bolt';
    boltIcon.setAttribute('aria-hidden', 'true');
    const usedStrong = document.createElement('strong');
    usedStrong.textContent = String(usedVal);
    labelSpan.append(boltIcon, document.createTextNode(' Used credit: '), usedStrong);
    appendPart(labelSpan);

    let remVal = null;
    if (options.remaining !== null && options.remaining !== undefined && options.remaining !== '') {
        const parsedRem = Number(options.remaining);
        if (Number.isFinite(parsedRem) && parsedRem >= 0) remVal = parsedRem;
    } else if (options.fallbackToLiveBalance !== false) {
        remVal = window.JEVEXA_GET_CREDITS_BALANCE?.() ?? null;
    }

    if (Number.isFinite(remVal) && remVal >= 0) {
        footer.dataset.remainingCredits = String(remVal);
        const remSpan = document.createElement('span');
        remSpan.className = 'used-credits-rem';
        const remStrong = document.createElement('strong');
        remStrong.textContent = window.JEVEXA_FORMAT_CREDITS(remVal);
        remSpan.append(document.createTextNode('Remaining credit: '), remStrong);
        appendPart(remSpan);
    } else {
        delete footer.dataset.remainingCredits;
    }

    if (options.note) {
        const noteSpan = document.createElement('span');
        noteSpan.className = 'used-credits-meta';
        noteSpan.textContent = String(options.note);
        appendPart(noteSpan);
    }

    footer.hidden = false;
    footer.removeAttribute('hidden');
    return footer;
};
// M11: a Supabase CDN failure used to be silent (the onerror flag in
// index.html had no reader), leaving dead auth buttons. Surface a clear
// banner and visibly disable the auth actions that cannot work; guest
// tools are unaffected and stay usable.
function hasCachedSignedInSession() {
    try {
        const cached = JSON.parse(localStorage.getItem('jevexa_persisted_session') || 'null');
        if (cached?.user?.id) return true;
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key && key.startsWith('sb-') && key.endsWith('-auth-token')) {
                const parsed = JSON.parse(localStorage.getItem(key) || 'null');
                if ((parsed?.currentSession || parsed)?.user?.id) return true;
            }
        }
    } catch (_) {}
    return false;
}

function surfaceSupabaseUnavailable() {
    const cdnFailed = window.__jevexaSupabaseCdnFailed === true;
    if (cdnFailed) document.documentElement.dataset.supabaseCdnFailed = 'true';
    // Sign-in fix: never show "sign-in could not load" next to a
    // signed-in header. With a cached session the honest, consistent
    // message is a connection problem with the saved account view kept.
    const cachedSignedIn = hasCachedSignedInSession();
    const message = cachedSignedIn
        ? 'Connection problem — showing your saved account view. Guest tools still work; refresh to reconnect sign-in.'
        : (cdnFailed
            ? 'Sign-in is taking longer than usual to load. Guest tools still work — we will keep retrying in the background, or refresh to try again.'
            : 'Service temporarily unavailable. Please refresh or try again shortly.');
    const configError = document.getElementById('appConfigError');
    if (configError) {
        configError.textContent = message;
        configError.hidden = false;
    }
    ['authSubmitButton', 'authGoogleBtn', 'authGithubBtn', 'forgotResetSubmit']
        .forEach(id => {
            const button = document.getElementById(id);
            if (!button) return;
            button.disabled = true;
            button.setAttribute('aria-disabled', 'true');
            button.title = message;
        });
    document.querySelectorAll('#passwordRecoveryForm button[type="submit"]')
        .forEach(button => {
            button.disabled = true;
            button.setAttribute('aria-disabled', 'true');
            button.title = message;
        });
    return message;
}

// Silent recovery: reload config + Supabase CDN with fresh URLs, then
// create the client. Success hides the banner; a single guarded reload
// restores the full auth init flow (skipped when a draft is typed, so
// user input is never lost).
let supabaseRecoveryInFlight = null;
function loadScriptOnce(src, integrity) {
    return new Promise(resolve => {
        const el = document.createElement('script');
        el.src = src;
        if (integrity) { el.integrity = integrity; el.crossOrigin = 'anonymous'; }
        const timer = setTimeout(() => { el.remove(); resolve(false); }, 6000);
        el.onload = () => { clearTimeout(timer); resolve(true); };
        el.onerror = () => { clearTimeout(timer); el.remove(); resolve(false); };
        document.head.appendChild(el);
    });
}
async function attemptSupabaseRecovery() {
    if (window.JEVEXA_SUPABASE_READY) return true;
    if (supabaseRecoveryInFlight) return supabaseRecoveryInFlight;
    supabaseRecoveryInFlight = (async () => {
        for (let attempt = 0; attempt < 2; attempt++) {
            if (attempt) await new Promise(r => setTimeout(r, 1200 * attempt));
            if (!window.JEVEXA_SUPABASE_CONFIG?.url) {
                await loadScriptOnce('/config.js?retry=' + Date.now());
            }
            if (typeof window.supabase?.createClient !== 'function') {
                // A-06: two independent CDNs for the same pinned build, so a
                // single CDN outage/block cannot take sign-in down. The SRI
                // hash pins the exact bytes whichever CDN serves them.
                const integrity = 'sha384-FwcSWLQVADltHPNUvAcFYVAWQOxfo21+ooyn1d4/w2k41CctUzs4Fn9o3nO11RE7';
                const loaded = await loadScriptOnce(
                    'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.1/dist/umd/supabase.js?retry=' + Date.now(),
                    integrity
                ) || await loadScriptOnce(
                    'https://unpkg.com/@supabase/supabase-js@2.120.1/dist/umd/supabase.js',
                    integrity
                );
                void loaded;
            }
            if (createSupabaseClientInstance()) {
                window.__jevexaSupabaseCdnFailed = false;
                const configError = document.getElementById('appConfigError');
                if (configError) configError.hidden = true;
                ['authSubmitButton', 'authGoogleBtn', 'authGithubBtn', 'forgotResetSubmit']
                    .forEach(id => {
                        const button = document.getElementById(id);
                        if (button) { button.disabled = false; button.removeAttribute('aria-disabled'); button.removeAttribute('title'); }
                    });
                const hasDraft = Array.from(document.querySelectorAll('textarea, input[type="text"]'))
                    .some(el => el.value && el.value.trim().length > 0);
                let lastReload = 0;
                try { lastReload = Number(sessionStorage.getItem('jevexa_auth_recovery_reload') || 0); } catch (_) {}
                if (!hasDraft && Date.now() - lastReload > 60000) {
                    try { sessionStorage.setItem('jevexa_auth_recovery_reload', String(Date.now())); } catch (_) {}
                    window.location.reload();
                }
                return true;
            }
        }
        return false;
    })().finally(() => { supabaseRecoveryInFlight = null; });
    return supabaseRecoveryInFlight;
}
window.JEVEXA_ATTEMPT_SUPABASE_RECOVERY = attemptSupabaseRecovery;

if (!window.JEVEXA_SUPABASE_READY) {
    if (isStaticPreview) {
        const previewNotice = document.getElementById('staticPreviewNotice');
        if (previewNotice) { previewNotice.textContent = 'Run the local Worker to use account features.'; previewNotice.hidden = false; }
    } else {
        // Silent retry first; banner only if recovery cannot restore it.
        attemptSupabaseRecovery().then(recovered => {
            if (!recovered && !window.JEVEXA_SUPABASE_READY) {
                surfaceSupabaseUnavailable();
                console.error('JEVEXA account features are temporarily unavailable.');
            }
        });
        window.addEventListener('online', () => { attemptSupabaseRecovery(); });
    }
}

function showSupabaseUnavailable() {
    if (isStaticPreview) {
        const previewNotice = document.getElementById('staticPreviewNotice');
        if (previewNotice) { previewNotice.textContent = 'Run the local Worker to use account features.'; previewNotice.hidden = false; }
        showAuthMessage('Account features are temporarily unavailable. Please try again later.');
        return;
    }
    showAuthMessage(surfaceSupabaseUnavailable());
}
// ===== JEVEXA THEME SYSTEM =====

function applyJevexaTheme(theme) {
    const root = document.documentElement;

    let resolvedTheme = theme;

    if (theme === 'system') {
        resolvedTheme = window.matchMedia('(prefers-color-scheme: dark)').matches
            ? 'dark'
            : 'light';
    }

    root.setAttribute('data-jevexa-theme', resolvedTheme);
    try { localStorage.setItem('jevexaTheme', theme); } catch (_) { /* theme applies this session */ }
    if (!window.__jevexaSystemThemeBound && typeof window.matchMedia === 'function') {
        window.__jevexaSystemThemeBound = true;
        window.matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => {
            if ((localStorage.getItem('jevexaTheme') || 'dark') === 'system') applyJevexaTheme('system');
        });
    }
}

function initializeJevexaTheme() {
    const savedTheme = localStorage.getItem('jevexaTheme') || 'dark';
    applyJevexaTheme(savedTheme);
}

initializeJevexaTheme();
let isSignupMode = false;
let authBusy = false;
let currentUser = null;
// r126: credits.js (lazy-loaded, separate script) reads/writes
// window.currentUser for account personalization sync, language
// metadata healing and confirmed-user checks — but a top-level `let`
// never creates a window property, so every one of those paths was
// dead and chat language never reached account metadata. Mirror the
// lexical binding onto window with an accessor so both stay in sync
// whichever side assigns. Confirmed-only: currentUser is seeded from
// persisted storage before verification, and the credits.js guards
// mean "confirmed signed-in user" — an unconfirmed seeded user must
// still read as null through window.currentUser (r120 stale-uid rule).
let authConfirmedUserId = null;
try {
    Object.defineProperty(window, 'currentUser', {
        configurable: true,
        enumerable: true,
        get() {
            return (currentUser?.id && currentUser.id === authConfirmedUserId)
                ? currentUser : null;
        },
        set(value) { currentUser = value || null; }
    });
} catch (_) { /* window.currentUser stays unset; lexical still works */ }
let authStateRevision = 0;
let previousLoginFocus = null;
let logoutInFlightPromise = null;
let authCreditsAbortController = null;

const initialAuthUrlState = (() => {
    try {
        const hash = String(window.location.hash || '');
        const search = String(window.location.search || '');
        const hashParams = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);
        const searchParams = new URLSearchParams(search);
        const errCode = hashParams.get('error_code') || searchParams.get('error_code') || '';
        const err = hashParams.get('error') || searchParams.get('error') || '';
        const errDesc = hashParams.get('error_description') || searchParams.get('error_description') || '';
        const type = hashParams.get('type') || searchParams.get('type') || '';
        return {
            hasRecovery: type === 'recovery' && !err && !errCode && hashParams.has('access_token'),
            error: err || errCode ? { error: err, errorCode: errCode, description: errDesc } : null
        };
    } catch (_) {
        return { hasRecovery: false, error: null };
    }
})();

function getPersistedSession() {
    const now = Date.now();
    try {
        const cached = localStorage.getItem('jevexa_persisted_session');
        if (cached) {
            const parsed = JSON.parse(cached);
            const ts = Number(parsed?.timestamp) || 0;
            const age = now - ts;
            if (parsed?.user?.id && ts > 0 && age >= -60_000
                && age < PERSISTED_SESSION_MAX_AGE_MS) {
                return parsed;
            }
            if (parsed?.user?.id) {
                // Stale/timestamp-less cache: never render signed-in.
                try { localStorage.removeItem('jevexa_persisted_session'); } catch (_) {}
            }
        }
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key && key.startsWith('sb-') && key.endsWith('-auth-token')) {
                const val = localStorage.getItem(key);
                if (val) {
                    const parsed = JSON.parse(val);
                    const sess = parsed?.currentSession || parsed;
                    const user = sess?.user;
                    if (!user?.id) continue;
                    const expiryMs = storedSessionExpiryMs(sess);
                    const hasRefresh = Boolean(sess?.refresh_token);
                    if (expiryMs !== null && expiryMs <= now) {
                        // Expired access token: optimistic UI only when a
                        // refresh token exists and expiry is recent;
                        // verification/refresh then decides for real.
                        if (!hasRefresh || now - expiryMs > STORED_SESSION_MAX_STALE_MS) {
                            try { localStorage.removeItem(key); } catch (_) {}
                            continue;
                        }
                        return { user, session: sess, needsRefresh: true };
                    }
                    if (expiryMs === null && !hasRefresh) continue;
                    return { user, session: sess };
                }
            }
        }
    } catch (_) {}
    return null;
}

const earlyPersistedAuth = getPersistedSession();
if (earlyPersistedAuth?.user) {
    currentUser = earlyPersistedAuth.user;
}

let authViewMode = 'login'; // 'login' | 'signup' | 'forgot' | 'recovery'

function showLoginModal() {
    closeChatMenusBehindModal();
    const modal = document.getElementById('loginModal');
    if (!modal) return;
    syncAuthCheckoutPlanSummary();
    if (!modal.classList.contains('open')) {
        previousLoginFocus = document.activeElement;
        window.__jevexaScrollY = window.scrollY;
    }
    modal.classList.add('open');
    document.body.classList.add('login-open');
    document.documentElement.classList.add('login-open');
    window.requestAnimationFrame(() => {
        if (authViewMode === 'forgot') {
            document.getElementById('forgotResetEmail')?.focus({ preventScroll: true });
        } else if (authViewMode === 'recovery') {
            document.getElementById('recoveryNewPassword')?.focus({ preventScroll: true });
        } else {
            document.getElementById(isSignupMode ? 'signupName' : 'loginEmail')?.focus({ preventScroll: true });
        }
    });
}

function openLogin() {
    if (currentUser) {
        closeLogin();
        return;
    }
    if (isSignupMode) {
        isSignupMode = false;
        syncAuthModeUI();
    } else if (authViewMode !== 'login') {
        authViewMode = 'login';
        syncAuthModeUI();
    }
    clearAuthMessage();
    showLoginModal();
}

function closeLogin(clearPending = false) {
    if (clearPending && typeof getAndClearPendingServiceIntent === 'function') {
        getAndClearPendingServiceIntent();
    }
    const modal = document.getElementById('loginModal');
    const savedY = typeof window.__jevexaScrollY === 'number' ? window.__jevexaScrollY : null;
    if (modal) {
        modal.classList.remove('open');
        document.body.classList.remove('login-open');
        document.documentElement.classList.remove('login-open');
        document.body.style.top = '';
        if (savedY !== null && Math.abs(window.scrollY - savedY) > 2) {
            try { window.scrollTo({ top: savedY, left: 0, behavior: 'instant' }); } catch (_) { window.scrollTo(0, savedY); }
        }
        const pw = document.getElementById('loginPassword');
        if (pw) pw.value = '';
        const email = document.getElementById('loginEmail');
        if (email) email.value = '';
        const confirmPw = document.getElementById('signupConfirmPassword');
        if (confirmPw) confirmPw.value = '';
        const name = document.getElementById('signupName');
        if (name) name.value = '';
        const resetEmail = document.getElementById('forgotResetEmail');
        if (resetEmail) resetEmail.value = '';
        const recNewPw = document.getElementById('recoveryNewPassword');
        if (recNewPw) recNewPw.value = '';
        modal.querySelectorAll('input[type="text"][id*="assword"]').forEach(el => { el.type = 'password'; });
        const recConfirmPw = document.getElementById('recoveryConfirmPassword');
        if (recConfirmPw) recConfirmPw.value = '';
        const forgotStatus = document.getElementById('forgotResetStatus');
        if (forgotStatus) { forgotStatus.hidden = true; forgotStatus.textContent = ''; forgotStatus.dataset.state = ''; }
        const recStatus = document.getElementById('passwordRecoveryStatus');
        if (recStatus) { recStatus.hidden = true; recStatus.textContent = ''; recStatus.dataset.state = ''; }
        const err = document.getElementById('loginError');
        if (err) { err.textContent = ''; err.style.display = 'none'; }
        clearAuthMessage();
        authViewMode = isSignupMode ? 'signup' : 'login';
        syncAuthModeUI();
        if (typeof window.__jevexaAuthBaseTitle === 'string' && window.__jevexaAuthBaseTitle) {
            document.title = window.__jevexaAuthBaseTitle;
            window.__jevexaAuthBaseTitle = null;
        } else if (typeof window.updateClientSeoForRoute === 'function') {
            window.updateClientSeoForRoute(window.location.pathname);
        }
        modal.querySelectorAll('.login-submit').forEach(btn => {
            btn.disabled = false;
            btn.classList.remove('loading');
        });
        if (previousLoginFocus instanceof HTMLElement && previousLoginFocus.isConnected) {
            previousLoginFocus.focus({ preventScroll: true });
        }
        previousLoginFocus = null;
    }
    if (document.querySelector('[data-auth-entry]')) {
        if (clearPending) {
            checkoutFromUrl = null;
            try { sessionStorage.removeItem('jevexa_resume_checkout'); } catch {}
            history.replaceState(null, '', location.pathname);
        }
        return;
    }
    if (window.location.pathname === '/login' || window.location.pathname === '/signup' || window.location.pathname === '/forgot-password' || window.location.pathname === '/reset-password') {
        try {
            window.history.replaceState(null, '', '/');
        } catch (_) {}
    }
}

document.querySelector('[data-auth-entry]')?.addEventListener('click', event => openAuthModal(event.currentTarget.dataset.authEntry));
const loginModalBackdropTarget = document.getElementById('loginModal');
if (loginModalBackdropTarget) {
    window.JEVEXA_SAFE_INTERACTION.bind(loginModalBackdropTarget, 'click', event => {
        if (event.target === loginModalBackdropTarget) {
            closeLogin();
            getAndClearPendingServiceIntent();
        }
    }, { matches: event => event.target === loginModalBackdropTarget, getKey: () => loginModalBackdropTarget });
}

document.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
        const accountBackdrop = document.getElementById('jevexaAccountBackdrop');
        if (accountBackdrop && accountBackdrop.style.display !== 'none') {
            accountBackdrop.style.display = 'none';
        }
        const profilePanel = document.getElementById('jevexaProfilePanel');
        if (profilePanel && (profilePanel.classList.contains('open') || profilePanel.style.display !== 'none')) {
            const wasInside = profilePanel.contains(document.activeElement);
            profilePanel.classList.remove('open');
            profilePanel.style.display = 'none';
            const toggleBtn = document.getElementById('jevexaAccountUI')?.querySelector('.jevexa-account-toggle');
            toggleBtn?.setAttribute('aria-expanded', 'false');
            if (wasInside) toggleBtn?.focus({ preventScroll: true });
        }
    }
    const modal = document.getElementById('loginModal');
    if (!modal?.classList.contains('open')) return;
    if (event.key === 'Escape') {
        event.preventDefault();
        closeLogin(true);
        return;
    }
    if (event.key !== 'Tab') return;
    const focusable = [...modal.querySelectorAll('button:not(:disabled), a[href], input:not(:disabled)')]
        .filter(element => element.getClientRects().length > 0);
    if (!focusable.length) {
        event.preventDefault();
        modal.focus();
        return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
    }
});

document.addEventListener('submit', event => {
    if (event.target.matches('#authForm')) {
        event.preventDefault();
        void handleAuthSubmit();
    }
});

function getFriendlyAuthError(error, action = 'login') {
    if (error instanceof ResetWaitError) return error.message;
    if (isTurnstileCancelled(error)) {
        return authTurnstileCopy(action === 'reset' ? 'forgot' : action).cancelled;
    }
    if (error?.message?.startsWith('Security check ')) return error.message;
    const message = String(error?.message || error?.description || '').toLowerCase();
    const code = String(error?.code || error?.errorCode || '').toLowerCase();
    const status = Number(error?.status || 0);

    if (status === 429 || message.includes('rate limit') || message.includes('too many') || message.includes('over_email_send_rate_limit')) {
        return 'Too many attempts. Please wait a moment and try again.';
    }
    if (message.includes('timed out') || message.includes('timeout') || error?.name === 'AbortError') {
        return 'Request timed out. Please check your internet connection and try again.';
    }
    if (code === 'otp_expired' || message.includes('otp_expired') || message.includes('token has expired') || message.includes('link is invalid') || message.includes('expired')) {
        return 'This link has expired or was already used. Return to the tab where you first opened it. If needed, request one new link and open only the latest email.';
    }
    if (message.includes('auth session missing') || message.includes('session_not_found')) {
        return 'Your reset session expired. Please request a new password reset link.';
    }
    if (message.includes('different from the old password') || code === 'same_password') {
        return 'Your new password must be different from your current password.';
    }
    if (message.includes('provider is not enabled') || message.includes('validation_failed')) {
        return 'This sign-in method is not enabled yet. Please use email login.';
    }
    if (message.includes('signups not allowed') || message.includes('signup is disabled')) {
        return 'New account registration is currently disabled. Please contact support.';
    }

    if (message.includes('invalid login credentials')) {
        return 'Incorrect email or password. Please try again.';
    }

    if (message.includes('email not confirmed')) {
        return 'Please verify your email before logging in. Check your inbox and spam folder.';
    }

    if (message.includes('user already registered') || message.includes('already registered')) {
        return 'An account with this email already exists. Try logging in.';
    }

    if (message.includes('invalid email')) {
        return 'Please enter a valid email address.';
    }

    if (message.includes('password should be at least') || code === 'weak_password' || message.includes('password')) {
        if (action === 'signup' || action === 'recovery') return 'Password must be at least 8 characters.';
    }

    if (message.includes('network') || message.includes('fetch') || message.includes('offline')) {
        return 'Connection problem. Please check your internet and try again.';
    }

    if (action === 'signup') {
        return 'We could not create your account. Please try again later.';
    }
    if (action === 'reset') {
        return 'Could not send reset email right now. Please try again shortly.';
    }
    if (action === 'recovery') {
        return 'Could not update your password. Please request a fresh reset link.';
    }

    return 'Something went wrong. Please try again later.';
}

function setAuthButtonLoading(loading, text = '') {
    const button = document.getElementById('authSubmitButton');
    if (button) {
        button.disabled = loading;
        button.classList.toggle('loading', loading);
        button.setAttribute('aria-busy', String(loading));
        button.innerHTML = loading
            ? `<span class="auth-spinner" aria-hidden="true"></span>${text}`
            : (isSignupMode ? 'Create Account <span>→</span>' : 'Login to JEVEXA <span>→</span>');
    }
    document.querySelectorAll('.social-login').forEach(b => {
        b.disabled = loading;
        b.classList.toggle('disabled', loading);
    });
    const modeToggle = document.getElementById('authModeToggle');
    if (modeToggle) modeToggle.style.pointerEvents = loading ? 'none' : '';
}

function clearAuthFields() {
    const name = document.getElementById('signupName');
    const email = document.getElementById('loginEmail');
    const password = document.getElementById('loginPassword');

    if (name) name.value = '';
    if (email) email.value = '';
    if (password) password.value = '';
}

function showAuthMessage(message, type = 'error') {
    // 'info' (e.g. security-check cancelled) is neutral inline only —
    // no toast, no red error styling; typed details stay in the form.
    if (type !== 'info') showToast(message);

    const formArea = document.querySelector('.login-form-area');
    if (!formArea) return;

    let box = document.getElementById('authInlineMessage');
    if (!box) {
        box = document.createElement('div');
        box.id = 'authInlineMessage';
        box.setAttribute('role', 'alert');
        box.style.cssText = `
            margin: 12px 0 0;
            padding: 11px 13px;
            border-radius: 12px;
            font-size: 13px;
            line-height: 1.45;
            border: 1px solid rgba(255,255,255,.12);
            background: rgba(255,255,255,.05);
        `;
        const submit = document.getElementById('authSubmitButton');
        submit?.insertAdjacentElement('afterend', box);
    }

    box.textContent = message;
    box.dataset.type = type;
    box.setAttribute('role', type === 'info' ? 'status' : 'alert');
    box.style.borderColor = type === 'success'
        ? 'rgba(52,211,153,.35)'
        : type === 'info' ? 'rgba(148,163,184,.4)' : 'rgba(248,113,113,.35)';
    box.style.color = type === 'success' ? '#6ee7b7'
        : type === 'info' ? 'inherit' : '#fca5a5';
}

function setFieldError(inputId, errorId, message) {
    const inputEl = document.getElementById(inputId);
    const errEl = document.getElementById(errorId);
    if (inputEl) {
        inputEl.setAttribute('aria-invalid', message ? 'true' : 'false');
        inputEl.closest('.login-input-wrapper')?.classList.toggle('has-error', Boolean(message));
    }
    if (errEl) {
        errEl.textContent = message || '';
        errEl.hidden = !message;
    }
    // Show the password rule once: hide the static hint while an error shows.
    if (inputId === 'loginPassword') {
        const rules = document.getElementById('signupPasswordRules');
        if (rules && message) rules.hidden = true;
        else if (rules && isSignupMode) rules.hidden = false;
    }
}

function clearAllFieldErrors() {
    setFieldError('signupName', 'signupNameError', '');
    setFieldError('loginEmail', 'loginEmailError', '');
    setFieldError('loginPassword', 'loginPasswordError', '');
    setFieldError('forgotResetEmail', 'forgotResetEmailError', '');
    setFieldError('recoveryNewPassword', 'recoveryNewPasswordError', '');
    setFieldError('recoveryConfirmPassword', 'recoveryConfirmPasswordError', '');
}

function validateAuthField(fieldId) {
    const el = document.getElementById(fieldId);
    if (!el) return true;
    const val = el.value;
    if (fieldId === 'signupName') {
        if (!isSignupMode) { setFieldError('signupName', 'signupNameError', ''); return true; }
        const trimmed = val.trim();
        if (!trimmed) { setFieldError('signupName', 'signupNameError', 'Please enter your full name.'); return false; }
        if (trimmed.length < 2) { setFieldError('signupName', 'signupNameError', 'Name must be at least 2 characters.'); return false; }
        setFieldError('signupName', 'signupNameError', '');
        return true;
    }
    if (fieldId === 'loginEmail') {
        const trimmed = val.trim();
        if (!trimmed) { setFieldError('loginEmail', 'loginEmailError', 'Please enter your email address.'); return false; }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) { setFieldError('loginEmail', 'loginEmailError', 'Please enter a valid email address (e.g. you@company.com).'); return false; }
        setFieldError('loginEmail', 'loginEmailError', '');
        return true;
    }
    if (fieldId === 'loginPassword') {
        if (!val) { setFieldError('loginPassword', 'loginPasswordError', isSignupMode ? 'Please create a password.' : 'Please enter your password.'); return false; }
        if (isSignupMode && val.length < 8) { setFieldError('loginPassword', 'loginPasswordError', 'Password must be at least 8 characters.'); return false; }
        if (isSignupMode && !val.trim()) { setFieldError('loginPassword', 'loginPasswordError', 'Password cannot be only spaces.'); return false; }
        setFieldError('loginPassword', 'loginPasswordError', '');
        if (isSignupMode) {
            const confirmVal = document.getElementById('signupConfirmPassword')?.value || '';
            if (confirmVal) validateAuthField('signupConfirmPassword');
        }
        return true;
    }
    if (fieldId === 'signupConfirmPassword') {
        if (!isSignupMode) { setFieldError('signupConfirmPassword', 'signupConfirmPasswordError', ''); return true; }
        const passVal = document.getElementById('loginPassword')?.value || '';
        if (!val) { setFieldError('signupConfirmPassword', 'signupConfirmPasswordError', 'Please confirm your password.'); return false; }
        if (val !== passVal) { setFieldError('signupConfirmPassword', 'signupConfirmPasswordError', 'Passwords do not match.'); return false; }
        setFieldError('signupConfirmPassword', 'signupConfirmPasswordError', '');
        return true;
    }
    if (fieldId === 'signupTermsConsent') {
        const err = document.getElementById('signupTermsError');
        if (isSignupMode && !el.checked) {
            if (err) { err.textContent = 'Please accept the Terms of Service and Privacy Policy to continue.'; err.hidden = false; }
            return false;
        }
        if (err) { err.textContent = ''; err.hidden = true; }
        return true;
    }
    return true;
}

document.addEventListener('change', event => {
    if (event.target?.id === 'signupTermsConsent') {
        validateAuthField('signupTermsConsent');
    }
});

document.addEventListener('click', event => {
    const toggleBtn = event.target?.closest?.('#confirmPasswordToggle');
    if (!toggleBtn) return;
    const confirmInput = document.getElementById('signupConfirmPassword');
    if (!confirmInput) return;
    const show = confirmInput.type === 'password';
    confirmInput.type = show ? 'text' : 'password';
    toggleBtn.setAttribute('aria-pressed', String(show));
    toggleBtn.setAttribute('aria-label', show ? 'Hide confirm password' : 'Show confirm password');
    const icon = toggleBtn.querySelector('i');
    if (icon) icon.className = show ? 'fas fa-eye-slash' : 'fas fa-eye';
});

document.addEventListener('focusout', event => {
    const id = event.target?.id;
    if (id === 'signupName' || id === 'loginEmail' || id === 'loginPassword' || id === 'signupConfirmPassword') {
        validateAuthField(id);
    }
});
document.addEventListener('input', event => {
    const id = event.target?.id;
    if (id === 'signupName' || id === 'loginEmail' || id === 'loginPassword' || id === 'signupConfirmPassword') {
        const errEl = document.getElementById(`${id}Error`);
        if (errEl && !errEl.hidden) validateAuthField(id);
    }
});

function clearAuthMessage() {
    document.getElementById('authInlineMessage')?.remove();
    clearAllFieldErrors();
}

function isBrowserOfflineForAuth() {
    if (window.JEVEXA_CONNECTIVITY?.isOnline) {
        return !window.JEVEXA_CONNECTIVITY.isOnline();
    }
    return typeof navigator !== 'undefined' && navigator.onLine === false;
}

async function ensureAccountWalletProvisioned(session = null) {
    try {
        let token = session?.access_token || null;
        if (!token && supabaseClient?.auth?.getSession) {
            const res = await withTimeout(supabaseClient.auth.getSession(), 3500, 'Session read timed out').catch(() => null);
            token = res?.data?.session?.access_token || null;
        }
        if (!token) return null;
        const controller = new AbortController();
        const tid = setTimeout(() => controller.abort(), 5000);
        try {
            const resp = await fetch('/api/auth/bootstrap', {
                method: 'POST',
                // F-03: store the HttpOnly session cookie the worker mirrors
                // at bootstrap; same-origin API calls then authenticate by
                // cookie even if localStorage is cleared (dual-read).
                credentials: 'include',
                signal: controller.signal,
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`
                }
            });
            if (!resp.ok) return null;
            const payload = await resp.json().catch(() => null);
            if (payload && Number.isFinite(Number(payload.balance))) {
                // r179: a queued welcome (daily cap) still means signup
                // succeeded — show the pending countdown banner and let
                // the caller continue exactly as before.
                window.JEVEXA_WELCOME?.handleBootstrap?.(payload);
                return {
                    balance: Math.max(0, Number(payload.balance)),
                    plan: typeof payload.plan === 'string' && payload.plan.trim() ? payload.plan.trim().toLowerCase() : 'free',
                    status: payload.welcome?.status || payload.status || null,
                    welcome: payload.welcome || null,
                    reset_at: payload.reset_at || null
                };
            }
        } finally {
            clearTimeout(tid);
        }
    } catch (_) {}
    return null;
}

async function loginWithGoogle() {
    if (authBusy) return;
    clearAuthMessage();
    if (isBrowserOfflineForAuth()) {
        showAuthMessage('You are currently offline. Please check your internet connection and try again.');
        return;
    }
    if (!createSupabaseClientInstance()) return showSupabaseUnavailable();
    authBusy = true;
    setAuthButtonLoading(true, 'Connecting to Google...');
    try {
        const { error } = await withTimeout(
            supabaseClient.auth.signInWithOAuth({
                provider: 'google',
                options: { redirectTo: getCanonicalAuthRedirectUrl() }
            }),
            12000,
            'Google sign-in timed out. Please try again.'
        );
        if (error) {
            console.error('Google login error:', error);
            showAuthMessage(getFriendlyAuthError(error, 'login'));
        }
    } catch (error) {
        console.error('Google login request failed:', error);
        showAuthMessage(getFriendlyAuthError(error, 'login'));
    } finally {
        authBusy = false;
        setAuthButtonLoading(false);
    }
}

async function loginWithGithub() {
    if (authBusy) return;
    clearAuthMessage();
    if (isBrowserOfflineForAuth()) {
        showAuthMessage('You are currently offline. Please check your internet connection and try again.');
        return;
    }
    if (!createSupabaseClientInstance()) return showSupabaseUnavailable();
    authBusy = true;
    setAuthButtonLoading(true, 'Connecting to GitHub...');
    try {
        const { error } = await withTimeout(
            supabaseClient.auth.signInWithOAuth({
                provider: 'github',
                options: { redirectTo: getCanonicalAuthRedirectUrl() }
            }),
            12000,
            'GitHub sign-in timed out. Please try again.'
        );
        if (error) {
            console.error('GitHub login error:', error);
            showAuthMessage(getFriendlyAuthError(error, 'login'));
        }
    } catch (error) {
        console.error('GitHub login request failed:', error);
        showAuthMessage(getFriendlyAuthError(error, 'login'));
    } finally {
        authBusy = false;
        setAuthButtonLoading(false);
    }
}

async function loginWithEmail() {
    if (authBusy) return;
    if (!createSupabaseClientInstance()) return showSupabaseUnavailable();

    const email = document.getElementById('loginEmail')?.value.trim() || '';
    const password = document.getElementById('loginPassword')?.value || '';

    clearAuthMessage();

    const emailOk = validateAuthField('loginEmail');
    const passOk = validateAuthField('loginPassword');
    if (!emailOk) {
        document.getElementById('loginEmail')?.focus();
        return;
    }
    if (!passOk) {
        document.getElementById('loginPassword')?.focus();
        return;
    }
    if (isBrowserOfflineForAuth()) {
        showAuthMessage('You are currently offline. Please check your internet connection to sign in.');
        return;
    }

    authBusy = true;
    const submitRev = authStateRevision;
    setAuthButtonLoading(true, 'Signing in...');

    try {
        const captcha = await authCaptchaOptions('login');
        if (authStateRevision !== submitRev || logoutInFlightPromise) return;
        const { data, error } = await withTimeout(
            supabaseClient.auth.signInWithPassword({
                email,
                password,
                options: captcha
            }),
            15000,
            'Sign-in request timed out. Please check your internet connection and try again.'
        );

        if (authStateRevision !== submitRev || logoutInFlightPromise) {
            return;
        }

        if (error) {
            console.error('Email login error:', error);
            const msg = getFriendlyAuthError(error, 'login');
            showAuthMessage(msg);
            if (/confirm|verif/i.test(error.message || '') && email) {
                const loginErrEl = document.getElementById('authInlineMessage');
                if (loginErrEl && !loginErrEl.querySelector('[data-resend-verify]')) {
                    const resendBtn = document.createElement('button');
                    resendBtn.type = 'button';
                    resendBtn.dataset.resendVerify = 'true';
                    resendBtn.className = 'btn btn-ghost btn-sm';
                    resendBtn.style.marginTop = '8px';
                    resendBtn.textContent = 'Resend verification email';
                    resendBtn.addEventListener('click', async () => {
                        resendBtn.disabled = true;
                        resendBtn.textContent = 'Sending…';
                        try {
                            const { error: resendErr } = await supabaseClient.auth.resend({
                                type: 'signup',
                                email,
                                options: { emailRedirectTo: getAuthEmailRedirectUrl() }
                            });
                            if (resendErr) throw resendErr;
                            showAuthMessage('Verification email sent! Please check your inbox and spam folder.', 'success');
                            showToast('Verification email resent.');
                        } catch (e) {
                            showAuthMessage(e?.message || 'Could not resend verification email. Please try again in a minute.');
                            resendBtn.disabled = false;
                            resendBtn.textContent = 'Resend verification email';
                        }
                    });
                    loginErrEl.appendChild(document.createElement('br'));
                    loginErrEl.appendChild(resendBtn);
                }
            }
            return;
        }

        if (data?.user) {
            applyAuthState(data.user);
        }
        closeLogin();
        clearAuthFields();
        showToast(`✓ Welcome back${getUserFirstName(data?.user) ? `, ${getUserFirstName(data.user)}` : ''}!`);
        checkAndOpenPendingService();
    } catch (error) {
        if (isTurnstileCancelled(error)) {
            showAuthMessage(getFriendlyAuthError(error, 'login'), 'info');
        } else {
            console.error('Email login request failed:', error);
            showAuthMessage(getFriendlyAuthError(error, 'login'));
        }
    } finally {
        authBusy = false;
        setAuthButtonLoading(false);
    }
}

async function createAccountWithEmail() {
    if (authBusy) return;
    if (!createSupabaseClientInstance()) return showSupabaseUnavailable();

    const name = document.getElementById('signupName')?.value.trim() || '';
    const email = document.getElementById('loginEmail')?.value.trim() || '';
    const password = document.getElementById('loginPassword')?.value || '';

    clearAuthMessage();

    const nameOk = validateAuthField('signupName');
    const emailOk = validateAuthField('loginEmail');
    const passOk = validateAuthField('loginPassword');
    const confirmEl = document.getElementById('signupConfirmPassword');
    const confirmOk = !confirmEl || validateAuthField('signupConfirmPassword');
    const consentEl = document.getElementById('signupTermsConsent');
    const consentOk = !consentEl || validateAuthField('signupTermsConsent');

    if (!nameOk) {
        document.getElementById('signupName')?.focus();
        return;
    }
    if (!emailOk) {
        document.getElementById('loginEmail')?.focus();
        return;
    }
    if (!passOk) {
        document.getElementById('loginPassword')?.focus();
        return;
    }
    if (!confirmOk) {
        confirmEl?.focus();
        return;
    }
    if (!consentOk) {
        consentEl?.focus();
        return;
    }
    if (isBrowserOfflineForAuth()) {
        showAuthMessage('You are currently offline. Please check your internet connection to create your account.');
        return;
    }

    authBusy = true;
    const submitRev = authStateRevision;
    setAuthButtonLoading(true, 'Creating account...');

    try {
        const captcha = await authCaptchaOptions('signup');
        if (authStateRevision !== submitRev || logoutInFlightPromise) return;
        const { data, error } = await withTimeout(
            supabaseClient.auth.signUp({
                email,
                password,
                options: {
                    ...captcha,
                    data: {
                        full_name: name,
                        name: name
                    },
                    emailRedirectTo: getAuthEmailRedirectUrl()
                }
            }),
            15000,
            'Account creation timed out. Please check your internet connection and try again.'
        );

        if (authStateRevision !== submitRev || logoutInFlightPromise) {
            return;
        }

        if (error) {
            console.error('Signup error:', error);
            showAuthMessage(getFriendlyAuthError(error, 'signup'));
            return;
        }

        // Detect Supabase anti-enumeration response for an already-registered email
        if (data?.user && !data?.session && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
            showAuthMessage('An account with this email already exists. Try logging in or resetting your password.');
            return;
        }

        // signup_completed is server-recorded only (audit 15): the Worker
        // records it when the welcome wallet is first provisioned.
        // When email confirmation is enabled, Supabase normally returns a user
        // with no active session until the email is verified.
        if (data?.session) {
            if (data?.user) {
                const wallet = await ensureAccountWalletProvisioned(data.session);
                if (authStateRevision !== submitRev || logoutInFlightPromise) {
                    return;
                }
                if (wallet) {
                    try {
                        localStorage.setItem('jevexa_persisted_credits', String(wallet.balance));
                        window.JEVEXA_PERSIST_PLAN?.(wallet.plan, data.user.id);
                    } catch (_) {}
                }
                applyAuthState(data.user);
            }
            closeLogin();
            clearAuthFields();
            showToast(`✓ Welcome to JEVEXA, ${name.split(' ')[0]}!`);
            checkAndOpenPendingService();
        } else {
            showAuthMessage(
                '✓ Account created! We sent a verification link to your email — check your inbox and spam folder and click it to activate your 100 free credits. If you selected a plan, it is saved and checkout will reopen after verification.',
                'success'
            );
            const successEl = document.getElementById('authInlineMessage');
            if (successEl && email && !successEl.querySelector('[data-resend-verify]')) {
                const resendBtn = document.createElement('button');
                resendBtn.type = 'button';
                resendBtn.dataset.resendVerify = 'true';
                resendBtn.className = 'btn btn-ghost btn-sm';
                resendBtn.style.marginTop = '8px';
                resendBtn.textContent = 'Resend verification email';
                resendBtn.addEventListener('click', async () => {
                    resendBtn.disabled = true;
                    resendBtn.textContent = 'Sending…';
                    try {
                        const { error: resendErr } = await supabaseClient.auth.resend({
                            type: 'signup', email,
                            options: { emailRedirectTo: getAuthEmailRedirectUrl() }
                        });
                        if (resendErr) throw resendErr;
                        showAuthMessage('Verification email sent! Please check your inbox and spam folder.', 'success');
                    } catch (e) {
                        showAuthMessage(e?.message || 'Could not resend verification email. Please try again in a minute.');
                        resendBtn.disabled = false;
                        resendBtn.textContent = 'Resend verification email';
                    }
                });
                successEl.appendChild(document.createElement('br'));
                successEl.appendChild(resendBtn);
            }
        }
    } catch (error) {
        if (isTurnstileCancelled(error)) {
            showAuthMessage(getFriendlyAuthError(error, 'signup'), 'info');
        } else {
            console.error('Signup request failed:', error);
            showAuthMessage(getFriendlyAuthError(error, 'signup'));
        }
    } finally {
        authBusy = false;
        setAuthButtonLoading(false);
    }
}

function syncAuthModeUI() {
    syncAuthCheckoutPlanSummary();
    const nameWrapper = document.getElementById('signupNameWrapper');
    const nameInput = document.getElementById('signupName');
    const passwordRules = document.getElementById('signupPasswordRules');
    const termsConsentWrap = document.getElementById('signupTermsConsentWrapper');
    const termsConsentInput = document.getElementById('signupTermsConsent');
    const termsError = document.getElementById('signupTermsError');
    const submitButton = document.getElementById('authSubmitButton');
    const modeToggle = document.getElementById('authModeToggle');
    const footerText = document.getElementById('authFooterText');
    const footerWrap = document.getElementById('authFooter');
    const signupBenefitStrip = document.getElementById('signupBenefitStrip');
    const welcomeText = document.getElementById('loginWelcomeSubtitle') || document.querySelector('.login-welcome p');
    const dialogTitle = document.getElementById('loginDialogTitle');
    const loginBadge = document.getElementById('loginBadge') || document.querySelector('.login-badge');
    const loginOptions = document.getElementById('loginOptions');
    const passwordInput = document.getElementById('loginPassword');
    const confirmWrapper = document.getElementById('signupConfirmPasswordWrapper');
    const confirmInput = document.getElementById('signupConfirmPassword');
    const confirmError = document.getElementById('signupConfirmPasswordError');
    const tabLogin = document.getElementById('authTabLogin');
    const tabSignup = document.getElementById('authTabSignup');
    const authTabs = document.querySelector('.auth-mode-tabs');
    const authFormEl = document.getElementById('authForm');
    const forgotForm = document.getElementById('forgotPasswordForm');
    const recoveryForm = document.getElementById('passwordRecoveryForm');
    const googleBtn = document.getElementById('authGoogleBtn') || document.querySelector('[data-jevexa-action="login-google"]');
    const githubBtn = document.getElementById('authGithubBtn') || document.querySelector('[data-jevexa-action="login-github"]');
    const divider = document.getElementById('authSocialDivider') || document.querySelector('.login-divider');
    const oauthTerms = document.querySelector('.auth-oauth-terms');

    const isResetView = authViewMode === 'forgot' || authViewMode === 'recovery';

    if (authTabs) authTabs.hidden = isResetView;
    if (googleBtn) googleBtn.hidden = isResetView;
    if (githubBtn) githubBtn.hidden = isResetView;
    if (divider) divider.hidden = isResetView;
    if (oauthTerms) oauthTerms.hidden = isResetView;
    if (signupBenefitStrip && isResetView) signupBenefitStrip.hidden = true;
    if (authFormEl) authFormEl.hidden = isResetView;
    if (footerWrap) footerWrap.hidden = isResetView;
    if (forgotForm) forgotForm.hidden = authViewMode !== 'forgot';
    if (recoveryForm) recoveryForm.hidden = authViewMode !== 'recovery';

    const authModalOpen = Boolean(document.getElementById('loginModal')?.classList.contains('open'))
        || /^\/(?:login|signup|forgot-password|reset-password)\/?$/i.test(window.location.pathname || '');
    const setAuthDocumentTitle = (titleStr) => {
        if (authModalOpen || window.location.pathname === '/login' || window.location.pathname === '/signup' || window.location.pathname === '/forgot-password' || window.location.pathname === '/reset-password') {
            if (!window.__jevexaAuthBaseTitle && !/^\/(?:login|signup|forgot-password|reset-password)\/?$/i.test(window.location.pathname || '')) {
                window.__jevexaAuthBaseTitle = document.title;
            }
            document.title = titleStr;
        }
    };

    if (authViewMode === 'forgot') {
        if (loginBadge) loginBadge.textContent = '🔑 Password Reset';
        if (dialogTitle) dialogTitle.innerHTML = 'Reset Your <span>Password</span>';
        if (welcomeText) welcomeText.textContent = 'Enter your account email and we will send a secure password recovery link.';
        setAuthDocumentTitle('Forgot Password | JEVEXA');
        return;
    }

    if (authViewMode === 'recovery') {
        if (loginBadge) loginBadge.textContent = '🔐 Set New Password';
        if (dialogTitle) dialogTitle.innerHTML = 'Choose a <span>New Password</span>';
        if (welcomeText) welcomeText.textContent = 'Enter your new password below to regain instant access to your workspace.';
        setAuthDocumentTitle('Reset Password | JEVEXA');
        return;
    }

    if (tabLogin) {
        tabLogin.classList.toggle('active', !isSignupMode);
        tabLogin.setAttribute('aria-selected', String(!isSignupMode));
    }
    if (tabSignup) {
        tabSignup.classList.toggle('active', isSignupMode);
        tabSignup.setAttribute('aria-selected', String(isSignupMode));
    }

    if (isSignupMode) {
        if (loginBadge) loginBadge.textContent = '✨ 100 Free Welcome Credits';
        if (dialogTitle) dialogTitle.innerHTML = 'Create Your <span>Account</span>';
        if (nameWrapper) nameWrapper.style.setProperty('display', 'block', 'important');
        if (nameInput) nameInput.required = true;
        if (confirmWrapper) confirmWrapper.style.setProperty('display', 'block', 'important');
        if (confirmInput) confirmInput.required = true;
        if (passwordRules) passwordRules.hidden = false;
        if (termsConsentWrap) termsConsentWrap.hidden = false;
        if (termsConsentInput) termsConsentInput.required = true;
        if (loginOptions) loginOptions.hidden = true;
        if (passwordInput) passwordInput.autocomplete = 'new-password';
        if (submitButton) submitButton.innerHTML = 'Create Account <span>→</span>';
        if (footerText) footerText.textContent = 'Already have an account?';
        if (modeToggle) modeToggle.textContent = 'Login →';
        if (signupBenefitStrip) signupBenefitStrip.hidden = false;
        if (welcomeText) welcomeText.textContent = 'Create your free JEVEXA account — no card required, 100 welcome credits included.';
        setAuthDocumentTitle('Create Free Account | JEVEXA');
    } else {
        if (loginBadge) loginBadge.textContent = '✨ Welcome Back';
        if (dialogTitle) dialogTitle.innerHTML = 'Login to <span>JEVEXA</span>';
        if (nameWrapper) nameWrapper.style.setProperty('display', 'none', 'important');
        if (nameInput) nameInput.required = false;
        if (confirmWrapper) confirmWrapper.style.setProperty('display', 'none', 'important');
        if (confirmInput) { confirmInput.required = false; confirmInput.value = ''; }
        if (confirmError) { confirmError.textContent = ''; confirmError.hidden = true; }
        if (passwordRules) passwordRules.hidden = true;
        if (termsConsentWrap) termsConsentWrap.hidden = true;
        if (termsConsentInput) termsConsentInput.required = false;
        if (termsError) { termsError.textContent = ''; termsError.hidden = true; }
        if (loginOptions) loginOptions.hidden = false;
        if (passwordInput) passwordInput.autocomplete = 'current-password';
        if (submitButton) submitButton.innerHTML = 'Login to JEVEXA <span>→</span>';
        if (footerText) footerText.textContent = "Don't have an account?";
        if (modeToggle) modeToggle.textContent = 'Create Account →';
        if (signupBenefitStrip) signupBenefitStrip.hidden = true;
        if (welcomeText) welcomeText.textContent = 'Sign in to access your AI workspace and credit wallet.';
        setAuthDocumentTitle('Sign In | JEVEXA');
    }
}

function openForgotPasswordView() {
    authViewMode = 'forgot';
    isSignupMode = false;
    clearAuthMessage();
    const loginEmailVal = (document.getElementById('loginEmail')?.value || '').trim();
    const resetEmailInput = document.getElementById('forgotResetEmail');
    const resetStatus = document.getElementById('forgotResetStatus');
    const resetErr = document.getElementById('forgotResetEmailError');
    if (resetEmailInput && loginEmailVal && !resetEmailInput.value) {
        resetEmailInput.value = loginEmailVal;
    }
    if (resetStatus) { resetStatus.hidden = true; resetStatus.textContent = ''; resetStatus.dataset.state = ''; }
    if (resetErr) { resetErr.hidden = true; resetErr.textContent = ''; }
    syncAuthModeUI();
    showLoginModal();
}

function openPasswordRecoveryView() {
    authViewMode = 'recovery';
    isSignupMode = false;
    clearAuthMessage();
    const recStatus = document.getElementById('passwordRecoveryStatus');
    if (recStatus) { recStatus.hidden = true; recStatus.textContent = ''; recStatus.dataset.state = ''; }
    syncAuthModeUI();
    showLoginModal();
}

window.JEVEXA_OPEN_FORGOT_PASSWORD = openForgotPasswordView;

window.JEVEXA_SAFE_INTERACTION.bind(document, 'click', event => {
    const tab = event.target instanceof Element ? event.target.closest('[data-auth-tab]') : null;
    if (!tab) return;
    event.preventDefault();
    const mode = tab.dataset.authTab === 'signup';
    authViewMode = mode ? 'signup' : 'login';
    if (isSignupMode === mode) {
        syncAuthModeUI();
        return;
    }
    isSignupMode = mode;
    // Never carry typed values across login/signup tabs.
    ['signupName', 'loginEmail', 'loginPassword'].forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
    clearAuthMessage();
    syncAuthModeUI();
    document.getElementById(isSignupMode ? 'signupName' : 'loginEmail')?.focus({ preventScroll: true });
}, {
    matches: event => event.target instanceof Element && Boolean(event.target.closest('[data-auth-tab]')),
    getKey: event => event.target instanceof Element ? event.target.closest('[data-auth-tab]') || document : document,
    debounceMs: 80
});

document.addEventListener('click', event => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (target.closest('#forgotPasswordLink')) {
        event.preventDefault();
        openForgotPasswordView();
        return;
    }
    if (target.closest('#backToLoginBtn') || target.closest('#recoveryBackToLoginBtn')) {
        event.preventDefault();
        authViewMode = 'login';
        isSignupMode = false;
        clearAuthMessage();
        syncAuthModeUI();
        document.getElementById('loginEmail')?.focus({ preventScroll: true });
    }
});

document.addEventListener('submit', async event => {
    const target = event.target;
    if (!(target instanceof HTMLFormElement)) return;
    if (target.id === 'forgotPasswordForm') {
        event.preventDefault();
        if (authBusy) return;
        const emailInput = document.getElementById('forgotResetEmail');
        const emailErr = document.getElementById('forgotResetEmailError');
        const statusBox = document.getElementById('forgotResetStatus');
        const submitBtn = document.getElementById('forgotResetSubmit');
        const email = (emailInput?.value || '').trim();

        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            if (emailErr) { emailErr.textContent = 'Please enter a valid email address.'; emailErr.hidden = false; }
            emailInput?.focus({ preventScroll: true });
            return;
        }
        if (emailErr) { emailErr.textContent = ''; emailErr.hidden = true; }
        if (isBrowserOfflineForAuth()) {
            if (statusBox) {
                statusBox.hidden = false;
                statusBox.dataset.state = 'error';
                statusBox.textContent = 'You are currently offline. Please check your internet connection and try again.';
            }
            return;
        }
        if (!createSupabaseClientInstance()) {
            if (statusBox) {
                statusBox.hidden = false;
                statusBox.dataset.state = 'error';
                statusBox.textContent = 'Password reset service is temporarily unavailable. Please try again shortly.';
            }
            return;
        }

        authBusy = true;
        if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.classList.add('loading');
            submitBtn.innerHTML = '<span class="auth-spinner" aria-hidden="true"></span>Sending reset link…';
        }
        if (statusBox) { statusBox.hidden = true; statusBox.textContent = ''; }

        try {
            await requestPasswordReset(email);
            if (statusBox) {
                statusBox.hidden = false;
                statusBox.dataset.state = 'success';
                statusBox.textContent = `✓ Reset link sent to ${email}. Check your inbox and spam folder, then open the link to choose a new password.`;
            }
        } catch (err) {
            if (statusBox) {
                statusBox.hidden = false;
                statusBox.dataset.state = isTurnstileCancelled(err) ? 'info' : 'error';
                statusBox.textContent = getFriendlyAuthError(err, 'reset') || 'Could not send reset email right now. Please try again shortly.';
            }
        } finally {
            authBusy = false;
            if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.classList.remove('loading');
                submitBtn.innerHTML = 'Send Reset Link <span>→</span>';
            }
        }
        return;
    }

    if (target.id === 'passwordRecoveryForm') {
        event.preventDefault();
        if (authBusy) return;
        const pw1 = document.getElementById('recoveryNewPassword')?.value || '';
        const pw2 = document.getElementById('recoveryConfirmPassword')?.value || '';
        const statusBox = document.getElementById('passwordRecoveryStatus');
        const submitBtn = document.getElementById('passwordRecoverySubmit');
        setFieldError('recoveryNewPassword', 'recoveryNewPasswordError', '');
        setFieldError('recoveryConfirmPassword', 'recoveryConfirmPasswordError', '');

        if (pw1.length < 8) {
            setFieldError('recoveryNewPassword', 'recoveryNewPasswordError', 'Password must be at least 8 characters.');
            if (statusBox) { statusBox.hidden = false; statusBox.dataset.state = 'error'; statusBox.textContent = 'Password must be at least 8 characters.'; }
            document.getElementById('recoveryNewPassword')?.focus({ preventScroll: true });
            return;
        }
        if (pw1 !== pw2) {
            setFieldError('recoveryConfirmPassword', 'recoveryConfirmPasswordError', 'Passwords do not match.');
            if (statusBox) { statusBox.hidden = false; statusBox.dataset.state = 'error'; statusBox.textContent = 'Passwords do not match.'; }
            document.getElementById('recoveryConfirmPassword')?.focus({ preventScroll: true });
            return;
        }
        if (isBrowserOfflineForAuth()) {
            if (statusBox) {
                statusBox.hidden = false;
                statusBox.dataset.state = 'error';
                statusBox.textContent = 'You are currently offline. Please check your internet connection and try again.';
            }
            return;
        }
        if (!createSupabaseClientInstance()) {
            if (statusBox) {
                statusBox.hidden = false;
                statusBox.dataset.state = 'error';
                statusBox.textContent = 'Password update service is temporarily unavailable. Please refresh and try again.';
            }
            return;
        }
        authBusy = true;
        if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.classList.add('loading');
            submitBtn.innerHTML = '<span class="auth-spinner" aria-hidden="true"></span>Updating password…';
        }
        try {
            const { data, error } = await withTimeout(
                supabaseClient.auth.updateUser({ password: pw1 }),
                12000,
                'Password update timed out. Please try again.'
            );
            if (error) throw error;
            initialAuthUrlState.hasRecovery = false;
            if (data?.user) {
                applyAuthState(data.user);
            }
            if (statusBox) {
                statusBox.hidden = false;
                statusBox.dataset.state = 'success';
                statusBox.textContent = '✓ Password updated! Redirecting you to your workspace…';
            }
            try {
                if (window.location.hash || window.location.search.includes('code=') || window.location.pathname === '/reset-password') {
                    window.history.replaceState(null, '', '/');
                }
            } catch (_) {}
            window.setTimeout(() => {
                authViewMode = 'login';
                closeLogin();
                showToast('✓ Password updated successfully!');
            }, 700);
        } catch (err) {
            if (statusBox) {
                statusBox.hidden = false;
                statusBox.dataset.state = 'error';
                statusBox.textContent = getFriendlyAuthError(err, 'recovery');
            }
        } finally {
            authBusy = false;
            if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.classList.remove('loading');
                submitBtn.innerHTML = 'Save New Password <span>→</span>';
            }
        }
    }
});

function toggleAuthMode() {
    isSignupMode = !isSignupMode;
    authViewMode = isSignupMode ? 'signup' : 'login';
    clearAuthMessage();
    syncAuthModeUI();
}

let pendingServiceIntent = null;
const PENDING_SERVICE_INTENT_TTL_MS = 10 * 60 * 1000;

function clearLastWorkspaceState() {
    try {
        localStorage.removeItem('jevexa_last_workspace');
        sessionStorage.removeItem('jevexa_last_workspace');
    } catch (_) {}
}
clearLastWorkspaceState();

function storePendingServiceIntent(serviceKey) {
    if (!serviceKey) return;
    pendingServiceIntent = String(serviceKey).toLowerCase().trim();
    const ts = String(Date.now());
    try {
        sessionStorage.setItem('jevexa_pending_service_intent', pendingServiceIntent);
        sessionStorage.setItem('jevexa_pending_service_intent_ts', ts);
        localStorage.setItem('jevexa_pending_service_intent', pendingServiceIntent);
        localStorage.setItem('jevexa_pending_service_intent_ts', ts);
    } catch (_) {}
    window.jevexaPendingServiceIntent = pendingServiceIntent;
}
window.storePendingServiceIntent = storePendingServiceIntent;

function getAndClearPendingServiceIntent() {
    let intent = pendingServiceIntent || window.jevexaPendingServiceIntent || null;
    try {
        if (!intent) {
            const sessIntent = sessionStorage.getItem('jevexa_pending_service_intent');
            const sessTs = Number(sessionStorage.getItem('jevexa_pending_service_intent_ts') || '0');
            if (sessIntent && (!sessTs || (Date.now() - sessTs) <= PENDING_SERVICE_INTENT_TTL_MS)) {
                intent = sessIntent;
            }
        }
        const hasAuthCallback = typeof window !== 'undefined' && (
            /(?:access_token|refresh_token|type=(?:recovery|signup|magiclink|invite))=/.test(window.location.hash || '')
            || /(?:code|auth)=/.test(window.location.search || '')
        );
        if (!intent && hasAuthCallback) {
            const localIntent = localStorage.getItem('jevexa_pending_service_intent');
            const localTs = Number(localStorage.getItem('jevexa_pending_service_intent_ts') || '0');
            if (localIntent && localTs > 0 && (Date.now() - localTs) <= PENDING_SERVICE_INTENT_TTL_MS) {
                intent = localIntent;
            }
        }
        sessionStorage.removeItem('jevexa_pending_service_intent');
        sessionStorage.removeItem('jevexa_pending_service_intent_ts');
        localStorage.removeItem('jevexa_pending_service_intent');
        localStorage.removeItem('jevexa_pending_service_intent_ts');
    } catch (_) {}
    pendingServiceIntent = null;
    window.jevexaPendingServiceIntent = null;
    return intent;
}
window.getAndClearPendingServiceIntent = getAndClearPendingServiceIntent;

function checkAndOpenPendingService() {
    const pendingIntent = getAndClearPendingServiceIntent();
    if (pendingIntent) {
        window.setTimeout(() => {
            if (typeof window.openExactServiceWorkspace === 'function') {
                window.openExactServiceWorkspace(pendingIntent, true);
            }
        }, 80);
        return true;
    }
    return false;
}
window.checkAndOpenPendingService = checkAndOpenPendingService;

function openAuthModal(mode = 'login') {
    if (currentUser) {
        closeLogin();
        return;
    }
    const targetMode = mode === 'signup';
    isSignupMode = targetMode;
    authViewMode = mode === 'forgot' ? 'forgot' : (mode === 'recovery' ? 'recovery' : (targetMode ? 'signup' : 'login'));
    clearAuthMessage();
    showLoginModal();
    syncAuthModeUI();
}

function openSignup() {
    if (currentUser) {
        closeLogin();
        return;
    }
    openAuthModal('signup');
}

window.openLogin = openLogin;
window.openSignup = openSignup;
window.openAuthModal = openAuthModal;
window.showLoginModal = showLoginModal;
window.closeLogin = closeLogin;

async function handleAuthSubmit() {
    if (isSignupMode) {
        await createAccountWithEmail();
    } else {
        await loginWithEmail();
    }
}

function getUserName(user) {
    return user?.user_metadata?.full_name ||
           user?.user_metadata?.name ||
           user?.email?.split('@')[0] ||
           'User';
}

function getUserFirstName(user) {
    return getUserName(user).split(' ')[0];
}

function getUserInitials(user) {
    const name = getUserName(user).trim();
    return name
        .split(/\s+/)
        .slice(0, 2)
        .map(part => part[0])
        .join('')
        .toUpperCase() || 'U';
}


/* ---- Profile DP + editable profile (owner 2026-12-28) ----
   DP storage route (schema checked live): profiles.avatar_url column
   exists with own-row UPDATE RLS; no Storage bucket exists, so the DP is
   centre-cropped + compressed client-side to a small data URL (<=150 KB)
   and saved to BOTH auth user_metadata.avatar_url and profiles.avatar_url.
   Metadata is the everywhere source (header/Profile/Settings/chat). */
function safeAvatarUrl(value) {
    const url = String(value || '').trim();
    if (/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(url)) return url;
    try {
        const parsed = new URL(url);
        if (parsed.protocol === 'https:') return parsed.href;
    } catch (_) {}
    return '';
}
function getUserAvatarUrl(user) {
    return safeAvatarUrl(user?.user_metadata?.avatar_url || '');
}
function avatarInnerHtml(user) {
    const initials = escapeHtml(getUserInitials(user));
    const url = getUserAvatarUrl(user);
    return `<span aria-hidden="true">${initials}</span>` + (url
        ? `<img src="${escapeHtml(url)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">`
        : '');
}
async function loadProfileDpSource(file) {
    const allowed = ['image/jpeg', 'image/png', 'image/webp'];
    if (!file || !allowed.includes(file.type)) {
        throw new Error('Please choose a JPG, PNG or WebP image.');
    }
    if (file.size > 5 * 1024 * 1024) {
        throw new Error('Image is too large. Please choose an image under 5 MB.');
    }
    const bitmap = await createImageBitmap(file).catch(() => null);
    let source = bitmap;
    if (!source) {
        source = await new Promise((resolve, reject) => {
            const img = new Image();
            const objectUrl = URL.createObjectURL(file);
            img.onload = () => { URL.revokeObjectURL(objectUrl); resolve(img); };
            img.onerror = () => { URL.revokeObjectURL(objectUrl); reject(new Error('That image could not be read. Please try another image.')); };
            img.src = objectUrl;
        });
    }
    const srcW = source.width || source.naturalWidth;
    const srcH = source.height || source.naturalHeight;
    if (!srcW || !srcH) throw new Error('That image could not be read. Please try another image.');
    return { source, srcW, srcH };
}
/* Crop transform: zoom>=1, offsetX/offsetY in [-1,1] of the spare room. */
function cropProfileDpToDataUrl({ source, srcW, srcH }, { zoom = 1, offsetX = 0, offsetY = 0 } = {}) {
    const side = Math.min(srcW, srcH) / Math.max(1, Math.min(3, zoom));
    const maxX = Math.max(0, (srcW - side) / 2);
    const maxY = Math.max(0, (srcH - side) / 2);
    const sx = Math.min(srcW - side, Math.max(0, maxX + offsetX * maxX));
    const sy = Math.min(srcH - side, Math.max(0, maxY + offsetY * maxY));
    // S13: avatars render at <=~96px; a 256px / 60k-char cap keeps the
    // auth metadata payload ~2.5x smaller with no visible loss.
    for (const size of [256, 192]) {
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#212121';
        ctx.fillRect(0, 0, size, size);
        ctx.drawImage(source, sx, sy, side, side, 0, 0, size, size);
        for (const quality of [0.85, 0.75, 0.65, 0.55]) {
            const dataUrl = canvas.toDataURL('image/jpeg', quality);
            if (dataUrl.length <= 60000) return dataUrl;
        }
    }
    throw new Error('That image is too detailed to save as a profile picture. Please try a smaller image.');
}
async function processProfileDpFile(file) {
    return cropProfileDpToDataUrl(await loadProfileDpSource(file));
}
/* Standard profile-picture crop dialog (GitHub-style): circular preview,
   drag to position, zoom slider, Cancel / Set profile picture. */
function openProfileDpCropDialog(file) {
    return new Promise(async (resolve) => {
        let loaded;
        try { loaded = await loadProfileDpSource(file); }
        catch (error) { resolve({ error }); return; }
        const { source, srcW, srcH } = loaded;
        const previewUrl = (() => {
            try { return cropProfileDpToDataUrl(loaded, { zoom: 1 }); } catch (_) { return ''; }
        })();
        document.getElementById('jevexaDpCropDialog')?.remove();
        const dialog = document.createElement('div');
        dialog.id = 'jevexaDpCropDialog';
        dialog.className = 'jvp-crop-backdrop';
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        dialog.setAttribute('aria-label', 'Crop profile picture');
        const aspect = srcW / srcH;
        dialog.innerHTML = `
          <section class="jvp-crop-card">
            <div class="jvp-head"><h3>Crop profile picture</h3>
              <button type="button" class="jvp-close" data-crop-cancel aria-label="Cancel cropping">&times;</button></div>
            <p class="jvp-crop-hint">Drag the photo to position it, then set your profile picture.</p>
            <div class="jvp-crop-stage" id="jvpCropStage" tabindex="0" aria-label="Drag to position photo">
              <img id="jvpCropImg" alt="" draggable="false">
              <div class="jvp-crop-ring" aria-hidden="true"></div>
            </div>
            <label class="jvp-crop-zoom">Zoom
              <input type="range" id="jvpCropZoom" min="1" max="3" step="0.01" value="1" aria-label="Zoom">
            </label>
            <p class="jvp-edit-error" id="jvpCropError" role="alert" hidden></p>
            <div class="jvp-actions">
              <button type="button" class="jvp-secondary" data-crop-cancel>Cancel</button>
              <button type="button" class="jvp-primary" id="jvpCropSet">Set profile picture</button>
            </div>
          </section>`;
        document.body.appendChild(dialog);
        const stage = dialog.querySelector('#jvpCropStage');
        const img = dialog.querySelector('#jvpCropImg');
        const zoomInput = dialog.querySelector('#jvpCropZoom');
        const state = { zoom: 1, offsetX: 0, offsetY: 0 };
        const objectUrl = URL.createObjectURL(file);
        img.src = objectUrl;
        const layout = () => {
            const box = stage.clientWidth || 260;
            const base = aspect >= 1 ? { w: box * aspect, h: box } : { w: box, h: box / aspect };
            const w = base.w * state.zoom;
            const h = base.h * state.zoom;
            const maxX = Math.max(0, (w - box) / 2);
            const maxY = Math.max(0, (h - box) / 2);
            img.style.width = `${w}px`;
            img.style.height = `${h}px`;
            img.style.transform = `translate(calc(-50% + ${state.offsetX * maxX}px), calc(-50% + ${state.offsetY * maxY}px))`;
        };
        img.onload = layout;
        requestAnimationFrame(layout);
        zoomInput.addEventListener('input', () => { state.zoom = Number(zoomInput.value) || 1; layout(); });
        let drag = null;
        stage.addEventListener('pointerdown', event => {
            drag = { x: event.clientX, y: event.clientY, ox: state.offsetX, oy: state.offsetY };
            stage.setPointerCapture?.(event.pointerId);
        });
        stage.addEventListener('pointermove', event => {
            if (!drag) return;
            const box = stage.clientWidth || 260;
            const spareX = Math.max(1, (img.clientWidth - box) / 2);
            const spareY = Math.max(1, (img.clientHeight - box) / 2);
            state.offsetX = Math.max(-1, Math.min(1, drag.ox + (event.clientX - drag.x) / spareX));
            state.offsetY = Math.max(-1, Math.min(1, drag.oy + (event.clientY - drag.y) / spareY));
            layout();
        });
        const endDrag = () => { drag = null; };
        stage.addEventListener('pointerup', endDrag);
        stage.addEventListener('pointercancel', endDrag);
        stage.addEventListener('keydown', event => {
            const step = 0.08;
            if (event.key === 'ArrowLeft') state.offsetX = Math.max(-1, state.offsetX - step);
            else if (event.key === 'ArrowRight') state.offsetX = Math.min(1, state.offsetX + step);
            else if (event.key === 'ArrowUp') state.offsetY = Math.max(-1, state.offsetY - step);
            else if (event.key === 'ArrowDown') state.offsetY = Math.min(1, state.offsetY + step);
            else return;
            event.preventDefault();
            layout();
        });
        const close = result => {
            URL.revokeObjectURL(objectUrl);
            dialog.remove();
            document.removeEventListener('keydown', onKey, true);
            resolve(result);
        };
        const onKey = event => { if (event.key === 'Escape') { event.stopPropagation(); close(null); } };
        document.addEventListener('keydown', onKey, true);
        dialog.querySelectorAll('[data-crop-cancel]').forEach(btn =>
            btn.addEventListener('click', () => close(null)));
        dialog.addEventListener('click', event => { if (event.target === dialog) close(null); });
        dialog.querySelector('#jvpCropSet').addEventListener('click', event => {
            const btn = event.currentTarget;
            btn.disabled = true;
            btn.textContent = 'Setting…';
            try {
                const dataUrl = cropProfileDpToDataUrl(loaded, state);
                close({ dataUrl });
            } catch (error) {
                const node = dialog.querySelector('#jvpCropError');
                if (node) { node.textContent = error?.message || 'That image could not be used.'; node.hidden = false; }
                btn.disabled = false;
                btn.textContent = 'Set profile picture';
            }
        });
        dialog.querySelector('#jvpCropSet')?.focus({ preventScroll: true });
        void previewUrl;
    });
}
// r179: language selectors derive from the i18n registry (single source
// of truth). The literal fallback only covers i18n.js failing to load;
// its codes mirror the registry exactly.
function jevexaLanguageSelectorOptions() {
    const fromRegistry = window.JEVEXA_I18N?.selectorOptions?.();
    if (Array.isArray(fromRegistry) && fromRegistry.length) return fromRegistry;
    return [['auto','Auto — match my language'],['en','English'],['roman_urdu','Roman Urdu'],['urdu','Urdu'],['hindi','Hindi'],['es','Spanish'],['fr','French'],['de','German'],['ar','Arabic']];
}
// Multilingual r107: apply a saved Preferred language to the whole UI
// immediately (no reload). Returns the i18n result so callers never show a
// false success toast when a dictionary fails to load.
async function applyJevexaLanguage(code, options) {
    const normalized = window.JEVEXA_I18N?.normalize?.(code) || 'auto';
    if (!window.JEVEXA_I18N) return { ok: false, error: 'Language engine unavailable' };
    // i18n.js already retries the dictionary load once with a
    // cache-busting URL and never caches a failure; one more attempt here
    // covers a transient mobile connection drop during Save. A superseded
    // result (newer language choice won) is success, never a failure toast.
    let result = await window.JEVEXA_I18N.setLanguage(normalized, options);
    if (!result.ok) result = await window.JEVEXA_I18N.setLanguage(normalized, options);
    return result;
}
window.JEVEXA_APPLY_LANGUAGE = applyJevexaLanguage;
const JEVEXA_PROFILE_TIMEZONES = ['Asia/Karachi','Asia/Dubai','Asia/Kolkata','Asia/Dhaka','Europe/London','Europe/Berlin','America/New_York','America/Chicago','America/Denver','America/Los_Angeles','Australia/Sydney','UTC'];
// r179 Regional Core: regional.mjs is bundled into script.js by
// scripts/build-assets.mjs (stdin-import pattern, same as credits.js)
// and exposed here as window.JEVEXA_REGIONAL, with window.JEVEXA_TIME
// kept as an alias so existing consumers/tests never break. When the
// module is absent (raw source in unit-test VMs) the Intl fallbacks
// below preserve the r107 behaviour exactly.
function jevexaAllTimezones() {
    const mod = jevexaRegionalModule();
    if (mod?.allTimezones) return mod.allTimezones(JEVEXA_PROFILE_TIMEZONES);
    try {
        const all = Intl.supportedValuesOf ? Intl.supportedValuesOf('timeZone') : [];
        if (Array.isArray(all) && all.length > 50) {
            const preferred = JEVEXA_PROFILE_TIMEZONES.filter(tz => all.includes(tz));
            return [...preferred, ...all.filter(tz => !preferred.includes(tz))];
        }
    } catch (_) {}
    return [...JEVEXA_PROFILE_TIMEZONES];
}
function jevexaRegionalModule() {
    try { return window.__JEVEXA_REGIONAL_MODULE__ || null; } catch (_) { return null; }
}
function jevexaValidTimezone(tz) {
    const mod = jevexaRegionalModule();
    if (mod?.validZone) return mod.validZone(tz);
    if (!tz || typeof tz !== 'string') return false;
    try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch (_) { return false; }
}
function jevexaDeviceTimezone() {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (_) { return 'UTC'; }
}
function jevexaNormalizeRegional(input, legacyTimezone) {
    const mod = jevexaRegionalModule();
    if (mod?.normalizeRegionalPrefs) return mod.normalizeRegionalPrefs(input, legacyTimezone);
    const raw = (input && typeof input === 'object') ? input : {};
    let timezone = String(raw.timezone || legacyTimezone || '').trim();
    if (timezone.toLowerCase() === 'auto' || (timezone && !jevexaValidTimezone(timezone))) timezone = '';
    return {
        v: 1, timezone,
        dateFormat: ['dmy','mdy','ymd','long'].includes(raw.dateFormat) ? raw.dateFormat : 'auto',
        timeFormat: ['12h','24h'].includes(raw.timeFormat) ? raw.timeFormat : 'auto',
        weekStart: ['sun','mon','sat'].includes(raw.weekStart) ? raw.weekStart : 'auto',
        numberLocale: typeof raw.numberLocale === 'string' && raw.numberLocale ? raw.numberLocale : 'auto',
        greeting: raw.greeting !== false,
        travelPrompt: raw.travelPrompt !== false,
        updated_at: Number(raw.updated_at) > 0 ? Number(raw.updated_at) : 0
    };
}
function jevexaMergeRegional(local, remote) {
    const mod = jevexaRegionalModule();
    if (mod?.mergeRegionalPrefs) return mod.mergeRegionalPrefs(local, remote);
    if (!local) return jevexaNormalizeRegional(remote);
    if (!remote) return jevexaNormalizeRegional(local);
    const l = jevexaNormalizeRegional(local);
    const r = jevexaNormalizeRegional(remote);
    if (r.updated_at > l.updated_at) return r;
    if (l.updated_at > r.updated_at) return l;
    return r.updated_at > 0 ? r : l;
}
function jevexaReadRegionalMirror() {
    try {
        const raw = localStorage.getItem('jevexa_regional_global');
        if (raw) return jevexaNormalizeRegional(JSON.parse(raw));
        const legacy = localStorage.getItem('jevexa_timezone_global');
        if (legacy) return jevexaNormalizeRegional(null, legacy);
    } catch (_) {}
    return null;
}
// Writing the mirror always rewrites BOTH keys: an explicit Auto choice
// removes the legacy manual-zone mirror instead of leaving it stale.
function jevexaWriteRegionalMirror(prefs) {
    const normalized = jevexaNormalizeRegional(prefs);
    try {
        localStorage.setItem('jevexa_regional_global', JSON.stringify(normalized));
        if (normalized.timezone) localStorage.setItem('jevexa_timezone_global', normalized.timezone);
        else localStorage.removeItem('jevexa_timezone_global');
    } catch (_) {}
    return normalized;
}
function jevexaAccountRegional(user) {
    const meta = user?.user_metadata || {};
    if (meta.regional && typeof meta.regional === 'object') {
        return jevexaNormalizeRegional(meta.regional, meta.timezone);
    }
    if (meta.timezone) return jevexaNormalizeRegional(null, meta.timezone);
    return null;
}
// Effective prefs: account copy vs local mirror, newer stamp wins
// (stale-Auto fix). Guests use the local mirror only.
function jevexaRegionalPrefs() {
    const local = jevexaReadRegionalMirror();
    let remote = null;
    try { remote = currentUser ? jevexaAccountRegional(currentUser) : null; } catch (_) {}
    if (local && remote) return jevexaMergeRegional(local, remote);
    return remote || local || jevexaNormalizeRegional(null);
}
function jevexaEffectiveTimezone() {
    const mod = jevexaRegionalModule();
    const prefs = jevexaRegionalPrefs();
    if (mod?.effectiveZone) return mod.effectiveZone(prefs, jevexaDeviceTimezone());
    if (prefs.timezone && jevexaValidTimezone(prefs.timezone)) return prefs.timezone;
    return jevexaDeviceTimezone();
}
function jevexaAppLanguage() {
    try {
        return window.JEVEXA_I18N?.getLanguage?.()
            || window.JEVEXA_I18N?.getPreference?.() || 'en';
    } catch (_) { return 'en'; }
}
function jevexaRegionalT(source) {
    try { return window.JEVEXA_I18N?.t?.(source) || source; } catch (_) { return source; }
}
function jevexaRegionalEscape(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch =>
        ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
function jevexaBoundFormat(kind, value, options) {
    const mod = jevexaRegionalModule();
    const prefs = jevexaRegionalPrefs();
    const opts = { ...(options || {}), appLanguage: jevexaAppLanguage(), deviceZone: jevexaDeviceTimezone() };
    if (mod?.[kind]) return mod[kind](value, prefs, opts);
    const d = value instanceof Date ? value : new Date(value);
    if (kind === 'formatNumber') {
        const num = Number(value);
        return Number.isFinite(num) ? num.toLocaleString(undefined, options || {}) : '—';
    }
    if (Number.isNaN(d.getTime())) return kind === 'formatTime' ? '' : '—';
    try {
        const intlOpts = { timeZone: jevexaEffectiveTimezone(), ...(options || {}) };
        if (kind === 'formatDate') return d.toLocaleDateString(undefined, intlOpts);
        if (kind === 'formatTime') return d.toLocaleTimeString(undefined, intlOpts);
        if (kind === 'dayKey') {
            return new Intl.DateTimeFormat('en-CA', { timeZone: jevexaEffectiveTimezone(), year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
        }
        return d.toLocaleString(undefined, intlOpts);
    } catch (_) {
        return kind === 'formatTime' ? d.toLocaleTimeString() : d.toLocaleString();
    }
}
// Save regional prefs: local mirror first (guest-safe), then the account
// copy with legacy timezone dual-write, serialized so rapid changes can
// never overwrite each other with a stale whole-object copy. A failed
// account write keeps the newer local stamp; the next sync pushes it.
async function jevexaSaveRegionalPrefs(partial, options = {}) {
    const next = jevexaNormalizeRegional({
        ...jevexaRegionalPrefs(), ...(partial || {}), updated_at: Date.now()
    });
    jevexaWriteRegionalMirror(next);
    try {
        window.dispatchEvent(new CustomEvent('jevexa-regional-updated', { detail: { prefs: next } }));
    } catch (_) {}
    let user = null;
    try { user = currentUser; } catch (_) {}
    if (!user?.id || typeof supabaseClient === 'undefined' || !supabaseClient?.auth?.updateUser) {
        return { ok: true, accountSynced: false, guest: !user?.id, prefs: next };
    }
    const run = async () => {
        if (currentUser?.id !== user.id) return false;
        const { data, error } = await supabaseClient.auth.updateUser({
            data: { ...(currentUser?.user_metadata || user.user_metadata || {}),
                regional: next, timezone: next.timezone }
        });
        if (error) throw error;
        if (data?.user && currentUser?.id === user.id) currentUser = data.user;
        return true;
    };
    try {
        window.__jevexaRegionalWriteChain = (window.__jevexaRegionalWriteChain || Promise.resolve())
            .catch(() => {}).then(run);
        const accountSynced = await window.__jevexaRegionalWriteChain;
        return { ok: true, accountSynced: accountSynced === true, prefs: next };
    } catch (_) {
        if (options.toast !== false && typeof showToast === 'function') {
            showToast('Regional settings saved on this device. Account sync will retry when you reconnect.');
        }
        return { ok: true, accountSynced: false, prefs: next };
    }
}
// Account -> device sync with the stale-Auto fix: the merged winner is
// written to BOTH mirrors, so Auto on another device clears this
// device's manual zone. A newer local stamp is pushed back once.
function jevexaSyncRegionalFromAccount(user) {
    try {
        if (!user?.id) return jevexaRegionalPrefs();
        const local = jevexaReadRegionalMirror();
        const remote = jevexaAccountRegional(user);
        const merged = (local && remote) ? jevexaMergeRegional(local, remote)
            : (remote || local || jevexaNormalizeRegional(null));
        jevexaWriteRegionalMirror(merged);
        if (local && merged.updated_at === local.updated_at
            && local.updated_at > (remote?.updated_at || 0)
            && window.__jevexaRegionalPushedAt !== local.updated_at) {
            window.__jevexaRegionalPushedAt = local.updated_at;
            void jevexaSaveRegionalPrefs({ ...local }, { toast: false });
        }
        jevexaMaybeTravelPrompt();
        return merged;
    } catch (_) { return jevexaRegionalPrefs(); }
}
// Travel prompt: manual zone != device zone, once, with 30-day dismissal.
// Auto never prompts; GPS/IP country are never consulted.
function jevexaMaybeTravelPrompt() {
    try {
        if (typeof document === 'undefined' || !document.body) return;
        if (window.__jevexaTravelPromptShown) return;
        const prefs = jevexaRegionalPrefs();
        const device = jevexaDeviceTimezone();
        let dismissal = null;
        try { dismissal = JSON.parse(localStorage.getItem('jevexa_regional_travel_dismissal') || 'null'); } catch (_) {}
        const mod = jevexaRegionalModule();
        const decision = mod?.travelDecision
            ? mod.travelDecision(prefs.timezone, device, dismissal, Date.now(), { travelPrompt: prefs.travelPrompt })
            : { prompt: Boolean(prefs.travelPrompt && prefs.timezone && prefs.timezone !== device) };
        if (!decision.prompt) return;
        window.__jevexaTravelPromptShown = true;
        const show = () => {
            if (document.getElementById('jevexaTravelPrompt')) return;
            const t = jevexaRegionalT;
            const savedLabel = jevexaRegionalEscape(prefs.timezone.replace(/_/g, ' '));
            const deviceLabel = jevexaRegionalEscape(device.replace(/_/g, ' '));
            const banner = document.createElement('div');
            banner.id = 'jevexaTravelPrompt';
            banner.setAttribute('role', 'dialog');
            banner.setAttribute('aria-label', t('Timezone changed?'));
            banner.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);bottom:calc(18px + env(safe-area-inset-bottom));z-index:100003;width:min(480px,calc(100% - 24px));box-sizing:border-box;padding:16px 18px;border-radius:16px;border:1px solid rgba(148,163,255,.35);background:#212121;color:#ECECEC;box-shadow:0 22px 52px rgba(0,0,0,.55);font:inherit;font-size:13.5px;line-height:1.55';
            banner.innerHTML = `
              <strong style="display:block;font-size:14.5px;margin-bottom:4px">${jevexaRegionalEscape(t('Timezone changed?'))}</strong>
              <span>${jevexaRegionalEscape(t('Your saved timezone is'))} <strong>${savedLabel}</strong>, ${jevexaRegionalEscape(t('but this device is in'))} <strong>${deviceLabel}</strong>. ${jevexaRegionalEscape(t('Switch JEVEXA to this device timezone?'))}</span>
              <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:12px">
                <button type="button" data-travel="switch" style="height:36px;padding:0 16px;border:0;border-radius:10px;background:#6366F1;color:#fff;font:inherit;font-weight:650;cursor:pointer">${jevexaRegionalEscape(t('Switch'))}</button>
                <button type="button" data-travel="keep" style="height:36px;padding:0 16px;border:1px solid rgba(255,255,255,.22);border-radius:10px;background:transparent;color:inherit;font:inherit;font-weight:600;cursor:pointer">${jevexaRegionalEscape(t('Keep'))}</button>
                <button type="button" data-travel="never" style="height:36px;padding:0 12px;border:0;border-radius:10px;background:transparent;color:#A3A3A3;font:inherit;cursor:pointer">${jevexaRegionalEscape(t("Don't ask again"))}</button>
              </div>`;
            const dismiss = never => {
                try {
                    const record = mod?.travelDismissal
                        ? mod.travelDismissal(prefs.timezone, device, Date.now(), never)
                        : { zonePair: `${prefs.timezone}>${device}`, dismissedAt: Date.now(), never: Boolean(never) };
                    localStorage.setItem('jevexa_regional_travel_dismissal', JSON.stringify(record));
                } catch (_) {}
            };
            banner.addEventListener('click', async event => {
                const action = event.target?.closest?.('[data-travel]')?.dataset?.travel;
                if (!action) return;
                banner.remove();
                if (action === 'switch') {
                    dismiss(false);
                    await jevexaSaveRegionalPrefs({ timezone: device });
                    if (typeof showToast === 'function') showToast(t('Timezone updated.'), { confirmation: true });
                } else if (action === 'never') {
                    dismiss(true);
                    await jevexaSaveRegionalPrefs({ travelPrompt: false }, { toast: false });
                } else {
                    dismiss(false);
                }
            });
            document.body.appendChild(banner);
        };
        if (typeof setTimeout === 'function') setTimeout(show, 1200);
        else show();
    } catch (_) {}
}
// Currency preference save helper (Batch 3 hook): serialized account
// write of user_metadata.currency, same pattern as regional/notify.
// Accepts a currency code string or a prefs object; Batch 3 owns shape.
window.JEVEXA_SAVE_CURRENCY_PREF = async function saveCurrencyPref(currencyPref) {
    let user = null;
    try { user = currentUser; } catch (_) {}
    if (!user?.id || typeof supabaseClient === 'undefined' || !supabaseClient?.auth?.updateUser) {
        return { ok: false, accountSynced: false, guest: !user?.id };
    }
    const run = async () => {
        if (currentUser?.id !== user.id) return false;
        const { data, error } = await supabaseClient.auth.updateUser({
            data: { ...(currentUser?.user_metadata || user.user_metadata || {}), currency: currencyPref }
        });
        if (error) throw error;
        if (data?.user && currentUser?.id === user.id) currentUser = data.user;
        return true;
    };
    try {
        window.__jevexaCurrencyWriteChain = (window.__jevexaCurrencyWriteChain || Promise.resolve())
            .catch(() => {}).then(run);
        const accountSynced = await window.__jevexaCurrencyWriteChain;
        return { ok: accountSynced === true, accountSynced: accountSynced === true };
    } catch (_) {
        return { ok: false, accountSynced: false };
    }
};
window.JEVEXA_REGIONAL = {
    ...(jevexaRegionalModule() || {}),
    core: jevexaRegionalModule(),
    validZone: jevexaValidTimezone,
    deviceZone: jevexaDeviceTimezone,
    effectiveZone: jevexaEffectiveTimezone,
    allTimezones: jevexaAllTimezones,
    prefs: jevexaRegionalPrefs,
    savePrefs: jevexaSaveRegionalPrefs,
    syncFromAccount: jevexaSyncRegionalFromAccount,
    maybeTravelPrompt: jevexaMaybeTravelPrompt,
    formatDate: (value, options) => jevexaBoundFormat('formatDate', value, options),
    formatDateTime: (value, options) => jevexaBoundFormat('formatDateTime', value, options),
    formatTime: (value, options) => jevexaBoundFormat('formatTime', value, options),
    formatNumber: (value, options) => jevexaBoundFormat('formatNumber', value, options),
    formatRelative: (value, options) => jevexaBoundFormat('formatRelative', value, options),
    dayKey: (value, options) => jevexaBoundFormat('dayKey', value, options),
    greeting(name, options = {}) {
        const mod = jevexaRegionalModule();
        const prefs = jevexaRegionalPrefs();
        if (!prefs.greeting && options.force !== true) return '';
        if (mod?.greetingFor) {
            return mod.greetingFor(jevexaAppLanguage(), prefs,
                { ...options, name, deviceZone: jevexaDeviceTimezone() });
        }
        const hour = new Date().getHours();
        const key = hour >= 5 && hour <= 11 ? 'morning'
            : hour >= 12 && hour <= 16 ? 'afternoon'
            : hour >= 17 && hour <= 20 ? 'evening' : 'night';
        const base = { morning: 'Good morning', afternoon: 'Good afternoon',
            evening: 'Good evening', night: 'Working late?' }[key];
        return name ? `${base}, ${name}` : base;
    }
};
// Legacy alias: pre-r179 consumers (credits.js chat grouping, Settings)
// keep working unchanged on the regional engine.
window.JEVEXA_TIME = window.JEVEXA_REGIONAL;
// r179 welcome-credit queue client: pending banner with the exact local
// reset date/time + live 1s countdown, allocated banner (exact title,
// localized) with ack-on-dismiss, and the header notification bell.
// All state comes from the Worker (bootstrap payload / welcome-status /
// notifications endpoints); nothing here grants or invents credits.
const JEVEXA_WELCOME_PENDING_TEXT =
    'Your 100 welcome credits are pending. They will be added automatically on {reset_time} (in {countdown}).';
const JEVEXA_WELCOME_ADDED_TEXT = 'Your 100 Welcome Credits Have Been Added!';
let jevexaWelcomeCountdownTimer = null;
let jevexaWelcomeRecheckTimer = null;
let jevexaNotificationsCache = [];

function jevexaWelcomeT(source, params) {
    try { return window.JEVEXA_I18N?.t?.(source, params) || source; } catch (_) { return source; }
}
function jevexaWelcomeResetLabel(resetAt) {
    try {
        const label = window.JEVEXA_REGIONAL?.formatDateTime?.(resetAt);
        if (label && label !== '—') return label;
    } catch (_) {}
    const d = new Date(resetAt);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleString();
}
function jevexaWelcomeCountdownLabel(resetAt) {
    const total = Math.max(0, Math.floor((new Date(resetAt).getTime() - Date.now()) / 1000));
    const pad = n => String(n).padStart(2, '0');
    return {
        total,
        label: `${pad(Math.floor(total / 3600))}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`
    };
}
async function jevexaAuthedApi(path, options = {}) {
    let token = null;
    try {
        const res = await withTimeout(supabaseClient.auth.getSession(), 3500, 'Session read timed out').catch(() => null);
        token = res?.data?.session?.access_token || null;
    } catch (_) {}
    const controller = new AbortController();
    const tid = setTimeout(() => controller.abort(), 6000);
    try {
        const resp = await fetch(path, {
            ...options,
            credentials: 'include',
            signal: controller.signal,
            headers: {
                ...(options.body ? { 'Content-Type': 'application/json' } : {}),
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
                ...(options.headers || {})
            }
        });
        const payload = await resp.json().catch(() => null);
        return { ok: resp.ok, status: resp.status, payload };
    } catch (_) {
        return { ok: false, status: 0, payload: null };
    } finally {
        clearTimeout(tid);
    }
}
function jevexaWelcomeBannerEl() {
    let banner = document.getElementById('jevexaWelcomeBanner');
    if (banner) return banner;
    banner = document.createElement('div');
    banner.id = 'jevexaWelcomeBanner';
    banner.setAttribute('role', 'status');
    banner.setAttribute('aria-live', 'polite');
    // Text is rendered through JEVEXA_I18N.t() directly (with live
    // countdown params); the observer must not re-translate it.
    banner.setAttribute('data-i18n-skip', '');
    banner.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);bottom:calc(18px + env(safe-area-inset-bottom));z-index:100004;width:min(520px,calc(100% - 24px));box-sizing:border-box;padding:16px 18px;border-radius:16px;border:1px solid rgba(148,163,255,.35);background:#212121;color:#ECECEC;box-shadow:0 22px 52px rgba(0,0,0,.55);font:inherit;font-size:14px;line-height:1.55;display:flex;gap:12px;align-items:flex-start';
    document.body.appendChild(banner);
    return banner;
}
function jevexaDismissWelcomeBanner() {
    if (jevexaWelcomeCountdownTimer !== null) {
        clearInterval(jevexaWelcomeCountdownTimer);
        jevexaWelcomeCountdownTimer = null;
    }
    if (jevexaWelcomeRecheckTimer !== null) {
        clearTimeout(jevexaWelcomeRecheckTimer);
        jevexaWelcomeRecheckTimer = null;
    }
    document.getElementById('jevexaWelcomeBanner')?.remove();
}
function jevexaShowWelcomePendingBanner(resetAt) {
    if (!resetAt || typeof document === 'undefined' || !document.body) return;
    const banner = jevexaWelcomeBannerEl();
    banner.innerHTML = `
        <span aria-hidden="true" style="font-size:18px;line-height:1.3">⚡</span>
        <span data-welcome-pending-text style="flex:1;min-width:0"></span>
        <button type="button" data-welcome-dismiss aria-label="${jevexaRegionalEscape(jevexaWelcomeT('Dismiss'))}" style="flex:0 0 auto;width:32px;height:32px;border:1px solid rgba(255,255,255,.22);border-radius:9px;background:transparent;color:inherit;font:inherit;cursor:pointer">✕</button>`;
    const textEl = banner.querySelector('[data-welcome-pending-text]');
    const render = () => {
        const countdown = jevexaWelcomeCountdownLabel(resetAt);
        if (textEl) {
            textEl.textContent = jevexaWelcomeT(JEVEXA_WELCOME_PENDING_TEXT, {
                reset_time: jevexaWelcomeResetLabel(resetAt),
                countdown: countdown.label
            });
        }
        if (countdown.total <= 0 && jevexaWelcomeCountdownTimer !== null) {
            // Reset moment reached: allocation is due. Poll status (the
            // cron allocates within about a minute) instead of counting
            // into negative time.
            clearInterval(jevexaWelcomeCountdownTimer);
            jevexaWelcomeCountdownTimer = null;
            jevexaWelcomeRecheckTimer = setTimeout(() => { void jevexaCheckWelcomeStatus(true); }, 15000);
        }
    };
    render();
    if (jevexaWelcomeCountdownTimer !== null) clearInterval(jevexaWelcomeCountdownTimer);
    jevexaWelcomeCountdownTimer = setInterval(render, 1000);
    banner.querySelector('[data-welcome-dismiss]')?.addEventListener('click', () => {
        // Dismissing the pending banner is local only — the queue row and
        // the eventual allocated notification are untouched.
        jevexaDismissWelcomeBanner();
    });
}
function jevexaShowWelcomeAllocatedBanner() {
    if (typeof document === 'undefined' || !document.body) return;
    if (jevexaWelcomeCountdownTimer !== null) {
        clearInterval(jevexaWelcomeCountdownTimer);
        jevexaWelcomeCountdownTimer = null;
    }
    const banner = jevexaWelcomeBannerEl();
    banner.innerHTML = `
        <span aria-hidden="true" style="font-size:18px;line-height:1.3">🎉</span>
        <strong data-welcome-added-text style="flex:1;min-width:0;font-size:15px"></strong>
        <button type="button" data-welcome-ack aria-label="${jevexaRegionalEscape(jevexaWelcomeT('Dismiss'))}" style="flex:0 0 auto;width:32px;height:32px;border:1px solid rgba(255,255,255,.22);border-radius:9px;background:transparent;color:inherit;font:inherit;cursor:pointer">✕</button>`;
    const textEl = banner.querySelector('[data-welcome-added-text]');
    if (textEl) textEl.textContent = jevexaWelcomeT(JEVEXA_WELCOME_ADDED_TEXT);
    banner.querySelector('[data-welcome-ack]')?.addEventListener('click', async () => {
        jevexaDismissWelcomeBanner();
        await jevexaAuthedApi('/api/welcome-notification/ack', { method: 'POST', body: '{}' });
        void jevexaRefreshNotifications();
    });
}
// Bootstrap payload hook: a pending welcome shows the countdown banner;
// signup itself has already succeeded either way.
function jevexaHandleWelcomeBootstrap(payload) {
    try {
        const status = payload?.welcome?.status || payload?.status;
        if (status === 'pending') {
            jevexaShowWelcomePendingBanner(payload?.welcome?.reset_at || payload?.reset_at || payload?.eligible_after);
        }
    } catch (_) {}
}
// Login/session-restore poll: pending -> countdown banner; an unread
// allocated notification -> exact-title banner (ack on dismiss).
async function jevexaCheckWelcomeStatus(force = false) {
    try {
        if (!currentUser?.id) return null;
        if (!force && window.__jevexaWelcomeCheckedFor === currentUser.id) return null;
        window.__jevexaWelcomeCheckedFor = currentUser.id;
        const { ok, payload } = await jevexaAuthedApi('/api/welcome-status');
        if (!ok || !payload) {
            // Transient failure: allow the next auth-state pass to retry.
            if (window.__jevexaWelcomeCheckedFor === currentUser.id) {
                window.__jevexaWelcomeCheckedFor = null;
            }
            return null;
        }
        if (currentUser?.id !== window.__jevexaWelcomeCheckedFor) return null;
        if (payload.notification) {
            jevexaShowWelcomeAllocatedBanner();
        } else if (payload.status === 'pending') {
            jevexaShowWelcomePendingBanner(payload.reset_at || payload.eligible_after);
        }
        return payload;
    } catch (_) { return null; }
}
// --- Header notification bell (markup in index.html) -------------------
function jevexaNotificationTitle(item) {
    if (item?.type === 'welcome_credits_added'
        || item?.payload?.title_key === 'welcome_credits_added') {
        return jevexaWelcomeT(JEVEXA_WELCOME_ADDED_TEXT);
    }
    return String(item?.payload?.title || item?.type || 'Notification');
}
function jevexaRenderNotifications() {
    const dot = document.getElementById('jevexaNotificationsDot');
    const list = document.getElementById('jevexaNotificationsList');
    const unread = jevexaNotificationsCache.filter(n => !n.read_at).length;
    if (dot) dot.hidden = unread === 0;
    if (!list) return;
    if (!jevexaNotificationsCache.length) {
        list.innerHTML = `<li class="jevexa-notification-empty">${jevexaRegionalEscape(jevexaWelcomeT('No notifications yet.'))}</li>`;
        return;
    }
    list.innerHTML = jevexaNotificationsCache.map(item => `
        <li>
          <button type="button" class="jevexa-notification-item${item.read_at ? '' : ' is-unread'}" data-notification-id="${jevexaRegionalEscape(item.id)}">
            <span class="jevexa-notification-title">${jevexaRegionalEscape(jevexaNotificationTitle(item))}</span>
            <span class="jevexa-notification-time">${jevexaRegionalEscape(window.JEVEXA_REGIONAL?.formatDateTime?.(item.created_at) || '')}</span>
            ${item.read_at ? '' : '<span class="jevexa-notification-unread-dot" aria-hidden="true"></span>'}
          </button>
        </li>`).join('');
}
async function jevexaRefreshNotifications() {
    try {
        if (!currentUser?.id) return;
        const { ok, payload } = await jevexaAuthedApi('/api/notifications');
        if (!ok || !Array.isArray(payload?.notifications)) return;
        jevexaNotificationsCache = payload.notifications;
        jevexaRenderNotifications();
    } catch (_) {}
}
function jevexaSyncNotificationBell(signedIn) {
    const bell = document.getElementById('jevexaNotifications');
    if (bell) bell.hidden = !signedIn;
    if (!signedIn) {
        jevexaNotificationsCache = [];
        jevexaRenderNotifications();
        const panel = document.getElementById('jevexaNotificationsPanel');
        if (panel) panel.hidden = true;
        jevexaDismissWelcomeBanner();
        window.__jevexaWelcomeCheckedFor = null;
    }
}
function jevexaInitNotificationBell() {
    const bell = document.getElementById('jevexaNotifications');
    const toggle = document.getElementById('jevexaNotificationsToggle');
    const panel = document.getElementById('jevexaNotificationsPanel');
    if (!bell || !toggle || !panel || bell.dataset.bound === 'true') return;
    bell.dataset.bound = 'true';
    toggle.addEventListener('click', event => {
        event.stopPropagation();
        const open = panel.hidden;
        panel.hidden = !open;
        toggle.setAttribute('aria-expanded', String(open));
        if (open) void jevexaRefreshNotifications();
    });
    panel.addEventListener('click', async event => {
        const itemBtn = event.target?.closest?.('[data-notification-id]');
        if (!itemBtn) return;
        const id = itemBtn.dataset.notificationId;
        const item = jevexaNotificationsCache.find(n => n.id === id);
        if (item && !item.read_at) {
            item.read_at = new Date().toISOString();
            jevexaRenderNotifications();
            await jevexaAuthedApi('/api/notifications/read', {
                method: 'POST', body: JSON.stringify({ id })
            });
            if (item.type === 'welcome_credits_added') {
                await jevexaAuthedApi('/api/welcome-notification/ack', { method: 'POST', body: '{}' });
                jevexaDismissWelcomeBanner();
            }
        }
    });
    document.addEventListener('click', event => {
        if (!panel.hidden && !bell.contains(event.target)) {
            panel.hidden = true;
            toggle.setAttribute('aria-expanded', 'false');
        }
    });
    panel.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
            panel.hidden = true;
            toggle.setAttribute('aria-expanded', 'false');
            toggle.focus({ preventScroll: true });
        }
    });
}
window.JEVEXA_WELCOME = {
    handleBootstrap: jevexaHandleWelcomeBootstrap,
    checkStatus: jevexaCheckWelcomeStatus,
    showPending: jevexaShowWelcomePendingBanner,
    showAllocated: jevexaShowWelcomeAllocatedBanner,
    refreshNotifications: jevexaRefreshNotifications,
    syncBell: jevexaSyncNotificationBell
};
if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', jevexaInitNotificationBell, { once: true });
    } else {
        jevexaInitNotificationBell();
    }
}

// Guest travel check (signed-in runs from account sync above).
try {
    if (typeof document !== 'undefined' && typeof setTimeout === 'function') {
        setTimeout(() => { try { if (!currentUser) jevexaMaybeTravelPrompt(); } catch (_) {} }, 2500);
    }
} catch (_) {}
// User-bound persisted-plan cache: a previous account's plan on a shared
// browser must never label the next account's UI.
window.JEVEXA_PERSIST_PLAN = function persistPlan(plan, userId) {
    try {
        const clean = String(plan || 'free').trim().toLowerCase();
        localStorage.setItem('jevexa_persisted_plan', clean);
        if (userId) localStorage.setItem('jevexa_persisted_plan_user', String(userId));
        window.dispatchEvent(new CustomEvent('jevexa-plan-resolved', { detail: { plan: clean, userId: userId || null } }));
    } catch (_) {}
};
window.JEVEXA_CACHED_PLAN_FOR = function cachedPlanFor(userId) {
    try {
        const owner = localStorage.getItem('jevexa_persisted_plan_user');
        if (userId && owner && owner !== String(userId)) return null;
        return String(localStorage.getItem('jevexa_persisted_plan') || '').trim().toLowerCase() || null;
    } catch (_) { return null; }
};
// r120 S-11: resolve Profile/Settings plan display from Supabase results
// WITHOUT ever inventing Free. Supabase resolves { data: null, error }
// on failure (it does not reject), so .error must be read explicitly:
//   resolved    — a row actually returned a plan (genuine Free included);
//                 only this state may persist over the cached plan.
//   unavailable — a query errored/rejected and no source gave a plan.
//   missing     — queries succeeded but no row/plan exists yet.
// unavailable/missing never persist, and Manage plan stays visible when
// the cached plan is a paid one (mirror of the Billing S9 pattern).
window.JEVEXA_RESOLVE_PROFILE_PLAN = function resolveProfilePlan({ walletResult, profileResult, cachedPlan } = {}) {
    const labels = { free: 'Free', lite: 'Lite', starter: 'Lite', pro: 'Pro', max: 'Max', business: 'Max', ultra: 'Ultra' };
    const canon = { starter: 'lite', business: 'max' };
    const cleanPlan = value => {
        if (typeof value !== 'string') return null;
        const clean = value.trim().toLowerCase();
        return /^[a-z][a-z0-9 _-]{0,24}$/.test(clean) ? clean : null;
    };
    const labelFor = plan => labels[plan]
        || plan.replace(/[-_]+/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase());
    const cached = cleanPlan(cachedPlan);
    const cachedPaid = Boolean(cached && (canon[cached] || cached) !== 'free');
    const walletData = walletResult?.data || null;
    const profileData = profileResult?.data || null;
    const balance = walletData?.balance ?? profileData?.credits ?? null;
    const plan = cleanPlan(walletData?.plan) || cleanPlan(profileData?.plan);
    if (plan) {
        return {
            state: 'resolved', plan, label: labelFor(plan), balance,
            persist: true, showManage: (canon[plan] || plan) !== 'free'
        };
    }
    const failed = Boolean(walletResult?.error || profileResult?.error);
    return {
        state: failed ? 'unavailable' : 'missing',
        plan: null,
        label: failed ? 'Unavailable' : 'Initializing',
        balance,
        persist: false,
        showManage: cachedPaid
    };
};
function profileEditorHtml(user, { showCancel = false } = {}) {
    const meta = user?.user_metadata || {};
    const language = (() => {
        if (meta.language) return String(meta.language);
        try {
            const chat = JSON.parse(localStorage.getItem(`jevexa_${user.id}_chat_settings`) || '{}');
            if (chat.language) return String(chat.language);
        } catch (_) {}
        return String(window.JEVEXA_I18N?.getPreference?.() || 'auto');
    })();
    const timezone = String(meta.regional?.timezone ?? meta.timezone ?? '');
    const deviceTz = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (_) { return ''; } })();
    const langOptions = jevexaLanguageSelectorOptions().map(([v, label]) =>
        `<option value="${v}"${language === v ? ' selected' : ''}>${label}</option>`).join('');
    const tzList = jevexaAllTimezones();
    if (timezone && !tzList.includes(timezone)) tzList.unshift(timezone);
    const tzOptions = [`<option value=""${timezone === '' ? ' selected' : ''}>Auto${deviceTz ? ' (' + escapeHtml(deviceTz) + ')' : ''}</option>`]
        .concat(tzList.map(tz =>
            `<option value="${escapeHtml(tz)}"${timezone === tz ? ' selected' : ''}>${escapeHtml(tz.replace(/_/g, ' '))}</option>`)).join('');
    const hasDp = Boolean(getUserAvatarUrl(user));
    return `
    <form id="profileEditForm" class="jvp-edit-form" novalidate>
      <div class="jvp-dp-row">
        <div class="jvp-dp-wrap">
          <button type="button" id="profileDpButton" class="jvp-dp-button" aria-haspopup="menu" aria-expanded="false" aria-label="Edit profile picture">
            <span id="profileDpPreview" class="jvp-avatar jvp-avatar-lg">${avatarInnerHtml(user)}</span>
            <span class="jvp-dp-overlay" aria-hidden="true">Edit</span>
            <span class="jvp-dp-camera" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8h3l2-2.5h6L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13.5" r="3.4"/></svg></span>
          </button>
          <div id="profileDpMenu" class="jvp-dp-menu" role="menu" aria-label="Profile picture" hidden>
            <button type="button" role="menuitem" id="profileDpUpload">Upload a photo…</button>
            <button type="button" role="menuitem" id="profileDpRemove" class="is-danger" ${hasDp ? '' : 'hidden'}>Remove photo</button>
          </div>
          <input type="file" id="profileDpInput" accept="image/jpeg,image/png,image/webp" hidden>
        </div>
        <div class="jvp-dp-actions">
          <p class="jvp-dp-title">Profile picture</p>
          <p class="jvp-dp-hint">Click your photo to upload or remove it. JPG, PNG or WebP, up to 5 MB — you can crop and zoom before saving.</p>
        </div>
      </div>
      <label>Full name<input id="profileEditName" name="full_name" value="${escapeHtml(getUserName(user))}" minlength="2" maxlength="80" required autocomplete="name"></label>
      <label>Username<input id="profileEditUsername" name="username" value="${escapeHtml(String(meta.username || ''))}" maxlength="30" autocomplete="username" placeholder="Choose a username"><small class="settings-muted">Display label shown on your profile. Usernames are unique — if yours is taken, you will be asked to choose another.</small></label>
      <label>Bio<textarea id="profileEditBio" name="bio" rows="3" maxlength="160" placeholder="A short line about you…">${escapeHtml(String(meta.bio || ''))}</textarea></label>
      <label>Preferred language<select id="profileEditLanguage" name="language">${langOptions}</select></label>
      <label>Timezone<select id="profileEditTimezone" name="timezone">${tzOptions}</select></label>
      <label>Email address<input id="profileEditEmail" value="${escapeHtml(user?.email || '')}" readonly disabled></label>
      <p class="jvp-dp-hint">Your email is managed by your sign-in provider.</p>
      <p id="profileEditError" class="jvp-edit-error" role="alert" hidden></p>
      <div class="jvp-actions">
        <button type="submit" id="profileEditSave" class="jvp-primary">Save profile</button>
        ${showCancel ? '<button type="button" id="profileEditCancel" class="jvp-secondary">Cancel</button>' : ''}
      </div>
    </form>`;
}
function bindProfileEditor(root, user, { onSaved = null, onCancel = null } = {}) {
    const form = root.querySelector('#profileEditForm');
    if (!form) return;
    let pendingAvatar; // undefined = unchanged, '' = remove, data URL = new DP
    const preview = form.querySelector('#profileDpPreview');
    const input = form.querySelector('#profileDpInput');
    const removeBtn = form.querySelector('#profileDpRemove');
    const dpButton = form.querySelector('#profileDpButton');
    const dpMenu = form.querySelector('#profileDpMenu');
    const errorNode = form.querySelector('#profileEditError');
    const showError = message => {
        if (errorNode) { errorNode.textContent = message || ''; errorNode.hidden = !message; }
        if (message) showToast(message);
    };
    const setPreview = url => {
        if (!preview) return;
        const initials = escapeHtml(getUserInitials(user));
        preview.innerHTML = `<span aria-hidden="true">${initials}</span>` + (url
            ? `<img src="${escapeHtml(url)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : '');
        if (removeBtn) removeBtn.hidden = !url;
    };
    const closeDpMenu = () => {
        if (dpMenu) dpMenu.hidden = true;
        dpButton?.setAttribute('aria-expanded', 'false');
    };
    dpButton?.addEventListener('click', event => {
        event.stopPropagation();
        const open = dpMenu ? dpMenu.hidden : false;
        if (dpMenu) dpMenu.hidden = !open;
        dpButton.setAttribute('aria-expanded', String(open));
        if (open) dpMenu?.querySelector('#profileDpUpload')?.focus({ preventScroll: true });
    });
    document.addEventListener('click', event => {
        if (dpMenu && !dpMenu.hidden && !form.contains(event.target)) closeDpMenu();
    });
    form.addEventListener('keydown', event => {
        if (event.key === 'Escape' && dpMenu && !dpMenu.hidden) {
            // B7 layered Esc: closing the DP menu must not also close
            // Settings/Profile via the document-level Esc handler.
            event.stopPropagation();
            event.preventDefault();
            closeDpMenu();
            dpButton?.focus({ preventScroll: true });
        }
    });
    const handleDpFile = async file => {
        if (!file) return;
        showError('');
        const result = await openProfileDpCropDialog(file);
        if (!result) return;
        if (result.error) { showError(result.error?.message || 'That image could not be used as a profile picture.'); return; }
        pendingAvatar = result.dataUrl;
        form.dataset.dpDirty = 'true';
        setPreview(pendingAvatar);
        showToast('Profile picture ready — press Save profile to apply it everywhere.');
    };
    form.querySelector('#profileDpUpload')?.addEventListener('click', () => { closeDpMenu(); input?.click(); });
    input?.addEventListener('change', async () => {
        const file = input.files?.[0];
        input.value = '';
        await handleDpFile(file);
    });
    dpButton?.addEventListener('dragover', event => { event.preventDefault(); dpButton.classList.add('is-dragover'); });
    dpButton?.addEventListener('dragleave', () => dpButton.classList.remove('is-dragover'));
    dpButton?.addEventListener('drop', async event => {
        event.preventDefault();
        dpButton.classList.remove('is-dragover');
        await handleDpFile(event.dataTransfer?.files?.[0]);
    });
    form.addEventListener('paste', async event => {
        const file = [...(event.clipboardData?.files || [])].find(f => f.type.startsWith('image/'));
        if (file) { event.preventDefault(); await handleDpFile(file); }
    });
    removeBtn?.addEventListener('click', () => {
        closeDpMenu();
        pendingAvatar = '';
        form.dataset.dpDirty = 'true';
        setPreview('');
        showToast('Profile picture will be removed when you save.');
    });
    form.querySelector('#profileEditCancel')?.addEventListener('click', () => onCancel?.());
    form.addEventListener('submit', async event => {
        event.preventDefault();
        showError('');
        const cleanName = form.querySelector('#profileEditName')?.value.trim() || '';
        const username = (form.querySelector('#profileEditUsername')?.value.trim() || '').replace(/^@/, '').toLowerCase();
        const bio = form.querySelector('#profileEditBio')?.value.trim() || '';
        const language = form.querySelector('#profileEditLanguage')?.value || 'auto';
        const timezone = form.querySelector('#profileEditTimezone')?.value || '';
        if (timezone && !jevexaValidTimezone(timezone)) { showError('That timezone is not valid. Choose Auto or a listed timezone.'); return; }
        if (cleanName.length < 2) { showError('Enter a name with at least 2 characters.'); return; }
        if (username && !/^[a-z0-9_.-]{3,30}$/.test(username)) {
            showError('Username must be 3–30 letters, numbers, dots, dashes or underscores.');
            return;
        }
        // S13: reserved names cannot be claimed as a display username.
        // True uniqueness needs a database constraint (owner decision);
        // until then the username is a display label, not a unique handle.
        if (username && ['admin','jevexa','jevexaai','support','official','system','root','moderator','staff','help','billing','security','owner','founder'].includes(username)) {
            showError('That username is reserved. Please choose another.');
            return;
        }
        const saveBtn = form.querySelector('#profileEditSave');
        if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = 'Saving…'; }
        // Final-master: claim username uniqueness server-side first.
        // 409 taken -> stop with a clear error. 503 not-enabled-yet ->
        // continue with the honest display-label behaviour.
        // r118 fail-closed: only the explicit pre-migration
        // username_not_enabled 503 may fall through to display-label
        // saving. Any other claim failure stops the save so a future
        // unique constraint can never be silently bypassed.
        const previousUsername = String((currentUser?.user_metadata?.username) || '').replace(/^@/, '').toLowerCase();
        if (username !== previousUsername) {
            let claimOk = false;
            try {
                const session = (await supabaseClient.auth.getSession())?.data?.session;
                if (!session?.access_token) throw new Error('no-session');
                const claimRes = await fetch('/api/profile/username', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
                    body: JSON.stringify({ username })
                });
                const claimBody = await claimRes.json().catch(() => ({}));
                if (claimRes.ok && claimBody?.unique === true) claimOk = true;
                else if (claimRes.status === 503 && claimBody?.code === 'username_not_enabled') claimOk = true;
                else {
                    // r120 S-04: honest, specific failure — 409 taken and
                    // 503 unavailable stop the save with a clear reason;
                    // an object-shaped error never renders as [object …].
                    const serverError = typeof claimBody?.error === 'string'
                        ? claimBody.error
                        : (typeof claimBody?.error?.message === 'string' ? claimBody.error.message : '');
                    showError(
                        claimRes.status === 409 || claimBody?.code === 'username_taken'
                            ? 'That username is already taken. Please choose another.'
                            : claimRes.status === 503
                                ? (serverError || 'Username saving is temporarily unavailable. Please try again shortly.')
                                : (serverError || 'Username could not be saved right now. Please try again.')
                    );
                    if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = 'Save profile'; }
                    return;
                }
            } catch (_) {
                showError('Username could not be saved right now. Please check your connection and try again.');
                if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = 'Save profile'; }
                return;
            }
            if (!claimOk) return;
        }
        try {
            // Spread the freshest metadata (currentUser), not the user
            // captured when the editor rendered: notification/personalization
            // saves earlier in this Settings session must not be reverted.
            const freshMeta = (currentUser && currentUser.id === user.id)
                ? (currentUser.user_metadata || {}) : (user.user_metadata || {});
            const profileSavedAt = Date.now();
            const regionalPrefs = jevexaNormalizeRegional(
                { ...jevexaRegionalPrefs(), timezone, updated_at: profileSavedAt });
            const meta = { ...freshMeta, full_name: cleanName, name: cleanName, username, bio, language, timezone,
                regional: regionalPrefs,
                // S7: keep the personalization copy in step, or an older
                // personalization merge can revert this language choice.
                personalization: { ...(freshMeta.personalization && typeof freshMeta.personalization === 'object' ? freshMeta.personalization : {}), language },
                personalization_updated_at: profileSavedAt };
            if (pendingAvatar !== undefined) meta.avatar_url = pendingAvatar;
            const { data, error } = await supabaseClient.auth.updateUser({ data: meta });
            if (error) throw error;
            const updatedUser = data?.user || { ...user, user_metadata: meta };
            // No client profiles write: migration #48 keeps client grants
            // on profiles OFF (guard trigger); auth metadata above is the
            // save, and the worker maintains the profiles mirror server-side.
            currentUser = updatedUser;
            delete form.dataset.dpDirty;
            let localSyncOk = true;
            try {
                const key = `jevexa_${user.id}_chat_settings`;
                const existing = JSON.parse(localStorage.getItem(key) || '{}');
                localStorage.setItem(key, JSON.stringify({ ...existing, language, _personalizationUpdatedAt: profileSavedAt }));
                jevexaWriteRegionalMirror(regionalPrefs);
            } catch (_) { localSyncOk = false; }
            renderUserAccount(updatedUser);
            const langResult = await applyJevexaLanguage(language, { userChoice: true });
            window.dispatchEvent(new CustomEvent('jevexa-profile-updated', { detail: { user: updatedUser } }));
            window.dispatchEvent(new CustomEvent('jevexa-chat-settings-updated'));
            // Language failure is an error: never mark it confirmation,
            // or "Helpful confirmations OFF" would suppress it silently.
            showToast(!langResult.ok ? 'Profile saved, but the language could not load. Please check your connection and try again.' : (localSyncOk ? 'Profile saved.' : 'Profile saved to your account. This browser could not cache it locally.'), langResult.ok ? { confirmation: true } : {});
            onSaved?.(updatedUser);
        } catch (error) {
            console.error('Profile save error:', error);
            showError('Profile could not be saved. Please check your connection and try again.');
        } finally {
            if (saveBtn?.isConnected) { saveBtn.disabled = false; saveBtn.textContent = 'Save profile'; }
        }
    });
}

function openJevexaSupport() {
    if (typeof window.JEVEXA_SUPPORT_MODAL_OPEN === 'function') {
        window.JEVEXA_SUPPORT_MODAL_OPEN();
        return;
    }
    const body = [`Page URL: ${window.location.href}`];
    if (currentUser?.email) body.push(`Account email: ${currentUser.email}`);
    body.push('Describe your issue:');

    const query = new URLSearchParams({
        subject: '[JEVEXA Support] ',
        body: body.join('\n\n')
    });
    window.location.href = `mailto:support@jevexaai.com?${query.toString()}`;
}

window.JEVEXA_OPEN_SUPPORT = openJevexaSupport;

function removeUserAccountUI() {
    document.getElementById('jevexaAccountUI')?.remove();
    document.getElementById('navLogoutBtn')?.remove();
    document.getElementById('jevexaProfilePanel')?.remove();
    // Keep an open Profile/Settings overlay alive when the header account
    // UI re-renders (e.g. after saving profile inside Settings).
    const accountBackdrop = document.getElementById('jevexaAccountBackdrop');
    if (accountBackdrop && !accountBackdrop.querySelector('#settingsPanel, .jvp-card')) {
        accountBackdrop.remove();
    }
}

function closeAccountDropdownMenu(restoreFocus = false) {
    const panel = document.getElementById('jevexaProfilePanel');
    const toggle = document.getElementById('jevexaAccountUI')?.querySelector('.jevexa-account-toggle');
    if (panel) {
        panel.classList.remove('open');
        panel.style.display = 'none';
    }
    if (toggle) {
        toggle.setAttribute('aria-expanded', 'false');
        if (restoreFocus) toggle.focus({ preventScroll: true });
    }
}

function renderUserAccount(user) {
    if (!user) return;
    applyJevexaDisplayPrefs(user);

    removeUserAccountUI();

    const navActions = document.querySelector('.nav-actions');
    if (!navActions) return;

    const name = getUserName(user);
    const email = user.email || '';
    const initials = getUserInitials(user);

    const account = document.createElement('div');
    account.id = 'jevexaAccountUI';

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'jevexa-account-toggle';
    button.setAttribute('aria-label', `${initials} ${name} — Open account menu`);
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-controls', 'jevexaProfilePanel');
    button.setAttribute('aria-expanded', 'false');
    button.innerHTML = `
        <span class="jevexa-account-avatar">${avatarInnerHtml(user)}</span>
        <span class="jevexa-account-name">${escapeHtml(name)}</span>
        <span class="jevexa-account-caret" aria-hidden="true">⌄</span>
    `;

    const menu = document.createElement('div');
    menu.id = 'jevexaProfilePanel';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', 'Account menu');
    menu.innerHTML = `
        <div style="display:flex;gap:12px;align-items:center;padding:8px 6px 14px;border-bottom:1px solid rgba(255,255,255,.08);">
            <div class="jevexa-account-avatar" style="width:42px;height:42px;font-size:14px;">${avatarInnerHtml(user)}</div>
            <div style="min-width:0;flex:1;">
                <div style="font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(name)}</div>
                <div style="font-size:12px;opacity:.68;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(email)}</div>
            </div>
        </div>
        <div style="padding:10px 6px 4px;font-size:11px;opacity:.6;text-transform:uppercase;letter-spacing:.08em;">Account</div>
        <button type="button" role="menuitem" data-account-action="profile" class="jevexa-account-menu-item">👤 Profile</button>
        <button type="button" role="menuitem" data-account-action="settings" class="jevexa-account-menu-item">⚙ Settings</button>
        <button type="button" role="menuitem" data-account-action="manage-billing" class="jevexa-account-menu-item">💳 Manage Subscription</button>
        <div style="height:1px;background:rgba(255,255,255,.08);margin:8px 0;"></div>
        <button type="button" role="menuitem" data-account-action="logout" class="jevexa-account-menu-item is-danger">↪ Logout</button>
    `;

    account.append(button, menu);
    const mobileToggleEl = document.getElementById('mobileToggle');
    navActions.insertBefore(account, mobileToggleEl || null);

    window.JEVEXA_SAFE_INTERACTION.bind(button, 'click', (event) => {
        event.stopPropagation();
        closeMobileMenu();
        const isOpen = !(menu.classList.contains('open') || menu.style.display === 'block');
        menu.classList.toggle('open', isOpen);
        menu.style.display = isOpen ? 'block' : 'none';
        button.setAttribute('aria-expanded', String(isOpen));
    });

    window.JEVEXA_SAFE_INTERACTION.bind(menu, 'click', async (event) => {
        const actionButton = event.target.closest('[data-account-action]');
        if (!actionButton) return;

        const action = actionButton.dataset.accountAction;
        closeAccountDropdownMenu(false);

        if (action === 'logout') await logoutUser({ scope: 'local' });
        if (action === 'profile') openProfileView(user);
        if (action === 'settings') openSettingsView(user);
        if (action === 'manage-billing') await openPolarBillingPortal();
    }, { getKey: event => event.target instanceof Element ? event.target.closest('[data-account-action]') || menu : menu });

    menu.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
            event.stopPropagation();
            closeAccountDropdownMenu(true);
        }
    });

    if (!window.__jevexaAccountOutsideClickBound) {
        window.JEVEXA_SAFE_INTERACTION.bind(document, 'click', event => {
            const liveAccount = document.getElementById('jevexaAccountUI');
            const liveMenu = document.getElementById('jevexaProfilePanel');
            if (liveMenu && liveAccount && !liveAccount.contains(event.target)) {
                closeAccountDropdownMenu(false);
            }
        }, {
            getKey: event => event.target instanceof Element ? event.target.closest('#jevexaAccountUI') || event.target : document,
            preventDefaultOnDebounce: false
        });
        window.__jevexaAccountOutsideClickBound = true;
    }
}

if (!window.__jevexaDrawerAccountActionsBound) {
    window.__jevexaDrawerAccountActionsBound = true;
    window.JEVEXA_SAFE_INTERACTION.bind(document, 'click', async event => {
        const btn = event.target instanceof Element ? event.target.closest('[data-account-drawer-action]') : null;
        if (!btn) return;
        event.preventDefault();
        const action = btn.dataset.accountDrawerAction;
        closeMobileMenu();
        if (action === 'logout') {
            await logoutUser({ scope: 'local' });
        } else if (action === 'profile') {
            if (currentUser) openProfileView(currentUser);
            else openLogin();
        } else if (action === 'settings') {
            if (currentUser) openSettingsView(currentUser);
            else openLogin();
        }
    }, {
        matches: event => event.target instanceof Element && Boolean(event.target.closest('[data-account-drawer-action]')),
        getKey: event => event.target instanceof Element ? event.target.closest('[data-account-drawer-action]') || document : document
    });
}

function escapeHtml(value) {
    return String(value)
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#039;');
}

function closeAccountOverlay(backdrop) {
    const el = backdrop || document.getElementById('jevexaAccountBackdrop');
    if (el) el.style.display = 'none';
    document.body.classList.remove('jevexa-overlay-open');
    // B7: return focus to the element that opened Settings/Profile.
    const opener = el?._returnFocusTo;
    if (el) el._returnFocusTo = null;
    if (opener && opener.isConnected && typeof opener.focus === 'function'
        && opener.getClientRects?.().length) {
        try { opener.focus({ preventScroll: true }); } catch (_) {}
    }
}
function showAccountOverlay(backdrop, mode) {
    if (backdrop.style.display !== 'flex') {
        const active = document.activeElement;
        backdrop._returnFocusTo = (active && active !== document.body
            && !backdrop.contains(active)) ? active : null;
    }
    backdrop.dataset.mode = mode || 'profile';
    backdrop.style.display = 'flex';
    // Settings is a full-screen surface on mobile AND desktop (owner
    // r110), never a small modal: no backdrop padding/gutter, no panel
    // radius or size cap, no backdrop scroll/clipping. Inline !important
    // wins over the padded-backdrop rules in styles.css and the capped
    // panel in flagship.css without changing the hash-pinned injected
    // settings stylesheet. Profile keeps its centred card.
    const set = (prop, value) => backdrop.style.setProperty(prop, value, 'important');
    const clear = prop => backdrop.style.removeProperty(prop);
    if (backdrop.dataset.mode === 'settings') {
        set('padding', '0');
        set('overflow', 'hidden');
        set('align-items', 'stretch');
        set('justify-content', 'stretch');
    } else {
        clear('padding');
        clear('overflow');
        clear('align-items');
        clear('justify-content');
    }
    document.body.classList.add('jevexa-overlay-open');
}
function makeSettingsPanelFullScreen(panel) {
    if (!panel) return;
    const set = (prop, value) => panel.style.setProperty(prop, value, 'important');
    set('width', '100%');
    set('max-width', 'none');
    set('height', '100dvh');
    set('max-height', '100dvh');
    set('margin', '0');
    set('border-radius', '0');
    set('border', '0');
    set('flex', '1 1 auto');
    set('min-height', '0');
    // Inner panes scroll, never the page: prevents overlap/clipping of
    // the sidebar or content on short/mobile viewports.
    const main = panel.querySelector(':scope > main');
    if (main) {
        main.style.setProperty('min-height', '0', 'important');
        main.style.setProperty('min-width', '0', 'important');
        main.style.setProperty('overflow-y', 'auto', 'important');
        main.style.setProperty('overflow-x', 'hidden', 'important');
    }
    const aside = panel.querySelector(':scope > aside');
    if (aside) aside.style.setProperty('min-height', '0', 'important');
}
function ensureAccountOverlay() {
    let backdrop = document.getElementById('jevexaAccountBackdrop');
    if (!backdrop) {
        backdrop = document.createElement('div');
        backdrop.id = 'jevexaAccountBackdrop';
        backdrop.style.cssText = `
            position:fixed;inset:0;display:none;align-items:center;justify-content:center;
            padding:20px;background:rgba(0,0,0,.62);backdrop-filter:blur(8px);z-index:100000;
        `;
        document.body.appendChild(backdrop);
        window.JEVEXA_SAFE_INTERACTION.bind(backdrop, 'click', async event => {
            if (event.target !== backdrop || backdrop.dataset.mode === 'settings') return;
            if (typeof backdrop._confirmDiscardSettingsEdits === 'function'
                && !(await backdrop._confirmDiscardSettingsEdits())) return;
            closeAccountOverlay(backdrop);
        });
        // B7 focus trap: aria-modal Settings/Profile must keep Tab focus
        // inside the overlay and wrap at both ends.
        backdrop.addEventListener('keydown', event => {
            if (event.key !== 'Tab' || backdrop.style.display !== 'flex') return;
            const focusable = [...backdrop.querySelectorAll(
                'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
            )].filter(el => el.getClientRects().length
                && getComputedStyle(el).visibility !== 'hidden');
            if (!focusable.length) { event.preventDefault(); return; }
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            const active = document.activeElement;
            if (!backdrop.contains(active)) {
                event.preventDefault();
                (event.shiftKey ? last : first).focus({ preventScroll: true });
            } else if (event.shiftKey && active === first) {
                event.preventDefault();
                last.focus({ preventScroll: true });
            } else if (!event.shiftKey && active === last) {
                event.preventDefault();
                first.focus({ preventScroll: true });
            }
        });
        document.addEventListener('keydown', async event => {
            if (event.key !== 'Escape' || backdrop.style.display !== 'flex') return;
            // B7 layered Esc: an open DP menu consumes Esc first, even if
            // focus has moved outside the profile form.
            const dpMenu = backdrop.querySelector('#profileDpMenu');
            if (dpMenu && !dpMenu.hidden) {
                dpMenu.hidden = true;
                const dpButton = backdrop.querySelector('#profileDpButton');
                dpButton?.setAttribute('aria-expanded', 'false');
                dpButton?.focus({ preventScroll: true });
                return;
            }
            // Unsaved edits confirm before discarding (B6); the guard is
            // installed by openSettingsView / profile edit on the backdrop.
            if (typeof backdrop._confirmDiscardSettingsEdits === 'function'
                && !(await backdrop._confirmDiscardSettingsEdits())) return;
            closeAccountOverlay(backdrop);
        });
    }
    return backdrop;
}

// r117: portal open with an optional safe upgrade fallback. Only the
// server's explicit no_polar_subscription code (manual/test paid plan,
// no Polar customer) may route to checkout — a genuine portal outage
// must never push an existing subscriber toward a duplicate checkout
// (the server 409 guard remains the backstop). A lower requested plan
// is never auto-checked-out: paying would downgrade the account
// immediately, so that direction goes to support instead.
const JEVEXA_PLAN_RANK = Object.freeze({ free: 0, lite: 1, pro: 2, max: 3, ultra: 4 });
function jevexaCanonPlan(raw) {
    const key = String(raw || '').trim().toLowerCase();
    const mapped = { starter: 'lite', business: 'max' }[key] || key;
    return Object.hasOwn(JEVEXA_PLAN_RANK, mapped) ? mapped : null;
}
async function openPolarBillingPortal(options = {}) {
    try {
        const session = await supabaseClient?.auth?.getSession?.();
        const token = session?.data?.session?.access_token;
        if (!token) {
            showToast('Please sign in to manage your subscription.');
            openLogin();
            return;
        }
        const res = await fetch('/api/billing/polar/portal', {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}` }
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data?.portalUrl) {
            const target = new URL(data.portalUrl);
            if (target.protocol === 'https:' && ['polar.sh', 'checkout.polar.sh', 'portal.polar.sh'].some(h => target.host === h || target.host.endsWith('.' + h))) {
                window.location.assign(target.href);
                return;
            }
        }
        if (data?.code === 'no_polar_subscription') {
            const fallbackPlan = jevexaCanonPlan(options.fallbackPlan);
            const currentPlan = jevexaCanonPlan(options.currentPlan);
            if (fallbackPlan && fallbackPlan !== 'free') {
                if (currentPlan && JEVEXA_PLAN_RANK[fallbackPlan] < JEVEXA_PLAN_RANK[currentPlan]) {
                    showToast('Your current plan is higher than the selected plan. To move to a lower plan, contact support@jevexaai.com so your credits are handled safely.');
                    return;
                }
                const cycle = options.cycle === 'annual' || options.cycle === 'yearly' ? 'annual' : 'monthly';
                window.location.assign(`/checkout?plan=${encodeURIComponent(fallbackPlan)}&cycle=${cycle}`);
                return;
            }
            showToast(window.JEVEXA_I18N?.t ? window.JEVEXA_I18N.t("You don't have an active paid subscription yet.") : "You don't have an active paid subscription yet.");
            return;
        }
        showToast(data?.error || 'Billing portal is unavailable right now. Please try again later or contact support@jevexaai.com.');
    } catch {
        showToast('Could not open the subscription portal. Please retry or email support@jevexaai.com.');
    }
}
window.JEVEXA_OPEN_POLAR_PORTAL = openPolarBillingPortal;

// [fix-2026-12-23:plan-change-portal:start]
// Backend returns HTTP 409 { code: 'plan_change_via_portal' |
// 'subscription_already_active', currentPlan, requestedPlan, message } when an
// existing subscriber picks a plan. Never start a duplicate checkout for
// these: explain and offer the billing portal instead. Plan names are
// whitelist-mapped and all text is set via textContent (no markup injection).
const JEVEXA_PLAN_LABELS = Object.freeze({ free: 'Free', lite: 'Lite', pro: 'Pro', max: 'Max', ultra: 'Ultra' });
function jevexaPlanLabel(plan) {
    return JEVEXA_PLAN_LABELS[String(plan || '').trim().toLowerCase()] || '';
}
function getPlanChangePortalMessage(result) {
    const serverMessage = typeof result?.message === 'string' ? result.message.trim().slice(0, 300) : '';
    if (serverMessage) return serverMessage;
    const current = jevexaPlanLabel(result?.currentPlan);
    const requested = jevexaPlanLabel(result?.requestedPlan);
    if (result?.code === 'subscription_already_active') {
        return current
            ? `Your ${current} plan is already active. Manage it in the billing portal — no duplicate checkout was started.`
            : 'This plan is already active on your account. Manage it in the billing portal — no duplicate checkout was started.';
    }
    if (current && requested) {
        return `You already have an active ${current} plan. To switch to ${requested}, change your plan in the billing portal — no new checkout was started.`;
    }
    return 'You already have an active subscription. Change your plan in the billing portal — no new checkout was started.';
}
function isPlanChangePortalResult(status, result) {
    return status === 409 && (result?.code === 'plan_change_via_portal' || result?.code === 'subscription_already_active');
}
// [fix-2026-12-23:plan-change-portal:end]
function showPlanChangePortalPrompt(result) {
    const message = getPlanChangePortalMessage(result);
    let prompt = document.getElementById('jevexaPlanChangePrompt');
    if (!prompt) {
        prompt = document.createElement('div');
        prompt.id = 'jevexaPlanChangePrompt';
        prompt.setAttribute('role', 'alertdialog');
        prompt.setAttribute('aria-modal', 'true');
        prompt.setAttribute('aria-label', 'Manage your plan');
        prompt.style.cssText = 'position:fixed;inset:0;display:none;align-items:center;justify-content:center;padding:20px;background:rgba(0,0,0,.62);backdrop-filter:blur(8px);z-index:100001;';
        const card = document.createElement('div');
        card.style.cssText = 'width:min(460px,100%);border:1px solid rgba(139,92,246,.35);border-radius:22px;padding:26px;background:#14101f;color:#f4f1ff;box-shadow:0 24px 60px rgba(0,0,0,.45);';
        const title = document.createElement('h3');
        title.textContent = 'Manage your plan';
        title.style.cssText = 'margin:0 0 10px;font-size:1.15rem;';
        const body = document.createElement('p');
        body.id = 'jevexaPlanChangePromptMessage';
        body.style.cssText = 'margin:0 0 20px;line-height:1.55;opacity:.92;';
        const actions = document.createElement('div');
        actions.style.cssText = 'display:flex;flex-wrap:wrap;gap:10px;';
        const portalBtn = document.createElement('button');
        portalBtn.type = 'button';
        portalBtn.id = 'jevexaPlanChangePortalBtn';
        portalBtn.textContent = 'Manage plan in billing portal';
        portalBtn.style.cssText = 'flex:1 1 200px;padding:12px 16px;border:0;border-radius:12px;background:#7c3aed;color:#fff;font-weight:600;cursor:pointer;';
        portalBtn.addEventListener('click', () => { void openPolarBillingPortal(); });
        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.textContent = 'Not now';
        closeBtn.style.cssText = 'padding:12px 16px;border-radius:12px;background:transparent;color:inherit;border:1px solid rgba(255,255,255,.25);cursor:pointer;';
        closeBtn.addEventListener('click', () => { prompt.style.display = 'none'; });
        actions.append(portalBtn, closeBtn);
        card.append(title, body, actions);
        prompt.appendChild(card);
        document.body.appendChild(prompt);
    }
    const bodyEl = prompt.querySelector('#jevexaPlanChangePromptMessage');
    if (bodyEl) bodyEl.textContent = message;
    prompt.style.display = 'flex';
    prompt.querySelector('#jevexaPlanChangePortalBtn')?.focus({ preventScroll: true });
    if (typeof showToast === 'function') showToast(message);
}
window.JEVEXA_SHOW_PLAN_CHANGE_PORTAL_PROMPT = showPlanChangePortalPrompt;
window.JEVEXA_IS_PLAN_CHANGE_PORTAL_RESULT = isPlanChangePortalResult;

function openProfileView(user) {
    const backdrop = ensureAccountOverlay();
    delete backdrop._confirmDiscardSettingsEdits;

    const name = getUserName(user);
    const email = user?.email || '';
    const initials = getUserInitials(user);
    const userTimezone = String(user?.user_metadata?.timezone || '').trim();
    const created = user?.created_at ? window.JEVEXA_TIME.formatDate(user.created_at) : '—';

    // Initial letter sits behind the DP; a broken/slow DP removes itself
    // instead of showing alt text clipped inside the circle.
    const avatarContent = avatarInnerHtml(user);
    const profileUsername = String(user?.user_metadata?.username || '').trim();
    const profileBio = String(user?.user_metadata?.bio || '').trim();

    // r120 S-11: no cached plan means "not known yet", never Free.
    const cachedPlanRaw = (() => {
        try { return window.JEVEXA_CACHED_PLAN_FOR(user?.id) || null; } catch (_) { return null; }
    })();
    const cachedPlanLabel = (() => {
        const planMap = { free: 'Free', lite: 'Lite', starter: 'Lite', pro: 'Pro', max: 'Max', business: 'Max', ultra: 'Ultra' };
        return cachedPlanRaw ? (planMap[cachedPlanRaw] || cachedPlanRaw) : null;
    })();
    const cachedPlanPaid = Boolean(cachedPlanRaw
        && ({ starter: 'lite', business: 'max' }[cachedPlanRaw] || cachedPlanRaw) !== 'free');

    backdrop.innerHTML = `
        <section class="jvp-card" role="dialog" aria-modal="true" aria-labelledby="profileTitle">
            <div class="jvp-head">
                <div><p class="jvp-eyebrow">JEVEXA account</p><h3 id="profileTitle">Profile</h3></div>
                <button id="profileClose" type="button" class="jvp-close" aria-label="Close profile">&times;</button>
            </div>
            <div class="jvp-identity">
                <div id="profileAvatar" class="jvp-avatar">${avatarContent}</div>
                <div class="jvp-identity-text">
                    <p class="jvp-name">${escapeHtml(name)}</p>
                    <p class="jvp-email">${escapeHtml(email)}${profileUsername ? ' · @' + escapeHtml(profileUsername) : ''}</p>
                    ${profileBio ? `<p class="jvp-bio">${escapeHtml(profileBio)}</p>` : ''}
                    <span id="profileTierBadge" class="jvp-badge">${cachedPlanLabel ? `${escapeHtml(cachedPlanLabel)} plan` : 'Plan loading…'}</span>
                </div>
            </div>
            <dl class="jvp-rows">
                <div class="jvp-row"><dt>Current plan</dt><dd><span id="profilePlanValue" class="jvp-plan-badge">Loading…</span></dd></div>
                <div class="jvp-row"><dt>Credits</dt><dd class="jvp-credits"><svg class="jvp-bolt" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><defs><linearGradient id="jvpBoltGrad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#38BDF8"/><stop offset="1" stop-color="#8B5CF6"/></linearGradient></defs><path fill="url(#jvpBoltGrad)" d="M13.2 2 4.6 13.4h6.1L9.4 22l8.7-11.6h-6.2L13.2 2z"/></svg><span id="profileCreditsValue">Loading…</span></dd></div>
                <div class="jvp-row"><dt>Member since</dt><dd>${escapeHtml(created)}</dd></div>
                ${userTimezone ? `<div class="jvp-row"><dt>Timezone</dt><dd>${escapeHtml(userTimezone.replace('_', ' '))}</dd></div>` : ''}
            </dl>
            <div class="jvp-actions">
                <button id="profileEditButton" type="button" class="jvp-primary">Edit profile</button>
                <button id="profileManageButton" type="button" class="jvp-secondary"${cachedPlanPaid ? '' : ' hidden'}>Manage plan</button>
                <button id="profileLogoutButton" type="button" class="jvp-signout">Sign out</button>
            </div>
        </section>
    `;

    showAccountOverlay(backdrop, 'profile');
    backdrop.querySelector('#profileClose')?.focus({ preventScroll: true });

    const profileCreditsValue = backdrop.querySelector('#profileCreditsValue');
    const profilePlanValue = backdrop.querySelector('#profilePlanValue');
    if (profileCreditsValue || profilePlanValue) {
        // Wallet is the only client-readable plan source (profiles client
        // grants are OFF since migration #48; the old profiles read always
        // errored and could only mark the plan Unavailable).
        readCreditWallet(user.id).then(walletResult => {
            // r120 S-11: read .error — a failed query is Unavailable,
            // never a defaulted/persisted Free over a cached paid plan.
            const resolved = window.JEVEXA_RESOLVE_PROFILE_PLAN({
                walletResult: walletResult || { data: null, error: null },
                profileResult: null,
                cachedPlan: cachedPlanRaw
            });
            if (profileCreditsValue?.isConnected) {
                profileCreditsValue.textContent = resolved.balance !== null
                    ? window.JEVEXA_FORMAT_CREDITS(resolved.balance) : 'Unavailable';
            }
            if (profilePlanValue?.isConnected) {
                profilePlanValue.textContent = resolved.label;
                if (resolved.persist) window.JEVEXA_PERSIST_PLAN(resolved.plan, user.id);
                const tierBadge = backdrop.querySelector('#profileTierBadge');
                if (tierBadge) {
                    tierBadge.textContent = resolved.state === 'resolved'
                        ? `${resolved.label} plan`
                        : (cachedPlanLabel ? `${cachedPlanLabel} plan` : resolved.label);
                }
                const manageButton = backdrop.querySelector('#profileManageButton');
                if (manageButton) manageButton.hidden = !resolved.showManage;
            }
        }).catch(error => {
            console.error('Profile account summary error:', error);
            if (profileCreditsValue?.isConnected) profileCreditsValue.textContent = 'Unavailable';
            if (profilePlanValue?.isConnected) profilePlanValue.textContent = 'Unavailable';
            // Manage plan (cached paid) is preserved; cache is untouched.
            const manageButton = backdrop.querySelector('#profileManageButton');
            if (manageButton) manageButton.hidden = !cachedPlanPaid;
        });
    }

    window.JEVEXA_SAFE_INTERACTION.bind(backdrop.querySelector('#profileClose'), 'click', () => {
        closeAccountOverlay(backdrop);
    });
    window.JEVEXA_SAFE_INTERACTION.bind(backdrop.querySelector('#profileEditButton'), 'click', () => {
        const card = backdrop.querySelector('.jvp-card');
        if (!card) { openSettingsView(user); return; }
        card.classList.add('jvp-card-edit');
        card.innerHTML = `
            <div class="jvp-head">
                <div><p class="jvp-eyebrow">JEVEXA account</p><h3 id="profileTitle">Edit profile</h3></div>
                <button id="profileClose" type="button" class="jvp-close" aria-label="Close profile">&times;</button>
            </div>
            ${profileEditorHtml(user, { showCancel: true })}`;
        // B6: same unsaved-edits guard as Settings for profile edit.
        const editForm = card.querySelector('#profileEditForm');
        const snapshotEdit = () => JSON.stringify([
            [...editForm.querySelectorAll('input, select, textarea')]
                .filter(el => el.type !== 'file')
                .map(el => [el.id, el.value]),
            editForm.dataset.dpDirty || ''
        ]);
        const initialEdit = snapshotEdit();
        const confirmDiscardEdit = async () => {
            if (snapshotEdit() === initialEdit) return true;
            if (typeof window.JEVEXA_CONFIRM !== 'function') {
                showToast('Save your changes first, then continue.');
                return false;
            }
            return window.JEVEXA_CONFIRM({
                title: 'Discard unsaved changes?',
                message: 'You have unsaved profile changes. Discard them and continue?',
                confirmText: 'Discard changes', danger: true, iconClass: 'fa-trash'
            });
        };
        backdrop._confirmDiscardSettingsEdits = confirmDiscardEdit;
        card.querySelector('#profileClose')?.addEventListener('click', async () => {
            if (await confirmDiscardEdit()) closeAccountOverlay(backdrop);
        });
        bindProfileEditor(card, user, {
            onSaved: updatedUser => openProfileView(updatedUser),
            onCancel: async () => { if (await confirmDiscardEdit()) openProfileView(user); }
        });
        card.querySelector('#profileDpButton')?.focus({ preventScroll: true });
    });
    window.JEVEXA_SAFE_INTERACTION.bind(backdrop.querySelector('#profileManageButton'), 'click', async () => {
        await openPolarBillingPortal();
    });
    window.JEVEXA_SAFE_INTERACTION.bind(backdrop.querySelector('#profileLogoutButton'), 'click', async () => {
        closeAccountOverlay(backdrop);
        await logoutUser({ scope: 'local' });
    });
}

// r107 centralized appearance engine: one source of truth per user,
// mirrored to jevexa_appearance_global so marketing pages (nav-auth.js)
// and the chat modal apply the same values. Chat appearance fields
// (density/fontSize/highContrast/reducedMotion/theme) are synced from
// here; chat-modal changes sync back via JEVEXA_SYNC_APPEARANCE_FROM_CHAT.
const JEVEXA_FONT_SCALES = { small: '15px', default: '', large: '17.5px', xlarge: '19px' };
function jevexaAppearanceState(user) {
    const key = user?.id ? `jevexa_${user.id}_` : null;
    const get = (name) => { try { return key ? localStorage.getItem(key + name) : null; } catch (_) { return null; } };
    let global = {};
    try { global = JSON.parse(localStorage.getItem('jevexa_appearance_global') || '{}') || {}; } catch (_) {}
    const pick = (name, globalName, fallback) => {
        const v = get(name);
        if (v !== null && v !== undefined) return v;
        if (global[globalName] !== undefined) return String(global[globalName]);
        return fallback;
    };
    const osReduce = (() => { try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (_) { return false; } })();
    const reduceRaw = get('reduce_motion');
    return {
        theme: pick('theme', 'theme', (() => { try { return localStorage.getItem('jevexaTheme') || 'dark'; } catch (_) { return 'dark'; } })()),
        fontSize: ['small','default','large','xlarge'].includes(pick('font_size', 'fontSize', 'default')) ? pick('font_size', 'fontSize', 'default') : 'default',
        highContrast: pick('high_contrast', 'highContrast', 'false') === 'true',
        compact: pick('compact', 'compact', 'false') === 'true',
        // Explicit user choice wins; unset follows the OS preference.
        reduceMotion: reduceRaw === null || reduceRaw === undefined
            ? (global.reduceMotion !== undefined ? global.reduceMotion === true || global.reduceMotion === 'true' : osReduce)
            : reduceRaw === 'true',
        reduceMotionExplicit: reduceRaw !== null && reduceRaw !== undefined,
        confirmations: pick('confirmations', 'confirmations', 'true') !== 'false'
    };
}
function applyJevexaDisplayPrefs(user) {
    try {
        const state = jevexaAppearanceState(user);
        const root = document.documentElement;
        root.style.fontSize = JEVEXA_FONT_SCALES[state.fontSize] ?? '';
        root.dataset.jevexaFontSize = state.fontSize;
        root.classList.toggle('jevexa-high-contrast', state.highContrast);
        root.classList.toggle('jevexa-compact', state.compact);
        root.classList.toggle('jevexa-reduce-motion', state.reduceMotion);
        try {
            localStorage.setItem('jevexa_appearance_global', JSON.stringify({
                theme: state.theme, fontSize: state.fontSize, highContrast: state.highContrast,
                compact: state.compact, reduceMotion: state.reduceMotion, confirmations: state.confirmations
            }));
        } catch (_) {}
        return state;
    } catch (_) { return null; }
}
window.JEVEXA_APPLY_DISPLAY_PREFS = applyJevexaDisplayPrefs;
window.JEVEXA_APPEARANCE_STATE = jevexaAppearanceState;
window.JEVEXA_CONFIRMATIONS_ON = function confirmationsOn() {
    try {
        // r120 S-10: per-user first, exactly like jevexaAppearanceState's
        // pick() — the toast gate and the displayed state must agree.
        // Guests (no current user) fall through to the global mirror.
        const key = currentUser?.id ? `jevexa_${currentUser.id}_confirmations` : null;
        const perUser = key ? localStorage.getItem(key) : null;
        if (perUser !== null && perUser !== undefined) return perUser !== 'false';
        const global = JSON.parse(localStorage.getItem('jevexa_appearance_global') || '{}');
        if (global && global.confirmations !== undefined) return global.confirmations !== false && global.confirmations !== 'false';
        return true;
    } catch (_) { return true; }
};
// Chat modal -> Settings sync (theme/density/font/contrast/motion).
window.JEVEXA_SYNC_APPEARANCE_FROM_CHAT = function syncAppearanceFromChat(chat) {
    try {
        if (!chat || typeof chat !== 'object') return;
        const key = currentUser?.id ? `jevexa_${currentUser.id}_` : null;
        const set = (name, value) => { if (key) { try { localStorage.setItem(key + name, String(value)); } catch (_) {} } };
        if (['dark','light','system'].includes(chat.theme)) {
            set('theme', chat.theme);
            try { localStorage.setItem('jevexaTheme', chat.theme); } catch (_) {}
            if (typeof applyJevexaTheme === 'function') applyJevexaTheme(chat.theme);
        }
        if (chat.density) set('compact', chat.density === 'compact');
        if (chat.fontSize) set('font_size', { sm: 'small', md: 'default', lg: 'large', xl: 'xlarge' }[chat.fontSize] || 'default');
        if (chat.highContrast !== undefined) set('high_contrast', chat.highContrast === true);
        if (chat.reducedMotion !== undefined) set('reduce_motion', chat.reducedMotion === true);
        if (chat.notifyToasts !== undefined) set('confirmations', chat.notifyToasts !== false);
        if (!key) {
            // S-10 guest path (r120): no per-user keys exist, so write the
            // choice into the global mirror BEFORE re-deriving state —
            // otherwise applyJevexaDisplayPrefs re-reads the old global
            // value and the guest toggle appears broken.
            try {
                const global = JSON.parse(localStorage.getItem('jevexa_appearance_global') || '{}') || {};
                if (['dark','light','system'].includes(chat.theme)) global.theme = chat.theme;
                if (chat.density) global.compact = chat.density === 'compact';
                if (chat.fontSize) global.fontSize = { sm: 'small', md: 'default', lg: 'large', xl: 'xlarge' }[chat.fontSize] || 'default';
                if (chat.highContrast !== undefined) global.highContrast = chat.highContrast === true;
                if (chat.reducedMotion !== undefined) global.reduceMotion = chat.reducedMotion === true;
                if (chat.notifyToasts !== undefined) global.confirmations = chat.notifyToasts !== false;
                localStorage.setItem('jevexa_appearance_global', JSON.stringify(global));
            } catch (_) {}
        }
        applyJevexaDisplayPrefs(currentUser);
        window.dispatchEvent(new Event('jevexa-motion-change'));
    } catch (_) {}
};
// Settings -> chat sync: keep chat_settings appearance fields aligned.
function jevexaSyncChatAppearance(user, state) {
    try {
        if (!user?.id || !state) return;
        const key = `jevexa_${user.id}_chat_settings`;
        const existing = JSON.parse(localStorage.getItem(key) || '{}');
        const next = {
            ...existing,
            theme: state.theme,
            density: state.compact ? 'compact' : 'comfortable',
            fontSize: { small: 'sm', default: 'md', large: 'lg', xlarge: 'xl' }[state.fontSize] || 'md',
            highContrast: state.highContrast,
            reducedMotion: state.reduceMotion,
            notifyToasts: state.confirmations
        };
        localStorage.setItem(key, JSON.stringify(next));
        // S14/r132: global mirror is the guest device allowlist (see
        // credits.js GUEST_DEVICE_SETTINGS_FIELDS) — personalization
        // never leaks, and guest device prefs already in the mirror
        // are preserved, not wiped by an appearance sync.
        let existingMirror = {};
        try { existingMirror = JSON.parse(localStorage.getItem('jevexa_chat_settings_global') || '{}') || {}; } catch (_) {}
        const stripped = {};
        ['theme','density','fontSize','highContrast','reducedMotion','showWelcomePrompts',
            'enterToSend','saveHistory','streamReplies','autoScroll','showTimestamps',
            'markdownEnabled','mathEnabled','codeWrap','voiceURI','voiceRate','voiceAutoPlay',
            'notifyToasts','notifySound','notifyErrors','defaultTier','defaultThinking',
            'tone','behavior','codeDepth']
            .forEach(field => { if (existingMirror[field] !== undefined) stripped[field] = existingMirror[field]; });
        Object.assign(stripped, { theme: next.theme, density: next.density, fontSize: next.fontSize,
            highContrast: next.highContrast, reducedMotion: next.reducedMotion, notifyToasts: next.notifyToasts });
        localStorage.setItem('jevexa_chat_settings_global', JSON.stringify(stripped));
        window.dispatchEvent(new CustomEvent('jevexa-chat-settings-updated'));
    } catch (_) {}
}
window.JEVEXA_SYNC_CHAT_APPEARANCE = jevexaSyncChatAppearance;
// Account personalization sync: metadata.personalization is the account
// copy; local chat_settings is the working copy. Newer timestamp wins.
window.JEVEXA_SYNC_PERSONALIZATION_FROM_ACCOUNT = function syncPersonalizationFromAccount(user) {
    try {
        if (!user?.id) return;
        const meta = user.user_metadata || {};
        // r179: regional sync merges account vs mirror (newer stamp wins,
        // explicit Auto clears a stale manual mirror) + travel prompt.
        jevexaSyncRegionalFromAccount(user);
        // Batch 3 currency hook: account currency prefs sync from here.
        try { window.JEVEXA_CURRENCY_SYNC?.(meta); } catch (_) {}
        const remote = meta.personalization;
        if (!remote || typeof remote !== 'object') return;
        const key = `jevexa_${user.id}_chat_settings`;
        let local = {};
        try { local = JSON.parse(localStorage.getItem(key) || '{}'); } catch (_) {}
        const remoteAt = Number(meta.personalization_updated_at) || 0;
        const localAt = Number(local._personalizationUpdatedAt) || 0;
        const hasLocalPersonal = Boolean(local.aboutUser || local.responseStyle || (local.tone && local.tone !== 'default') || (local.behavior && local.behavior !== 'standard'));
        if (remoteAt > localAt || (remoteAt === localAt && hasLocalPersonal)) {
            const merged = { ...local };
            // r122: explicit device language choice newer than (or
            // unstamped against) account metadata wins over the merge.
            const choiceAt = window.JEVEXA_I18N?.getChoiceUpdatedAt?.() || 0;
            const localLang = window.JEVEXA_I18N?.normalize?.(localStorage.getItem('jevexa_language'))
                || window.JEVEXA_I18N?.normalize?.(localStorage.getItem('jevexa_language_guest'));
            ['language','tone','behavior','codeDepth','aboutUser','responseStyle'].forEach(field => {
                // r126: paired timestamps only — a newer explicit
                // remote Auto must clear; legacy untimestamped local
                // non-Auto still beats Auto (migration safety).
                if (field === 'language' && localLang && localLang !== remote.language
                    && ((choiceAt > 0 && choiceAt >= remoteAt)
                        || (choiceAt === 0 && remote.language === 'auto' && localLang !== 'auto'))) {
                    merged.language = localLang;
                    return;
                }
                if (typeof remote[field] === 'string') merged[field] = remote[field];
            });
            merged._personalizationUpdatedAt = remoteAt || Date.now();
            localStorage.setItem(key, JSON.stringify(merged));
            window.dispatchEvent(new CustomEvent('jevexa-chat-settings-updated'));
        }
        // Notification prefs read-back (account copy fills local gaps).
        const prefs = meta.notification_prefs;
        if (prefs && typeof prefs === 'object') {
            ['product_updates','tips','credit_alerts','weekly_summary'].forEach(name => {
                const localKey = `jevexa_${user.id}_notify_${name}`;
                if (typeof prefs[name] === 'boolean') {
                    localStorage.setItem(localKey, String(prefs[name]));
                }
            });
        }
    } catch (_) {}
};

function openSettingsView(user) {
    if (!user) {
        openLogin();
        return;
    }
    window.__jevexaSettingsOwnerId = user.id;

    const backdrop = ensureAccountOverlay();
    let name = getUserName(user);
    const email = user.email || '';
    const navIcon = paths => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${paths}</svg>`;
    const sections = [
        ['account', navIcon('<circle cx="12" cy="8" r="3.6"/><path d="M5 20c.8-3.4 3.6-5 7-5s6.2 1.6 7 5"/>'), 'Account'],
        ['personalization', navIcon('<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>'), 'Personalization & AI'],
        ['security', navIcon('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'), 'Security'],
        ['notifications', navIcon('<path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 3h-15L6 16z"/><path d="M10 21a2.2 2.2 0 0 0 4 0"/>'), 'Notifications'],
        ['appearance', navIcon('<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5v17a8.5 8.5 0 0 0 0-17z" fill="currentColor" stroke="none"/>'), 'Appearance'],
        ['regional', navIcon('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.7 3.8 9S14.5 18.4 12 21c-2.5-2.6-3.8-5.7-3.8-9S9.5 5.6 12 3z"/>'), 'Regional & Time'],
        ['credits', navIcon('<rect x="3" y="6" width="18" height="13" rx="2.5"/><path d="M3 10.5h18"/>'), 'Billing & Credits'],
        ['privacy', navIcon('<path d="M12 3l7 3v5c0 4.6-3 8.4-7 10-4-1.6-7-5.4-7-10V6l7-3z"/><path d="M9.5 12l2 2 3.5-4"/>'), 'Privacy & Data'],
        ['support', navIcon('<circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.2a2.5 2.5 0 1 1 3.3 2.3c-.7.3-.9.9-.9 1.7"/><path d="M12 17h.01"/>'), 'Help & Support']
    ];

    showAccountOverlay(backdrop, 'settings');
    backdrop.innerHTML = `
      <section id="settingsPanel" class="flagship-settings" role="dialog" aria-modal="true" aria-labelledby="settingsTitle">
        <aside>
          <div class="settings-brand"><strong>Settings</strong></div>
          <div class="settings-search">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>
            <input type="search" id="settingsSearch" placeholder="Search settings" aria-label="Search settings" autocomplete="off" role="combobox" aria-expanded="false" aria-controls="settingsSearchResults" aria-autocomplete="list">
          </div>
          <div id="settingsSearchResults" class="settings-search-results" role="listbox" aria-label="Settings search results" hidden></div>
          <nav id="settingsNav" aria-label="Settings sections">
            ${sections.map(([id, icon, title], i) => `
              <button type="button" class="jevexa-settings-nav ${i === 0 ? 'active' : ''}" data-settings-section="${id}" aria-current="${i === 0 ? 'page' : 'false'}">
                <span class="settings-nav-icon">${icon}</span><span class="settings-nav-label">${title}</span>
              </button>`).join('')}
          </nav>
          <div class="settings-nav-footer">
            <span class="settings-nav-avatar" aria-hidden="true">${avatarInnerHtml(user)}</span>
            <span class="settings-nav-user"><strong id="settingsNavName">${escapeHtml(name)}</strong><small id="settingsNavPlan">${escapeHtml((() => { const labels = { free: 'Free', lite: 'Lite', starter: 'Lite', pro: 'Pro', max: 'Max', business: 'Max', ultra: 'Ultra' }; try { const cached = window.JEVEXA_CACHED_PLAN_FOR(user.id); return cached ? `${labels[cached] || cached} plan` : 'Plan loading…'; } catch (_) { return 'Plan loading…'; } })())}</small></span>
          </div>
        </aside>
        <main>
          <header class="settings-topbar">
            <h2 id="settingsTitle">Account</h2>
            <button type="button" id="settingsClose" class="settings-close" aria-label="Close settings">×</button>
          </header>
          <div id="settingsAnnouncer" class="sr-only" role="status" aria-live="polite"></div>
          <div id="settingsContent"></div>
        </main>
      </section>`;

    const content = backdrop.querySelector('#settingsContent');
    const panel = backdrop.querySelector('#settingsPanel');
    makeSettingsPanelFullScreen(panel);
    const userKey = `jevexa_${user.id}_`;
    const stored = (key, fallback='') => localStorage.getItem(userKey + key) ?? fallback;
    const escape = value => escapeHtml(String(value ?? ''));
    const card = (title, description, body, extraClass = '') => `
      <section class="settings-card settings-section${extraClass ? ' ' + extraClass : ''}" data-settings-card="${escape(title)}"><div class="settings-card-heading"><h3>${title}</h3><p>${description}</p></div>${body}</section>`;
    const action = (label, actionName, secondary=false) => `<button type="button" class="${secondary ? 'settings-secondary-btn' : 'settings-action-btn'}" data-settings-action="${actionName}">${label}</button>`;

    // B6 unsaved-edits guard: snapshot the save-by-button forms when a
    // section renders; switching section / closing / search-jumping with
    // different field values (or a pending DP change) asks first instead
    // of silently discarding. Successful saves re-capture the snapshot.
    let settingsFormSnapshot = '';
    const snapshotSettingsForm = () => {
      const form = content.querySelector('#profileEditForm, #settingsPersonalizationForm, #settingsPasswordForm, #settingsSupportForm, #settingsDeleteForm');
      if (!form) return '';
      const fields = [...form.querySelectorAll('input, select, textarea')]
        .filter(el => el.type !== 'file')
        .map(el => [el.id, el.type === 'checkbox' ? el.checked : el.value]);
      return JSON.stringify([form.id, fields, form.dataset.dpDirty || '']);
    };
    const captureSettingsSnapshot = () => { settingsFormSnapshot = snapshotSettingsForm(); };
    const confirmDiscardSettingsEdits = async () => {
      if (!settingsFormSnapshot || snapshotSettingsForm() === settingsFormSnapshot) return true;
      if (typeof window.JEVEXA_CONFIRM === 'function') {
        return window.JEVEXA_CONFIRM({
          title: 'Discard unsaved changes?',
          message: 'You have unsaved changes in this section. Discard them and continue?',
          confirmText: 'Discard changes', danger: true, iconClass: 'fa-trash'
        });
      }
      // No native dialogs in JEVEXA: stay put rather than discard silently.
      showToast('Save your changes first, then continue.');
      return false;
    };
    backdrop._confirmDiscardSettingsEdits = confirmDiscardSettingsEdits;

    // B13 mailto fallback: mailto silently does nothing when no mail app
    // is configured, so always show the exact copyable email text and
    // address under the form. Nothing is claimed sent or prepared.
    const showMailFallback = (form, subjectText, bodyText) => {
      if (!form) return;
      let box = form.parentElement?.querySelector('.settings-mail-fallback');
      if (!box) {
        box = document.createElement('div');
        box.className = 'settings-mail-fallback';
        box.style.cssText = 'margin-top:14px;display:grid;gap:8px;';
        box.innerHTML = `
          <p class="settings-muted" style="margin:0;">If your email app did not open, copy this text and send it to <strong>support@jevexaai.com</strong>:</p>
          <textarea readonly rows="6" aria-label="Copyable email text" style="width:100%;box-sizing:border-box;"></textarea>
          <div><button type="button" class="settings-secondary-btn">Copy email text</button>
          <span class="settings-muted" role="status" style="margin-left:8px;"></span></div>`;
        form.insertAdjacentElement('afterend', box);
        box.querySelector('button')?.addEventListener('click', async () => {
          const area = box.querySelector('textarea');
          const status = box.querySelector('[role="status"]');
          try {
            await navigator.clipboard.writeText(area.value);
            if (status) status.textContent = 'Copied.';
          } catch (_) {
            area.focus(); area.select();
            if (status) status.textContent = 'Text selected — press Ctrl/⌘+C to copy.';
          }
        });
      }
      box.querySelector('textarea').value = `To: support@jevexaai.com\nSubject: ${subjectText}\n\n${bodyText}`;
      box.hidden = false;
    };

    async function loadCredits() {
      const balanceNode = content.querySelector('#settingsBalance');
      const allowanceNode = content.querySelector('#settingsAllowance');
      const statusNode = content.querySelector('#settingsCreditStatus');
      if (!balanceNode) return;
      balanceNode.textContent = '…';
      let data = null, error = null;
      try { ({ data, error } = await readCreditWallet(user.id)); }
      catch (err) { error = err; }
      // S9: on any wallet failure the cached plan must not stay
      // authoritative — plan name becomes Unavailable and actions drop
      // to Refresh + Compare plans (no checkout/portal from cache).
      const neutralBillingActions = () => {
        const planNode = content.querySelector('#settingsPlanName');
        if (planNode) planNode.textContent = 'Unavailable';
        const actionsNode = content.querySelector('#settingsCreditActions');
        if (actionsNode) actionsNode.innerHTML = action('Refresh balance','refresh-credits',true)
          + '<a class="settings-secondary-btn" href="/pricing">Compare plans</a>';
        const invoiceActions = content.querySelector('#settingsInvoiceActions');
        if (invoiceActions) invoiceActions.innerHTML = '<a class="settings-secondary-btn" href="/pricing">Compare plans</a>';
      };
      if (error) {
        console.error('Credits load error:', error);
        balanceNode.textContent = 'Unavailable';
        statusNode.textContent = 'Could not load credits. Please refresh and try again.';
        neutralBillingActions();
        return;
      }
      if (!data) {
        balanceNode.textContent = 'Initializing';
        allowanceNode.textContent = '—';
        statusNode.textContent = 'Your credit wallet is still syncing. Refresh shortly or contact Email Support: Response within 24 hours (Mon–Sat).';
        neutralBillingActions();
        return;
      }
      balanceNode.textContent = window.JEVEXA_FORMAT_CREDITS(data.balance);
      allowanceNode.textContent = data.monthly_allowance == null ? '—' : window.JEVEXA_FORMAT_CREDITS(data.monthly_allowance);
      const planNode = content.querySelector('#settingsPlanName');
      if (planNode && typeof data.plan === 'string' && /^[a-z][a-z0-9 _-]{0,24}$/i.test(data.plan.trim())) {
        const rawPlan = data.plan.trim().toLowerCase();
        const labels = { free: 'Free', lite: 'Lite', starter: 'Lite', pro: 'Pro', max: 'Max', business: 'Max', ultra: 'Ultra' };
        planNode.textContent = labels[rawPlan] || rawPlan.replace(/[-_]+/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase());
        window.JEVEXA_PERSIST_PLAN(rawPlan, user.id);
        const navPlan = panel.querySelector('#settingsNavPlan');
        if (navPlan) navPlan.textContent = `${planNode.textContent} plan`;
        const actionsNode = content.querySelector('#settingsCreditActions');
        if (actionsNode) {
          const canon = { starter: 'lite', business: 'max' }[rawPlan] || rawPlan;
          const upgrade = canon === 'free'
            ? `<a class="settings-action-btn" href="/checkout?plan=lite&cycle=monthly">Upgrade to Lite — $5/mo</a>`
            : canon === 'ultra'
              ? `<a class="settings-action-btn" href="/checkout?pack=standard">Top up with Boost — Standard, 2,000 credits, $10 one-time</a>` + action('Manage Subscription','manage-billing',false)
              : action('Switch plan in billing portal','manage-billing',false);
          actionsNode.innerHTML = action('Refresh balance','refresh-credits',true) + upgrade;
        }
        // B12: the Invoices portal button was rendered from the cached
        // plan; correct it from the live plan as well (a cached Free
        // user who actually pays must get the portal button, and a
        // cached paid user now on Free must lose it).
        const invoiceActions = content.querySelector('#settingsInvoiceActions');
        if (invoiceActions) {
          const canon = { starter: 'lite', business: 'max' }[rawPlan] || rawPlan;
          invoiceActions.innerHTML = (canon === 'free' ? '' : action('Open billing portal','manage-billing',true))
            + '<a class="settings-secondary-btn" href="/pricing">Compare plans</a>';
        }
      } else if (planNode) {
        neutralBillingActions();
      }
      statusNode.textContent = walletBreakdown(data);
      const headerCount = document.getElementById('creditsCount');
      if (headerCount) { headerCount.textContent = window.JEVEXA_FORMAT_CREDITS(data.balance); headerCount.dataset.rawBalance = String(data.balance); }
      window.JEVEXA_SYNC_WORKSPACE_CREDITS?.();
    }

    function render(section) {
      panel.dataset.activeSection = section;
      panel.querySelectorAll('[data-settings-section]').forEach(button => {
        const active = button.dataset.settingsSection === section;
        button.classList.toggle('active', active);
        button.setAttribute('aria-current', active ? 'page' : 'false');
      });
      const titles = {account:'Account',personalization:'Personalization & AI',security:'Security',notifications:'Notifications',appearance:'Appearance',regional:'Regional & Time',credits:'Billing & Credits',privacy:'Privacy & Data',support:'Help & Support'};
      panel.querySelector('#settingsTitle').textContent = titles[section] || 'Settings';
      const announcer = panel.querySelector('#settingsAnnouncer');
      if (announcer) announcer.textContent = titles[section] || 'Settings';
      const pane = panel.querySelector(':scope > main');
      if (pane) pane.scrollTop = 0;

      if (section === 'account') {
        content.innerHTML = `
          ${card('Profile information','DP, name and profile details shown on your JEVEXA account.', profileEditorHtml(user))}
          ${card('Account status','Your account identity and session.',`
            <div class="settings-info-row"><span>Account</span><strong id="settingsSessionStatus">Checking session…</strong></div>
            <div class="settings-info-row"><span>Current plan</span><span class="settings-plan-badge" id="settingsAccountPlan">${escape((() => { const labels = { free: 'Free', lite: 'Lite', starter: 'Lite', pro: 'Pro', max: 'Max', business: 'Max', ultra: 'Ultra' }; try { const cached = window.JEVEXA_CACHED_PLAN_FOR(user.id); return cached ? (labels[cached] || cached) : 'Loading…'; } catch (_) { return 'Loading…'; } })())}</span></div>
            <div class="settings-info-row"><span>Member since</span><strong>${escape(user.created_at ? window.JEVEXA_TIME.formatDate(user.created_at) : '—')}</strong></div>
            ${action('Log out of this device','logout',true)}`)}`;
        Promise.resolve().then(() => supabaseClient?.auth?.getSession?.()).then(result => { const data = result?.data;
          const node = content.querySelector('#settingsSessionStatus');
          if (node) node.textContent = data?.session ? 'Active session' : 'Session expired — sign in again';
        }).catch(() => {
          const node = content.querySelector('#settingsSessionStatus');
          if (node) node.textContent = 'Session status unavailable';
        });
        bindProfileEditor(content, user, {
          onSaved: updatedUser => {
            captureSettingsSnapshot();
            name = getUserName(updatedUser);
            const navName = panel.querySelector('#settingsNavName');
            if (navName) navName.textContent = name;
            const navAvatar = panel.querySelector('.settings-nav-avatar');
            if (navAvatar) navAvatar.innerHTML = avatarInnerHtml(updatedUser);
          }
        });
        // r120 S-11 (Settings Account, same family as Profile): an
        // error/no-row wallet is Unavailable/Initializing — the cached
        // plan is never overwritten with a defaulted Free.
        readCreditWallet(user.id).then(result => {
          const node = content.querySelector('#settingsAccountPlan');
          let cachedPlan = null;
          try { cachedPlan = window.JEVEXA_CACHED_PLAN_FOR(user.id); } catch (_) {}
          const resolved = window.JEVEXA_RESOLVE_PROFILE_PLAN({
            walletResult: result || { data: null, error: null },
            profileResult: null,
            cachedPlan
          });
          if (node) node.textContent = resolved.label;
          const navPlan = panel.querySelector('#settingsNavPlan');
          if (navPlan) {
            navPlan.textContent = resolved.state === 'resolved'
              ? `${resolved.label} plan`
              : (cachedPlan ? navPlan.textContent : resolved.label);
          }
          if (resolved.persist) window.JEVEXA_PERSIST_PLAN(resolved.plan, user.id);
        }).catch(() => {
          const node = content.querySelector('#settingsAccountPlan');
          if (node) node.textContent = 'Unavailable';
        });
      } else if (section === 'personalization') {
        const chatCustom = (() => {
          try {
            return JSON.parse(localStorage.getItem(`jevexa_${user.id}_chat_settings`) || '{}');
          } catch (_) { return {}; }
        })();
        const memories = (() => {
          try {
            return JSON.parse(localStorage.getItem(`jevexa_${user.id}_memories`) || '[]');
          } catch (_) { return []; }
        })();
        const sel = (value, options) => options.map(([v, label]) =>
          `<option value="${v}"${(value || options[0][0]) === v ? ' selected' : ''}>${label}</option>`).join('');
        content.innerHTML = `
          ${card('How Jevexa responds','These choices apply to AI Chat and Jevexa AI tools, and are saved to your account so they follow you across devices.',`
            <form id="settingsPersonalizationForm" class="settings-form">
              <label>Preferred language<select id="settingsLanguage">${sel(chatCustom.language || user.user_metadata?.language || window.JEVEXA_I18N?.getPreference?.(), jevexaLanguageSelectorOptions())}</select></label>
              <label>Tone<select id="settingsTone">${sel(chatCustom.tone, [['default','Default — balanced'],['friendly','Friendly'],['concise','Concise'],['detailed','Detailed'],['technical','Technical'],['professional','Professional'],['casual','Casual']])}</select></label>
              <label>Response behavior<select id="settingsBehavior">${sel(chatCustom.behavior, [['standard','Standard'],['analytical','Analytical'],['tutor','Step-by-step tutor'],['direct','Direct / no-fluff'],['creative','Creative']])}</select></label>
              <label>About you<textarea id="settingsAboutUser" rows="3" maxlength="1000" placeholder="Your work, goals, or context Jevexa should remember in replies…">${escape(chatCustom.aboutUser || '')}</textarea></label>
              <label>Response style<textarea id="settingsResponseStyle" rows="3" maxlength="1000" placeholder="How should replies be structured? e.g. short steps, Roman Urdu, examples first…">${escape(chatCustom.responseStyle || '')}</textarea></label>
              <button class="settings-action-btn" type="submit">Save personalization</button>
            </form>`)}
          ${card('Memory','Saved memories Jevexa can use in chat. Manage them in the full chat settings.',`
            <div class="settings-info-row"><span id="settingsMemoryLabel">Saved memories (this device)</span><strong id="settingsMemoryCount">${memories.filter(m => m && (m.text || m.content) && m.enabled !== false).length}</strong></div>
            <div class="settings-inline-actions"><button type="button" class="settings-secondary-btn" id="openChatbotSettingsModalBtn">Open chat settings &amp; memory</button></div>`)}`;
        // B12: the count above is local-only; merge cloud memories from
        // /api/memories (same source chat uses) when a session is safely
        // available, and only then drop the honest "(this device)" label.
        void (async () => {
          try {
            const session = (await supabaseClient?.auth?.getSession?.())?.data?.session;
            if (!session?.access_token || session.user?.id !== user.id) return;
            const res = await fetch('/api/memories', {
              headers: { Authorization: `Bearer ${session.access_token}` }
            });
            if (!res.ok) return;
            const data = await res.json().catch(() => null);
            if (!data?.ok || !Array.isArray(data.memories)) return;
            const countNode = content.querySelector('#settingsMemoryCount');
            const labelNode = content.querySelector('#settingsMemoryLabel');
            if (!countNode?.isConnected) return;
            const seen = new Set();
            let total = 0;
            for (const m of [...memories, ...data.memories]) {
              if (!m || !(m.text || m.content) || m.enabled === false) continue;
              const key = m.id != null ? `id:${m.id}` : `text:${m.text || m.content}`;
              if (seen.has(key)) continue;
              seen.add(key);
              total += 1;
            }
            countNode.textContent = String(total);
            if (labelNode) labelNode.textContent = 'Saved memories';
          } catch (_) { /* keep the honest this-device count */ }
        })();
        const persForm = content.querySelector('#settingsPersonalizationForm');
        if (persForm) {
          persForm.dataset.initialValues = JSON.stringify({
            language: chatCustom.language || 'auto', tone: chatCustom.tone || 'default',
            behavior: chatCustom.behavior || 'standard',
            aboutUser: chatCustom.aboutUser || '', responseStyle: chatCustom.responseStyle || ''
          });
        }
        const openChatModalBtn = content.querySelector('#openChatbotSettingsModalBtn');
        if (openChatModalBtn) {
          window.JEVEXA_SAFE_INTERACTION.bind(openChatModalBtn, 'click', async () => {
            if (!(await confirmDiscardSettingsEdits())) return;
            try {
              const loaded = await window.JEVEXA_LOAD_CHAT_ASSETS();
              if (!loaded || typeof window.openExactServiceWorkspace !== 'function') throw new Error('chat unavailable');
              closeAccountOverlay(backdrop);
              window.openExactServiceWorkspace('chatbot', true);
              let opened = false;
              for (let attempt = 0; attempt < 12 && !opened; attempt++) {
                await new Promise(resolve => setTimeout(resolve, 180));
                document.getElementById('chatOpenCustomizationBtn')?.click();
                const modal = document.getElementById('chatCustomizationModal');
                opened = Boolean(modal && (modal.classList.contains('open') || modal.style.display === 'flex' || modal.style.display === 'block'));
              }
              if (!opened) showToast('Chat is open — tap Settings in the chat sidebar for memory options.');
            } catch (_) {
              showToast('Chat settings could not be opened. Please open AI Chat and try again.');
            }
          });
        }
      } else if (section === 'security') {
        content.innerHTML = `
          ${card('Change password','Choose a strong password you do not use elsewhere.',`
            <form id="settingsPasswordForm" class="settings-form">
              <label>New password<input id="settingsNewPassword" type="password" minlength="8" autocomplete="new-password" required></label>
              <label>Confirm new password<input id="settingsConfirmPassword" type="password" minlength="8" autocomplete="new-password" required></label>
              <button class="settings-action-btn" type="submit">Update password</button>
            </form>`)}
          ${card('Password recovery','Send a secure password reset link to your account email.',action('Send password reset email','reset-password',true))}
          ${card('Connected account','How you sign in to JEVEXA. Connected providers are managed by your sign-in provider.',`
            <div class="settings-info-row"><span>Sign-in method</span><strong>${escape((() => { const provider = String(user.app_metadata?.provider || user.identities?.[0]?.provider || 'email'); return provider === 'email' ? 'Email and password' : provider.replace(/\b\w/g, c => c.toUpperCase()); })())}</strong></div>
            <div class="settings-info-row"><span>Email</span><strong>${escape(email)}</strong></div>
            <div class="settings-info-row"><span>Email verified</span><strong>${user.email_confirmed_at || user.confirmed_at ? 'Yes' : 'Not confirmed yet'}</strong></div>
            <div class="settings-info-row"><span>Last sign-in</span><strong>${escape(user.last_sign_in_at ? window.JEVEXA_TIME.formatDateTime(user.last_sign_in_at) : '—')}</strong></div>`)}
          ${card('Sessions','Sign out on this device, or sign out everywhere if you think someone else has access.',`
            <div class="settings-inline-actions">${action('Log out of this device','logout',true)}${action('Sign out all devices','logout-all',true)}</div>`)}`;
      } else if (section === 'appearance') {
        // B5: initial control state comes from the same engine state
        // that is applied (per-user key -> global mirror -> default),
        // never the per-user key alone.
        const appearanceState = window.JEVEXA_APPEARANCE_STATE(user);
        const theme = appearanceState.theme;
        content.innerHTML = `
          ${card('Color theme','Choose how JEVEXA looks on this device.',`
            <div class="settings-choice-grid">
              <button type="button" class="settings-choice ${theme==='dark'?'active':''}" data-theme-choice="dark" aria-pressed="${theme==='dark'}">Dark</button>
              <button type="button" class="settings-choice ${theme==='light'?'active':''}" data-theme-choice="light" aria-pressed="${theme==='light'}">Light</button>
              <button type="button" class="settings-choice ${theme==='system'?'active':''}" data-theme-choice="system" aria-pressed="${theme==='system'}">System</button>
            </div>`)}
          ${card('Display','Saved in this browser for your account and applied immediately.',`
            <label class="settings-toggle-row"><span><strong>Reduce motion</strong><small>Calm interface with minimal animation.${stored('reduce_motion', null) === null ? ' Following your device setting until you choose.' : ''}</small></span><input type="checkbox" id="settingsReduceMotion" ${appearanceState.reduceMotion ? 'checked' : ''}></label>
            <label class="settings-toggle-row"><span><strong>Compact layout</strong><small>Tighter spacing across the studio.</small></span><input type="checkbox" id="settingsCompact" ${appearanceState.compact ? 'checked' : ''}></label>
            <label class="settings-toggle-row"><span><strong>Helpful confirmations</strong><small>Show a message after settings are saved.</small></span><input type="checkbox" id="settingsConfirmations" ${appearanceState.confirmations ? 'checked' : ''}></label>`)}
          ${card('Accessibility','Make JEVEXA easier to read on this device. Applied immediately.',`
            <label class="settings-select-row"><span><strong>Font size</strong><small>Text size across JEVEXA.</small></span>
              <select id="settingsFontSize" aria-label="Font size">
                ${[['small','Small'],['default','Default'],['large','Large'],['xlarge','Extra large']].map(([v, label]) => `<option value="${v}"${appearanceState.fontSize===v?' selected':''}>${label}</option>`).join('')}
              </select></label>
            <label class="settings-toggle-row"><span><strong>High contrast</strong><small>Stronger text and border contrast.</small></span><input type="checkbox" id="settingsHighContrast" ${appearanceState.highContrast ? 'checked' : ''}></label>`)}
          ${card('Reset','Restore appearance and display settings to their defaults.',action('Reset appearance','reset-preferences',true))}`;
      } else if (section === 'regional') {
        // r179 Regional & Time: every control saves immediately to the
        // account (regional + legacy timezone dual-write) and the local
        // mirror; previews recompute live from the draft selection.
        const rt = jevexaRegionalT;
        const prefs = jevexaRegionalPrefs();
        const deviceTz = jevexaDeviceTimezone();
        const tzList = jevexaAllTimezones();
        if (prefs.timezone && !tzList.includes(prefs.timezone)) tzList.unshift(prefs.timezone);
        const tzOptions = [`<option value=""${prefs.timezone === '' ? ' selected' : ''}>${escape(rt('Auto'))} (${escape(deviceTz.replace(/_/g, ' '))})</option>`]
          .concat(tzList.map(tz =>
            `<option value="${escape(tz)}"${prefs.timezone === tz ? ' selected' : ''}>${escape(tz.replace(/_/g, ' '))}</option>`)).join('');
        const selOpts = (value, options) => options.map(([v, label]) =>
          `<option value="${v}"${value === v ? ' selected' : ''}>${escape(label)}</option>`).join('');
        content.innerHTML = `
          ${card('Timezone','Times across JEVEXA use this timezone. Auto follows this device, including when you travel.',`
            <label class="settings-select-row"><span><strong>${escape(rt('Timezone'))}</strong><small id="regionalLocalTimePreview" aria-live="off"></small></span>
              <select id="settingsRegionalTimezone" aria-label="${escape(rt('Timezone'))}">${tzOptions}</select></label>
            <label class="settings-toggle-row"><span><strong>${escape(rt('Travel prompt'))}</strong><small>${escape(rt('Ask before switching when this device is in a different timezone than your saved one.'))}</small></span><input type="checkbox" id="settingsRegionalTravelPrompt" ${prefs.travelPrompt ? 'checked' : ''}></label>`)}
          ${card('Date and time format','How dates and times are written across JEVEXA. Examples update as you choose.',`
            <label class="settings-select-row"><span><strong>${escape(rt('Date format'))}</strong><small id="regionalDateExample"></small></span>
              <select id="settingsRegionalDateFormat" aria-label="${escape(rt('Date format'))}">${selOpts(prefs.dateFormat, [['auto', rt('Auto')], ['dmy', '31/12/2026'], ['mdy', '12/31/2026'], ['ymd', '2026-12-31'], ['long', rt('Long date')]])}</select></label>
            <label class="settings-select-row"><span><strong>${escape(rt('Time format'))}</strong><small id="regionalTimeExample"></small></span>
              <select id="settingsRegionalTimeFormat" aria-label="${escape(rt('Time format'))}">${selOpts(prefs.timeFormat, [['auto', rt('Auto')], ['12h', rt('12-hour')], ['24h', rt('24-hour')]])}</select></label>
            <label class="settings-select-row"><span><strong>${escape(rt('Week starts on'))}</strong><small>${escape(rt('First day of the week in calendars.'))}</small></span>
              <select id="settingsRegionalWeekStart" aria-label="${escape(rt('Week starts on'))}">${selOpts(prefs.weekStart, [['auto', rt('Auto')], ['mon', rt('Monday')], ['sun', rt('Sunday')], ['sat', rt('Saturday')]])}</select></label>`)}
          ${card('Numbers and greeting','Number style follows your app language unless you pick one. The greeting uses your timezone and language.',`
            <label class="settings-select-row"><span><strong>${escape(rt('Numbers'))}</strong><small id="regionalNumberExample"></small></span>
              <select id="settingsRegionalNumberLocale" aria-label="${escape(rt('Numbers'))}">${selOpts(prefs.numberLocale, [['auto', rt('Auto — match my language')], ['en-US', 'English (US)'], ['en-GB', 'English (UK)'], ['en-PK', 'English (Pakistan)'], ['de-DE', 'Deutsch'], ['fr-FR', 'Français'], ['es-ES', 'Español'], ['ur-PK', 'اردو'], ['hi-IN', 'हिन्दी'], ['ar-EG', 'العربية'], ['ja-JP', '日本語']])}</select></label>
            <label class="settings-toggle-row"><span><strong>${escape(rt('Time-of-day greeting'))}</strong><small id="regionalGreetingPreview"></small></span><input type="checkbox" id="settingsRegionalGreeting" ${prefs.greeting ? 'checked' : ''}></label>`)}`;
        const draftPrefs = () => jevexaNormalizeRegional({
          ...jevexaRegionalPrefs(),
          timezone: content.querySelector('#settingsRegionalTimezone')?.value || '',
          dateFormat: content.querySelector('#settingsRegionalDateFormat')?.value || 'auto',
          timeFormat: content.querySelector('#settingsRegionalTimeFormat')?.value || 'auto',
          weekStart: content.querySelector('#settingsRegionalWeekStart')?.value || 'auto',
          numberLocale: content.querySelector('#settingsRegionalNumberLocale')?.value || 'auto',
          greeting: content.querySelector('#settingsRegionalGreeting')?.checked !== false,
          travelPrompt: content.querySelector('#settingsRegionalTravelPrompt')?.checked !== false
        });
        const mod = jevexaRegionalModule();
        const refreshRegionalPreviews = () => {
          const preview = content.querySelector('#regionalLocalTimePreview');
          if (!preview) return false;
          const draft = draftPrefs();
          const now = new Date();
          const zone = draft.timezone || deviceTz;
          const offset = mod?.zoneOffsetLabel ? mod.zoneOffsetLabel(zone, now) : '';
          const localTime = mod?.formatTime
            ? mod.formatTime(now, draft, { appLanguage: jevexaAppLanguage(), deviceZone: deviceTz, hour: '2-digit', minute: '2-digit', second: '2-digit' })
            : now.toLocaleTimeString();
          preview.textContent = `${rt('Local time')}: ${localTime} · ${zone.replace(/_/g, ' ')}${offset ? ' (' + offset + ')' : ''}`;
          const sample = new Date(Date.UTC(2026, 11, 31, 13, 5));
          const dateExample = content.querySelector('#regionalDateExample');
          if (dateExample && mod?.formatDate) {
            dateExample.textContent = mod.formatDate(sample, { ...draft, timezone: 'UTC' }, { appLanguage: jevexaAppLanguage() });
          }
          const timeExample = content.querySelector('#regionalTimeExample');
          if (timeExample && mod?.formatTime) {
            timeExample.textContent = mod.formatTime(sample, { ...draft, timezone: 'UTC' }, { appLanguage: jevexaAppLanguage() });
          }
          const numberExample = content.querySelector('#regionalNumberExample');
          if (numberExample && mod?.formatNumber) {
            numberExample.textContent = mod.formatNumber(1234567.89, draft, { appLanguage: jevexaAppLanguage(), minimumFractionDigits: 2, maximumFractionDigits: 2 });
          }
          const greetingPreview = content.querySelector('#regionalGreetingPreview');
          if (greetingPreview) {
            greetingPreview.textContent = draft.greeting && mod?.greetingFor
              ? mod.greetingFor(jevexaAppLanguage(), draft, { name: getUserName(user), deviceZone: deviceTz, force: true })
              : rt('Greeting is off.');
          }
          return true;
        };
        refreshRegionalPreviews();
        const regionalClock = setInterval(() => {
          if (!content.querySelector('#regionalLocalTimePreview')?.isConnected) {
            clearInterval(regionalClock);
            return;
          }
          refreshRegionalPreviews();
        }, 1000);
        content.querySelectorAll('#settingsRegionalTimezone,#settingsRegionalDateFormat,#settingsRegionalTimeFormat,#settingsRegionalWeekStart,#settingsRegionalNumberLocale,#settingsRegionalGreeting,#settingsRegionalTravelPrompt')
          .forEach(control => control.addEventListener('change', refreshRegionalPreviews));
      } else if (section === 'credits') {
        content.innerHTML = `
          ${card('Credit balance','Live values are loaded from your Supabase account.',`
            <div class="settings-stats"><div><small>Current balance</small><strong class="settings-balance-value"><svg class="jvp-bolt" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><defs><linearGradient id="jvsBoltGrad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#38BDF8"/><stop offset="1" stop-color="#8B5CF6"/></linearGradient></defs><path fill="url(#jvsBoltGrad)" d="M13.2 2 4.6 13.4h6.1L9.4 22l8.7-11.6h-6.2L13.2 2z"/></svg><span id="settingsBalance">…</span></strong></div><div><small>Monthly allowance</small><strong id="settingsAllowance">…</strong></div></div>
            <p class="jv-wallet-plan settings-muted">Current plan: <strong id="settingsPlanName">…</strong></p>
            <p id="settingsCreditStatus" class="settings-muted">Loading credit balance…</p>
            <div class="settings-inline-actions" id="settingsCreditActions">${action('Refresh balance','refresh-credits',true)}</div>`,'jv-wallet-card')}
          ${card('Boost top-ups','One-time credit packs that never expire while your account is active.',`<a class="settings-secondary-btn" href="/pricing#boost" >See Boost packs</a>`)}
          ${card('Invoices and cancellation','Invoices, receipts, plan changes and cancellation are handled securely in the billing portal.',`
            <div class="settings-inline-actions" id="settingsInvoiceActions"><a class="settings-secondary-btn" href="/pricing">Compare plans</a></div>
            <p class="settings-muted">Cancelling stops renewal; your plan stays active until the end of the paid period.</p>`)}
          ${card('Recent transactions','Latest credit activity recorded for your account.',`<div id="settingsTransactions"><p class="settings-muted">Loading transactions…</p></div>${action('Refresh transactions','refresh-transactions',true)}`)}`;
        loadCredits();
        if (window.JEVEXA_CREDITS?.refreshHistory) {
          void window.JEVEXA_CREDITS.refreshHistory();
        } else {
          content.querySelector('#settingsTransactions').textContent = 'Transaction history is unavailable right now.';
        }
      } else if (section === 'notifications') {
        const accountPrefs = (currentUser?.user_metadata?.notification_prefs || user.user_metadata?.notification_prefs || {});
        const notifyToggle = (key, title, desc, fallback) => {
          const local = stored('notify_' + key, null);
          // S8: account copy is authoritative across devices; local is
          // only a fallback when the account has no saved value.
          const on = typeof accountPrefs[key] === 'boolean' ? accountPrefs[key] : (local !== null ? local === 'true' : fallback === 'true');
          return `
            <label class="settings-toggle-row"><span><strong>${title}</strong><small>${desc}</small></span><input type="checkbox" data-notify-pref="${key}" ${on ? 'checked' : ''}></label>`;
        };
        content.innerHTML = `
          ${card('Email notifications','Choose which emails JEVEXA may send to ' + escape(email) + '. Preferences are saved to your account. <span id="settingsEmailDeliveryNote">Email delivery is not enabled yet, so no notification emails are sent until it is switched on.</span>',`
            ${notifyToggle('product_updates','Product updates','New tools, features and important changes.','true')}
            ${notifyToggle('tips','Tips and guides','Occasional tips to get more from your workspace.','false')}
            ${notifyToggle('credit_alerts','Credit and usage alerts','When your balance is low or your plan allowance resets.','true')}
            ${notifyToggle('weekly_summary','Weekly summary','A short weekly recap of your usage.','false')}`)}
          ${card('Always on','Security and billing messages are sent by our sign-in and payment providers when they occur. These toggles do not control them.',`
            <label class="settings-toggle-row"><span><strong>Security alerts</strong><small>Password changes and sign-in security notices.</small></span><input type="checkbox" checked disabled aria-label="Security alerts always on"></label>
            <label class="settings-toggle-row"><span><strong>Billing and receipts</strong><small>Payment receipts, renewals and plan changes.</small></span><input type="checkbox" checked disabled aria-label="Billing emails always on"></label>`)}`;
        // S10: disclosure follows the live sender status, not a hardcoded
        // assumption. Any fetch failure keeps the not-enabled disclosure.
        void (async () => {
          try {
            const res = await fetch('/api/notifications/email-status');
            if (!res.ok) return;
            const data = await res.json().catch(() => null);
            const note = content.querySelector('#settingsEmailDeliveryNote');
            if (note && data?.emailNotifications?.sendsEmail === true) {
              note.textContent = 'Email delivery is on. Saved preferences control which emails you receive.';
            }
          } catch (_) {}
        })();
      } else if (section === 'privacy') {
        content.innerHTML = `
          ${card('Your data','Download a copy of your account profile, preferences, notifications and saved memories as JSON.',`
            <div class="settings-inline-actions">${action('Export my data','download-data',false)}</div>
            <p class="settings-muted">Chat export lives in chat settings. Credit history is under Billing &amp; Credits.</p>`)}
          ${card('Browser data','Remove appearance, display and notification preferences saved in this browser for your account. Language, timezone, chat history, memories, your account and credits are not affected.',action('Clear saved preferences','clear-local-data',true))}
          ${card('Delete account','Deleting your account permanently removes your profile, credits and workspace data. This cannot be undone. If you have an active paid subscription, cancel it in the billing portal first.',`
            <form id="settingsDeleteForm" class="settings-form">
              <label>Account email<input id="settingsDeleteEmail" type="email" autocomplete="email" value="${escape(email)}" aria-label="Account email for deletion"></label>
              <label>Type DELETE MY ACCOUNT to confirm<input id="settingsDeleteConfirm" autocomplete="off" placeholder="DELETE MY ACCOUNT" aria-label="Type DELETE MY ACCOUNT to confirm account deletion"></label>
              <button class="settings-danger-btn" type="submit" id="settingsDeleteBtn" disabled>Delete my account</button>
              <p class="settings-muted" id="settingsDeleteStatus" role="status" aria-live="polite"></p>
            </form>`,'settings-danger-zone')}`;
        const deleteInput = content.querySelector('#settingsDeleteConfirm');
        const deleteEmailInput = content.querySelector('#settingsDeleteEmail');
        const deleteBtn = content.querySelector('#settingsDeleteBtn');
        const syncDeleteBtn = () => {
          if (deleteBtn) deleteBtn.disabled =
            deleteInput.value.trim() !== 'DELETE MY ACCOUNT' ||
            deleteEmailInput.value.trim().toLowerCase() !== String(email || '').trim().toLowerCase();
        };
        deleteInput?.addEventListener('input', syncDeleteBtn);
        deleteEmailInput?.addEventListener('input', syncDeleteBtn);
      } else if (section === 'support') {
        content.innerHTML = `
          ${card('Contact support','Prepare an email to JEVEXA support in your email app.',`
            <form id="settingsSupportForm" class="settings-form">
              <label>Topic<select id="settingsSupportTopic"><option>General support</option><option>Login or account issue</option><option>Credits issue</option><option>Bug report</option><option>Feature request</option></select></label>
              <label>Message<textarea id="settingsSupportMessage" rows="4" maxlength="2000" placeholder="Describe what you need help with…" required></textarea></label>
              <button class="settings-action-btn" type="submit">Prepare support email</button>
            </form>
            <p class="settings-muted">This opens your email app; it does not send anything automatically.</p>`)}
          ${card('About JEVEXA','Version and useful links.',`
            <div class="settings-info-row"><span>Version</span><strong>r182-20270102</strong></div>
            <div class="settings-info-row"><span>Owner &amp; Founder</span><strong>Muhammad Maaz</strong></div>
            <p class="settings-muted">Legal pages (Terms, Privacy Policy, AI Disclaimer) are currently available in English only. The English version is the official version.</p><div class="settings-inline-actions"><a class="settings-secondary-btn" href="/terms">Terms</a><a class="settings-secondary-btn" href="/privacy-policy">Privacy Policy</a><a class="settings-secondary-btn" href="/disclaimer">AI Disclaimer</a></div>`)}
          ${card('Keyboard shortcuts','Shortcuts that work in JEVEXA today.',`
            <div class="settings-info-row"><span>Close dialog or menu</span><strong>Esc</strong></div>
            <div class="settings-info-row"><span>Send chat message</span><strong>Enter</strong></div>
            <div class="settings-info-row"><span>New line in chat</span><strong>Shift + Enter</strong></div>
            <div class="settings-info-row"><span>Search chats (in AI Chat)</span><strong>Ctrl/⌘ + K</strong></div>
            <div class="settings-info-row"><span>New chat (in AI Chat)</span><strong>Ctrl/⌘ + Shift + N</strong></div>
            <div class="settings-info-row"><span>Toggle chat sidebar</span><strong>Ctrl/⌘ + Shift + S</strong></div>`)}`;
      }
      captureSettingsSnapshot();
    }

    window.JEVEXA_SAFE_INTERACTION.bind(panel, 'click', async event => {
      const button = event.target.closest('button');
      if (!button) return;
      if (button.matches('[data-settings-section]')) {
        if (!(await confirmDiscardSettingsEdits())) return;
        render(button.dataset.settingsSection);
        return;
      }
      if (button.id === 'settingsClose') {
        if (!(await confirmDiscardSettingsEdits())) return;
        closeAccountOverlay(backdrop);
        return;
      }
      const actionName = button.dataset.settingsAction;
      if (!actionName) return;
      if (actionName === 'logout') { closeAccountOverlay(backdrop); await logoutUser({ scope: 'local' }); return; }
      if (actionName === 'logout-all') {
        const confirmed = await window.JEVEXA_CONFIRM({
          title: 'Sign out all devices?',
          message: 'This will sign out all active sessions for this account. Continue?',
          confirmText: 'Sign Out All',
          danger: true,
          iconClass: 'fa-right-from-bracket'
        });
        if (!confirmed) return;
        await logoutUser({ scope: 'global', toastMessage: 'Signed out of all devices.' });
        return;
      }
      if (actionName === 'reset-password') {
        try {
          await requestPasswordReset(email);
        } catch (error) {
          showToast(getFriendlyAuthError(error, 'reset'));
          return;
        }

        showToast('Password reset link sent! Please check your email inbox.');
        return;
      }

      if (actionName === 'refresh-credits') { await loadCredits(); return; }
      if (actionName === 'manage-billing') { await openPolarBillingPortal(); return; }
      if (actionName === 'refresh-transactions') {
        if (window.JEVEXA_CREDITS?.refreshHistory) await window.JEVEXA_CREDITS.refreshHistory();
        else showToast('Transaction history is unavailable right now.');
        return;
      }
      if (actionName === 'reset-preferences') {
        const confirmationsOn = localStorage.getItem(userKey + 'confirmations') !== 'false';
        ['compact','confirmations','reduce_motion','theme','font_size','high_contrast'].forEach(key => localStorage.removeItem(userKey + key));
        try { localStorage.removeItem('jevexa_appearance_global'); localStorage.removeItem('jevexaTheme'); } catch (_) {}
        applyJevexaTheme('dark');
        const state = applyJevexaDisplayPrefs(user);
        if (state) jevexaSyncChatAppearance(user, { ...state, theme: 'dark' });
        window.dispatchEvent(new Event('jevexa-motion-change'));
        render('appearance');
        if (confirmationsOn) showToast('Appearance reset to defaults.');
        return;
      }
      if (actionName === 'download-data') {
        button.disabled = true;
        try {
          const prefKeys = ['theme','reduce_motion','compact','confirmations','font_size','high_contrast',
            'notify_product_updates','notify_tips','notify_credit_alerts','notify_weekly_summary'];
          const parseJson = raw => { try { return raw ? JSON.parse(raw) : null; } catch (_) { return raw; } };
          let wallet = null;
          try { wallet = (await readCreditWallet(user.id))?.data || null; } catch (_) {}
          // r118: export must not silently miss cloud memories. Merge
          // /api/memories (incl. disabled) with the local copy, dedupe
          // by id then content, and label the source honestly.
          const localMemories = parseJson(localStorage.getItem(userKey + 'memories')) || [];
          let cloudMemories = null;
          try {
            const session = (await supabaseClient?.auth?.getSession?.())?.data?.session;
            if (session?.access_token && session.user?.id === user.id) {
              const res = await fetch('/api/memories', { headers: { Authorization: `Bearer ${session.access_token}` } });
              const data = res.ok ? await res.json().catch(() => null) : null;
              if (data?.ok && Array.isArray(data.memories)) cloudMemories = data.memories;
            }
          } catch (_) {}
          const mergedMemories = [];
          const seenMemoryKeys = new Set();
          for (const m of [...(cloudMemories || []), ...(Array.isArray(localMemories) ? localMemories : [])]) {
            if (!m || !(m.text || m.content)) continue;
            const key = m.id != null ? `id:${m.id}` : `text:${String(m.text || m.content).trim().toLowerCase()}`;
            if (seenMemoryKeys.has(key)) continue;
            seenMemoryKeys.add(key);
            mergedMemories.push(m);
          }
          const memoriesSource = cloudMemories ? 'cloud+local' : 'local-only (cloud memories could not be loaded)';
          const payload = {
            account: { id: user.id, email, name: getUserName(currentUser || user),
              username: currentUser?.user_metadata?.username || '', bio: currentUser?.user_metadata?.bio || '',
              language: currentUser?.user_metadata?.language || '', timezone: currentUser?.user_metadata?.timezone || '',
              regional: currentUser?.user_metadata?.regional || jevexaRegionalPrefs(),
              has_profile_picture: Boolean(getUserAvatarUrl(currentUser || user)), created_at: user.created_at },
            plan_and_credits: wallet ? { plan: wallet.plan, balance: wallet.balance, monthly_allowance: wallet.monthly_allowance } : null,
            preferences: Object.fromEntries(prefKeys.filter(key => localStorage.getItem(userKey + key) !== null)
              .map(key => [key, localStorage.getItem(userKey + key)])),
            chat_settings: parseJson(localStorage.getItem(userKey + 'chat_settings')),
            personalization: currentUser?.user_metadata?.personalization || null,
            notification_prefs: currentUser?.user_metadata?.notification_prefs || null,
            memories: mergedMemories,
            memories_source: memoriesSource,
            exported_at: new Date().toISOString()
          };
          const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], {type:'application/json'}));
          const a = document.createElement('a'); a.href = url; a.download = 'jevexa-my-data.json'; a.click();
          setTimeout(() => URL.revokeObjectURL(url), 4000);
          showToast(cloudMemories && wallet ? 'Your data export downloaded (including cloud memories).' : 'Export downloaded, but some account data could not be loaded — the file labels what is included.', cloudMemories && wallet ? { confirmation: true } : {});
        } finally { button.disabled = false; }
      }
      if (actionName === 'clear-local-data') {
        const confirmed = await window.JEVEXA_CONFIRM({
          title: 'Clear saved preferences?',
          message: 'Appearance and display preferences saved in this browser will be removed. Account notification preferences, chat history, memories and personalization are kept. Your account, plan and credits stay.',
          confirmText: 'Clear preferences', danger: true, iconClass: 'fa-trash'
        });
        if (!confirmed) return;
        ['theme','reduce_motion','compact','confirmations','font_size','high_contrast',
         'notify_product_updates','notify_tips','notify_credit_alerts','notify_weekly_summary']
          .forEach(key => localStorage.removeItem(userKey + key));
        // B4: theme keys too, exactly like reset-preferences — otherwise
        // jevexaTheme re-derives the old theme and re-syncs it to chat.
        try { localStorage.removeItem('jevexa_appearance_global'); localStorage.removeItem('jevexaTheme'); } catch (_) {}
        applyJevexaTheme('dark');
        const state = applyJevexaDisplayPrefs(user);
        if (state) jevexaSyncChatAppearance(user, { ...state, theme: 'dark' });
        window.dispatchEvent(new Event('jevexa-motion-change'));
        showToast('Saved preferences cleared. Chat history, memories and personalization were kept.', { confirmation: true });
        render('privacy');
      }
    });

    panel.addEventListener('submit', async event => {
      event.preventDefault();
      if (event.target.id === 'settingsPersonalizationForm') {
        const key = `jevexa_${user.id}_chat_settings`;
        let existing = {};
        try { existing = JSON.parse(localStorage.getItem(key) || '{}'); } catch (_) {}
        // S2: a field the user did not change in this form keeps the
        // newest stored value, so a stale form cannot overwrite edits
        // made in chat settings while it was open.
        let initialValues = {};
        try { initialValues = JSON.parse(event.target.dataset.initialValues || '{}'); } catch (_) {}
        const pickField = (field, formValue) =>
          (formValue === (initialValues[field] ?? formValue) && typeof existing[field] === 'string')
            ? existing[field] : formValue;
        const updated = {
          ...existing,
          language: pickField('language', panel.querySelector('#settingsLanguage')?.value || 'auto'),
          tone: pickField('tone', panel.querySelector('#settingsTone')?.value || 'default'),
          behavior: pickField('behavior', panel.querySelector('#settingsBehavior')?.value || 'standard'),
          aboutUser: pickField('aboutUser', (panel.querySelector('#settingsAboutUser')?.value || '').trim().slice(0, 1000)),
          responseStyle: pickField('responseStyle', (panel.querySelector('#settingsResponseStyle')?.value || '').trim().slice(0, 1000)),
          _personalizationUpdatedAt: Date.now()
        };
        const submit = event.target.querySelector('[type="submit"]');
        let languageFailed = false;
        try {
          localStorage.setItem(key, JSON.stringify(updated));
          if (currentUser && currentUser.user_metadata?.language !== updated.language) {
            const { data, error } = await supabaseClient.auth.updateUser({ data: { ...(currentUser.user_metadata || {}), language: updated.language } });
            if (error) throw error;
            if (data?.user) currentUser = data.user;
          }
          const langResult = await applyJevexaLanguage(updated.language, { userChoice: true });
          // Global mirror keeps the guest device allowlist but never
          // personalization or the signed-in language, so it cannot
          // leak across accounts; existing guest prefs are preserved.
          try {
            let existingMirror = {};
            try { existingMirror = JSON.parse(localStorage.getItem('jevexa_chat_settings_global') || '{}') || {}; } catch (_) {}
            const appearanceMirror = {};
            ['theme','density','fontSize','highContrast','reducedMotion','showWelcomePrompts',
              'enterToSend','saveHistory','streamReplies','autoScroll','showTimestamps',
              'markdownEnabled','mathEnabled','codeWrap','voiceURI','voiceRate','voiceAutoPlay',
              'notifyToasts','notifySound','notifyErrors','defaultTier','defaultThinking',
              'tone','behavior','codeDepth']
              .forEach(field => {
                if (existingMirror[field] !== undefined) appearanceMirror[field] = existingMirror[field];
                else if (existing[field] !== undefined && ['theme','density','fontSize','highContrast','reducedMotion','notifyToasts'].includes(field)) appearanceMirror[field] = existing[field];
              });
            localStorage.setItem('jevexa_chat_settings_global', JSON.stringify(appearanceMirror));
          } catch (_) {}
          window.dispatchEvent(new CustomEvent('jevexa-chat-settings-updated'));
          if (submit) { submit.textContent = 'Saved'; setTimeout(() => { submit.textContent = 'Save personalization'; }, 1600); }
          languageFailed = !langResult.ok;
        } catch (_) {
          showToast('Personalization could not be saved. Please check your connection and try again.');
          return;
        }
        // Account copy so preferences follow the user across devices and
        // reach AI tools server-side. Honest result: no fake success.
        let accountSynced = false;
        try {
          if (submit) { submit.disabled = true; submit.textContent = 'Saving…'; }
          const personalization = {
            language: updated.language, tone: updated.tone, behavior: updated.behavior,
            codeDepth: updated.codeDepth || 'full',
            aboutUser: updated.aboutUser, responseStyle: updated.responseStyle
          };
          const { data, error } = await supabaseClient.auth.updateUser({
            data: { ...(currentUser?.user_metadata || user.user_metadata || {}),
              language: updated.language, personalization,
              personalization_updated_at: updated._personalizationUpdatedAt }
          });
          if (error) throw error;
          if (data?.user) currentUser = data.user;
          accountSynced = true;
        } catch (_) { accountSynced = false; }
        if (submit) {
          submit.disabled = false;
          submit.textContent = accountSynced ? 'Saved' : 'Save personalization';
          if (accountSynced) setTimeout(() => { submit.textContent = 'Save personalization'; }, 1600);
        }
        // One final honest toast: a language-load failure is never
        // overwritten by the account-sync success message (r110).
        captureSettingsSnapshot();
        showToast(languageFailed
          ? 'Saved, but the language could not load. Please check your connection and try again.'
          : accountSynced
            ? 'Personalization saved to your account.'
            : 'Saved in this browser. Account sync failed — check your connection and save again.',
          accountSynced && !languageFailed ? { confirmation: true } : {});
        return;
      }
      if (event.target.id === 'settingsPasswordForm') {
        const password = panel.querySelector('#settingsNewPassword').value;
        const confirmPassword = panel.querySelector('#settingsConfirmPassword').value;
        if (password.length < 8) { showToast('Password must be at least 8 characters.'); return; }
        if (password !== confirmPassword) { showToast('Passwords do not match.'); return; }
        const submit = event.target.querySelector('[type="submit"]'); submit.disabled = true; submit.textContent = 'Updating…';
        try {
          const { error } = await supabaseClient.auth.updateUser({ password });
          if (error) throw error;
          event.target.reset(); captureSettingsSnapshot(); submit.textContent = 'Password updated';
          setTimeout(() => { submit.textContent = 'Update password'; }, 1600);
          showToast('Password updated successfully.');
        } catch (error) {
          console.error(error);
          submit.textContent = 'Update password';
          showToast('Password could not be updated. Check your connection and try again.');
        } finally {
          submit.disabled = false;
        }
        return;
      }
      if (event.target.id === 'settingsDeleteForm') {
        const confirmPhrase = panel.querySelector('#settingsDeleteConfirm')?.value.trim() || '';
        const confirmEmail = panel.querySelector('#settingsDeleteEmail')?.value.trim() || '';
        if (confirmPhrase !== 'DELETE MY ACCOUNT') return;
        const deleteBtn = panel.querySelector('#settingsDeleteBtn');
        const deleteStatus = panel.querySelector('#settingsDeleteStatus');
        const setDeleteStatus = (msg) => { if (deleteStatus) deleteStatus.textContent = msg; };
        if (deleteBtn) { deleteBtn.disabled = true; deleteBtn.textContent = 'Deleting…'; }
        setDeleteStatus('');
        try {
          // Dual-read transition (F-03): Bearer header when a local session
          // exists, HttpOnly cookie via credentials:'include' otherwise.
          let deleteToken = '';
          try {
            const sessionRes = await supabaseClient?.auth?.getSession?.();
            deleteToken = sessionRes?.data?.session?.access_token || '';
          } catch (_) {}
          const deleteRes = await fetch('/api/account/delete', {
            method: 'POST',
            credentials: 'include',
            headers: {
              'Content-Type': 'application/json',
              ...(deleteToken ? { Authorization: 'Bearer ' + deleteToken } : {})
            },
            body: JSON.stringify({ confirm: confirmPhrase, email: confirmEmail })
          });
          const deleteData = await deleteRes.json().catch(() => ({}));
          const backendMessage = deleteData.message || deleteData.error || '';
          if (deleteRes.status === 200 || deleteRes.status === 202) {
            const doneMessage = backendMessage ||
              (deleteRes.status === 202
                ? 'Your deletion request has been recorded and will be completed within 30 days.'
                : 'Your account has been deleted.');
            setDeleteStatus(doneMessage);
            // Local sign-out (also clears the HttpOnly session cookie).
            await logoutUser({ scope: 'local', toastMessage: doneMessage });
            return;
          }
          // 400/401/409/429/503 and anything else: show the backend's exact
          // reason, keep the account signed in, allow retry where sensible.
          const fallbackByStatus = {
            400: 'Check the confirmation phrase and account email, then try again.',
            401: 'Your session has expired. Sign in again, then retry account deletion.',
            409: 'You have an active paid subscription. Cancel it in the billing portal first, then delete your account.',
            429: 'Too many account deletion attempts. Please wait and try again.',
            503: 'Account deletion is temporarily unavailable. Please retry shortly or email support@jevexaai.com.'
          };
          const shown = backendMessage || fallbackByStatus[deleteRes.status] ||
            'Account deletion could not be completed. Please email support@jevexaai.com.';
          setDeleteStatus(shown);
          showToast(shown);
        } catch (_) {
          const shown = 'Network error — your account was not deleted. Check your connection and try again, or email support@jevexaai.com.';
          setDeleteStatus(shown);
          showToast(shown);
        } finally {
          if (deleteBtn && document.contains(deleteBtn)) {
            deleteBtn.disabled = false;
            deleteBtn.textContent = 'Delete my account';
          }
        }
        return;
      }
      if (event.target.id === 'settingsSupportForm') {
        const topic = panel.querySelector('#settingsSupportTopic').value;
        const message = panel.querySelector('#settingsSupportMessage').value.trim();
        if (!message) { showToast('Please enter a message.'); return; }
        const subjectText = `[JEVEXA] ${topic}`;
        const bodyText = `Account: ${email}\n\n${message}`;
        showMailFallback(event.target, subjectText, bodyText);
        captureSettingsSnapshot();
        window.location.href = `mailto:support@jevexaai.com?subject=${encodeURIComponent(subjectText)}&body=${encodeURIComponent(bodyText)}`;
        showToast('Your email app should open with your message. If it did not, copy the text below and send it to support@jevexaai.com.');
      }
    });

    panel.addEventListener('change', async event => {
      const target = event.target;
      const appearanceIds = ['settingsReduceMotion','settingsCompact','settingsConfirmations','settingsFontSize','settingsHighContrast'];
      const isAppearance = appearanceIds.includes(target.id);
      const isNotify = Boolean(target.dataset?.notifyPref);
      const regionalKeys = {
        settingsRegionalTimezone: 'timezone',
        settingsRegionalDateFormat: 'dateFormat',
        settingsRegionalTimeFormat: 'timeFormat',
        settingsRegionalWeekStart: 'weekStart',
        settingsRegionalNumberLocale: 'numberLocale',
        settingsRegionalGreeting: 'greeting',
        settingsRegionalTravelPrompt: 'travelPrompt'
      };
      const regionalKey = regionalKeys[target.id];
      // Only real settings controls toast. Profile/personalization fields
      // save via their own buttons; support/delete/password save nothing here.
      if (!isAppearance && !isNotify && regionalKey) {
        const value = target.type === 'checkbox' ? target.checked : target.value;
        const result = await jevexaSaveRegionalPrefs({ [regionalKey]: value }, { toast: false });
        if (result.accountSynced) showToast('Setting saved.', { confirmation: true });
        else showToast('Saved on this device. Account sync will retry when you reconnect.');
        return;
      }
      if (!isAppearance && !isNotify) return;
      if (isAppearance) {
        // Persist first; on storage failure (private mode/quota) revert
        // the control and say so instead of faking a saved setting.
        const appearanceKeys = {
          settingsReduceMotion: ['reduce_motion', String(target.checked)],
          settingsCompact: ['compact', String(target.checked)],
          settingsConfirmations: ['confirmations', String(target.checked)],
          settingsFontSize: ['font_size', target.value],
          settingsHighContrast: ['high_contrast', String(target.checked)]
        };
        const [storageKey, storageValue] = appearanceKeys[target.id];
        const previousValue = (() => { try { return localStorage.getItem(userKey + storageKey); } catch (_) { return null; } })();
        try {
          localStorage.setItem(userKey + storageKey, storageValue);
          if (localStorage.getItem(userKey + storageKey) !== storageValue) throw new Error('storage verify failed');
        } catch (_) {
          if (target.type === 'checkbox') target.checked = previousValue === 'true';
          else if (previousValue) target.value = previousValue;
          showToast('Setting could not be saved in this browser. Check storage/private-mode settings and try again.');
          return;
        }
        if (target.id === 'settingsReduceMotion') window.dispatchEvent(new Event('jevexa-motion-change'));
        const state = applyJevexaDisplayPrefs(user);
        if (state) jevexaSyncChatAppearance(user, state);
        showToast('Setting saved.', { confirmation: true });
        return;
      }
      // Notification preference: defaults preserved, account write awaited,
      // failure reverts the toggle instead of faking success.
      // Final-master: writes are serialized — rapid toggles each read the
      // latest account prefs at execution time, so one toggle can never
      // overwrite another with a stale whole-object copy.
      const notifyDefaults = { product_updates: true, tips: false, credit_alerts: true, weekly_summary: false };
      const prefName = target.dataset.notifyPref;
      const prefValue = target.checked;
      target.disabled = true;
      window.__jevexaNotifyWriteChain = (window.__jevexaNotifyWriteChain || Promise.resolve()).catch(() => {}).then(async () => {
        if (currentUser?.id !== user.id) return;
        const accountPrefs = (currentUser?.user_metadata?.notification_prefs || {});
        const prefs = {};
        ['product_updates','tips','credit_alerts','weekly_summary'].forEach(key => {
          const local = localStorage.getItem(userKey + 'notify_' + key);
          prefs[key] = typeof accountPrefs[key] === 'boolean' ? accountPrefs[key]
            : (local !== null ? local === 'true' : notifyDefaults[key]);
        });
        prefs[prefName] = prefValue;
        try {
          const { data, error } = await supabaseClient.auth.updateUser({
            data: { ...(currentUser?.user_metadata || user.user_metadata || {}), notification_prefs: prefs }
          });
          if (error) throw error;
          if (data?.user && currentUser?.id === user.id) currentUser = data.user;
          Object.entries(prefs).forEach(([key, value]) => localStorage.setItem(userKey + 'notify_' + key, String(value)));
          showToast('Notification preference saved to your account.', { confirmation: true });
        } catch (_) {
          target.checked = !prefValue;
          showToast('Notification preference could not be saved. Check your connection and try again.');
        } finally {
          target.disabled = false;
        }
      });
      try { await window.__jevexaNotifyWriteChain; } catch (_) { target.disabled = false; }
    });

    // B8: each entry names its exact target card heading, so the jump
    // highlight lands on the right card (Theme -> Color theme, Font
    // size -> Accessibility, ...), never a first-word guess.
    const SETTINGS_SEARCH_INDEX = [
      ['Profile picture and DP','account','photo dp avatar image upload crop','Profile information'],
      ['Full name, username and bio','account','profile name username bio language timezone','Profile information'],
      ['Current plan and account status','account','plan member since session','Account status'],
      ['Language, tone and response style','personalization','roman urdu tone behavior custom instructions','How Jevexa responds'],
      ['Memory','personalization','memories remember','Memory'],
      ['Change password','security','password update','Change password'],
      ['Password recovery','security','password reset email link','Password recovery'],
      ['Connected account and sign-in method','security','google email provider verified login','Connected account'],
      ['Sessions and sign out all devices','security','logout devices session','Sessions'],
      ['Email notifications','notifications','product updates tips weekly summary credit alerts email','Email notifications'],
      ['Security alerts and billing receipts','notifications','always on security alerts billing receipts','Always on'],
      ['Theme','appearance','dark light system color','Color theme'],
      ['Reduce motion, compact layout and confirmations','appearance','reduce motion compact confirmations display animation','Display'],
      ['Font size and high contrast','appearance','accessibility text size contrast','Accessibility'],
      ['Reset appearance','appearance','reset defaults appearance','Reset'],
      ['Timezone and travel prompt','regional','timezone time zone travel auto device clock','Timezone'],
      ['Date and time format','regional','date format time format 12-hour 24-hour week starts monday','Date and time format'],
      ['Numbers and greeting','regional','number locale format greeting good morning','Numbers and greeting'],
      ['Credit balance and usage','credits','credits balance allowance usage','Credit balance'],
      ['Boost top-ups','credits','boost top up packs','Boost top-ups'],
      ['Billing, invoices and cancellation','credits','billing portal invoice receipt cancel subscription manage plan','Invoices and cancellation'],
      ['Recent transactions','credits','transactions history ledger','Recent transactions'],
      ['Export my data','privacy','download data export json privacy','Your data'],
      ['Clear saved preferences','privacy','clear browser preferences local data','Browser data'],
      ['Delete account','privacy','delete account remove danger zone','Delete account'],
      ['Contact support','support','help support email bug','Contact support'],
      ['About JEVEXA','support','version owner founder terms privacy','About JEVEXA'],
      ['Keyboard shortcuts','support','shortcuts esc enter keys','Keyboard shortcuts']
    ];
    const searchInput = panel.querySelector('#settingsSearch');
    const searchResults = panel.querySelector('#settingsSearchResults');
    // S5: proper combobox — arrow-key navigation with
    // aria-activedescendant, multilingual matching, and jump targets
    // keyed by data-settings-card (translated headings still match).
    let searchActiveIndex = -1;
    const normalizeSearch = value => String(value || '').toLowerCase()
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const closeSearchResults = () => {
      if (searchResults) { searchResults.hidden = true; searchResults.innerHTML = ''; }
      searchActiveIndex = -1;
      searchInput?.setAttribute('aria-expanded', 'false');
      searchInput?.removeAttribute('aria-activedescendant');
    };
    const setSearchActive = index => {
      const options = [...(searchResults?.querySelectorAll('[data-search-section]') || [])];
      if (!options.length) { searchActiveIndex = -1; return; }
      searchActiveIndex = ((index % options.length) + options.length) % options.length;
      options.forEach((opt, i) => {
        opt.setAttribute('aria-selected', String(i === searchActiveIndex));
        opt.classList.toggle('settings-search-active', i === searchActiveIndex);
      });
      searchInput?.setAttribute('aria-activedescendant', options[searchActiveIndex].id);
      options[searchActiveIndex].scrollIntoView({ block: 'nearest' });
    };
    const jumpToSetting = async (section, label, cardHeading) => {
      if (!(await confirmDiscardSettingsEdits())) return;
      render(section);
      closeSearchResults();
      if (searchInput) searchInput.value = '';
      const cardEl = content.querySelector(`[data-settings-card="${CSS.escape(cardHeading)}"]`)
        || content.querySelector('.settings-section');
      cardEl?.scrollIntoView({ block: 'start', behavior: (document.documentElement.classList.contains('jevexa-reduce-motion') || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) ? 'auto' : 'smooth' });
      if (cardEl) {
        cardEl.classList.add('settings-highlight');
        setTimeout(() => cardEl.classList.remove('settings-highlight'), 1800);
        const announcer = panel.querySelector('#settingsAnnouncer');
        if (announcer) announcer.textContent = cardHeading;
      }
    };
    searchInput?.addEventListener('input', () => {
      const query = normalizeSearch(searchInput.value.trim());
      if (!query) { closeSearchResults(); searchResults.innerHTML = ''; return; }
      const tokens = query.split(/\s+/).filter(Boolean);
      const t = window.JEVEXA_I18N?.t ? (str) => window.JEVEXA_I18N.t(str) : (str) => str;
      const matches = SETTINGS_SEARCH_INDEX.filter(([label, section, keywords, cardHeading]) => {
        const haystack = normalizeSearch([label, keywords, t(label), t(cardHeading), t(titlesSafe(section))].join(' '));
        return tokens.every(token => haystack.includes(token));
      }).slice(0, 7);
      searchResults.innerHTML = matches.length
        ? matches.map(([label, section, , cardHeading], i) =>
            `<button type="button" role="option" tabindex="-1" id="settingsSearchOpt-${i}" aria-selected="false" data-search-section="${section}" data-search-label="${escape(label)}" data-search-card="${escape(cardHeading)}"><span class="settings-search-main">${escape(label)}</span><small>${escape(titlesSafe(section))}</small></button>`).join('')
        : '<p class="settings-search-empty">No settings found.</p>';
      searchResults.hidden = false;
      searchInput.setAttribute('aria-expanded', 'true');
      searchActiveIndex = -1;
      searchInput.removeAttribute('aria-activedescendant');
    });
    function titlesSafe(section) {
      return {account:'Account',personalization:'Personalization & AI',security:'Security',notifications:'Notifications',appearance:'Appearance',regional:'Regional & Time',credits:'Billing & Credits',privacy:'Privacy & Data',support:'Help & Support'}[section] || 'Settings';
    }
    searchResults?.addEventListener('click', event => {
      const btn = event.target.closest('[data-search-section]');
      if (btn) void jumpToSetting(btn.dataset.searchSection, btn.dataset.searchLabel || '', btn.dataset.searchCard || '');
    });
    searchResults?.addEventListener('mousemove', event => {
      const btn = event.target.closest('[data-search-section]');
      if (!btn) return;
      const options = [...searchResults.querySelectorAll('[data-search-section]')];
      const idx = options.indexOf(btn);
      if (idx >= 0 && idx !== searchActiveIndex) setSearchActive(idx);
    });
    panel.addEventListener('pointerdown', event => {
      if (searchResults && !searchResults.hidden
        && !event.target.closest?.('.settings-search, #settingsSearchResults')) closeSearchResults();
    });
    searchInput?.addEventListener('keydown', event => {
      const options = [...(searchResults?.querySelectorAll('[data-search-section]') || [])];
      if (event.key === 'ArrowDown' && options.length && !searchResults.hidden) {
        event.preventDefault();
        setSearchActive(searchActiveIndex + 1);
      } else if (event.key === 'ArrowUp' && options.length && !searchResults.hidden) {
        event.preventDefault();
        setSearchActive(searchActiveIndex - 1);
      } else if (event.key === 'Home' && options.length && !searchResults.hidden) {
        event.preventDefault();
        setSearchActive(0);
      } else if (event.key === 'End' && options.length && !searchResults.hidden) {
        event.preventDefault();
        setSearchActive(options.length - 1);
      } else if (event.key === 'Enter' && !searchResults.hidden && options.length) {
        event.preventDefault();
        const target = options[searchActiveIndex] || options[0];
        target?.click();
      } else if (event.key === 'Escape') {
        // r135: match chat Settings — first Escape clears the query and
        // restores the full section list; empty query lets Escape close.
        if (searchInput.value) {
          event.stopPropagation();
          searchInput.value = '';
          closeSearchResults();
          if (searchResults) searchResults.innerHTML = '';
          searchInput.focus({ preventScroll: true });
        }
      }
    });

    render('account');
    panel.querySelector('#settingsClose')?.focus({ preventScroll: true });
    // Esc handling lives in ensureAccountOverlay (single handler, with
    // the B6 unsaved-edits guard for Settings).
}

function clearAllPersistedAuthCaches(preserveStoredSession = false, clearGlobalMirrors = false) {
    try {
        // B10 cross-account leak: on real logout / dead session, the
        // unbound global mirrors (timezone, appearance, theme) must not
        // be inherited by the next account on a shared browser. Guest
        // page loads (applyAuthState(null)) do NOT pass this flag, so a
        // guest's own theme/appearance choices survive.
        if (clearGlobalMirrors && !preserveStoredSession) {
            localStorage.removeItem('jevexa_timezone_global');
            localStorage.removeItem('jevexa_regional_global');
            localStorage.removeItem('jevexa_regional_travel_dismissal');
            localStorage.removeItem('jevexa_appearance_global');
            localStorage.removeItem('jevexaTheme');
            // S14: jevexa_chat_settings_global now holds ONLY the
            // appearance allowlist (theme/density/font/contrast/motion/
            // toasts) — safe for the guest to inherit, and guest settings
            // survive sign-out by design. Personal fields never reach it.
        }
        localStorage.removeItem('jevexa_persisted_plan');
        localStorage.removeItem('jevexa_persisted_plan_user');
        localStorage.removeItem('jevexa_persisted_session');
        localStorage.removeItem('jevexa_persisted_credits');
        localStorage.removeItem('jevexa_memories_global');
        localStorage.removeItem('jevexa_team_members_cache');
        localStorage.removeItem('jevexa_team_audit_cache');
        localStorage.removeItem('jevexa_workflow_runs_cache');
        localStorage.removeItem('jevexa_cached_outreach_sequences');
        localStorage.removeItem('jevexa_content_history');
        localStorage.removeItem('jevexa_social_calendar_cache');
        sessionStorage.removeItem('jevexa_crm_contacts_cache');
        sessionStorage.removeItem('jevexa_outreach_sequences_cache');
        if (!preserveStoredSession) {
            for (let i = localStorage.length - 1; i >= 0; i--) {
                const k = localStorage.key(i);
                if (k && k.startsWith('sb-') && k.endsWith('-auth-token')) {
                    localStorage.removeItem(k);
                }
            }
        }
        document.documentElement.classList.remove('jevexa-authenticated-pending');
    } catch (_) {}
}

function resetPostLogoutUi() {
    window.JEVEXA_CLEAR_ACCOUNT_STATE?.();
    window.JEVEXA_RESET_TURNSTILE?.({ remove: false });
    window.JEVEXA_CONTENT?.resetOnLogout?.();
    window.JEVEXA_OCR?.resetOnLogout?.();
    window.JEVEXA_SOCIAL?.resetOnLogout?.();
    window.JEVEXA_ANALYTICS?.resetOnLogout?.();
    window.JEVEXA_TEAM?.resetOnLogout?.();
    window.JEVEXA_WORKFLOWS?.resetOnLogout?.();
    window.JEVEXA_DATA_MGMT?.resetOnLogout?.();
    window.JEVEXA_CRM?.resetOnLogout?.();
    window.JEVEXA_OUTREACH?.resetOnLogout?.();

    closeLogin();
    const accountBackdrop = document.getElementById('jevexaAccountBackdrop');
    if (accountBackdrop) accountBackdrop.style.display = 'none';
    const settingsPanel = document.getElementById('settingsPanel');
    if (settingsPanel) settingsPanel.remove();
    const chatConfirmModal = document.getElementById('chatConfirmModal');
    if (chatConfirmModal) {
        chatConfirmModal.hidden = true;
        chatConfirmModal.classList.remove('open');
        chatConfirmModal.setAttribute('aria-hidden', 'true');
    }
    const chatCustomModal = document.getElementById('chatCustomizationModal');
    if (chatCustomModal) {
        chatCustomModal.hidden = true;
        chatCustomModal.style.display = 'none';
        chatCustomModal.classList.remove('open');
    }
    const crmModal = document.getElementById('crmContactModal');
    if (crmModal) { crmModal.hidden = true; crmModal.classList.remove('open'); }
    const crmDrawer = document.getElementById('crmContactDrawer');
    if (crmDrawer) { crmDrawer.hidden = true; crmDrawer.classList.remove('open'); }
    const crmBackdrop = document.getElementById('crmDrawerBackdrop');
    if (crmBackdrop) { crmBackdrop.hidden = true; crmBackdrop.classList.remove('open'); }
    const outreachDrawer = document.getElementById('outreachHistoryDrawer');
    if (outreachDrawer) { outreachDrawer.hidden = true; outreachDrawer.classList.remove('open'); }
    const outreachBackdrop = document.getElementById('outreachHistoryBackdrop');
    if (outreachBackdrop) { outreachBackdrop.hidden = true; outreachBackdrop.classList.remove('open'); }
    const teamModal = document.getElementById('teamInviteModal');
    if (teamModal) { teamModal.hidden = true; teamModal.classList.remove('open'); }
    const teamBackdrop = document.getElementById('teamModalBackdrop');
    if (teamBackdrop) { teamBackdrop.hidden = true; teamBackdrop.classList.remove('open'); }
    const contentDrawer = document.getElementById('contentHistoryDrawer');
    if (contentDrawer) { contentDrawer.hidden = true; contentDrawer.classList.remove('open'); }
    const contentBackdrop = document.getElementById('contentHistoryBackdrop');
    if (contentBackdrop) { contentBackdrop.hidden = true; contentBackdrop.classList.remove('open'); }
    const wfModal = document.getElementById('workflowExecModal');
    if (wfModal) { wfModal.hidden = true; wfModal.classList.remove('open'); }
    const activationModal = document.getElementById('activationModal');
    if (activationModal) {
        activationModal.classList.remove('open', 'is-open');
        activationModal.setAttribute('aria-hidden', 'true');
        activationModal.hidden = true;
    }
    const supportModal = document.getElementById('supportModal');
    if (supportModal) {
        supportModal.hidden = true;
        supportModal.style.display = 'none';
    }
    const upgradeModal = document.getElementById('upgradeModal');
    if (upgradeModal) upgradeModal.classList.remove('is-open');

    closeAllWorkspacesAndModals();
    if (typeof window.closeAllWorkspaces === 'function') window.closeAllWorkspaces();
    if (typeof window.returnToStudio === 'function') window.returnToStudio();

    window.abortChatRequest?.();
    window.removeChatTyping?.();
}

async function logoutUser() {
    const options = (arguments.length > 0 && arguments[0]) ? arguments[0] : {};
    if (logoutInFlightPromise) {
        return logoutInFlightPromise;
    }

    const scope = options?.scope;
    const toastMessage = options?.toastMessage || 'You have been logged out.';

    logoutInFlightPromise = (async () => {
        // Cancel any in-flight credit/auth fetches before clearing local state so stale responses cannot re-hydrate
        authStateRevision += 1;
        try { authCreditsAbortController?.abort(); } catch (_) {}
        authCreditsAbortController = null;

        // Supabase reads storage asynchronously. Keep only the current access
        // token for revocation so clearing the UI cannot cancel server logout.
        let logoutToken = null;
        try {
            const storageKey = supabaseClient?.auth?.storageKey ||
                'sb-' + new URL(SUPABASE_URL).hostname.split('.')[0] + '-auth-token';
            const saved = JSON.parse(localStorage.getItem(storageKey) || 'null');
            if (saved?.user?.id === currentUser?.id && typeof saved?.access_token === 'string') {
                logoutToken = saved.access_token;
            }
        } catch (_) {}
        clearAllPersistedAuthCaches(false, true);
        applyAuthState(null, { signedOut: true });
        resetPostLogoutUi();

        // F-03: clear the HttpOnly session cookie (best-effort, never blocks
        // local sign-out). The Supabase SDK session in localStorage remains
        // the refresh/OAuth source during the dual-read transition.
        // Fire-and-forget with keepalive: cookie clearing must never delay
        // or block the Supabase sign-out below.
        try {
            void fetch('/api/auth/logout', {
                method: 'POST', credentials: 'include', keepalive: true
            }).catch(() => {});
        } catch (_) {}

        let confirmed = false;
        if (supabaseClient?.auth?.signOut) {
            try {
                if (logoutToken) {
                    const logoutUrl = new URL('/auth/v1/logout', SUPABASE_URL);
                    logoutUrl.searchParams.set('scope', scope === 'local' ? 'local' : 'global');
                    const response = await fetch(logoutUrl, {
                        method: 'POST',
                        headers: { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + logoutToken },
                        redirect: 'error',
                        signal: AbortSignal.timeout(6000),
                        keepalive: true
                    });
                    confirmed = response.ok;
                } else {
                    const signOutCall = scope ? supabaseClient.auth.signOut({ scope }) : supabaseClient.auth.signOut();
                    const { error } = await withTimeout(signOutCall, 3000, 'Sign-out request timed out');
                    // B14: a successful global sign-out is confirmed too;
                    // only an actual error/timeout is unconfirmed.
                    confirmed = !error;
                }
            } catch (_) {
                confirmed = false;
            } finally {
                logoutToken = null;
                // Re-clear storage in case SDK wrote anything during signOut teardown
                clearAllPersistedAuthCaches(false, true);
            }
        }

        showToast(confirmed ? toastMessage : 'Signed out on this device. Server sign-out could not be confirmed.');
    })();

    try {
        await logoutInFlightPromise;
    } finally {
        logoutInFlightPromise = null;
    }
}
window.logoutUser = logoutUser;

let lastSyncedAuthSignedIn = null;

function syncAuthNavigation(user) {
    const signedIn = Boolean(user);
    const authStateChanged = lastSyncedAuthSignedIn !== signedIn;
    lastSyncedAuthSignedIn = signedIn;
    const authEntryPoints = document.querySelectorAll(
        '[data-auth-action="signup"], [data-auth-action="login"], .nav-cta-group, .nav-link-mobile'
    );
    authEntryPoints.forEach(entry => {
        if (entry.dataset?.authStateItem === 'logged-in') {
            entry.hidden = !signedIn;
            if (!signedIn) {
                entry.setAttribute('aria-hidden', 'true');
                entry.setAttribute('tabindex', '-1');
                entry.style.setProperty('display', 'none', 'important');
                entry.style.setProperty('pointer-events', 'none', 'important');
            } else {
                entry.removeAttribute('aria-hidden');
                entry.removeAttribute('tabindex');
                entry.style.removeProperty('display');
                entry.style.removeProperty('pointer-events');
            }
            return;
        }
        entry.hidden = signedIn;
        if (signedIn) {
            entry.setAttribute('aria-hidden', 'true');
            entry.setAttribute('tabindex', '-1');
            entry.style.setProperty('display', 'none', 'important');
            entry.style.setProperty('pointer-events', 'none', 'important');
        } else {
            entry.removeAttribute('aria-hidden');
            entry.removeAttribute('tabindex');
            entry.style.removeProperty('display');
            entry.style.removeProperty('pointer-events');
        }
    });

    const creditsBadge = document.getElementById('creditsBadge');
    const creditsCount = document.getElementById('creditsCount');
    if (creditsBadge) creditsBadge.style.display = signedIn ? 'inline-flex' : 'none';
    const notificationsBell = document.getElementById('jevexaNotifications');
    if (notificationsBell) notificationsBell.hidden = !signedIn;
    // r117 hero primary CTA follows the same auth state as the header:
    // guests try the 6 guest-open tools, signed-in users open their
    // workspace (the #features tool directory). "No Sign-up" wording
    // must never show to a signed-in user. The i18n observer translates
    // the swapped English source label like any other dynamic text.
    const heroPrimaryCta = document.querySelector('[data-hero-primary-cta]');
    if (heroPrimaryCta) {
        heroPrimaryCta.setAttribute('href', '#features');
        const heroPrimaryLabel = heroPrimaryCta.querySelector('[data-hero-primary-label]');
        if (heroPrimaryLabel) {
            // English source text only: the i18n observer translates it
            // (pre-translating here would poison its source tracking and
            // break later language switches).
            heroPrimaryLabel.textContent = signedIn ? 'Open Your Workspace' : 'Try 6 Free Tools — No Sign-up';
        }
    }
    if (creditsCount && !signedIn) creditsCount.textContent = '—';
    const chatSignInPrompt = document.getElementById('chatSignInPrompt');
    if (chatSignInPrompt) chatSignInPrompt.hidden = signedIn;
    const chatStatusText = document.getElementById('chatbotStatusText') || document.querySelector('.chatbot-info .status');
    if (chatStatusText) {
        const isOnlineNow = window.JEVEXA_CONNECTIVITY ? window.JEVEXA_CONNECTIVITY.isOnline() : (typeof navigator === 'undefined' || navigator.onLine !== false);
        chatStatusText.textContent = !isOnlineNow
            ? 'Offline'
            : (signedIn ? 'AI chat • Online' : 'AI chat • Online');
        chatStatusText.dataset.connState = isOnlineNow ? 'online' : 'offline';
    }
    if (authStateChanged) {
        closeMobileMenu();
    }
    document.documentElement.classList.remove('jevexa-authenticated-pending');
}

window.JEVEXA_WORKSPACE_OWNER = () => currentUser?.id || 'guest';

function applyDisplayPreferences(user) {
    try {
        if (user?.id) {
            window.JEVEXA_SYNC_PERSONALIZATION_FROM_ACCOUNT?.(user);
            const state = applyJevexaDisplayPrefs(user);
            if (state?.theme) applyJevexaTheme(state.theme);
        } else {
            // Signed out: appearance follows the device-global mirror only
            // (defaults after a logout cleared the mirrors, B10).
            const state = applyJevexaDisplayPrefs(null);
            if (state?.theme) applyJevexaTheme(state.theme);
        }
    } catch (_) {}
}
window.JEVEXA_APPLY_DISPLAY_PREFERENCES = applyDisplayPreferences;

function applyAuthState(user, options = {}) {
    const previousUserId = currentUser?.id || null;
    currentUser = user || null;
    // r126: applyAuthState only receives verified auth results, so this
    // is the confirmation point for window.currentUser (see accessor).
    authConfirmedUserId = currentUser?.id || null;
    // Final-master: a Settings panel opened for account A must never stay
    // visible/editable after a direct switch to account B or sign-out.
    if (window.__jevexaSettingsOwnerId
        && window.__jevexaSettingsOwnerId !== (currentUser?.id || null)) {
        window.__jevexaSettingsOwnerId = null;
        closeAccountOverlay(document.getElementById('jevexaAccountBackdrop'));
    }
    void previousUserId;
    applyDisplayPreferences(currentUser);
    // Multilingual r107: restore the account's saved language on login /
    // new device (previously user_metadata.language was written but never
    // read back, so settings showed Auto and could overwrite it). On
    // sign-out, revert to Auto so the next account never inherits it.
    try {
        if (currentUser) {
            const savedLanguage = window.JEVEXA_I18N?.normalize?.(currentUser.user_metadata?.language);
            if (savedLanguage) {
                const key = `jevexa_${currentUser.id}_chat_settings`;
                const existing = JSON.parse(localStorage.getItem(key) || '{}');
                const remoteAt = Number(currentUser.user_metadata?.personalization_updated_at) || 0;
                // r122: the device-stored preference is also local truth.
                // Stale account metadata Auto must never clobber an
                // explicit non-Auto device choice (live cloud profile:
                // select Roman Urdu -> Done -> reload -> Auto, while the
                // site copy behind the dialog was already Roman Urdu).
                const deviceLang = window.JEVEXA_I18N.normalize(localStorage.getItem('jevexa_language'))
                    || window.JEVEXA_I18N.normalize(localStorage.getItem('jevexa_language_guest'));
                // r126 paired candidates: value and timestamp must stay
                // together. Previously localLang preferred the per-user
                // value while localAt took the max of both timestamps,
                // so a stale per-user "auto" clobbered a fresh explicit
                // device choice, and a stale per-user non-Auto stole the
                // device choice's fresh timestamp and healed metadata
                // to the wrong language. The unconditional remote-Auto
                // clause also blocked a newer explicit Auto from another
                // device from ever clearing. Now: newer explicit wins;
                // non-explicit Auto is no opinion; legacy untimestamped
                // non-Auto still beats Auto (migration safety).
                const choiceAt = window.JEVEXA_I18N.getChoiceUpdatedAt?.() || 0;
                const perUserLang = (existing.language
                    && window.JEVEXA_I18N.normalize(existing.language)) || null;
                const perUserLangAt = Number(existing._languageUpdatedAt)
                    || (perUserLang && perUserLang !== 'auto'
                        ? (Number(existing._personalizationUpdatedAt) || 0) : 0);
                const deviceWins = Boolean(deviceLang && choiceAt > 0
                    && choiceAt >= perUserLangAt);
                const localLang = deviceWins ? deviceLang : (perUserLang || deviceLang);
                const localAt = deviceWins ? choiceAt
                    : (perUserLang ? perUserLangAt : choiceAt);
                const legacyLocalNonAuto = Boolean(localLang && localLang !== 'auto'
                    && localAt === 0 && savedLanguage === 'auto');
                if (localLang && localLang !== savedLanguage
                    && (localAt >= remoteAt || legacyLocalNonAuto)) {
                    if (existing.language !== localLang) {
                        localStorage.setItem(key, JSON.stringify({ ...existing, language: localLang, _personalizationUpdatedAt: Math.max(localAt, Date.now()) }));
                        window.dispatchEvent(new CustomEvent('jevexa-chat-settings-updated'));
                    }
                    if (window.JEVEXA_I18N.getPreference() !== localLang) {
                        void applyJevexaLanguage(localLang);
                    }
                    // Heal stale metadata so the next reload/device agrees.
                    try {
                        const meta = currentUser.user_metadata || {};
                        void supabaseClient?.auth?.updateUser?.({ data: { ...meta, language: localLang,
                            personalization: { ...(meta.personalization || {}), language: localLang },
                            personalization_updated_at: Date.now() } }).then(({ data }) => {
                            if (data?.user && currentUser?.id === data.user.id) currentUser = data.user;
                        }).catch(() => {});
                    } catch (_) {}
                } else {
                if (existing.language !== savedLanguage) {
                    localStorage.setItem(key, JSON.stringify({ ...existing, language: savedLanguage, _languageUpdatedAt: remoteAt || perUserLangAt }));
                    window.dispatchEvent(new CustomEvent('jevexa-chat-settings-updated'));
                }
                // r126: a newer explicit remote choice (incl. Auto)
                // clears the device keys too, stamped at remoteAt, or
                // i18n boot would resurrect the older guest choice.
                if (remoteAt > choiceAt && deviceLang !== savedLanguage) {
                    try {
                        localStorage.setItem('jevexa_language', savedLanguage);
                        localStorage.setItem('jevexa_language_guest', savedLanguage);
                        localStorage.setItem('jevexa_language_updated_at', String(remoteAt));
                    } catch (_) {}
                }
                if (window.JEVEXA_I18N.getPreference() !== savedLanguage) void applyJevexaLanguage(savedLanguage);
                }
            }
        } else if (options.signedOut === true && window.JEVEXA_I18N) {
            // r118: restore the guest's own language choice, not Auto.
            let guestLang = 'auto';
            try { guestLang = window.JEVEXA_I18N.normalize(localStorage.getItem('jevexa_language_guest')) || 'auto'; } catch (_) {}
            if (window.JEVEXA_I18N.getPreference() !== guestLang) void applyJevexaLanguage(guestLang);
        }
    } catch (_) {}
    const revision = ++authStateRevision;
    if (currentUser) {
        try {
            // Minimal persisted profile (audit 10 mitigation): id/email/
            // display name only — never the full auth user object.
            const minimalUser = {
                id: currentUser.id,
                email: currentUser.email || '',
                user_metadata: {
                    full_name: currentUser.user_metadata?.full_name || '',
                    name: currentUser.user_metadata?.name || ''
                }
            };
            localStorage.setItem('jevexa_persisted_session', JSON.stringify({ user: minimalUser, timestamp: Date.now() }));
        } catch (_) {}
    } else {
        clearAllPersistedAuthCaches(options.preserveStoredSession === true);
    }
    syncAuthNavigation(currentUser);
    window.JEVEXA_WELCOME?.syncBell?.(Boolean(currentUser));
    if (currentUser) {
        // r179: pending countdown / allocated-credits banner + bell dot,
        // once per account per page load (checkStatus dedupes).
        void window.JEVEXA_WELCOME?.checkStatus?.();
        void window.JEVEXA_WELCOME?.refreshNotifications?.();
    }

    if (currentUser) renderUserAccount(currentUser);
    else removeUserAccountUI();

    if (currentUser) {
        checkAndOpenPendingService();
    }

    window.setTimeout(() => {
        if (revision === authStateRevision) {
            void updateCreditsHeader(currentUser, revision);
        }
    }, 0);
    try {
        window.dispatchEvent(new CustomEvent('jevexa:auth-changed', { detail: { user: currentUser } }));
    } catch (_) {}
}

// Immediate synchronous UI restoration from persisted session before async getSession()
if (currentUser) {
    applyDisplayPreferences(currentUser);
    syncAuthNavigation(currentUser);
    renderUserAccount(currentUser);
    const cachedCredits = localStorage.getItem('jevexa_persisted_credits');
    if (cachedCredits) {
        const countEl = document.getElementById('creditsCount');
        if (countEl) countEl.textContent = window.JEVEXA_FORMAT_CREDITS(cachedCredits);
        const creditsBadge = document.getElementById('creditsBadge');
        if (creditsBadge) creditsBadge.style.display = 'inline-flex';
        window.JEVEXA_SYNC_WORKSPACE_CREDITS?.();
    }
}

function handleInitialAuthUrlCallbacks() {
    if (initialAuthUrlState.error) {
        const friendly = getFriendlyAuthError(initialAuthUrlState.error, 'reset');
        try {
            window.history.replaceState(null, '', '/');
        } catch (_) {}
        openForgotPasswordView();
        const statusBox = document.getElementById('forgotResetStatus');
        if (statusBox) {
            statusBox.hidden = false;
            statusBox.dataset.state = 'error';
            statusBox.textContent = friendly;
        }
    }
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', handleInitialAuthUrlCallbacks, { once: true });
} else {
    handleInitialAuthUrlCallbacks();
}

if (supabaseClient) {
    const initialCheckRevision = authStateRevision;
    fetchSessionWithTimeoutAndRetry({ timeoutMs: 4000, maxRetries: 2 }).then(async ({ data, error }) => {
        if (authStateRevision !== initialCheckRevision || logoutInFlightPromise) {
            return;
        }
        if (!error && data?.session?.user) {
            window.JEVEXA_LAST_AUTH_FAILURE = null;
            applyAuthState(data.session.user);
            if (resumePolarCheckout()) return;
            if ((initialAuthUrlState.hasRecovery || window.location.pathname === '/reset-password') && authViewMode !== 'recovery') {
                openPasswordRecoveryView();
            }
            return;
        }
        if (!earlyPersistedAuth?.user && !currentUser) return;
        if (!error && !data?.session) {
            // Verified explicitly no active session on this device
            window.JEVEXA_LAST_AUTH_FAILURE = 'expired';
            applyAuthState(null);
            return;
        }
        // Error/timeout (audit 9): never leave stale signed-in UI.
        // One silent refresh decides: success restores, a definitively
        // invalid refresh clears everything, and an unreachable auth
        // service clears the UI while keeping the stored session for
        // an online/visibility retry (auth_unavailable, not expired).
        const refreshed = await window.JEVEXA_REFRESH_SESSION();
        if (refreshed?.access_token || logoutInFlightPromise) return;
        if (window.JEVEXA_LAST_AUTH_FAILURE === 'expired') {
            window.JEVEXA_CLEAR_STALE_AUTH();
        } else if (currentUser) {
            window.JEVEXA_CLEAR_AUTH_UI_UNAVAILABLE();
        }
    }).catch(err => {
        console.warn('Initial session restore notice:', err);
        if (currentUser && !logoutInFlightPromise) {
            window.JEVEXA_LAST_AUTH_FAILURE = classifyAuthFailure(err);
            if (window.JEVEXA_LAST_AUTH_FAILURE === 'expired') {
                window.JEVEXA_CLEAR_STALE_AUTH();
            } else {
                window.JEVEXA_CLEAR_AUTH_UI_UNAVAILABLE();
            }
        }
    });
    supabaseClient.auth.onAuthStateChange((event, session) => {
        if (logoutInFlightPromise && event !== 'SIGNED_OUT') {
            return;
        }
        if (event === 'SIGNED_OUT') {
            clearAllPersistedAuthCaches(false, true);
            if (currentUser) {
                applyAuthState(null, { signedOut: true });
                resetPostLogoutUi();
            }
            return;
        }
        applyAuthState(session?.user || null);
        if (event === 'PASSWORD_RECOVERY') {
            openPasswordRecoveryView();
            return;
        }
        if (session?.user && (event === 'INITIAL_SESSION' || event === 'SIGNED_IN') && resumePolarCheckout()) return;
        if (event === 'SIGNED_IN') {
            if (initialAuthUrlState.hasRecovery && authViewMode !== 'recovery') {
                openPasswordRecoveryView();
                return;
            }
            if (authViewMode !== 'recovery') closeLogin();
            if (window.location.search.includes('code=') || window.location.hash.includes('access_token=')) {
                try {
                    window.history.replaceState(null, '', window.location.pathname === '/login' || window.location.pathname === '/signup' ? '/' : window.location.pathname);
                } catch (_) {}
            }
            if (authViewMode !== 'recovery') {
                checkAndOpenPendingService();
            }
        }
    });
}

window.addEventListener('storage', (event) => {
    if (event.key === 'jevexa_persisted_session' && !event.newValue && currentUser && !logoutInFlightPromise) {
        clearAllPersistedAuthCaches(false, true);
        applyAuthState(null, { signedOut: true });
        resetPostLogoutUi();
    }
});

window.addEventListener('load', () => {
    if (currentUser) syncAuthNavigation(currentUser);
}, { once: true });

setTimeout(() => {
    if (currentUser) syncAuthNavigation(currentUser);
}, 700);

async function updateCreditsHeader(user, revision = authStateRevision) {
    const creditsBadge = document.getElementById('creditsBadge');
    const creditsCount = document.getElementById('creditsCount');
    if (!creditsBadge) return;

    if (!user) {
        creditsBadge.style.display = 'none';
        if (creditsCount) creditsCount.textContent = '—';
        window.JEVEXA_SYNC_WORKSPACE_CREDITS?.();
        return;
    }

    creditsBadge.style.display = 'inline-flex';
    if (!creditsCount) return;

    let cachedBal = null;
    try { cachedBal = localStorage.getItem('jevexa_persisted_credits'); } catch (_) {}
    creditsCount.textContent = (cachedBal && /^\d+(?:\.\d+)?$/.test(cachedBal)) ? window.JEVEXA_FORMAT_CREDITS(cachedBal) : '—';
    window.JEVEXA_SYNC_WORKSPACE_CREDITS?.();
    if (!supabaseClient) return;

    try { authCreditsAbortController?.abort(); } catch (_) {}
    const controller = new AbortController();
    authCreditsAbortController = controller;

    let data = null;
    try {
        let result = await withTimeout(
            readCreditWallet(user.id),
            4500,
            'Credits fetch timed out'
        );
        if (result?.error) throw result.error;
        data = result?.data || null;
    } catch (firstErr) {
        if (controller.signal.aborted || revision !== authStateRevision || currentUser?.id !== user.id) return;
        try {
            const retryRes = await withTimeout(
                supabaseClient
                    .from('user_credits')
                    .select('balance')
                    .eq('user_id', user.id)
                    .maybeSingle(),
                4500,
                'Credits retry timed out'
            );
            if (retryRes?.error) throw retryRes.error;
            data = retryRes?.data || null;
        } catch (error) {
            if (revision !== authStateRevision || currentUser?.id !== user.id) return;
            console.error('Credits fetch error:', error);
            creditsCount.textContent = (cachedBal && /^\d+(?:\.\d+)?$/.test(cachedBal)) ? window.JEVEXA_FORMAT_CREDITS(cachedBal) : '—';
            window.JEVEXA_SYNC_WORKSPACE_CREDITS?.();
            return;
        }
    } finally {
        if (authCreditsAbortController === controller) {
            authCreditsAbortController = null;
        }
    }

    if (controller.signal.aborted || revision !== authStateRevision || currentUser?.id !== user.id) return;

    if (!data) {
        // Attempt idempotent server-side wallet provisioning for brand-new accounts
        const bootstrapped = await ensureAccountWalletProvisioned();
        if (revision !== authStateRevision || currentUser?.id !== user.id) return;
        if (bootstrapped && Number.isFinite(Number(bootstrapped.balance))) {
            data = bootstrapped;
        } else {
            creditsCount.textContent = (cachedBal && /^\d+(?:\.\d+)?$/.test(cachedBal)) ? window.JEVEXA_FORMAT_CREDITS(cachedBal) : '—';
            console.warn('No user_credits row found. Run supabase/jevexa_saas_setup.sql.');
            window.JEVEXA_SYNC_WORKSPACE_CREDITS?.();
            return;
        }
    }

    creditsCount.textContent = window.JEVEXA_FORMAT_CREDITS(data.balance);
        creditsCount.dataset.rawBalance = String(data.balance);
    creditsCount.title = walletBreakdown(data);
    try {
        localStorage.setItem('jevexa_persisted_credits', String(data.balance));
        if (data.plan) {
            const cleanPlan = String(data.plan).toLowerCase().trim();
            window.JEVEXA_PERSIST_PLAN?.(cleanPlan, user.id);
            // Badge + Plan row always read the same current-plan source
            // (live wallet plan), so upgrade/downgrade/cancel shows here.
            const planLabels = { free: 'Free', lite: 'Lite', starter: 'Lite', pro: 'Pro', max: 'Max', business: 'Max', ultra: 'Ultra' };
            const currentPlanLabel = planLabels[cleanPlan] || 'Free';
            const tierBadge = document.getElementById('profileTierBadge');
            if (tierBadge) tierBadge.textContent = `${currentPlanLabel} plan`;
            const planValue = document.getElementById('profilePlanValue');
            if (planValue) planValue.textContent = currentPlanLabel;
        }
    } catch (_) {}
    window.JEVEXA_SYNC_WORKSPACE_CREDITS?.();
}

function initHeroFeatureOrbit() {
    const stage = document.getElementById('heroFeatureOrbit');
    const hoverTarget = document.querySelector('.ai-core-container');
    if (!stage || !hoverTarget) return;

    // Accurate access states: green dot = guest-open, amber = free sign-in.
    const featureGroups = [
        [
            { title: 'Social Media Assistant', state: 'Guest Open' },
            { title: 'Document AI & OCR', state: 'Guest Open' },
            { title: 'Workflow Automation', state: 'Free Sign-In' }
        ],
        [
            { title: 'Mini CRM', state: 'Free Sign-In' },
            { title: 'Email & Outreach AI', state: 'Free Sign-In' },
            { title: 'Business Analytics', state: 'Guest Open' }
        ],
        [
            { title: 'Content Generation', state: 'Guest Open' },
            { title: 'AI Chat', state: 'Guest Open' },
            { title: 'Credit Wallet', state: 'Free Sign-In' }
        ]
    ];
    const cards = Array.from(stage.querySelectorAll('[data-hero-feature-card]'));
    if (cards.length !== featureGroups.length) return;

    const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
    let timerId = null;
    const transitionIds = new Set();
    let hovered = false;
    const featureIndexes = [0, 0, 0];

    const reducedMotionEnabled = () => motionPreference.matches
        || document.documentElement.classList.contains('jevexa-reduce-motion');
    const clearTimers = () => {
        if (timerId !== null) window.clearTimeout(timerId);
        transitionIds.forEach(id => window.clearTimeout(id));
        timerId = null;
        transitionIds.clear();
    };
    const renderFeature = (card, feature, animate = false) => {
        const title = card.querySelector('.hero-orbit-title');
        const state = card.querySelector('.hero-orbit-state');
        if (!title || !state) return;
        const update = () => {
            title.textContent = feature.title;
            state.textContent = feature.state;
            state.classList.toggle('is-signin', feature.state === 'Free Sign-In');
            card.setAttribute('aria-label', `${feature.title}: ${feature.state}`);
            card.classList.remove('is-changing');
        };
        if (!animate) {
            update();
            return;
        }
        card.classList.add('is-changing');
        let transitionId;
        transitionId = window.setTimeout(() => {
            transitionIds.delete(transitionId);
            update();
        }, 160);
        transitionIds.add(transitionId);
    };
    const resetToFirst = (reduced) => {
        clearTimers();
        stage.classList.toggle('is-reduced-motion', reduced);
        featureIndexes.fill(0);
        cards.forEach((card, index) => {
            card.classList.remove('is-changing');
            renderFeature(card, featureGroups[index][0]);
        });
    };
    const schedule = () => {
        if (hovered || reducedMotionEnabled() || document.hidden || timerId !== null) return;
        timerId = window.setTimeout(() => {
            timerId = null;
            cards.forEach((card, index) => {
                featureIndexes[index] = (featureIndexes[index] + 1) % featureGroups[index].length;
                renderFeature(card, featureGroups[index][featureIndexes[index]], true);
            });
            schedule();
        }, 2600);
    };
    const updateMotionPreference = () => {
        const reduced = reducedMotionEnabled();
        resetToFirst(reduced);
        schedule();
    };

    hoverTarget.addEventListener('mouseenter', () => {
        hovered = true;
        if (timerId !== null) window.clearTimeout(timerId);
        timerId = null;
        stage.classList.add('is-paused');
    });
    hoverTarget.addEventListener('mouseleave', () => {
        hovered = false;
        stage.classList.remove('is-paused');
        schedule();
    });
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            if (timerId !== null) window.clearTimeout(timerId);
            timerId = null;
            stage.classList.add('is-paused');
        } else {
            stage.classList.toggle('is-paused', hovered);
            schedule();
        }
    });
    // Orbit pauses offscreen (premium hero): no motion cost below fold.
    if ('IntersectionObserver' in window) {
        let orbitVisible = true;
        const orbitObserver = new IntersectionObserver(entries => {
            orbitVisible = entries.some(entry => entry.isIntersecting);
            stage.classList.toggle('is-paused', hovered || !orbitVisible || document.hidden);
            if (!orbitVisible && timerId !== null) {
                window.clearTimeout(timerId);
                timerId = null;
            } else if (orbitVisible) {
                schedule();
            }
        }, { threshold: 0.05 });
        orbitObserver.observe(hoverTarget);
    }
    window.addEventListener('jevexa-motion-change', updateMotionPreference);
    if (motionPreference.addEventListener) motionPreference.addEventListener('change', updateMotionPreference);
    else motionPreference.addListener?.(updateMotionPreference);

    updateMotionPreference();
}

initHeroFeatureOrbit();

// Lightweight reveal fallback: avoid external unpkg AOS stylesheet/script blocking or hiding Hero LCP
function initializeJevexaAnimations() {
    document.documentElement.classList.add('aos-fallback');
}
window.JEVEXA_INIT_AOS = initializeJevexaAnimations;
initializeJevexaAnimations();

// Navbar scroll

const navbar = document.getElementById('navbar');

const navLinks = document.querySelectorAll('.nav-link');
const scrollSections = Array.from(document.querySelectorAll('section[id]'));
let cachedSectionOffsets = [];
let spyOffsetTimer = null;

function refreshScrollSpyOffsets() {
    const sy = window.scrollY || 0;
    const next = [];
    for (let i = 0; i < scrollSections.length; i++) {
        const section = scrollSections[i];
        if (!section.offsetParent && section.style.display === 'none') continue;
        const rect = section.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) continue;
        next.push({ id: section.getAttribute('id') || '', top: rect.top + sy });
    }
    cachedSectionOffsets = next;
}

function scheduleRefreshScrollSpyOffsets() {
    if (spyOffsetTimer) clearTimeout(spyOffsetTimer);
    spyOffsetTimer = window.setTimeout(refreshScrollSpyOffsets, 120);
}

if (scrollSections.length > 0) {
    if (document.readyState === 'complete') refreshScrollSpyOffsets();
    else window.addEventListener('load', refreshScrollSpyOffsets, { once: true, passive: true });
    window.addEventListener('resize', scheduleRefreshScrollSpyOffsets, { passive: true });
}

let ticking = false;
let lastSpyScrollY = -999;
let lastSpyActiveId = null;
window.addEventListener('scroll', () => {
    if (!ticking) {
        ticking = true;
        requestAnimationFrame(() => {
            const scrollY = window.scrollY;
            if (navbar) {
                navbar.classList.toggle('scrolled', scrollY > 50);
            }
            if (cachedSectionOffsets.length === 0 && scrollSections.length > 0) {
                refreshScrollSpyOffsets();
            }
            if (Math.abs(scrollY - lastSpyScrollY) >= 4) {
                lastSpyScrollY = scrollY;
                let current = '';
                const probe = scrollY + 120;
                for (let i = 0; i < cachedSectionOffsets.length; i++) {
                    if (cachedSectionOffsets[i].top <= probe) {
                        current = cachedSectionOffsets[i].id;
                    }
                }
                if (current !== lastSpyActiveId) {
                    lastSpyActiveId = current;
                    navLinks.forEach(link => {
                        const href = link.getAttribute('href');
                        const active = href === `#${current}` || (['pricing', 'contact'].includes(current) && href === `/${current}`);
                        link.classList.toggle('active', active);
                        if (active) link.setAttribute('aria-current', current === 'home' ? 'page' : 'location');
                        else link.removeAttribute('aria-current');
                    });
                }
            }
            ticking = false;
        });
    }
}, { passive: true });

// Mobile Menu

const mobileToggle = document.getElementById('mobileToggle');

const navLinksEl = document.getElementById('navLinks');

function closeMobileMenu() {
    document.getElementById('navLinks')?.classList.remove('open');
    const toggle = document.getElementById('mobileToggle');
    toggle?.classList.remove('active');
    toggle?.setAttribute('aria-expanded', 'false');
    toggle?.setAttribute('aria-label', 'Open navigation menu');
}

window.JEVEXA_SAFE_INTERACTION.bind(mobileToggle, 'click', (event) => {
    event?.stopPropagation?.();
    closeAccountDropdownMenu(false);
    const isOpen = navLinksEl?.classList.toggle('open') ?? false;
    mobileToggle.classList.toggle('active', isOpen);
    mobileToggle.setAttribute('aria-expanded', String(isOpen));
    if (isOpen) requestAnimationFrame(() => {
        if (navLinksEl.classList.contains('open')) navLinksEl.querySelector('a')?.focus({ preventScroll: true });
    });
    mobileToggle.setAttribute('aria-label', isOpen ? 'Close navigation menu' : 'Open navigation menu');
}, { debounceMs: 0 });

window.JEVEXA_SAFE_INTERACTION.bind(document, 'click', (event) => {
    if (!navLinksEl?.classList.contains('open')) return;
    const clickInsideNav = navLinksEl.contains(event.target);
    const clickToggle = mobileToggle?.contains(event.target);
    if (!clickInsideNav && !clickToggle) {
          closeMobileMenu();
    }
}, {
    getKey: event => event.target instanceof Element ? event.target.closest('#mobileToggle, #navLinks') || event.target : document,
    preventDefaultOnDebounce: false
});

document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && navLinksEl?.classList.contains('open')) {
          closeMobileMenu();
          mobileToggle?.focus();
    }
});

let mobileMenuResizeTimer;
window.addEventListener('resize', () => {
    clearTimeout(mobileMenuResizeTimer);
    mobileMenuResizeTimer = window.setTimeout(() => {
        if (window.innerWidth > 1180) closeMobileMenu();
    }, 150);
}, { passive: true });

function handleAuthNavigation(event) {
    if (currentUser) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
    }
    const action = event.currentTarget.dataset.authAction;
    if (action !== 'login' && action !== 'signup') return;
    event.preventDefault();

    if (navLinksEl?.contains(event.currentTarget)) {
        closeMobileMenu();
        mobileToggle?.focus({ preventScroll: true });
    }
    openAuthModal(action);
}

navLinks.forEach(link => {

    window.JEVEXA_SAFE_INTERACTION.bind(link, 'click', (event) => {

          if (event.currentTarget.dataset.authAction) {
              handleAuthNavigation(event);
              return;
          }

          closeMobileMenu();

    });

});

document.querySelectorAll('.nav-actions [data-auth-action], .hero-ctas [data-auth-action]')
    .forEach(link => window.JEVEXA_SAFE_INTERACTION.bind(link, 'click', handleAuthNavigation));

// Delegated global handler covering Pricing cards, Footer links, and any dynamically rendered auth triggers
window.JEVEXA_SAFE_INTERACTION.bind(document, 'click', event => {
    const trigger = event.target instanceof Element ? event.target.closest('[data-auth-action]') : null;
    if (!trigger) return;
    if (trigger.closest('.nav-actions, .hero-ctas') || trigger.classList.contains('nav-link')) return;
    const action = trigger.dataset.authAction;
    if (action !== 'login' && action !== 'signup') return;
    event.preventDefault();
    if (currentUser) return;
    openAuthModal(action);
}, {
    matches: event => event.target instanceof Element && Boolean(event.target.closest('[data-auth-action]')),
    getKey: event => event.target instanceof Element ? event.target.closest('[data-auth-action]') || document : document
});

window.JEVEXA_SAFE_INTERACTION.bind(document, 'click', event => {
    const target = event.target instanceof Element ? event.target : null;
    const supportButton = target?.closest('#jevexaSupportBtn');
    if (!supportButton) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    openJevexaSupport();
}, {
    matches: event => event.target instanceof Element && Boolean(event.target.closest('#jevexaSupportBtn')),
    getKey: event => event.target instanceof Element ? event.target.closest('#jevexaSupportBtn') || document : document,
    listenerOptions: true
});

// Counter Animation — smooth count-up when each counter becomes visible

function isCounterReducedMotion() {
    return (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
        || document.documentElement.classList.contains('jevexa-reduce-motion');
}

function animateValue(el, target, useComma = false, suffix = '') {
    if (!el || el.dataset.animated === '1') return;
    el.dataset.animated = '1';
    const finalText = (useComma ? (window.JEVEXA_REGIONAL?.formatNumber?.(target) ?? target.toLocaleString()) : target) + suffix;
    // Keep the true final value visible; never flash a wrong number.
    el.textContent = finalText;
}

function animateCounterElement(el) {
    if (!el || !countersReady || el.dataset.animated === '1') return;
    const target = Number(el.getAttribute('data-count'));
    if (!Number.isFinite(target)) return;
    const isTaskCounter = el.classList.contains('count');
    animateValue(
        el,
        target,
        isTaskCounter,
        el.getAttribute('data-suffix') || ''
    );
}

function setupCounterObserver() {
    const counters = document.querySelectorAll('.stat-number, .status-value.count');
    if (!counters.length) return;
    const reduceMotion = isCounterReducedMotion();
    counters.forEach(counter => {
        const target = Number(counter.getAttribute('data-count'));
        const suffix = counter.getAttribute('data-suffix') || '';
        const useComma = counter.classList.contains('count');
        if (Number.isFinite(target)) {
            counter.textContent = (useComma ? (window.JEVEXA_REGIONAL?.formatNumber?.(target) ?? target.toLocaleString()) : target) + suffix;
        }
        if (reduceMotion) {
            counter.dataset.animated = '1';
        } else {
            counter.dataset.animated = '0';
        }
    });
    if (reduceMotion) return;
    if (!('IntersectionObserver' in window)) {
        counters.forEach(animateCounterElement);
        return;
    }
    counterObserver?.disconnect();
    counterObserver = new IntersectionObserver((entries) => {
        entries.forEach(entry => {
            if (entry.isIntersecting && countersReady) {
                animateCounterElement(entry.target);
                counterObserver.unobserve(entry.target);
            }
        });
    }, {
        threshold: 0,
        rootMargin: '0px'
    });
    counters.forEach(counter => {
        const rect = typeof counter.getBoundingClientRect === 'function' ? counter.getBoundingClientRect() : null;
        if (countersReady && rect && rect.top < (window.innerHeight || 900) && rect.bottom > 0) {
            animateCounterElement(counter);
        } else {
            counterObserver.observe(counter);
        }
    });
}

// Pricing Toggle — Batch C single-source: plan prices/credits and the PKR
// estimate rate come from window.JEVEXA_TRUTH (generated at build from
// studio-truth.mjs, loaded before this script). Static HTML values are the
// no-JS/SEO fallback only and are drift-tested against studio-truth; if the
// truth script ever fails, the static values stay untouched (no invented
// numbers, no blanking).
// [r98:annual-pricing:start]
const JEVEXA_TRUTH_PLANS = window.JEVEXA_TRUTH?.plans || {};
const truthPlanFor = (cardKey) => JEVEXA_TRUTH_PLANS[{ starter: 'lite', business: 'max' }[cardKey] || cardKey] || null;
const PRICING_CONFIG = Object.freeze({
    annualDiscountRate: Number.isFinite(window.JEVEXA_TRUTH?.annualDiscountRate) ? window.JEVEXA_TRUTH.annualDiscountRate : 0.2,
    plans: Object.freeze(Object.fromEntries(
        ['starter', 'pro', 'business', 'ultra']
            .map(cardKey => [cardKey, truthPlanFor(cardKey)])
            .filter(([, plan]) => plan && Number.isFinite(plan.monthlyPrice) && Number.isFinite(plan.annualPrice))
            .map(([cardKey, plan]) => [cardKey, Object.freeze({
                monthlyPrice: plan.monthlyPrice,
                annualPrice: plan.annualPrice,
                annualEligible: true,
                monthlyCredits: plan.monthlyCredits,
                name: plan.name
            })])
    ))
});

function annualTotalFor(planKey, plan) {
    if (Number.isFinite(plan?.annualPrice)) return plan.annualPrice;
    const truth = truthPlanFor(String(planKey || '').toLowerCase());
    if (Number.isFinite(truth?.annualPrice)) return truth.annualPrice;
    return Math.round(Number(plan?.monthlyPrice || 0) * 12 * (1 - PRICING_CONFIG.annualDiscountRate));
}
window.JEVEXA_ANNUAL_TOTAL = annualTotalFor;
// [r98:annual-pricing:end]

const packagePriceFormatters = [
    new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }),
    new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
];
const formatPackagePrice = (value, showCents = false) => {
    const num = Number(value);
    if (!Number.isFinite(num)) return '0';
    if (!showCents || num % 1 === 0) {
        return packagePriceFormatters[0].format(num);
    }
    return packagePriceFormatters[1].format(num);
};

// r136: converted prices come only from live rates via currency.js
// (window.JEVEXA_CURRENCY). No static PKR/USD estimate rate anywhere;
// without a live rate the exact USD price stays on screen.

function initializePackagePricing() {
    Object.entries(PRICING_CONFIG.plans).forEach(([planName, plan]) => {
        const card = document.querySelector(`.price-card[data-pricing-plan="${planName}"]`);
        if (!card) return;
        const amount = card?.querySelector('[data-plan-amount]');
        const period = card?.querySelector('[data-plan-period]');
        const original = card?.querySelector('[data-original-monthly]');
        const annualNote = card?.querySelector('[data-annual-price]');
        if (!amount || !period) {
            console.error(`Pricing card markup is incomplete for "${planName}".`);
            return;
        }

        const annualTotal = annualTotalFor(planName, plan);
        const annualEquivalent = Number((annualTotal / 12).toFixed(2));
        amount.dataset.monthly = String(plan.monthlyPrice);
        amount.dataset.yearly = String(plan.annualEligible ? annualTotal : plan.monthlyPrice);
        amount.dataset.annualEligible = String(plan.annualEligible);
        amount.dataset.priceUsdMonthly = String(plan.monthlyPrice);
        amount.dataset.priceUsdAnnual = String(plan.annualEligible ? annualTotal : plan.monthlyPrice);
        amount.textContent = `$${formatPackagePrice(plan.monthlyPrice)}`;
        period.dataset.monthlyLabel = plan.annualEligible ? 'per month' : 'per plan';
        period.dataset.yearlyLabel = plan.annualEligible ? 'per year, billed yearly' : 'per plan';
        const creditsEl = card.querySelector('[data-plan-credits]');
        if (creditsEl && Number.isFinite(plan.monthlyCredits)) {
            creditsEl.textContent = `${window.JEVEXA_REGIONAL?.formatNumber?.(plan.monthlyCredits) ?? plan.monthlyCredits.toLocaleString('en-US')} credits/month, reset monthly (${window.JEVEXA_REGIONAL?.formatNumber?.(plan.monthlyCredits * 12) ?? (plan.monthlyCredits * 12).toLocaleString('en-US')} over a year)`;
        }
        const checkoutLink = card.querySelector('[data-checkout-plan-link]');
        if (checkoutLink && plan.name) {
            checkoutLink.textContent = `Choose ${plan.name} — $${formatPackagePrice(plan.monthlyPrice)}/mo`;
            checkoutLink.setAttribute('aria-label', `Choose ${plan.name} — $${formatPackagePrice(plan.monthlyPrice)}/mo, monthly billing (annual at checkout)`);
            // r138 L2: CTA label converts with the selected currency
            // (currency.js templates); protected labels are skipped there.
            checkoutLink.dataset.priceUsdMonthly = String(plan.monthlyPrice);
            checkoutLink.dataset.priceUsdAnnual = String(plan.annualEligible ? annualTotal : plan.monthlyPrice);
            checkoutLink.dataset.priceTemplateMonthly = `Choose ${plan.name} — {price}/mo`;
            checkoutLink.dataset.priceTemplateAnnual = `Choose ${plan.name} — {price}/yr billed yearly`;
            checkoutLink.dataset.priceAriaTemplateMonthly = `Choose ${plan.name} — {price}/mo, monthly billing`;
            checkoutLink.dataset.priceAriaTemplateAnnual = `Choose ${plan.name} — {price}/yr billed yearly, annual billing`;
        }
        if (!plan.annualEligible) return;
        if (!original || !annualNote) {
            console.error(`Annual pricing markup is incomplete for "${planName}".`);
            return;
        }
        original.textContent = `$${formatPackagePrice(plan.monthlyPrice)} / mo`;
        original.hidden = true;
        annualNote.textContent = `≈ $${formatPackagePrice(annualEquivalent, true)}/mo equivalent billed yearly`;
        annualNote.hidden = true;
        const badge20 = card.querySelector('[data-badge-20-off]');
        if (badge20) badge20.hidden = true;
        const discountTag = card.querySelector('[data-annual-discount]');
        if (discountTag && Number.isFinite(plan.monthlyCredits)) {
            discountTag.textContent = `Save ~${formatPackagePrice(PRICING_CONFIG.annualDiscountRate * 100)}% with annual billing ($${formatPackagePrice(annualTotal, true)}/yr · ${window.JEVEXA_REGIONAL?.formatNumber?.(plan.monthlyCredits) ?? plan.monthlyCredits.toLocaleString('en-US')} credits/month, reset monthly — not granted upfront)`;
        }
    });
    // Boost packs hydrate from the same truth; static fallback unchanged.
    const packs = window.JEVEXA_TRUTH?.packs || {};
    document.querySelectorAll('[data-boost]').forEach(link => {
        const pack = packs[link.dataset.boost];
        if (!pack) return;
        const price = pack.cents / 100;
        link.dataset.priceUsd = String(price);
        link.textContent = `$${formatPackagePrice(price)} · Buy once`;
        link.setAttribute('aria-label', `$${formatPackagePrice(price)} · Buy once — ${pack.name}, one-time`);
        const creditsEl = link.closest('.boost-card')?.querySelector('p strong');
        if (creditsEl) creditsEl.textContent = window.JEVEXA_REGIONAL?.formatNumber?.(pack.credits) ?? pack.credits.toLocaleString('en-US');
    });
}

initializePackagePricing();
// Re-apply converted prices after hydration overwrote labels in USD.
window.JEVEXA_CURRENCY?.refreshPrices?.();

function initializeLockedFeatureInteractions() {
    document.querySelectorAll('.feature-card').forEach(card => {
        if (card.querySelector('.service-chip.soon')) {
            card.style.cursor = 'pointer';
            window.JEVEXA_SAFE_INTERACTION.bind(card, 'click', (event) => {
                if (event.target.closest('a, button')) return;
                const featureName = card.querySelector('h3')?.textContent || 'this feature';
                const number = card.querySelector('.feature-number')?.textContent || '';
                const requiredPlan = ['06', '07'].includes(number) ? 'Pro' : ['08', '09', '10'].includes(number) ? 'Max' : 'Lite';
                openUpgradeModal(requiredPlan, featureName, card);
            });
        }
    });

    document.querySelectorAll('.hero-orbit-card').forEach(card => {
        window.JEVEXA_SAFE_INTERACTION.bind(card, 'click', (event) => {
            if (event.target.closest('a, button')) return;
            const state = card.querySelector('.hero-orbit-state')?.textContent || '';
            const title = card.querySelector('.hero-orbit-title')?.textContent || 'this feature';
            if (/planned|coming soon|locked/i.test(state)) {
                openUpgradeModal('Pro', title, card);
            }
        });
    });
}
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initializeLockedFeatureInteractions, { once: true });
} else {
    initializeLockedFeatureInteractions();
}

const billingToggle = document.getElementById('billingToggle');
const monthlyToggleLabel = document.getElementById('monthlyToggleLabel');
const annualToggleLabel = document.getElementById('annualToggleLabel');
const pricingSwitch = document.querySelector('.pricing-toggle .switch');
const priceAnimationFrames = new WeakMap();

function syncPricingDisplay() {
    if (!billingToggle) return;
    const yearly = Boolean(billingToggle.checked);
    billingToggle.setAttribute('aria-checked', String(yearly));
    monthlyToggleLabel?.classList.toggle('active', !yearly);
    annualToggleLabel?.classList.toggle('active', yearly);

    document.querySelectorAll('.price-card[data-pricing-plan]').forEach(card => {
        const planKey = card.dataset.pricingPlan;
        const plan = PRICING_CONFIG.plans[planKey];
        const original = card.querySelector('[data-original-monthly]');
        const annualNote = card.querySelector('[data-annual-price]');
        const badge20 = card.querySelector('[data-badge-20-off]');
        if (!plan || !original || !annualNote) return;
        const showAnnual = yearly && Boolean(plan.annualEligible);
        original.hidden = !showAnnual;
        annualNote.hidden = !showAnnual;
        if (badge20) badge20.hidden = !showAnnual;
    });

    document.querySelectorAll('[data-checkout-plan-link]').forEach(link => {
        link.href = `/checkout?plan=${encodeURIComponent(link.dataset.checkoutPlanLink)}&cycle=${yearly ? 'annual' : 'monthly'}`;
    });
    document.querySelectorAll('.price-card .period[data-monthly-label][data-yearly-label]').forEach(el => {
        el.textContent = yearly ? el.dataset.yearlyLabel : el.dataset.monthlyLabel;
    });

    if (window.JEVEXA_CURRENCY?.refreshPrices) {
        // Converted headline is rendered from the USD base by currency.js;
        // the numeric count animation would overwrite it with a USD figure.
        window.JEVEXA_CURRENCY.refreshPrices();
        return;
    }
    document.querySelectorAll('.price-card .amount[data-monthly][data-yearly]').forEach(el => {
        const previousFrame = priceAnimationFrames.get(el);
        if (previousFrame !== undefined) cancelAnimationFrame(previousFrame);

        const next = +(yearly ? el.getAttribute('data-yearly') : el.getAttribute('data-monthly'));
        // r139 display=charge: plan amounts are owned by currency.js
        // (exact catalog charge). This fallback runs before currency.js
        // loads; animating bare numbers here races and can overwrite
        // the exact charge with "5". Show USD list truth instead —
        // currency.js replaces it with the declared charge on init.
        if (el.hasAttribute('data-charge-plan')) {
            el.textContent = `$${formatPackagePrice(next)}`;
            return;
        }
        const current = Number.parseFloat(el.textContent.replace(/,/g, '')) || 0;
        const showCents = false; // yearly headline is the exact yearly total

        el.dataset.animated = '0';
        const start = performance.now();
        const duration = 250;

        const update = (now) => {
            const progress = Math.min((now - start) / duration, 1);
            const eased = 1 - Math.pow(1 - progress, 3);
            el.textContent = formatPackagePrice(current + (next - current) * eased, showCents);

            if (progress < 1) {
                priceAnimationFrames.set(el, requestAnimationFrame(update));
            } else {
                el.textContent = formatPackagePrice(next, showCents);
                priceAnimationFrames.delete(el);
            }
        };

        priceAnimationFrames.set(el, requestAnimationFrame(update));
    });
}

function setBillingCycle(yearly) {
    if (!billingToggle) return;
    if (billingToggle.checked !== yearly) {
        billingToggle.checked = yearly;
    }
    syncPricingDisplay();
}

function toggleBillingCycle() {
    if (!billingToggle) return;
    setBillingCycle(!billingToggle.checked);
}

billingToggle?.addEventListener('change', syncPricingDisplay);
billingToggle?.addEventListener('input', syncPricingDisplay);

if (window.JEVEXA_SAFE_INTERACTION) {
    if (pricingSwitch) {
        window.JEVEXA_SAFE_INTERACTION.bind(pricingSwitch, 'click', (event) => {
            if (event.target !== billingToggle) {
                event.preventDefault();
                toggleBillingCycle();
            }
        }, { debounceMs: 0 });
    }

    if (annualToggleLabel) {
        window.JEVEXA_SAFE_INTERACTION.bind(annualToggleLabel, 'click', (event) => {
            event?.preventDefault?.();
            setBillingCycle(true);
        }, { debounceMs: 0 });
    }

    if (monthlyToggleLabel) {
        window.JEVEXA_SAFE_INTERACTION.bind(monthlyToggleLabel, 'click', (event) => {
            event?.preventDefault?.();
            setBillingCycle(false);
        }, { debounceMs: 0 });
    }
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
        initializePackagePricing();
        syncPricingDisplay();
        window.JEVEXA_CURRENCY?.refreshPrices?.();
    }, { once: true });
} else {
    initializePackagePricing();
    syncPricingDisplay();
    window.JEVEXA_CURRENCY?.refreshPrices?.();
}

// FAQ Accordion

document.querySelectorAll('.faq-question').forEach(btn => {

    window.JEVEXA_SAFE_INTERACTION.bind(btn, 'click', () => {

        const item = btn.parentElement;

        const isActive = item.classList.contains('active');

        document.querySelectorAll('.faq-item').forEach(i => {

            i.classList.remove('active');

            i.querySelector('.faq-question')?.setAttribute(

                'aria-expanded',

                'false'

            );

        });

        if (!isActive) {

            item.classList.add('active');

            btn.setAttribute('aria-expanded', 'true');

        }

    });

});

// ==========================================

// Contact Form — Supabase + Resend Email

// ==========================================

window.JEVEXA_SAFE_INTERACTION.bind(document.getElementById('contactForm'), 'submit', async (e) => {

    e.preventDefault();

    const form = e.target;

    const name = form.elements.name?.value.trim() || '';

    const email = form.elements.email?.value.trim() || '';

    const company = form.elements.company?.value.trim() || '';

    const message = form.elements.message?.value.trim() || '';

    if (!name || !email || !message) {

        showToast('⚠ Please fill in all required fields (name, email, and message).');

        return;

    }

    if (window.JEVEXA_CONNECTIVITY && !window.JEVEXA_CONNECTIVITY.isOnline()) {
        showToast('You appear to be offline. Please check your internet connection.');
        return;
    }

    const submitButton = form.querySelector('button[type="submit"]');

    const originalButtonText = submitButton?.innerHTML;

    if (submitButton) {

        submitButton.disabled = true;

        submitButton.innerHTML = 'Sending...';

    }

    const contactController = new AbortController();
    const contactTimeoutId = setTimeout(() => contactController.abort(), 12000);

    try {
        const contactRes = await fetch('/api/contact', {
            method: 'POST',
            signal: contactController.signal,
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                name: name,
                email: email,
                company: company,
                message: message
            })
        });

        const contactData = await contactRes.json().catch(() => ({}));
        if (!contactRes.ok || contactData.success === false) {
            throw new Error(contactData.error || 'Submission failed');
        }

        showToast('✓ ' + (contactData.message || (contactData.replyWindowPromised ? 'Your inquiry has been submitted successfully. We reply within 24 hours (Mon–Sat).' : 'Your inquiry has been saved. For a faster reply, please also email support@jevexaai.com directly.')));
        form.reset();

    } catch (error) {
        console.error('Contact form error:', error);
        if (error?.name === 'AbortError') {
            showToast('Request timed out. Please check your connection and try again.');
        } else {
            showToast(error?.message || '✕ Something went wrong. Please email support@jevexaai.com.');
        }
    } finally {
        clearTimeout(contactTimeoutId);
        if (submitButton) {
            submitButton.disabled = false;
            if (originalButtonText) {
                submitButton.innerHTML = originalButtonText;
            }
        }
    }

});

// Newsletter Subscription Form Handler
const newsletterForm = document.getElementById('newsletterForm');
if (newsletterForm) {
    window.JEVEXA_SAFE_INTERACTION.bind(newsletterForm, 'submit', async (e) => {
        e.preventDefault();
        const emailInput = document.getElementById('newsletterEmail');
        const statusEl = document.getElementById('newsletterStatus');
        const submitBtn = newsletterForm.querySelector('button[type="submit"]');
        const email = emailInput?.value?.trim() || '';
        const setNewsletterStatus = (msg, isError = false) => {
            if (!statusEl) return;
            statusEl.textContent = msg;
            statusEl.hidden = !msg;
            statusEl.className = `newsletter-status ${isError ? 'is-error' : 'is-success'}`;
        };

        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            setNewsletterStatus('Please enter a valid email address.', true);
            showToast('⚠ Please enter a valid email address.');
            emailInput?.focus();
            return;
        }

        if (typeof navigator !== 'undefined' && !navigator.onLine) {
            setNewsletterStatus('You appear to be offline. Please check your internet connection.', true);
            showToast('You appear to be offline. Please check your internet connection.');
            return;
        }

        const origHtml = submitBtn ? submitBtn.innerHTML : '';
        if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.innerHTML = '<i class="fas fa-circle-notch fa-spin"></i>';
        }
        setNewsletterStatus('');

        try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 12000);
            let res;
            try {
                res = await fetch('/api/newsletter', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ email }),
                    signal: controller.signal
                });
            } finally {
                clearTimeout(timer);
            }
            const data = await res.json().catch(() => ({}));
            if (res.ok && data.success === true) {
                const okMsg = data.message || 'Thank you for subscribing to Jevexa updates!';
                setNewsletterStatus(okMsg, false);
                showToast('✓ ' + okMsg);
                newsletterForm.reset();
            } else {
                const errMsg = data.error || 'Newsletter subscription is unavailable right now. Please try again later.';
                setNewsletterStatus(errMsg, true);
                showToast(errMsg);
            }
        } catch {
            const netMsg = 'Could not connect to newsletter service. Please try again.';
            setNewsletterStatus(netMsg, true);
            showToast(netMsg);
        } finally {
            if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.innerHTML = origHtml;
            }
        }
    });
}

// External & routed footer actions (zero dead href="#" links remain)

let toastTimer = null;
function showToast(message, options = {}) {
    // Helpful Confirmations OFF suppresses optional success confirmations
    // only; errors, security and informational messages always show.
    if (options && options.confirmation === true && window.JEVEXA_CONFIRMATIONS_ON
        && !window.JEVEXA_CONFIRMATIONS_ON()) return;
    const toast = document.getElementById('toast');
    if (!toast) return;
    if (toast.parentElement !== document.body) document.body.appendChild(toast);
    const msg = String(message || '').trim() || 'Done';
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    toast.setAttribute('aria-atomic', 'true');
    toast.textContent = msg;
    toast.classList.remove('show');
    void toast.offsetWidth;
    toast.classList.add('show');
    if (toastTimer !== null) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
        toast.classList.remove('show');
        toastTimer = null;
    }, 2800);
}
window.showToast = showToast;
window.JEVEXA_COPY_TO_CLIPBOARD = async function copyTextWithToast(text, options = {}) {
    const value = text == null ? '' : String(text);
    if (!value) {
        if (!options.silent) showToast(options.emptyMessage || 'Nothing to copy.');
        return false;
    }
    let copied = false;
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        try {
            await navigator.clipboard.writeText(value);
            copied = true;
        } catch (_) {}
    }
    if (!copied && typeof document !== 'undefined' && document.body) {
        const activeBefore = document.activeElement;
        const ta = document.createElement('textarea');
        ta.value = value;
        ta.setAttribute('readonly', '');
        ta.setAttribute('aria-hidden', 'true');
        ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px;width:1px;height:1px;opacity:0;pointer-events:none;font-size:16px;';
        document.body.appendChild(ta);
        try {
            ta.focus({ preventScroll: true });
            ta.select();
            ta.setSelectionRange(0, value.length);
            copied = Boolean(document.execCommand('copy'));
        } catch (_) {
            copied = false;
        } finally {
            ta.remove();
            try { activeBefore?.focus?.({ preventScroll: true }); } catch (_) {}
        }
    }
    if (!copied) {
        if (!options.silent) {
            showToast(options.errorMessage || 'Copy failed. Please select text manually.');
        }
        return false;
    }
    const button = options.button;
    if (button && button instanceof Element) {
        const originalHtml = (button.dataset.origHtml || button.innerHTML).replace(/<span class="px-ripple"[^>]*><\/span>/g, '');
        button.dataset.origHtml = originalHtml;
        if (options.copiedHtml) {
            button.innerHTML = options.copiedHtml;
        }
        button.classList.add('copied', 'is-copied');
        if (button._copyTimer) clearTimeout(button._copyTimer);
        button._copyTimer = setTimeout(() => {
            if (options.copiedHtml) {
                button.innerHTML = originalHtml;
            }
            button.classList.remove('copied', 'is-copied');
            button._copyTimer = null;
        }, 2000);
    }
    if (!options.silent) {
        showToast(options.toastMessage || 'Copied to clipboard');
    }
    return true;
};
window.JEVEXA_SHOW_UPGRADE_MODAL = openUpgradeModal;

/* ===== Premium AI Chatbot ===== */

const chatbotToggle = document.getElementById('chatbotToggle');

const chatbotWindow = document.getElementById('chatbotWindow');

const chatbotClose = document.getElementById('chatbotClose');
const chatSignInButton = document.getElementById('chatSignInButton');

function setChatbotToggleHidden(hidden) {
    if (!chatbotToggle) return;
    chatbotToggle.classList.toggle('hidden', hidden);
    chatbotToggle.setAttribute('aria-hidden', String(hidden));
    chatbotToggle.tabIndex = hidden ? -1 : 0;
}

function closeChatbot() {
    window.abortChatRequest?.();
    window.JEVEXA_STOP_CHAT_MEDIA?.();
    window.removeChatTyping?.();
    window.JEVEXA_CLOSE_SELECTORS?.();
    window.JEVEXA_CLOSE_PLUS_MENU?.();
    window.closeChatCustomizationModal?.();
    window.closeChatMenu?.();
    window.closeChatConfirmModal?.();
    window.JEVEXA_RESET_TURNSTILE?.({ remove: false });
    document.querySelectorAll('.chat-history-dropdown-menu').forEach(el => el.remove());
    clearLastWorkspaceState();
    if (chatbotWindow) {
        chatbotWindow.classList.remove('open', 'chat-history-open');
        chatbotWindow.setAttribute('aria-hidden', 'true');
        chatbotWindow.hidden = true;
    }
    setChatbotToggleHidden(false);
    chatbotToggle?.setAttribute('aria-expanded', 'false');
    chatbotToggle?.setAttribute('aria-label', 'Open Jevexa AI');
    document.body.classList.remove('chat-modal-open');
    chatbotToggle?.focus({ preventScroll: true });
}

window.JEVEXA_SAFE_INTERACTION.bind(chatbotToggle, 'click', () => {
    const isOpen = chatbotWindow?.classList.toggle('open') || false;
    if (chatbotWindow) {
        if (isOpen) {
            chatbotWindow.removeAttribute('hidden');
            chatbotWindow.hidden = false;
        } else {
            chatbotWindow.classList.remove('chat-history-open');
            chatbotWindow.hidden = true;
            window.JEVEXA_CLOSE_SELECTORS?.();
            window.JEVEXA_CLOSE_PLUS_MENU?.();
            document.querySelectorAll('.chat-history-dropdown-menu').forEach(el => el.remove());
        }
        chatbotWindow.setAttribute('aria-hidden', String(!isOpen));
    }
    setChatbotToggleHidden(isOpen);
    chatbotToggle.setAttribute('aria-expanded', String(isOpen));
    chatbotToggle.setAttribute('aria-label', isOpen ? 'Close Jevexa AI' : 'Open Jevexa AI');
    document.body.classList.toggle('chat-modal-open', isOpen);

    const badge = chatbotToggle.querySelector(
        '.ct-badge, .toggle-badge'
    );
    if (badge) badge.style.display = 'none';
    clearLastWorkspaceState();
    if (isOpen) {
        // M2: lazy chat assets — gate contents until styled (no-op if ready).
        gateChatWindowUntilStyled();
        window.JEVEXA_RESUME_CHAT?.();
        window.JEVEXA_UPDATE_VIEWPORT?.();
        if (window.JEVEXA_CHAT_ASSETS_READY() && window.matchMedia('(pointer:fine)').matches) document.getElementById('chatInput')?.focus({ preventScroll: true });
    } else {
        chatbotToggle.focus({ preventScroll: true });
    }
});

document.addEventListener('keydown', event => {
    if (!chatbotWindow?.classList.contains('open')) return;
    if (event.key !== 'Tab') return;
    const focusRoot = chatbotWindow.querySelector('#chatConfirmModal.open:not([hidden])') || chatbotWindow.querySelector('#chatCustomizationModal.open:not([hidden])') || chatbotWindow;
    const focusable = Array.from(focusRoot.querySelectorAll(
        'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], summary'
    )).filter(element => element.tabIndex >= 0 && element.getClientRects().length && getComputedStyle(element).visibility === 'visible');
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
    }
});

window.JEVEXA_SAFE_INTERACTION.bind(chatSignInButton, 'click', () => openLogin());

// ===== Lightweight Particles (optimized) =====

const canvas = document.getElementById('particles-canvas');
const particleMotionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');

if (

    canvas &&

    window.innerWidth >= 768

) {

    const ctx = canvas.getContext('2d');

    let particles = [];

    let w, h;

    const COUNT = 24;

    function resize() {

        w = canvas.width = window.innerWidth;

        h = canvas.height = window.innerHeight;

    }

    resize();

    let resizeTimer;

    window.addEventListener('resize', () => {

        clearTimeout(resizeTimer);

        resizeTimer = setTimeout(resize, 150);

    }, { passive: true });

    class Particle {

        constructor() {

            this.reset();

        }

        reset() {

            this.x = Math.random() * w;

            this.y = Math.random() * h;

            this.size = Math.random() * 1.8 + 0.4;

            this.speedX = (Math.random() - 0.5) * 0.3;

            this.speedY = (Math.random() - 0.5) * 0.3;

            this.opacity = Math.random() * 0.4 + 0.1;

            const colors = [

                '139,92,246',

                '34,211,238',

                '232,121,249'

            ];

            this.color =

                colors[Math.floor(Math.random() * colors.length)];

        }

        update() {

            this.x += this.speedX;

            this.y += this.speedY;

            if (

                this.x < 0 ||

                this.x > w ||

                this.y < 0 ||

                this.y > h

            ) {

                this.reset();

            }

        }

        draw() {

            ctx.beginPath();

            ctx.arc(

                this.x,

                this.y,

                this.size,

                0,

                Math.PI * 2

            );

            ctx.fillStyle =

                `rgba(${this.color},${this.opacity})`;

            ctx.fill();

        }

    }

    for (let i = 0; i < COUNT; i++) {

        particles.push(new Particle());

    }

    function connect() {

        for (let i = 0; i < particles.length; i++) {

            for (

                let j = i + 1;

                j < Math.min(i + 8, particles.length);

                j++

            ) {

                const dx =

                    particles[i].x - particles[j].x;

                const dy =

                    particles[i].y - particles[j].y;

                const dist =

                    dx * dx + dy * dy;

                if (dist < 10000) {

                    ctx.beginPath();

                    ctx.strokeStyle =

                        `rgba(139,92,246,${0.06 * (1 - dist / 10000)})`;

                    ctx.lineWidth = 0.4;

                    ctx.moveTo(

                        particles[i].x,

                        particles[i].y

                    );

                    ctx.lineTo(

                        particles[j].x,

                        particles[j].y

                    );

                    ctx.stroke();

                }

            }

        }

    }

    let last = 0;
    let animationFrame = 0;

    function shouldAnimate() {
        return !document.hidden
            && !document.documentElement.classList.contains('is-scrolling')
            && !particleMotionPreference.matches
            && !document.documentElement.classList.contains('jevexa-reduce-motion')
            && window.innerWidth >= 768;
    }

    function animate(t) {

        animationFrame = 0;
        if (!shouldAnimate()) return;

        if (t - last > 32) {

            last = t;

            ctx.clearRect(

                0,

                0,

                w,

                h

            );

            particles.forEach(p => {

                p.update();

                p.draw();

            });

            connect();

        }

        animationFrame = requestAnimationFrame(animate);

    }

    function updateParticleLoop() {
        if (shouldAnimate()) {
            if (!animationFrame) animationFrame = requestAnimationFrame(animate);
        } else if (animationFrame) {
            cancelAnimationFrame(animationFrame);
            animationFrame = 0;
        }
    }

    document.addEventListener('visibilitychange', updateParticleLoop);
    particleMotionPreference.addEventListener?.('change', updateParticleLoop);
    window.addEventListener('jevexa-motion-change', updateParticleLoop);
    window.addEventListener('resize', updateParticleLoop, { passive: true });
    let particleScrollTimer;
    window.addEventListener('scroll', () => {
        clearTimeout(particleScrollTimer);
        particleScrollTimer = setTimeout(updateParticleLoop, 180);
    }, { passive: true });
    const startParticles = () => updateParticleLoop();
    if (typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(startParticles, { timeout: 600 });
    } else {
        window.setTimeout(startParticles, 250);
    }

}

// ===== JEVEXA PRICING PLANS =====
const JEVEXA_PLANS = {
    starter: { name: 'Lite' },
    pro: { name: 'Pro' },
    business: { name: 'Max' },
    ultra: { name: 'Ultra' }
};
// ============================================================
// JEVEXA CONSOLIDATED SETTINGS + PRICING CONTROLLER
// Core account controls are real; billing checkout and AI providers
// must be configured server-side before checkout/AI execution.
// ============================================================
(function () {
    const toast = message => {
        if (typeof showToast === 'function') showToast(message);
        else console.info('[JEVEXA]', message);
    };
    const paymentsPaused = window.JEVEXA_SUPABASE_CONFIG?.paymentsPaused !== false;
    const cardCheckoutAvailable = !paymentsPaused && window.JEVEXA_SUPABASE_CONFIG?.cardCheckoutAvailable === true;
    const checkoutNotice = document.getElementById('pricingCheckoutNotice');
    if (checkoutNotice) {
        checkoutNotice.textContent = paymentsPaused
            ? 'Checkout unavailable. Create a free account with 100 welcome credits now.'
            : (cardCheckoutAvailable
                ? 'Secure checkout: you will be redirected to Polar, our Merchant of Record, to pay — your receipt may show Polar. Subscriptions renew until canceled. Credits reset monthly, including on annual plans (not granted upfront).'
                : 'Checkout unavailable. You can still sign up for free.');
    }
    const planCreditMap = Object.fromEntries(Object.values(window.JEVEXA_TRUTH?.plans || {}).map(p => [p.dbKey, p.monthlyCredits.toLocaleString('en-US')]));
    document.querySelectorAll('[data-plan]').forEach(button => {
        const plan = JEVEXA_PLANS[button.dataset.plan];
        if (!plan) return;
        if (!cardCheckoutAvailable) {
            button.classList.add('btn-paused-disabled', 'is-checkout-unavailable');
            button.setAttribute('aria-disabled', 'true');
            button.setAttribute('tabindex', '-1');
            // r138 fix (audit L2): homepage CTAs carry price templates;
            // protect this label so currency refreshPrices() can never
            // rewrite it back to a "Choose … — {price}" label.
            button.dataset.protectedLabel = 'true';
            button.setAttribute('aria-label', 'Checkout unavailable');
            button.textContent = 'Checkout unavailable';
            return;
        }
        delete button.dataset.protectedLabel;
        button.removeAttribute('aria-disabled');
        button.removeAttribute('tabindex');
        button.classList.remove('is-paused-plan', 'btn-paused-disabled');
        button.style.opacity = '';
        button.style.cursor = '';
        button.textContent = `Upgrade to ${plan.name}`;
    });
    // r107: homepage CTAs must reflect the signed-in plan (a Lite user must
    // not see "Get Started Free" / "Choose Lite" as if unsubscribed).
    function applyHomepagePlanCtas() {
        try {
            const canon = { starter: 'lite', business: 'max' };
            const cached = window.JEVEXA_CACHED_PLAN_FOR?.(currentUser?.id) || null;
            const current = cached ? (canon[cached] || cached) : null;
            const signedIn = Boolean(currentUser);
            document.querySelectorAll('[data-home-free-cta]').forEach(el => {
                if (signedIn && current && current !== 'free') {
                    el.textContent = 'Included in your plan';
                    el.setAttribute('aria-disabled', 'true');
                    el.dataset.protectedLabel = 'true';
                    el.dataset.currentPlanCta = 'included';
                } else if (signedIn && current === 'free') {
                    el.textContent = 'Current plan';
                    el.setAttribute('aria-disabled', 'true');
                    el.dataset.protectedLabel = 'true';
                    el.dataset.currentPlanCta = 'current';
                } else {
                    el.textContent = 'Get Started Free';
                    el.removeAttribute('aria-disabled');
                    delete el.dataset.protectedLabel;
                    delete el.dataset.currentPlanCta;
                }
            });
            document.querySelectorAll('[data-plan]').forEach(button => {
                const cardPlan = canon[button.dataset.plan] || button.dataset.plan;
                const plan = JEVEXA_PLANS[button.dataset.plan];
                if (!plan || !cardCheckoutAvailable) return;
                // r138 fix (audit L2): mirror pricing.html — protected
                // labels (current / portal-switch) set
                // dataset.protectedLabel so the currency refresh that
                // runs after jevexa-plan-resolved (and on every
                // currency/cycle change) never rewrites them, or their
                // aria-label, back to a "Choose … — {price}" label
                // while href='#' / aria-disabled remain. Unprotected
                // CTAs clear it so their price label still converts.
                if (signedIn && current && current !== 'free' && cardPlan === current) {
                    button.textContent = 'Current plan';
                    button.setAttribute('aria-disabled', 'true');
                    button.setAttribute('href', '#');
                    button.dataset.protectedLabel = 'true';
                    button.setAttribute('aria-label', 'This is your current plan. Manage or change it in the billing portal.');
                    button.dataset.currentPlanCta = 'current';
                } else if (signedIn && current && current !== 'free') {
                    button.textContent = `Switch to ${plan.name} in billing portal`;
                    button.dataset.protectedLabel = 'true';
                    button.removeAttribute('aria-disabled');
                    // r117: click opens the portal (or safe upgrade
                    // checkout when no Polar account exists) — the
                    // hover href must not promise /checkout directly.
                    button.setAttribute('href', '#');
                    button.setAttribute('aria-label', `Switch to ${plan.name} in billing portal`);
                    button.dataset.currentPlanCta = 'switch';
                } else {
                    button.textContent = `Upgrade to ${plan.name}`;
                    delete button.dataset.protectedLabel;
                    button.removeAttribute('aria-disabled');
                    // Drop any stale protected aria-label; the currency
                    // refresh re-renders the price aria-label from its
                    // template for this now-unprotected CTA.
                    button.removeAttribute('aria-label');
                    button.setAttribute('href', `/checkout?plan=${encodeURIComponent(cardPlan)}&cycle=monthly`);
                    delete button.dataset.currentPlanCta;
                }
            });
        } catch (_) {}
    }
    window.JEVEXA_APPLY_HOMEPAGE_PLAN_CTAS = applyHomepagePlanCtas;
    window.addEventListener('jevexa-plan-resolved', applyHomepagePlanCtas);
    setTimeout(applyHomepagePlanCtas, 0);

    function openActivationModal(planKey, cycle = 'monthly') {
        // Polar checkout is the only purchase path; there is no manual
        // activation form or endpoint.
        const norm = planKey === 'starter' ? 'lite' : (planKey === 'business' ? 'max' : planKey);
        try {
            sessionStorage.setItem('jevexa_checkout_plan', norm);
            sessionStorage.setItem('jevexa_checkout_cycle', cycle === 'yearly' ? 'annual' : 'monthly');
        } catch (_) {}
        window.location.assign(`/checkout?plan=${encodeURIComponent(norm)}&cycle=${cycle === 'yearly' ? 'annual' : 'monthly'}`);
    }

    const safeTheme = theme => ['dark', 'light', 'system'].includes(theme) ? theme : 'dark';

    function applyThemeChoice(theme, button) {
        theme = safeTheme(theme);
        applyJevexaTheme(theme);
        document.querySelectorAll('#settingsPanel [data-theme-choice]').forEach(item => {
            const active = item.dataset.themeChoice === theme;
            item.classList.toggle('active', active);
            item.setAttribute('aria-pressed', String(active));
        });
        if (currentUser) {
            try { localStorage.setItem(`jevexa_${currentUser.id}_theme`, theme); } catch (_) {}
            const state = window.JEVEXA_APPLY_DISPLAY_PREFS?.(currentUser);
            if (state) window.JEVEXA_SYNC_CHAT_APPEARANCE?.(currentUser, state);
        }
        if (typeof showToast === 'function') {
            showToast(`${theme.charAt(0).toUpperCase() + theme.slice(1)} theme applied.`, { confirmation: true });
        }
    }

    window.JEVEXA_SAFE_INTERACTION.bind(document, 'click', async event => {
        const themeButton = event.target.closest('#settingsPanel [data-theme-choice]');
        if (themeButton) {
            event.preventDefault();
            applyThemeChoice(themeButton.dataset.themeChoice, themeButton);
            return;
        }

        const freeCta = event.target.closest('[data-home-free-cta]');
        if (freeCta && freeCta.dataset.currentPlanCta) {
            event.preventDefault();
            toast(freeCta.dataset.currentPlanCta === 'current'
                ? 'Free is your current plan.'
                : 'Free is already included in your current plan.');
            return;
        }
        const planButton = event.target.closest('[data-plan]');
        if (planButton) {
            event.preventDefault();
            event.stopImmediatePropagation();
            if (planButton.dataset.currentPlanCta === 'current') {
                toast('This is your current plan.');
                return;
            }
            if (planButton.dataset.currentPlanCta === 'switch') {
                const normalizedPlan = planButton.dataset.plan === 'starter' ? 'lite' : (planButton.dataset.plan === 'business' ? 'max' : planButton.dataset.plan);
                const cycle = document.getElementById('billingToggle')?.checked ? 'annual' : 'monthly';
                const cachedPlan = window.JEVEXA_CACHED_PLAN_FOR?.(currentUser?.id) || null;
                const currentHomepagePlan = cachedPlan === 'starter' ? 'lite' : (cachedPlan === 'business' ? 'max' : cachedPlan);
                if (typeof openPolarBillingPortal === 'function') await openPolarBillingPortal({ fallbackPlan: normalizedPlan, cycle, currentPlan: currentHomepagePlan });
                else toast('Open Settings → Billing & Credits to switch plans in the billing portal.');
                return;
            }
            const plan = JEVEXA_PLANS?.[planButton.dataset.plan];
            const cycle = document.getElementById('billingToggle')?.checked ? 'yearly' : 'monthly';
            const normalizedPlan = planButton.dataset.plan === 'starter' ? 'lite' : (planButton.dataset.plan === 'business' ? 'max' : planButton.dataset.plan);
            try {
                sessionStorage.setItem('jevexa_checkout_plan', normalizedPlan);
                sessionStorage.setItem('jevexa_checkout_cycle', cycle === 'yearly' ? 'annual' : 'monthly');
            } catch (_) {}
            if (!plan) { toast('This plan is not available.'); return; }
            if (cardCheckoutAvailable && window.JEVEXA_SUPABASE_CONFIG?.paymentProviders?.polar) {
                location.assign('/checkout?plan=' + normalizedPlan + '&cycle=' + (cycle === 'yearly' ? 'annual' : 'monthly'));
                return;
            }
            if (paymentsPaused) {
                toast('Checkout unavailable. Free accounts remain active.');
                return;
            }
            if (!cardCheckoutAvailable) {
                toast('Checkout unavailable. You can still sign up for free.');
                return;
            }
            // r138 fix (audit Low): never create a checkout session
            // directly from here. This branch was only reachable in a
            // non-live config (card checkout on, Polar flag missing)
            // and it bypassed the charge declaration, the USD
            // acknowledgement and the Polar-host check that
            // /checkout enforces before any session exists. Route
            // through /checkout instead — it shows the exact declared
            // charge (or honest unavailable state) and only then
            // creates a session. USD checkout is unchanged: the live
            // Polar branch above already goes to /checkout.
            openActivationModal(planButton.dataset.plan, cycle);
            return;
        }
    }, {
        matches: event => event.target instanceof Element
            && Boolean(event.target.closest('#settingsPanel [data-theme-choice], [data-plan], [data-home-free-cta]')),
        getKey: event => event.target instanceof Element
            ? event.target.closest('#settingsPanel [data-theme-choice], [data-plan], [data-home-free-cta]') || document
            : document,
        listenerOptions: true
    });

    document.addEventListener('change', event => {
        const toggle = event.target;
        if (toggle.id === 'settingsReduceMotion') {
            document.documentElement.classList.toggle('jevexa-reduce-motion', toggle.checked);
            window.dispatchEvent(new Event('jevexa-motion-change'));
        }
        if (toggle.id === 'settingsCompact') {
            document.documentElement.classList.toggle('jevexa-compact', toggle.checked);
        }
    });

    // Apply persisted interface preferences when a user session is available.
    function applyUserPreferences(user) {
        if (typeof applyDisplayPreferences === 'function') applyDisplayPreferences(user || null);
        window.dispatchEvent(new Event('jevexa-motion-change'));
    }

    const priorRender = window.renderUserAccount;
    if (typeof priorRender === 'function') {
        // Existing global function is retained; the auth state handler below reapplies preferences.
        window.renderUserAccount = priorRender;
    }
    if (supabaseClient) {
        supabaseClient.auth.onAuthStateChange((_event, session) => applyUserPreferences(session?.user || null));
    }
    setTimeout(() => applyUserPreferences(currentUser), 0);

    window.JEVEXA_SETTINGS = {
        open: () => currentUser ? openSettingsView(currentUser) : openLogin(),
        refreshCredits: async () => {
            if (!currentUser || !supabaseClient) return null;
            const { data, error } = await readCreditWallet(currentUser.id);
            if (error) {
                console.error('Credits refresh error:', error);
                const count = document.getElementById('creditsCount');
                if (count) count.textContent = '—';
                const status = document.getElementById('settingsCreditStatus');
                if (status) status.textContent = 'Could not refresh credits. Please try again.';
                toast('Could not refresh credits.');
                return null;
            }
            if (data) {
                const count = document.getElementById('creditsCount');
                if (count) { count.textContent = window.JEVEXA_FORMAT_CREDITS(data.balance); count.dataset.rawBalance = String(data.balance); }
                const balance = document.getElementById('settingsBalance');
                const allowance = document.getElementById('settingsAllowance');
                const status = document.getElementById('settingsCreditStatus');
                if (balance) balance.textContent = window.JEVEXA_FORMAT_CREDITS(data.balance);
                if (allowance) allowance.textContent = data.monthly_allowance == null ? '—' : window.JEVEXA_FORMAT_CREDITS(data.monthly_allowance);
                if (status) status.textContent = walletBreakdown(data);
                window.JEVEXA_SYNC_WORKSPACE_CREDITS?.();
            } else {
                const balance = document.getElementById('settingsBalance');
                const status = document.getElementById('settingsCreditStatus');
                if (balance) balance.textContent = 'Not set up';
                if (status) status.textContent = 'No credit account exists for this user yet.';
            }
            return data;
        }
    };

    // Overlay deep links (/app /dashboard /account /profile /settings).
    // r110 root cause: the worker serves this shell at those URLs, but
    // the only handler lived in nav-auth.js, which index.html never
    // loads — so signed-in /settings showed the homepage. The shell
    // owns currentUser/openSettingsView, so it opens the overlay here.
    // nav-auth.js keeps a shell-safe fallback behind the same flag.
    (function handleOverlayDeepLink() {
        if (window.__JEVEXA_DEEP_LINK_HANDLED) return;
        const views = { '/app': 'home', '/dashboard': 'home', '/account': 'profile', '/profile': 'profile', '/settings': 'settings' };
        const path = (window.location.pathname || '/').toLowerCase().replace(/\/+$/, '') || '/';
        const RETURN_KEY = 'jevexa_return_to';
        const RETURN_AT_KEY = 'jevexa_return_to_at';
        const safeReturn = raw => {
            if (typeof raw !== 'string') return null;
            let target = raw.trim();
            try { target = decodeURIComponent(target); } catch (_) { return null; }
            target = target.split(/[?#]/)[0].toLowerCase().replace(/\/+$/, '') || '/';
            return Object.prototype.hasOwnProperty.call(views, target) ? target : null;
        };
        const remember = target => {
            try {
                sessionStorage.setItem(RETURN_KEY, target);
                sessionStorage.setItem(RETURN_AT_KEY, String(Date.now()));
            } catch (_) {}
        };
        const storedReturn = () => {
            try { return safeReturn(sessionStorage.getItem(RETURN_KEY)); } catch (_) { return null; }
        };
        const clearReturn = () => {
            try { sessionStorage.removeItem(RETURN_KEY); sessionStorage.removeItem(RETURN_AT_KEY); } catch (_) {}
        };
        const hasSessionHint = () => {
            try {
                const persisted = JSON.parse(localStorage.getItem('jevexa_persisted_session') || 'null');
                if (persisted?.user?.id) return true;
                for (let i = 0; i < localStorage.length; i++) {
                    const key = localStorage.key(i);
                    if (key && key.startsWith('sb-') && key.endsWith('-auth-token')
                        && localStorage.getItem(key)) return true;
                }
            } catch (_) {}
            return false;
        };
        const openView = view => {
            if (!currentUser) return false;
            clearReturn();
            if (typeof closeLogin === 'function') closeLogin();
            if (view === 'settings') openSettingsView(currentUser);
            else if (view === 'profile') openProfileView(currentUser);
            return true;
        };
        const watchForSignIn = () => {
            const onAuth = event => {
                if (!event?.detail?.user) return;
                const target = storedReturn();
                if (!target) return;
                window.removeEventListener('jevexa:auth-changed', onAuth);
                clearReturn();
                if (path !== target) window.location.assign(target);
                else openView(views[target]);
            };
            window.addEventListener('jevexa:auth-changed', onAuth);
        };

        if (path === '/login' || path === '/signup') {
            const next = safeReturn(new URLSearchParams(window.location.search).get('next'));
            if (next) remember(next);
            try {
                const notice = sessionStorage.getItem('jevexa_login_notice');
                if (notice) {
                    sessionStorage.removeItem('jevexa_login_notice');
                    const err = document.getElementById('loginError');
                    if (err) { err.textContent = notice; err.style.display = 'block'; }
                    if (typeof showToast === 'function') showToast(notice);
                }
            } catch (_) {}
            if (storedReturn()) {
                window.__JEVEXA_DEEP_LINK_HANDLED = true;
                if (currentUser) {
                    const target = storedReturn();
                    clearReturn();
                    window.location.assign(target);
                } else {
                    watchForSignIn();
                }
            }
            return;
        }

        const view = views[path];
        if (!view) {
            // Post-login landing on an ordinary page: honour a fresh
            // return target only (never a stale abandoned one).
            const target = storedReturn();
            let fresh = false;
            try { fresh = Date.now() - (Number(sessionStorage.getItem(RETURN_AT_KEY)) || 0) < 30 * 60 * 1000; } catch (_) {}
            if (target && fresh && currentUser) {
                window.__JEVEXA_DEEP_LINK_HANDLED = true;
                clearReturn();
                window.location.assign(target);
            }
            return;
        }
        window.__JEVEXA_DEEP_LINK_HANDLED = true;
        if (view !== 'home' && openView(view)) return;
        if (!hasSessionHint()) {
            // A-02: a guest deep link to an account route must not silently
            // render the marketing homepage. Redirect to sign-in with the
            // destination preserved (?next= + sessionStorage return target);
            // after sign-in the target opens automatically (watchForSignIn
            // on /login). The notice explains why they landed on sign-in.
            remember(path);
            const label = view === 'settings'
                ? 'Sign in to open Settings. Guest chat preferences stay available in the AI Chatbot.'
                : view === 'profile'
                    ? 'Sign in to open your profile.'
                    : 'Sign in to open your JEVEXA workspace.';
            try { sessionStorage.setItem('jevexa_login_notice', label); } catch (_) {}
            window.location.replace('/login?next=' + encodeURIComponent(path));
            return;
        }
        if (view === 'home') return;
        // Session hint exists but currentUser is still restoring (slow
        // mobile): wait for auth instead of bouncing to login/homepage.
        let settled = false;
        const deadline = Date.now() + 12000;
        const poll = window.setInterval(() => {
            if (settled) return;
            if (openView(view)) { settled = true; window.clearInterval(poll); return; }
            if (Date.now() > deadline) {
                settled = true;
                window.clearInterval(poll);
                remember(path);
                window.location.assign('/login?next=' + encodeURIComponent(path));
            }
        }, 250);
        window.addEventListener('jevexa:auth-changed', () => {
            if (!settled && openView(view)) { settled = true; window.clearInterval(poll); }
        });
    })();
})();

/* Profile + Settings only: clean, compact, calm neutral + premium
   accent layer (r101 standard settings, owner 2026-12-28: "zyada premium, thoda rang
   aur shine"). Blue-to-violet gradient ONLY on small accents (avatar
   ring, plan badge, primary button, selected nav, bolt), soft shine
   and ambient glow; no big gradient blocks, no glass, no
   cards-in-cards. Rest of the site is untouched. */
(function () {
    if (document.getElementById('jevexaSettingsStyle')) return;
    const style = document.createElement('style');
    style.id = 'jevexaSettingsStyle';
    style.textContent = `
      /* ---------- Profile ---------- */
      .jvp-card{width:min(440px,100%);max-height:calc(100dvh - 40px);overflow-y:auto;box-sizing:border-box;background:radial-gradient(440px 210px at 12% -12%,rgba(99,102,241,.2),transparent 62%),radial-gradient(380px 190px at 105% -4%,rgba(56,189,248,.13),transparent 58%),#212121;border:1px solid rgba(148,163,255,.2);border-radius:18px;padding:20px 22px 22px;color:#ECECEC;font-size:14px;box-shadow:0 24px 64px rgba(0,0,0,.55),0 18px 52px -20px rgba(99,102,241,.45),inset 0 1px 0 rgba(255,255,255,.09)}
      .jvp-eyebrow{margin:0 0 3px;font-size:11px;font-weight:650;letter-spacing:.1em;text-transform:uppercase;background:linear-gradient(90deg,#7DD3FC,#A5B4FC);-webkit-background-clip:text;background-clip:text;color:transparent}
      .jvp-head{display:flex;align-items:center;justify-content:space-between;gap:16px}
      .jvp-head h3{margin:0;font-size:17px;font-weight:650;letter-spacing:-.01em}
      .jvp-close{width:42px;height:42px;min-width:42px;min-height:42px;display:inline-flex;align-items:center;justify-content:center;border:0;border-radius:8px;background:transparent;color:#A3A3A3;font-size:20px;line-height:1;cursor:pointer}
      .jvp-close:hover{background:rgba(99,102,241,.16);color:#ECECEC}
      .jvp-identity{display:flex;align-items:center;gap:14px;margin:16px 0 2px;min-width:0}
      .jvp-avatar{position:relative;width:56px;height:56px;flex:0 0 auto;border-radius:50%;overflow:hidden;display:grid;place-items:center;border:2px solid transparent;background:linear-gradient(150deg,#26304A,#2B2440) padding-box,linear-gradient(135deg,#38BDF8,#6366F1 55%,#8B5CF6) border-box;color:#DBEAFE;font-size:20px;font-weight:650;box-shadow:0 8px 24px -6px rgba(99,102,241,.55),inset 0 1px 0 rgba(255,255,255,.18)}
      .jvp-avatar img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
      .jvp-identity-text{min-width:0}
      .jvp-name{margin:0;font-size:16px;font-weight:650;overflow-wrap:anywhere}
      .jvp-email{margin:2px 0 0;font-size:13px;color:#A3A3A3;overflow-wrap:anywhere}
      .jvp-badge,.jvp-plan-badge,.settings-plan-badge{display:inline-flex;align-items:center;padding:2px 10px;border-radius:999px;border:1px solid rgba(129,140,248,.5);background:linear-gradient(90deg,rgba(56,189,248,.2),rgba(139,92,246,.22));color:#C7D2FE;font-size:12px;font-weight:650;box-shadow:inset 0 1px 0 rgba(255,255,255,.14),0 4px 14px -6px rgba(99,102,241,.6)}
      .jvp-badge{margin-top:7px}
      .jvp-rows{margin:12px 0 0;border-top:1px solid rgba(255,255,255,.08)}
      .jvp-row{display:flex;align-items:center;justify-content:space-between;gap:20px;padding:12px 0;border-bottom:1px solid rgba(255,255,255,.08)}
      .jvp-row dt{color:#A3A3A3;font-size:13px;flex:0 0 auto}
      .jvp-row dd{margin:0;font-size:13.5px;font-weight:550;text-align:right;overflow-wrap:anywhere;min-width:0}
      .jvp-credits{display:inline-flex;align-items:center;gap:6px;font-size:15px;font-weight:650;font-variant-numeric:tabular-nums}
      .jvp-bolt{width:14px;height:14px;flex:0 0 auto;fill:#38BDF8;filter:drop-shadow(0 0 5px rgba(56,189,248,.65))}
      .jvp-actions{display:flex;align-items:center;gap:10px;margin-top:20px;flex-wrap:wrap}
      .jvp-primary,.jvp-secondary{height:38px;padding:0 16px;border-radius:11px;font:inherit;font-size:13.5px;font-weight:650;cursor:pointer;transition:transform .18s ease,box-shadow .18s ease,background .18s ease,border-color .18s ease}
      .jvp-primary{flex:1 1 auto;border:0;color:#FFFFFF;background:linear-gradient(115deg,rgba(255,255,255,.28),rgba(255,255,255,0) 42%),linear-gradient(95deg,#0EA5E9,#6366F1 55%,#8B5CF6);box-shadow:0 10px 26px -10px rgba(99,102,241,.85),inset 0 1px 0 rgba(255,255,255,.35)}
      .jvp-primary:hover{transform:translateY(-1px);box-shadow:0 14px 32px -10px rgba(99,102,241,.95),inset 0 1px 0 rgba(255,255,255,.4);filter:brightness(1.06)}
      .jvp-secondary{border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.03);color:#ECECEC}
      .jvp-secondary:hover{background:rgba(99,102,241,.13);border-color:rgba(129,140,248,.5);transform:translateY(-1px)}
      .jvp-signout{height:36px;padding:0 10px;border:0;background:transparent;color:#F87171;font:inherit;font-size:13.5px;font-weight:550;cursor:pointer;border-radius:10px}
      .jvp-signout:hover{background:rgba(248,113,113,.1)}
      .jvp-card :is(button,a):focus-visible,#settingsPanel.flagship-settings :is(button,a,input,select,textarea):focus-visible{outline:2px solid rgba(56,189,248,.85);outline-offset:2px}

      /* ---------- Settings ---------- */
      #settingsPanel.flagship-settings{position:relative;width:100%;height:100dvh;max-height:100dvh;border:0;border-radius:0;box-sizing:border-box;display:flex;overflow:hidden;border:1px solid rgba(148,163,255,.18);border-radius:18px;background:radial-gradient(560px 260px at 100% -12%,rgba(99,102,241,.13),transparent 60%),radial-gradient(420px 220px at -6% 110%,rgba(56,189,248,.07),transparent 60%),#212121;color:#ECECEC;box-shadow:0 24px 64px rgba(0,0,0,.52),0 18px 52px -22px rgba(99,102,241,.4),inset 0 1px 0 rgba(255,255,255,.08);font-size:14px}
      #settingsPanel.flagship-settings>aside{width:264px;flex:0 0 auto;padding:18px 12px 14px;border-right:1px solid rgba(255,255,255,.08);background:linear-gradient(180deg,#191B26,#16171F);display:flex;flex-direction:column;overflow-y:auto;box-sizing:border-box}
      #settingsPanel.flagship-settings .settings-brand{padding:2px 10px 14px}
      #settingsPanel.flagship-settings .settings-brand strong{font-size:15px;font-weight:650;letter-spacing:-.01em}
      #settingsPanel.flagship-settings .settings-brand strong::after{content:"";display:block;width:26px;height:3px;margin-top:7px;border-radius:999px;background:linear-gradient(90deg,#38BDF8,#8B5CF6)}
      #settingsPanel.flagship-settings #settingsNav{display:grid;gap:2px}
      #settingsPanel.flagship-settings .jevexa-settings-nav{display:flex;align-items:center;gap:10px;width:100%;height:36px;min-height:36px;padding:0 10px;box-sizing:border-box;text-align:left;border:0;border-radius:9px;background:transparent;color:#D4D4D4;font:inherit;font-size:13.5px;font-weight:500;cursor:pointer;transition:background .16s ease,color .16s ease,transform .16s ease,box-shadow .16s ease}
      #settingsPanel.flagship-settings .jevexa-settings-nav:hover{background:rgba(99,102,241,.1);color:#ECECEC;transform:translateX(2px)}
      #settingsPanel.flagship-settings .jevexa-settings-nav.active{background:linear-gradient(90deg,rgba(56,189,248,.15),rgba(139,92,246,.16));color:#FFFFFF;box-shadow:inset 0 0 0 1px rgba(129,140,248,.35),inset 0 1px 0 rgba(255,255,255,.08)}
      #settingsPanel.flagship-settings .settings-nav-icon{display:inline-flex;flex:0 0 auto;color:#A3A3A3;transition:color .16s ease,filter .16s ease}
      #settingsPanel.flagship-settings .jevexa-settings-nav.active .settings-nav-icon{color:#A5B4FC;filter:drop-shadow(0 0 5px rgba(129,140,248,.55))}
      #settingsPanel.flagship-settings .settings-nav-icon svg{width:18px;height:18px;display:block}
      #settingsPanel.flagship-settings .settings-nav-label{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      #settingsPanel.flagship-settings .settings-nav-footer{margin-top:auto;display:flex;align-items:center;gap:10px;padding:12px 10px 2px;border-top:1px solid rgba(255,255,255,.08);min-width:0}
      #settingsPanel.flagship-settings .settings-nav-avatar{width:32px;height:32px;flex:0 0 auto;border-radius:50%;display:grid;place-items:center;border:1.5px solid transparent;background:linear-gradient(150deg,#26304A,#2B2440) padding-box,linear-gradient(135deg,#38BDF8,#8B5CF6) border-box;color:#DBEAFE;font-size:13px;font-weight:650;box-shadow:0 5px 16px -5px rgba(99,102,241,.55)}
      #settingsPanel.flagship-settings .settings-nav-user{display:grid;gap:1px;min-width:0}
      #settingsPanel.flagship-settings .settings-nav-user strong{font-size:13px;font-weight:600;color:#ECECEC;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      #settingsPanel.flagship-settings .settings-nav-user small{font-size:12px;color:#A3A3A3}
      #settingsPanel.flagship-settings>main{flex:1;min-width:0;overflow-y:auto;padding:0 32px 40px;scrollbar-width:thin;box-sizing:border-box}
      #settingsPanel.flagship-settings .settings-topbar,#settingsPanel.flagship-settings #settingsContent{max-width:860px;margin-inline:auto;width:100%}
      #settingsPanel.flagship-settings .settings-topbar{position:sticky;top:0;z-index:3;display:flex;align-items:center;justify-content:space-between;gap:16px;padding:18px 0 14px;background:linear-gradient(180deg,#23232E,#212121);border-bottom:1px solid rgba(255,255,255,.08)}
      #settingsPanel.flagship-settings .settings-topbar h2{margin:0;font-size:16px;font-weight:650;letter-spacing:-.01em}
      #settingsPanel.flagship-settings .settings-close{width:42px;height:42px;min-width:42px;min-height:42px;display:inline-flex;align-items:center;justify-content:center;border:0;border-radius:8px;background:transparent;color:#A3A3A3;font-size:20px;line-height:1;cursor:pointer}
      #settingsPanel.flagship-settings .settings-close:hover{background:rgba(99,102,241,.16);color:#ECECEC}
      #settingsPanel.flagship-settings .settings-section{padding:18px 0 20px;background:transparent;border:0;box-shadow:none;margin:0;border-radius:0}
      #settingsPanel.flagship-settings .settings-section+.settings-section{border-top:1px solid rgba(255,255,255,.08)}
      #settingsPanel.flagship-settings .settings-card-heading h3{margin:0;font-size:14px;font-weight:650;display:flex;align-items:center;gap:9px}
      #settingsPanel.flagship-settings .settings-card-heading h3::before{content:"";width:3px;height:15px;flex:0 0 auto;border-radius:999px;background:linear-gradient(180deg,#38BDF8,#8B5CF6);box-shadow:0 0 8px rgba(99,102,241,.5)}
      #settingsPanel.flagship-settings .settings-card-heading p{margin:4px 0 14px;font-size:12.5px;line-height:1.55;color:#A3A3A3}
      #settingsPanel.flagship-settings .settings-muted{font-size:12.5px;line-height:1.55;color:#A3A3A3;margin:12px 0 0}
      #settingsPanel.flagship-settings .settings-form{display:grid;gap:14px}
      #settingsPanel.flagship-settings .settings-form label{display:grid;grid-template-columns:190px minmax(0,1fr);align-items:center;column-gap:20px;font-size:13px;font-weight:550;color:#ECECEC}
      #settingsPanel.flagship-settings .settings-form label:has(textarea){align-items:start}
      #settingsPanel.flagship-settings .settings-form label:has(textarea) textarea{margin-top:1px}
      #settingsPanel.flagship-settings input:not([type=checkbox]),#settingsPanel.flagship-settings select,#settingsPanel.flagship-settings textarea{width:100%;box-sizing:border-box;height:38px;min-height:38px;padding:0 12px;border:1px solid rgba(255,255,255,.1);border-radius:10px;background:#2A2A2A!important;color:#ECECEC;font:inherit;font-size:14px;font-weight:400;outline:none}
      #settingsPanel.flagship-settings textarea{height:auto;min-height:76px;padding:10px 12px;resize:vertical;line-height:1.5}
      #settingsPanel.flagship-settings select option{background-color:#262626;color:#ECECEC}
      #settingsPanel.flagship-settings input:focus,#settingsPanel.flagship-settings select:focus,#settingsPanel.flagship-settings textarea:focus{border-color:rgba(129,140,248,.85);box-shadow:0 0 0 3px rgba(99,102,241,.22),0 0 18px -4px rgba(99,102,241,.35)}
      #settingsPanel.flagship-settings input:disabled{opacity:.6}
      #settingsPanel.flagship-settings .settings-form>button{justify-self:end}
      #settingsPanel.flagship-settings .settings-action-btn,#settingsPanel.flagship-settings .settings-secondary-btn{display:inline-flex;align-items:center;justify-content:center;height:36px;min-height:36px;padding:0 16px;border-radius:11px;font:inherit;font-size:13.5px;font-weight:650;cursor:pointer;text-decoration:none;transition:transform .18s ease,box-shadow .18s ease,background .18s ease,border-color .18s ease,filter .18s ease}
      #settingsPanel.flagship-settings .settings-action-btn{border:0;color:#FFFFFF;background:linear-gradient(115deg,rgba(255,255,255,.28),rgba(255,255,255,0) 42%),linear-gradient(95deg,#0EA5E9,#6366F1 55%,#8B5CF6);box-shadow:0 10px 26px -10px rgba(99,102,241,.85),inset 0 1px 0 rgba(255,255,255,.35)}
      #settingsPanel.flagship-settings .settings-action-btn:hover{transform:translateY(-1px);filter:brightness(1.06);box-shadow:0 14px 32px -10px rgba(99,102,241,.95),inset 0 1px 0 rgba(255,255,255,.4)}
      #settingsPanel.flagship-settings .settings-secondary-btn{border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.03);color:#ECECEC;box-shadow:none}
      #settingsPanel.flagship-settings .settings-secondary-btn:hover{background:rgba(99,102,241,.13);border-color:rgba(129,140,248,.5);transform:translateY(-1px)}
      #settingsPanel.flagship-settings .settings-action-btn:disabled{opacity:.6;cursor:wait}
      #settingsPanel.flagship-settings .settings-inline-actions{display:flex;gap:10px;flex-wrap:wrap;margin-top:14px}
      #settingsPanel.flagship-settings .settings-info-row,#settingsPanel.flagship-settings .settings-transaction{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:11px 0;border-bottom:1px solid rgba(255,255,255,.08);font-size:13.5px;color:#A3A3A3}
      #settingsPanel.flagship-settings .settings-info-row:last-of-type,#settingsPanel.flagship-settings .settings-transaction:last-child{border-bottom:0}
      #settingsPanel.flagship-settings .settings-info-row strong,#settingsPanel.flagship-settings .settings-transaction strong,#settingsPanel.flagship-settings .settings-transaction b{color:#ECECEC;font-weight:550;text-align:right;overflow-wrap:anywhere}
      #settingsPanel.flagship-settings .settings-transaction>span{display:grid;gap:2px}
      #settingsPanel.flagship-settings .settings-transaction small{color:#A3A3A3}
      #settingsPanel.flagship-settings .settings-toggle-row{display:flex;align-items:center;justify-content:space-between;gap:20px;padding:12px 0;border-bottom:1px solid rgba(255,255,255,.08);cursor:pointer}
      #settingsPanel.flagship-settings .settings-toggle-row:last-of-type{border-bottom:0}
      #settingsPanel.flagship-settings .settings-toggle-row>span{display:grid;gap:2px}
      #settingsPanel.flagship-settings .settings-toggle-row strong{font-size:13.5px;font-weight:550}
      #settingsPanel.flagship-settings .settings-toggle-row small{font-size:12.5px;color:#A3A3A3}
      #settingsPanel.flagship-settings .settings-toggle-row input[type=checkbox]{appearance:none;-webkit-appearance:none;width:38px;height:22px;flex:0 0 auto;margin:0;border-radius:999px;background:#3A3A3A;position:relative;cursor:pointer;transition:background .18s ease}
      #settingsPanel.flagship-settings .settings-toggle-row input[type=checkbox]::after{content:"";position:absolute;top:3px;left:3px;width:16px;height:16px;border-radius:50%;background:#ECECEC;transition:transform .18s ease}
      #settingsPanel.flagship-settings .settings-toggle-row input[type=checkbox]:checked{background:linear-gradient(90deg,#0EA5E9,#8B5CF6);box-shadow:0 4px 14px -4px rgba(99,102,241,.7)}
      #settingsPanel.flagship-settings .settings-toggle-row input[type=checkbox]:checked::after{transform:translateX(16px)}
      #settingsPanel.flagship-settings .settings-choice-grid{display:flex;gap:3px;padding:3px;border-radius:11px;background:#2A2A2A;max-width:420px}
      #settingsPanel.flagship-settings .settings-choice{flex:1;height:32px;min-height:32px;padding:0 12px;border:0;border-radius:8px;background:transparent;color:#A3A3A3;font:inherit;font-size:13px;font-weight:550;cursor:pointer}
      #settingsPanel.flagship-settings .settings-choice:hover{color:#ECECEC;transform:none}
      #settingsPanel.flagship-settings .settings-choice.active{background:linear-gradient(90deg,rgba(56,189,248,.2),rgba(139,92,246,.22));color:#FFFFFF;box-shadow:inset 0 0 0 1px rgba(129,140,248,.4)}
      #settingsPanel.flagship-settings .jv-wallet-card{background:transparent;border:0;box-shadow:none;color:#ECECEC}
      #settingsPanel.flagship-settings .jv-wallet-card p,#settingsPanel.flagship-settings .jv-wallet-card small{color:#A3A3A3}
      #settingsPanel.flagship-settings .jv-wallet-card p strong{font-size:13.5px;color:#ECECEC}
      #settingsPanel.flagship-settings .settings-stats{display:grid;grid-template-columns:1fr 1fr;gap:24px}
      #settingsPanel.flagship-settings .settings-stats>div{display:grid;gap:4px;padding:0;background:transparent;border:0;border-radius:0}
      #settingsPanel.flagship-settings .settings-stats small{font-size:12.5px;color:#A3A3A3}
      #settingsPanel.flagship-settings .settings-stats strong{display:inline-flex;align-items:center;gap:7px;font-size:22px;font-weight:650;letter-spacing:-.01em;color:#ECECEC;-webkit-text-fill-color:#ECECEC;background:none;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
      html.jevexa-reduce-motion *,html.jevexa-reduce-motion *::before,html.jevexa-reduce-motion *::after{animation-duration:.01ms!important;animation-iteration-count:1!important;scroll-behavior:auto!important;transition-duration:.01ms!important}
      @media (prefers-reduced-motion:reduce){.jvp-card *,#settingsPanel.flagship-settings *{transition:none!important;animation:none!important}}

      /* Light theme: same clean layout, light surfaces */
      html[data-jevexa-theme="light"] .jvp-card,html[data-jevexa-theme="light"] #settingsPanel.flagship-settings{background:radial-gradient(440px 210px at 12% -12%,rgba(99,102,241,.1),transparent 62%),radial-gradient(380px 190px at 105% -4%,rgba(56,189,248,.09),transparent 58%),#FFFFFF;color:#171717;border-color:rgba(99,102,241,.22);box-shadow:0 24px 56px rgba(15,23,42,.16),0 16px 44px -20px rgba(99,102,241,.35)}
      html[data-jevexa-theme="light"] #settingsPanel.flagship-settings>aside{background:linear-gradient(180deg,#F5F6FB,#EFF1F8);border-right-color:rgba(0,0,0,.08)}
      html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .settings-topbar{background:linear-gradient(180deg,#FBFBFE,#FFFFFF);border-bottom-color:rgba(0,0,0,.08)}
            html[data-jevexa-theme="light"] .jvp-email,html[data-jevexa-theme="light"] .jvp-row dt,html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .settings-card-heading p,html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .settings-muted,html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .settings-info-row,html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .settings-stats small{color:#666666}
      html[data-jevexa-theme="light"] .jvp-badge,html[data-jevexa-theme="light"] .jvp-plan-badge,html[data-jevexa-theme="light"] .settings-plan-badge{background:linear-gradient(90deg,rgba(14,165,233,.13),rgba(139,92,246,.14));border-color:rgba(99,102,241,.4);color:#4338CA}
      html[data-jevexa-theme="light"] .jvp-avatar,html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .settings-nav-avatar{background:linear-gradient(150deg,#E0F2FE,#EDE9FE) padding-box,linear-gradient(135deg,#38BDF8,#8B5CF6) border-box;color:#3730A3}
      html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .settings-nav-user strong{color:#171717}
      html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .settings-nav-footer{border-top-color:rgba(0,0,0,.08)}
      html[data-jevexa-theme="light"] .jvp-rows,html[data-jevexa-theme="light"] .jvp-row,html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .settings-section+.settings-section,html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .settings-info-row,html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .settings-toggle-row{border-color:rgba(0,0,0,.08)}
            html[data-jevexa-theme="light"] .jvp-secondary,html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .settings-secondary-btn{border-color:rgba(0,0,0,.16);background:rgba(255,255,255,.6);color:#171717}
      html[data-jevexa-theme="light"] .jvp-secondary:hover,html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .settings-secondary-btn:hover,html[data-jevexa-theme="light"] .jvp-close:hover,html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .settings-close:hover{background:rgba(99,102,241,.1);border-color:rgba(99,102,241,.4)}
      html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .jevexa-settings-nav{color:#333333}
      html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .jevexa-settings-nav:hover{background:rgba(99,102,241,.09);color:#171717}
      html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .jevexa-settings-nav.active{background:linear-gradient(90deg,rgba(14,165,233,.14),rgba(139,92,246,.15));color:#171717;box-shadow:inset 0 0 0 1px rgba(99,102,241,.35)}
      html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .jevexa-settings-nav.active .settings-nav-icon{color:#4F46E5}
      html[data-jevexa-theme="light"] #settingsPanel.flagship-settings input:not([type=checkbox]),html[data-jevexa-theme="light"] #settingsPanel.flagship-settings select,html[data-jevexa-theme="light"] #settingsPanel.flagship-settings textarea{background:#FFFFFF;border-color:rgba(0,0,0,.16);color:#171717}
      html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .settings-form label,html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .settings-info-row strong,html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .settings-stats strong{color:#171717;-webkit-text-fill-color:#171717}
      html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .settings-choice-grid{background:#F0F0F0}
      html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .settings-choice.active{background:linear-gradient(90deg,rgba(14,165,233,.16),rgba(139,92,246,.17));color:#171717;box-shadow:inset 0 0 0 1px rgba(99,102,241,.35)}


      #settingsPanel.flagship-settings .settings-card{border:0!important;background:transparent!important;box-shadow:none!important;border-radius:0;margin:0}
      #settingsPanel.flagship-settings .settings-nav-icon{width:auto;height:auto;border:0;background:transparent;border-radius:0;box-shadow:none}
      #settingsPanel.flagship-settings .jevexa-settings-nav{min-height:36px}
      /* Full-screen settings shell + body scroll lock */
      #jevexaAccountBackdrop[data-mode="settings"]{padding:0!important;background:#171717;backdrop-filter:none}
      body.jevexa-overlay-open{overflow:hidden}
      /* Avatar DP image everywhere */
      .jevexa-account-avatar{position:relative;overflow:hidden}
      .jevexa-account-avatar img,#settingsPanel.flagship-settings .settings-nav-avatar img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;border-radius:50%}
      #settingsPanel.flagship-settings .settings-nav-avatar{position:relative;overflow:hidden}
      .jvp-bio{margin:5px 0 0;font-size:13px;line-height:1.5;color:#C9C9C9;overflow-wrap:anywhere}
      /* Profile editor (DP + standard edits) */
      .jvp-card-edit{width:min(520px,100%)}
      .jvp-edit-form{display:grid;gap:14px;margin-top:16px}
      .jvp-edit-form label{display:grid;gap:7px;font-size:13px;font-weight:550;color:#ECECEC}
      .jvp-edit-form input:not([type=file]),.jvp-edit-form select,.jvp-edit-form textarea{width:100%;box-sizing:border-box;height:40px;padding:0 12px;border:1px solid rgba(255,255,255,.12);border-radius:10px;background:#2A2A2A!important;color:#ECECEC;font:inherit;font-size:14px;font-weight:400;outline:none}
      .jvp-edit-form textarea{height:auto;min-height:70px;padding:10px 12px;resize:vertical;line-height:1.5}
      .jvp-edit-form select option{background-color:#262626;color:#ECECEC}
      .jvp-edit-form input:focus,.jvp-edit-form select:focus,.jvp-edit-form textarea:focus{border-color:rgba(129,140,248,.85);box-shadow:0 0 0 3px rgba(99,102,241,.22)}
      .jvp-edit-form input:disabled{opacity:.6}
      #settingsPanel.flagship-settings .jvp-edit-form label{grid-template-columns:190px minmax(0,1fr);align-items:center;column-gap:20px}
      #settingsPanel.flagship-settings .jvp-edit-form label:has(textarea){align-items:start}
      /* r135: field hint (username) belongs under the input, not in the 190px label column where it wrapped into a narrow tower. */
      #settingsPanel.flagship-settings .jvp-edit-form label>small{grid-column:2;margin-top:-2px}
      .jvp-dp-row{display:flex;align-items:center;gap:18px;flex-wrap:wrap}
      .jvp-avatar-lg{width:84px;height:84px;font-size:28px}
      .jvp-dp-actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap;flex:1;min-width:200px}
      .jvp-dp-hint{flex-basis:100%;margin:2px 0 0;font-size:12.5px;line-height:1.55;color:#A3A3A3}
      .jvp-edit-error{margin:0;padding:10px 12px;border-radius:10px;border:1px solid rgba(248,113,113,.4);background:rgba(248,113,113,.1);color:#FCA5A5;font-size:13px;line-height:1.5}
      .jvp-edit-form .jvp-actions{margin-top:4px}
      .jvp-primary:disabled{opacity:.6;cursor:wait}
      html[data-jevexa-theme="light"] .jvp-edit-form label{color:#171717}
      html[data-jevexa-theme="light"] .jvp-edit-form input:not([type=file]),html[data-jevexa-theme="light"] .jvp-edit-form select,html[data-jevexa-theme="light"] .jvp-edit-form textarea{background:#FFFFFF;border-color:rgba(0,0,0,.16);color:#171717}
      html[data-jevexa-theme="light"] .jvp-bio{color:#444444}
      /* Compact layout: real visible effect (was a class with no CSS) */
      html.jevexa-compact #settingsPanel.flagship-settings .settings-section{padding:12px 0 14px}
      html.jevexa-compact #settingsPanel.flagship-settings .settings-info-row,html.jevexa-compact #settingsPanel.flagship-settings .settings-toggle-row{padding:8px 0}
      html.jevexa-compact section{padding-top:56px;padding-bottom:56px}
      html.jevexa-compact .tool-launcher-card,html.jevexa-compact .price-card{padding:18px}
      @media (max-width:700px){
        #settingsPanel.flagship-settings .jvp-edit-form label{grid-template-columns:1fr;row-gap:7px}
        #settingsPanel.flagship-settings .jvp-edit-form label>small{grid-column:1}
        .jvp-edit-form input:not([type=file]),.jvp-edit-form select{height:44px;font-size:16px}
        .jvp-edit-form textarea{font-size:16px}
        .jvp-avatar-lg{width:72px;height:72px}
      }

      /* Mobile: profile sheet + settings nav as top scroll row */
      @media (max-width:700px){
        .jvp-card{width:100%;max-height:calc(100dvh - 24px);padding:18px 18px 20px;border-radius:16px}
        #settingsPanel.flagship-settings{width:100%!important;height:100dvh!important;max-height:100dvh!important;flex-direction:column;border-radius:0;border:0}
        #settingsPanel.flagship-settings>aside{width:100%;padding:14px 14px 10px;border-right:0;border-bottom:1px solid rgba(255,255,255,.08);overflow:visible}
        html[data-jevexa-theme="light"] #settingsPanel.flagship-settings>aside{border-bottom-color:rgba(0,0,0,.08)}
        #settingsPanel.flagship-settings .settings-brand{padding:0 4px 10px}
        #settingsPanel.flagship-settings #settingsNav{display:flex;overflow-x:auto;overflow-y:hidden;padding-bottom:2px;scrollbar-width:none}
        #settingsPanel.flagship-settings #settingsNav::-webkit-scrollbar{display:none}
        #settingsPanel.flagship-settings .jevexa-settings-nav{width:auto;min-width:0;flex:0 0 auto;height:36px;padding:0 12px}
        #settingsPanel.flagship-settings .settings-nav-footer{display:none}
        #settingsPanel.flagship-settings>main{padding:0 18px calc(24px + env(safe-area-inset-bottom))}
        #settingsPanel.flagship-settings .settings-topbar{padding:14px 0 12px}
        #settingsPanel.flagship-settings .settings-form label{grid-template-columns:1fr;row-gap:7px}
        #settingsPanel.flagship-settings input:not([type=checkbox]),#settingsPanel.flagship-settings select{height:42px;min-height:42px;font-size:16px}
        #settingsPanel.flagship-settings textarea{font-size:16px}
        #settingsPanel.flagship-settings .settings-form>button{justify-self:stretch}
        #settingsPanel.flagship-settings .settings-stats{grid-template-columns:1fr 1fr;gap:16px}
        .jvp-actions .jvp-primary{flex:1 1 100%}
      }

      /* ---------- Standard settings + professional DP (r101) ---------- */
      .jvp-dp-wrap{position:relative;flex:0 0 auto}
      .jvp-dp-button{position:relative;display:block;padding:0;border:0;background:transparent;cursor:pointer;border-radius:50%;font:inherit}
      .jvp-dp-button .jvp-avatar-lg{display:grid}
      .jvp-dp-overlay{position:absolute;inset:0;border-radius:50%;display:grid;place-items:center;background:rgba(10,10,16,.55);color:#fff;font-size:13px;font-weight:650;opacity:0;transition:opacity .16s ease;pointer-events:none}
      .jvp-dp-button:hover .jvp-dp-overlay,.jvp-dp-button:focus-visible .jvp-dp-overlay{opacity:1}
      .jvp-dp-button.is-dragover .jvp-avatar-lg{box-shadow:0 0 0 3px rgba(56,189,248,.8),0 8px 24px -6px rgba(99,102,241,.6)}
      .jvp-dp-camera{position:absolute;right:-2px;bottom:-2px;width:28px;height:28px;border-radius:50%;display:grid;place-items:center;background:linear-gradient(135deg,#0EA5E9,#8B5CF6);color:#fff;border:2px solid #212121;box-shadow:0 6px 16px -4px rgba(99,102,241,.8);pointer-events:none}
      .jvp-dp-camera svg{width:15px;height:15px}
      .jvp-dp-menu{position:absolute;top:calc(100% + 10px);left:0;z-index:40;min-width:210px;padding:6px;border-radius:13px;border:1px solid rgba(148,163,255,.28);background:#26262E;color:#ECECEC;box-shadow:0 22px 52px rgba(0,0,0,.55),inset 0 1px 0 rgba(255,255,255,.08)}
      .jvp-dp-menu button{display:flex;width:100%;align-items:center;gap:9px;padding:10px 12px;border:0;border-radius:9px;background:transparent;color:inherit;font:inherit;font-size:13.5px;font-weight:550;text-align:left;cursor:pointer}
      .jvp-dp-menu button:hover,.jvp-dp-menu button:focus-visible{background:rgba(99,102,241,.16)}
      .jvp-dp-menu button.is-danger{color:#F87171}
      .jvp-dp-menu button.is-danger:hover{background:rgba(248,113,113,.12)}
      .jvp-dp-title{margin:0;font-size:14px;font-weight:650}
      .jvp-dp-actions{display:grid;gap:3px;align-content:center}
      .jvp-crop-backdrop{position:fixed;inset:0;z-index:100002;display:flex;align-items:center;justify-content:center;padding:18px;background:rgba(8,8,12,.72);backdrop-filter:blur(6px)}
      .jvp-crop-card{width:min(400px,100%);box-sizing:border-box;padding:20px 22px 22px;border-radius:18px;border:1px solid rgba(148,163,255,.25);background:#212121;color:#ECECEC;font-size:14px;box-shadow:0 28px 72px rgba(0,0,0,.6),inset 0 1px 0 rgba(255,255,255,.09)}
      .jvp-crop-card h3{margin:0;font-size:16px;font-weight:650}
      .jvp-crop-hint{margin:8px 0 16px;font-size:12.5px;line-height:1.55;color:#A3A3A3}
      .jvp-crop-stage{position:relative;width:min(272px,78vw);aspect-ratio:1;margin:0 auto;border-radius:16px;overflow:hidden;background:#171717;cursor:grab;touch-action:none;outline:none}
      .jvp-crop-stage:active{cursor:grabbing}
      .jvp-crop-stage:focus-visible{box-shadow:0 0 0 3px rgba(56,189,248,.7)}
      .jvp-crop-stage img{position:absolute;left:50%;top:50%;max-width:none;user-select:none;-webkit-user-drag:none;pointer-events:none}
      .jvp-crop-ring{position:absolute;inset:0;border-radius:50%;box-shadow:0 0 0 999px rgba(10,10,16,.55),inset 0 0 0 2px rgba(255,255,255,.85);pointer-events:none}
      .jvp-crop-zoom{display:grid;grid-template-columns:auto 1fr;align-items:center;gap:14px;margin-top:18px;font-size:13px;font-weight:550}
      .jvp-crop-zoom input[type=range]{width:100%;accent-color:#6366F1;height:32px;cursor:pointer}
      .jvp-crop-card .jvp-edit-error{margin-top:14px}
      #settingsPanel.flagship-settings .settings-search{position:relative;margin:0 2px 12px}
      #settingsPanel.flagship-settings .settings-search svg{position:absolute;left:10px;top:50%;width:16px;height:16px;transform:translateY(-50%);color:#A3A3A3;pointer-events:none}
      #settingsPanel.flagship-settings .settings-search input{width:100%;box-sizing:border-box;height:36px;padding:0 12px 0 34px;border:1px solid rgba(255,255,255,.1);border-radius:10px;background:rgba(255,255,255,.04);color:#ECECEC;font:inherit;font-size:13.5px;outline:none}
      #settingsPanel.flagship-settings .settings-search input:focus{border-color:rgba(129,140,248,.85);box-shadow:0 0 0 3px rgba(99,102,241,.22)}
      #settingsPanel.flagship-settings .settings-search-results{display:grid;gap:2px;margin:0 2px 12px;padding:6px;border-radius:12px;border:1px solid rgba(148,163,255,.25);background:#26262E;box-shadow:0 18px 44px rgba(0,0,0,.45)}
      #settingsPanel.flagship-settings .settings-search-results[hidden]{display:none}
      #settingsPanel.flagship-settings .settings-search-results button{display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;padding:9px 10px;border:0;border-radius:8px;background:transparent;color:#ECECEC;font:inherit;font-size:13px;font-weight:550;text-align:left;cursor:pointer}
      #settingsPanel.flagship-settings .settings-search-results button:hover,#settingsPanel.flagship-settings .settings-search-results button.settings-search-active{background:rgba(99,102,241,.16)}
      #settingsPanel.flagship-settings .settings-search-results small{color:#A3A3A3;font-size:11.5px;white-space:nowrap}
      #settingsPanel.flagship-settings .settings-search-main{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      #settingsPanel.flagship-settings main{scroll-padding-bottom:24px}
      #settingsPanel.flagship-settings #settingsContent{padding-bottom:32px}
      #settingsPanel.flagship-settings .settings-search-empty{margin:4px 8px;font-size:13px;color:#A3A3A3}
      #settingsPanel.flagship-settings .settings-section.settings-highlight{border-radius:12px;box-shadow:0 0 0 2px rgba(99,102,241,.55);transition:box-shadow .3s ease}
      #settingsPanel.flagship-settings .settings-select-row{display:flex;align-items:center;justify-content:space-between;gap:20px;padding:12px 0;border-bottom:1px solid rgba(255,255,255,.08)}
      #settingsPanel.flagship-settings .settings-select-row>span{display:grid;gap:2px}
      #settingsPanel.flagship-settings .settings-select-row strong{font-size:13.5px;font-weight:550}
      #settingsPanel.flagship-settings .settings-select-row small{font-size:12.5px;color:#A3A3A3}
      #settingsPanel.flagship-settings .settings-select-row select{width:auto;min-width:150px}
      #settingsPanel.flagship-settings .settings-toggle-row input[type=checkbox]:disabled{opacity:.55;cursor:not-allowed}
      #settingsPanel.flagship-settings .settings-danger-btn{display:inline-flex;align-items:center;justify-content:center;height:38px;padding:0 16px;border:1px solid rgba(248,113,113,.55);border-radius:11px;background:rgba(248,113,113,.1);color:#FCA5A5;font:inherit;font-size:13.5px;font-weight:650;cursor:pointer;justify-self:end}
      #settingsPanel.flagship-settings .settings-danger-btn:hover:not(:disabled){background:rgba(248,113,113,.18)}
      #settingsPanel.flagship-settings .settings-danger-btn:disabled{opacity:.45;cursor:not-allowed}
      #settingsPanel.flagship-settings .settings-danger-zone .settings-card-heading h3::before{background:linear-gradient(180deg,#F87171,#DC2626);box-shadow:0 0 8px rgba(220,38,38,.45)}
      html.jevexa-high-contrast .jvp-card,html.jevexa-high-contrast #settingsPanel.flagship-settings{border-color:rgba(255,255,255,.55)}
      html.jevexa-high-contrast #settingsPanel.flagship-settings .settings-muted,html.jevexa-high-contrast #settingsPanel.flagship-settings .settings-card-heading p,html.jevexa-high-contrast .jvp-email,html.jevexa-high-contrast .jvp-row dt{color:#E5E5E5}
      html.jevexa-high-contrast[data-jevexa-theme="light"] #settingsPanel.flagship-settings .settings-muted,html.jevexa-high-contrast[data-jevexa-theme="light"] #settingsPanel.flagship-settings .settings-card-heading p,html.jevexa-high-contrast[data-jevexa-theme="light"] .jvp-email,html.jevexa-high-contrast[data-jevexa-theme="light"] .jvp-row dt{color:#1A1A1A}
      html.jevexa-high-contrast #settingsPanel.flagship-settings input:not([type=checkbox]),html.jevexa-high-contrast #settingsPanel.flagship-settings select,html.jevexa-high-contrast #settingsPanel.flagship-settings textarea{border-color:rgba(255,255,255,.5)}
      html[data-jevexa-theme="light"] .jvp-dp-menu,html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .settings-search-results{background:#FFFFFF;color:#171717;border-color:rgba(99,102,241,.3)}
      html[data-jevexa-theme="light"] .jvp-dp-camera{border-color:#FFFFFF}
      html[data-jevexa-theme="light"] .jvp-crop-card{background:#FFFFFF;color:#171717}
      html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .settings-search input{background:#FFFFFF;border-color:rgba(0,0,0,.16);color:#171717}
      html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .settings-search-results button{color:#171717}
      /* r135 Light contrast repair: dark !important input backgrounds beat
         the Light overrides, leaving typed text dark-on-dark; several
         values/labels had no Light colour at all (near-white on white). */
      html[data-jevexa-theme="light"] #settingsPanel.flagship-settings input:not([type=checkbox]),html[data-jevexa-theme="light"] #settingsPanel.flagship-settings textarea,html[data-jevexa-theme="light"] .jvp-edit-form input:not([type=file]),html[data-jevexa-theme="light"] .jvp-edit-form textarea{background:#FFFFFF!important;color:#171717!important}
      html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .settings-search input{background:#FFFFFF!important;color:#171717!important}
      html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .jv-wallet-card p strong,html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .settings-transaction strong,html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .settings-transaction b{color:#171717}
      html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .settings-nav-user small,html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .settings-close,html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .settings-toggle-row small,html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .settings-choice,html[data-jevexa-theme="light"] .jvp-dp-hint,html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .settings-search-results small,html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .settings-search-empty,html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .settings-select-row small{color:#595959}
      html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .settings-choice.active{color:#171717}
      html[data-jevexa-theme="light"] .jvp-edit-error,html[data-jevexa-theme="light"] .jvp-crop-card .jvp-edit-error{color:#B91C1C}
      html[data-jevexa-theme="light"] #settingsPanel.flagship-settings .settings-danger-btn{color:#B91C1C;border-color:rgba(185,28,28,.5)}
      html[data-jevexa-theme="light"] .jvp-dp-menu button.is-danger{color:#B91C1C}
      @media (max-width:700px){
        #settingsPanel.flagship-settings .settings-search{margin:0 2px 10px}
        #settingsPanel.flagship-settings .settings-search input{height:40px;font-size:16px}
        #settingsPanel.flagship-settings .settings-select-row select{min-width:132px}
        .jvp-dp-menu{left:0;min-width:min(230px,80vw)}
      }
    
      html[data-jevexa-font-size="small"] body{font-size:15px}html[data-jevexa-font-size="large"] body{font-size:17.5px}html[data-jevexa-font-size="xlarge"] body{font-size:19px}html[data-jevexa-font-size="small"] #settingsPanel.flagship-settings{font-size:13px}html[data-jevexa-font-size="large"] #settingsPanel.flagship-settings{font-size:15.5px}html[data-jevexa-font-size="xlarge"] #settingsPanel.flagship-settings{font-size:17px}html.jevexa-compact section{padding-top:56px;padding-bottom:56px}html.jevexa-compact :is(.tool-launcher-card,.price-card){padding:18px}html.jevexa-compact #settingsPanel.flagship-settings .settings-section{padding:12px 0 14px}html.jevexa-compact #settingsPanel.flagship-settings :is(.settings-info-row,.settings-toggle-row){padding:8px 0}html.jevexa-high-contrast body{color:#fff}html.jevexa-high-contrast[data-jevexa-theme="light"] body{color:#000}html.jevexa-high-contrast :is(.settings-muted,.settings-card-heading p,.settings-toggle-row small,.settings-select-row small,.jvp-dp-hint){color:#E8E8E8!important}html.jevexa-high-contrast[data-jevexa-theme="light"] :is(.settings-muted,.settings-card-heading p,.settings-toggle-row small,.settings-select-row small,.jvp-dp-hint){color:#1A1A1A!important}html.jevexa-high-contrast :is(.settings-section,.settings-card,.price-card,.tool-launcher-card){border-color:rgba(255,255,255,.55)!important}html.jevexa-high-contrast[data-jevexa-theme="light"] :is(.settings-section,.settings-card,.price-card,.tool-launcher-card){border-color:rgba(0,0,0,.55)!important}html.jevexa-high-contrast :is(input,select,textarea){border-color:rgba(255,255,255,.6)!important}html.jevexa-high-contrast[data-jevexa-theme="light"] :is(input,select,textarea){border-color:rgba(0,0,0,.6)!important}html.jevexa-high-contrast :focus-visible{outline:3px solid #A5B4FC!important;outline-offset:2px!important}html.jevexa-high-contrast[data-jevexa-theme="light"] :focus-visible{outline-color:#3730A3!important}html.jevexa-high-contrast :is(button,input):disabled{opacity:.75!important}`;
    document.head.appendChild(style);
})();

// Polar return pages are informational only. Credits are granted by the signed server webhook.
(function handlePolarReturn() {
    const params = new URLSearchParams(window.location.search);
    const payment = params.get('payment');
    if (!payment) return;
    if (window.JEVEXA_SUPABASE_CONFIG?.paymentsPaused !== false) return;
    window.JEVEXA_PAYMENT_RETURN_HANDLED = true;
    if (payment === 'cancelled') {
        if (typeof showToast === 'function') showToast('Payment cancelled. No credits were added. You can try again anytime.');
        params.delete('payment');
        const clean = `${window.location.pathname}${params.toString() ? '?' + params.toString() : ''}${window.location.hash}`;
        history.replaceState({}, '', clean);
        return;
    }
    if (payment !== 'return' && payment !== 'success') return;
    const attempt = params.get('attempt') || params.get('tracker');
    if (typeof showToast === 'function') showToast('Payment returned from Polar. Verifying securely…');
    (async () => {
        const { data } = await supabaseClient.auth.getSession();
        const token = data?.session?.access_token;
        if (!token || !attempt) {
            if (typeof showToast === 'function') showToast('Payment is awaiting server verification. Sign in and refresh Credits & Usage shortly.');
            return;
        }
        const statusPath = params.get('attempt')
            ? `/api/billing/polar/status?attempt=${encodeURIComponent(attempt)}${params.get('pack') ? '&pack=' + encodeURIComponent(params.get('pack')) : ''}`
            : `/api/billing/status?tracker=${encodeURIComponent(attempt)}`;
        for (let attemptIdx = 0; attemptIdx < 8; attemptIdx++) {
            const pollController = new AbortController();
            const pollTimeoutId = setTimeout(() => pollController.abort(), 6000);
            try {
                const response = await fetch(statusPath, {
                    signal: pollController.signal,
                    headers: { Authorization: `Bearer ${token}` }
                });
                const status = await response.json().catch(() => ({}));
                if (status.paid === true || status.status === 'paid') {
                    if (typeof showToast === 'function') showToast('Payment verified! Your credits have been added.');
                    if (window.JEVEXA_SETTINGS?.refreshCredits) await window.JEVEXA_SETTINGS.refreshCredits();
                    break;
                }
                if (status.status === 'failed' || status.status === 'cancelled') {
                    if (typeof showToast === 'function') showToast('Payment was not completed. No paid credits were added.');
                    break;
                }
            } catch (error) { console.warn('Payment status check notice:', error?.message); }
            finally { clearTimeout(pollTimeoutId); }
            await new Promise(resolve => setTimeout(resolve, 2000));
        }
        params.delete('payment');
        params.delete('attempt');
        const clean = `${window.location.pathname}${params.toString() ? '?' + params.toString() : ''}${window.location.hash}`;
        history.replaceState({}, '', clean);
    })();
})();

// ==========================================================================
// JEVEXA AI STUDIO 2.0 — LAUNCHER & WORKSPACE ROUTING ARCHITECTURE
// ==========================================================================
(function initJevexaStudioWorkspaces() {
    // 1. Single Scalable Configuration Array for AI Tools
    const toolsConfig = [
        {
            id: 'chatbot',
            name: 'AI Chat',
            shortName: 'AI Chat',
            tagline: 'Multi-engine assistant with real-time web intelligence and file analysis.',
            icon: 'fas fa-comments',
            status: 'live',
            guestAccess: true,
            route: '/tools/ai-chatbot',
            badge: 'Try free — no sign-in',
            badgeType: 'live',
            actionText: 'Try free — no sign-in'
        },
        {
            id: 'content-generator',
            name: 'Content Generation',
            shortName: 'Content Generation',
            tagline: 'Clear business copy, blog articles, and product descriptions.',
            icon: 'fas fa-pen-nib',
            status: 'live',
            guestAccess: true,
            route: '/tools/content-generator',
            badge: 'Try free — no sign-in',
            badgeType: 'live',
            actionText: 'Try free — no sign-in'
        },
        {
            id: 'ocr',
            name: 'Document OCR',
            shortName: 'Document OCR',
            tagline: 'Source-grounded data extraction from invoices, receipts, and PDFs.',
            icon: 'fas fa-file-lines',
            status: 'live',
            guestAccess: true,
            route: '/tools/ocr-extractor',
            badge: 'Try free — no sign-in',
            badgeType: 'live',
            actionText: 'Try free — no sign-in'
        },
        {
            id: 'social',
            name: 'Social Media Assistant',
            shortName: 'Social Media Assistant',
            tagline: 'Caption drafting, local-time hook ideas, and visual content calendars.',
            icon: 'fas fa-hashtag',
            status: 'live',
            guestAccess: true,
            route: '/tools/social-media-assistant',
            badge: 'Try free — no sign-in',
            badgeType: 'live',
            actionText: 'Try free — no sign-in'
        },
        {
            id: 'analytics',
            name: 'Business Analytics',
            shortName: 'Business Analytics',
            tagline: 'KPI dashboards, formula breakdowns, and loss-aware forecasting.',
            icon: 'fas fa-chart-line',
            status: 'live',
            guestAccess: true,
            route: '/tools/business-analytics',
            badge: 'Try free — no sign-in',
            badgeType: 'live',
            actionText: 'Try free — no sign-in'
        },
        {
            id: 'admin',
            name: 'Team Admin',
            shortName: 'Team Admin',
            tagline: 'Copy-link team invites, enforced Admin/Member/Viewer roles, seat limits, and audit logs.',
            icon: 'fas fa-users-gear',
            status: 'live',
            guestAccess: false,
            route: '/tools/team-admin',
            badge: 'Free sign-in required',
            badgeType: 'auth-required',
            actionText: 'Free sign-in required'
        },
        {
            id: 'workflows',
            name: 'Workflow Automation',
            shortName: 'Workflow Automation',
            tagline: 'Multi-step internal task builder for organizing workspace routines.',
            icon: 'fas fa-diagram-project',
            status: 'live',
            guestAccess: false,
            route: '/tools/workflow-automation',
            badge: 'Free sign-in required',
            badgeType: 'auth-required',
            actionText: 'Free sign-in required'
        },
        {
            id: 'data',
            name: 'Data Management',
            shortName: 'Data Management',
            tagline: 'CSV cleaning, +92 3xx phone formatting, DD/MM/YYYY dates, and anomaly flags.',
            icon: 'fas fa-database',
            status: 'live',
            guestAccess: true,
            route: '/tools/data-management',
            badge: 'Try free — no sign-in',
            badgeType: 'live',
            actionText: 'Try free — no sign-in'
        },
        {
            id: 'crm',
            name: 'Mini CRM',
            shortName: 'Mini CRM',
            tagline: 'Internal client notes, contact timeline history, and AI workspace summaries.',
            icon: 'fas fa-address-book',
            status: 'live',
            guestAccess: false,
            route: '/tools/mini-crm',
            badge: 'Free sign-in required',
            badgeType: 'auth-required',
            actionText: 'Free sign-in required'
        },
        {
            id: 'email-outreach',
            name: 'Email & Outreach AI',
            shortName: 'Email & Outreach AI',
            tagline: 'Personalized B2B outreach sequences, follow-ups, and subject line variants.',
            icon: 'fas fa-envelope-open-text',
            status: 'live',
            guestAccess: false,
            route: '/tools/outreach-generator',
            badge: 'Free sign-in required',
            badgeType: 'auth-required',
            actionText: 'Free sign-in required'
        }
    ];
    window.JEVEXA_TOOLS_CONFIG = toolsConfig;

    // DOM Elements
    const contentWorkspace = document.getElementById('contentWorkspace');
    const chatbotWindow = document.getElementById('chatbotWindow');
    const crmWorkspace = document.getElementById('crmWorkspace');
    const outreachWorkspace = document.getElementById('outreachWorkspace');
    const ocrWorkspace = document.getElementById('ocrWorkspace');
    const socialWorkspace = document.getElementById('socialWorkspace');
    const analyticsWorkspace = document.getElementById('analyticsWorkspace');
    const teamAdminWorkspace = document.getElementById('teamAdminWorkspace');
    const workflowsWorkspace = document.getElementById('workflowsWorkspace');
    const dataWorkspace = document.getElementById('dataWorkspace');
    const topicTextarea = document.getElementById('contentTopic');
    const charCountDisplay = document.getElementById('contentCharCount');

    // Helper: Capture landing-page scroll position before entering a workspace
    let lastReturnHandledAt = 0;

    // On-Demand Workspace Module Code-Splitting Loader
    const WORKSPACE_MODULE_MAP = {
        crm: { src: '/assets/js/crm.min.js?v=r182-20270102', globalCheck: () => Boolean(window.JEVEXA_CRM) },
        outreach: { src: '/assets/js/outreach.min.js?v=r182-20270102', globalCheck: () => Boolean(window.JEVEXA_OUTREACH) },
        ocr: { src: '/assets/js/ocr.min.js?v=r182-20270102', globalCheck: () => Boolean(window.JEVEXA_OCR) },
        social: { src: '/assets/js/social.min.js?v=r182-20270102', globalCheck: () => Boolean(window.JEVEXA_SOCIAL) },
        analytics: { src: '/assets/js/analytics.min.js?v=r182-20270102', globalCheck: () => Boolean(window.JEVEXA_ANALYTICS) },
        admin: { src: '/assets/js/team.min.js?v=r182-20270102', globalCheck: () => Boolean(window.JEVEXA_TEAM) },
        workflows: { src: '/assets/js/workflows.min.js?v=r182-20270102', globalCheck: () => Boolean(window.JEVEXA_WORKFLOWS) },
        data: { src: '/assets/js/data-mgmt.min.js?v=r182-20270102', globalCheck: () => Boolean(window.JEVEXA_DATA_MGMT || window.JEVEXA_DATA) }
    };
    document.addEventListener('keydown', event => {
        const tab = event.target.closest?.('.ocr-tabs [role="tab"]');
        if (!tab || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        const tabs = [...tab.parentElement.querySelectorAll('[role="tab"]')];
        const next = { Home: 0, End: tabs.length - 1, ArrowLeft: tabs.indexOf(tab) - 1, ArrowRight: tabs.indexOf(tab) + 1 }[event.key];
        const target = tabs[(next + tabs.length) % tabs.length];
        event.preventDefault();
        target.focus();
        target.click();
    });

    const workspaceModulePromises = new Map();

    function ensureWorkspaceModule(key, workspaceEl = null) {
        const entry = WORKSPACE_MODULE_MAP[key];
        if (!entry) return Promise.resolve(false);
        if (entry.globalCheck()) return Promise.resolve(true);
        if (workspaceModulePromises.has(key)) return workspaceModulePromises.get(key);

        const script = document.createElement('script');
        if (workspaceEl) {
            workspaceEl.querySelector('.workspace-load-error')?.remove();
            workspaceEl.setAttribute('aria-busy', 'true');
            workspaceEl.classList.add('is-module-loading');
        }
        const promise = new Promise(resolve => {
            const finish = (ok) => {
                workspaceEl?.removeAttribute('aria-busy');
                workspaceEl?.classList.remove('is-module-loading');
                if (!ok) {
                    script.remove();
                    workspaceModulePromises.delete(key);
                    if (workspaceEl) {
                        const notice = document.createElement('div');
                        notice.className = 'workspace-load-error';
                        notice.setAttribute('role', 'alert');
                        notice.textContent = 'This tool could not load. ';
                        const retry = document.createElement('button');
                        retry.type = 'button';
                        retry.className = 'btn btn-outline btn-sm';
                        retry.textContent = 'Try again';
                        retry.addEventListener('click', () => ensureWorkspaceModule(key, workspaceEl), { once: true });
                        notice.append(retry);
                        workspaceEl.prepend(notice);
                        retry.focus();
                    }
                }
                resolve(ok);
            };
            script.onload = () => finish(entry.globalCheck());
            script.onerror = () => finish(false);
            script.src = entry.src;
            document.body.appendChild(script);
        });
        workspaceModulePromises.set(key, promise);
        return promise;
    }
    window.JEVEXA_LOAD_WORKSPACE_MODULE = ensureWorkspaceModule;

    function captureStudioScroll(pushState = true) {
        if (!pushState) return;
        const alreadyInWorkspace = document.body.classList.contains('workspace-open')
            || document.body.classList.contains('chat-modal-open');
        if (!alreadyInWorkspace && typeof window.__jevexaSavedStudioScrollY !== 'number') {
            const currentY = Number.isFinite(window.__jevexaScrollY) && document.body.classList.contains('login-open')
                ? window.__jevexaScrollY
                : (window.scrollY || window.pageYOffset || 0);
            window.__jevexaSavedStudioScrollY = Math.max(0, Math.round(currentY));
        }
    }

    // Helper: Safely bind interactions using JEVEXA_SAFE_INTERACTION
    function bindAction(element, eventType, handler) {
        if (!element) return;
        if (window.JEVEXA_SAFE_INTERACTION?.bind) {
            window.JEVEXA_SAFE_INTERACTION.bind(element, eventType, handler);
        } else {
            element.addEventListener(eventType, handler);
        }
    }

    // Synchronize workspace credit badges
    function syncWorkspaceCredits() {
        const countEl = document.getElementById('creditsCount');
        const raw = countEl ? countEl.textContent.trim() : '';
        const count = raw && raw !== '—' && raw !== '…' && raw !== '...' ? raw : (currentUser ? '…' : '—');
        document.querySelectorAll('.workspace-credits-val, .workspace-credits-badge .credits-count').forEach(el => {
            const badge = el.closest('.workspace-credits-badge');
            const tool = badge?.id === 'chatWorkspaceCredits' ? 'chat' : badge?.id === 'contentWorkspaceCredits' ? 'content' : null;
            if (badge) badge.hidden = !currentUser && !tool;
            const label = el.nextElementSibling;
            if (label) label.textContent = currentUser ? 'Credits Remaining' : 'guest tries left';
            el.textContent = currentUser ? count : String(window.JEVEXA_GUEST_REMAINING(tool) ?? '…');
        });
    }
    window.JEVEXA_SYNC_WORKSPACE_CREDITS = syncWorkspaceCredits;

    function updateCreditBalanceGlobal(newBalance) {
        if (!Number.isFinite(newBalance)) return;
        const badge = document.getElementById('creditsCount');
        if (badge) badge.removeAttribute('title');
        if (document.getElementById('settingsCreditStatus')) void window.JEVEXA_SETTINGS?.refreshCredits();
        const str = String(newBalance);
        const display = window.JEVEXA_FORMAT_CREDITS ? window.JEVEXA_FORMAT_CREDITS(newBalance) : str;
        const countEl = document.getElementById('creditsCount');
        if (countEl) { countEl.textContent = display; countEl.dataset.rawBalance = str; }
        const settingsBal = document.getElementById('settingsBalance');
        if (settingsBal) settingsBal.textContent = display;
        try {
            localStorage.setItem('jevexa_persisted_credits', str);
        } catch (_) {}
        document.querySelectorAll('.workspace-credits-val, .workspace-credits-badge .credits-count').forEach(el => {
            el.textContent = display;
        });
        const chatBadge = document.getElementById('chatWorkspaceCredits');
        if (chatBadge) {
            chatBadge.setAttribute('aria-label', display + ' credits remaining');
            chatBadge.title = display + ' credits remaining';
        }
        window.dispatchEvent(new CustomEvent('jevexa:credits-updated', { detail: { balance: newBalance } }));
    }
    window.JEVEXA_UPDATE_CREDIT_BALANCE = updateCreditBalanceGlobal;

    const ROUTE_CANONICAL_ALIASES = {
        '/register': '/signup',
        '/tools/ai-chat': '/tools/ai-chatbot',
        '/tools/chatbot': '/tools/ai-chatbot',
        '/tools/content': '/tools/content-generator',
        '/tools/ocr': '/tools/ocr-extractor',
        '/tools/document-ocr': '/tools/ocr-extractor',
        '/tools/social': '/tools/social-media-assistant',
        '/tools/analytics': '/tools/business-analytics',
        '/tools/admin': '/tools/team-admin',
        '/tools/team': '/tools/team-admin',
        '/tools/workflows': '/tools/workflow-automation',
        '/tools/data': '/tools/data-management',
        '/tools/crm': '/tools/mini-crm',
        '/tools/outreach': '/tools/outreach-generator',
        '/tools/email-outreach': '/tools/outreach-generator'
    };

    const ROUTE_SEO_META = {
        '/tools/ai-chatbot': { title: 'AI Chatbot & AI Assistant | JEVEXA', desc: 'JEVEXA AI chatbot with Jevexa Fast, Smart, Deep and Expert engines, memory, PDF/ZIP analysis and live web search. Try 3 guest replies free.' },
        '/tools/content-generator': { title: 'AI Content Generator | JEVEXA', desc: 'AI content generator for articles, product copy and memos that preserves your exact facts, dates and offers. Try free, no sign-in.' },
        '/tools/ocr-extractor': { title: 'Invoice OCR Extractor | JEVEXA', desc: 'Invoice OCR that extracts line items, totals and JSON/CSV from invoices and receipts without inventing missing tax or subtotal fields.' },
        '/tools/social-media-assistant': { title: 'Social Media Caption Generator | JEVEXA', desc: 'Social media caption generator for LinkedIn, X, Instagram, Threads and Facebook with hooks, hashtags and a draft calendar. Try free.' },
        '/tools/business-analytics': { title: 'Business Analytics Dashboard | JEVEXA', desc: 'Business analytics dashboard for MRR, expenses, net margin and unit economics from CSV or manual inputs, with visible formulas.' },
        '/tools/team-admin': { title: 'Team Admin & Roles | JEVEXA', desc: 'Invite members by copy-link (no email sent) with enforced Admin/Member/Viewer roles, plan seat limits and audit logs for your workspace.' },
        '/tools/workflow-automation': { title: 'AI Workflow Automation | JEVEXA', desc: 'AI workflow automation for small teams: chain triggers, AI summaries and analytics logging into repeatable multi-step routines.' },
        '/tools/data-management': { title: 'CSV Data Cleanup & Phone/Date Normalization | JEVEXA', desc: 'Clean messy Shopify, CRM, and spreadsheet exports — normalize international phone numbers (E.164), standardize dates, deduplicate rows, and flag anomalies.' },
        '/tools/mini-crm': { title: 'Mini CRM for Small Business | JEVEXA', desc: 'Organize client accounts, summarize workspace notes with AI, track pipeline stages, and keep follow-up check-ins.' },
        '/tools/outreach-generator': { title: 'AI Email Outreach Generator | JEVEXA', desc: 'AI email outreach generator for personalised multi-touch sequences, subject variants and follow-ups, ready for manual review.' },
        '/login': { title: 'Sign In | JEVEXA', desc: 'Sign in to access your JEVEXA AI Studio tools and credit wallet.', robots: 'noindex, follow' },
        '/signup': { title: 'Create Free Account | JEVEXA', desc: 'Create your free JEVEXA account — no card required — and receive 100 welcome credits (100,000 Fast tokens) for 10 AI business workspaces.', robots: 'noindex, follow' },
        '/forgot-password': { title: 'Forgot Password | JEVEXA', desc: 'Recover or update your JEVEXA AI Studio account password securely.', robots: 'noindex, follow' },
        '/reset-password': { title: 'Reset Password | JEVEXA', desc: 'Recover or update your JEVEXA AI Studio account password securely.', robots: 'noindex, follow' }
    };
    Object.keys(ROUTE_CANONICAL_ALIASES).forEach((alias) => {
        ROUTE_SEO_META[alias] = ROUTE_SEO_META[ROUTE_CANONICAL_ALIASES[alias]];
    });

    function setMetaContent(selector, value) {
        const el = document.querySelector(selector);
        if (el) el.setAttribute('content', value);
    }

    function updateClientSeoForRoute(route) {
        const normalizedRoute = route ? (ROUTE_CANONICAL_ALIASES[route] || route) : '/';
        const meta = ROUTE_SEO_META[normalizedRoute];
        if (meta) {
            const canonicalUrl = `https://jevexaai.com${normalizedRoute}`;
            document.title = meta.title;
            setMetaContent('meta[name="description"]', meta.desc);
            setMetaContent('meta[property="og:title"]', meta.title);
            setMetaContent('meta[property="og:description"]', meta.desc);
            setMetaContent('meta[property="og:url"]', canonicalUrl);
            setMetaContent('meta[name="twitter:title"]', meta.title);
            setMetaContent('meta[name="twitter:description"]', meta.desc);
            setMetaContent('meta[name="robots"]', meta.robots || 'index, follow');
            const canonicalTag = document.querySelector('link[rel="canonical"]');
            if (canonicalTag) canonicalTag.setAttribute('href', canonicalUrl);
        } else if (normalizedRoute === '/' || !normalizedRoute) {
            const rootTitle = 'JEVEXA | AI Automation Tools & Workflow Studio';
            const rootDesc = 'JEVEXA AI automation tools workspace: 10 tools for chat, content, OCR, social, analytics and workflows. Try 6 free, no coding.';
            const rootUrl = 'https://jevexaai.com/';
            document.title = 'JEVEXA | AI Automation Tools & Workflow Studio';
            setMetaContent('meta[name="description"]', rootDesc);
            setMetaContent('meta[property="og:title"]', rootTitle);
            setMetaContent('meta[property="og:description"]', rootDesc);
            setMetaContent('meta[property="og:url"]', rootUrl);
            setMetaContent('meta[name="twitter:title"]', rootTitle);
            setMetaContent('meta[name="twitter:description"]', rootDesc);
            setMetaContent('meta[name="robots"]', 'index, follow');
            const canonicalTag = document.querySelector('link[rel="canonical"]');
            if (canonicalTag) canonicalTag.setAttribute('href', rootUrl);
        }
    }
    window.updateClientSeoForRoute = updateClientSeoForRoute;

    // Workspaces Control
    function closeAllWorkspaces(except = null) {
        // A gated prompt lives inside the open workspace; don't leave it
        // behind to reappear stale on the next visit to that workspace.
        document.querySelectorAll('.gated-tool-prompt--in-workspace')
            .forEach(el => el.remove());
        if (except !== 'chat') closeChatWorkspace(false);
        if (except !== 'content') closeContentWorkspace(false);
        if (except !== 'crm') closeCrmWorkspace(false);
        if (except !== 'outreach') closeOutreachWorkspace(false);
        if (except !== 'ocr') closeOcrWorkspace(false);
        if (except !== 'social') closeSocialWorkspace(false);
        if (except !== 'analytics') closeAnalyticsWorkspace(false);
        if (except !== 'admin') closeTeamAdminWorkspace(false);
        if (except !== 'workflows') closeWorkflowsWorkspace(false);
        if (except !== 'data') closeDataWorkspace(false);
        const activationModal = document.getElementById('activationModal');
        if (activationModal) {
            activationModal.classList.remove('open', 'is-open');
            activationModal.setAttribute('aria-hidden', 'true');
            activationModal.hidden = true;
        }
        if (!except) {
            document.body.classList.remove('workspace-open', 'chat-modal-open', 'modal-open', 'drawer-open');
        }
        [contentWorkspace, crmWorkspace, outreachWorkspace, ocrWorkspace, socialWorkspace, analyticsWorkspace, teamAdminWorkspace, workflowsWorkspace, dataWorkspace].forEach(ws => {
            if (ws && (!except || ws.id !== `${except}Workspace`)) {
                ws.scrollTop = 0;
                const wrap = ws.querySelector('.workspace-scroll-wrap, .workspace-content-scroll');
                if (wrap) wrap.scrollTop = 0;
            }
        });
    }
    window.closeAllWorkspaces = closeAllWorkspaces;

    // Move one notice between the composer and the active tool's output footer.
    const aiNotice = document.getElementById('aiNotice')?.content.firstElementChild;
    function activateWorkspace(workspace) {
        syncWorkspaceCredits();
        if (!aiNotice) return;
        // Disclaimer shows in every workspace, Team Admin included.
        // Exactly one: the moving notice replaces any static duplicate.
        // r125: the chatbot keeps its own stable composer disclaimer
        // ("JEVEXA can make mistakes. Check important information.") —
        // never removed or swapped for the shared notice.
        if (workspace === chatbotWindow) return;
        workspace.querySelector('.chat-disclaimer')?.remove();
        workspace.querySelector('.chat-micro-footer, section.workspace-mode')?.append(aiNotice);
    }

    function openChatWorkspace(pushState = true) {
        if (!chatbotWindow && document.body.dataset.ssrSlim === 'true') { location.assign('/tools/ai-chatbot'); return; }
        captureStudioScroll(pushState);
        closeAllWorkspaces('chat');
        clearLastWorkspaceState();
        if (chatbotWindow) {
            chatbotWindow.removeAttribute('hidden');
            chatbotWindow.hidden = false;
            chatbotWindow.classList.add('open');
            chatbotWindow.setAttribute('aria-hidden', 'false');
            chatbotWindow.scrollTop = 0;
            document.body.classList.add('chat-modal-open');
            if (typeof setChatbotToggleHidden === 'function') setChatbotToggleHidden(true);
            activateWorkspace(chatbotWindow);
            // M2: lazy chat assets — gate contents until styled (no-op if ready).
            gateChatWindowUntilStyled();
            window.JEVEXA_UPDATE_VIEWPORT?.();
            window.JEVEXA_RESUME_CHAT?.();
            if (window.JEVEXA_CHAT_ASSETS_READY() && window.matchMedia('(pointer:fine)').matches) document.getElementById('chatInput')?.focus({ preventScroll: true });
        }
        if (pushState) {
            navigateToRoute('/tools/ai-chatbot');
        }
    }

    function closeChatWorkspace(pushState = true) {
        window.abortChatRequest?.();
        window.removeChatTyping?.();
        window.JEVEXA_CLOSE_SELECTORS?.();
        window.JEVEXA_CLOSE_PLUS_MENU?.();
        window.closeChatCustomizationModal?.();
        window.closeChatMenu?.();
        window.closeChatConfirmModal?.();
        window.JEVEXA_RESET_TURNSTILE?.({ remove: false });
        document.querySelectorAll('.chat-history-dropdown-menu').forEach(el => el.remove());
        clearLastWorkspaceState();
        if (chatbotWindow) {
            chatbotWindow.classList.remove('open', 'chat-history-open');
            chatbotWindow.setAttribute('aria-hidden', 'true');
            chatbotWindow.hidden = true;
            document.body.classList.remove('chat-modal-open');
            if (typeof setChatbotToggleHidden === 'function') setChatbotToggleHidden(false);
        }
        if (pushState) {
            returnToStudio();
        }
    }

    function ensureSsrWorkspaceDom(workspaceEl, canonicalRoute) {
        if (document.body.dataset.ssrSlim !== 'true') return false;
        if (!workspaceEl || !workspaceEl.querySelector('section')) {
            if (location.pathname !== canonicalRoute) window.location.assign(canonicalRoute);
            else window.showToast?.('Could not load this workspace. Please refresh.');
            return true;
        }
        return false;
    }

    function openContentWorkspace(pushState = true) {
        if (ensureSsrWorkspaceDom(contentWorkspace, '/tools/content-generator')) return;
        captureStudioScroll(pushState);
        finishLoading();
        closeAllWorkspaces('content');
        if (contentWorkspace) {
            contentWorkspace.removeAttribute('hidden');
            contentWorkspace.hidden = false;
            contentWorkspace.classList.add('open');
            contentWorkspace.setAttribute('aria-hidden', 'false');
            contentWorkspace.scrollTop = 0;
            const scrollWrap = contentWorkspace.querySelector('.workspace-scroll-wrap');
            if (scrollWrap) scrollWrap.scrollTop = 0;
            document.body.classList.add('workspace-open');
            activateWorkspace(contentWorkspace);
            if (window.matchMedia('(pointer:fine)').matches) topicTextarea?.focus({ preventScroll: true });
        }
        if (pushState) {
            navigateToRoute('/tools/content-generator');
        }
    }

    function closeContentWorkspace(pushState = true) {
        window.clearContentProcessing?.();
        window.closeContentHistoryDrawer?.();
        if (contentWorkspace) {
            contentWorkspace.classList.remove('open');
            contentWorkspace.setAttribute('aria-hidden', 'true');
            contentWorkspace.hidden = true;
            document.body.classList.remove('workspace-open');
        }
        if (pushState) {
            returnToStudio();
        }
    }

    function openCrmWorkspace(pushState = true) {
        if (ensureSsrWorkspaceDom(crmWorkspace, '/tools/mini-crm')) return;
        captureStudioScroll(pushState);
        finishLoading();
        closeAllWorkspaces('crm');
        if (crmWorkspace) {
            crmWorkspace.removeAttribute('hidden');
            crmWorkspace.hidden = false;
            crmWorkspace.classList.add('open');
            crmWorkspace.setAttribute('aria-hidden', 'false');
            crmWorkspace.scrollTop = 0;
            const scrollWrap = crmWorkspace.querySelector('.workspace-scroll-wrap');
            if (scrollWrap) scrollWrap.scrollTop = 0;
            document.body.classList.add('workspace-open');
            activateWorkspace(crmWorkspace);
            ensureWorkspaceModule('crm', crmWorkspace).then(() => {
                if (window.JEVEXA_CRM?.fetchContacts) {
                    window.JEVEXA_CRM.fetchContacts();
                } else {
                    window.addEventListener('crm:ready', () => window.JEVEXA_CRM?.fetchContacts?.(), { once: true });
                    document.addEventListener('crm:ready', () => window.JEVEXA_CRM?.fetchContacts?.(), { once: true });
                }
            });
        }
        if (pushState) {
            navigateToRoute('/tools/mini-crm');
        }
    }

    function closeCrmWorkspace(pushState = true) {
        window.JEVEXA_CRM?.closeContactDrawer?.();
        window.JEVEXA_CRM?.closeContactModal?.();
        if (crmWorkspace) {
            crmWorkspace.classList.remove('open');
            crmWorkspace.setAttribute('aria-hidden', 'true');
            crmWorkspace.hidden = true;
            document.body.classList.remove('workspace-open');
        }
        if (pushState) {
            returnToStudio();
        }
    }

    function openOutreachWorkspace(pushState = true, lead = null) {
        if (ensureSsrWorkspaceDom(outreachWorkspace, '/tools/outreach-generator')) return;
        captureStudioScroll(pushState);
        finishLoading();
        closeAllWorkspaces('outreach');
        if (outreachWorkspace) {
            outreachWorkspace.removeAttribute('hidden');
            outreachWorkspace.hidden = false;
            outreachWorkspace.classList.add('open');
            outreachWorkspace.setAttribute('aria-hidden', 'false');
            outreachWorkspace.scrollTop = 0;
            const scrollWrap = outreachWorkspace.querySelector('.workspace-scroll-wrap, .workspace-content-scroll');
            if (scrollWrap) scrollWrap.scrollTop = 0;
            document.body.classList.add('workspace-open');
            activateWorkspace(outreachWorkspace);
            const initOutreach = () => {
                window.JEVEXA_OUTREACH?.init?.();
                if (lead) {
                    if (typeof window.JEVEXA_OUTREACH?.prefillLead === 'function') {
                        window.JEVEXA_OUTREACH.prefillLead(lead);
                    } else if (typeof window.JEVEXA_OUTREACH?.openWithLead === 'function') {
                        window.JEVEXA_OUTREACH.openWithLead(lead);
                    }
                }
            };
            ensureWorkspaceModule('outreach', outreachWorkspace).then(() => {
                if (window.JEVEXA_OUTREACH?.init) {
                    initOutreach();
                } else {
                    window.addEventListener('outreach:ready', initOutreach, { once: true });
                    document.addEventListener('outreach:ready', initOutreach, { once: true });
                }
            });
        }
        if (pushState) {
            navigateToRoute('/tools/outreach-generator');
        }
    }

    function closeOutreachWorkspace(pushState = true) {
        window.JEVEXA_OUTREACH?.closeHistoryDrawer?.();
        if (outreachWorkspace) {
            outreachWorkspace.classList.remove('open');
            outreachWorkspace.setAttribute('aria-hidden', 'true');
            outreachWorkspace.hidden = true;
            document.body.classList.remove('workspace-open');
        }
        if (pushState) {
            returnToStudio();
        }
    }

    function openOcrWorkspace(pushState = true) {
        if (ensureSsrWorkspaceDom(ocrWorkspace, '/tools/ocr-extractor')) return;
        captureStudioScroll(pushState);
        finishLoading();
        closeAllWorkspaces('ocr');
        if (ocrWorkspace) {
            ocrWorkspace.removeAttribute('hidden');
            ocrWorkspace.hidden = false;
            ocrWorkspace.classList.add('open');
            ocrWorkspace.setAttribute('aria-hidden', 'false');
            ocrWorkspace.scrollTop = 0;
            const scrollWrap = ocrWorkspace.querySelector('.workspace-scroll-wrap, .workspace-content-scroll');
            if (scrollWrap) scrollWrap.scrollTop = 0;
            document.body.classList.add('workspace-open');
            activateWorkspace(ocrWorkspace);
            ensureWorkspaceModule('ocr', ocrWorkspace).then(() => window.JEVEXA_OCR?.init?.());
        }
        if (pushState) {
            navigateToRoute('/tools/ocr-extractor');
        }
    }

    function closeOcrWorkspace(pushState = true) {
        if (ocrWorkspace) {
            ocrWorkspace.classList.remove('open');
            ocrWorkspace.setAttribute('aria-hidden', 'true');
            ocrWorkspace.hidden = true;
            document.body.classList.remove('workspace-open');
        }
        if (pushState) {
            returnToStudio();
        }
    }

    function openSocialWorkspace(pushState = true) {
        if (ensureSsrWorkspaceDom(socialWorkspace, '/tools/social-media-assistant')) return;
        captureStudioScroll(pushState);
        finishLoading();
        closeAllWorkspaces('social');
        if (socialWorkspace) {
            socialWorkspace.removeAttribute('hidden');
            socialWorkspace.hidden = false;
            socialWorkspace.classList.add('open');
            socialWorkspace.setAttribute('aria-hidden', 'false');
            socialWorkspace.scrollTop = 0;
            const scrollWrap = socialWorkspace.querySelector('.workspace-scroll-wrap, .workspace-content-scroll');
            if (scrollWrap) scrollWrap.scrollTop = 0;
            document.body.classList.add('workspace-open');
            activateWorkspace(socialWorkspace);
            ensureWorkspaceModule('social', socialWorkspace).then(() => window.JEVEXA_SOCIAL?.init?.());
        }
        if (pushState) {
            navigateToRoute('/tools/social-media-assistant');
        }
    }

    function closeSocialWorkspace(pushState = true) {
        if (socialWorkspace) {
            socialWorkspace.classList.remove('open');
            socialWorkspace.setAttribute('aria-hidden', 'true');
            socialWorkspace.hidden = true;
            document.body.classList.remove('workspace-open');
        }
        if (pushState) {
            returnToStudio();
        }
    }

    function openAnalyticsWorkspace(pushState = true) {
        if (ensureSsrWorkspaceDom(analyticsWorkspace, '/tools/business-analytics')) return;
        captureStudioScroll(pushState);
        finishLoading();
        closeAllWorkspaces('analytics');
        if (analyticsWorkspace) {
            analyticsWorkspace.removeAttribute('hidden');
            analyticsWorkspace.hidden = false;
            analyticsWorkspace.classList.add('open');
            analyticsWorkspace.setAttribute('aria-hidden', 'false');
            analyticsWorkspace.scrollTop = 0;
            const scrollWrap = analyticsWorkspace.querySelector('.workspace-scroll-wrap, .workspace-content-scroll');
            if (scrollWrap) scrollWrap.scrollTop = 0;
            document.body.classList.add('workspace-open');
            activateWorkspace(analyticsWorkspace);
            ensureWorkspaceModule('analytics', analyticsWorkspace).then(() => window.JEVEXA_ANALYTICS?.init?.());
        }
        if (pushState) {
            navigateToRoute('/tools/business-analytics');
        }
    }

    function closeAnalyticsWorkspace(pushState = true) {
        if (analyticsWorkspace) {
            analyticsWorkspace.classList.remove('open');
            analyticsWorkspace.setAttribute('aria-hidden', 'true');
            analyticsWorkspace.hidden = true;
            document.body.classList.remove('workspace-open');
        }
        if (pushState) {
            returnToStudio();
        }
    }

    function openTeamAdminWorkspace(pushState = true) {
        if (ensureSsrWorkspaceDom(teamAdminWorkspace, '/tools/team-admin')) return;
        captureStudioScroll(pushState);
        finishLoading();
        closeAllWorkspaces('admin');
        if (teamAdminWorkspace) {
            teamAdminWorkspace.removeAttribute('hidden');
            teamAdminWorkspace.hidden = false;
            teamAdminWorkspace.classList.add('open');
            teamAdminWorkspace.setAttribute('aria-hidden', 'false');
            teamAdminWorkspace.scrollTop = 0;
            const scrollWrap = teamAdminWorkspace.querySelector('.workspace-scroll-wrap, .workspace-content-scroll');
            if (scrollWrap) scrollWrap.scrollTop = 0;
            document.body.classList.add('workspace-open');
            activateWorkspace(teamAdminWorkspace);
            ensureWorkspaceModule('admin', teamAdminWorkspace).then(() => window.JEVEXA_TEAM?.init?.());
        }
        if (pushState) {
            navigateToRoute('/tools/team-admin');
        }
    }

    function closeTeamAdminWorkspace(pushState = true) {
        window.JEVEXA_TEAM?.closeInvite?.();
        if (teamAdminWorkspace) {
            teamAdminWorkspace.classList.remove('open');
            teamAdminWorkspace.setAttribute('aria-hidden', 'true');
            teamAdminWorkspace.hidden = true;
            document.body.classList.remove('workspace-open');
        }
        if (pushState) {
            returnToStudio();
        }
    }

    function openWorkflowsWorkspace(pushState = true) {
        if (ensureSsrWorkspaceDom(workflowsWorkspace, '/tools/workflow-automation')) return;
        captureStudioScroll(pushState);
        finishLoading();
        closeAllWorkspaces('workflows');
        if (workflowsWorkspace) {
            workflowsWorkspace.removeAttribute('hidden');
            workflowsWorkspace.hidden = false;
            workflowsWorkspace.classList.add('open');
            workflowsWorkspace.setAttribute('aria-hidden', 'false');
            workflowsWorkspace.scrollTop = 0;
            const scrollWrap = workflowsWorkspace.querySelector('.workspace-scroll-wrap, .workspace-content-scroll');
            if (scrollWrap) scrollWrap.scrollTop = 0;
            document.body.classList.add('workspace-open');
            activateWorkspace(workflowsWorkspace);
            ensureWorkspaceModule('workflows', workflowsWorkspace).then(() => window.JEVEXA_WORKFLOWS?.init?.());
        }
        if (pushState) {
            navigateToRoute('/tools/workflow-automation');
        }
    }

    function closeWorkflowsWorkspace(pushState = true) {
        window.JEVEXA_WORKFLOWS?.closeExecModal?.();
        window.closeWorkflowExecModal?.();
        if (workflowsWorkspace) {
            workflowsWorkspace.classList.remove('open');
            workflowsWorkspace.setAttribute('aria-hidden', 'true');
            workflowsWorkspace.hidden = true;
            document.body.classList.remove('workspace-open');
        }
        if (pushState) {
            returnToStudio();
        }
    }

    function openDataWorkspace(pushState = true) {
        if (ensureSsrWorkspaceDom(dataWorkspace, '/tools/data-management')) return;
        captureStudioScroll(pushState);
        finishLoading();
        closeAllWorkspaces('data');
        if (dataWorkspace) {
            dataWorkspace.removeAttribute('hidden');
            dataWorkspace.hidden = false;
            dataWorkspace.classList.add('open');
            dataWorkspace.setAttribute('aria-hidden', 'false');
            dataWorkspace.scrollTop = 0;
            const scrollWrap = dataWorkspace.querySelector('.workspace-scroll-wrap, .workspace-content-scroll');
            if (scrollWrap) scrollWrap.scrollTop = 0;
            document.body.classList.add('workspace-open');
            activateWorkspace(dataWorkspace);
            ensureWorkspaceModule('data', dataWorkspace).then(() => window.JEVEXA_DATA_MGMT?.init?.());
        }
        if (pushState) {
            navigateToRoute('/tools/data-management');
        }
    }

    function closeDataWorkspace(pushState = true) {
        if (dataWorkspace) {
            dataWorkspace.classList.remove('open');
            dataWorkspace.setAttribute('aria-hidden', 'true');
            dataWorkspace.hidden = true;
            document.body.classList.remove('workspace-open');
        }
        if (pushState) {
            returnToStudio();
        }
    }

    function returnToStudio(scrollToFeatures = false) {
        const now = Date.now();
        const hasOpenWorkspace = document.body.classList.contains('workspace-open')
            || document.body.classList.contains('chat-modal-open')
            || Boolean(document.querySelector('.tool-workspace.open, #chatbotWindow.open'));
        if (!hasOpenWorkspace && now - lastReturnHandledAt < 250) {
            return;
        }
        lastReturnHandledAt = now;

        if (document.body.dataset.ssrSlim === 'true') {
            clearLastWorkspaceState();
            window.location.assign(scrollToFeatures ? '/#features' : '/');
            return;
        }

        closeAllWorkspaces();
        clearLastWorkspaceState();
        document.body.removeAttribute('data-tool-page');
        ['features', 'how', 'pricing', 'showcase', 'trust', 'reviews', 'faq', 'contact'].forEach(secId => {
            const sec = document.getElementById(secId);
            if (sec) {
                sec.hidden = false;
                sec.removeAttribute('hidden');
            }
        });
        const ssrOverview = document.getElementById('toolSsrOverview');
        if (ssrOverview) ssrOverview.hidden = true;
        // Tool routes replace the hero heading/subtitle server-side (SEO);
        // restore the homepage hero when returning to the studio so a stale
        // tool headline (e.g. "Data Management & Cleanup") does not persist.
        const heroTitle = document.querySelector('.hero-title');
        if (heroTitle && !heroTitle.textContent.includes('Pay for one workspace')) {
            heroTitle.innerHTML = 'Do the work of a team.<br><span class="gradient-text">Pay for one workspace.</span>';
        }
        const heroSubtitle = document.querySelector('.hero-subtitle');
        if (heroSubtitle && !heroSubtitle.textContent.includes('This is JEVEXA working')) {
            heroSubtitle.innerHTML = 'This is JEVEXA working, right here. Pick any of the 10 services — see the result and the exact credit cost. Start free, upgrade from just <strong><span class="jv16-amount" data-charge-plan="lite" data-price-usd-monthly="5">$5</span>/month</strong>.';
        }
        if (!document.getElementById('loginModal')?.classList.contains('open')) {
            getAndClearPendingServiceIntent();
        }
        const currentPath = window.location.pathname;
        const currentHash = window.location.hash;
        if (currentPath.startsWith('/tools') || currentHash.startsWith('#/tools') || currentHash === '#chatbot' || currentHash === '#chatTool' || currentHash.endsWith('Tool')) {
            try {
                window.history.pushState(null, '', '/');
            } catch (_) {
                window.location.hash = '';
            }
        }
        updateClientSeoForRoute('/');
        document.body.classList.remove('workspace-open', 'chat-modal-open', 'modal-open', 'drawer-open');
        document.body.style.removeProperty('top');
        document.body.style.removeProperty('overflow');
        document.documentElement.style.removeProperty('overflow');

        if (typeof window.__jevexaSavedStudioScrollY === 'number') {
            const restoreY = window.__jevexaSavedStudioScrollY;
            window.__jevexaSavedStudioScrollY = null;
            const jumpToSaved = () => {
                try {
                    window.scrollTo({ top: restoreY, left: 0, behavior: 'instant' });
                } catch (_) {
                    window.scrollTo(0, restoreY);
                }
            };
            try {
                jumpToSaved();
                requestAnimationFrame(jumpToSaved);
            } catch (_) {}
            return;
        }

        if (scrollToFeatures) {
            const featuresSec = document.getElementById('features') || document.querySelector('.hero');
            if (featuresSec) {
                try {
                    const targetTop = Math.max(0, Math.round(featuresSec.getBoundingClientRect().top + window.scrollY - 96));
                    window.scrollTo({ top: targetTop, left: 0, behavior: 'auto' });
                } catch (_) {}
            }
        }
    }
    window.returnToStudio = returnToStudio;

    // Routing Manager
    function navigateToRoute(route) {
        updateClientSeoForRoute(route);
        const currentPath = window.location.pathname;
        const currentHash = window.location.hash;
        if (currentPath !== route && currentHash !== '#' + route) {
            try {
                window.history.pushState({ route }, '', route);
            } catch (_) {
                window.location.hash = '#' + route;
            }
        }
    }

    function handleCurrentRoute() {
        clearLastWorkspaceState();
        const path = window.location.pathname;
        const hash = window.location.hash;
        const cleanPath = path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
        const cleanHash = hash.length > 1 && hash.endsWith('/') ? hash.slice(0, -1) : hash;
        const searchParams = new URLSearchParams(window.location.search || '');
        const explicitToolParam = (searchParams.get('tool') || searchParams.get('workspace') || '').trim().toLowerCase();
        const aliasMap = {
            'ai-chatbot': 'chatbot',
            'chat': 'chatbot',
            'content': 'content-generator',
            'ocr': 'ocr',
            'ocr-extractor': 'ocr',
            'social': 'social',
            'social-media-assistant': 'social',
            'analytics': 'analytics',
            'business-analytics': 'analytics',
            'team': 'admin',
            'team-admin': 'admin',
            'workflows': 'workflows',
            'workflow-automation': 'workflows',
            'data': 'data',
            'data-management': 'data',
            'crm': 'crm',
            'mini-crm': 'crm',
            'outreach': 'email-outreach',
            'outreach-generator': 'email-outreach'
        };
        updateClientSeoForRoute(cleanPath);

        if (cleanPath === '/login' || cleanHash === '#login') {
            if (!currentUser) {
                openAuthModal('login');
            } else if (!document.querySelector('[data-auth-entry]')) {
                try { window.history.replaceState(null, '', '/'); } catch (_) {}
            }
            return;
        }
        if (cleanPath === '/signup' || cleanHash === '#signup') {
            if (!currentUser) {
                openAuthModal('signup');
            } else if (!document.querySelector('[data-auth-entry]')) {
                try { window.history.replaceState(null, '', '/'); } catch (_) {}
            }
            return;
        }
        if (cleanPath === '/forgot-password' || cleanHash === '#forgot-password') {
            if (!currentUser) {
                openAuthModal('forgot');
            } else if (!document.querySelector('[data-auth-entry]')) {
                try { window.history.replaceState(null, '', '/'); } catch (_) {}
            }
            return;
        }
        if (cleanPath === '/reset-password' || cleanHash === '#reset-password') {
            if (currentUser || initialAuthUrlState.hasRecovery) {
                openPasswordRecoveryView();
            } else {
                openAuthModal('forgot');
            }
            return;
        }

        if (cleanPath === '/pricing' || cleanHash === '#pricing') {
            const pricingEl = document.getElementById('pricing');
            if (pricingEl) {
                closeAllWorkspaces();
                closeChatWorkspace(false);
                closeContentWorkspace(false);
                closeCrmWorkspace(false);
                closeOutreachWorkspace(false);
                setTimeout(() => {
                    pricingEl.scrollIntoView({ behavior: 'smooth' });
                }, 50);
                return;
            }
        }

        if (cleanPath === '/tools/ai-chatbot' || cleanPath === '/tools/ai-chat' || cleanPath === '/tools/chatbot' || cleanHash === '#/tools/ai-chatbot' || cleanHash === '#/tools/ai-chat' || cleanHash === '#/tools/chatbot' || cleanHash === '#chatbot' || cleanHash === '#chatbotWindow' || cleanHash === '#chatTool') {
            openChatWorkspace(false);
            return;
        } else if (cleanPath === '/tools/content-generator' || cleanPath === '/tools/content' || cleanHash === '#/tools/content-generator' || cleanHash === '#/tools/content' || cleanHash === '#contentWorkspace' || cleanHash === '#contentTool') {
            openContentWorkspace(false);
            return;
        } else if (cleanPath === '/tools/mini-crm' || cleanPath === '/tools/crm' || cleanHash === '#/tools/mini-crm' || cleanHash === '#/tools/crm' || cleanHash === '#crmWorkspace' || cleanHash === '#crmTool') {
            openExactServiceWorkspace('crm', false);
            return;
        } else if (cleanPath === '/tools/outreach-generator' || cleanPath === '/tools/outreach' || cleanPath === '/tools/email-outreach' || cleanHash === '#/tools/outreach-generator' || cleanHash === '#/tools/outreach' || cleanHash === '#/tools/email-outreach' || cleanHash === '#outreachWorkspace' || cleanHash === '#outreachTool') {
            openExactServiceWorkspace('outreach', false);
            return;
        } else if (cleanPath === '/tools/ocr-extractor' || cleanPath === '/tools/ocr' || cleanPath === '/tools/document-ocr' || cleanHash === '#/tools/ocr-extractor' || cleanHash === '#/tools/ocr' || cleanHash === '#/tools/document-ocr' || cleanHash === '#ocrWorkspace' || cleanHash === '#ocrTool') {
            openOcrWorkspace(false);
            return;
        } else if (cleanPath === '/tools/social-media-assistant' || cleanPath === '/tools/social' || cleanHash === '#/tools/social-media-assistant' || cleanHash === '#/tools/social' || cleanHash === '#socialWorkspace' || cleanHash === '#socialTool') {
            openSocialWorkspace(false);
            return;
        } else if (cleanPath === '/tools/business-analytics' || cleanPath === '/tools/analytics' || cleanHash === '#/tools/business-analytics' || cleanHash === '#/tools/analytics' || cleanHash === '#analyticsWorkspace' || cleanHash === '#analyticsTool') {
            openAnalyticsWorkspace(false);
            return;
        } else if (cleanPath === '/tools/team-admin' || cleanPath === '/tools/admin' || cleanPath === '/tools/team' || cleanHash === '#/tools/team-admin' || cleanHash === '#/tools/admin' || cleanHash === '#/tools/team' || cleanHash === '#teamAdminWorkspace' || cleanHash === '#teamTool') {
            openExactServiceWorkspace('admin', false);
            return;
        } else if (cleanPath === '/tools/workflow-automation' || cleanPath === '/tools/workflows' || cleanHash === '#/tools/workflow-automation' || cleanHash === '#/tools/workflows' || cleanHash === '#workflowsWorkspace' || cleanHash === '#workflowsTool') {
            openExactServiceWorkspace('workflows', false);
            return;
        } else if (cleanPath === '/tools/data-management' || cleanPath === '/tools/data' || cleanHash === '#/tools/data-management' || cleanHash === '#/tools/data' || cleanHash === '#dataWorkspace' || cleanHash === '#dataTool') {
            openDataWorkspace(false);
            return;
        } else if (cleanPath.startsWith('/tools/') || cleanHash.startsWith('#/tools/')) {
            const rawId = cleanPath.replace(/^\/tools\//, '') || cleanHash.replace(/^#\/tools\//, '');
            const toolId = aliasMap[rawId] || rawId;
            const tool = toolsConfig.find(t => t.id === toolId || t.route === cleanPath || t.route === cleanHash.replace(/^#/, ''));
            if (tool) {
                openExactServiceWorkspace(tool.id, false);
            } else {
                returnToStudio();
            }
            return;
        }

        if ((cleanPath === '/' || cleanPath === '') && explicitToolParam) {
            const resolvedToolId = aliasMap[explicitToolParam] || explicitToolParam;
            if (openExactServiceWorkspace(resolvedToolId, false)) {
                return;
            }
        }

        // Section anchor (e.g. #how, #contact, #pricing, #features, #faq, #showcase, #home)
        if (hash && hash !== '#' && !hash.startsWith('#/tools')) {
            const rawTargetId = hash.replace(/^#/, '');
            const targetId = rawTargetId === 'process' ? 'how' : rawTargetId;
            const workspaceIds = ['chatbotWindow', 'contentWorkspace', 'ocrWorkspace', 'socialWorkspace', 'analyticsWorkspace', 'teamAdminWorkspace', 'workflowsWorkspace', 'dataWorkspace', 'crmWorkspace', 'outreachWorkspace', 'chatTool', 'contentTool', 'ocrTool', 'socialTool', 'analyticsTool', 'teamTool', 'workflowsTool', 'dataTool', 'crmTool', 'outreachTool'];
            if (workspaceIds.includes(targetId)) {
                return;
            }
            const resolvedTargetId = targetId === 'reviews' && !document.getElementById('reviews') ? 'showcase' : targetId;
            const targetEl = document.getElementById(resolvedTargetId);
            if (targetEl) {
                closeAllWorkspaces();
                if (path.startsWith('/tools')) {
                    try {
                        window.history.replaceState(null, '', '/' + hash);
                    } catch (_) {}
                }
                setTimeout(() => {
                    targetEl.scrollIntoView({ behavior: 'auto' });
                }, 50);
                return;
            }
        }

        // Normal studio / landing page route (or browser Back to '/'): keep all workspaces closed
        if (cleanPath === '/' || cleanPath === '' || cleanPath === '/index.html') {
            closeAllWorkspaces();
        }
    }

    // Expose Global Studio API
    window.JEVEXA_STUDIO = {
        openChat: () => openChatWorkspace(true),
        openContent: () => openContentWorkspace(true),
        openCrm: () => openCrmWorkspace(true),
        openOutreach: (lead) => openOutreachWorkspace(true, lead),
        openOcr: () => openOcrWorkspace(true),
        openSocial: () => openSocialWorkspace(true),
        openAnalytics: () => openAnalyticsWorkspace(true),
        openTeamAdmin: () => openTeamAdminWorkspace(true),
        openWorkflows: () => openWorkflowsWorkspace(true),
        openData: () => openDataWorkspace(true),
        closeWorkspaces: returnToStudio,
        tools: toolsConfig
    };

    // Non-blocking sign-in prompt for the 4 free sign-in tools. The tool card
    // (name, description, feature list) stays visible; the Create Account
    // dialog opens only when the visitor clicks the prompt's CTA.
    function showGatedToolSignInPrompt(serviceKey, displayName) {
        storePendingServiceIntent(serviceKey);
        document.querySelectorAll('.gated-tool-prompt').forEach(el => el.remove());
        const configId = serviceKey === 'outreach' ? 'email-outreach' : serviceKey;
        const tool = toolsConfig.find(t => t.id === configId);
        const prompt = document.createElement('div');
        prompt.className = 'gated-tool-prompt';
        prompt.setAttribute('role', 'status');
        prompt.setAttribute('aria-live', 'polite');
        prompt.tabIndex = -1;
        const heading = document.createElement('strong');
        heading.className = 'gated-tool-prompt-title';
        heading.textContent = `${displayName} — free sign-in required`;
        const body = document.createElement('p');
        body.className = 'gated-tool-prompt-text';
        body.textContent = `${tool?.tagline ? tool.tagline + ' ' : ''}Sign in free (100 welcome credits) to use this workspace. You can keep browsing — nothing opens until you choose.`;
        const actions = document.createElement('div');
        actions.className = 'gated-tool-prompt-actions';
        const cta = document.createElement('button');
        cta.type = 'button';
        cta.className = 'gated-tool-prompt-cta';
        cta.textContent = 'Sign in / Create free account';
        cta.addEventListener('click', () => {
            storePendingServiceIntent(serviceKey);
            openAuthModal?.('login');
        });
        const dismiss = document.createElement('button');
        dismiss.type = 'button';
        dismiss.className = 'gated-tool-prompt-dismiss';
        dismiss.textContent = 'Not now';
        dismiss.addEventListener('click', () => { try { sessionStorage.setItem('jevexa_gate_dismissed_' + serviceKey, '1'); } catch {} prompt.remove(); });
        actions.append(cta, dismiss);
        prompt.append(heading, body, actions);
        // Clicks inside the prompt must not re-trigger the feature card.
        prompt.addEventListener('click', event => event.stopPropagation());
        // Placement priority (live defect + M5): the prompt must be visible
        // where the user actually is, and must never float over page text.
        // 1) Inside the open workspace/chat dialog (clicked from its sidebar
        //    rail, the old card placement rendered behind the dialog).
        // 2) Inside the tool page SSR overview (guest deep-link).
        // 3) Inside the homepage feature card.
        // 4) In-flow at the top of main content (never position:fixed).
        const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        const openDialog = document.querySelector(
            '.tool-workspace.open:not([hidden]), #chatbotWindow.open:not([hidden])'
        );
        const ssrOverview = document.getElementById('toolSsrOverview');
        const card = document.querySelector(`.feature-card[data-service-id="${serviceKey}"]`);
        if (openDialog) {
            prompt.classList.add('gated-tool-prompt--in-workspace');
            prompt.style.margin = '16px';
            const scrollWrap = openDialog.querySelector(
                ':scope > .workspace-scroll-wrap, :scope > .workspace-content-scroll'
            );
            const chatMain = openDialog.querySelector('.chat-main');
            if (scrollWrap) {
                scrollWrap.prepend(prompt);
                scrollWrap.scrollTop = 0;
            } else if (chatMain) {
                const chatHeader = chatMain.querySelector('.chatbot-header');
                if (chatHeader) chatHeader.after(prompt);
                else chatMain.prepend(prompt);
            } else {
                openDialog.prepend(prompt);
            }
            prompt.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'nearest' });
        } else if (ssrOverview && !ssrOverview.hidden) {
            prompt.classList.add('gated-tool-prompt--in-overview');
            ssrOverview.appendChild(prompt);
            prompt.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
        } else if (card) {
            card.appendChild(prompt);
            const rect = card.getBoundingClientRect();
            if (rect.top < 0 || rect.bottom > window.innerHeight) {
                card.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
            }
        } else {
            prompt.classList.add('gated-tool-prompt--in-flow');
            const host = document.querySelector('main, .hero, #features') || document.body;
            host.prepend(prompt);
            prompt.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
        }
        prompt.focus({ preventScroll: true });
    }

    // Define unified openExactServiceWorkspace in Studio scope and expose on window
    function openExactServiceWorkspace(serviceKey, pushState = true) {
        const key = String(serviceKey || '').toLowerCase().trim();
        switch (key) {
            case '01':
            case 'chatbot':
            case 'ai-chatbot':
            case 'ai-chat':
            case 'chat':
                openChatWorkspace(pushState);
                break;
            case '02':
            case 'content':
            case 'content-generator':
                openContentWorkspace(pushState);
                break;
            case '03':
            case 'ocr':
            case 'document-ocr':
                openOcrWorkspace(pushState);
                break;
            case '04':
            case 'social':
            case 'social-assistant':
                openSocialWorkspace(pushState);
                break;
            case '05':
            case 'analytics':
            case 'business-analytics':
                openAnalyticsWorkspace(pushState);
                break;
            case '06':
            case 'admin':
            case 'team':
            case 'team-admin':
                if (!currentUser) {
                    showGatedToolSignInPrompt('admin', 'Team Admin');
                    return false;
                }
                openTeamAdminWorkspace(pushState);
                break;
            case '07':
            case 'workflows':
            case 'workflow-automation':
                if (!currentUser) {
                    showGatedToolSignInPrompt('workflows', 'Workflow Automation');
                    return false;
                }
                openWorkflowsWorkspace(pushState);
                break;
            case '08':
            case 'data':
            case 'data-management':
                openDataWorkspace(pushState);
                break;
            case '09':
            case 'crm':
            case 'mini-crm':
                if (!currentUser) {
                    showGatedToolSignInPrompt('crm', 'Mini CRM');
                    return false;
                }
                openCrmWorkspace(pushState);
                break;
            case '10':
            case 'outreach':
            case 'email-outreach':
                if (!currentUser) {
                    showGatedToolSignInPrompt('outreach', 'Email & Outreach AI');
                    return false;
                }
                openOutreachWorkspace(pushState);
                break;
            default:
                return false;
        }
        return true;
    }
    window.openExactServiceWorkspace = openExactServiceWorkspace;

    // ======================================================================
    // FLAGSHIP APP SHELL (Phase 3+4) — presentation + navigation wiring only.
    // Injects an app rail + breadcrumb into each tool workspace and a
    // dashboard overview on the studio page. Every action routes through the
    // existing openExactServiceWorkspace / returnToStudio / settings / auth /
    // support flows; credits and plan are mirrored from #creditsCount and
    // localStorage, never invented. All injection is guarded + idempotent.
    // ======================================================================
    const JV_SHELL_WORKSPACES = [
        { id: 'contentWorkspace', key: 'content', label: 'Content', fullLabel: 'Content Generation' },
        { id: 'ocrWorkspace', key: 'ocr', label: 'OCR', fullLabel: 'Document AI & OCR' },
        { id: 'socialWorkspace', key: 'social', label: 'Social', fullLabel: 'Social Media Assistant' },
        { id: 'analyticsWorkspace', key: 'analytics', label: 'Analytics', fullLabel: 'Business Analytics' },
        { id: 'dataWorkspace', key: 'data', label: 'Data', fullLabel: 'Data Management' },
        { id: 'crmWorkspace', key: 'crm', label: 'CRM', fullLabel: 'Mini CRM', locked: true },
        { id: 'outreachWorkspace', key: 'outreach', label: 'Email Outreach', fullLabel: 'Email & Outreach AI', locked: true },
        { id: 'teamAdminWorkspace', key: 'admin', label: 'Team Admin', fullLabel: 'Team Admin', locked: true },
        { id: 'workflowsWorkspace', key: 'workflows', label: 'Workflows', fullLabel: 'Workflow Automation', locked: true }
    ];
    const JV_RAIL_GROUPS = [
        { label: 'Main', links: [
            { key: 'overview', label: 'Overview', icon: 'fas fa-house' },
            { key: 'chatbot', label: 'AI Assistant', icon: 'fas fa-comments' },
            { key: 'tools', label: 'AI Tools', icon: 'fas fa-shapes' }
        ] },
        { label: 'Tools', links: [
            { key: 'content', label: 'Content', icon: 'fas fa-pen-nib' },
            { key: 'ocr', label: 'OCR', icon: 'fas fa-file-lines' },
            { key: 'social', label: 'Social', icon: 'fas fa-hashtag' },
            { key: 'analytics', label: 'Analytics', icon: 'fas fa-chart-line' },
            { key: 'data', label: 'Data', icon: 'fas fa-database' },
            { key: 'crm', label: 'CRM', icon: 'fas fa-address-book', locked: true },
            { key: 'outreach', label: 'Email Outreach', icon: 'fas fa-envelope-open-text', locked: true },
            { key: 'admin', label: 'Team Admin', icon: 'fas fa-users-gear', locked: true },
            { key: 'workflows', label: 'Workflows', icon: 'fas fa-diagram-project', locked: true }
        ] },
        { label: 'Account', links: [
            { key: 'wallet', label: 'Credit Wallet & Billing', icon: 'fas fa-wallet' },
            { key: 'settings', label: 'Settings', icon: 'fas fa-gear' },
            { key: 'support', label: 'Help & Support', icon: 'fas fa-headset' }
        ] }
    ];
    const JV_LOCKED_KEYS = new Set(JV_RAIL_GROUPS.flatMap(group => group.links.filter(link => link.locked).map(link => link.key)));

    function jvShellSignedIn() {
        return typeof currentUser !== 'undefined' && Boolean(currentUser);
    }

    function jvShellStored(key) {
        try { return localStorage.getItem(key); } catch (_) { return null; }
    }

    function jvShellPlanLabel() {
        const raw = String(jvShellStored('jevexa_persisted_plan') || '').trim().toLowerCase();
        if (!/^[a-z][a-z0-9 _-]{0,24}$/.test(raw)) return null;
        return raw.replace(/[-_]+/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase());
    }

    function jvShellCreditsText() {
        const headerText = document.getElementById('creditsCount')?.textContent?.trim() || '';
        if (headerText && headerText !== '—' && headerText !== '…' && headerText !== '...') return headerText;
        const persisted = String(jvShellStored('jevexa_persisted_credits') || '').trim();
        return /^\d+(?:\.\d+)?$/.test(persisted) ? persisted : null;
    }

    function jvShellScrollTo(element) {
        if (!element) return;
        window.setTimeout(() => {
            try {
                const top = Math.max(0, Math.round(element.getBoundingClientRect().top + window.scrollY - 96));
                window.scrollTo({ top, left: 0, behavior: 'auto' });
            } catch (_) {}
        }, 60);
    }

    // Single navigation dispatcher shared by rail links, breadcrumb and
    // overview quick actions. Tool keys go through openExactServiceWorkspace
    // so the existing guest sign-in gate fires for locked tools.
    function jvShellNavigate(key) {
        try {
            switch (key) {
                case 'overview':
                    returnToStudio(false);
                    jvShellScrollTo(document.getElementById('jvOverview'));
                    break;
                case 'tools':
                    returnToStudio(true);
                    // returnToStudio restores saved scroll before honouring
                    // scrollToFeatures, so land on #features explicitly.
                    jvShellScrollTo(document.getElementById('features'));
                    break;
                case 'wallet':
                    if (jvShellSignedIn()) {
                        openSettingsView(currentUser);
                        document.querySelector('#settingsPanel [data-settings-section="credits"]')?.click();
                    } else if (typeof openAuthModal === 'function') {
                        openAuthModal('signup');
                    }
                    break;
                case 'settings':
                    if (jvShellSignedIn()) openSettingsView(currentUser);
                    else if (typeof openLogin === 'function') openLogin();
                    else if (typeof openAuthModal === 'function') openAuthModal('login');
                    break;
                case 'support':
                    if (typeof openJevexaSupport === 'function') openJevexaSupport();
                    break;
                default:
                    openExactServiceWorkspace(key, true);
                    break;
            }
        } catch (_) { /* navigation must never break the workspace */ }
    }

    function jvShellEl(tag, className, text) {
        const element = document.createElement(tag);
        if (className) element.className = className;
        if (text != null) element.textContent = text;
        return element;
    }

    function jvShellBuildRail(workspaceMeta) {
        const rail = jvShellEl('nav', 'jv-app-rail');
        rail.setAttribute('aria-label', 'JEVEXA Studio navigation');

        const brand = jvShellEl('div', 'jv-rail-brand');
        brand.append(
            jvShellEl('span', 'jv-rail-brand-mark', 'J'),
            jvShellEl('span', 'jv-rail-brand-text', 'JEVEXA Studio')
        );
        rail.appendChild(brand);

        const searchWrap = jvShellEl('div', 'jv-rail-search-wrap');
        const search = jvShellEl('input', 'jv-rail-search');
        search.type = 'search';
        search.placeholder = 'Search tools…';
        search.setAttribute('aria-label', 'Search studio navigation');
        search.autocomplete = 'off';
        searchWrap.appendChild(search);
        rail.appendChild(searchWrap);

        JV_RAIL_GROUPS.forEach(group => {
            const groupEl = jvShellEl('div', 'jv-rail-group');
            groupEl.dataset.jvRailGroup = group.label.toLowerCase();
            groupEl.appendChild(jvShellEl('p', 'jv-rail-group-label', group.label));
            group.links.forEach(link => {
                const button = jvShellEl('button', 'jv-rail-link');
                button.type = 'button';
                button.dataset.jvNav = link.key;
                const icon = jvShellEl('i', `jv-rail-link-icon ${link.icon}`);
                icon.setAttribute('aria-hidden', 'true');
                button.append(icon, jvShellEl('span', 'jv-rail-link-label', link.label));
                if (link.locked) {
                    const lock = jvShellEl('i', 'jv-rail-lock fas fa-lock');
                    lock.setAttribute('aria-hidden', 'true');
                    lock.hidden = true;
                    button.appendChild(lock);
                }
                if (link.key === workspaceMeta.key) {
                    button.classList.add('is-active');
                    button.setAttribute('aria-current', 'page');
                }
                groupEl.appendChild(button);
            });
            rail.appendChild(groupEl);
        });

        const wallet = jvShellEl('button', 'jv-rail-wallet');
        wallet.type = 'button';
        wallet.dataset.jvNav = 'wallet';
        wallet.append(
            jvShellEl('span', 'jv-rail-wallet-label', 'Credit wallet'),
            jvShellEl('strong', 'jv-rail-wallet-value', '—'),
            jvShellEl('span', 'jv-rail-wallet-plan', '')
        );
        rail.appendChild(wallet);

        const collapse = jvShellEl('button', 'jv-rail-collapse');
        collapse.type = 'button';
        collapse.title = 'Collapse navigation';
        collapse.setAttribute('aria-label', 'Collapse navigation');
        const collapseIcon = jvShellEl('i', 'fas fa-angles-left');
        collapseIcon.setAttribute('aria-hidden', 'true');
        collapse.append(collapseIcon, jvShellEl('span', 'jv-rail-collapse-label', 'Collapse'));
        rail.appendChild(collapse);

        search.addEventListener('input', () => {
            const query = search.value.trim().toLowerCase();
            rail.querySelectorAll('.jv-rail-group').forEach(groupEl => {
                let visible = 0;
                groupEl.querySelectorAll('.jv-rail-link').forEach(linkEl => {
                    const match = !query || linkEl.textContent.toLowerCase().includes(query);
                    linkEl.hidden = !match;
                    if (match) visible += 1;
                });
                groupEl.hidden = visible === 0;
            });
        });
        search.addEventListener('keydown', event => {
            if (event.key === 'Enter') {
                event.preventDefault();
                rail.querySelector('.jv-rail-link:not([hidden])')?.click();
            } else if (event.key === 'Escape' && search.value) {
                // Clear the filter instead of letting the workspace Escape
                // handler close the tool.
                event.preventDefault();
                event.stopPropagation();
                search.value = '';
                search.dispatchEvent(new Event('input', { bubbles: true }));
            }
        });

        rail.addEventListener('click', event => {
            const collapseButton = event.target.closest?.('.jv-rail-collapse');
            if (collapseButton) {
                const collapsed = document.body.classList.toggle('jv-rail-collapsed');
                try { localStorage.setItem('jevexa_rail_collapsed', String(collapsed)); } catch (_) {}
                jvShellSyncCollapse();
                return;
            }
            const navButton = event.target.closest?.('[data-jv-nav]');
            if (navButton) jvShellNavigate(navButton.dataset.jvNav);
        });

        return rail;
    }

    function jvShellBuildBreadcrumb(workspaceMeta) {
        const breadcrumb = jvShellEl('nav', 'jv-breadcrumb');
        breadcrumb.setAttribute('aria-label', 'Breadcrumb');
        const root = jvShellEl('button', 'jv-breadcrumb-link', 'Studio');
        root.type = 'button';
        root.dataset.jvNav = 'overview';
        const separator = jvShellEl('span', 'jv-breadcrumb-sep', '/');
        separator.setAttribute('aria-hidden', 'true');
        const current = jvShellEl('span', 'jv-breadcrumb-current', workspaceMeta.fullLabel);
        current.setAttribute('aria-current', 'page');
        breadcrumb.append(root, separator, current);
        breadcrumb.addEventListener('click', event => {
            const navButton = event.target.closest?.('[data-jv-nav]');
            if (navButton) jvShellNavigate(navButton.dataset.jvNav);
        });
        return breadcrumb;
    }

    function jvShellBuildOverview() {
        if (document.getElementById('jvOverview')) return;
        const trustStrip = document.querySelector('.flagship-trust-strip');
        const features = document.getElementById('features');
        if (!trustStrip && !(features && document.querySelector('.tool-workspace'))) return;

        const section = jvShellEl('section', 'jv-overview');
        section.id = 'jvOverview';
        section.setAttribute('aria-labelledby', 'jvOverviewTitle');

        const head = jvShellEl('div', 'jv-overview-head');
        const title = jvShellEl('h2', 'jv-overview-title', 'Your AI workspace');
        title.id = 'jvOverviewTitle';
        const cta = jvShellEl('button', 'jv-overview-cta', 'Create free account — 100 welcome credits');
        cta.type = 'button';
        cta.dataset.jvNav = 'wallet';
        head.append(
            jvShellEl('p', 'jv-overview-eyebrow', 'JEVEXA Studio'),
            title,
            jvShellEl('p', 'jv-overview-sub', ''),
            cta
        );
        section.appendChild(head);

        const cards = jvShellEl('div', 'jv-overview-cards');
        const cardSpecs = [
            { key: 'credits', label: 'Credit balance', valueClass: 'jv-overview-credits', noteClass: 'jv-overview-credits-note' },
            { key: 'plan', label: 'Current plan', valueClass: 'jv-overview-plan', noteClass: 'jv-overview-plan-note' },
            { key: 'tools', label: 'Tools available', valueClass: 'jv-overview-tools', noteClass: 'jv-overview-tools-note', value: '10 tools', note: '6 guest · 4 sign-in' }
        ];
        cardSpecs.forEach(spec => {
            const card = jvShellEl('div', `jv-overview-card jv-overview-card-${spec.key}`);
            card.append(
                jvShellEl('span', 'jv-overview-card-label', spec.label),
                jvShellEl('strong', `jv-overview-card-value ${spec.valueClass}`, spec.value || '—'),
                jvShellEl('span', `jv-overview-card-note ${spec.noteClass}`, spec.note || '')
            );
            cards.appendChild(card);
        });
        section.appendChild(cards);

        const quickActions = jvShellEl('div', 'jv-quick-actions');
        quickActions.setAttribute('role', 'group');
        quickActions.setAttribute('aria-label', 'Quick actions');
        [
            { key: 'chatbot', label: 'AI Assistant', icon: 'fas fa-comments' },
            { key: 'content', label: 'Content', icon: 'fas fa-pen-nib' },
            { key: 'social', label: 'Social', icon: 'fas fa-hashtag' },
            { key: 'analytics', label: 'Analytics', icon: 'fas fa-chart-line' },
            { key: 'settings', label: 'Settings', icon: 'fas fa-gear', authOnly: true },
            { key: 'wallet', label: 'Credit Wallet & Billing', icon: 'fas fa-wallet', authOnly: true }
        ].forEach(action => {
            const button = jvShellEl('button', 'jv-quick-action');
            button.type = 'button';
            button.dataset.jvNav = action.key;
            if (action.authOnly) button.dataset.jvAuthOnly = 'true';
            const icon = jvShellEl('i', action.icon);
            icon.setAttribute('aria-hidden', 'true');
            button.append(icon, jvShellEl('span', 'jv-quick-action-label', action.label));
            quickActions.appendChild(button);
        });
        section.appendChild(quickActions);

        section.addEventListener('click', event => {
            const navButton = event.target.closest?.('[data-jv-nav]');
            if (navButton) jvShellNavigate(navButton.dataset.jvNav);
        });

        if (trustStrip) trustStrip.after(section);
        else features.before(section);
    }

    function jvShellSyncCollapse() {
        const collapsed = document.body.classList.contains('jv-rail-collapsed');
        document.querySelectorAll('.jv-rail-collapse').forEach(button => {
            button.setAttribute('aria-expanded', String(!collapsed));
            button.setAttribute('aria-label', collapsed ? 'Expand navigation' : 'Collapse navigation');
            button.title = collapsed ? 'Expand navigation' : 'Collapse navigation';
        });
    }

    // Mirror real auth / credit / plan state into rail + overview. Text-only
    // updates; safe to call repeatedly and for guests.
    function jvShellSync() {
        try {
            const signedIn = jvShellSignedIn();
            const credits = signedIn ? jvShellCreditsText() : null;
            const plan = signedIn ? (jvShellPlanLabel() || 'Free') : null;

            document.querySelectorAll('.jv-rail-wallet').forEach(wallet => {
                wallet.classList.toggle('is-guest', !signedIn);
                const value = wallet.querySelector('.jv-rail-wallet-value');
                const planEl = wallet.querySelector('.jv-rail-wallet-plan');
                if (value) value.textContent = credits || '—';
                if (planEl) planEl.textContent = signedIn ? `${plan} plan` : 'Guest — sign in free';
            });

            document.querySelectorAll('.jv-rail-link[data-jv-nav]').forEach(linkEl => {
                const locked = JV_LOCKED_KEYS.has(linkEl.dataset.jvNav) && !signedIn;
                linkEl.classList.toggle('is-locked', locked);
                const lock = linkEl.querySelector('.jv-rail-lock');
                if (lock) lock.hidden = !locked;
                const label = linkEl.querySelector('.jv-rail-link-label')?.textContent || '';
                const iconOnlyRail = document.body.classList.contains('jv-rail-collapsed') || window.matchMedia('(max-width:1024px)').matches;
                if (iconOnlyRail) linkEl.title = locked ? `${label} — free sign-in required` : label;
                else linkEl.removeAttribute('title');
                if (locked) linkEl.setAttribute('aria-label', `${label} (free sign-in required)`);
                else linkEl.removeAttribute('aria-label');
            });

            const overview = document.getElementById('jvOverview');
            if (overview) {
                const title = overview.querySelector('.jv-overview-title');
                const sub = overview.querySelector('.jv-overview-sub');
                const cta = overview.querySelector('.jv-overview-cta');
                if (signedIn) {
                    const name = typeof getUserName === 'function' ? getUserName(currentUser) : '';
                    const firstName = name && name !== 'User' ? name.trim().split(/\s+/)[0] : '';
                    if (title) title.textContent = firstName ? `Welcome back, ${firstName}` : 'Welcome back';
                    if (sub) sub.textContent = 'Your AI workspace — pick a tool, or check your credit wallet and plan.';
                } else {
                    if (title) title.textContent = 'Your AI workspace';
                    if (sub) sub.textContent = 'Try 6 tools right away with no sign-in, or create a free account for 100 welcome credits and all 10 tools.';
                }
                if (cta) cta.hidden = signedIn;

                const creditsValue = overview.querySelector('.jv-overview-credits');
                const creditsNote = overview.querySelector('.jv-overview-credits-note');
                if (creditsValue) creditsValue.textContent = credits || '—';
                if (creditsNote) creditsNote.textContent = signedIn ? 'Credits remaining in your wallet.' : 'Sign in to see your wallet.';

                const planValue = overview.querySelector('.jv-overview-plan');
                const planNote = overview.querySelector('.jv-overview-plan-note');
                if (planValue) planValue.textContent = signedIn ? plan : 'Guest';
                if (planNote) planNote.textContent = signedIn
                    ? 'Manage your subscription from Settings → Credits & Usage.'
                    : 'Free account includes 100 welcome credits.';

                overview.querySelectorAll('[data-jv-auth-only]').forEach(button => {
                    button.hidden = !signedIn;
                });
            }
            jvShellSyncCollapse();
        } catch (_) { /* shell sync must never break the page */ }
    }

    function jvShellInit() {
        try {
            if (jvShellStored('jevexa_rail_collapsed') === 'true') {
                document.body.classList.add('jv-rail-collapsed');
            }
            JV_SHELL_WORKSPACES.forEach(meta => {
                const workspace = document.getElementById(meta.id);
                if (!workspace) return;
                if (!workspace.querySelector(':scope > .jv-app-rail')) {
                    workspace.prepend(jvShellBuildRail(meta));
                }
                if (!workspace.querySelector('.jv-breadcrumb')) {
                    const header = workspace.querySelector('.workspace-header, .workspace-top-bar');
                    const breadcrumb = jvShellBuildBreadcrumb(meta);
                    if (header) header.prepend(breadcrumb);
                    else workspace.querySelector(':scope > .jv-app-rail')?.after(breadcrumb);
                }
            });
            jvShellBuildOverview();
            jvShellSync();
        } catch (_) { /* app shell is progressive enhancement only */ }
    }

    jvShellInit();
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', jvShellInit, { once: true });
    }
    window.addEventListener('jevexa:auth-changed', jvShellSync);
    window.addEventListener('jevexa:credits-updated', jvShellSync);
    window.addEventListener('storage', event => {
        if (['jevexa_persisted_credits', 'jevexa_persisted_plan', 'jevexa_persisted_session'].includes(event.key)) {
            jvShellSync();
        } else if (event.key === 'jevexa_rail_collapsed') {
            document.body.classList.toggle('jv-rail-collapsed', event.newValue === 'true');
            jvShellSyncCollapse();
        }
    });
    const jvShellCreditsCount = document.getElementById('creditsCount');
    if (jvShellCreditsCount && typeof MutationObserver === 'function') {
        let jvShellSyncQueued = false;
        new MutationObserver(() => {
            if (jvShellSyncQueued) return;
            jvShellSyncQueued = true;
            requestAnimationFrame(() => { jvShellSyncQueued = false; jvShellSync(); });
        }).observe(jvShellCreditsCount, { characterData: true, childList: true, subtree: true });
    }
    // Light text-only resync catches same-tab plan changes that arrive
    // without an auth/credit event. No network, skipped while tab hidden.
    window.setInterval(() => { if (!document.hidden) jvShellSync(); }, 20000);
    window.JEVEXA_APP_SHELL = { sync: jvShellSync, navigate: jvShellNavigate, init: jvShellInit };

    // Helper to determine service identifier from a card or link element
    function getServiceIdFromElement(el) {
        if (!el) return null;
        if (el.dataset?.serviceId) return el.dataset.serviceId;
        if (el.dataset?.serviceNumber) return el.dataset.serviceNumber;
        if (el.dataset?.toolId) return el.dataset.toolId;
        const num = el.querySelector?.('.feature-number')?.textContent?.trim();
        if (num) return num;
        const link = el.matches?.('a') ? el : el.querySelector?.('.feature-try-link, a[class*="-tool-link"]');
        if (link?.dataset?.serviceId) return link.dataset.serviceId;
        if (link?.dataset?.serviceNumber) return link.dataset.serviceNumber;
        if (link?.classList?.contains('chat-tool-link')) return 'chatbot';
        if (link?.classList?.contains('content-tool-link')) return 'content';
        if (link?.classList?.contains('ocr-tool-link')) return 'ocr';
        if (link?.classList?.contains('social-tool-link')) return 'social';
        if (link?.classList?.contains('analytics-tool-link')) return 'analytics';
        if (link?.classList?.contains('team-tool-link')) return 'admin';
        if (link?.classList?.contains('workflows-tool-link')) return 'workflows';
        if (link?.classList?.contains('data-tool-link')) return 'data';
        if (link?.classList?.contains('crm-tool-link')) return 'crm';
        if (link?.classList?.contains('outreach-tool-link')) return 'outreach';
        const target = el.dataset?.serviceTarget || el.getAttribute?.('data-service-target') || link?.getAttribute?.('href') || el.getAttribute?.('href') || '';
        if (target === '#chatbotWindow' || target === '#chatTool' || target === '/tools/ai-chatbot' || target === '/tools/ai-chat' || target === '/tools/chatbot') return 'chatbot';
        if (target === '#contentWorkspace' || target === '#contentTool' || target === '/tools/content-generator' || target === '/tools/content') return 'content';
        if (target === '#ocrWorkspace' || target === '#ocrTool' || target === '/tools/ocr-extractor' || target === '/tools/ocr' || target === '/tools/document-ocr') return 'ocr';
        if (target === '#socialWorkspace' || target === '#socialTool' || target === '/tools/social-media-assistant' || target === '/tools/social') return 'social';
        if (target === '#analyticsWorkspace' || target === '#analyticsTool' || target === '/tools/business-analytics' || target === '/tools/analytics') return 'analytics';
        if (target === '#teamAdminWorkspace' || target === '#teamTool' || target === '/tools/team-admin' || target === '/tools/admin' || target === '/tools/team') return 'admin';
        if (target === '#workflowsWorkspace' || target === '#workflowsTool' || target === '/tools/workflow-automation' || target === '/tools/workflows') return 'workflows';
        if (target === '#dataWorkspace' || target === '#dataTool' || target === '/tools/data-management' || target === '/tools/data') return 'data';
        if (target === '#crmWorkspace' || target === '#crmTool' || target === '/tools/mini-crm' || target === '/tools/crm') return 'crm';
        if (target === '#outreachWorkspace' || target === '#outreachTool' || target === '/tools/outreach-generator' || target === '/tools/outreach' || target === '/tools/email-outreach') return 'outreach';
        return null;
    }

    // Launcher Filter Tabs
    document.querySelectorAll('.launcher-tab').forEach(tab => {
        bindAction(tab, 'click', () => {
            const filter = tab.dataset.toolFilter;
            document.querySelectorAll('.launcher-tab').forEach(t => {
                t.classList.toggle('active', t === tab);
                t.setAttribute('aria-pressed', String(t === tab));
            });

            document.querySelectorAll('.tool-launcher-card').forEach(card => {
                const status = card.dataset.status;
                const hasGuestAttr = card.hasAttribute('data-guest-access');
                const isGuestOpen = card.dataset.guestAccess === 'true';
                const shouldShow = filter === 'all'
                    || (filter === 'live' ? (hasGuestAttr ? isGuestOpen : status === 'live') : status === filter);
                card.classList.toggle('is-filtered-out', !shouldShow);
            });
        });
    });

    // Content Topic Character Count
    if (topicTextarea && charCountDisplay) {
        topicTextarea.addEventListener('input', () => {
            charCountDisplay.textContent = `${topicTextarea.value.length} / 1000`;
        });
    }

    // "← Back to Studio" and Close buttons across all 10 workspaces
    bindAction(document.getElementById('chatBackToStudio'), 'click', () => returnToStudio(true));
    bindAction(document.getElementById('chatbotClose'), 'click', () => returnToStudio(true));
    bindAction(document.getElementById('chatSidebarCloseChatBtn'), 'click', () => returnToStudio(true));
    bindAction(document.getElementById('contentBackToStudio'), 'click', () => returnToStudio(true));
    bindAction(document.getElementById('contentWorkspaceClose'), 'click', () => returnToStudio(true));
    bindAction(document.getElementById('crmBackToStudio'), 'click', () => returnToStudio(true));
    bindAction(document.getElementById('crmWorkspaceClose'), 'click', () => returnToStudio(true));
    bindAction(document.getElementById('outreachBackToStudio'), 'click', () => returnToStudio(true));
    bindAction(document.getElementById('outreachWorkspaceClose'), 'click', () => returnToStudio(true));
    bindAction(document.getElementById('ocrBackToStudio'), 'click', () => returnToStudio(true));
    bindAction(document.getElementById('ocrWorkspaceClose'), 'click', () => returnToStudio(true));
    bindAction(document.getElementById('socialBackToStudio'), 'click', () => returnToStudio(true));
    bindAction(document.getElementById('socialWorkspaceClose'), 'click', () => returnToStudio(true));
    bindAction(document.getElementById('analyticsBackToStudio'), 'click', () => returnToStudio(true));
    bindAction(document.getElementById('analyticsWorkspaceClose'), 'click', () => returnToStudio(true));
    bindAction(document.getElementById('teamAdminBackToStudio'), 'click', () => returnToStudio(true));
    bindAction(document.getElementById('teamAdminWorkspaceClose'), 'click', () => returnToStudio(true));
    bindAction(document.getElementById('workflowsBackToStudio'), 'click', () => returnToStudio(true));
    bindAction(document.getElementById('workflowsWorkspaceClose'), 'click', () => returnToStudio(true));
    bindAction(document.getElementById('dataBackToStudio'), 'click', () => returnToStudio(true));
    bindAction(document.getElementById('dataWorkspaceClose'), 'click', () => returnToStudio(true));

    // Unified immediate execution function for service workspace clicks
    function triggerServiceWorkspace(event, serviceId) {
        if (event && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button === 1)) {
            return;
        }
        if (event) {
            event.preventDefault();
            event.stopPropagation();
            if (typeof event.stopImmediatePropagation === 'function') {
                event.stopImmediatePropagation();
            }
        }
        if (serviceId) {
            openExactServiceWorkspace(serviceId, true);
        }
    }

    // Wire all 10 service cards: clicking anywhere on the card opens that exact service workspace
    document.querySelectorAll('.feature-card').forEach(card => {
        const serviceId = getServiceIdFromElement(card);
        if (!serviceId) return;

        bindAction(card, 'click', (event) => {
            if (event.target.closest('button, input, select, textarea')) return;
            triggerServiceWorkspace(event, serviceId);
        });
    });

    // Wire all .feature-try-link elements across 01 to 10
    document.querySelectorAll('.feature-try-link').forEach(link => {
        const serviceId = getServiceIdFromElement(link) || getServiceIdFromElement(link.closest('.feature-card'));

        link.addEventListener('keydown', event => {
            if (event.key !== ' ') return;
            event.preventDefault();
            if (!event.repeat) link.click();
        });
        bindAction(link, 'click', (event) => {
            triggerServiceWorkspace(event, serviceId);
        });
    });

    // Individual class bindings for testing and legacy compatibility
    document.querySelectorAll('.chat-tool-link').forEach(link => {
        bindAction(link, 'click', (event) => {
            if (event) {
                event.preventDefault();
                event.stopPropagation();
                if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
            }
            openChatWorkspace(true);
        });
    });
    document.querySelectorAll('.content-tool-link').forEach(link => {
        bindAction(link, 'click', (event) => {
            if (event) {
                event.preventDefault();
                event.stopPropagation();
                if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
            }
            openContentWorkspace(true);
        });
    });
    document.querySelectorAll('.crm-tool-link').forEach(link => {
        bindAction(link, 'click', (event) => {
            if (event) {
                event.preventDefault();
                event.stopPropagation();
                if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
            }
            if (!currentUser) {
                showGatedToolSignInPrompt('crm', 'Mini CRM');
                return;
            }
            openCrmWorkspace(true);
        });
    });
    document.querySelectorAll('.outreach-tool-link').forEach(link => {
        bindAction(link, 'click', (event) => {
            if (event) {
                event.preventDefault();
                event.stopPropagation();
                if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
            }
            if (!currentUser) {
                showGatedToolSignInPrompt('outreach', 'Email & Outreach AI');
                return;
            }
            openOutreachWorkspace(true);
        });
    });
    document.querySelectorAll('.ocr-tool-link').forEach(link => {
        bindAction(link, 'click', (event) => {
            if (event) {
                event.preventDefault();
                event.stopPropagation();
                if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
            }
            openOcrWorkspace(true);
        });
    });
    document.querySelectorAll('.social-tool-link').forEach(link => {
        bindAction(link, 'click', (event) => {
            if (event) {
                event.preventDefault();
                event.stopPropagation();
                if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
            }
            openSocialWorkspace(true);
        });
    });
    document.querySelectorAll('.analytics-tool-link').forEach(link => {
        bindAction(link, 'click', (event) => {
            if (event) {
                event.preventDefault();
                event.stopPropagation();
                if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
            }
            openAnalyticsWorkspace(true);
        });
    });
    document.querySelectorAll('.team-tool-link').forEach(link => {
        bindAction(link, 'click', (event) => {
            if (event) {
                event.preventDefault();
                event.stopPropagation();
                if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
            }
            if (!currentUser) {
                showGatedToolSignInPrompt('admin', 'Team Admin');
                return;
            }
            openTeamAdminWorkspace(true);
        });
    });
    document.querySelectorAll('.workflows-tool-link').forEach(link => {
        bindAction(link, 'click', (event) => {
            if (event) {
                event.preventDefault();
                event.stopPropagation();
                if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
            }
            if (!currentUser) {
                showGatedToolSignInPrompt('workflows', 'Workflow Automation');
                return;
            }
            openWorkflowsWorkspace(true);
        });
    });
    document.querySelectorAll('.data-tool-link').forEach(link => {
        bindAction(link, 'click', (event) => {
            if (event) {
                event.preventDefault();
                event.stopPropagation();
                if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
            }
            openDataWorkspace(true);
        });
    });

    // Keyboard ESC handler
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' || event.key === 'Esc') {
            const accountBackdrop = document.getElementById('jevexaAccountBackdrop');
            if (accountBackdrop && getComputedStyle(accountBackdrop).display !== 'none') {
                event.preventDefault();
                accountBackdrop.style.display = 'none';
                return;
            }
            const hasActiveInnerModal = document.querySelector(
                '.crm-modal-backdrop.open, #crmContactModal:not([hidden]), #crmContactDrawer.open, #outreachHistoryDrawer.open, #contentHistoryDrawer.open, #contentHistoryDrawer:not([hidden]), .crm-record-drawer.open, .upgrade-modal.open, #upgradeModal.is-open, .auth-modal.open, #teamInviteModal:not([hidden]), #workflowExecModal:not([hidden]), #chatCustomizationModal:not([hidden]), #chatConfirmModal:not([hidden]), #chatConfirmModal.open, .chat-history-dropdown-menu, .selector-menu:not([hidden]), .chat-select-menu:not([hidden]), #chatToolPanel:popover-open, :popover-open, #chatPlusMenu:not([hidden]), #chatbotWindow.chat-history-open, #supportModal:not([hidden]), #activationModal.open'
            );
            const activeModalOrDrawer = hasActiveInnerModal;
            if (activeModalOrDrawer) {
                return;
            }
            if (chatbotWindow?.classList.contains('open')) {
                // r119: Escape with no overlay open must do nothing in
                // chat — never exit to homepage / lose the draft. Overlay
                // handlers (popover/plus/settings/menus) close their own
                // layer and stop propagation before this handler.
                return;
            }
            if (
                contentWorkspace?.classList.contains('open') ||
                crmWorkspace?.classList.contains('open') ||
                outreachWorkspace?.classList.contains('open') ||
                ocrWorkspace?.classList.contains('open') ||
                socialWorkspace?.classList.contains('open') ||
                analyticsWorkspace?.classList.contains('open') ||
                teamAdminWorkspace?.classList.contains('open') ||
                workflowsWorkspace?.classList.contains('open') ||
                dataWorkspace?.classList.contains('open')
            ) {
                event.preventDefault();
                returnToStudio();
            }
        }
    });

    // Browser History Navigation (popstate / hashchange)
    window.addEventListener('popstate', handleCurrentRoute);
    window.addEventListener('hashchange', handleCurrentRoute);

    // Initial Route Check on Page Load
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', handleCurrentRoute, { once: true });
    } else {
        handleCurrentRoute();
    }
})();

// ==========================================================================
// UNIVERSAL LIVE ONLINE / OFFLINE CONNECTIVITY & RECOVERY ACROSS ALL SERVICES
// ==========================================================================
(function initConnectionResilience() {
    // Start optimistic: the offline banner must never appear on page load
    // from navigator.onLine alone. Offline is only confirmed by a failed
    // probe while the browser also reports offline (see below); an initial
    // probe runs immediately when navigator starts out reporting offline.
    let onlineState = true;
    let checkInFlight = null;
    let recoveryTimer = null;
    let consecutiveProbeFailures = 0;
    const subscribers = new Set();

    function syncConnectivityDom(isOnline) {
        if (typeof document === 'undefined') return;
        document.body?.classList?.toggle('is-offline', !isOnline);
        document.documentElement.dataset.jevexaOnline = isOnline ? 'true' : 'false';

        document.querySelectorAll('[data-jevexa-conn-badge]').forEach(badge => {
            badge.classList.toggle('is-online', isOnline);
            badge.classList.toggle('is-offline', !isOnline);
            badge.dataset.connState = isOnline ? 'online' : 'offline';
            badge.setAttribute('aria-label', `Connection status: ${isOnline ? 'Online' : 'Offline'}`);
            const label = badge.querySelector('.conn-label');
            if (label) label.textContent = isOnline ? 'Online' : 'Offline';
        });

        const chatStatusText = document.getElementById('chatbotStatusText') || document.querySelector('.chatbot-info .status');
        if (chatStatusText) {
            chatStatusText.dataset.connState = isOnline ? 'online' : 'offline';
            if (!isOnline) {
                chatStatusText.textContent = 'Offline';
            } else if (/offline/i.test(chatStatusText.textContent || '')) {
                const isAuthed = Boolean(typeof currentUser !== 'undefined' && currentUser);
                chatStatusText.textContent = isAuthed ? 'AI chat • Online' : 'AI chat • Online';
            }
        }
    }

    // [fix-2026-12-23:offline-confirmation:start]
    // The banner may only show after confirmed offline: the browser reports
    // offline AND a probe to our origin failed. A probe failure while
    // navigator.onLine is true (transient error, server hiccup, captive
    // portal check, audit browser) must never show the offline banner.
    function shouldConfirmOffline({ navigatorOnLine, probeFailed } = {}) {
        return navigatorOnLine === false && probeFailed === true;
    }
    function navigatorReportsOffline() {
        return typeof navigator !== 'undefined' && navigator.onLine === false;
    }
    // [fix-2026-12-23:offline-confirmation:end]

    function setOnlineState(nextOnline, { notifyToast = true } = {}) {
        let normalized = Boolean(nextOnline);
        // Hard guard: never enter the offline state (banner/badges) while
        // the browser reports a connection, whatever the caller believed.
        if (!normalized && typeof navigator !== 'undefined' && navigator.onLine !== false) {
            normalized = true;
        }
        const changed = onlineState !== normalized;
        onlineState = normalized;
        syncConnectivityDom(onlineState);

        if (changed) {
            subscribers.forEach(fn => {
                try { fn(onlineState); } catch (_) {}
            });
            if (notifyToast && typeof showToast === 'function') {
                if (!onlineState) {
                    showToast('⚠️ Connection lost — You are currently offline.');
                } else {
                    showToast('✅ Connection restored — Back online.');
                }
            }
            if (onlineState) {
                if (typeof window.JEVEXA_SETTINGS?.refreshCredits === 'function') {
                    window.JEVEXA_SETTINGS.refreshCredits().catch(() => {});
                }
                if (typeof window.JEVEXA_SYNC_WORKSPACE_CREDITS === 'function') {
                    window.JEVEXA_SYNC_WORKSPACE_CREDITS();
                }
                if (typeof window.JEVEXA_RECONCILE_PENDING === 'function') {
                    window.JEVEXA_RECONCILE_PENDING().catch(() => {});
                }
                if (typeof window.JEVEXA_RECONCILE_CONTENT === 'function') {
                    window.JEVEXA_RECONCILE_CONTENT().catch(() => {});
                }
            }
        }
        scheduleNextProbe();
        return onlineState;
    }

    async function probeConnectivity({ notifyToast = true } = {}) {
        if (checkInFlight) return checkInFlight;
        checkInFlight = (async () => {
            const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
            const timeoutId = controller ? window.setTimeout(() => controller.abort(), 5000) : null;
            try {
                const res = await fetch('/api/health', {
                    method: 'HEAD',
                    cache: 'no-store',
                    signal: controller?.signal
                });
                // Any HTTP response from origin confirms an active internet connection.
                if (res && typeof res.status === 'number') {
                    consecutiveProbeFailures = 0;
                    return setOnlineState(true, { notifyToast });
                }
                return onlineState;
            } catch (err) {
                consecutiveProbeFailures += 1;
                if (shouldConfirmOffline({
                    navigatorOnLine: typeof navigator === 'undefined' ? undefined : navigator.onLine,
                    probeFailed: true
                })) {
                    return setOnlineState(false, { notifyToast });
                }
                // Browser reports a connection: a failed probe (even repeated
                // failures, including timeouts) is not proof the user is
                // offline, so keep/hide the banner instead of showing it.
                if (!onlineState) {
                    return setOnlineState(true, { notifyToast: false });
                }
                return onlineState;
            } finally {
                if (timeoutId !== null) window.clearTimeout(timeoutId);
                checkInFlight = null;
            }
        })();
        return checkInFlight;
    }

    function scheduleNextProbe() {
        if (recoveryTimer !== null) {
            window.clearTimeout(recoveryTimer);
            recoveryTimer = null;
        }
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        const intervalMs = onlineState ? 45000 : 5000;
        recoveryTimer = window.setTimeout(() => {
            void probeConnectivity({ notifyToast: true });
        }, intervalMs);
    }

    let offlineTimer;
    function handleOffline() {
        window.clearTimeout(offlineTimer);
        // Verify with origin before showing offline banner so transient browser/Wi-Fi flickers
        // never display a false "Offline — Waiting for internet connection…" message.
        // The probe only confirms offline if navigator still reports offline
        // when it fails; if the connection is back by then, nothing shows.
        offlineTimer = window.setTimeout(() => {
            if (!navigatorReportsOffline()) {
                setOnlineState(true, { notifyToast: false });
                return;
            }
            void probeConnectivity({ notifyToast: true });
        }, 1200);
    }

    function handleOnline() {
        window.clearTimeout(offlineTimer);
        consecutiveProbeFailures = 0;
        // Hide the banner immediately on the browser 'online' event.
        setOnlineState(true, { notifyToast: true });
        void probeConnectivity({ notifyToast: false });
    }

    window.JEVEXA_CONNECTIVITY = {
        isOnline() {
            // Confirmed state only: navigator.onLine alone (which flickers
            // false in some browsers while the connection works) must not
            // flip the UI offline. Genuine offline is confirmed by probe.
            return onlineState;
        },
        shouldConfirmOffline,
        checkNow(opts = {}) {
            return probeConnectivity({ notifyToast: Boolean(opts.notifyToast) });
        },
        reportNetworkFailure() {
            // Confirm via probe: offline only if the probe also fails while
            // navigator reports offline (handled inside probeConnectivity).
            void probeConnectivity({ notifyToast: true });
            return onlineState;
        },
        reportSuccess() {
            consecutiveProbeFailures = 0;
            if (!onlineState) {
                // A successful request proves connectivity: hide immediately.
                setOnlineState(true, { notifyToast: true });
            }
        },
        subscribe(fn) {
            if (typeof fn !== 'function') return () => {};
            subscribers.add(fn);
            return () => subscribers.delete(fn);
        },
        syncDom() {
            syncConnectivityDom(this.isOnline());
        },
        requireOnline(actionLabel = 'continue', onOfflineUi = null) {
            if (this.isOnline()) return true;
            const msg = `You are currently offline. Please check your internet connection to ${actionLabel}.`;
            if (typeof onOfflineUi === 'function') {
                try { onOfflineUi(msg); } catch (_) {}
            }
            if (typeof showToast === 'function') {
                showToast(`⚠️ ${msg}`);
            }
            void probeConnectivity({ notifyToast: false });
            return false;
        }
    };

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
            if (!navigatorReportsOffline() && !onlineState) {
                // Browser says we are back: never keep a stale banner up.
                setOnlineState(true, { notifyToast: false });
            }
            void probeConnectivity({ notifyToast: true });
        } else if (recoveryTimer !== null) {
            window.clearTimeout(recoveryTimer);
            recoveryTimer = null;
        }
    });

    function initConnectivityDom() {
        syncConnectivityDom(window.JEVEXA_CONNECTIVITY.isOnline());
        if (navigatorReportsOffline()) {
            // Loaded while the browser reports offline: confirm right away
            // (genuinely offline users still get the banner promptly, and a
            // false navigator reading is corrected by a successful probe).
            void probeConnectivity({ notifyToast: false });
        } else {
            scheduleNextProbe();
        }
    }
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initConnectivityDom, { once: true });
    } else {
        initConnectivityDom();
    }
})();

// ===== JEVEXA CLOUD FILE STORAGE HELPERS (R2 /api/files) =====
(function () {
    async function getActiveSessionToken() {
        try {
            const client = typeof supabaseClient !== 'undefined' ? supabaseClient : null;
            if (!client?.auth?.getSession) return '';
            const { data } = await client.auth.getSession();
            return data?.session?.access_token || '';
        } catch {
            return '';
        }
    }

    function normalizeExportMime(mimeType = '') {
        const clean = String(mimeType || '').split(';')[0].trim().toLowerCase();
        if (['text/csv', 'application/json', 'text/plain', 'text/markdown', 'application/pdf'].includes(clean)) {
            return clean;
        }
        return 'text/plain';
    }

    function extractFileId(value = '') {
        const s = String(value || '').trim();
        const match = s.match(/^\/api\/files\/([A-Za-z0-9_-]{1,128})(?:\/download)?$/);
        if (match) return match[1];
        return /^[A-Za-z0-9_-]{1,128}$/.test(s) ? s : '';
    }

    window.JEVEXA_ARCHIVE_EXPORT = async function archiveExportToR2(filename, content, mimeType = 'text/plain', sourceTool = 'export') {
        try {
            if (window.JEVEXA_CONNECTIVITY?.isOnline?.() === false) return null;
            if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;
            const token = await getActiveSessionToken();
            if (!token) return null;
            const textContent = typeof content === 'string' ? content : String(content ?? '');
            if (!textContent) return null;
            const safeMime = normalizeExportMime(mimeType);
            const res = await fetch('/api/files', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify({
                    category: 'export',
                    fileName: String(filename || 'export.txt').slice(0, 180),
                    mimeType: safeMime,
                    content: textContent,
                    metadata: { sourceTool: String(sourceTool || 'export').slice(0, 64) }
                })
            });
            const data = await res.json().catch(() => ({}));
            if (res.status === 403 || res.status === 429) {
                if (typeof showToast === 'function' && data?.error) {
                    showToast(data.error);
                }
                return null;
            }
            return res.ok ? (data.file || null) : null;
        } catch {
            return null;
        }
    };

    function resolveCloudDownloadUrl(downloadUrlOrId = '', objectKey = '', inline = false) {
        const raw = String(downloadUrlOrId || '').trim();
        const key = String(objectKey || '').trim();
        let target = '';
        if (/^\/api\/files\/[A-Za-z0-9_-]{1,128}\/download(?:\?|$)/.test(raw)) {
            target = raw.split('?')[0];
        } else if (/^\/api\/files\/download\?key=/.test(raw)) {
            const qIdx = raw.indexOf('?');
            const params = new URLSearchParams(raw.slice(qIdx + 1));
            const k = params.get('key') || '';
            if (/^users\/[A-Za-z0-9_-]{1,128}\/(?:ocr|pdf|image|export)\/[A-Za-z0-9_-]{1,128}\.[a-z0-9]{1,10}$/.test(k)) {
                target = `/api/files/download?key=${encodeURIComponent(k)}`;
            }
        } else {
            const fileId = extractFileId(raw);
            if (fileId) target = `/api/files/${encodeURIComponent(fileId)}/download`;
        }
        if (!target && /^users\/[A-Za-z0-9_-]{1,128}\/(?:ocr|pdf|image|export)\/[A-Za-z0-9_-]{1,128}\.[a-z0-9]{1,10}$/.test(key)) {
            target = `/api/files/download?key=${encodeURIComponent(key)}`;
        }
        if (!target) return '';
        if (inline) {
            target += (target.includes('?') ? '&' : '?') + 'inline=1';
        }
        return target;
    }

    window.JEVEXA_RESOLVE_CLOUD_DOWNLOAD_URL = resolveCloudDownloadUrl;

    window.JEVEXA_FETCH_CLOUD_FILE_BLOB = async function fetchCloudFileBlob(downloadUrlOrId, { objectKey = '', inline = true, signal } = {}) {
        const token = await getActiveSessionToken();
        if (!token) throw new Error('Please sign in to view this file.');
        const target = resolveCloudDownloadUrl(downloadUrlOrId, objectKey, inline);
        if (!target) throw new Error('Invalid file reference.');
        const res = await fetch(target, {
            method: 'GET',
            headers: { 'Authorization': `Bearer ${token}` },
            ...(signal ? { signal } : {})
        });
        if (!res.ok) {
            const data = await res.json().catch(() => ({}));
            throw new Error(data?.error || 'Could not load file.');
        }
        return res.blob();
    };

    window.JEVEXA_DOWNLOAD_CLOUD_FILE = async function downloadCloudFile(downloadUrlOrId, fallbackFilename = 'download', objectKey = '') {
        const token = await getActiveSessionToken();
        if (!token) throw new Error('Please sign in to download this file.');
        const target = resolveCloudDownloadUrl(downloadUrlOrId, objectKey, false);
        if (!target) throw new Error('Invalid file reference.');
        const res = await fetch(target, {
            method: 'GET',
            headers: { 'Authorization': `Bearer ${token}` }
        });
        if (!res.ok) {
            const data = await res.json().catch(() => ({}));
            throw new Error(data?.error || 'Could not download file.');
        }
        const blob = await res.blob();
        const objectUrl = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = objectUrl;
        link.download = String(fallbackFilename || 'download').replace(/[\r\n"]/g, '').slice(0, 180);
        link.rel = 'noopener';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
        return true;
    };

    window.JEVEXA_DELETE_CLOUD_FILE = async function deleteCloudFile(fileIdOrUrl) {
        const token = await getActiveSessionToken();
        if (!token) throw new Error('Please sign in to delete this file.');
        const fileId = extractFileId(fileIdOrUrl);
        if (!fileId) throw new Error('Invalid file reference.');
        const res = await fetch(`/api/files/${encodeURIComponent(fileId)}`, {
            method: 'DELETE',
            headers: { 'Authorization': `Bearer ${token}` }
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data?.error || 'Could not delete file.');
        return data;
    };
})();

(function initSpaTelemetry() {
    let lastTrackedPath = '';

    function trackTelemetryEvent(event, detail = {}) {
        try {
            if (window.JEVEXA_SUPABASE_CONFIG?.telemetryEnabled !== true) return;
            if (navigator.doNotTrack === '1' || window.doNotTrack === '1' || navigator.globalPrivacyControl === true) return;
            if (!event || typeof event !== 'string') return;
            const payload = { event, path: location.pathname || '/' };
            if (detail.plan) payload.plan = detail.plan;
            if (detail.cycle) payload.cycle = detail.cycle;
            if (detail.pack) payload.pack = detail.pack;
            if (detail.outcome) payload.outcome = detail.outcome;
            if (detail.source) payload.source = detail.source;
            if (document.referrer) {
                try { payload.referrer = new URL(document.referrer).origin; } catch (_) {}
            }
            const body = JSON.stringify(payload);
            if (typeof navigator.sendBeacon === 'function') {
                const blob = new Blob([body], { type: 'application/json' });
                if (navigator.sendBeacon('/api/telemetry/event', blob)) return;
            }
            void fetch('/api/telemetry/event', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body,
                keepalive: true
            }).catch(() => {});
        } catch (_) {}
    }

    function emitInitialPageView() {
        const path = (location.pathname || '/').toLowerCase().replace(/\/+$/, '') || '/';
        if (path === '/admin' || path === '/admin.html' || path === lastTrackedPath) return;
        lastTrackedPath = path;
        trackTelemetryEvent('page_view');
    }

    if (!window.JEVEXA_TELEMETRY?.track) {
        window.JEVEXA_TELEMETRY = { track: trackTelemetryEvent };
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', emitInitialPageView, { once: true });
    } else {
        emitInitialPageView();
    }
})();

/* Team Admin static guest gate + workspace hygiene (2026-12-31 flagship).
   The static #teamGuestGate in index.html replaces the injected prompt for
   Team Admin: visible to guests, hidden once signed in. Also sweeps
   account-scoped team cache on logout and keeps the safety disclaimer
   exactly once per workspace. Defensive: every probe is optional. */
(function initTeamGuestGate() {
    'use strict';
    let wasSignedIn = null;

    function isSignedIn() {
        try {
            if (window.currentUser && (window.currentUser.id || window.currentUser.email)) return true;
            if (document.body?.dataset?.authState === 'signed-in') return true;
            for (let i = 0; i < localStorage.length; i++) {
                const key = localStorage.key(i) || '';
                if (/^sb-.*-auth-token$/.test(key) && localStorage.getItem(key)) return true;
            }
        } catch (_) {}
        return false;
    }

    function sweepTeamCache() {
        try {
            const doomed = [];
            for (let i = 0; i < localStorage.length; i++) {
                const key = localStorage.key(i) || '';
                if (key.startsWith('jevexa_team_') && key.includes('_cache')) doomed.push(key);
            }
            doomed.forEach((key) => localStorage.removeItem(key));
        } catch (_) {}
        try { window.JEVEXA_TEAM_RESET_ON_LOGOUT?.(); } catch (_) {}
    }

    function dedupeDisclaimer(workspace) {
        if (!workspace) return;
        const seen = [];
        workspace.querySelectorAll('p, small, span, div').forEach((el) => {
            const text = (el.textContent || '').trim();
            if (text.length > 160) return;
            if (!/^(jevexa ai|jevexa) can make mistakes/i.test(text)) return;
            if (el.querySelector('p, small, span, div')) return;
            seen.push(el);
        });
        seen.slice(1).forEach((el) => el.remove());
    }

    function sync() {
        const gate = document.getElementById('teamGuestGate');
        const signedIn = isSignedIn();
        if (wasSignedIn === true && !signedIn) sweepTeamCache();
        wasSignedIn = signedIn;
        if (gate) {
            gate.hidden = signedIn;
            gate.style.display = signedIn ? 'none' : '';
            gate.setAttribute('aria-hidden', signedIn ? 'true' : 'false');
        }
        const teamWorkspace = document.getElementById('teamAdminWorkspace');
        if (teamWorkspace) {
            teamWorkspace.querySelectorAll('.gated-tool-prompt:not(#teamGuestGate)')
                .forEach((el) => el.remove());
            dedupeDisclaimer(teamWorkspace);
        }
        dedupeDisclaimer(document.getElementById('analyticsWorkspace'));
    }

    function openAuth() {
        const candidates = [
            window.openAuthModal, window.showAuthModal, window.openLoginModal,
            window.JEVEXA_OPEN_AUTH, window.openSignInModal
        ];
        for (const fn of candidates) {
            if (typeof fn === 'function') { try { fn('login'); return; } catch (_) {} }
        }
        const trigger = document.querySelector(
            '#loginBtn, #navLoginBtn, [data-open-auth], [data-auth-open], .nav-login-btn'
        );
        if (trigger) { trigger.click(); return; }
        window.location.hash = '#login';
    }

    document.addEventListener('click', (event) => {
        const signin = event.target?.closest?.('[data-team-signin]');
        if (signin) { event.preventDefault(); openAuth(); return; }
        const logout = event.target?.closest?.(
            '#logoutBtn, #navLogoutBtn, [data-logout], [data-sign-out]'
        );
        if (logout) sweepTeamCache();
    }, true);

    let scheduled = false;
    function scheduleSync() {
        if (scheduled) return;
        scheduled = true;
        setTimeout(() => { scheduled = false; sync(); }, 250);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', sync, { once: true });
    } else {
        sync();
    }
    window.addEventListener('storage', scheduleSync);
    window.addEventListener('jevexa:auth-changed', scheduleSync);
    setInterval(sync, 2000);
    try {
        new MutationObserver(scheduleSync).observe(document.documentElement, {
            childList: true, subtree: true
        });
    } catch (_) {}
})();

// A-08: register the offline service worker after load so it never
// competes with first paint. Same-origin only; failures are silent.
if ('serviceWorker' in navigator
    && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('/sw.js').catch(() => {});
    });
}
