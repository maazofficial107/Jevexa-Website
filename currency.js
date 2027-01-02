/**
 * JEVEXA currency selector + converter (r137).
 * One engine shared by homepage pricing, /pricing and /checkout:
 *  - 49 display currencies, live USD-base rates from /api/currency/rates
 *    (server proxy, no API key in the browser, cross-rate, no chaining).
 *  - Selected currency persists in localStorage `jevexaCurrency`; a manual
 *    choice (`jevexaCurrencyManual=1`) is NEVER auto-overridden. Without a
 *    manual choice the server-detected currency (edge country) applies,
 *    else USD.
 *  - Price elements are tagged with their original USD base and always
 *    re-rendered from that base (never converted from a converted value):
 *      [data-price-usd="5"]                       static USD base
 *      [data-price-usd-monthly][data-price-usd-annual]  cycle-aware base
 *      [data-price-template="{price} · Buy once"] optional text template
 *      [data-price-template-monthly/-annual]      cycle templates
 *      [data-price-aria-template="...{price}..."] optional aria-label
 *      [data-price-estimate] (+ monthly/annual attrs, data-estimate-suffix)
 *        renders "≈ <converted> est." only when selected != USD and a live
 *        rate exists; otherwise empty/hidden (no fake rate, USD only).
 *      [data-price-usd-base] (+ monthly/annual attrs) USD charge base line,
 *        shown only when selected != USD and a live rate exists
 *      [data-currency-select]  the visible "Prices in" selector(s)
 *      [data-currency-reset]   "Use auto-detected" button (manual only)
 *      [data-currency-honesty] estimate/charge honesty text next to it
 *  - Converter markup: [data-currency-converter] with [data-cc-amount],
 *    [data-cc-from], [data-cc-to] (To is synced to the selected currency),
 *    [data-cc-swap], [data-cc-result], [data-cc-meta], [data-cc-error].
 *  - r139 display=charge: plan elements tagged [data-charge-plan] render
 *    the EXACT Polar catalog charge from GET /api/billing/charge-quote
 *    (all offers, cached per currency) when the catalog carries the
 *    selected currency — never the FX estimate. While the declaration
 *    loads (or if it fails) the USD price shows, never a wrong
 *    converted headline. Estimate wording remains only where the charge
 *    really is USD: KWD (display-only), Boost packs, non-catalog cases.
 *    The converter stays estimate-labelled.
 *  - r141 selected-currency annual presentation (ChatGPT style): the
 *    annual strikethrough is the SELECTED currency's monthly amount
 *    (fixed catalog monthly for the 48 payment currencies, KWD monthly
 *    estimate), the per-month equivalent is annual/12 in the selected
 *    currency, and discount/static/renewal notes follow the same
 *    declaration. No USD strikethrough/equivalent/list price is shown
 *    when the selected currency is not USD (the only USD amounts left
 *    are the honest Boost/KWD charge disclosure at checkout). While
 *    the declaration loads, derived amounts stay neutral/hidden —
 *    never a USD or estimate flash differing from the charge.
 */
