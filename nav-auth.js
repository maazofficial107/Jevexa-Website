(() => {
    'use strict';

    function escapeHtml(str) {
        return String(str || '').replace(/[&<>"']/g, ch => ({
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#39;'
        })[ch]);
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
                    if (sess?.user?.id) {
                        user = sess.user;
                        accessToken = sess.access_token || null;
                        break;
                    }
                }
            }
            if (!user) {
                const rawPersisted = localStorage.getItem('jevexa_persisted_session');
                if (rawPersisted) {
                    const parsed = JSON.parse(rawPersisted);
                    if (parsed?.user?.id) user = parsed.user;
                }
            }
        } catch (_) {}
        return user ? { user, accessToken } : null;
    }

    function clearAuthStorage() {
        try {
            localStorage.removeItem('jevexa_persisted_session');
            localStorage.removeItem('jevexa_persisted_credits');
            localStorage.removeItem('jevexa_persisted_plan');
            localStorage.removeItem('jevexa_chat_settings_global');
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
        } catch (_) {}
    }

    function initMobileNav() {
        const toggle = document.getElementById('mobileToggle');
        const navLinks = document.getElementById('navLinks');
        if (!toggle || !navLinks || toggle.dataset.navAuthInit === 'true') return;
        toggle.dataset.navAuthInit = 'true';

        const closeDrawer = () => {
            navLinks.classList.remove('open');
            toggle.classList.remove('active');
            toggle.setAttribute('aria-expanded', 'false');
        };

        toggle.addEventListener('click', (e) => {
            e.stopPropagation();
            const isOpen = navLinks.classList.toggle('open');
            toggle.classList.toggle('active', isOpen);
            toggle.setAttribute('aria-expanded', String(isOpen));
        });

        document.addEventListener('click', (e) => {
            if (navLinks.classList.contains('open') && !navLinks.contains(e.target) && !toggle.contains(e.target)) {
                closeDrawer();
            }
        });

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && navLinks.classList.contains('open')) {
                closeDrawer();
            }
        });

        navLinks.querySelectorAll('a').forEach(link => {
            link.addEventListener('click', closeDrawer);
        });
    }

    function updateCreditsDisplay(balance) {
        const countEl = document.getElementById('creditsCount');
        if (!countEl) return;
        if (balance !== null && balance !== undefined && balance !== '' && Number.isFinite(Number(balance))) {
            const clean = Math.max(0, Math.floor(Number(balance)));
            countEl.textContent = clean.toLocaleString();
            try { localStorage.setItem('jevexa_persisted_credits', String(clean)); } catch (_) {}
        } else {
            let cached = '';
            try { cached = localStorage.getItem('jevexa_persisted_credits') || ''; } catch (_) {}
            countEl.textContent = /^\d+$/.test(cached.trim()) ? Number(cached.trim()).toLocaleString() : '—';
        }
    }

    async function syncLiveWalletBalance(sessionInfo) {
        const cfg = window.JEVEXA_SUPABASE_CONFIG;
        if (!sessionInfo?.user?.id || !sessionInfo?.accessToken || !cfg?.url || !cfg?.anonKey) return;
        const controller = new AbortController();
        const tid = setTimeout(() => controller.abort(), 5000);
        try {
            const res = await fetch(
                `${cfg.url}/rest/v1/user_credits?select=balance,plan&user_id=eq.${encodeURIComponent(sessionInfo.user.id)}&limit=1`,
                {
                    signal: controller.signal,
                    headers: {
                        apikey: cfg.anonKey,
                        Authorization: `Bearer ${sessionInfo.accessToken}`
                    }
                }
            );
            if (!res.ok) return;
            const rows = await res.json().catch(() => []);
            if (Array.isArray(rows) && rows[0] && Number.isFinite(Number(rows[0].balance))) {
                updateCreditsDisplay(rows[0].balance);
                if (typeof rows[0].plan === 'string' && rows[0].plan.trim()) {
                    try { localStorage.setItem('jevexa_persisted_plan', rows[0].plan.trim().toLowerCase()); } catch (_) {}
                }
            }
        } catch (_) {
        } finally {
            clearTimeout(tid);
        }
    }

    async function performLogout() {
        const sessionInfo = readAuthSessionFromStorage();
        const cfg = window.JEVEXA_SUPABASE_CONFIG;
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
            }
        }
        clearAuthStorage();
        renderStandaloneNavAuth(null);
        window.dispatchEvent(new CustomEvent('jevexa:auth-changed', { detail: { user: null } }));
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
            badge.innerHTML = '<span class="credits-lightning">ϟ</span><strong id="creditsCount">—</strong><span>Credits</span>';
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
                const liLogout = document.createElement('li');
                liLogout.className = 'nav-link-mobile';
                liLogout.dataset.authStateItem = 'logged-in';
                liLogout.hidden = true;
                const mobLogoutBtn = document.createElement('button');
                mobLogoutBtn.type = 'button';
                mobLogoutBtn.className = 'nav-link nav-link-cta';
                mobLogoutBtn.style.cssText = 'cursor:pointer;border-color:rgba(248,113,113,0.35);color:#fecaca;background:rgba(239,68,68,0.1);';
                mobLogoutBtn.textContent = 'Logout';
                mobLogoutBtn.addEventListener('click', performLogout);
                liLogout.appendChild(mobLogoutBtn);
                navLinks.append(liAccount, liLogout);
            }
        }
    }

    function renderStandaloneNavAuth(sessionInfo) {
        const navActions = document.querySelector('.navbar .nav-actions');
        const navLinks = document.getElementById('navLinks');
        if (!navActions) return;
        ensureNavStructure(navActions, navLinks);

        const signedIn = Boolean(sessionInfo?.user);
        const ctaGroup = navActions.querySelector('.nav-cta-group');
        const badge = document.getElementById('creditsBadge');

        if (ctaGroup) {
            ctaGroup.hidden = signedIn;
            ctaGroup.style.setProperty('display', signedIn ? 'none' : 'flex', signedIn ? 'important' : '');
        }
        if (badge) {
            badge.style.display = signedIn ? 'inline-flex' : 'none';
        }
        if (signedIn) {
            updateCreditsDisplay(null);
        }

        document.getElementById('navStandaloneAccount')?.remove();
        document.getElementById('navLogoutBtn')?.remove();

        if (signedIn) {
            const displayName = sessionInfo.user?.user_metadata?.full_name
                || sessionInfo.user?.user_metadata?.name
                || (sessionInfo.user?.email ? sessionInfo.user.email.split('@')[0] : 'Account');
            const accountLink = document.createElement('a');
            accountLink.id = 'navStandaloneAccount';
            accountLink.href = '/';
            accountLink.className = 'btn btn-nav-login';
            accountLink.setAttribute('aria-label', `Account (${displayName})`);
            accountLink.innerHTML = `<i class="fas fa-user-circle" aria-hidden="true" style="margin-right:6px;"></i><span>${escapeHtml(displayName.slice(0, 14))}</span>`;
            accountLink.style.cssText = 'padding:8px 14px;font-size:13px;';

            const logoutBtn = document.createElement('button');
            logoutBtn.id = 'navLogoutBtn';
            logoutBtn.type = 'button';
            logoutBtn.className = 'btn btn-ghost btn-sm nav-logout-btn';
            logoutBtn.setAttribute('aria-label', 'Log out');
            logoutBtn.textContent = 'Logout';
            logoutBtn.style.cssText = 'padding:8px 12px;border-radius:999px;border:1px solid rgba(248,113,113,0.35);background:rgba(239,68,68,0.12);color:#fecaca;font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap;';
            logoutBtn.addEventListener('click', performLogout);

            const mobileToggle = document.getElementById('mobileToggle');
            navActions.insertBefore(accountLink, mobileToggle || null);
            navActions.insertBefore(logoutBtn, mobileToggle || null);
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

    function init() {
        initMobileNav();
        const sessionInfo = readAuthSessionFromStorage();
        renderStandaloneNavAuth(sessionInfo);
        if (sessionInfo) {
            void syncLiveWalletBalance(sessionInfo);
        }
    }

    window.JEVEXA_NAV_AUTH = {
        refresh: () => {
            const sessionInfo = readAuthSessionFromStorage();
            renderStandaloneNavAuth(sessionInfo);
            if (sessionInfo) void syncLiveWalletBalance(sessionInfo);
        },
        logout: performLogout
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init, { once: true });
    } else {
        init();
    }
})();
