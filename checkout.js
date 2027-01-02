/**
 * JEVEXA checkout controller (externalised r53 so checkout.html has no
 * parser-blocking inline script; loaded with defer after config/truth).
 */
        (function () {
            const cfg = window.JEVEXA_SUPABASE_CONFIG || {};
            const plans = window.JEVEXA_TRUTH?.plans;
            const copy = window.JEVEXA_TRUTH?.billingCopy || {};
            const cancelLine = copy.cancelAnytime || 'Cancel anytime; support: support@jevexaai.com.';
            const resetLine = copy.monthlyCreditReset || 'Monthly credits reset each billing cycle; unused credits do not roll over.';
            const subPaymentLine = copy.subscriptionTermsSummary || ('Subscriptions renew automatically until canceled. Credits refresh monthly, including on annual plans. ' + resetLine);
            const boostPaymentLine = copy.boostOneTimeSummary || 'One-time purchase — no auto-renewal. Plan credits are used first; Boost credits are spent after plan credits and stay available while your account is active.';
            const boostRulesLine = copy.boostRulesCompact || 'One-time payment — no auto-renewal. Boost credits are spent after plan credits, stay available while your account is active, and are non-refundable once delivered (except billing errors/law). Support: support@jevexaai.com.';
            const pendingTelemetry = [];
            const track = (event, detail = {}) => {
                try {
                    if (window.JEVEXA_TELEMETRY?.track) window.JEVEXA_TELEMETRY.track(event, detail);
                    else pendingTelemetry.push([event, detail]);
                } catch {}
            };
            window.addEventListener?.('DOMContentLoaded', () => {
                if (!window.JEVEXA_TELEMETRY?.track) return;
                while (pendingTelemetry.length) {
                    const [ev, d] = pendingTelemetry.shift();
                    try { window.JEVEXA_TELEMETRY.track(ev, d); } catch {}
                }
            }, { once: true });
            const params = new URLSearchParams(location.search);
            const button = document.getElementById('checkoutProceedBtn');
            const free = document.getElementById('checkoutFreeCta');
            const status = document.getElementById('checkoutActionStatus');
            const show = text => { status.hidden = !text; status.textContent = text; };
            if (!plans) { show('Could not load plans. Please refresh the page.'); return; }
            let packKey = params.get('pack');
            const packs = window.JEVEXA_TRUTH?.packs || {};
            let pack = Object.hasOwn(packs, packKey) ? packs[packKey] : null;
            const invalidPack = params.has('pack') && !pack;
            const basePolarReady = cfg.paymentsPaused === false && cfg.paymentProviders?.polar === true;
            // r98n: pack readiness is decided server-side (catalog resolution at
            // checkout submit, honest error if truly missing). An unlisted pack
            // in a cold-isolate config must not dead-end a real buyer.
            const isReady = () => basePolarReady;
            let ready = isReady();
            let client;
            try {
                if (cfg.url && cfg.anonKey) client = window.supabase?.createClient(cfg.url, cfg.anonKey);
            } catch {}
            const token = async () => (await client?.auth.getSession())?.data?.session?.access_token;
            const defaultPlan = Object.hasOwn(plans, window.JEVEXA_TRUTH?.defaultCheckoutPlan) ? window.JEVEXA_TRUTH.defaultCheckoutPlan : 'lite';
            let key = params.get('plan') || defaultPlan;
            if (key === 'starter') key = 'lite';
            if (key === 'business') key = 'max';
            if (!Object.hasOwn(plans, key)) key = defaultPlan;
            let cycle = ['annual', 'yearly'].includes(params.get('cycle')) ? 'annual' : 'monthly';
            const choices = document.querySelectorAll('[data-checkout-plan], [data-checkout-cycle]');
            const text = (id, value) => {
                const el = document.getElementById(id);
                if (el) el.textContent = value;
            };
            const setHidden = (el, hidden) => {
                if (el) el.hidden = hidden;
            };
            const setDisabled = (el, disabled) => {
                if (el) el.disabled = disabled;
            };
            const setAttr = (el, name, value) => {
                el?.setAttribute?.(name, value);
            };
            const fmt = n => n.toLocaleString('en-US');
            const pageTitleEl = document.querySelector?.('.page-title');
            const pageSubtitleEl = document.querySelector?.('.page-subtitle');
            const planTabsEl = document.querySelector?.('.checkout-plan-tabs');
            const planHeadingEl = document.getElementById('checkoutPlanHeading') || document.querySelector?.('.checkout-panel h2');
            const paymentHeadingEl = document.getElementById('checkoutPaymentHeading') || document.querySelector?.('.checkout-panel h2:nth-of-type(2)');
            const paymentCopyEl = document.getElementById('checkoutPaymentCopy') || document.querySelector?.('.checkout-panel p');
            const summaryPanelEl = document.getElementById('checkoutSummaryPanel') || document.querySelector?.('aside.checkout-panel');
            const cycleRowEl = document.getElementById('checkoutCycleRow');
            const switchPlanBtn = document.getElementById('summarySwitchPlanBtn');
            const removePackBtn = document.getElementById('summaryRemovePackBtn');
            const planSwitcherEl = document.getElementById('summaryPlanSwitcher');
            const planSelectEl = document.getElementById('summaryPlanSelect');
            const cycleFieldEl = document.getElementById('summaryCycleField');
            const cycleSelectEl = document.getElementById('summaryCycleSelect');
            const switcherDoneBtn = document.getElementById('summarySwitcherDoneBtn');
            const managePlanEl = document.getElementById('checkoutManagePlan');
            const guestPanelEl = document.getElementById('guestCheckoutPanel');
            const guestEmailEl = document.getElementById('guestCheckoutEmail');
            const guestNameEl = document.getElementById('guestCheckoutName');
            const guestErrorEl = document.getElementById('guestCheckoutError');
            const guestClaimEl = document.getElementById('guestClaimPanel');
            const guestClaimEmailEl = document.getElementById('guestClaimEmail');
            const guestClaimBtn = document.getElementById('guestClaimBtn');
            const guestClaimStatusEl = document.getElementById('guestClaimStatus');
            const isGuestReturn = params.get('guest') === '1';
            const showGuestError = msg => { if (guestErrorEl) { guestErrorEl.hidden = !msg; guestErrorEl.textContent = msg || ''; } };
            const syncGuestPanel = paidSelection => {
                const showGuest = hasSession === false && paidSelection && ready && !isGuestReturn;
                setHidden(guestPanelEl, !showGuest);
                if (guestPanelEl) guestPanelEl.hidden = !showGuest;
            };
            const managePlanTextEl = document.getElementById('checkoutManagePlanText');
            const managePortalBtn = document.getElementById('checkoutManagePortalBtn');
            const billingTermsItemEl = document.getElementById('summaryBillingTermsItem');
            const resetPolicyItemEl = document.getElementById('summaryResetPolicyItem');
            const boostRulesItemEl = document.getElementById('summaryBoostRulesItem');
            const defaultPageTitle = pageTitleEl?.innerHTML || 'Plan Summary &amp; <span class="gradient-text">Checkout</span>';
            let busy = false;
            let hasSession = null;
            // r136 currency: display prices convert from the USD base via
            // live rates (currency.js); the charge is USD unless the server
            // confirms a catalog price in the selected currency. When the
            // selected currency is not USD, a prominent USD-charge banner
            // plus an explicit acknowledgement gate the Pay button.
            const chargeBannerEl = document.getElementById('checkoutChargeBanner');
            const chargeBannerTextEl = document.getElementById('checkoutChargeBannerText');
            const chargeAckEl = document.getElementById('checkoutChargeAck');
            const chargeAckLabelEl = document.getElementById('checkoutChargeAckLabel');
            const summaryUsdBaseEl = document.getElementById('summaryUsdBase');
            let chargeAcknowledged = false;
            const currencyApi = () => window.JEVEXA_CURRENCY || null;
            const selectedCurrency = () => currencyApi()?.getSelected?.() || 'USD';
            // r179: Free is zero in the SELECTED currency everywhere
            // (option list, plan tab, aria-label, summary) — never a
            // stray "$0" next to non-USD prices.
            const freeZeroLabel = () => {
                const api = currencyApi();
                const code = selectedCurrency();
                return api?.formatAmount
                    ? api.formatAmount(0, code, { trimZeroCents: true })
                    : (code === 'USD' ? '$0' : code + ' 0');
            };
            const currentUsdPrice = () => pack ? pack.cents / 100
                : (key !== 'free' ? plans[key][cycle + 'Price'] : 0);
            // r138 M2 charge-aware frontend: the server declares the
            // exact catalog charge (currency + minor amount) for the
            // current selection + selected currency via
            // GET /api/billing/charge-quote BEFORE any session exists.
            // Banner, acknowledgement, summary and Pay button are all
            // driven by that declaration, never by a hardcoded USD
            // assumption: if the catalog later carries e.g. a PKR
            // price, the UI shows that exact PKR amount and the USD
            // acknowledgement disappears with no code change. USD
            // selections need no wait (the catalog USD price is
            // mandatory and exact server-side). A failed quote falls
            // back to the USD truth + acknowledgement, and the
            // session-vs-declaration check below still stops any
            // redirect whose charge differs from what was shown.
            let chargeQuote = { key: '', status: 'idle', charges: null, charge: null };
            const selectionChargeKey = () => pack ? 'boost_' + packKey : key + '_' + cycle;
            const quoteKey = () => selectionChargeKey() + '|' + selectedCurrency();
            const usdDeclaration = () => ({
                chargeCurrency: 'USD',
                chargeAmountMinor: Math.round(currentUsdPrice() * 100),
                selectedCurrency: selectedCurrency(),
                estimateOnly: selectedCurrency() !== 'USD'
            });
            const declaredCharge = () => {
                if (currentUsdPrice() <= 0) return null;
                if (selectedCurrency() === 'USD') return usdDeclaration();
                if (chargeQuote.key !== quoteKey()) return null;
                if (chargeQuote.status === 'ready' && chargeQuote.charge) return chargeQuote.charge;
                if (chargeQuote.status === 'fallback') return usdDeclaration();
                return null;
            };
            const quoteLoading = () => currentUsdPrice() > 0
                && selectedCurrency() !== 'USD' && !declaredCharge();
            const ackRequired = () => {
                const declared = declaredCharge();
                return Boolean(declared) && declared.chargeCurrency !== selectedCurrency();
            };
            const exactChargeMode = () => {
                const declared = declaredCharge();
                return Boolean(declared) && !declared.estimateOnly
                    && declared.chargeCurrency === selectedCurrency()
                    && selectedCurrency() !== 'USD';
            };
            const formatCharge = charge => {
                if (!charge) return '';
                const api = currencyApi();
                if (api?.formatMinor) return api.formatMinor(charge.chargeAmountMinor, charge.chargeCurrency);
                return charge.chargeCurrency === 'USD'
                    ? 'USD $' + (charge.chargeAmountMinor / 100).toFixed(2)
                    : charge.chargeCurrency + ' ' + charge.chargeAmountMinor;
            };
            const validQuoteCharge = (charge, selected) => Boolean(charge)
                && typeof charge.chargeCurrency === 'string'
                && /^[A-Z]{3}$/.test(charge.chargeCurrency)
                && Number.isInteger(charge.chargeAmountMinor)
                && charge.chargeAmountMinor > 0
                && String(charge.selectedCurrency || selected).toUpperCase() === selected;
            const ensureChargeQuote = (force = false) => {
                if (currentUsdPrice() <= 0) return Promise.resolve(null);
                const wantedKey = quoteKey();
                if (!force && chargeQuote.key === wantedKey
                    && chargeQuote.status !== 'idle') return Promise.resolve(declaredCharge());
                const selected = selectedCurrency();
                const query = pack
                    ? 'pack=' + encodeURIComponent(packKey)
                    : 'plan=' + encodeURIComponent(key) + '&cycle=' + encodeURIComponent(cycle);
                chargeQuote = { key: wantedKey, status: 'loading', charges: chargeQuote.charges, charge: null };
                return fetch('/api/billing/charge-quote?currency=' + encodeURIComponent(selected)
                    + '&' + query, { headers: { Accept: 'application/json' },
                        signal: AbortSignal.timeout(8000) })
                    .then(res => res.json().catch(() => null).then(data => ({ ok: res.ok, data })))
                    .then(({ ok, data }) => {
                        if (chargeQuote.key !== wantedKey) return declaredCharge();
                        if (ok && data?.ok === true && validQuoteCharge(data.charge, selected)) {
                            chargeQuote = { key: wantedKey, status: 'ready',
                                charges: data.charges && typeof data.charges === 'object' ? data.charges : null,
                                charge: data.charge };
                        } else if (chargeQuote.status === 'loading') {
                            chargeQuote = { key: wantedKey, status: 'fallback', charges: null, charge: null };
                        }
                        render();
                        return declaredCharge();
                    })
                    .catch(() => {
                        if (chargeQuote.key === wantedKey && chargeQuote.status === 'loading') {
                            chargeQuote = { key: wantedKey, status: 'fallback', charges: null, charge: null };
                            render();
                        }
                        return declaredCharge();
                    });
            };
            const displayPrice = (usd, suffix = '') => {
                const api = currencyApi();
                const label = api?.formatUSDPrice ? api.formatUSDPrice(usd) : '$' + usd.toFixed(2);
                return label + suffix;
            };
            // Exact declared label for a plan/cycle or pack when the
            // catalog charges the selected currency; otherwise the
            // converted estimate (or USD) as before.
            const chargeLabelFor = (chargeKey, usd, suffix = '') => {
                const charge = chargeQuote.charges?.[chargeKey];
                if (charge && !charge.estimateOnly
                    && charge.chargeCurrency === selectedCurrency()
                    && selectedCurrency() !== 'USD'
                    && validQuoteCharge(charge, selectedCurrency()))
                    return formatCharge(charge) + suffix;
                // r139/r142 display=charge: plan and Boost cards/
                // summary never flash an FX estimate while the catalog
                // declaration loads. Estimate display remains only
                // when declared estimateOnly (KWD / non-catalog).
                if (selectedCurrency() !== 'USD'
                    && !(charge && charge.estimateOnly)) {
                    // Neutral skeleton only while declaring — no
                    // USD/estimate flash differing from the fixed
                    // catalog charge. On quote failure (fallback) or a
                    // ready declaration without this charge, show the
                    // exact USD truth the banner/button/ack declare,
                    // never a stuck skeleton (r142 audit fix).
                    if (chargeQuote.status === 'fallback'
                        || chargeQuote.status === 'ready') {
                        const api = currencyApi();
                        return (api?.formatAmount
                            ? api.formatAmount(usd, 'USD', { trimZeroCents: true })
                            : '$' + usd.toFixed(2)) + suffix;
                    }
                    return '\u2026';
                }
                return displayPrice(usd, suffix);
            };
            const estimateText = usd => {
                const api = currencyApi();
                if (!api || selectedCurrency() === 'USD' || exactChargeMode()) return '';
                const converted = api.convertFromUSD?.(usd, selectedCurrency());
                return converted
                    ? ' \u2248 ' + api.formatAmount(converted.value, converted.code, { trimZeroCents: true })
                        + ' est. at the daily rate, before tax.'
                    : '';
            };
            // r141 annual per-month equivalent in the SELECTED currency:
            // declared annual charge / 12 for catalog currencies, the
            // live-rate estimate / 12 for KWD, USD when USD selected.
            // Neutral (empty) while the declaration loads — no USD flash.
            const annualEquivalentText = usd => {
                if (cycle !== 'annual' || pack || !(usd > 0)) return '';
                const api = currencyApi();
                const code = selectedCurrency();
                if (code === 'USD')
                    return ' \u2248 $' + (usd / 12).toFixed(2).replace(/\.00$/, '') + '/mo equivalent billed yearly.';
                const declared = declaredCharge();
                if (declared && !declared.estimateOnly && declared.chargeCurrency === code
                    && api?.formatMinor) {
                    const digits = api.minorUnits?.[code] ?? 2;
                    const value = declared.chargeAmountMinor / 12 / Math.pow(10, digits);
                    const label = code === 'PKR'
                        ? 'PKR ' + Math.round(value).toLocaleString('en-US')
                        : api.formatAmount(value, code);
                    return ' \u2248 ' + label + '/mo equivalent billed yearly.';
                }
                if (declared && declared.estimateOnly) {
                    const converted = api?.convertFromUSD?.(usd / 12, code);
                    if (converted) return ' \u2248 '
                        + api.formatAmount(converted.value, code)
                        + '/mo equivalent billed yearly est.';
                }
                return '';
            };
            // Boost-vs-Lite compare line follows the selected currency:
            // both exact catalog amounts (r142); estimate + USD charge
            // disclosure only when declared estimateOnly (KWD).
            // Neutral while declaring.
            const syncBoostCompare = () => {
                const el = document.getElementById('summaryBoostCompareItem');
                if (!el) return;
                const code = selectedCurrency();
                const liteMonthly = plans.lite?.monthlyPrice || 5;
                const miniCents = packs.mini?.cents || 500;
                let head;
                if (code === 'USD') head = 'Boost Mini ($5 one-time) vs. Lite ($5/mo):';
                else {
                    const lite = chargeLabelFor('lite_monthly', liteMonthly, '/mo');
                    const boostCharge = chargeQuote.charges?.boost_mini;
                    const boost = chargeLabelFor('boost_mini', miniCents / 100);
                    head = (lite === '\u2026' || boost === '\u2026')
                        ? 'Boost Mini vs. Lite:'
                        : 'Boost Mini (' + boost + ' one-time'
                            + (boostCharge?.estimateOnly ? ' est., charged in USD $5' : '')
                            + ') vs. Lite (' + lite + '):';
                }
                el.innerHTML = '<i class="fas fa-circle-info" aria-hidden="true"></i> <span><strong>'
                    + head + '</strong> Boost Mini adds 750 balance-only credits (no renewal, no engine/upload unlocks). Lite provides 1,000 credits/mo and unlocks Jevexa Smart (2.5x) + PDF/ZIP uploads.</span>';
            };
            const payButtonLabel = usd => !ready ? 'Checkout unavailable'
                : busy ? 'Opening Polar\u2026'
                : quoteLoading() ? 'Confirming exact charge\u2026'
                : (hasSession === false ? 'Continue as guest to Polar' : 'Continue to Polar')
                    + ' \u2014 ' + formatCharge(declaredCharge() || usdDeclaration());
            const syncSummaryUsdBase = (usd, suffix = '') => {
                if (!summaryUsdBaseEl) return;
                // r138 fix (audit Low): while the charge declaration is
                // still loading, the summary must not claim "charged
                // in USD" — the catalog may declare the selected
                // currency. Neutral wording until the quote resolves
                // (banner/button already say the same).
                if (usd > 0 && quoteLoading()) {
                    summaryUsdBaseEl.hidden = false;
                    summaryUsdBaseEl.textContent = 'Confirming exact charge\u2026';
                    return;
                }
                if (exactChargeMode()) {
                    summaryUsdBaseEl.hidden = false;
                    summaryUsdBaseEl.textContent = 'Exact catalog charge';
                    return;
                }
                const showBase = usd > 0 && selectedCurrency() !== 'USD'
                    && Boolean(currencyApi()?.hasRate?.(selectedCurrency()));
                summaryUsdBaseEl.hidden = !showBase;
                summaryUsdBaseEl.textContent = showBase
                    ? 'Estimate \u00b7 charged in USD $' + usd.toFixed(2) + suffix : '';
            };
            const syncChargeDisclosure = () => {
                const declared = declaredCharge();
                const required = ackRequired();
                if (!required) chargeAcknowledged = false;
                const ackRow = chargeAckEl?.closest?.('.checkout-charge-ack');
                const setAckVisible = visible => {
                    if (ackRow) ackRow.hidden = !visible;
                    else {
                        if (chargeAckEl) chargeAckEl.hidden = !visible;
                        if (chargeAckLabelEl) chargeAckLabelEl.hidden = !visible;
                    }
                };
                if (chargeAckEl) chargeAckEl.checked = required && chargeAcknowledged;
                if (currentUsdPrice() <= 0 || selectedCurrency() === 'USD') {
                    if (chargeBannerEl) chargeBannerEl.hidden = true;
                    setAckVisible(false);
                    return;
                }
                if (chargeBannerEl) chargeBannerEl.hidden = false;
                if (!declared) {
                    setAckVisible(false);
                    if (chargeBannerTextEl) chargeBannerTextEl.textContent =
                        'Confirming the exact charge amount and currency\u2026';
                    return;
                }
                const usd = currentUsdPrice();
                const code = selectedCurrency();
                if (exactChargeMode()) {
                    setAckVisible(false);
                    if (chargeBannerTextEl) chargeBannerTextEl.textContent =
                        'You will be charged ' + formatCharge(declared)
                        + ' exactly (catalog price) plus any tax Polar shows before you confirm. '
                        + 'No currency-conversion estimate applies to this charge.';
                    return;
                }
                setAckVisible(true);
                const estimate = estimateText(usd);
                if (chargeBannerTextEl) chargeBannerTextEl.textContent =
                    'You will be charged ' + formatCharge(declared) + ' plus any tax Polar shows before you confirm. '
                    + (estimate
                        ? 'The ' + code + ' figure is an estimate only (' + estimate.trim()
                            + ') Your bank or card provider may convert at a different rate.'
                        : 'A daily ' + code + ' rate is unavailable right now, so prices are shown in USD.');
                if (chargeAckLabelEl) chargeAckLabelEl.textContent =
                    'I understand I will be charged ' + formatCharge(declared)
                    + (estimate ? ', not the ' + code + ' estimate.' : '.');
            };
            const isAllowedCheckoutUrl = url => {
                try {
                    const parsed = new URL(url);
                    return parsed.protocol === 'https:'
                        && parsed.hostname === 'polar.sh' && !parsed.username && !parsed.password;
                } catch { return false; }
            };
            // The created session must charge exactly what the
            // declaration showed (currency AND minor amount). Missing
            // charge fields cannot be verified, so they stop too —
            // never redirect on an unverified charge.
            const chargeMatchesDisplay = data => {
                const declared = declaredCharge();
                if (!declared || !data || data.chargeCurrency == null) return false;
                return String(data.chargeCurrency).toUpperCase() === declared.chargeCurrency
                    && Number(data.chargeAmountMinor) === declared.chargeAmountMinor;
            };
            const stopForChargeMismatch = data => {
                const declared = declaredCharge();
                const shown = data?.chargeCurrency != null
                    ? formatCharge({ chargeCurrency: String(data.chargeCurrency).toUpperCase(),
                        chargeAmountMinor: Number(data.chargeAmountMinor) })
                    : 'an unverified amount';
                chargeAcknowledged = false;
                busy = false;
                // Re-declare from the catalog so the buyer re-confirms
                // against current truth, not the stale declaration.
                chargeQuote = { key: '', status: 'idle', charges: null, charge: null };
                render();
                show('The charge amount changed: Polar would charge ' + shown
                    + ', which differs from the ' + formatCharge(declared)
                    + ' shown here. Nothing was charged. Review the updated amount and confirm again before paying.');
                chargeAckEl?.focus?.();
            };
            // r107: current-plan awareness for the Free tab/CTA. Decision
            // logic is shared from nav-auth.js (window.JEVEXA_PLAN_CTA,
            // loaded before checkout.js); the persisted plan is only a
            // pre-paint hint when bound to this session user
            // (jevexa_persisted_plan_user), and the live plan arrives via
            // the jevexa-plan-resolved event from nav-auth's wallet fetch.
            const planCtaApi = window.JEVEXA_PLAN_CTA || null;
            const normalizePlanKey = raw => {
                if (planCtaApi?.normalizePlan) return planCtaApi.normalizePlan(raw);
                const key = String(raw || '').trim().toLowerCase();
                const mapped = { starter: 'lite', business: 'max' }[key] || key;
                return ['free', 'lite', 'pro', 'max', 'ultra'].includes(mapped) ? mapped : null;
            };
            const planState = { signedIn: null, userId: null, plan: null };
            try {
                const hint = planCtaApi?.getSessionHint?.();
                if (hint) {
                    planState.signedIn = hint.signedIn;
                    planState.userId = hint.userId;
                }
                if (planState.signedIn && planState.userId) {
                    const last = planCtaApi?.lastResolved;
                    if (last && last.userId === planState.userId) {
                        planState.plan = normalizePlanKey(last.plan);
                    } else if (planCtaApi?.getPersistedPlanHint) {
                        planState.plan = planCtaApi.getPersistedPlanHint(planState.userId);
                    } else if (localStorage.getItem('jevexa_persisted_plan_user') === planState.userId) {
                        planState.plan = normalizePlanKey(localStorage.getItem('jevexa_persisted_plan'));
                    }
                }
            } catch {}
            let planFallbackTimer = null;
            const armPlanFallback = () => {
                if (planFallbackTimer) clearTimeout(planFallbackTimer);
                planFallbackTimer = null;
                if (planState.signedIn !== true || planState.plan) return;
                // Live plan never resolved (offline/expired): fall back to
                // the legacy persisted value, else Free, instead of leaving
                // the Free CTA stuck on "Checking your plan…".
                planFallbackTimer = setTimeout(() => {
                    if (planState.signedIn !== true || planState.plan) return;
                    let legacy = null;
                    try {
                        legacy = planCtaApi?.getLegacyPersistedPlan?.()
                            || normalizePlanKey(localStorage.getItem('jevexa_persisted_plan'));
                    } catch {}
                    planState.plan = legacy || 'free';
                    render();
                }, 4000);
            };
            const planDisplayName = planKey => plans[planKey]?.name
                || ({ free: 'Free', lite: 'Lite', pro: 'Pro', max: 'Max', ultra: 'Ultra' })[planKey] || '';
            // Free CTA decision for the current viewer (guest / free / paid /
            // unresolved). Mirrors JEVEXA_PLAN_CTA.ctaFor for the Free card.
            const freeCtaState = () => {
                const signedIn = planState.signedIn !== null ? planState.signedIn : hasSession === true;
                if (planCtaApi?.ctaFor) return planCtaApi.ctaFor(planState.plan, 'free', signedIn);
                if (!signedIn) return { kind: 'start-free', label: 'Start Free', hrefKind: 'signup', disabled: false };
                if (!planState.plan) return { kind: 'checking', label: 'Checking your plan…', hrefKind: 'none', disabled: true };
                if (planState.plan === 'free') return { kind: 'current', label: 'Current plan', hrefKind: 'none', disabled: true };
                return { kind: 'included', label: 'Included in your ' + planDisplayName(planState.plan) + ' plan', hrefKind: 'none', disabled: true };
            };
            const invalidPlan = params.has('plan') && !Object.hasOwn(plans, params.get('plan')) && !['starter','business'].includes(params.get('plan'));
            let intentConfirmed = !invalidPlan && !invalidPack;
            let switcherOpen = false;
            function syncSwitcherUi() {
                setHidden(planSwitcherEl, !switcherOpen);
                setAttr(switchPlanBtn, 'aria-expanded', String(switcherOpen));
                if (planSelectEl) {
                    const annual = cycle === 'annual';
                    const opts = planSelectEl.options || [];
                    for (let i = 0; i < opts.length; i++) {
                        const opt = opts[i];
                        const p = plans[opt.value];
                        if (!p) continue;
                        opt.textContent = p.key === 'free'
                            ? p.name + ' — ' + freeZeroLabel()
                            : p.name + ' — ' + chargeLabelFor(p.key + '_' + cycle,
                                    p[cycle + 'Price'], annual ? '/yr' : '/mo')
                                + (selectedCurrency() !== 'USD' && currencyApi()?.hasRate?.(selectedCurrency())
                                    && chargeQuote.charges?.[p.key + '_' + cycle]?.estimateOnly === true
                                    ? ' (USD $' + p[cycle + 'Price'].toFixed(2) + ')' : '');
                    }
                    planSelectEl.value = key;
                    setDisabled(planSelectEl, busy);
                }
                if (cycleSelectEl) {
                    cycleSelectEl.value = cycle;
                    setDisabled(cycleSelectEl, busy || key === 'free');
                }
                setHidden(cycleFieldEl, key === 'free');
                setDisabled(switchPlanBtn, busy);
                setDisabled(removePackBtn, busy);
            }
            function render() {
                ready = isReady();
                // Keep the exact-charge declaration current for this
                // selection + currency (no-op when already declared).
                if (ready) ensureChargeQuote();
                setHidden(removePackBtn, !pack);
                syncSwitcherUi();
                if (pack) {
                    if (pageTitleEl) pageTitleEl.textContent = 'One-time credit top-up';
                    if (pageSubtitleEl) pageSubtitleEl.textContent = 'Check out as a guest or signed in. Polar shows applicable taxes before you confirm.';
                    setHidden(planTabsEl, true);
                    if (planHeadingEl) planHeadingEl.textContent = pack.name;
                    if (paymentHeadingEl) paymentHeadingEl.textContent = 'Payment with Polar';
                    if (paymentCopyEl) paymentCopyEl.textContent = boostPaymentLine;
                    setHidden(billingTermsItemEl, true);
                    setHidden(resetPolicyItemEl, true);
                    setHidden(boostRulesItemEl, false);
                    text('summaryBoostRulesText', boostRulesLine);
                    setAttr(summaryPanelEl, 'aria-label', 'Top-up summary');
                    if (cycleRowEl) cycleRowEl.style.display = 'none';
                    text('summaryPlanName', pack.name);
                    text('summaryPlanTagline', 'Extra balance for your current plan — one-time top-up');
                    text('summaryCycle', 'One-time payment');
                    text('summaryCredits', fmt(pack.credits) + ' credits');
                    text('summaryEngines', 'Current plan only');
                    text('summaryPerks', 'No changes to access or quotas');
                    text('summarySeats', 'Unchanged — current plan team seats');
                    text('summaryTotalLabel', 'One-time price');
                    text('summaryTotalPrice', chargeLabelFor('boost_' + packKey, pack.cents / 100));
                    syncSummaryUsdBase(pack.cents / 100);
                    text('summaryRenewalNote', 'No auto-renewal.' + estimateText(pack.cents / 100));
                    syncChargeDisclosure();
                    syncBoostCompare();
                    button.disabled = !ready || busy || !intentConfirmed || quoteLoading()
                        || (ackRequired() && !chargeAcknowledged);
                    button.setAttribute('aria-disabled', String(button.disabled));
                    button.setAttribute('aria-busy', String(busy));
                    button.hidden = false;
                    button.style.display = 'inline-flex';
                    button.textContent = payButtonLabel(pack.cents / 100);
                    syncGuestPanel(true);
                    window.JEVEXA_CURRENCY_CONVERTER?.setAmount(pack.cents / 100);
                    free.hidden = true;
                    free.style.display = 'none';
                    setHidden(managePlanEl, true);
                    return;
                }
                if (pageTitleEl) pageTitleEl.innerHTML = defaultPageTitle;
                if (pageSubtitleEl) pageSubtitleEl.textContent = 'Choose a subscription and check out as a guest or signed in. You will be redirected to Polar, our Merchant of Record, to pay \u2014 your receipt may show Polar. Polar shows any applicable taxes before you confirm; card details are entered only on Polar, never on JEVEXA.';
                setHidden(planTabsEl, false);
                if (planHeadingEl) planHeadingEl.textContent = '1. Choose your plan';
                if (paymentHeadingEl) paymentHeadingEl.textContent = '2. Payment with Polar';
                if (paymentCopyEl) paymentCopyEl.textContent = subPaymentLine;
                setHidden(billingTermsItemEl, false);
                setHidden(resetPolicyItemEl, false);
                setHidden(boostRulesItemEl, true);
                text('summaryBillingTermsText', cancelLine + ' Eligible 7-day refunds (less than 10% of the monthly allowance used) are reviewed within 24h (Mon–Sat).');
                text('summaryResetPolicyText', resetLine);
                setAttr(summaryPanelEl, 'aria-label', 'Subscription summary');
                text('summaryTotalLabel', 'Subscription price');
                const plan = plans[key];
                const annual = cycle === 'annual';
                const price = plan[cycle + 'Price'];
                const paid = key !== 'free';
                choices.forEach(el => {
                    el.disabled = busy;
                    if (el.dataset.checkoutPlan) {
                        const active = key === el.dataset.checkoutPlan;
                        el.classList.toggle('active', active);
                        el.setAttribute('aria-pressed', String(active));
                        const p = plans[el.dataset.checkoutPlan];
                        el.querySelector('span').textContent = p.key === 'free' ? freeZeroLabel()
                            : chargeLabelFor(p.key + '_' + cycle, p[cycle + 'Price'],
                                annual ? '/yr' : '/mo');
                    } else {
                        const active = cycle === el.dataset.checkoutCycle;
                        el.setAttribute('aria-pressed', String(active));
                        el.className = active ? 'btn btn-primary' : 'btn btn-outline';
                    }
                });
                if (cycleRowEl) cycleRowEl.style.display = paid ? 'flex' : 'none';
                text('summaryPlanName', plan.displayName);
                text('summaryPlanTagline', ({ free: 'All 10 workspaces open · 100 welcome credits', lite: 'Jevexa Smart engine + PDF/ZIP uploads · 1,000 credits/month', pro: 'Jevexa Deep engine + Live Web Search · 3,500 credits/month', max: 'Jevexa Expert engine + 50 searches/day · 7,500 credits/month', ultra: 'Extended reasoning + 150 searches/day · 15,000 credits/month' })[key] || (plan.teamSeats + ' seats'));
                text('summaryCycle', !paid ? 'Free' : annual ? 'Annual (save 20%)' : 'Monthly');
                text('summaryCredits', paid ? fmt(plan.monthlyCredits) + ' credits / month' +
                    (annual ? ' (' + fmt(plan.annualCredits) + ' over a year, granted and reset monthly)' : '') : '100 one-time welcome credits (no monthly reset)');
                text('summaryEngines', plan.engines);
                text('summarySeats', key === 'ultra' ? '250 roster entries (not 250 login accounts; credits stay in the owner wallet)' : plan.teamSeats + ' team seats (owner included)');
                text('summaryPerks', plan.thinking + ' · ' + (plan.webSearchDailyLimit > 0 ? plan.webSearchDailyLimit + ' searches/day' : 'Web Search locked (Pro+)') + ' · All 10 workspaces');
                text('summaryTotalPrice', paid ? chargeLabelFor(key + '_' + cycle, price, annual ? '/yr' : '/mo') : freeZeroLabel());
                syncSummaryUsdBase(paid ? price : 0, annual ? '/yr' : '/mo');
                // While the declaration loads, do not present the USD
                // fallback as the due/renewal charge (audit Low).
                text('summaryRenewalNote', !paid ? 'No card required'
                    : quoteLoading() ? 'Due today: confirming exact charge\u2026'
                        + ' + any tax Polar shows before you confirm. Renews at the confirmed charge/'
                        + (annual ? 'year' : 'month')
                        + ' until canceled — cancel anytime in the Polar billing portal; access continues to the end of the paid period.'
                        + estimateText(price)
                    : 'Due today: ' + formatCharge(declaredCharge() || usdDeclaration())
                    + ' + any tax Polar shows before you confirm. Renews '
                    + formatCharge(declaredCharge() || usdDeclaration()) + '/' + (annual ? 'year' : 'month')
                    + ' until canceled — cancel anytime in the Polar billing portal; access continues to the end of the paid period.'
                    + annualEquivalentText(price) + estimateText(price));
                syncChargeDisclosure();
                syncBoostCompare();
                button.disabled = !ready || !paid || busy || !intentConfirmed || quoteLoading()
                    || (ackRequired() && !chargeAcknowledged);
                button.setAttribute('aria-disabled', String(button.disabled));
                button.setAttribute('aria-busy', String(busy));
                button.hidden = !paid;
                button.style.display = paid ? 'inline-flex' : 'none';
                button.textContent = payButtonLabel(price);
                syncGuestPanel(paid);
                if (paid) window.JEVEXA_CURRENCY_CONVERTER?.setAmount(price);
                // r107: Free CTA follows the viewer's current plan — a
                // signed-in subscriber never sees "Start Free" -> /signup.
                const freeCta = freeCtaState();
                free.hidden = paid && ready;
                free.style.display = free.hidden ? 'none' : 'inline-flex';
                const freeLabel = (typeof free.querySelector === 'function' ? free.querySelector('span') : null) || free;
                freeLabel.textContent = freeCta.kind === 'start-free'
                    ? 'Start Free (100 Credits)' : freeCta.label;
                if (freeCta.hrefKind === 'signup') free.href = '/signup';
                else free.removeAttribute?.('href');
                free.setAttribute('aria-disabled', String(freeCta.disabled));
                if (freeCta.disabled) free.setAttribute('tabindex', '-1');
                else free.removeAttribute?.('tabindex');
                if (free.dataset) free.dataset.ctaKind = freeCta.kind;
                // Free tab annotation for signed-in viewers.
                const freeTab = typeof document.querySelector === 'function' ? document.querySelector('[data-checkout-plan="free"]') : null;
                if (freeTab) {
                    const tabNote = typeof freeTab.querySelector === 'function' ? freeTab.querySelector('span') : null;
                    if (tabNote) tabNote.textContent = freeCta.kind === 'included' ? 'Included'
                        : freeCta.kind === 'current' ? 'Current plan' : freeZeroLabel();
                    freeTab.setAttribute('aria-label', freeCta.kind === 'included'
                        ? 'Free — included in your ' + planDisplayName(planState.plan) + ' plan'
                        : freeCta.kind === 'current' ? 'Free — your current plan' : 'Free — ' + freeZeroLabel());
                }
                // Paid subscriber viewing Free: explain + portal/compare.
                const showManage = !paid && freeCta.kind === 'included';
                setHidden(managePlanEl, !showManage);
                if (showManage && managePlanTextEl) {
                    managePlanTextEl.textContent = 'You are on the ' + planDisplayName(planState.plan)
                        + ' plan — Free is already included in your ' + planDisplayName(planState.plan)
                        + ' plan, so there is nothing to start here. To switch plans or cancel, use the billing portal; access continues to the end of the paid period.';
                }
            }
            function selectPlan(nextKey, nextCycle, source = 'tabs') {
                chargeAcknowledged = false;
                const clearedPack = Boolean(pack);
                if (Object.hasOwn(plans, nextKey)) { key = nextKey; intentConfirmed = true; }
                if (nextCycle === 'monthly' || nextCycle === 'annual') cycle = nextCycle;
                if (clearedPack) {
                    packKey = null;
                    pack = null;
                }
                show(clearedPack ? 'Switched to ' + plans[key].displayName + '.' : '');
                history.replaceState(null, '', '/checkout?plan=' + key + '&cycle=' + cycle);
                render();
                track('checkout_plan_selected', { plan: key, cycle, source });
            }
            if (invalidPack || invalidPlan) {
                show('That checkout link was not valid, so nothing is selected for payment yet. Choose a valid plan or valid Boost pack below to continue.');
            }
            if (client) {
                client.auth.getSession().then(({ data }) => {
                    hasSession = Boolean(data?.session?.access_token);
                    const sessionUserId = data?.session?.user?.id ? String(data.session.user.id) : null;
                    if (sessionUserId && sessionUserId !== planState.userId) {
                        planState.signedIn = true;
                        planState.userId = sessionUserId;
                        planState.plan = planCtaApi?.getPersistedPlanHint?.(sessionUserId) || null;
                    } else if (!hasSession && planState.signedIn === null) {
                        planState.signedIn = false;
                    }
                    armPlanFallback();
                    render();
                }).catch(() => { hasSession = false; render(); });
            } else {
                hasSession = false;
            }
            window.addEventListener('jevexa-plan-resolved', event => {
                const detail = event.detail || {};
                if (detail.userId) {
                    planState.signedIn = true;
                    planState.userId = String(detail.userId);
                    planState.plan = normalizePlanKey(detail.plan);
                    hasSession = true;
                } else {
                    planState.signedIn = false;
                    planState.userId = null;
                    planState.plan = null;
                    hasSession = false;
                }
                armPlanFallback();
                render();
            });
            free.addEventListener('click', event => {
                if (free.getAttribute('aria-disabled') === 'true') event.preventDefault();
            });
            managePortalBtn?.addEventListener?.('click', async () => {
                managePortalBtn.disabled = true;
                try {
                    const access = await token();
                    if (access) {
                        const portalRes = await fetch('/api/billing/polar/portal', {
                            method: 'POST', signal: AbortSignal.timeout(20000),
                            headers: {Authorization: 'Bearer ' + access, 'Content-Type':'application/json'},
                            body: '{}'
                        });
                        const portalData = await portalRes.json().catch(() => ({}));
                        const portalUrl = portalData.portalUrl || portalData.url;
                        const allowed = planCtaApi?.isPolarPortalUrl
                            ? planCtaApi.isPolarPortalUrl(portalUrl)
                            : isAllowedCheckoutUrl(portalUrl);
                        if (!portalRes.ok || !portalUrl || !allowed)
                            throw new Error(portalData.error || 'Could not open the billing portal. Please retry.');
                        location.assign(portalUrl);
                        return;
                    }
                    if (planCtaApi?.openPortal) {
                        await planCtaApi.openPortal({});
                        return;
                    }
                    throw new Error('Please sign in again to manage your subscription.');
                } catch (portalError) {
                    show(portalError.message || 'Could not open the billing portal. Please retry.');
                } finally {
                    managePortalBtn.disabled = false;
                }
            });
            armPlanFallback();
            choices.forEach(el => el.addEventListener('click', () => {
                if (el.dataset.checkoutPlan) selectPlan(el.dataset.checkoutPlan, cycle, 'tabs');
                else selectPlan(key, el.dataset.checkoutCycle, 'cycle');
            }));
            switchPlanBtn?.addEventListener?.('click', () => {
                switcherOpen = !switcherOpen;
                syncSwitcherUi();
                if (switcherOpen) planSelectEl?.focus?.();
            });
            switcherDoneBtn?.addEventListener?.('click', () => {
                switcherOpen = false;
                syncSwitcherUi();
                switchPlanBtn?.focus?.();
            });
            planSwitcherEl?.addEventListener?.('keydown', e => {
                if (e.key === 'Escape' && switcherOpen) {
                    switcherOpen = false;
                    syncSwitcherUi();
                    switchPlanBtn?.focus?.();
                }
            });
            planSelectEl?.addEventListener?.('change', () => {
                selectPlan(planSelectEl.value, cycle, 'summary_switcher');
            });
            cycleSelectEl?.addEventListener?.('change', () => {
                selectPlan(key, cycleSelectEl.value, 'summary_switcher');
            });
            removePackBtn?.addEventListener?.('click', () => {
                if (!pack || busy) return;
                chargeAcknowledged = false;
                const removedPack = packKey;
                packKey = null;
                pack = null;
                switcherOpen = false;
                show('Boost pack removed. Showing subscription plan summary.');
                history.replaceState(null, '', '/checkout?plan=' + key + '&cycle=' + cycle);
                render();
                track('checkout_pack_removed', { pack: removedPack, plan: key, cycle });
                switchPlanBtn?.focus?.();
            });
            chargeAckEl?.addEventListener?.('change', () => {
                chargeAcknowledged = Boolean(chargeAckEl.checked);
                render();
            });
            document.addEventListener?.('jevexa-currency-changed', () => {
                chargeAcknowledged = false;
                render();
            });
            document.addEventListener?.('jevexa-currency-rates', () => { render(); });
            button.addEventListener('click', async () => {
                if (button.disabled) return;
                if (quoteLoading()) {
                    show('Confirming the exact charge amount and currency — please wait a moment.');
                    return;
                }
                if (ackRequired() && !chargeAcknowledged) {
                    show('Please confirm you understand you will be charged '
                        + formatCharge(declaredCharge()) + ' before continuing.');
                    chargeAckEl?.focus?.();
                    return;
                }
                busy = true;
                render();
                // Refresh rates AND the exact-charge declaration before
                // submit. If the declared charge changed since the
                // buyer confirmed, stop and re-confirm against the new
                // declaration — never create a session on a stale one.
                const declaredBefore = declaredCharge();
                try { await currencyApi()?.refreshRates?.(true); } catch {}
                try { await ensureChargeQuote(true); } catch {}
                const declaredAfter = declaredCharge();
                if (!declaredAfter || !declaredBefore
                    || declaredAfter.chargeCurrency !== declaredBefore.chargeCurrency
                    || declaredAfter.chargeAmountMinor !== declaredBefore.chargeAmountMinor) {
                    chargeAcknowledged = false;
                    busy = false;
                    render();
                    show('The exact charge was updated to ' + formatCharge(declaredAfter)
                        + '. Nothing was charged. Review the amount and confirm again before paying.');
                    chargeAckEl?.focus?.();
                    return;
                }
                render();
                if (ackRequired() && !chargeAcknowledged) {
                    busy = false;
                    render();
                    chargeAckEl?.focus?.();
                    return;
                }
                show('Checking your account…');
                track('checkout_submit', pack ? { pack: packKey } : { plan: key, cycle });
                try {
                    const access = client ? await token() : null;
                    if (!access) {
                        // Guest checkout (r133): email only, no account or
                        // login before payment. Server creates an
                        // unconfirmed account; credits grant only after
                        // verified Polar payment; buyer claims by email.
                        const email = String(guestEmailEl?.value || '').trim().toLowerCase();
                        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 254) {
                            showGuestError('Enter a valid email address. Your receipt and secure account link go to this email.');
                            guestEmailEl?.focus?.();
                            busy = false; render();
                            return;
                        }
                        showGuestError('');
                        show('Creating your secure guest checkout…');
                        let turnstileToken = '';
                        if (cfg.turnstileAuthEnabled === true) {
                            // QA-N06: no routine verifying text; the
                            // dialog itself is the visible check, with
                            // checkout-context copy (NEW-01).
                            const mod = await import('/assets/js/turnstile.min.js?v=r182-20270102');
                            turnstileToken = await mod.requestTurnstileToken('auth', undefined, { context: 'checkout' });
                            show('Creating your secure guest checkout…');
                        }
                        const guestRes = await fetch('/api/billing/guest-checkout', {
                            method: 'POST', signal: AbortSignal.timeout(25000),
                            headers: {'Content-Type':'application/json'},
                            body: JSON.stringify({ ...(pack ? {pack:packKey} : {plan:key, cycle}),
                                currency: selectedCurrency(),
                                email, name: String(guestNameEl?.value || '').trim().slice(0, 80), turnstileToken })
                        });
                        const guestData = await guestRes.json().catch(() => ({}));
                        if (!guestRes.ok || guestData.provider !== 'polar' || !guestData.checkoutUrl) {
                            if (guestData.code === 'guest_checkout_unavailable') showGuestError(guestData.error);
                            throw new Error(guestData.error || 'Could not open Polar. Please retry.');
                        }
                        if (!chargeMatchesDisplay(guestData)) {
                            stopForChargeMismatch(guestData);
                            return;
                        }
                        if (!isAllowedCheckoutUrl(guestData.checkoutUrl))
                            throw new Error('Could not open Polar securely. Please retry or contact support@jevexaai.com.');
                        try { sessionStorage.setItem('jevexa_guest_checkout_email', email); } catch {}
                        track('checkout_redirect', { ...(pack ? { pack: packKey } : { plan: key, cycle }), guest: true });
                        location.assign(guestData.checkoutUrl);
                        return;
                    }
                    show('Creating your secure checkout…');
                    const res = await fetch('/api/billing/checkout', {
                        method: 'POST', signal: AbortSignal.timeout(25000),
                        headers: {Authorization: 'Bearer ' + access, 'Content-Type':'application/json'},
                        body: JSON.stringify(pack ? {pack:packKey, currency: selectedCurrency()}
                            : {plan:key, cycle, currency: selectedCurrency()})
                    });
                    const data = await res.json().catch(() => ({}));
                    if (res.status === 409 && (data.code === 'plan_change_via_portal' || data.code === 'subscription_already_active')) {
                        // Existing subscriber: plan changes happen in the Polar
                        // customer portal — never a duplicate subscription.
                        track('checkout_returned', { plan: key, cycle, outcome: (['success','cancelled','error','unavailable','auth_redirect'].includes(data.code) ? data.code : 'unavailable') });
                        show(data.message || data.error || 'You already have an active subscription. Manage or change your plan in the billing portal.');
                        let portalBtn = document.getElementById('checkoutPortalBtn');
                        if (!portalBtn) {
                            portalBtn = document.createElement('button');
                            portalBtn.id = 'checkoutPortalBtn';
                            portalBtn.type = 'button';
                            portalBtn.className = 'btn btn-primary';
                            portalBtn.textContent = 'Manage plan in billing portal';
                            status.after(portalBtn);
                        }
                        portalBtn.hidden = false;
                        portalBtn.onclick = async () => {
                            portalBtn.disabled = true;
                            try {
                                const portalRes = await fetch('/api/billing/polar/portal', {
                                    method: 'POST', signal: AbortSignal.timeout(20000),
                                    headers: {Authorization: 'Bearer ' + access, 'Content-Type':'application/json'},
                                    body: '{}'
                                });
                                const portalData = await portalRes.json().catch(() => ({}));
                                const portalUrl = portalData.portalUrl || portalData.url;
                                if (!portalRes.ok || !portalUrl || !isAllowedCheckoutUrl(portalUrl))
                                    throw new Error(portalData.error || 'Could not open the billing portal. Please retry.');
                                location.assign(portalUrl);
                            } catch (portalError) {
                                show(portalError.message || 'Could not open the billing portal. Please retry.');
                                portalBtn.disabled = false;
                            }
                        };
                        busy = false;
                        render();
                        return;
                    }
                    if (!res.ok || data.provider !== 'polar' || !data.checkoutUrl)
                        throw new Error(data.error || 'Could not open Polar. Please retry.');
                    if (!chargeMatchesDisplay(data)) {
                        stopForChargeMismatch(data);
                        return;
                    }
                    if (!isAllowedCheckoutUrl(data.checkoutUrl))
                        throw new Error('Could not open Polar securely. Please retry or contact support@jevexaai.com.');
                    track('checkout_redirect', pack ? { pack: packKey } : { plan: key, cycle });
                    location.assign(data.checkoutUrl);
                } catch (e) {
                    track('checkout_returned', { ...(pack ? { pack: packKey } : { plan: key, cycle }), outcome: 'error' });
                    show(e?.code === 'turnstile_cancelled'
                        ? "Security check cancelled — your details are kept. Continue to checkout again when you're ready."
                        : e.name === 'TimeoutError' ? 'Checkout timed out. Please try again.' :
                        e instanceof TypeError ? 'Could not connect. Check your connection and retry.' : e.message);
                    busy = false;
                    render();
                }
            });
            guestClaimBtn?.addEventListener?.('click', async () => {
                const email = String(guestClaimEmailEl?.value || '').trim().toLowerCase();
                const setClaimStatus = msg => { if (guestClaimStatusEl) { guestClaimStatusEl.hidden = !msg; guestClaimStatusEl.textContent = msg || ''; } };
                if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { setClaimStatus('Enter the email you used at checkout.'); return; }
                if (!client) { setClaimStatus('Account access could not load. Refresh the page and try again, or email support@jevexaai.com.'); return; }
                guestClaimBtn.disabled = true;
                guestClaimBtn.setAttribute('aria-busy', 'true');
                setClaimStatus('Sending your secure link…');
                try {
                    const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo: location.origin + '/login' });
                    if (error) throw error;
                    setClaimStatus('Secure link sent. Check your inbox (and spam folder) and set your password to access your credits.');
                } catch (e) {
                    setClaimStatus('Could not send the link right now. Please retry in a minute, or email support@jevexaai.com.');
                } finally { guestClaimBtn.disabled = false; guestClaimBtn.setAttribute('aria-busy', 'false'); }
            });
            if (isGuestReturn && guestClaimEl) {
                guestClaimEl.hidden = false;
                try {
                    const savedEmail = sessionStorage.getItem('jevexa_guest_checkout_email');
                    if (savedEmail && guestClaimEmailEl) guestClaimEmailEl.value = savedEmail;
                } catch {}
            }
            window.addEventListener('pageshow', e => { if (e.persisted) { busy = false; show(''); render(); } });
            render();
            if (invalidPack) {
                track('checkout_view', { outcome: 'error' });
            } else {
                track('checkout_view', pack ? { pack: packKey } : { plan: key, cycle });
                if (pack) track('checkout_pack_selected', { pack: packKey });
            }
            // Only resume after a validated return with a restored session.
            if (ready && !invalidPack && (pack || key !== 'free') && params.get('resume') === '1') {
                history.replaceState(null, '', pack ? '/checkout?pack=' + packKey : '/checkout?plan=' + key + '&cycle=' + cycle);
                token().then(access => {
                    if (access && !busy && (pack || key === params.get('plan') && cycle === params.get('cycle'))) {
                        show('Welcome back — your selection is saved. Review the summary, then continue to Polar when ready.');
                        button.focus({ preventScroll: false });
                    } else if (!access) show('Continue as a guest below, or sign in to continue with this plan.');
                }).catch(() => show('Could not restore sign-in. Please try again.'));
            }
            if (!ready && !invalidPack) show('Paid checkout is unavailable right now. You can still start free or contact support@jevexaai.com.');
            if (params.get('payment') === 'cancelled') {
                show(isGuestReturn ? 'Guest checkout was cancelled — no payment was taken. You can retry below with the same email.' : 'You returned from Polar. Check your wallet before retrying.');
                track('checkout_returned', { ...(pack ? { pack: packKey } : { plan: key, cycle }), outcome: 'cancelled' });
            }
            if (params.get('payment') === 'success' && isGuestReturn) {
                show('Welcome back from Polar. If your payment completed, your receipt is on its way by email and your credits activate automatically after verified payment confirmation. Use the secure email link below to set your password and access your account — do not pay again.');
                track('checkout_returned', { ...(pack ? { pack: packKey } : { plan: key, cycle }), outcome: 'guest_success_return' });
            } else if (params.get('payment') === 'success') {
                busy = true;
                render();
                button.textContent = 'Checking payment…';
                show('Waiting for payment confirmation…');
                (async () => {
                    const access = await token();
                    if (!access) { show('Sign in to check your wallet.'); return; }
                    let attempt = params.get('attempt') || '';
                    if (attempt) {
                        try {
                            sessionStorage.setItem('jevexa_last_checkout_attempt', JSON.stringify({
                                attempt,
                                pack: pack ? packKey : null,
                                savedAt: Date.now()
                            }));
                        } catch {}
                    } else {
                        try {
                            const cached = JSON.parse(sessionStorage.getItem('jevexa_last_checkout_attempt') || 'null');
                            if (cached?.attempt && Date.now() - Number(cached.savedAt || 0) < 30 * 60 * 1000) {
                                attempt = cached.attempt;
                            }
                        } catch {}
                    }
                    if (!attempt) { show('Missing payment reference. Check your wallet or email support@jevexaai.com.'); return; }
                    for (let n = 0; n < 8; n++) {
                        try {
                            const res = await fetch('/api/billing/polar/status?attempt=' + encodeURIComponent(attempt) + (pack ? '&pack=' + encodeURIComponent(packKey) : ''), {
                                headers: {Authorization: 'Bearer ' + access}, signal: AbortSignal.timeout(6000)
                            });
                            const data = await res.json().catch(() => ({}));
                            if (res.ok && data.paid && (pack ? data.pack === packKey : data.active)) {
                                try { sessionStorage.removeItem('jevexa_last_checkout_attempt'); } catch {}
                                show(pack ? 'Payment confirmed. Added ' + fmt(data.credits) + ' top-up credits.' : 'Payment confirmed. Your plan includes ' + fmt(data.credits) + ' credits per month.');
                                try {
                                    const countedKey = 'jevexa_checkout_counted_' + attempt;
                                    if (!sessionStorage.getItem(countedKey)) {
                                        sessionStorage.setItem(countedKey, '1');
                                        track('checkout_returned', { ...(pack ? { pack: packKey } : { plan: key, cycle }), outcome: 'success' });
                                        // purchase_completed/upgrade_completed are server-recorded
                                        // only (audit 15): a browser must not be able to forge them.
                                    }
                                } catch { track('checkout_returned', { ...(pack ? { pack: packKey } : { plan: key, cycle }), outcome: 'success' }); }
                                window.JEVEXA_NAV_AUTH?.refresh?.();
                                return;
                            }
                        } catch (_) {}
                        await new Promise(resolve => setTimeout(resolve, 2000));
                    }
                    show('Still confirming (reference saved). Re-check below or email support@jevexaai.com before retrying payment.');
                    const recheckBtn = document.createElement('button');
                    recheckBtn.type = 'button';
                    recheckBtn.className = 'btn btn-outline';
                    recheckBtn.textContent = 'Re-check payment';
                    recheckBtn.addEventListener('click', () => {
                        const next = new URLSearchParams(location.search);
                        next.set('payment', 'success');
                        next.set('attempt', attempt);
                        location.search = next.toString();
                    });
                    status.after(recheckBtn);
                })().catch(() => show('Check your wallet or email support@jevexaai.com before retrying.'))
                    .finally(() => { button.hidden = true; button.style.display = 'none'; });
            }
        })();
