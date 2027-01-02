(() => {
    'use strict';

    let authRevision = 0;
    let logoutPromise = null;
    let balanceAbortController = null;
    let dropdownGlobalBound = false;
    let lastResolvedPlan = null; // { plan, userId } once live wallet resolves
    let portalOpening = false;

    // [r107:plan-cta:start]
    // Pure plan/CTA decision logic shared by pricing.html and checkout.js
    // (both load nav-auth.js). Extracted and unit-tested by
    // tests/settings-billing-cta-r107.test.mjs — keep self-contained.
    const JEVEXA_PLAN_NAMES = { free: 'Free', lite: 'Lite', pro: 'Pro', max: 'Max', ultra: 'Ultra' };
    function normalizePlan(raw) {
        if (typeof raw !== 'string') return null;
        const key = raw.trim().toLowerCase();
        const mapped = { starter: 'lite', business: 'max' }[key] || key;
        return Object.prototype.hasOwnProperty.call(JEVEXA_PLAN_NAMES, mapped) ? mapped : null;
    }
    // ctaFor(currentPlan, cardPlan, signedIn) -> { kind, label, hrefKind, disabled }
    // hrefKind: 'signup' | 'checkout' | 'portal' | 'none'. A signed-in paid
    // user must never get a signup/checkout CTA for plan changes: Free is
    // "Included in your <Plan> plan" (disabled), the current paid card is
    // "Current plan" (disabled), other paid cards switch via the Polar
    // billing portal. Signed-in with an unresolved plan (live fetch still
    // in flight) disables only the Free CTA; paid cards stay usable and
    // the server 409 guard routes subscribers to the portal.
    function ctaFor(currentPlan, cardPlan, signedIn) {
        const card = normalizePlan(cardPlan);
        if (!card) return { kind: 'invalid', label: '', hrefKind: 'none', disabled: true };
        if (!signedIn) {
            return card === 'free'
                ? { kind: 'start-free', label: 'Start Free', hrefKind: 'signup', disabled: false }
                : { kind: 'choose', label: 'Choose ' + JEVEXA_PLAN_NAMES[card], hrefKind: 'checkout', disabled: false };
        }
        const current = normalizePlan(currentPlan);
        if (!current) {
            return card === 'free'
                ? { kind: 'checking', label: 'Checking your plan…', hrefKind: 'none', disabled: true }
                : { kind: 'choose', label: 'Choose ' + JEVEXA_PLAN_NAMES[card], hrefKind: 'checkout', disabled: false };
        }
        if (card === current) {
            return { kind: 'current', label: 'Current plan', hrefKind: 'none', disabled: true };
        }
        if (card === 'free') {
            return { kind: 'included', label: 'Included in your ' + JEVEXA_PLAN_NAMES[current] + ' plan', hrefKind: 'none', disabled: true };
        }
        if (current === 'free') {
            return { kind: 'choose', label: 'Choose ' + JEVEXA_PLAN_NAMES[card], hrefKind: 'checkout', disabled: false };
        }
        return { kind: 'switch-portal', label: 'Switch to ' + JEVEXA_PLAN_NAMES[card] + ' in billing portal', hrefKind: 'portal', disabled: false };
    }
    function isPolarPortalUrl(raw) {
        try {
            const target = new URL(String(raw || ''));
            return target.protocol === 'https:'
                && (target.host === 'polar.sh' || target.host.endsWith('.polar.sh'));
        } catch (_) {
            return false;
        }
    }
    function normalizeAppearance(raw) {
        const prefs = raw && typeof raw === 'object' ? raw : {};
        const fontSizes = { small: '15px', default: '', large: '17.5px', xlarge: '19px' };
        const fontSize = Object.prototype.hasOwnProperty.call(fontSizes, prefs.fontSize) ? prefs.fontSize : 'default';
        const flag = value => value === true || value === 'true';
        return {
            fontSize,
            fontSizePx: fontSizes[fontSize],
            compact: flag(prefs.compact),
            highContrast: flag(prefs.highContrast),
            reduceMotion: flag(prefs.reduceMotion)
        };
    }
    // [r107:plan-cta:end]

    // [flexa:deep-link:start]
    // Overlay deep links (/app /dashboard /account /profile /settings):
    // the worker serves the app shell at those URLs; this decides what
    // opens. Pure + unit-tested (tests/flexa-complete-worker.test.mjs).
    const OVERLAY_DEEP_LINKS = {
        '/app': 'home',
        '/dashboard': 'home',
        '/account': 'profile',
        '/profile': 'profile',
        '/settings': 'settings'
    };
    function overlayViewForPath(pathname) {
        const path = String(pathname || '/').toLowerCase().replace(/\/+$/, '') || '/';
        return Object.prototype.hasOwnProperty.call(OVERLAY_DEEP_LINKS, path)
            ? OVERLAY_DEEP_LINKS[path] : null;
    }
    // Return targets are allowlisted to the overlay deep links only, so a
    // crafted ?next= can never become an open redirect.
    function safeReturnPath(raw) {
        if (typeof raw !== 'string') return null;
        let path = raw.trim();
        try { path = decodeURIComponent(path); } catch (_) { return null; }
        path = path.split(/[?#]/)[0].toLowerCase().replace(/\/+$/, '') || '/';
        return overlayViewForPath(path) ? path : null;
    }
    // [flexa:deep-link:end]

    function dispatchPlanResolved(plan, userId) {
        const normalized = normalizePlan(plan);
        lastResolvedPlan = normalized && userId ? { plan: normalized, userId: String(userId) } : null;
        try {
            window.dispatchEvent(new CustomEvent('jevexa-plan-resolved', {
                detail: { plan: normalized, userId: userId ? String(userId) : null, signedIn: Boolean(userId) }
            }));
        } catch (_) {}
    }

    // Session presence only (user id) — never exposes tokens to page code.
    function getSessionHint() {
        const info = readAuthSessionFromStorage();
        return info?.user?.id
            ? { signedIn: true, userId: String(info.user.id) }
            : { signedIn: false, userId: null };
    }

    // Pre-paint hint: trusted only when bound to the current session user.
    function getPersistedPlanHint(userId) {
        if (!userId) return null;
        try {
            if (localStorage.getItem('jevexa_persisted_plan_user') !== String(userId)) return null;
            return normalizePlan(localStorage.getItem('jevexa_persisted_plan'));
        } catch (_) {
            return null;
        }
    }

    // Legacy unbound value (pre-r107). Only a last-resort fallback if the
    // live plan never resolves; never trusted for the initial render.
    function getLegacyPersistedPlan() {
        try { return normalizePlan(localStorage.getItem('jevexa_persisted_plan')); } catch (_) { return null; }
    }

    // Appearance prefs on marketing pages: coordinator writes
    // jevexa_appearance_global JSON from script.js; older per-user keys
    // (jevexa_<uid>_font_size etc.) are the fallback. CSS rules live in
    // styles.css — this only applies classes/attrs. Fully guarded.
    // r107 appearance rules live here (not the CSS bundle, which is at its
    // size budget); CSP allowlists this exact style text by hash.
    const APPEARANCE_CSS = 'html[data-jevexa-font-size="small"] body{font-size:15px}html[data-jevexa-font-size="large"] body{font-size:17.5px}html[data-jevexa-font-size="xlarge"] body{font-size:19px}html[data-jevexa-font-size="small"] #settingsPanel.flagship-settings{font-size:13px}html[data-jevexa-font-size="large"] #settingsPanel.flagship-settings{font-size:15.5px}html[data-jevexa-font-size="xlarge"] #settingsPanel.flagship-settings{font-size:17px}html.jevexa-compact section{padding-top:56px;padding-bottom:56px}html.jevexa-compact :is(.tool-launcher-card,.price-card){padding:18px}html.jevexa-compact #settingsPanel.flagship-settings .settings-section{padding:12px 0 14px}html.jevexa-compact #settingsPanel.flagship-settings :is(.settings-info-row,.settings-toggle-row){padding:8px 0}html.jevexa-high-contrast body{color:#fff}html.jevexa-high-contrast[data-jevexa-theme="light"] body{color:#000}html.jevexa-high-contrast :is(.settings-muted,.settings-card-heading p,.settings-toggle-row small,.settings-select-row small,.jvp-dp-hint){color:#E8E8E8!important}html.jevexa-high-contrast[data-jevexa-theme="light"] :is(.settings-muted,.settings-card-heading p,.settings-toggle-row small,.settings-select-row small,.jvp-dp-hint){color:#1A1A1A!important}html.jevexa-high-contrast :is(.settings-section,.settings-card,.price-card,.tool-launcher-card){border-color:rgba(255,255,255,.55)!important}html.jevexa-high-contrast[data-jevexa-theme="light"] :is(.settings-section,.settings-card,.price-card,.tool-launcher-card){border-color:rgba(0,0,0,.55)!important}html.jevexa-high-contrast :is(input,select,textarea){border-color:rgba(255,255,255,.6)!important}html.jevexa-high-contrast[data-jevexa-theme="light"] :is(input,select,textarea){border-color:rgba(0,0,0,.6)!important}html.jevexa-high-contrast :focus-visible{outline:3px solid #A5B4FC!important;outline-offset:2px!important}html.jevexa-high-contrast[data-jevexa-theme="light"] :focus-visible{outline-color:#3730A3!important}html.jevexa-high-contrast :is(button,input):disabled{opacity:.75!important}';
    function ensureAppearanceStyle() {
        try {
            if (document.getElementById('jevexaAppearanceStyle')) return;
            const style = document.createElement('style');
            style.id = 'jevexaAppearanceStyle';
            style.textContent = APPEARANCE_CSS;
            document.head.appendChild(style);
        } catch (_) {}
    }
    function applyAppearancePrefs() {
        ensureAppearanceStyle();
        try {
            let raw = null;
            try { raw = JSON.parse(localStorage.getItem('jevexa_appearance_global') || 'null'); } catch (_) {}
            if (!raw || typeof raw !== 'object') {
                const hint = getSessionHint();
                const prefix = hint.userId ? `jevexa_${hint.userId}_` : 'jevexa_guest_';
                raw = {
                    fontSize: localStorage.getItem(prefix + 'font_size') || 'default',
                    compact: localStorage.getItem(prefix + 'compact') === 'true',
                    highContrast: localStorage.getItem(prefix + 'high_contrast') === 'true',
                    reduceMotion: localStorage.getItem(prefix + 'reduce_motion') === 'true'
                };
            }
            const prefs = normalizeAppearance(raw);
            const root = document.documentElement;
            root.classList.toggle('jevexa-compact', prefs.compact);
            root.classList.toggle('jevexa-high-contrast', prefs.highContrast);
            root.classList.toggle('jevexa-reduce-motion', prefs.reduceMotion);
            root.style.fontSize = prefs.fontSizePx;
            root.setAttribute('data-jevexa-font-size', prefs.fontSize);
        } catch (_) {}
    }

    function escapeHtml(str) {
        return String(str || '').replace(/[&<>"']/g, ch => ({
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#39;'
        })[ch]);
    }

    function getUserDisplayName(user) {
        return user?.user_metadata?.full_name
            || user?.user_metadata?.name
            || (user?.email ? user.email.split('@')[0] : 'Account');
    }

    function avatarInnerHtml(user, initials) {
        const raw = String(user?.user_metadata?.avatar_url || '').trim();
        let url = '';
        if (/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(raw)) url = raw;
        else { try { const u = new URL(raw); if (u.protocol === 'https:') url = u.href; } catch (_) {} }
        return `<span aria-hidden="true">${escapeHtml(initials)}</span>` + (url
            ? `<img src="${escapeHtml(url)}" alt="" referrerpolicy="no-referrer" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;border-radius:50%" onerror="this.remove()">`
            : '');
    }

    function getUserInitials(name) {
        const clean = String(name || '').trim();
        return clean
            .split(/\s+/)
            .slice(0, 2)
            .map(part => part[0] || '')
            .join('')
            .toUpperCase() || 'U';
    }

    // Batch B (audit 9): expiry validation matching script.js — an
    // expired access token with no refresh token, or expired more
    // than 30 days ago even with one, is stale and must not render
    // signed-in UI. A recently-expired token with a refresh token
    // renders optimistically and is verified by refresh below.
    function sessionExpiryMs(sess) {
        if (Number.isFinite(Number(sess?.expires_at)) && Number(sess.expires_at) > 0) {
            return Number(sess.expires_at) * 1000;
        }
        const token = sess?.access_token;
        if (typeof token === 'string') {
            const parts = token.split('.');
            if (parts.length === 3) {
                try {
                    const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
                    if (typeof payload?.exp === 'number') return payload.exp * 1000;
                } catch (_) {}
            }
        }
        return null;
    }

    function isStaleStoredSession(sess) {
        const expiryMs = sessionExpiryMs(sess);
        if (expiryMs === null) return !sess?.refresh_token;
        if (expiryMs > Date.now()) return false;
        if (!sess?.refresh_token) return true;
        return Date.now() - expiryMs > 30 * 24 * 60 * 60 * 1000;
    }

    function readAuthSessionFromStorage() {
        let user = null;
        let accessToken = null;
        try {
            for (let i = 0; i < localStorage.length; i++) {
                const k = localStorage.key(i);
                if (k && k.startsWith('sb-') && k.endsWith('-auth-token')) {
                    const raw = localStorage.getItem(k);
                    if (!raw) continue;
                    const parsed = JSON.parse(raw);
                    const sess = parsed?.currentSession || parsed?.session || parsed;
                    if (sess?.user?.id && !isStaleStoredSession(sess)) {
                        user = sess.user;
                        const expiryMs = sessionExpiryMs(sess);
                        const expired = expiryMs !== null && expiryMs <= Date.now();
                        accessToken = expired ? null : (sess.access_token || null);
                        break;
                    }
                }
            }
            if (!user) {
                const rawPersisted = localStorage.getItem('jevexa_persisted_session');
                if (rawPersisted) {
                    const parsed = JSON.parse(rawPersisted);
                    const ts = Number(parsed?.timestamp) || 0;
                    const age = Date.now() - ts;
                    const fresh = ts > 0 && age >= -60000
                        && age < 7 * 24 * 60 * 60 * 1000;
                    if (parsed?.user?.id && fresh) user = parsed.user;
                }
            }
        } catch (_) {}
        return user ? { user, accessToken } : null;
    }

    function clearAuthStorage() {
        try {
            // B10: logout / dead session must not leave the previous
            // account's unbound global mirrors for the next account.
            localStorage.removeItem('jevexa_timezone_global');
            localStorage.removeItem('jevexa_appearance_global');
            localStorage.removeItem('jevexaTheme');
            localStorage.removeItem('jevexa_persisted_session');
            localStorage.removeItem('jevexa_persisted_credits');
            localStorage.removeItem('jevexa_persisted_plan');
            localStorage.removeItem('jevexa_persisted_plan_user');
            localStorage.removeItem('jevexa_memories_global');
            localStorage.removeItem('jevexa_team_members_cache');
            localStorage.removeItem('jevexa_team_audit_cache');
            localStorage.removeItem('jevexa_workflow_runs_cache');
            localStorage.removeItem('jevexa_cached_outreach_sequences');
            localStorage.removeItem('jevexa_content_history');
            localStorage.removeItem('jevexa_social_calendar_cache');
            sessionStorage.removeItem('jevexa_crm_contacts_cache');
            sessionStorage.removeItem('jevexa_outreach_sequences_cache');
            for (let i = localStorage.length - 1; i >= 0; i--) {
                const k = localStorage.key(i);
                if (k && k.startsWith('sb-') && k.endsWith('-auth-token')) {
                    localStorage.removeItem(k);
                }
            }
            document.documentElement.classList.remove('jevexa-authenticated-pending');
            // Session keys are gone now: re-apply appearance from guest
            // defaults so the previous account's display prefs leave the DOM.
            try { document.documentElement.setAttribute('data-jevexa-theme', 'dark'); } catch (_) {}
            applyAppearancePrefs();
        } catch (_) {}
    }

    function closeAccountDropdown(restoreFocus = false) {
        const panel = document.getElementById('jevexaProfilePanel');
        const toggle = document.querySelector('#jevexaAccountUI .jevexa-account-toggle');
        if (panel) {
            panel.classList.remove('open');
            panel.style.display = 'none';
        }
        if (toggle) {
            toggle.setAttribute('aria-expanded', 'false');
            if (restoreFocus) toggle.focus({ preventScroll: true });
        }
    }

    function closeMobileNavDrawer() {
        const navLinks = document.getElementById('navLinks');
        const toggle = document.getElementById('mobileToggle');
        if (navLinks) navLinks.classList.remove('open');
        if (toggle) {
            toggle.classList.remove('active');
            toggle.setAttribute('aria-expanded', 'false');
            toggle.setAttribute('aria-label', 'Open navigation menu');
        }
    }

    function initMobileNav() {
        const toggle = document.getElementById('mobileToggle');
        const navLinks = document.getElementById('navLinks');
        const navbar = document.getElementById('navbar');
        if (navbar && navbar.dataset.navScrollInit !== 'true') {
            navbar.dataset.navScrollInit = 'true';
            const initiallyScrolled = navbar.classList.contains('scrolled');
            let scrollFrame = 0;
            const syncScroll = () => {
                if (scrollFrame) return;
                scrollFrame = window.requestAnimationFrame(() => {
                    scrollFrame = 0;
                    navbar.classList.toggle('scrolled', initiallyScrolled || window.scrollY > 24);
                });
            };
            syncScroll();
            window.addEventListener('scroll', syncScroll, { passive: true });
        }

        if (!toggle || !navLinks || toggle.dataset.navAuthInit === 'true') return;
        toggle.dataset.navAuthInit = 'true';

        toggle.addEventListener('click', (e) => {
            e.stopPropagation();
            closeAccountDropdown(false);
            const isOpen = navLinks.classList.toggle('open');
            toggle.classList.toggle('active', isOpen);
            toggle.setAttribute('aria-expanded', String(isOpen));
            if (isOpen) requestAnimationFrame(() => {
                if (navLinks.classList.contains('open')) navLinks.querySelector('a')?.focus({ preventScroll: true });
            });
            toggle.setAttribute('aria-label', isOpen ? 'Close navigation menu' : 'Open navigation menu');
        });

        document.addEventListener('click', (e) => {
            if (navLinks.classList.contains('open') && !navLinks.contains(e.target) && !toggle.contains(e.target)) {
                closeMobileNavDrawer();
            }
        });

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && navLinks.classList.contains('open')) {
                closeMobileNavDrawer();
                toggle.focus({ preventScroll: true });
            }
        });

        let resizeFrame = 0;
        window.addEventListener('resize', () => {
            if (resizeFrame) return;
            resizeFrame = window.requestAnimationFrame(() => {
                resizeFrame = 0;
                if (window.innerWidth > 1180 && navLinks.classList.contains('open')) {
                    closeMobileNavDrawer();
                }
            });
        }, { passive: true });

        navLinks.querySelectorAll('a').forEach(link => {
            link.addEventListener('click', closeMobileNavDrawer);
        });
    }

    function updateCreditsDisplay(balance) {
        const countEl = document.getElementById('creditsCount');
        if (!countEl) return;
        if (balance !== null && balance !== undefined && balance !== '' && Number.isFinite(Number(balance))) {
            const clean = Math.max(0, Number(balance));
            countEl.textContent = Math.round(clean).toLocaleString('en-US');
            try { localStorage.setItem('jevexa_persisted_credits', String(clean)); } catch (_) {}
        } else {
            let cached = '';
            try { cached = localStorage.getItem('jevexa_persisted_credits') || ''; } catch (_) {}
            countEl.textContent = /^\d+(?:\.\d+)?$/.test(cached.trim()) ? Math.round(Number(cached.trim())).toLocaleString('en-US') : '—';
        }
    }

    async function syncLiveWalletBalance(sessionInfo) {
        const cfg = window.JEVEXA_SUPABASE_CONFIG;
        if (!sessionInfo?.user?.id || !sessionInfo?.accessToken || !cfg?.url || !cfg?.anonKey) return;
        const rev = authRevision;
        try { balanceAbortController?.abort(); } catch (_) {}
        const controller = new AbortController();
        balanceAbortController = controller;
        const tid = setTimeout(() => controller.abort(), 5000);
        try {
            const res = await fetch(
                `${cfg.url}/rest/v1/user_credits?select=balance,monthly_credits,topup_credits,plan&user_id=eq.${encodeURIComponent(sessionInfo.user.id)}&limit=1`,
                {
                    signal: controller.signal,
                    headers: {
                        apikey: cfg.anonKey,
                        Authorization: `Bearer ${sessionInfo.accessToken}`
                    }
                }
            );
            if (rev !== authRevision || !res.ok) return;
            const rows = await res.json().catch(() => []);
            if (rev !== authRevision) return;
            if (Array.isArray(rows) && rows[0] && typeof rows[0] === 'object') {
                if (Number.isFinite(Number(rows[0].balance))) {
                    updateCreditsDisplay(rows[0].balance);
                    const {monthly_credits, topup_credits, plan} = rows[0];
                    const count = document.getElementById('creditsCount');
                    if (count && topup_credits != null) count.title =
                        (plan === 'free' ? 'Welcome: ' : 'Monthly: ') + monthly_credits + ' | Top-up: ' + topup_credits;
                }
                // Live plan is the authority for pricing/checkout CTAs:
                // persist it bound to this user and notify listening pages.
                const livePlan = normalizePlan(rows[0].plan);
                if (livePlan) {
                    try {
                        localStorage.setItem('jevexa_persisted_plan', livePlan);
                        localStorage.setItem('jevexa_persisted_plan_user', String(sessionInfo.user.id));
                    } catch (_) {}
                    dispatchPlanResolved(livePlan, sessionInfo.user.id);
                }
            }
        } catch (_) {
        } finally {
            clearTimeout(tid);
            if (balanceAbortController === controller) {
                balanceAbortController = null;
            }
        }
    }

    // Open the Polar billing portal for plan changes. Reads the session
    // access token from localStorage (same sb-*-auth-token source as
    // readAuthSessionFromStorage; marketing pages have no Supabase SDK).
    // Redirects only to an allowlisted https polar.sh host. r117: falls
    // back to /checkout?plan=X ONLY on the server's explicit
    // no_polar_subscription code (manual/test paid plan, no Polar
    // customer) and only for an upgrade direction — a genuine portal
    // outage or a downgrade never routes to checkout. Else shows the
    // honest server message.
    async function openPolarPortal(options = {}) {
        if (portalOpening) return false;
        portalOpening = true;
        const fallbackPlan = normalizePlan(options.fallbackPlan);
        const currentPlan = normalizePlan(options.currentPlan);
        const fallbackCycle = options.cycle === 'annual' ? 'annual' : 'monthly';
        const PLAN_RANK = { free: 0, lite: 1, pro: 2, max: 3, ultra: 4 };
        const showMessage = (message) => {
            if (typeof window.showToast === 'function') window.showToast(message);
            else window.alert?.(message);
            return false;
        };
        const fail = (message, code) => {
            if (code === 'no_polar_subscription' && fallbackPlan && fallbackPlan !== 'free') {
                if (currentPlan && PLAN_RANK[fallbackPlan] < PLAN_RANK[currentPlan]) {
                    return showMessage('Your current plan is higher than the selected plan. To move to a lower plan, contact support@jevexaai.com so your credits are handled safely.');
                }
                window.location.assign(`/checkout?plan=${encodeURIComponent(fallbackPlan)}&cycle=${fallbackCycle}`);
                return false;
            }
            if (code === 'no_polar_subscription') {
                return showMessage(window.JEVEXA_I18N?.t ? window.JEVEXA_I18N.t("You don't have an active paid subscription yet.") : "You don't have an active paid subscription yet.");
            }
            return showMessage(message);
        };
        try {
            let sessionInfo = readAuthSessionFromStorage();
            if (!sessionInfo?.user?.id) {
                window.location.assign('/login');
                return false;
            }
            if (!sessionInfo.accessToken) {
                // Recently-expired token: refresh once, then re-read.
                await verifyStoredSession();
                sessionInfo = readAuthSessionFromStorage();
            }
            if (!sessionInfo?.accessToken) {
                return fail('Please sign in again to manage your subscription, or email support@jevexaai.com for billing help.');
            }
            const controller = new AbortController();
            const tid = setTimeout(() => controller.abort(), 20000);
            let res;
            try {
                res = await fetch('/api/billing/polar/portal', {
                    method: 'POST',
                    signal: controller.signal,
                    headers: { 'Authorization': `Bearer ${sessionInfo.accessToken}` }
                });
            } finally {
                clearTimeout(tid);
            }
            const data = await res.json().catch(() => ({}));
            const portalUrl = data?.portalUrl || data?.url;
            if (res.ok && portalUrl && isPolarPortalUrl(portalUrl)) {
                window.location.assign(new URL(portalUrl).href);
                return true;
            }
            return fail(data?.error || 'Billing portal is unavailable right now. Please try again later or contact support@jevexaai.com.', data?.code);
        } catch (_) {
            return fail('Could not open the subscription portal. Please retry or email support@jevexaai.com.');
        } finally {
            portalOpening = false;
        }
    }

    async function openBillingPortal() {
        return openPolarPortal();
    }

    async function performLogout() {
        if (typeof window.logoutUser === 'function') {
            return window.logoutUser();
        }
        if (logoutPromise) return logoutPromise;

        logoutPromise = (async () => {
            authRevision += 1;
            try { balanceAbortController?.abort(); } catch (_) {}
            balanceAbortController = null;

            const sessionInfo = readAuthSessionFromStorage();
            const cfg = window.JEVEXA_SUPABASE_CONFIG;

            // Optimistically clear local session & UI immediately so no stale state can re-hydrate
            closeAccountDropdown(false);
            closeMobileNavDrawer();
            clearAuthStorage();
            renderStandaloneNavAuth(null);
            dispatchPlanResolved(null, null);
            window.dispatchEvent(new CustomEvent('jevexa:auth-changed', { detail: { user: null } }));

            // F-03: clear the HttpOnly session cookie as well (best-effort).
            try {
                void fetch('/api/auth/logout', { method: 'POST', credentials: 'include', keepalive: true }).catch(() => {});
            } catch (_) {}
            if (sessionInfo?.accessToken && cfg?.url && cfg?.anonKey) {
                const controller = new AbortController();
                const tid = setTimeout(() => controller.abort(), 3000);
                try {
                    await fetch(`${cfg.url}/auth/v1/logout`, {
                        method: 'POST',
                        signal: controller.signal,
                        headers: {
                            apikey: cfg.anonKey,
                            Authorization: `Bearer ${sessionInfo.accessToken}`
                        }
                    });
                } catch (_) {
                } finally {
                    clearTimeout(tid);
                    clearAuthStorage();
                }
            }
        })();

        try {
            await logoutPromise;
        } finally {
            logoutPromise = null;
        }
    }

    function ensureNavStructure(navActions, navLinks) {
        if (!navActions) return;
        let badge = document.getElementById('creditsBadge');
        if (!badge) {
            badge = document.createElement('a');
            badge.id = 'creditsBadge';
            badge.href = '/';
            badge.className = 'credits-badge';
            badge.style.display = 'none';
            badge.setAttribute('role', 'status');
            badge.setAttribute('aria-live', 'polite');
            badge.setAttribute('aria-label', 'Wallet credit balance');
            badge.innerHTML = '<span class="credits-lightning"><svg class="credits-bolt-svg" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M13.2 2 4.6 13.4h6.1L9.4 22l8.7-11.6h-6.2L13.2 2z"/></svg></span><strong id="creditsCount">—</strong><span>Credits</span>';
            navActions.insertBefore(badge, navActions.firstChild);
        }

        let ctaGroup = navActions.querySelector('.nav-cta-group');
        if (!ctaGroup) {
            const legacyBtn = navActions.querySelector('#pricingNavAuthBtn, .btn-nav');
            ctaGroup = document.createElement('div');
            ctaGroup.className = 'nav-cta-group';
            const loginLink = document.createElement('a');
            loginLink.href = '/login';
            loginLink.className = 'btn btn-nav-login';
            loginLink.dataset.authAction = 'login';
            loginLink.textContent = 'Login';
            if (legacyBtn && legacyBtn.id === 'pricingNavAuthBtn') {
                loginLink.id = 'pricingNavAuthBtn';
                const lbl = document.createElement('span');
                lbl.id = 'pricingNavAuthLabel';
                lbl.textContent = 'Login';
                loginLink.textContent = '';
                loginLink.appendChild(lbl);
            }
            const signupLink = document.createElement('a');
            signupLink.href = '/signup';
            signupLink.className = 'btn btn-nav';
            signupLink.dataset.authAction = 'signup';
            signupLink.innerHTML = '<span>Get Started</span><i class="fas fa-arrow-right"></i>';
            ctaGroup.append(loginLink, signupLink);
            if (legacyBtn) {
                legacyBtn.replaceWith(ctaGroup);
            } else {
                const mobileToggle = document.getElementById('mobileToggle');
                navActions.insertBefore(ctaGroup, mobileToggle || null);
            }
        }

        if (navLinks) {
            navLinks.querySelectorAll('.nav-link-mobile').forEach(el => {
                if (!el.dataset.authStateItem) el.dataset.authStateItem = 'logged-out';
            });
            if (!navLinks.querySelector('.nav-link-mobile[data-auth-action="login"], .nav-link-mobile a[data-auth-action="login"]')) {
                const existingOut = navLinks.querySelector('.nav-link-mobile[data-auth-state-item="logged-out"]');
                if (!existingOut) {
                    const liLogin = document.createElement('li');
                    liLogin.className = 'nav-link-mobile';
                    liLogin.dataset.authStateItem = 'logged-out';
                    liLogin.innerHTML = '<a href="/login" class="nav-link nav-link-cta" data-auth-action="login">Login</a>';
                    const liSignup = document.createElement('li');
                    liSignup.className = 'nav-link-mobile';
                    liSignup.dataset.authStateItem = 'logged-out';
                    liSignup.innerHTML = '<a href="/signup" class="nav-link nav-link-cta nav-link-cta-primary" data-auth-action="signup">Get Started</a>';
                    navLinks.append(liLogin, liSignup);
                }
            }
            if (!navLinks.querySelector('.nav-link-mobile[data-auth-state-item="logged-in"]')) {
                const liAccount = document.createElement('li');
                liAccount.className = 'nav-link-mobile';
                liAccount.dataset.authStateItem = 'logged-in';
                liAccount.hidden = true;
                liAccount.innerHTML = '<a href="/" class="nav-link nav-link-cta nav-link-cta-primary">Account &amp; Wallet</a>';
                const liProfile = document.createElement('li');
                liProfile.className = 'nav-link-mobile';
                liProfile.dataset.authStateItem = 'logged-in';
                liProfile.hidden = true;
                liProfile.innerHTML = '<a href="/profile" class="nav-link nav-link-cta">Profile</a>';
                const liSettings = document.createElement('li');
                liSettings.className = 'nav-link-mobile';
                liSettings.dataset.authStateItem = 'logged-in';
                liSettings.hidden = true;
                liSettings.innerHTML = '<a href="/settings" class="nav-link nav-link-cta">Settings</a>';
                const liLogout = document.createElement('li');
                liLogout.className = 'nav-link-mobile';
                liLogout.dataset.authStateItem = 'logged-in';
                liLogout.hidden = true;
                const mobLogoutBtn = document.createElement('button');
                mobLogoutBtn.type = 'button';
                mobLogoutBtn.className = 'nav-link nav-link-cta nav-link-cta-danger';
                mobLogoutBtn.dataset.accountDrawerAction = 'logout';
                mobLogoutBtn.textContent = 'Logout';
                mobLogoutBtn.addEventListener('click', () => {
                    closeMobileNavDrawer();
                    void performLogout();
                });
                liLogout.appendChild(mobLogoutBtn);
                navLinks.append(liAccount, liProfile, liSettings, liLogout);
            }
        }
    }

    function bindDropdownGlobals() {
        if (dropdownGlobalBound) return;
        dropdownGlobalBound = true;
        document.addEventListener('click', (event) => {
            const accountUi = document.getElementById('jevexaAccountUI');
            const panel = document.getElementById('jevexaProfilePanel');
            if (!accountUi || !panel) return;
            if ((panel.classList.contains('open') || panel.style.display === 'block') && !accountUi.contains(event.target)) {
                closeAccountDropdown(false);
            }
        });
        document.addEventListener('keydown', (event) => {
            if (event.key !== 'Escape') return;
            const panel = document.getElementById('jevexaProfilePanel');
            if (panel && (panel.classList.contains('open') || panel.style.display === 'block')) {
                const wasInside = panel.contains(document.activeElement);
                closeAccountDropdown(wasInside);
            }
        });
    }

    function renderStandaloneNavAuth(sessionInfo) {
        const navActions = document.querySelector('.navbar .nav-actions');
        const navLinks = document.getElementById('navLinks');
        if (!navActions) return;
        ensureNavStructure(navActions, navLinks);
        bindDropdownGlobals();

        const signedIn = Boolean(sessionInfo?.user);
        const ctaGroup = navActions.querySelector('.nav-cta-group');
        const badge = document.getElementById('creditsBadge');
        const countEl = document.getElementById('creditsCount');

        if (ctaGroup) {
            ctaGroup.hidden = signedIn;
            ctaGroup.style.setProperty('display', signedIn ? 'none' : 'flex', signedIn ? 'important' : '');
        }
        if (badge) {
            badge.style.display = signedIn ? 'inline-flex' : 'none';
        }
        if (signedIn) {
            updateCreditsDisplay(null);
        } else if (countEl) {
            countEl.textContent = '—';
        }

        // Remove any legacy standalone account/logout buttons
        document.getElementById('navStandaloneAccount')?.remove();
        document.getElementById('navLogoutBtn')?.remove();
        document.getElementById('jevexaAccountUI')?.remove();

        if (signedIn) {
            const displayName = getUserDisplayName(sessionInfo.user);
            const email = sessionInfo.user?.email || '';
            const initials = getUserInitials(displayName);

            const account = document.createElement('div');
            account.id = 'jevexaAccountUI';

            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'jevexa-account-toggle';
            button.setAttribute('aria-label', 'Open account menu');
            button.setAttribute('aria-haspopup', 'menu');
            button.setAttribute('aria-controls', 'jevexaProfilePanel');
            button.setAttribute('aria-expanded', 'false');
            button.innerHTML = `
                <span class="jevexa-account-avatar" style="position:relative;overflow:hidden">${avatarInnerHtml(sessionInfo.user, initials)}</span>
                <span class="jevexa-account-name">${escapeHtml(displayName)}</span>
                <span class="jevexa-account-caret" aria-hidden="true">⌄</span>
            `;

            const menu = document.createElement('div');
            menu.id = 'jevexaProfilePanel';
            menu.setAttribute('role', 'menu');
            menu.setAttribute('aria-label', 'Account menu');
            menu.innerHTML = `
                <div style="display:flex;gap:12px;align-items:center;padding:8px 6px 14px;border-bottom:1px solid rgba(255,255,255,.08);">
                    <div class="jevexa-account-avatar" style="width:42px;height:42px;font-size:14px;position:relative;overflow:hidden">${avatarInnerHtml(sessionInfo.user, initials)}</div>
                    <div style="min-width:0;flex:1;">
                        <div style="font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(displayName)}</div>
                        <div style="font-size:12px;opacity:.68;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(email)}</div>
                    </div>
                </div>
                <div style="padding:10px 6px 4px;font-size:11px;opacity:.6;text-transform:uppercase;letter-spacing:.08em;">Account</div>
                <a href="/" role="menuitem" class="jevexa-account-menu-item">🏠 Studio &amp; Wallet</a>
                <a href="/profile" role="menuitem" class="jevexa-account-menu-item">👤 Profile</a>
                <a href="/settings" role="menuitem" class="jevexa-account-menu-item">⚙️ Settings</a>
                <a href="/pricing" role="menuitem" class="jevexa-account-menu-item">⚡ Plans &amp; Credits</a>
                <button type="button" role="menuitem" data-account-action="manage-billing" class="jevexa-account-menu-item">💳 Manage Subscription</button>
                <div style="height:1px;background:rgba(255,255,255,.08);margin:8px 0;"></div>
                <button type="button" role="menuitem" data-account-action="logout" class="jevexa-account-menu-item is-danger">↪ Logout</button>
            `;

            button.addEventListener('click', (event) => {
                event.stopPropagation();
                closeMobileNavDrawer();
                const isOpen = !(menu.classList.contains('open') || menu.style.display === 'block');
                menu.classList.toggle('open', isOpen);
                menu.style.display = isOpen ? 'block' : 'none';
                button.setAttribute('aria-expanded', String(isOpen));
            });

            menu.addEventListener('click', (event) => {
                const actionBtn = event.target instanceof Element ? event.target.closest('[data-account-action]') : null;
                if (actionBtn) {
                    const action = actionBtn.dataset.accountAction;
                    closeAccountDropdown(false);
                    if (action === 'logout') {
                        void performLogout();
                    } else if (action === 'manage-billing') {
                        void openBillingPortal();
                    }
                    return;
                }
                const link = event.target instanceof Element ? event.target.closest('a') : null;
                if (link) {
                    closeAccountDropdown(false);
                }
            });

            account.append(button, menu);

            const mobileToggle = document.getElementById('mobileToggle');
            navActions.insertBefore(account, mobileToggle || null);
        }

        if (navLinks) {
            navLinks.querySelectorAll('.nav-link-mobile[data-auth-state-item="logged-out"]').forEach(el => {
                el.hidden = signedIn;
                el.style.display = signedIn ? 'none' : '';
            });
            navLinks.querySelectorAll('.nav-link-mobile[data-auth-state-item="logged-in"]').forEach(el => {
                el.hidden = !signedIn;
                el.style.display = signedIn ? '' : 'none';
            });
        }
    }

    function initNewsletter() {
        const form = document.getElementById('newsletterForm');
        if (!form || form.dataset.navAuthBound === 'true') return;
        form.dataset.navAuthBound = 'true';
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const input = document.getElementById('newsletterEmail');
            const statusEl = document.getElementById('newsletterStatus');
            const btn = form.querySelector('button[type="submit"]');
            const email = input?.value?.trim() || '';
            const setStatus = (msg, isError) => {
                if (!statusEl) return;
                statusEl.textContent = msg;
                statusEl.hidden = !msg;
                statusEl.className = `newsletter-status ${isError ? 'is-error' : 'is-success'}`;
            };
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
                setStatus('Please enter a valid email address.', true);
                input?.focus();
                return;
            }
            if (btn) btn.disabled = true;
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 12000);
            try {
                const res = await fetch('/api/newsletter', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        email,
                        website: form.querySelector('[name="website"]')?.value || ''
                    }),
                    signal: controller.signal
                });
                const data = await res.json().catch(() => ({}));
                if (res.ok && data.success === true) {
                    setStatus(data.message || 'Thank you for subscribing to Jevexa updates!', false);
                    form.reset();
                } else {
                    setStatus(data.error || 'Newsletter subscription is unavailable right now. Please try again later.', true);
                }
            } catch (_) {
                setStatus('Could not connect to newsletter service. Please try again.', true);
            } finally {
                clearTimeout(timer);
                if (btn) btn.disabled = false;
            }
        });
    }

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

    // Verify a recently-expired stored session by refreshing it
    // (marketing pages have no script.js/Supabase SDK). Definitive
    // auth failure clears stale signed-in UI; a network failure keeps
    // the optimistic UI and stored session (auth_unavailable).
    let verifyInFlight = null;
    function verifyStoredSession() {
        if (verifyInFlight) return verifyInFlight;
        verifyInFlight = (async () => {
            const cfg = window.JEVEXA_SUPABASE_CONFIG;
            if (!cfg?.url || !cfg?.anonKey) return;
            let storageKey = null;
            let sess = null;
            try {
                for (let i = 0; i < localStorage.length; i++) {
                    const k = localStorage.key(i);
                    if (k && k.startsWith('sb-') && k.endsWith('-auth-token')) {
                        const parsed = JSON.parse(localStorage.getItem(k) || 'null');
                        const candidate = parsed?.currentSession || parsed?.session || parsed;
                        if (candidate?.user?.id && candidate?.refresh_token) {
                            storageKey = k;
                            sess = candidate;
                            break;
                        }
                    }
                }
            } catch (_) {}
            if (!sess) return;
            const expiryMs = sessionExpiryMs(sess);
            if (expiryMs !== null && expiryMs > Date.now()) return; // still valid
            const rev = authRevision;
            const controller = new AbortController();
            const tid = setTimeout(() => controller.abort(), 8000);
            try {
                const res = await fetch(`${cfg.url}/auth/v1/token?grant_type=refresh_token`, {
                    method: 'POST',
                    signal: controller.signal,
                    headers: { apikey: cfg.anonKey, 'Content-Type': 'application/json' },
                    body: JSON.stringify({ refresh_token: sess.refresh_token })
                });
                if (rev !== authRevision) return;
                if (res.ok) {
                    const data = await res.json().catch(() => null);
                    if (data?.access_token && data?.user?.id) {
                        try {
                            localStorage.setItem(storageKey, JSON.stringify({
                                access_token: data.access_token,
                                refresh_token: data.refresh_token || sess.refresh_token,
                                expires_at: data.expires_at
                                    || Math.floor(Date.now() / 1000) + (Number(data.expires_in) || 3600),
                                expires_in: data.expires_in,
                                token_type: data.token_type || 'bearer',
                                user: data.user
                            }));
                            localStorage.setItem('jevexa_persisted_session', JSON.stringify({
                                user: {
                                    id: data.user.id,
                                    email: data.user.email || '',
                                    user_metadata: {
                                        full_name: data.user.user_metadata?.full_name || '',
                                        name: data.user.user_metadata?.name || '',
                                        avatar_url: data.user.user_metadata?.avatar_url || ''
                                    }
                                },
                                timestamp: Date.now()
                            }));
                        } catch (_) {}
                        const info = readAuthSessionFromStorage();
                        renderStandaloneNavAuth(info);
                        if (info) void syncLiveWalletBalance(info);
                    }
                    return;
                }
                if (res.status === 400 || res.status === 401 || res.status === 403) {
                    clearAuthStorage();
                    renderStandaloneNavAuth(null);
                    dispatchPlanResolved(null, null);
                }
                // 429/5xx: auth unavailable — keep UI + stored session.
            } catch (_) {
                // Network/timeout: keep UI + stored session for retry.
            } finally {
                clearTimeout(tid);
            }
        })().finally(() => { verifyInFlight = null; });
        return verifyInFlight;
    }


    // Overlay deep-link handling. Signed-in: open the profile/settings
    // overlay through the shell's existing controls (drawer actions /
    // JEVEXA_SETTINGS), retrying while script.js restores the session.
    // Signed-out: remember the target for this tab and go to login with
    // the return path preserved; after sign-in we send the user back.
    // Session presence comes from getSessionHint() (user id only, never
    // tokens) — see docs/flexa-complete-security.md for the token model.
    const RETURN_TO_KEY = 'jevexa_return_to';
    let deepLinkHandled = false;

    function storedReturnPath() {
        try { return safeReturnPath(sessionStorage.getItem(RETURN_TO_KEY)); } catch (_) { return null; }
    }

    function rememberReturnPath(path) {
        try { sessionStorage.setItem(RETURN_TO_KEY, path); } catch (_) {}
    }

    function clearReturnPath() {
        try { sessionStorage.removeItem(RETURN_TO_KEY); } catch (_) {}
    }

    // The app shell (index.html, served at every overlay deep link) owns
    // its account UI via script.js. nav-auth must never render its
    // standalone account menu / mobile drawer / telemetry there: the two
    // renderers clobber #jevexaAccountUI and double-bind the drawer.
    // r110 root cause: index.html never loaded nav-auth.js at all, so this
    // deep-link handling never ran on the shell and /settings showed the
    // homepage. script.js now opens the overlay itself; this stays as a
    // shell-safe fallback if the tag is ever added to the shell.
    function isAppShell() {
        return Boolean(document.getElementById('loginModal')
            && document.querySelector('[data-account-drawer-action]'));
    }

    function openOverlayView(view, deepPath) {
        let attempts = 0;
        let openedOnce = false;
        const tryOpen = () => {
            attempts += 1;
            const backdrop = document.getElementById('jevexaAccountBackdrop');
            if (backdrop && backdrop.style.display === 'flex') {
                openedOnce = true;
                return; // open; never reopen after the user closes it
            }
            if (openedOnce) return;
            // User navigated away from the deep link: stop retrying.
            const nowPath = (location.pathname || '/').toLowerCase().replace(/\/+$/, '') || '/';
            if (deepPath && nowPath !== deepPath) return;
            const loginModal = document.getElementById('loginModal');
            if (loginModal && loginModal.classList.contains('open')
                && !getSessionHint().signedIn) {
                // Genuinely signed out: keep the return target so
                // post-login lands back here. A signed-in hint means the
                // login modal was opened prematurely (shell session not
                // restored yet) — keep retrying instead of aborting,
                // which was the r110 mobile /settings failure mode.
                rememberReturnPath(deepPath);
                watchForSignInReturn();
                return;
            }
            let acted = false;
            if (view === 'settings' && window.JEVEXA_SETTINGS?.open) {
                window.JEVEXA_SETTINGS.open();
                acted = true;
            } else {
                const drawerBtn = document.querySelector(
                    `[data-account-drawer-action="${view}"]`);
                const menuBtn = document.querySelector(
                    `[data-account-action="${view}"]`);
                const btn = drawerBtn || menuBtn;
                if (btn) { btn.click(); acted = true; }
            }
            if (!acted) {
                try {
                    window.dispatchEvent(new CustomEvent('jevexa:open-overlay', { detail: { view } }));
                } catch (_) {}
            }
            const after = document.getElementById('jevexaAccountBackdrop');
            if (after && after.style.display === 'flex') { openedOnce = true; return; }
            // 15s window: slow mobile session restore must not expire.
            if (attempts < 60) window.setTimeout(tryOpen, 250);
        };
        tryOpen();
    }

    let signInWatchStarted = false;
    function watchForSignInReturn() {
        if (signInWatchStarted) return;
        signInWatchStarted = true;
        let ticks = 0;
        const timer = window.setInterval(() => {
            ticks += 1;
            const target = storedReturnPath();
            if (!target || ticks > 600) {
                window.clearInterval(timer);
                signInWatchStarted = false;
                return;
            }
            if (getSessionHint().signedIn) {
                window.clearInterval(timer);
                signInWatchStarted = false;
                clearReturnPath();
                const nowPath = (location.pathname || '/').toLowerCase().replace(/\/+$/, '') || '/';
                if (nowPath !== target) {
                    window.location.assign(target);
                } else {
                    // Already on the deep-link URL (premature login modal
                    // case): open the overlay here instead of stranding
                    // the user on the homepage.
                    const view = overlayViewForPath(target);
                    if (view && view !== 'home') openOverlayView(view, target);
                }
            }
        }, 1000);
    }

    function handleOverlayDeepLink() {
        if (deepLinkHandled) return;
        // script.js (shell owner) may already have handled this deep link.
        if (window.__JEVEXA_DEEP_LINK_HANDLED) { deepLinkHandled = true; return; }
        deepLinkHandled = true;
        window.__JEVEXA_DEEP_LINK_HANDLED = true;
        const path = (location.pathname || '/').toLowerCase().replace(/\/+$/, '') || '/';
        // Login/signup may carry ?next=<overlay path>: stash it (allowlist
        // only) and watch for the sign-in to complete in this tab.
        if (path === '/login' || path === '/signup') {
            const next = safeReturnPath(new URLSearchParams(location.search).get('next'));
            if (next) rememberReturnPath(next);
            if (storedReturnPath()) {
                if (getSessionHint().signedIn) {
                    const target = storedReturnPath();
                    clearReturnPath();
                    window.location.assign(target);
                } else {
                    watchForSignInReturn();
                }
            }
            return;
        }
        const view = overlayViewForPath(path);
        if (!view) {
            // Ordinary page: if a return target is pending and the user is
            // now signed in (e.g. login completed on the shell), honour it.
            const target = storedReturnPath();
            if (target && getSessionHint().signedIn) {
                clearReturnPath();
                window.location.assign(target);
            }
            return;
        }
        if (!getSessionHint().signedIn) {
            rememberReturnPath(path);
            window.location.assign('/login?next=' + encodeURIComponent(path));
            return;
        }
        clearReturnPath();
        if (view !== 'home') openOverlayView(view, path);
    }

    function init() {
        applyAppearancePrefs();
        if (isAppShell()) {
            // Shell: script.js owns account UI, drawer, wallet and
            // telemetry. Only the deep-link fallback runs here.
            handleOverlayDeepLink();
            return;
        }
        initMobileNav();
        document.querySelectorAll('.footer a[href]').forEach(link => {
            if (link.origin === location.origin && link.pathname === location.pathname && !link.hash) {
                link.setAttribute('aria-current', 'page');
            }
        });
        initNewsletter();
        const sessionInfo = readAuthSessionFromStorage();
        renderStandaloneNavAuth(sessionInfo);
        handleOverlayDeepLink();
        if (sessionInfo) {
            void syncLiveWalletBalance(sessionInfo);
            void verifyStoredSession();
        }
        const path = (location.pathname || '/').toLowerCase().replace(/\/+$/, '') || '/';
        if (path !== '/admin' && path !== '/admin.html') {
            trackTelemetryEvent('page_view');
            if (path === '/pricing') trackTelemetryEvent('pricing_view');
        }
    }

    window.addEventListener('storage', (event) => {
        if (event.key === 'jevexa_appearance_global') {
            applyAppearancePrefs();
            return;
        }
        if (event.key === 'jevexa_persisted_plan' || event.key === 'jevexa_persisted_plan_user') {
            // Another tab resolved the live plan: forward it if it is
            // bound to the session user in this tab.
            const hint = getSessionHint();
            const plan = getPersistedPlanHint(hint.userId);
            if (hint.signedIn && plan) dispatchPlanResolved(plan, hint.userId);
            return;
        }
        if (isAppShell()) return; // script.js owns shell auth UI/state
        authRevision++;
        if (balanceAbortController) { try { balanceAbortController.abort(); } catch (_) {} }
        if (!event.key || event.key === 'jevexa_persisted_session' || event.key === 'jevexa_persisted_credits' || (event.key.startsWith('sb-') && event.key.endsWith('-auth-token'))) {
            const sessionInfo = readAuthSessionFromStorage();
            renderStandaloneNavAuth(sessionInfo);
            applyAppearancePrefs();
            if (sessionInfo) {
                void syncLiveWalletBalance(sessionInfo);
            } else {
                dispatchPlanResolved(null, null);
            }
        }
    });

    window.JEVEXA_TELEMETRY = { track: trackTelemetryEvent };

    // Shared plan-CTA API for pricing.html / checkout.js. getSessionHint
    // exposes only signed-in presence + user id, never tokens.
    window.JEVEXA_PLAN_CTA = {
        normalizePlan,
        ctaFor,
        isPolarPortalUrl,
        normalizeAppearance,
        applyAppearance: applyAppearancePrefs,
        openPortal: openPolarPortal,
        getSessionHint,
        getPersistedPlanHint,
        getLegacyPersistedPlan,
        get lastResolved() { return lastResolvedPlan; }
    };

    // Apply appearance as early as this deferred script runs (before
    // DOMContentLoaded init) to avoid a flash of default sizing.
    applyAppearancePrefs();

    window.JEVEXA_NAV_AUTH = {
        refresh: () => {
            if (isAppShell()) return;
            const sessionInfo = readAuthSessionFromStorage();
            renderStandaloneNavAuth(sessionInfo);
            if (sessionInfo) void syncLiveWalletBalance(sessionInfo);
        },
        logout: performLogout
    };

    // A-08 PWA offline shell: register /sw.js after load so it never
    // competes with first paint. Skip admin/checkout (sensitive flows);
    // the worker itself never caches /api/* or /config.js.
    if ('serviceWorker' in navigator &&
        !/^\/(admin|checkout)(\/|$)/.test(window.location.pathname)) {
        window.addEventListener('load', () => {
            navigator.serviceWorker.register('/sw.js').catch(() => {});
        }, { once: true });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init, { once: true });
    } else {
        init();
    }
})();
