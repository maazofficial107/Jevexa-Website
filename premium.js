/* JEVEXA PREMIUM JS v3.0 (guarded, reduced-motion aware, cursor spotlight & scroll choreography) */
(function () {
    'use strict';
    const $ = (s, c) => (c || document).querySelector(s);
    const $$ = (s, c) => Array.from((c || document).querySelectorAll(s));
    const motionOK = () => !window.matchMedia('(prefers-reduced-motion: reduce)').matches
        && !document.documentElement.classList.contains('jevexa-reduce-motion');
    const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
    const toast = (m) => { if (typeof showToast === 'function') showToast(m); };
    const bindSafe = (target, type, handler, options) => {
        if (window.JEVEXA_SAFE_INTERACTION?.bind) {
            window.JEVEXA_SAFE_INTERACTION.bind(target, type, handler, options);
        } else {
            target?.addEventListener(type, handler, options?.listenerOptions);
        }
    };

    const progress = $('#scrollProgress');
    const backTop = $('#backToTop');
    const orb = $('#aiOrb');
    let scrollTicking = false;
    let cachedScrollMax = 0;
    let cachedViewportH = window.innerHeight || 1;
    let lastScrollY = -1;
    const refreshScrollMetrics = () => {
        cachedViewportH = window.innerHeight || 1;
        cachedScrollMax = Math.max(1, document.documentElement.scrollHeight - cachedViewportH);
    };
    let metricsRaf = 0;
    const scheduleRefreshScrollMetrics = () => {
        if (metricsRaf) return;
        metricsRaf = requestAnimationFrame(() => {
            metricsRaf = 0;
            refreshScrollMetrics();
        });
    };
    refreshScrollMetrics();
    window.addEventListener('resize', scheduleRefreshScrollMetrics, { passive: true });
    if (typeof ResizeObserver === 'function' && document.body) {
        try {
            const docResizeObs = new ResizeObserver(scheduleRefreshScrollMetrics);
            docResizeObs.observe(document.body);
        } catch (_) {}
    }
    function onScroll() {
        if (scrollTicking) return;
        scrollTicking = true;
        requestAnimationFrame(() => {
            const y = window.scrollY;
            if (y === lastScrollY) {
                scrollTicking = false;
                return;
            }
            lastScrollY = y;
            if (y <= 0) {
                if (progress) progress.style.transform = 'scaleX(0)';
                if (backTop) backTop.classList.remove('visible');
                if (orb && motionOK()) orb.style.transform = '';
                scrollTicking = false;
                return;
            }
            if (cachedScrollMax <= 1) refreshScrollMetrics();
            if (progress) progress.style.transform = 'scaleX(' + Math.min(1, y / cachedScrollMax).toFixed(4) + ')';
            if (backTop) backTop.classList.toggle('visible', y > 600);
            if (orb && motionOK() && y < cachedViewportH * 1.5) orb.style.transform = 'translate3d(0,' + (y * 0.06).toFixed(1) + 'px,0)';
            scrollTicking = false;
        });
    }
    window.addEventListener('scroll', onScroll, { passive: true });
    if (window.scrollY > 0) onScroll();
    else if (progress) progress.style.transform = 'scaleX(0)';
    bindSafe(backTop, 'click', () => window.scrollTo({ top: 0, behavior: motionOK() ? 'smooth' : 'auto' }));

    const glow = $('#cursorGlow');
    if (glow && finePointer && motionOK()) {
        let gx = innerWidth / 2, gy = innerHeight / 2, tx = gx, ty = gy, glowRaf = null;
        const loop = () => {
            gx += (tx - gx) * 0.12; gy += (ty - gy) * 0.12;
            glow.style.transform = 'translate3d(' + (gx - 170).toFixed(1) + 'px,' + (gy - 170).toFixed(1) + 'px,0)';
            if (Math.abs(tx - gx) > 0.5 || Math.abs(ty - gy) > 0.5) glowRaf = requestAnimationFrame(loop); else glowRaf = null;
        };
        document.addEventListener('mousemove', (e) => { if (document.hidden) return; tx = e.clientX; ty = e.clientY; glow.classList.add('visible'); if (!glowRaf) glowRaf = requestAnimationFrame(loop); }, { passive: true });
        document.addEventListener('mouseleave', () => glow.classList.remove('visible'));
    }

    const scheduleScrollReveal = () => {
        if (!motionOK() || !('IntersectionObserver' in window)) return;
        const initReveal = () => {
            const revealTargets = $$(
                '.features .section-header, .features .feature-card, ' +
                '.how-it-works .section-header, .how-it-works .step, ' +
                '.pricing .section-header, .pricing .price-card, ' +
                '.reviews .section-header, .reviews .showcase-card, ' +
                '.faq .section-header, .faq .faq-item, ' +
                '.contact .section-header, .contact .contact-wrapper'
            );
            if (!revealTargets.length) return;
            const foldCutoff = window.innerHeight * 0.96;
            const pending = [];
            revealTargets.forEach((el, idx) => {
                const rect = el.getBoundingClientRect();
                if (rect.top > foldCutoff) {
                    el.classList.add('px-reveal-pending', 'px-reveal-ready');
                    el.style.transitionDelay = `${(idx % 4) * 55}ms`;
                    pending.push(el);
                }
            });
            if (pending.length > 0) {
                const revealEl = (el) => {
                    el.classList.remove('px-reveal-pending');
                    el.classList.add('px-reveal-visible');
                    window.setTimeout(() => {
                        el.classList.remove('px-reveal-ready');
                        el.style.transitionDelay = '';
                    }, 750);
                };
                const io = new IntersectionObserver((entries) => {
                    entries.forEach((entry) => {
                        if (entry.isIntersecting || entry.boundingClientRect.top < window.innerHeight) {
                            revealEl(entry.target);
                            io.unobserve(entry.target);
                        }
                    });
                }, { threshold: 0.06, rootMargin: '0px 0px -32px 0px' });
                pending.forEach((el) => io.observe(el));
                // Anchor jump / fast scroll: anything at or above the
                // viewport reveals immediately, never ghost-invisible.
                const sweep = () => pending.forEach((el) => {
                    if (el.classList.contains('px-reveal-pending') &&
                        el.getBoundingClientRect().top < window.innerHeight + 120) {
                        revealEl(el); io.unobserve(el);
                    }
                });
                let sweepTick = false;
                const sweepThrottled = () => {
                    if (sweepTick) return; sweepTick = true;
                    requestAnimationFrame(() => { sweepTick = false; sweep(); });
                };
                window.addEventListener('hashchange', sweep);
                window.addEventListener('scroll', sweepThrottled, { passive: true });
                window.setTimeout(() => {
                    pending.forEach((el) => {
                        if (el.classList.contains('px-reveal-pending')) {
                            const rect = el.getBoundingClientRect();
                            if (rect.top < window.innerHeight + 120) {
                                revealEl(el);
                                io.unobserve(el);
                            }
                        }
                    });
                }, 1800);
            }
        };
        // Avoid forcing synchronous layout across content-visibility:auto sections during initial homepage load
        if (document.getElementById('home') && window.scrollY < 40) {
            window.addEventListener('scroll', initReveal, { once: true, passive: true });
        } else {
            initReveal();
        }
    };

    let enhancementsScheduled = false;
    const triggerUiEnhancements = () => {
        if (enhancementsScheduled) return;
        enhancementsScheduled = true;
        scheduleUiEnhancements();
        scheduleScrollReveal();
    };
    const scheduleUiEnhancements = () => {
    // Interactive Cursor Spotlight (--mouse-x, --mouse-y) on Launcher, Feature, Pricing & Showcase Cards
    if (finePointer) {
        const spotlightCards = $$('.tool-launcher-card, .feature-card, .price-card, .showcase-card');
        const rectClearers = [];
        let rectClearFrame = 0;
        window.addEventListener('scroll', () => {
            if (rectClearFrame) return;
            rectClearFrame = requestAnimationFrame(() => {
                rectClearFrame = 0;
                for (const clearRect of rectClearers) clearRect();
            });
        }, { passive: true });
        spotlightCards.forEach((card) => {
            let spotRaf = null;
            let cardRect = null;
            rectClearers.push(() => { cardRect = null; });
            card.addEventListener('pointerenter', (e) => {
                cardRect = card.getBoundingClientRect();
                if (e.pointerType === 'mouse' && (e.clientX || e.clientY)) {
                    card.style.setProperty('--mouse-x', `${(e.clientX - cardRect.left).toFixed(1)}px`);
                    card.style.setProperty('--mouse-y', `${(e.clientY - cardRect.top).toFixed(1)}px`);
                }
            }, { passive: true });
            card.addEventListener('pointermove', (e) => {
                if (e.pointerType !== 'mouse' || spotRaf) return;
                spotRaf = requestAnimationFrame(() => {
                    if (!cardRect) cardRect = card.getBoundingClientRect();
                    const x = (e.clientX - cardRect.left).toFixed(1);
                    const y = (e.clientY - cardRect.top).toFixed(1);
                    card.style.setProperty('--mouse-x', `${x}px`);
                    card.style.setProperty('--mouse-y', `${y}px`);
                    spotRaf = null;
                });
            }, { passive: true });
            card.addEventListener('pointerleave', () => {
                cardRect = null;
                if (spotRaf) { cancelAnimationFrame(spotRaf); spotRaf = null; }
            }, { passive: true });
        });
    }

    if (finePointer && motionOK()) {
        $$('.tilt-card').forEach(card => {
            let raf = null;
            let r = null;
            card.addEventListener('pointerenter', () => {
                r = card.getBoundingClientRect();
            }, { passive: true });
            card.addEventListener('pointermove', (e) => {
                if (e.pointerType !== 'mouse' || raf) return;
                raf = requestAnimationFrame(() => {
                    if (!r) r = card.getBoundingClientRect();
                    const px = (e.clientX - r.left) / r.width - 0.5;
                    const py = (e.clientY - r.top) / r.height - 0.5;
                    card.style.transform = 'perspective(900px) rotateX(' + (-py * 5).toFixed(2) + 'deg) rotateY(' + (px * 5).toFixed(2) + 'deg) translateY(-4px)';
                    raf = null;
                });
            }, { passive: true });
            card.addEventListener('pointerleave', () => {
                r = null;
                if (raf) { cancelAnimationFrame(raf); raf = null; }
                card.style.transform = '';
            }, { passive: true });
        });
        $$('.btn-magnetic').forEach(btn => {
            let r = null;
            let raf = null;
            btn.addEventListener('pointerenter', () => {
                r = btn.getBoundingClientRect();
            }, { passive: true });
            btn.addEventListener('pointermove', (e) => {
                if (e.pointerType !== 'mouse' || raf) return;
                raf = requestAnimationFrame(() => {
                    if (!r) r = btn.getBoundingClientRect();
                    const dx = (e.clientX - r.left - r.width / 2) * 0.12;
                    const dy = (e.clientY - r.top - r.height / 2) * 0.25;
                    btn.style.transform = 'translate(' + dx.toFixed(1) + 'px,' + dy.toFixed(1) + 'px)';
                    raf = null;
                });
            }, { passive: true });
            btn.addEventListener('pointerleave', () => {
                r = null;
                if (raf) { cancelAnimationFrame(raf); raf = null; }
                btn.style.transform = '';
            }, { passive: true });
        });
    }
    };
    window.setTimeout(triggerUiEnhancements, 0);

    bindSafe(document, 'click', (e) => {
        const btn = e.target.closest('.btn');
        if (!btn || !motionOK()) return;
        const r = btn.getBoundingClientRect();
        const span = document.createElement('span');
        const size = Math.max(r.width, r.height);
        span.className = 'px-ripple';
        span.style.width = span.style.height = size + 'px';
        span.style.left = (e.clientX - r.left - size / 2) + 'px';
        span.style.top = (e.clientY - r.top - size / 2) + 'px';
        btn.appendChild(span);
        setTimeout(() => span.remove(), 700);
    }, {
        matches: e => e.target instanceof Element && Boolean(e.target.closest('.btn')),
        getKey: e => e.target instanceof Element ? e.target.closest('.btn') || document : document,
        preventDefaultOnDebounce: false
    });

    setTimeout(() => { if (!window.AOS) document.documentElement.classList.add('aos-fallback'); }, 2500);
    const toastEl = $('#toast');
    if (toastEl && 'MutationObserver' in window) {
        new MutationObserver(() => {
            const t = (toastEl.textContent || '').trim();
            toastEl.classList.remove('toast-success', 'toast-error', 'toast-warning');
            if (/^[✕✖×]/.test(t) || /could not|failed|error|unavailable|went wrong/i.test(t)) toastEl.classList.add('toast-error');
            else if (/^[✓✔]/.test(t) || /success|saved|updated|sent|welcome|downloaded|subscribed/i.test(t)) toastEl.classList.add('toast-success');
            else if (/^[⚠]/.test(t) || /please|coming soon|launching soon/i.test(t)) toastEl.classList.add('toast-warning');
        }).observe(toastEl, { childList: true, characterData: true, subtree: true });
    }
    const pwToggle = $('#passwordToggle');
    const pwInput = $('#loginPassword');
    bindSafe(pwToggle, 'click', () => {
        if (!pwInput) return;
        const show = pwInput.type === 'password';
        pwInput.type = show ? 'text' : 'password';
        pwToggle.setAttribute('aria-pressed', String(show));
        pwToggle.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
        pwToggle.innerHTML = show ? '<i class="fas fa-eye-slash"></i>' : '<i class="fas fa-eye"></i>';
        pwInput.focus({ preventScroll: true });
    });
    bindSafe($('#forgotPasswordLink'), 'click', (e) => {
        e.preventDefault();
        if (typeof window.JEVEXA_OPEN_FORGOT_PASSWORD === 'function') {
            window.JEVEXA_OPEN_FORGOT_PASSWORD();
        }
    });
    const newsletterEl = $('#newsletterForm');
    if (newsletterEl && !window.JEVEXA_SAFE_INTERACTION) {
        newsletterEl.addEventListener('submit', async (e) => {
            e.preventDefault();
            const input = $('#newsletterEmail');
            const email = (input?.value || '').trim();
            if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { toast('⚠ Please enter a valid email address.'); input?.focus(); return; }
            const btn = e.target.querySelector('button[type="submit"]');
            if (btn) btn.disabled = true;
            const newsletterController = new AbortController();
            const newsletterTimeoutId = setTimeout(() => newsletterController.abort(), 10000);
            try {
                const res = await fetch('/api/newsletter', {
                    method: 'POST',
                    signal: newsletterController.signal,
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ email })
                });
                const data = await res.json().catch(() => ({}));
                if (res.ok && data.success !== false) {
                    toast('✓ ' + (data.message || 'Subscribed! Welcome to the JEVEXA insider list.'));
                    if (input) input.value = '';
                } else {
                    toast(data.error || 'Subscription failed. Please try again.');
                }
            } catch (err) {
                toast(err?.name === 'AbortError'
                    ? '⚠ Subscription timed out. Please try again.'
                    : '⚠ Could not connect to newsletter service. Please try again.');
            } finally {
                clearTimeout(newsletterTimeoutId);
                if (btn) btn.disabled = false;
            }
        });
    }
    if (!window.JEVEXA_PAYMENT_RETURN_HANDLED && window.JEVEXA_SUPABASE_CONFIG?.paymentsPaused === false) {
        try {
            const params = new URLSearchParams(window.location.search);
            const payment = params.get('payment');
            if (payment === 'return') {
                toast('✓ Payment return received. Credits appear automatically once the payment is confirmed.');
                setTimeout(() => { window.JEVEXA_SETTINGS?.refreshCredits?.(); }, 2500);
                params.delete('payment');
                history.replaceState(null, '', window.location.pathname + (params.toString() ? '?' + params.toString() : '') + window.location.hash);
            } else if (payment === 'cancelled') {
                toast('⚠ Checkout was cancelled. No charge was made.');
                params.delete('payment');
                history.replaceState(null, '', window.location.pathname + (params.toString() ? '?' + params.toString() : '') + window.location.hash);
            }
        } catch { /* noop */ }
    }
    $('#contactForm')?.addEventListener('submit', (e) => {
        const hp = $('#contactWebsite');
        if (hp && hp.value) { e.stopImmediatePropagation(); e.preventDefault(); }
    }, true);
    const chatWin = $('#chatbotWindow');
    if (chatWin && 'MutationObserver' in window) {
        let wasOpen = chatWin.classList.contains('open');
        new MutationObserver(() => {
            const isOpen = chatWin.classList.contains('open');
            if (isOpen && !wasOpen && !chatWin.contains(document.activeElement)
                && !chatWin.querySelector('[role="dialog"]:not([hidden])')) {
                $('#chatInput')?.focus({ preventScroll: true });
            }
            wasOpen = isOpen;
        }).observe(chatWin, { attributes: true, attributeFilter: ['class'] });
    }
    document.addEventListener('keydown', (e) => {
        if (window.JEVEXA_SAFE_INTERACTION) return;
        if (e.key !== 'Escape' || !chatWin?.classList.contains('open')) return;
        // r92: Escape closes menus/modals only. On the chatbot tool page
        // closing the window reveals the homepage (looks like navigation),
        // so never close there; also keep chat open while any menu,
        // dialog or popover inside it is open.
        const path = window.location.pathname.replace(/\/+$/, '');
        if (path === '/tools/ai-chatbot' || path === '/tools/ai-chat' || path === '/tools/chatbot') return;
        if (chatWin.querySelector('#chatPlusMenu:not([hidden]), .chat-select-menu:not([hidden]), [role="dialog"]:not([hidden]), :popover-open')) return;
        chatWin.classList.remove('open');
    });
    const yearEl = $('#year');
    if (yearEl) yearEl.textContent = String(new Date().getFullYear());
})();
