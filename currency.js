/**
 * JEVEXA Currency Converter widget (r133, RapidGateway compliance).
 * Shared by pricing + checkout. Rates come from the server proxy
 * (/api/currency/rates) — no API key in the browser. Display-only:
 * JEVEXA prices are always charged in USD.
 * Markup contract: a [data-currency-converter] container with
 * [data-cc-amount], [data-cc-from], [data-cc-to], [data-cc-swap],
 * [data-cc-result], [data-cc-meta], [data-cc-error] elements.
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
        EGP: 'Egyptian Pound'
    };
    var state = { rates: null, source: '', updatedAt: '', stale: false, loading: false, error: '' };
    var containers = [];

    function fmt(n, code) {
        var digits = (code === 'JPY' || code === 'PKR' || code === 'INR' || code === 'IDR') ? 0 : 2;
        try {
            return n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
        } catch (e) { return n.toFixed(digits); }
    }
    function rateFor(code) {
        if (code === 'USD') return 1;
        var r = state.rates && state.rates[code];
        return (typeof r === 'number' && isFinite(r) && r > 0) ? r : null;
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
        if (state.loading) { resultEl.textContent = 'Loading live exchange rates…'; showError(''); return; }
        if (state.error) {
            resultEl.textContent = 'Exchange rates unavailable right now.';
            showError(state.error + ' Prices are charged in USD.');
            if (metaEl) metaEl.textContent = '';
            return;
        }
        if (raw !== '' && (!isFinite(amount) || amount < 0)) {
            resultEl.textContent = 'Enter a valid amount (0 or more).';
            showError('Amount must be a number of 0 or more.');
            return;
        }
        showError('');
        var rf = rateFor(from), rt = rateFor(to);
        if (rf === null || rt === null) { resultEl.textContent = 'Rate unavailable for this pair.'; return; }
        var rate = rt / rf;
        var value = isFinite(amount) ? amount : 0;
        resultEl.textContent = fmt(value, from) + ' ' + from + ' = ' + fmt(value * rate, to) + ' ' + to;
        if (metaEl) {
            var when = state.updatedAt ? ' · updated ' + state.updatedAt : '';
            metaEl.textContent = '1 ' + from + ' = ' + rate.toLocaleString('en-US', { maximumFractionDigits: 6 }) + ' ' + to
                + when + (state.stale ? ' (last known rate)' : '')
                + ' · Rates by ' + (state.source || 'ExchangeRate-API')
                + ' · Estimate only — charged in USD.';
        }
    }
    function renderAll() { containers.forEach(renderOne); }
    function fillSelect(sel, selected) {
        if (!sel || sel.options.length) return;
        Object.keys(NAMES).forEach(function (code) {
            var opt = document.createElement('option');
            opt.value = code;
            opt.textContent = code + ' — ' + NAMES[code];
            if (code === selected) opt.selected = true;
            sel.appendChild(opt);
        });
    }
    function init() {
        containers = Array.prototype.slice.call(document.querySelectorAll('[data-currency-converter]'));
        if (!containers.length) return;
        containers.forEach(function (box) {
            fillSelect(box.querySelector('[data-cc-from]'), box.getAttribute('data-cc-default-from') || 'USD');
            fillSelect(box.querySelector('[data-cc-to]'), box.getAttribute('data-cc-default-to') || 'PKR');
            ['input', 'change'].forEach(function (ev) { box.addEventListener(ev, function () { renderOne(box); }); });
            var swap = box.querySelector('[data-cc-swap]');
            if (swap) swap.addEventListener('click', function () {
                var f = box.querySelector('[data-cc-from]'), t = box.querySelector('[data-cc-to]');
                if (f && t) { var v = f.value; f.value = t.value; t.value = v; renderOne(box); }
            });
        });
        state.loading = true; renderAll();
        fetch('/api/currency/rates?from=USD&to=PKR', { headers: { Accept: 'application/json' } })
            .then(function (res) { return res.json().then(function (d) { return { ok: res.ok, d: d }; }); })
            .then(function (r) {
                state.loading = false;
                if (!r.ok || !r.d || r.d.ok !== true || !r.d.rates) {
                    state.error = (r.d && r.d.error) || 'Exchange rates are temporarily unavailable.';
                } else {
                    state.rates = r.d.rates;
                    state.source = r.d.source || '';
                    state.updatedAt = r.d.updatedAt || '';
                    state.stale = r.d.stale === true;
                    window.JEVEXA_CURRENCY_RATES = r.d;
                    document.dispatchEvent(new CustomEvent('jevexa-currency-rates', { detail: r.d }));
                }
                renderAll();
            })
            .catch(function () {
                state.loading = false;
                state.error = 'Exchange rates are temporarily unavailable.';
                renderAll();
            });
    }
    // Checkout syncs the converter amount with the selected plan price.
    window.JEVEXA_CURRENCY_CONVERTER = {
        setAmount: function (usd) {
            containers.forEach(function (box) {
                if (box.getAttribute('data-cc-sync-plan') !== 'true') return;
                var amountEl = box.querySelector('[data-cc-amount]');
                var fromEl = box.querySelector('[data-cc-from]');
                if (amountEl && fromEl && fromEl.value === 'USD' && isFinite(usd)) {
                    amountEl.value = String(usd);
                    renderOne(box);
                }
            });
        }
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