(function () {
    var NAMES = {
        USD: 'US Dollar', PKR: 'Pakistani Rupee', EUR: 'Euro', GBP: 'British Pound',
        INR: 'Indian Rupee', AED: 'UAE Dirham', SAR: 'Saudi Riyal', QAR: 'Qatari Riyal',
        KWD: 'Kuwaiti Dinar', BDT: 'Bangladeshi Taka', LKR: 'Sri Lankan Rupee',
        NPR: 'Nepalese Rupee', CNY: 'Chinese Yuan', JPY: 'Japanese Yen',
        AUD: 'Australian Dollar', CAD: 'Canadian Dollar', CHF: 'Swiss Franc',
        SGD: 'Singapore Dollar', MYR: 'Malaysian Ringgit', TRY: 'Turkish Lira',
        ZAR: 'South African Rand', NGN: 'Nigerian Naira', KES: 'Kenyan Shilling',
        EGP: 'Egyptian Pound',
        BRL: 'Brazilian Real', MXN: 'Mexican Peso', PLN: 'Polish Zloty',
        SEK: 'Swedish Krona', NOK: 'Norwegian Krone', DKK: 'Danish Krone',
        NZD: 'New Zealand Dollar', HKD: 'Hong Kong Dollar', TWD: 'Taiwan Dollar',
        KRW: 'South Korean Won', IDR: 'Indonesian Rupiah', THB: 'Thai Baht',
        PHP: 'Philippine Peso', VND: 'Vietnamese Dong', ILS: 'Israeli Shekel',
        CZK: 'Czech Koruna', HUF: 'Hungarian Forint', RON: 'Romanian Leu',
        UAH: 'Ukrainian Hryvnia', KZT: 'Kazakhstani Tenge', ARS: 'Argentine Peso',
        CLP: 'Chilean Peso', COP: 'Colombian Peso', PEN: 'Peruvian Sol',
        UYU: 'Uruguayan Peso'
    };
    var CODES = Object.keys(NAMES);
    // ISO minor units: 0-decimal JPY/KRW/VND/CLP, 3-decimal KWD, else 2.
    var MINOR_UNITS = {};
    CODES.forEach(function (code) {
        MINOR_UNITS[code] = (code === 'JPY' || code === 'KRW' || code === 'VND' || code === 'CLP') ? 0
            : code === 'KWD' ? 3 : 2;
    });
    // Display decimals for estimates: minor units, except large-unit
    // currencies shown whole (PKR/INR/IDR estimates carry no paise/cents).
    function displayDigits(code) {
        if (code === 'PKR' || code === 'INR' || code === 'IDR') return 0;
        return MINOR_UNITS[code] == null ? 2 : MINOR_UNITS[code];
    }
    var STORAGE_KEY = 'jevexaCurrency';
    var MANUAL_KEY = 'jevexaCurrencyManual';
    // r179 account sync: timestamp (ms) of the local MANUAL choice, for
    // last-writer-wins against the account preference. Detected currency
    // is never timestamped and never written to the account.
    var MANUAL_AT_KEY = 'jevexaCurrencyManualAt';

    function storageGet(key) { try { return window.localStorage.getItem(key); } catch (e) { return null; } }
    function storageSet(key, value) { try { window.localStorage.setItem(key, value); } catch (e) {} }
    function storageRemove(key) { try { window.localStorage.removeItem(key); } catch (e) {} }
    function validCode(code) {
        code = String(code || '').trim().toUpperCase();
        return Object.prototype.hasOwnProperty.call(NAMES, code) ? code : null;
    }

    var manual = storageGet(MANUAL_KEY) === '1';
    var selected = validCode(storageGet(STORAGE_KEY)) || 'USD';
    var manualAt = Number(storageGet(MANUAL_AT_KEY)) || 0;
    // Legacy manual choice without a timestamp: stamp it now so LWW
    // treats it as the latest known writer (it then wins the first
    // account sync and is pushed up, instead of being silently
    // overridden by an older account preference).
    if (manual && !manualAt) {
        manualAt = Date.now();
        storageSet(MANUAL_AT_KEY, String(manualAt));
    }
    // True once a signed-in account is known on this page (account sync
    // called, or an auth-changed event carrying a user). Gates account
    // writes (guests never write) and the logout local-clear.
    var accountSession = false;
    var state = {
        rates: null, source: '', updatedAt: '', stale: false,
        loading: false, error: '', detectedCurrency: null,
        paymentSupported: null, minorUnits: null
    };
    var containers = [];
    var inflight = null;
    var initialised = false;

    function rateFor(code) {
        if (code === 'USD') return 1;
        var r = state.rates && state.rates[code];
        return (typeof r === 'number' && isFinite(r) && r > 0) ? r : null;
    }
    function hasRate(code) { return rateFor(code || selected) !== null; }
    // Convert a USD base amount into `code` (default: selected). Returns
    // null when no live rate exists — callers must fall back to USD, never
    // invent a rate.
    function convertFromUSD(usd, code) {
        code = validCode(code) || selected;
        var rate = rateFor(code);
        if (rate === null || !isFinite(usd)) return null;
        return { code: code, value: Number(usd) * rate, rate: rate };
    }
    // r179 regional formatting: locale comes from the JEVEXA_I18N
    // registry intl tag for the active language (en-US fallback),
    // always Latin digits so amounts stay exact/readable. Mirrored by
    // formatMinorAmount in currency.mjs for server/email rendering.
    function intlLocale() {
        var tag = 'en-US';
        try {
            var i18n = window.JEVEXA_I18N;
            var entry = i18n && i18n.registry && i18n.getLanguage
                ? i18n.registry[i18n.getLanguage()] : null;
            if (entry && typeof entry.intl === 'string' && entry.intl) tag = entry.intl;
        } catch (e) {}
        if (tag.indexOf('nu-') === -1)
            tag += (tag.indexOf('-u-') === -1 ? '-u-nu-latn' : '-nu-latn');
        return tag;
    }
    function isRtl() {
        try {
            var i18n = window.JEVEXA_I18N;
            if (i18n && i18n.getDirection) return i18n.getDirection() === 'rtl';
        } catch (e) {}
        return Boolean(document.documentElement
            && document.documentElement.getAttribute
            && document.documentElement.getAttribute('dir') === 'rtl');
    }
    // Bidi-isolate amounts in RTL UI so symbol/number order can never
    // scramble against surrounding Urdu/Arabic text (FSI … PDI).
    function isolate(text) {
        return isRtl() ? '\u2066' + text + '\u2069' : text;
    }
    function formatWithLocale(value, code, digits) {
        var locale = intlLocale();
        // PKR always code-prefixed: Intl gives "Rs" in ur-PK, which is
        // ambiguous with INR/LKR/NPR rupees.
        if (code === 'PKR') {
            return 'PKR ' + new Intl.NumberFormat(locale, {
                minimumFractionDigits: digits, maximumFractionDigits: digits
            }).format(value);
        }
        var fmt = new Intl.NumberFormat(locale, {
            style: 'currency', currency: code, currencyDisplay: 'symbol',
            minimumFractionDigits: digits, maximumFractionDigits: digits
        });
        // Ambiguity guard: a bare "$" symbol for a non-USD currency
        // (some locales collapse AUD/CAD/… to "$") is replaced by the
        // ISO code prefix — a non-USD amount must never read as USD.
        var parts = fmt.formatToParts ? fmt.formatToParts(value) : null;
        var symbol = null;
        if (parts) {
            for (var i = 0; i < parts.length; i++)
                if (parts[i].type === 'currency') symbol = parts[i].value;
        }
        if (symbol === '$' && code !== 'USD') {
            return code + ' ' + new Intl.NumberFormat(locale, {
                minimumFractionDigits: digits, maximumFractionDigits: digits
            }).format(value);
        }
        return fmt.format(value);
    }
    function formatAmount(value, code, opts) {
        code = validCode(code) || 'USD';
        var digits = displayDigits(code);
        if (opts && opts.trimZeroCents && digits === 2 && Math.abs(value - Math.round(value)) < 0.000001) digits = 0;
        try {
            return isolate(formatWithLocale(value, code, digits));
        } catch (e) {
            return isolate(code + ' ' + Number(value).toFixed(digits));
        }
    }
    // Price label for a USD base: converted estimate in the selected
    // currency when a live rate exists, else the exact USD price.
    function formatUSDPrice(usd) {
        var converted = convertFromUSD(usd, selected);
        if (converted && selected !== 'USD') return formatAmount(converted.value, selected, { trimZeroCents: true });
        return formatAmount(Number(usd) || 0, 'USD', { trimZeroCents: true });
    }
    function formatUSDExact(usd) { return formatAmount(Number(usd) || 0, 'USD'); }
    // r138 M2: exact catalog charge from integer minor units. Uses the
    // ISO minor digits (never the estimate display digits), so a PKR
    // catalog price of 140050 minor renders "PKR 1,400.50", not a
    // rounded estimate. USD keeps the familiar "USD $5.00" form.
    function formatMinor(minor, code) {
        code = validCode(code) || 'USD';
        var digits = MINOR_UNITS[code] == null ? 2 : MINOR_UNITS[code];
        // Whole catalog amounts render whole (PKR 1,400, not 1,400.00);
        // trimming a zero fraction is still the exact charge. USD
        // keeps its $5.00 convention below.
        if (code !== 'USD' && digits > 0 && Number(minor) % Math.pow(10, digits) === 0) digits = 0;
        var value = Number(minor) / Math.pow(10, MINOR_UNITS[code] == null ? 2 : MINOR_UNITS[code]);
        if (!isFinite(value)) return code + ' —';
        if (code === 'USD') return isolate('USD $' + value.toFixed(2));
        try {
            return isolate(formatWithLocale(value, code, digits));
        } catch (e) {
            return isolate(code + ' ' + value.toFixed(digits));
        }
    }
    function isEstimate() { return selected !== 'USD' && hasRate(selected); }

    // --- r139 exact catalog charge declaration (display=charge) ---
    // One charge-quote fetch per selected currency serves every plan
    // card/CTA/note on the page; cached in memory for 5 minutes (the
    // server also caches the catalog and rate-limits the endpoint).
    // Prices only — the declaration carries no product IDs or secrets.
    var quoteCache = {}; // code -> {status, charges, at}
    var quoteInflight = {};
    function validCharge(charge, code) {
        if (!charge || typeof charge !== 'object') return false;
        var chargeCurrency = String(charge.chargeCurrency || '').toUpperCase();
        // r179: charge currency must be in the 49-code allowlist (not
        // just any [A-Z]{3}), the amount a sane positive integer, and
        // the declaration internally consistent: an exact charge is in
        // the selected currency; an estimate-only declaration charges
        // USD (KWD / non-catalog truth). Anything else is poisoned or
        // corrupt and must never render as a price.
        if (!validCode(chargeCurrency)) return false;
        if (!Number.isInteger(charge.chargeAmountMinor)
            || charge.chargeAmountMinor <= 0
            || charge.chargeAmountMinor > 1000000000000) return false;
        if (String(charge.selectedCurrency || code).toUpperCase() !== code) return false;
        if (charge.estimateOnly === true) return chargeCurrency === 'USD';
        if (charge.estimateOnly === false || charge.estimateOnly == null)
            return chargeCurrency === code;
        return false;
    }
    // Validate a whole charges map (sessionStorage cache or server
    // response) before trusting any of it. Keys are the known offer
    // keys; every entry must pass validCharge for this currency.
    // Returns a clean map, or null when the payload is unusable.
    var CHARGE_KEY_RE = /^(lite|pro|max|ultra)_(monthly|annual)$|^boost_(mini|standard|power)$/;
    function validChargesMap(charges, code) {
        if (!charges || typeof charges !== 'object' || Array.isArray(charges)) return null;
        var keys = Object.keys(charges);
        if (!keys.length) return null;
        var clean = {};
        for (var i = 0; i < keys.length; i++) {
            if (!CHARGE_KEY_RE.test(keys[i])) return null;
            // A null entry is the server's honest "no declaration for
            // this offer" — kept as-is. Any non-null entry that fails
            // validation poisons the whole map: reject it entirely
            // rather than render a mix of trusted/untrusted prices.
            if (charges[keys[i]] !== null && !validCharge(charges[keys[i]], code))
                return null;
            clean[keys[i]] = charges[keys[i]];
        }
        return clean;
    }
    function chargeFor(plan, cycle) {
        if (!plan || selected === 'USD') return null;
        var entry = quoteCache[selected];
        if (!entry || entry.status !== 'ready') return null;
        var charge = entry.charges && entry.charges[plan + '_' + cycle];
        return validCharge(charge, selected) ? charge : null;
    }
    // Exact catalog charge in the selected currency, or null when the
    // charge is USD (estimate display) / not yet declared.
    function exactChargeFor(plan, cycle) {
        var charge = chargeFor(plan, cycle);
        return charge && !charge.estimateOnly && charge.chargeCurrency === selected
            ? charge : null;
    }
    function quoteState() {
        if (selected === 'USD') return 'usd';
        var entry = quoteCache[selected];
        return entry ? entry.status : 'idle';
    }
    function hasChargeElements() {
        return Boolean(document.querySelector('[data-charge-plan], [data-boost]'));
    }
    // r142: Boost packs declare exact catalog charges like plans.
    function chargeForBoost(pack) {
        if (!pack || selected === 'USD') return null;
        var entry = quoteCache[selected];
        if (!entry || entry.status !== 'ready') return null;
        var charge = entry.charges && entry.charges['boost_' + pack];
        return validCharge(charge, selected) ? charge : null;
    }
    function exactBoostChargeFor(pack) {
        var charge = chargeForBoost(pack);
        return charge && !charge.estimateOnly && charge.chargeCurrency === selected
            ? charge : null;
    }
    function ensureChargeQuote() {
        var code = selected;
        if (code === 'USD' || !hasChargeElements()) return Promise.resolve(null);
        var entry = quoteCache[code];
        if (!entry) {
            // Cached declaration (15 min): repeat visits and currency
            // switches render the exact fixed price instantly, with
            // no loading flash. Checkout still re-declares live.
            try {
                var cached = JSON.parse(window.sessionStorage.getItem('jevexaChargeQuote_' + code) || 'null');
                // r179: never trust the session cache blindly — every
                // cached charge must pass validCharge for this
                // currency and the stamp must be sane (not future,
                // <15 min). A poisoned/corrupt entry is dropped and
                // the declaration is re-fetched live.
                var cachedCharges = cached ? validChargesMap(cached.charges, code) : null;
                if (cachedCharges && Number.isFinite(cached.at)
                    && cached.at <= Date.now() && Date.now() - cached.at < 900000) {
                    entry = quoteCache[code] = { status: 'ready', charges: cachedCharges, at: cached.at };
                } else if (cached) {
                    try { window.sessionStorage.removeItem('jevexaChargeQuote_' + code); } catch (e2) {}
                }
            } catch (e) {}
        }
        if (entry && entry.status === 'ready' && Date.now() - entry.at < 300000)
            return Promise.resolve(entry.charges);
        if (entry && entry.status === 'fallback' && Date.now() - entry.at < 60000)
            return Promise.resolve(null);
        if (quoteInflight[code]) return quoteInflight[code];
        quoteCache[code] = { status: 'loading', charges: entry ? entry.charges : null, at: Date.now() };
        var options = { headers: { Accept: 'application/json' } };
        if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout)
            options.signal = AbortSignal.timeout(8000);
        quoteInflight[code] = fetch('/api/billing/charge-quote?currency=' + encodeURIComponent(code), options)
            .then(function (res) {
                return res.json().catch(function () { return null; })
                    .then(function (d) { return { ok: res.ok, d: d }; });
            })
            .then(function (r) {
                var declaredCharges = (r.ok && r.d && r.d.ok === true
                    && String(r.d.selectedCurrency || code).toUpperCase() === code)
                    ? validChargesMap(r.d.charges, code) : null;
                if (declaredCharges) {
                    quoteCache[code] = { status: 'ready', charges: declaredCharges, at: Date.now() };
                    try { window.sessionStorage.setItem('jevexaChargeQuote_' + code,
                        JSON.stringify({ at: Date.now(), charges: declaredCharges })); } catch (e) {}
                } else {
                    // Declaration unavailable: keep USD headlines (never
                    // an estimate presented as the price); checkout
                    // still confirms the exact charge before payment.
                    quoteCache[code] = { status: 'fallback', charges: null, at: Date.now() };
                }
                delete quoteInflight[code];
                if (selected === code) refreshPrices();
                return quoteCache[code].charges;
            })
            .catch(function () {
                quoteCache[code] = { status: 'fallback', charges: null, at: Date.now() };
                delete quoteInflight[code];
                if (selected === code) refreshPrices();
                return null;
            });
        return quoteInflight[code];
    }

    function currentCycle() {
        var toggle = document.getElementById('billingToggle');
        if (toggle) return toggle.checked ? 'annual' : 'monthly';
        var active = document.querySelector('.billing-btn.active[data-billing]');
        if (active) return active.getAttribute('data-billing') === 'annual' ? 'annual' : 'monthly';
        return 'monthly';
    }
    function usdBaseFor(el, cycle) {
        var monthly = el.getAttribute('data-price-usd-monthly');
        var annual = el.getAttribute('data-price-usd-annual');
        if (monthly !== null || annual !== null) {
            var v = cycle === 'annual' ? annual : monthly;
            if (v === null) v = monthly !== null ? monthly : annual;
            return Number(v);
        }
        var single = el.getAttribute('data-price-usd');
        return single === null ? NaN : Number(single);
    }
    function applyTemplate(template, price) {
        return template.split('{price}').join(price);
    }
    function honestyText() {
        if (selected === 'USD') return 'Prices in USD \u2014 charged in USD.';
        // r142: catalog currency = headline IS the charge, plans + Boost.
        if (exactChargeFor('lite', 'monthly') && exactBoostChargeFor('mini')) {
            return 'Prices in ' + selected + ' are exact fixed charges (plus any tax shown at checkout); subscriptions renew at the same fixed amount and Boost is one-time.';
        }
        if (exactChargeFor('lite', 'monthly')) {
            return 'Plan prices in ' + selected + ' are exact fixed charges (plus any tax shown at checkout) and renew at the same fixed amount.';
        }
        if (hasChargeElements() && quoteState() !== 'fallback'
            && selected !== 'KWD' && !chargeFor('lite', 'monthly')) {
            return 'Confirming exact ' + selected + ' charges\u2026';
        }
        if (selected === 'KWD') {
            return 'KWD is display-only \u2014 you are charged in USD. The KWD figure is a daily-rate estimate; checkout confirms the exact USD charge before you pay.';
        }
        // Declaration failed for a catalog currency: never attach
        // "estimate" wording to a fixed catalog price.
        if (quoteState() === 'fallback') {
            return 'Exact ' + selected + ' charges could not be confirmed right now \u2014 showing USD prices. Checkout confirms the exact charge amount and currency before you pay.';
        }
        if (state.loading && !state.rates) {
            return 'Loading daily exchange rates\u2026 showing USD prices until rates load. Charged in USD.';
        }
        if (!hasRate(selected)) {
            return 'Live ' + selected + ' rate unavailable right now \u2014 showing USD prices. Charged in USD.';
        }
        return 'Estimate only at the daily rate \u2014 checkout confirms the exact charge amount and currency before you pay.'
            + (state.stale ? ' (last known rate)' : '');
    }
    function refreshPrices() {
        ensureChargeQuote();
        var cycle = currentCycle();
        document.querySelectorAll('[data-price-usd], [data-price-usd-monthly], [data-price-usd-annual]').forEach(function (el) {
            if (el.hasAttribute('data-price-estimate')) return;
            // r138 L2: plan CTAs carry price templates so their labels
            // convert too, but a protected label (Current plan /
            // Included / portal switch / unavailable) is never
            // overwritten with a price. Defence in depth: an
            // aria-disabled CTA is likewise never relabelled, even if
            // a renderer forgot the protected marker.
            if (el.dataset && el.dataset.protectedLabel === 'true') return;
            if (el.getAttribute && el.getAttribute('aria-disabled') === 'true') return;
            var usd = usdBaseFor(el, cycle);
            if (!isFinite(usd)) return;
            // r139 display=charge: a plan element shows the exact
            // catalog charge when declared; while loading / on failure
            // it shows the USD price — never the FX estimate as
            // the headline. Estimate headlines remain only when the
            // declaration itself says the charge is USD (KWD / Boost /
            // non-catalog), and Boost is labelled "est.".
            var planKey = el.getAttribute('data-charge-plan');
            var price;
            if (planKey && selected !== 'USD') {
                var exact = exactChargeFor(planKey, cycle);
                var declared = chargeFor(planKey, cycle);
                if (exact) price = formatMinor(exact.chargeAmountMinor, exact.chargeCurrency);
                else if (declared && declared.estimateOnly) price = formatUSDPrice(usd);
                else if (quoteState() === 'fallback') price = formatAmount(usd, 'USD', { trimZeroCents: true });
                // Neutral skeleton while declaring: never flash a
                // USD/estimate headline that differs from the charge.
                else price = '\u2026';
            } else if (el.hasAttribute('data-boost') && selected !== 'USD') {
                // r142 display=charge for Boost: exact catalog amount,
                // estimate label only when declared estimateOnly
                // (KWD / missing price), USD truth on fallback, and a
                // neutral skeleton while declaring (never a flash).
                var packKey = el.getAttribute('data-boost');
                var exactBoost = exactBoostChargeFor(packKey);
                var declaredBoost = chargeForBoost(packKey);
                if (exactBoost) price = formatMinor(exactBoost.chargeAmountMinor, exactBoost.chargeCurrency);
                else if (declaredBoost && declaredBoost.estimateOnly) price = formatUSDPrice(usd) + ' est.';
                else if (quoteState() === 'fallback') price = formatAmount(usd, 'USD', { trimZeroCents: true });
                else price = '\u2026';
            } else {
                price = formatUSDPrice(usd);
            }
            var template = el.getAttribute('data-price-template-' + cycle)
                || el.getAttribute('data-price-template');
            var labelEl = el.hasAttribute('data-checkout-plan-link') && el.querySelector
                ? (el.querySelector('span') || el) : el;
            labelEl.textContent = template ? applyTemplate(template, price) : price;
            el.setAttribute('data-price-length', String(price.length));
            var ariaTemplate = el.getAttribute('data-price-aria-template-' + cycle)
                || el.getAttribute('data-price-aria-template');
            if (ariaTemplate) el.setAttribute('aria-label', applyTemplate(ariaTemplate, price));
        });
        document.querySelectorAll('[data-price-estimate]').forEach(function (el) {
            var usd = usdBaseFor(el, cycle);
            var converted = isFinite(usd) ? convertFromUSD(usd, selected) : null;
            if (!converted || selected === 'USD') {
                el.textContent = '';
                el.hidden = true;
                return;
            }
            el.hidden = false;
            el.textContent = '≈ ' + formatAmount(converted.value, selected, { trimZeroCents: true })
                + ' est.' + (el.getAttribute('data-estimate-suffix') || '');
        });
        document.querySelectorAll('[data-price-usd-base]').forEach(function (el) {
            var usd = usdBaseFor(el, cycle);
            if (!isFinite(usd) || selected === 'USD') {
                el.textContent = '';
                el.hidden = true;
                return;
            }
            var suffix = el.getAttribute('data-usd-base-suffix-' + cycle)
                || el.getAttribute('data-usd-base-suffix') || '';
            var planKey = el.getAttribute('data-charge-plan');
            var exact = planKey ? exactChargeFor(planKey, cycle) : null;
            if (exact) {
                // Headline is the charge; renewal is the same fixed
                // catalog amount (not re-converted at a future rate).
                el.hidden = false;
                el.textContent = 'Exact charge · renews at '
                    + formatMinor(exact.chargeAmountMinor, exact.chargeCurrency)
                    + suffix;
                return;
            }
            if (planKey && !chargeFor(planKey, cycle) && quoteState() !== 'fallback') {
                el.hidden = false;
                el.textContent = 'Confirming exact ' + selected + ' charge…';
                return;
            }
            var declaredBase = planKey ? chargeFor(planKey, cycle) : null;
            el.hidden = false;
            if (declaredBase && declaredBase.estimateOnly) {
                el.textContent = 'Daily-rate estimate'
                    + ' \u00b7 charged in USD, checkout confirms the exact charge';
            } else if (quoteState() === 'fallback' && selected !== 'KWD') {
                el.textContent = 'Exact ' + selected
                    + ' charge could not be confirmed right now \u2014 checkout confirms it before you pay.';
            } else if (hasRate(selected)) {
                el.textContent = 'Estimate at the daily rate'
                    + ' \u00b7 charged in USD, checkout confirms the exact charge';
            } else {
                el.textContent = '';
                el.hidden = true;
            }
        });
        // r141 derived annual presentation in the SELECTED currency:
        // strikethrough = selected monthly amount, equivalent =
        // annual/12 selected, discount/static/renewal notes follow.
        // Exact catalog amounts for the 48 payment currencies; KWD
        // (declared estimateOnly) uses the live-rate estimate labelled
        // est.; USD keeps the USD presentation. Pending/fallback/no
        // rate = neutral or hidden, never a USD flash.
        function formatMinorValue(minor, code) {
            var digits = displayDigits(code);
            var value = Number(minor) / Math.pow(10, MINOR_UNITS[code] == null ? 2 : MINOR_UNITS[code]);
            if (!isFinite(value)) return code + ' \u2014';
            if (code === 'USD') return formatAmount(value, 'USD', { trimZeroCents: true });
            try {
                return isolate(formatWithLocale(value, code, digits));
            } catch (e) { return isolate(code + ' ' + value.toFixed(digits)); }
        }
        function derivedFor(el) {
            var plan = el.getAttribute('data-charge-plan');
            var usdMonthly = Number(el.getAttribute('data-usd-monthly'));
            var usdAnnual = Number(el.getAttribute('data-usd-annual'));
            if (!plan || !isFinite(usdMonthly) || !isFinite(usdAnnual)) return null;
            if (selected === 'USD') return { kind: 'usd',
                monthly: formatAmount(usdMonthly, 'USD', { trimZeroCents: true }),
                annual: formatAmount(usdAnnual, 'USD', { trimZeroCents: true }),
                equivalent: formatMinorValue(Math.round(usdAnnual * 100 / 12), 'USD') };
            var exactMonthly = exactChargeFor(plan, 'monthly');
            var exactAnnual = exactChargeFor(plan, 'annual');
            if (exactMonthly && exactAnnual) return { kind: 'exact',
                monthly: formatMinor(exactMonthly.chargeAmountMinor, selected),
                annual: formatMinor(exactAnnual.chargeAmountMinor, selected),
                equivalent: formatMinorValue(exactAnnual.chargeAmountMinor / 12, selected) };
            var declared = chargeFor(plan, 'monthly');
            if (declared && declared.estimateOnly && hasRate(selected)) {
                var m = convertFromUSD(usdMonthly, selected);
                var a = convertFromUSD(usdAnnual, selected);
                if (m && a) return { kind: 'estimate',
                    monthly: formatAmount(m.value, selected, { trimZeroCents: true }),
                    annual: formatAmount(a.value, selected, { trimZeroCents: true }),
                    equivalent: formatAmount(a.value / 12, selected) };
            }
            return { kind: 'pending', monthly: null, annual: null, equivalent: null };
        }
        function creditsOf(el) {
            var c = Number(el.getAttribute('data-credits-monthly'));
            return isFinite(c) && c > 0 ? c.toLocaleString(intlLocale()) : '';
        }
        function estSuffix(d) { return d && d.kind === 'estimate' ? ' est.' : ''; }
        document.querySelectorAll('[data-original-monthly][data-charge-plan]').forEach(function (el) {
            var d = derivedFor(el);
            if (!d) return;
            var show = cycle === 'annual' && Boolean(d.monthly);
            el.hidden = !show;
            if (show) el.textContent = d.monthly + ' / mo' + estSuffix(d);
        });
        document.querySelectorAll('[data-annual-price][data-charge-plan]').forEach(function (el) {
            var d = derivedFor(el);
            if (!d) return;
            var show = cycle === 'annual' && Boolean(d.equivalent);
            el.hidden = !show;
            if (show) el.textContent = '\u2248 ' + d.equivalent + '/mo equivalent billed yearly' + estSuffix(d);
        });
        document.querySelectorAll('[data-annual-discount][data-charge-plan]').forEach(function (el) {
            var d = derivedFor(el);
            if (!d) return;
            el.textContent = 'Save ~20% with annual billing'
                + (d.annual ? ' (' + d.annual + '/yr' + estSuffix(d) + ' \u00b7 ' : ' \u00b7 ')
                + creditsOf(el) + ' credits/month, reset monthly \u2014 not granted upfront'
                + (d.annual ? ')' : '');
        });
        document.querySelectorAll('[data-annual-note][data-charge-plan]').forEach(function (el) {
            var d = derivedFor(el);
            if (!d) return;
            el.textContent = cycle === 'annual'
                ? creditsOf(el) + ' credits/mo, reset monthly'
                    + (d.equivalent ? ' \u00b7 \u2248 ' + d.equivalent + '/mo equivalent' + estSuffix(d) : '')
                : creditsOf(el) + ' credits/mo';
        });
        document.querySelectorAll('[data-annual-static][data-charge-plan]').forEach(function (el) {
            var d = derivedFor(el);
            if (!d) return;
            el.textContent = (d.annual
                ? 'Annual: ' + d.annual + '/yr billed yearly' + estSuffix(d) + ' \u00b7 '
                : 'Annual billing \u00b7 ')
                + creditsOf(el) + ' credits/month, reset monthly \u2014 not granted upfront.';
        });
        // Renewal notes follow the same declaration: fixed catalog
        // amount in catalog currencies, selected-currency estimate
        // (charged in USD) for KWD, neutral while pending, USD
        // wording only when USD is selected.
        document.querySelectorAll('[data-renew-note][data-charge-plan]').forEach(function (el) {
            var d = derivedFor(el);
            if (d && d.kind === 'exact') {
                el.textContent = (cycle === 'annual' ? 'Renews annually at ' : 'Renews monthly at ')
                    + (cycle === 'annual' ? d.annual : d.monthly);
            } else if (d && d.kind === 'estimate') {
                el.textContent = (cycle === 'annual' ? 'Renews annually at \u2248 ' : 'Renews monthly at \u2248 ')
                    + (cycle === 'annual' ? d.annual : d.monthly) + ' est. (charged in USD)';
            } else if (selected === 'USD') {
                var v = el.getAttribute('data-' + cycle);
                if (v !== null) el.textContent = v;
            } else {
                el.textContent = cycle === 'annual' ? 'Renews annually' : 'Renews monthly';
            }
        });
        document.querySelectorAll('[data-currency-reset]').forEach(function (btn) {
            btn.hidden = !manual;
        });
        document.querySelectorAll('[data-currency-select]').forEach(function (sel) {
            fillSelect(sel, selected);
            if (sel.value !== selected) sel.value = selected;
        });
        document.querySelectorAll('[data-currency-honesty]').forEach(function (el) {
            el.textContent = honestyText();
        });
        // r142: Free is zero in the selected currency (PKR 0 / \u20ac0),
        // not a stray "$0" next to selected-currency prices.
        document.querySelectorAll('[data-free-price]').forEach(function (el) {
            el.textContent = formatAmount(0, selected, { trimZeroCents: true });
        });
        // Converter "To" stays synced to the selected currency.
        containers.forEach(function (box) {
            var toEl = box.querySelector('[data-cc-to]');
            if (toEl && toEl.value !== selected) toEl.value = selected;
            renderOne(box);
        });
    }
    function dispatchChanged(source) {
        try {
            document.dispatchEvent(new CustomEvent('jevexa-currency-changed', {
                detail: { currency: selected, manual: manual, source: source || '' }
            }));
        } catch (e) {}
    }
    // Persist a manual choice to the account via the coordinator's
    // hook (script.js owns Supabase auth/metadata). Guests never write:
    // without a known account session this is localStorage-only, which
    // setSelected already did. Detected currency is never saved.
    function savePrefToAccount(pref) {
        if (!accountSession) return false;
        try {
            if (typeof window.JEVEXA_SAVE_CURRENCY_PREF === 'function') {
                window.JEVEXA_SAVE_CURRENCY_PREF(pref);
                return true;
            }
        } catch (e) {}
        return false;
    }
    function setSelected(code, opts) {
        code = validCode(code);
        if (!code) return false;
        var isManual = !opts || opts.manual !== false;
        var changed = code !== selected || (isManual && !manual);
        selected = code;
        if (isManual) {
            manual = true;
            manualAt = Date.now();
            storageSet(MANUAL_AT_KEY, String(manualAt));
        }
        storageSet(STORAGE_KEY, selected);
        if (manual) storageSet(MANUAL_KEY, '1');
        refreshPrices();
        if (changed) dispatchChanged(isManual ? 'manual' : 'detected');
        if (isManual) savePrefToAccount({
            code: selected, manual: true,
            updated_at: new Date(manualAt).toISOString()
        });
        return true;
    }

    // --- r179 signed-in currency sync ---
    // Account preference shape (auth user_metadata), any of:
    //   { currency: { code, manual, updated_at } }
    //   { currency_code, currency_manual, currency_updated_at }
    //   { code, manual, updated_at }            (direct)
    // Only a MANUAL account choice syncs — a detected/auto value on
    // the account is ignored, and detected currency is never written
    // back. Code must be in the 49-code allowlist.
    function parseAccountPref(metadata) {
        if (!metadata || typeof metadata !== 'object') return null;
        var src = null;
        if (metadata.currency && typeof metadata.currency === 'object') src = metadata.currency;
        else if (metadata.currency_code != null) src = {
            code: metadata.currency_code,
            manual: metadata.currency_manual,
            updated_at: metadata.currency_updated_at,
            source: metadata.currency_source
        };
        else if (metadata.code != null) src = metadata;
        if (!src) return null;
        if (src.manual !== true) return null;
        if (src.source === 'detected' || src.source === 'auto') return null;
        var code = validCode(src.code);
        if (!code) return null;
        var at = typeof src.updated_at === 'number' ? src.updated_at
            : Date.parse(String(src.updated_at || ''));
        return { code: code, at: Number.isFinite(at) && at > 0 ? at : 0 };
    }
    // Apply the account's manual currency when there is no local
    // manual choice, or when the account choice is newer (LWW). A
    // newer local manual choice wins and is pushed to the account so
    // devices converge. Returns a result object for the coordinator.
    function syncFromAccount(metadata) {
        // Coordinator contract: called only for a signed-in user with
        // their auth metadata, so an object here means an account
        // session exists even when no currency pref is stored yet —
        // otherwise a first-ever manual choice could never be saved.
        if (!metadata || typeof metadata !== 'object')
            return { applied: false, reason: 'no-account-pref' };
        accountSession = true;
        var remote = parseAccountPref(metadata);
        if (!remote) {
            // No account pref yet: push a local manual choice up so
            // it follows the account to other devices.
            if (manual) {
                var pushedLocal = savePrefToAccount({
                    code: selected, manual: true,
                    updated_at: new Date(manualAt || Date.now()).toISOString()
                });
                return { applied: false, reason: 'local-pushed', code: selected, pushed: pushedLocal };
            }
            return { applied: false, reason: 'no-account-pref' };
        }
        if (!manual || remote.at > manualAt) {
            var changed = remote.code !== selected || !manual;
            selected = remote.code;
            manual = true;
            manualAt = remote.at || Date.now();
            storageSet(STORAGE_KEY, selected);
            storageSet(MANUAL_KEY, '1');
            storageSet(MANUAL_AT_KEY, String(manualAt));
            refreshPrices();
            if (changed) dispatchChanged('account');
            return { applied: true, code: selected };
        }
        if (manualAt > remote.at) {
            var pushed = savePrefToAccount({
                code: selected, manual: true,
                updated_at: new Date(manualAt).toISOString()
            });
            return { applied: false, reason: 'local-newer', code: selected, pushed: pushed };
        }
        return { applied: false, reason: 'up-to-date', code: selected };
    }
    // Logout / shared-browser guard: drop the local manual choice so
    // the next person on this browser does not inherit it. Falls back
    // to the detected currency (else USD) and re-renders.
    function clearLocal() {
        manual = false;
        manualAt = 0;
        accountSession = false;
        storageRemove(STORAGE_KEY);
        storageRemove(MANUAL_KEY);
        storageRemove(MANUAL_AT_KEY);
        var next = state.detectedCurrency || 'USD';
        var changed = next !== selected;
        selected = next;
        refreshPrices();
        if (changed) dispatchChanged('logout-clear');
        return selected;
    }

    // Clear the manual choice and return to the auto-detected currency
    // (edge country via the rates API), else USD. Manual choices are
    // otherwise never overridden.
    function resetToAuto() {
        manual = false;
        manualAt = 0;
        storageRemove(MANUAL_KEY);
        storageRemove(MANUAL_AT_KEY);
        var next = state.detectedCurrency || 'USD';
        var changed = next !== selected;
        selected = next;
        storageSet(STORAGE_KEY, selected);
        refreshPrices();
        if (changed) dispatchChanged('auto');
        // Clear the account manual pref too (code:null, manual:false)
        // so the next sync does not resurrect it. This writes no
        // detected currency — it only removes the manual choice.
        savePrefToAccount({
            code: null, manual: false,
            updated_at: new Date().toISOString()
        });
        if (!state.rates) refreshRates(false);
        return selected;
    }

    function renderOne(box) {
        var amountEl = box.querySelector('[data-cc-amount]');
        var fromEl = box.querySelector('[data-cc-from]');
        var toEl = box.querySelector('[data-cc-to]');
        var resultEl = box.querySelector('[data-cc-result]');
        var metaEl = box.querySelector('[data-cc-meta]');
        var errorEl = box.querySelector('[data-cc-error]');
        if (!amountEl || !fromEl || !toEl || !resultEl) return;
        var raw = String(amountEl.value || '').trim();
        var amount = raw === '' ? NaN : Number(raw);
        var from = fromEl.value, to = toEl.value;
        function showError(msg) {
            if (errorEl) { errorEl.hidden = !msg; errorEl.textContent = msg || ''; }
        }
        function clearMeta() { if (metaEl) metaEl.textContent = ''; }
        if (state.loading && !state.rates) {
            resultEl.textContent = 'Loading daily exchange rates…';
            showError(''); clearMeta(); return;
        }
        if (state.error && !state.rates) {
            resultEl.textContent = 'Exchange rates unavailable right now.';
            showError(state.error + ' Plan cards and checkout show your exact fixed charge.');
            clearMeta(); return;
        }
        if (raw !== '' && (!isFinite(amount) || amount < 0)) {
            resultEl.textContent = 'Enter a valid amount (0 or more).';
            showError('Amount must be a number of 0 or more.');
            clearMeta(); return;
        }
        showError('');
        var rf = rateFor(from), rt = rateFor(to);
        if (rf === null || rt === null) {
            resultEl.textContent = 'Rate unavailable for this pair.';
            clearMeta(); return;
        }
        var rate = rt / rf; // cross-rate from the USD base, never chained
        var value = isFinite(amount) ? amount : 0;
        resultEl.textContent = formatAmount(value, from) + (from === to ? ' = ' : ' \u2248 ') + formatAmount(value * rate, to);
        if (metaEl) {
            var when = state.updatedAt ? ' · updated ' + state.updatedAt : '';
            metaEl.textContent = '1 ' + from + ' = '
                + rate.toLocaleString(intlLocale(), { maximumFractionDigits: 6 }) + ' ' + to
                + when + (state.stale ? ' (last known rate)' : '')
                + ' · Rates by ' + (state.source || 'ExchangeRate-API')
                + ' \u00b7 Daily-rate reference estimate \u2014 not the plan price. Your exact fixed charge is on the plan card and confirmed at checkout before you pay.';
        }
    }
    function renderAll() { containers.forEach(renderOne); }
    function fillSelect(sel, selectedCode) {
        if (!sel) return;
        if (sel.options.length === CODES.length && sel.options[0] && sel.options[0].value === CODES[0]) {
            if (selectedCode) sel.value = selectedCode;
            return;
        }
        var current = selectedCode || sel.value;
        sel.textContent = '';
        CODES.forEach(function (code) {
            var opt = document.createElement('option');
            opt.value = code;
            opt.textContent = code + ' — ' + NAMES[code];
            sel.appendChild(opt);
        });
        if (validCode(current)) sel.value = current;
    }

    function fetchRates() {
        var controller = null;
        var timer = null;
        var options = { headers: { Accept: 'application/json' } };
        if (typeof AbortController !== 'undefined') {
            controller = new AbortController();
            options.signal = controller.signal;
            timer = setTimeout(function () { try { controller.abort(); } catch (e) {} }, 8000);
        }
        return fetch('/api/currency/rates?from=USD&to=' + encodeURIComponent(selected), options)
            .then(function (res) {
                return res.json().catch(function () { return null; })
                    .then(function (d) { return { ok: res.ok, d: d }; });
            })
            .then(function (r) {
                if (timer) clearTimeout(timer);
                if (!r.ok || !r.d || r.d.ok !== true || !r.d.rates) {
                    throw new Error((r.d && r.d.error) || 'Exchange rates are temporarily unavailable.');
                }
                return r.d;
            })
            .catch(function (err) {
                if (timer) clearTimeout(timer);
                throw err;
            });
    }
    function refreshRates(force) {
        if (inflight) return inflight;
        if (state.rates && !force) return Promise.resolve(state);
        state.loading = true;
        renderAll();
        refreshPrices();
        inflight = fetchRates()
            .then(function (d) {
                state.loading = false;
                state.error = '';
                state.rates = d.rates;
                state.source = d.source || '';
                state.updatedAt = d.updatedAt || '';
                state.stale = d.stale === true;
                state.detectedCurrency = validCode(d.detectedCurrency);
                state.paymentSupported = Array.isArray(d.paymentSupported) ? d.paymentSupported : null;
                if (d.minorUnits && typeof d.minorUnits === 'object') {
                    state.minorUnits = d.minorUnits;
                    CODES.forEach(function (code) {
                        var m = Number(d.minorUnits[code]);
                        if (m === 0 || m === 2 || m === 3) MINOR_UNITS[code] = m;
                    });
                }
                window.JEVEXA_CURRENCY_RATES = d;
                // Detected currency applies only without a manual choice —
                // a manual selection is never overridden.
                if (!manual && state.detectedCurrency && state.detectedCurrency !== selected) {
                    selected = state.detectedCurrency;
                    storageSet(STORAGE_KEY, selected);
                    refreshPrices();
                    dispatchChanged('detected');
                } else {
                    refreshPrices();
                }
                try {
                    document.dispatchEvent(new CustomEvent('jevexa-currency-rates', { detail: d }));
                } catch (e) {}
                return state;
            })
            .catch(function (err) {
                state.loading = false;
                if (state.rates) {
                    // Keep the last known rates, labelled stale — never
                    // silently swap in an invented rate.
                    state.stale = true;
                    state.error = '';
                } else {
                    state.error = (err && err.message) || 'Exchange rates are temporarily unavailable.';
                }
                refreshPrices();
                return state;
            })
            .then(function (s) { inflight = null; return s; });
        return inflight;
    }

    function init() {
        if (initialised) { refreshPrices(); return; }
        initialised = true;
        containers = Array.prototype.slice.call(document.querySelectorAll('[data-currency-converter]'));
        var selectors = document.querySelectorAll('[data-currency-select]');
        // r147: selector/converter markup ships visible with USD prefilled
        // so its space is reserved from first paint (no layout push when
        // JS fills the full option list); unhide stays as a safe no-op.
        containers.forEach(function (box) { box.hidden = false; });
        selectors.forEach(function (sel) {
            var wrap = sel.closest ? sel.closest('.currency-selector') : null;
            if (wrap) wrap.hidden = false;
        });
        var hasPrices = document.querySelector('[data-price-usd], [data-price-usd-monthly], [data-price-estimate], [data-price-usd-base]');
        document.querySelectorAll('[data-currency-reset]').forEach(function (btn) {
            btn.addEventListener('click', function () { resetToAuto(); });
        });
        if (!containers.length && !selectors.length && !hasPrices) return;
        selectors.forEach(function (sel) {
            fillSelect(sel, selected);
            sel.addEventListener('change', function () { setSelected(sel.value, { manual: true }); });
        });
        containers.forEach(function (box) {
            fillSelect(box.querySelector('[data-cc-from]'), box.getAttribute('data-cc-default-from') || 'USD');
            // Converter "To" is the selected currency (synced both ways).
            fillSelect(box.querySelector('[data-cc-to]'), selected);
            var amountEl = box.querySelector('[data-cc-amount]');
            var fromEl = box.querySelector('[data-cc-from]');
            var toEl = box.querySelector('[data-cc-to]');
            if (amountEl) amountEl.addEventListener('input', function () { renderOne(box); });
            if (fromEl) fromEl.addEventListener('change', function () { renderOne(box); });
            if (toEl) toEl.addEventListener('change', function () {
                setSelected(toEl.value, { manual: true });
            });
            var swap = box.querySelector('[data-cc-swap]');
            if (swap) swap.addEventListener('click', function () {
                if (!fromEl || !toEl) return;
                var v = fromEl.value;
                fromEl.value = toEl.value;
                toEl.value = v;
                // New "To" becomes the selected currency, keeping sync.
                setSelected(toEl.value, { manual: true });
            });
        });
        // Billing-cycle switches re-render cycle-aware prices from USD base.
        // r137: this delegated handler is authoritative for the /pricing
        // Monthly/Annual buttons (mouse + keyboard Enter/Space both fire
        // click on a <button>). It sets the pressed state itself instead
        // of assuming the page inline handler ran, then refreshPrices()
        // renders the annual headline converted from the USD annual base.
        // Idempotent: the inline handler setting the same cycle is harmless.
        function applyBillingCycle(cycle) {
            cycle = cycle === 'annual' ? 'annual' : 'monthly';
            document.querySelectorAll('.billing-btn[data-billing]').forEach(function (b) {
                var isActive = b.getAttribute('data-billing') === cycle;
                b.classList.toggle('active', isActive);
                b.setAttribute('aria-pressed', String(isActive));
            });
            document.querySelectorAll('.pricing-price .period[data-monthly], .annual-note[data-monthly], [data-renew-note]').forEach(function (el) {
                var v = el.getAttribute('data-' + cycle);
                if (v !== null) el.textContent = v;
            });
            var intro = document.getElementById('pricingIntro');
            if (intro && intro.getAttribute('data-' + cycle)) {
                intro.textContent = intro.getAttribute('data-' + cycle);
            }
            document.querySelectorAll('[data-checkout-plan-link]').forEach(function (link) {
                // Never resurrect href on protected CTAs (current plan /
                // included / unavailable / portal-switch) — renderPlanCtas
                // deliberately removed it; mirror the inline guard.
                if (link.getAttribute('aria-disabled') === 'true' || link.dataset.protectedLabel === 'true') return;
                var planKey = link.getAttribute('data-checkout-plan-link');
                if (planKey) link.href = '/checkout?plan=' + encodeURIComponent(planKey) + '&cycle=' + cycle;
            });
            refreshPrices();
            // The pricing page inline handler may run after this one and
            // rewrite amounts with static USD text; re-render converted
            // prices once it has finished so annual GBP/PKR/etc. sticks.
            setTimeout(refreshPrices, 0);
        }
        document.addEventListener('change', function (event) {
            if (event.target && event.target.id === 'billingToggle') {
                refreshPrices();
            }
        });
        document.addEventListener('click', function (event) {
            var btn = event.target && event.target.closest
                ? event.target.closest('.billing-btn[data-billing]') : null;
            if (btn) applyBillingCycle(btn.getAttribute('data-billing'));
        });
        // Keyboard: Enter/Space on a focused billing button must switch
        // even if native button activation is intercepted elsewhere.
        document.addEventListener('keydown', function (event) {
            if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') return;
            var btn = event.target && event.target.closest
                ? event.target.closest('.billing-btn[data-billing]') : null;
            if (!btn) return;
            event.preventDefault();
            applyBillingCycle(btn.getAttribute('data-billing'));
        });
        // Plan-CTA rendering (pricing page) rewrites Choose labels in
        // USD when the viewer's plan resolves; re-convert afterwards.
        window.addEventListener('jevexa-plan-resolved', function () {
            setTimeout(refreshPrices, 0);
        });
        // Cross-tab manual choice sync.
        window.addEventListener('storage', function (event) {
            if (event.key === STORAGE_KEY || event.key === MANUAL_KEY || event.key === MANUAL_AT_KEY) {
                manual = storageGet(MANUAL_KEY) === '1';
                manualAt = Number(storageGet(MANUAL_AT_KEY)) || 0;
                var code = validCode(storageGet(STORAGE_KEY));
                if (code && code !== selected) {
                    selected = code;
                    refreshPrices();
                    dispatchChanged('storage');
                } else {
                    refreshPrices();
                }
            }
        });
        if (selected !== 'USD' && !state.rates) {
            document.documentElement.classList.add('currency-loading');
        }
        refreshPrices();
        refreshRates(false).then(function () {
            document.documentElement.classList.remove('currency-loading');
        });
    }

    var api = {
        codes: CODES.slice(),
        names: NAMES,
        minorUnits: MINOR_UNITS,
        getSelected: function () { return selected; },
        isManual: function () { return manual; },
        setSelected: setSelected,
        resetToAuto: resetToAuto,
        syncFromAccount: syncFromAccount,
        clearLocal: clearLocal,
        hasRate: hasRate,
        isEstimate: isEstimate,
        convertFromUSD: convertFromUSD,
        formatAmount: formatAmount,
        formatUSDPrice: formatUSDPrice,
        formatUSDExact: formatUSDExact,
        formatMinor: formatMinor,
        exactChargeFor: exactChargeFor,
        ensureChargeQuote: ensureChargeQuote,
        honestyText: honestyText,
        refreshPrices: refreshPrices,
        refreshRates: refreshRates,
        getState: function () { return state; },
        // Checkout syncs the converter amount with the selected plan price.
        setAmount: function (usd) {
            containers.forEach(function (box) {
                if (box.getAttribute('data-cc-sync-plan') !== 'true') return;
                var amountEl = box.querySelector('[data-cc-amount]');
                var fromEl = box.querySelector('[data-cc-from]');
                var toEl = box.querySelector('[data-cc-to]');
                if (amountEl && isFinite(usd)) amountEl.value = String(usd);
                if (fromEl) fromEl.value = 'USD';
                if (toEl) toEl.value = selected;
                renderOne(box);
            });
        }
    };
    window.JEVEXA_CURRENCY = api;
    window.JEVEXA_CURRENCY_CONVERTER = api;
    // Coordinator hooks (r179): script.js calls JEVEXA_CURRENCY_SYNC
    // with the signed-in user's metadata on auth resolve, and provides
    // JEVEXA_SAVE_CURRENCY_PREF to persist manual choices. Logout
    // paths may call JEVEXA_CLEAR_CURRENCY_LOCAL directly; the
    // auth-changed listener below also clears automatically once an
    // account session was known (a guest's own choice is untouched).
    window.JEVEXA_CURRENCY_SYNC = syncFromAccount;
    window.JEVEXA_CLEAR_CURRENCY_LOCAL = clearLocal;
    try {
        window.addEventListener('jevexa:auth-changed', function (event) {
            var user = event && event.detail ? event.detail.user : null;
            if (user) {
                accountSession = true;
                if (user.user_metadata) syncFromAccount(user.user_metadata);
            } else if (accountSession) {
                clearLocal();
            }
        });
    } catch (e) {}
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
