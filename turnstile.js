/// <reference path="./types/turnstile.d.ts" />
// Render on demand only. A token goes directly to its one verifier, never to storage.
let turnstileLoader;
function loadTurnstile() {
    if (window.turnstile?.render) return Promise.resolve(window.turnstile);
    if (!turnstileLoader) {
        turnstileLoader = new Promise((resolve, reject) => {
            const script = document.createElement('script');
            const timer = setTimeout(fail, 15000);
            function fail() {
                clearTimeout(timer);
                script.remove();
                turnstileLoader = null;
                reject(new Error('Security check unavailable. Please try again.'));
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

/** @type {Window['JEVEXA_REQUEST_TURNSTILE']} */
export async function requestTurnstileToken(action, signal) {
    if (signal?.aborted) throw new Error('Security check cancelled.');
    const config = window.JEVEXA_SUPABASE_CONFIG;
    const enabled = action === 'chat' ? config?.turnstileEnabled : config?.turnstileAuthEnabled;
    if (enabled !== true) return undefined;
    if (!config.turnstileSiteKey || document.getElementById('securityCheckDialog')) {
        throw new Error('Security check unavailable. Please try again.');
    }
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
            loadTurnstile().then(api => {
                if (!dialog.open || signal?.aborted) return;
                widgetId = api.render(mount, {
                    sitekey: config.turnstileSiteKey,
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
            }).catch(fail);
        });
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        if (widgetId != null) {
            try { window.turnstile?.remove(widgetId); } catch { /* The dialog may already be closing. */ }
        }
        dialog.close();
        dialog.remove();
        if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus({ preventScroll: true });
    }
}
