/**
 * JEVEXA AI Studio - Business Analytics & Intelligence Engine Controller
 * Data-honest BI engine: demo, imported, manual, website-audit, empty and
 * unknown states are tracked separately and never blended. A public website
 * audit cannot provide actual sales/financial data, so those metrics stay
 * unknown there instead of being filled from a demo preset.
 * - File Uploads (CSV / TSV / JSON) with smart column auto-detection.
 *   Binary Excel (.xlsx/.xls) is NOT decoded: save as CSV/TSV/JSON first.
 * - Website & Public Google Sheets URL Live Ingestion & Conversion
 * - Website & Store Signal Audit (Tech Stack, Ad Pixels, Checkout Signals, Latency, Catalog Extraction)
 * - Manual Business Metrics Entry (Quick Calculator Mode)
 * - Real Mathematical KPI Engine (MRR, ARR, Margin, CAC, LTV, LTV:CAC, Churn, AOV)
 * - Interactive Multi-Series Time-Series SVG Charts with hover tooltips
 * - Channel / Product Contribution Breakdown
 * - Searchable, Sortable, Grouped & Paginated Analytical Data Table with CSV Export
 * - AI Executive Forecast & Risk Synthesis via Cloudflare Worker Cascade
 */
(() => {
    'use strict';

    const bindSafe = (target, type, handler, options) => {
        if (!target) return;
        if (window.JEVEXA_SAFE_INTERACTION?.bind) {
            window.JEVEXA_SAFE_INTERACTION.bind(target, type, handler, options);
        } else {
            target.addEventListener(type, handler, options?.listenerOptions);
        }
    };

    // r160: dynamic disclosure strings via existing i18n (English = key).
    const analyticsT = (text, params) => {
        try { return window.JEVEXA_I18N?.t ? window.JEVEXA_I18N.t(text, params) : text; }
        catch (_) { return text; }
    };

    function generateUuid() {
        if (typeof window.crypto?.randomUUID === 'function') {
            try { return window.crypto.randomUUID(); } catch (_) {}
        }
        return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
            const r = (Math.random() * 16) | 0;
            const v = c === 'x' ? r : (r & 0x3 | 0x8);
            return v.toString(16);
        });
    }

    function downloadFile(filename, content, mimeType = 'text/plain;charset=utf-8;') {
        const blob = new Blob([content], { type: mimeType });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(() => URL.revokeObjectURL(link.href), 1500);
        void window.JEVEXA_ARCHIVE_EXPORT?.(filename, content, mimeType, 'business_analytics');
    }

    function escapeHtml(str) {
        if (!str) return '';
        return String(str).replace(/[&<>"']/g, s => ({
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#39;'
        })[s]);
    }

    // Currency Formatting Helper
    const CURRENCIES = {
        USD: { symbol: '$', code: 'USD', position: 'prefix' },
        EUR: { symbol: '€', code: 'EUR', position: 'prefix' },
        GBP: { symbol: '£', code: 'GBP', position: 'prefix' },
        AED: { symbol: 'د.إ ', code: 'AED', position: 'prefix' },
        PKR: { symbol: 'Rs ', code: 'PKR', position: 'prefix' },
        INR: { symbol: '₹', code: 'INR', position: 'prefix' }
    };

    function formatCurrency(num, currCode = 'USD') {
        if (num === null || num === undefined || num === '—' || isNaN(Number(num))) return '—';
        const curr = CURRENCIES[currCode] || CURRENCIES.USD;
        const value = Number(num);
        const sign = value < 0 ? '-' : '';
        const abs = Math.abs(value);
        // Compact notation for very large values so KPI cards never clip.
        if (abs >= 10000000) {
            const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 }).format(abs);
            return `${sign}${curr.symbol}${compact}`;
        }
        return `${sign}${curr.symbol}${Math.round(abs).toLocaleString('en-US')}`;
    }

    // ---- Pure helpers (also exported for Node regression tests) ----
    // Strict numeric parsing: returns null for text/garbage instead of
    // silently inventing 0. Handles accounting negatives "(500)" -> -500,
    // European decimals "1.234,56" -> 1234.56, thousands "1,234.56",
    // decimal comma "12,5" -> 12.5, currency/percent symbols, scientific
    // notation "1e21". Rejects malformed strings like "12-34" or "abc".
    function parseNumStrict(val) {
        if (val === null || val === undefined) return null;
        if (typeof val === 'number') return Number.isFinite(val) ? val : null;
        let s = String(val).trim();
        if (!s) return null;
        let negative = false;
        if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1).trim(); }
        s = s.replace(/[\s ]/g, '').replace(/[$€£₹%]/g, '').replace(/^(Rs\.?|AED|USD|EUR|GBP|PKR|INR)/i, '');
        if (!s) return null;
        if (/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s)) {
            const n = Number(s);
            return Number.isFinite(n) ? (negative ? -Math.abs(n) : n) : null;
        }
        const hasDot = s.includes('.');
        const hasComma = s.includes(',');
        if (hasDot && hasComma) {
            // Last separator is the decimal separator.
            if (s.lastIndexOf(',') > s.lastIndexOf('.')) s = s.replace(/\./g, '').replace(',', '.');
            else s = s.replace(/,/g, '');
        } else if (hasComma) {
            if (/^[+-]?\d{1,3}(,\d{3})+$/.test(s)) s = s.replace(/,/g, ''); // thousands
            else if (/^[+-]?\d+,\d+$/.test(s)) s = s.replace(',', '.'); // decimal comma
            else return null;
        }
        if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(s)) return null;
        const n = Number(s);
        return Number.isFinite(n) ? (negative ? -Math.abs(n) : n) : null;
    }

    // Lenient wrapper kept for record aggregation: unknown cells count as 0
    // in sums, but validation paths use parseNumStrict and surface errors.
    function parseNum(val) {
        const n = parseNumStrict(val);
        return n === null ? 0 : n;
    }

    function parseRecordDate(val) {
        if (val === null || val === undefined || val === '') return null;
        if (val instanceof Date) return isNaN(val) ? null : val;
        const s = String(val).trim();
        // F-02: strict calendar validation — invalid dates (2027-02-31,
        // 31/02/2027, 2027-13-01) are rejected as undated, never rolled
        // forward into the next month/year by JS Date overflow.
        const strictUtc = (y, month, day) => {
            if (month < 1 || month > 12 || day < 1 || day > 31) return null;
            const d = new Date(Date.UTC(y, month - 1, day));
            return (d.getUTCFullYear() === y && d.getUTCMonth() === month - 1
                && d.getUTCDate() === day) ? d : null;
        };
        let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
        if (m) return strictUtc(+m[1], +m[2], +m[3]);
        m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})$/);
        if (m) {
            // Ambiguous slash dates: treat as DD/MM/YYYY only when the first
            // part cannot be a month; otherwise MM/DD/YYYY.
            const a = +m[1], b = +m[2], y = +m[3];
            return a > 12 ? strictUtc(y, b, a) : strictUtc(y, a, b);
        }
        // Free-form dates that look like ISO/slash numerics but failed the
        // strict branches above must not fall through to lenient parsing.
        if (/^\d{4}-\d{1,2}-\d{1,2}/.test(s) || /^\d{1,2}[\/.\-]\d{1,2}[\/.\-]\d{4}$/.test(s)) return null;
        const d = new Date(s);
        return isNaN(d) ? null : d;
    }

    const TIMEFRAME_DAYS = { '7d': 7, '30d': 30, '90d': 90, '1y': 365 };

    // Genuine timeframe filtering by record date. The window is anchored to
    // the latest date present in the dataset (not "today"), so an older CSV
    // still yields its own last 7/30/90 days. Also returns the immediately
    // preceding window of the same length for period comparison.
    function filterRecordsByTimeframe(records, cols, timeframe) {
        const days = TIMEFRAME_DAYS[timeframe] || 90;
        const list = Array.isArray(records) ? records : [];
        if (!cols || !cols.date) {
            return { records: list, previous: [], filtered: false, days, anchor: null, undated: list.length };
        }
        const dated = list.map(r => ({ r, d: parseRecordDate(r[cols.date]) }));
        const valid = dated.filter(x => x.d);
        if (!valid.length) {
            return { records: list, previous: [], filtered: false, days, anchor: null, undated: list.length };
        }
        const anchor = new Date(Math.max(...valid.map(x => x.d.getTime())));
        const start = new Date(anchor.getTime() - (days - 1) * 86400000);
        const prevStart = new Date(start.getTime() - days * 86400000);
        const inWindow = dated.filter(x => x.d && x.d >= start && x.d <= anchor).map(x => x.r);
        const previous = dated.filter(x => x.d && x.d >= prevStart && x.d < start).map(x => x.r);
        return {
            records: inWindow,
            previous,
            filtered: true,
            days,
            anchor,
            start,
            undated: dated.length - valid.length
        };
    }

    function isoWeekKey(date) {
        // Monday-start week key: YYYY-MM-DD of that week's Monday (UTC).
        const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
        const dow = (d.getUTCDay() + 6) % 7; // Mon=0
        d.setUTCDate(d.getUTCDate() - dow);
        return d.toISOString().slice(0, 10);
    }

    // Group records daily / weekly / monthly / channel / raw. Expenses in
    // every row include ad spend and the fee rate, so row profit/margin use
    // exactly the same definition as the KPI cards (B3).
    function groupRecords(records, cols, groupBy, feeRatePct = 0) {
        const list = Array.isArray(records) ? records : [];
        const feeRate = (Number(feeRatePct) || 0) / 100;
        const rowOf = (r) => {
            const revenue = cols.revenue ? parseNum(r[cols.revenue]) : 0;
            const expenses = (cols.expenses ? parseNum(r[cols.expenses]) : 0)
                + (cols.adSpend ? parseNum(r[cols.adSpend]) : 0)
                + Math.round(revenue * feeRate);
            return {
                revenue,
                expenses,
                orders: cols.orders ? parseNum(r[cols.orders]) : 1,
                date: cols.date ? parseRecordDate(r[cols.date]) : null,
                channel: cols.channel ? String(r[cols.channel] || 'General').trim() : 'Direct'
            };
        };
        const finish = (rows) => rows.map((g, idx, arr) => {
            const profit = g.revenue - g.expenses;
            const margin = g.revenue > 0 ? Math.round((profit / g.revenue) * 1000) / 10 : (profit < 0 ? -100 : 0);
            const prev = idx > 0 ? arr[idx - 1].revenue : null;
            const growth = (prev !== null && prev > 0)
                ? Math.round(((g.revenue - prev) / prev) * 1000) / 10 : null;
            return { period: g.period, orders: g.orders, revenue: g.revenue, expenses: g.expenses, profit, margin, growth };
        });
        if (groupBy === 'raw' || groupBy === 'daily' && !cols.date) {
            const sorted = list.map(rowOf).sort((a, b) => (a.date?.getTime() || 0) - (b.date?.getTime() || 0));
            if (groupBy === 'raw') {
                return finish(sorted.map((x, i) => ({
                    period: x.date ? x.date.toISOString().slice(0, 10) : (cols.channel ? x.channel : `Item #${i + 1}`),
                    orders: x.orders, revenue: x.revenue, expenses: x.expenses
                })));
            }
        }
        const buckets = new Map();
        list.map(rowOf).forEach((x, i) => {
            let key;
            if (groupBy === 'channel') key = x.channel;
            else if (!x.date) key = `Undated ${Math.floor(i / 30) + 1}`;
            else if (groupBy === 'weekly') key = `Week of ${isoWeekKey(x.date)}`;
            else if (groupBy === 'daily') key = x.date.toISOString().slice(0, 10);
            else key = x.date.toISOString().slice(0, 7); // monthly
            if (!buckets.has(key)) buckets.set(key, { period: key, orders: 0, revenue: 0, expenses: 0 });
            const b = buckets.get(key);
            b.orders += x.orders; b.revenue += x.revenue; b.expenses += x.expenses;
        });
        const rows = [...buckets.values()];
        if (groupBy !== 'channel') rows.sort((a, b) => String(a.period).localeCompare(String(b.period)));
        else rows.sort((a, b) => b.revenue - a.revenue);
        return finish(rows);
    }

    // Data-driven forecast from a revenue history series (oldest first).
    // Linear trend + residual spread; scenarios are projection -/+ spread,
    // never fixed percentages. Fewer than 3 points = insufficient data.
    function forecastFromSeries(values, periodsAhead = 1) {
        const series = (Array.isArray(values) ? values : []).filter(v => Number.isFinite(Number(v))).map(Number);
        if (series.length < 3) {
            return { sufficient: false, conservative: null, expected: null, aggressive: null, points: series.length };
        }
        const n = series.length;
        const meanX = (n - 1) / 2;
        const meanY = series.reduce((a, b) => a + b, 0) / n;
        let num = 0, den = 0;
        series.forEach((y, x) => { num += (x - meanX) * (y - meanY); den += (x - meanX) ** 2; });
        const slope = den ? num / den : 0;
        const intercept = meanY - slope * meanX;
        const residuals = series.map((y, x) => y - (intercept + slope * x));
        const spread = Math.sqrt(residuals.reduce((a, r) => a + r * r, 0) / n);
        let expected = 0;
        for (let p = 0; p < periodsAhead; p++) expected += Math.max(0, intercept + slope * (n + p));
        const band = spread * Math.sqrt(periodsAhead);
        return {
            sufficient: true,
            conservative: Math.max(0, Math.round(expected - band)),
            expected: Math.round(expected),
            aggressive: Math.round(expected + band),
            slopePerPeriod: Math.round(slope),
            spread: Math.round(spread),
            points: n
        };
    }

    const SOURCE_LABELS = {
        demo: 'Sample/demo dataset (not your real business data)',
        imported: 'Your imported data',
        manual: 'Your manually entered data',
        'website-audit': 'Public website audit (no actual sales/financial data)',
        empty: 'No data loaded',
        unknown: 'Unknown data source'
    };
    function sourceLabelFor(source) {
        return SOURCE_LABELS[source] || SOURCE_LABELS.unknown;
    }

    // Manual-input validation. Returns { errors: [...], warnings: [...] }.
    function validateManualMetrics(m) {
        const errors = [];
        const warnings = [];
        const fields = [
            ['revenue', 'Monthly Revenue'], ['expenses', 'Operating Expenses'],
            ['adSpend', 'Growth/Marketing Spend'], ['customers', 'Active Customers'],
            ['newCustomers', 'New Customers'], ['churned', 'Churned Customers'],
            ['aov', 'Average Order Value']
        ];
        const v = {};
        fields.forEach(([key, label]) => {
            const raw = m ? m[key] : undefined;
            const n = parseNumStrict(raw === '' ? null : raw);
            v[key] = n;
            if (raw !== undefined && raw !== '' && raw !== null && n === null) {
                errors.push(`${label} is not a valid number.`);
            } else if (n !== null && n < 0) {
                errors.push(`${label} cannot be negative.`);
            }
        });
        if (!v.revenue && !v.expenses && !v.adSpend && !v.customers) {
            errors.push('Enter at least your monthly revenue (and expenses) to calculate KPIs.');
        }
        if (v.customers > 0 && v.churned > v.customers) {
            errors.push('Churned Customers cannot exceed Active Customers (churn would be over 100%).');
        }
        if (v.customers > 0 && v.newCustomers > v.customers) {
            warnings.push('New Customers exceed Active Customers — check whether Active is the end-of-period total.');
        }
        ['customers', 'newCustomers', 'churned'].forEach(k => {
            if (v[k] !== null && v[k] !== undefined && !Number.isInteger(v[k])) {
                warnings.push('Customer counts should be whole numbers.');
            }
        });
        return { errors, warnings, values: v };
    }

    // Plan-cap honesty: only caps actually known client-side are warned
    // about before Generate (Free forecast cap is 30 days server-side);
    // unknown caps are never invented — the server response is the truth.
    function timeframeDays(timeframe) {
        return TIMEFRAME_DAYS[timeframe] || null;
    }
    function knownForecastCapDays(tier) {
        return String(tier || '').toLowerCase() === 'free' ? 30 : null;
    }
    function preGenerateCapWarning(tier, timeframe) {
        const cap = knownForecastCapDays(tier);
        const days = timeframeDays(timeframe);
        if (!cap || !days || days <= cap) return null;
        return `Your Free plan forecast limit is ${cap} days, but ${days} days is selected. `
            + `Choose ${cap} days or upgrade for a longer forecast. Nothing has been charged.`;
    }
    // Map a worker plan-cap error to a clear, honest message using the
    // real limit/plan from the response when present. Returns null for
    // non-cap errors so normal error handling applies.
    function planCapMessage(data) {
        if (!data || typeof data !== 'object') return null;
        const code = typeof data.code === 'string' ? data.code : '';
        if (code !== 'analytics_forecast_days_exceeded' && code !== 'analytics_rows_exceeded') return null;
        const limitRaw = code === 'analytics_forecast_days_exceeded'
            ? (data.limit ?? data.maxForecastDays ?? data.forecastDays ?? data.maxDays)
            : (data.limit ?? data.maxRows ?? data.rowLimit);
        const limit = Number.isFinite(Number(limitRaw)) && Number(limitRaw) > 0 ? Number(limitRaw) : null;
        const planRaw = typeof (data.plan || data.tier) === 'string' ? (data.plan || data.tier) : '';
        const plan = planRaw ? planRaw.charAt(0).toUpperCase() + planRaw.slice(1).toLowerCase() : null;
        const serverError = typeof data.error === 'string' && data.error ? data.error : null;
        let message;
        if (code === 'analytics_forecast_days_exceeded') {
            message = limit
                ? `Forecast limit reached: your ${plan ? `${plan} ` : ''}plan allows up to ${limit} forecast days. Choose a shorter timeframe or upgrade for a longer forecast.`
                : (serverError || 'Forecast limit reached for your plan. Choose a shorter timeframe or upgrade.');
        } else {
            message = limit
                ? `Dataset limit reached: your ${plan ? `${plan} ` : ''}plan allows up to ${limit.toLocaleString('en-US')} rows per analysis. Trim the dataset or upgrade for larger imports.`
                : (serverError || 'Dataset row limit reached for your plan. Trim the dataset or upgrade.');
        }
        return { code, limit, plan, message: `${message} No credits were charged for this blocked request.` };
    }

    // Node test export: in the browser `document` exists and execution
    // continues into the DOM controller below.
    if (typeof document === 'undefined') {
        // ESM package: expose helpers on globalThis for Node tests.
        globalThis.__JEVEXA_ANALYTICS_HELPERS__ = {
            parseNum, parseNumStrict, parseRecordDate, formatCurrency,
            filterRecordsByTimeframe, groupRecords, forecastFromSeries,
            sourceLabelFor, validateManualMetrics, isoWeekKey,
            timeframeDays, knownForecastCapDays, preGenerateCapWarning, planCapMessage
        };
        return;
    }

    // Realistic Demo Presets
    const PRESETS = {
        ecommerce_120k: {
            name: "E-Commerce Brand ($120k GMV)",
            businessType: "ecommerce",
            baseMetrics: {
                mrr: 120000,
                expensesRatio: 0.68,
                customers: 2850,
                cac: 38,
                ltv: 126,
                churn: 4.8,
                growth: 18.2,
                aov: 72,
                adSpend: 32000,
                newCustomers: 840,
                refunds: 135
            },
            channels: [
                { name: "Shopify Store (Direct)", revenue: 46800, share: 39, orders: 650 },
                { name: "Meta / Instagram Ads", revenue: 34800, share: 29, orders: 480 },
                { name: "Google Shopping & Search", revenue: 22800, share: 19, orders: 315 },
                { name: "Email & Retention Funnel", revenue: 15600, share: 13, orders: 220 }
            ],
            strengths: [
                "Strong repeat customer velocity with 2,850 active monthly transacting buyers",
                "Scalable multi-channel distribution across Shopify Direct, Meta Ads, and Google Shopping",
                "Robust blended customer acquisition cost ($38) supporting positive first-order contribution"
            ],
            risks: [
                "Fulfillment and freight costs compress gross margins below 32% during seasonal peak weeks",
                "Paid acquisition CPM volatility on Meta presents sensitivity to net operating margins"
            ],
            actions: [
                "Implement automated cart abandonment & post-purchase cross-sell flows to lift AOV from $72 to $85+",
                "Bundle higher-margin accessories with core SKUs to increase gross profit contribution",
                "Diversify top-of-funnel paid spend into TikTok Shop & high-intent organic search SEO"
            ]
        },
        saas_50k: {
            name: "B2B SaaS Growth ($50k MRR)",
            businessType: "saas",
            baseMetrics: {
                mrr: 48500,
                expensesRatio: 0.42,
                customers: 340,
                cac: 240,
                ltv: 1850,
                churn: 2.1,
                growth: 14.5,
                aov: 142,
                adSpend: 8400,
                newCustomers: 35,
                refunds: 7
            },
            channels: [
                { name: "Enterprise Annual Contracts", revenue: 23280, share: 48, orders: 32 },
                { name: "Self-Serve Pro Tier", revenue: 16975, share: 35, orders: 175 },
                { name: "Partner Referral Program", revenue: 8245, share: 17, orders: 42 }
            ],
            strengths: [
                "Exceptional unit economics with 7.7x LTV/CAC ratio exceeding the 3.0x industry benchmark",
                "Gross margin before growth spend is 58.0%; net margin after growth spend is 40.7% (sample data)",
                "Low logo churn at 2.1% indicating strong product-market fit and recurring software retention"
            ],
            risks: [
                "Review cycle lengthens for enterprise accounts with custom data security requirements",
                "Top-of-funnel relies heavily on organic inbound; paid acquisition efficiency requires continuous testing"
            ],
            actions: [
                "Streamline self-serve onboarding guides and documentation to help inbound trial users activate within 15 minutes",
                "Introduce annual prepaid contracts with a 20% discount to accelerate upfront non-dilutive working capital",
                "Implement proactive customer health notes in Mini CRM to support timely renewals"
            ]
        },
        agency_35k: {
            name: "Digital Agency ($35k/mo)",
            businessType: "agency",
            baseMetrics: {
                mrr: 35000,
                expensesRatio: 0.40,
                customers: 14,
                cac: 1200,
                ltv: 12500,
                churn: 1.2,
                growth: 8.5,
                aov: 2500,
                adSpend: 3600,
                newCustomers: 3,
                refunds: 0
            },
            channels: [
                { name: "Tier 1 Automation Retainers", revenue: 18500, share: 53, orders: 5 },
                { name: "Custom AI Implementation", revenue: 11500, share: 33, orders: 4 },
                { name: "Strategy & Audit Consulting", revenue: 5000, share: 14, orders: 5 }
            ],
            strengths: [
                "Strong customer lifetime value ($12,500) yielding a 10.4x LTV/CAC ratio",
                "Top-tier client retention with monthly churn contained at 1.2%",
                "Lean operational model generating a healthy 49.7% net profit margin after growth spend (sample data)"
            ],
            risks: [
                "Revenue concentration in top 3 client accounts represents potential vulnerability",
                "Service delivery capacity requires systematized delegation to scale beyond 20 accounts"
            ],
            actions: [
                "Productize bespoke AI automation consulting into standardized tiered monthly retainers",
                "Institute a structured client referral incentive program to drive warm inbound deals",
                "Implement client-facing workflow dashboards to demonstrate continuous weekly ROI"
            ]
        }
    };

    // State Store
    const state = {
        activeTab: 'upload', // 'upload' | 'url' | 'manual' | 'demo'
        activePreset: 'saas_50k',
        activeTimeframe: '90d',
        activeCurrency: 'USD',
        activeFeeRate: 0.0,
        targetMargin: 20.0,

        // Data Sources
        rawRows: [],
        cleanedRecords: [],
        detectedColumns: {},
        activeDatasetName: null,
        // The workspace opens on the labelled demo preset, so demo state is
        // true from first load (exports/banners must say "sample").
        isDemoLoaded: true,
        // 'demo' | 'imported' | 'manual' | 'website-audit' | 'empty'
        source: 'demo',

        // Website Audit State
        websiteAudit: null,
        scrapedProducts: [],
        activeTableMode: 'records', // 'records' | 'scraped_products'

        // Manual Inputs
        manualMetrics: {
            revenue: 48500,
            expenses: 20370,
            adSpend: 8400,
            customers: 340,
            newCustomers: 35,
            churned: 7,
            aov: 142
        },

        // Analytical Outputs
        kpis: null,
        report: null,
        isAnalyzing: false,

        // Table State
        tableGroupBy: 'auto',
        tableSearchQuery: '',
        tableSortCol: 'period',
        tableSortDir: 'desc',
        tableCurrentPage: 1,
        tableRowsPerPage: 10,
        tableProcessedRows: []
    };

    // Helper: Parse Delimited Text (CSV, TSV)
    function parseDelimitedText(text) {
        if (!text || typeof text !== 'string') return [];
        const cleanText = text.replace(/^\uFEFF/, '').trim();
        if (!cleanText) return [];

        let firstLine = '';
        let inHeaderQuote = false;
        for (let i = 0; i < cleanText.length; i++) {
            const ch = cleanText[i];
            if (ch === '"') {
                if (inHeaderQuote && cleanText[i + 1] === '"') { i++; continue; }
                inHeaderQuote = !inHeaderQuote;
            } else if ((ch === '\n' || ch === '\r') && !inHeaderQuote) {
                firstLine = cleanText.slice(0, i);
                break;
            }
        }
        if (!firstLine) firstLine = cleanText;
        const delimiter = firstLine.includes('\t') ? '\t' : (firstLine.includes(';') && !firstLine.includes(',') ? ';' : ',');

        const rows = [];
        let row = [];
        let current = '';
        let inQuotes = false;
        for (let i = 0; i < cleanText.length; i++) {
            const char = cleanText[i];
            if (char === '"') {
                if (inQuotes && cleanText[i + 1] === '"') {
                    current += '"';
                    i++;
                } else {
                    inQuotes = !inQuotes;
                }
            } else if (char === delimiter && !inQuotes) {
                row.push(current.trim());
                current = '';
            } else if ((char === '\r' || char === '\n') && !inQuotes) {
                if (char === '\r' && cleanText[i + 1] === '\n') i++;
                row.push(current.trim());
                if (row.some(cell => cell !== '')) rows.push(row);
                row = [];
                current = '';
            } else {
                current += char;
            }
        }
        row.push(current.trim());
        if (row.some(cell => cell !== '')) rows.push(row);
        if (rows.length < 2) return [];

        // Duplicate headers get a suffix instead of silently overwriting.
        const seen = {};
        const headers = rows[0].map((h, idx) => {
            const base = h || `Column_${idx + 1}`;
            seen[base] = (seen[base] || 0) + 1;
            return seen[base] > 1 ? `${base}_${seen[base]}` : base;
        });
        const records = [];
        for (let r = 1; r < rows.length; r++) {
            const cols = rows[r];
            const obj = {};
            headers.forEach((h, idx) => {
                obj[h] = cols[idx] !== undefined ? cols[idx] : '';
            });
            records.push(obj);
        }
        return records;
    }

    // Helper: Smart Column Detection
    function detectColumns(records) {
        if (!records || !records.length) return {};
        const headers = Object.keys(records[0]);
        const mapping = {
            date: null,
            revenue: null,
            expenses: null,
            orders: null,
            customers: null,
            newCustomers: null,
            adSpend: null,
            churn: null,
            channel: null
        };

        headers.forEach(h => {
            const norm = h.toLowerCase().replace(/[^a-z0-9]/g, '');
            // Avoid false positives: "Lifetime Value" is not a date, unit
            // "Price" is not revenue.
            if (!mapping.date && /(^date|date$|timestamp|orderdate|createdat|^period$|^day$|datetime)/.test(norm)) mapping.date = h;
            if (!mapping.revenue && /(revenue|sales|gross|gmv|amount|subtotal|totalrevenue|incometotal|^total$)/.test(norm)) mapping.revenue = h;
            if (!mapping.adSpend && /(adspend|adcost|marketing|advertising|adbudget|fbads|gads)/.test(norm)) mapping.adSpend = h;
            if (!mapping.expenses && h !== mapping.adSpend && /(expense|cogs|cost|spend|fees|costofgoods|operationalcost)/.test(norm)) mapping.expenses = h;
            if (!mapping.orders && /(order|orders|transactions|salescount|quantity|units)/.test(norm)) mapping.orders = h;
            if (!mapping.newCustomers && /(newcustomer|newcustomers|newusers|newclients|signups|acquisitions)/.test(norm)) mapping.newCustomers = h;
            if (!mapping.customers && h !== mapping.newCustomers && /(customer|customers|users|clients|accounts|subscribers)/.test(norm)) mapping.customers = h;
            if (!mapping.churn && /(churn|churned|cancellations)/.test(norm)) mapping.churn = h;
            if (!mapping.channel && /(channel|source|medium|initiative|category|product|item|brand|segment)/.test(norm)) mapping.channel = h;
        });

        return mapping;
    }

    function getForecastHorizonLabel(timeframe) {
        if (timeframe === '7d') return 'Next 7-Day Projected Revenue';
        if (timeframe === '30d') return 'Next 30-Day Projected Revenue';
        if (timeframe === '1y') return 'Next 12-Month Projected Revenue';
        return 'Next 90-Day Projected Revenue';
    }

    // Single source of truth for where the numbers on screen come from.
    function currentSource() {
        if (state.activeTab === 'manual') return 'manual';
        if (state.cleanedRecords && state.cleanedRecords.length > 0) return 'imported';
        if (state.websiteAudit) return 'website-audit';
        if (state.activeTab === 'demo' || state.isDemoLoaded) return 'demo';
        return 'empty';
    }

    // Unknown-metrics result: every financial KPI is —, never invented.
    // Used after a public website audit and for the empty state (C1).
    function unknownMetricsResult(timeframe, source) {
        const tfLabel = { '7d': 'Last 7 Days', '30d': 'Last 30 Days', '1y': 'Trailing 12 Months' }[timeframe] || 'Last 90 Days';
        const note = source === 'website-audit'
            ? 'Actual sales and financial data are unavailable from this public website audit.'
            : 'No data loaded yet — upload a CSV/TSV/JSON file or enter manual metrics.';
        const unknown = 'Unknown — no actual financial data for this source';
        const kpis = {
            mrr: null, arr: null, revenue: null, expenses: null,
            fee_deduction: null, growth_spend: null, net_profit: null,
            net_margin: null, customers: null, cac: '—', ltv: '—',
            ltv_cac_ratio: '—', churn_rate: '—', mom_growth: null,
            aov: null, total_orders: null,
            timeframe: tfLabel, currency: state.activeCurrency,
            source, isLoss: false,
            formulas: {
                mrr: unknown, arr: unknown, revenue: unknown, net_margin: unknown,
                cac: unknown, ltv: unknown, ltv_cac_ratio: unknown, churn_rate: unknown,
                health_score: 'Not scored without actual financial data',
                forecast_conservative: 'Insufficient data — no forecast',
                forecast_expected: 'Insufficient data — no forecast',
                forecast_aggressive: 'Insufficient data — no forecast'
            }
        };
        const report = {
            health_score: null,
            executive_summary: note + ' Upload your sales data (CSV/TSV/JSON) or enter manual metrics to calculate real KPIs.',
            top_strengths: [],
            top_risks: [note],
            forecast: {
                conservative: null, expected: null, aggressive: null,
                time_horizon: 'Forecast unavailable — insufficient data'
            },
            strategic_actions: [
                'Upload a CSV/TSV/JSON export with date, revenue and expense columns.',
                'Or open Manual Metrics and enter your real monthly figures.'
            ]
        };
        return { kpis, report };
    }

    // Mathematical KPI Engine
    function calculateMetrics(presetKey, timeframe) {
        state.source = currentSource();
        // Manual mode wins: the user explicitly entered these numbers, so a
        // previous upload/URL audit must not silently override them.
        if (state.source === 'manual') {
            return calculateFromManual(state.manualMetrics, timeframe);
        }
        if (state.source === 'imported') {
            return calculateFromRecords(state.cleanedRecords, timeframe, state.detectedColumns);
        }
        // C1: a website audit / empty state must NEVER fall through to the
        // demo preset. Financial metrics stay unknown.
        if (state.source === 'website-audit' || state.source === 'empty') {
            return unknownMetricsResult(timeframe, state.source);
        }
        // Demo preset (explicitly labelled sample data).

        // Otherwise use designated preset (for demo / fallback)
        const preset = PRESETS[presetKey] || PRESETS.saas_50k;
        const b = preset.baseMetrics;
        const mrr = b.mrr;
        const arr = mrr * 12;

        let multiplier = 3;
        let tfLabel = 'Last 90 Days';
        if (timeframe === '7d') {
            multiplier = 0.23;
            tfLabel = 'Last 7 Days';
        } else if (timeframe === '30d') {
            multiplier = 1;
            tfLabel = 'Last 30 Days';
        } else if (timeframe === '1y') {
            multiplier = 12;
            tfLabel = 'Trailing 12 Months';
        }

        const rawRevenue = Math.round(mrr * multiplier);
        const feeDeduction = Math.round(rawRevenue * (state.activeFeeRate / 100));
        const revenue = rawRevenue;
        const expenses = Math.round(revenue * b.expensesRatio);
        const growthSpend = Math.round((b.adSpend || 0) * multiplier);
        const netProfit = revenue - expenses - growthSpend - feeDeduction;
        const netMargin = Math.round((netProfit / (revenue || 1)) * 1000) / 10;
        const ltvCac = Math.round((b.ltv / (b.cac || 1)) * 10) / 10;

        // Sample scenarios derive from the preset's own stated sample growth
        // rate (labelled sample), not generic fixed percentages.
        const sampleGrowth = (Number(b.growth) || 0) / 100;
        const expected = Math.round(revenue * (1 + sampleGrowth));
        const conservative = Math.round(revenue * (1 + sampleGrowth / 2));
        const aggressive = Math.round(revenue * (1 + sampleGrowth * 1.5));

        const totalChannelOrders = Array.isArray(preset.channels)
            ? preset.channels.reduce((acc, ch) => acc + (Number(ch.orders) || 0), 0)
            : 0;
        const computedArpu = (b.customers || 0) > 0 ? Math.round((mrr / b.customers) * 100) / 100 : 0;
        const computedAov = totalChannelOrders > 0 ? Math.round(mrr / totalChannelOrders) : (b.aov || Math.round(computedArpu));

        const kpis = {
            mrr,
            arr,
            revenue,
            expenses,
            fee_deduction: feeDeduction,
            growth_spend: growthSpend,
            net_profit: netProfit,
            net_margin: netMargin,
            customers: b.customers,
            cac: b.cac,
            ltv: b.ltv,
            ltv_cac_ratio: ltvCac,
            churn_rate: b.churn,
            mom_growth: b.growth,
            mom_growth_is_sample: true,
            arpu: computedArpu,
            aov: b.aov || computedAov,
            total_orders: totalChannelOrders || b.customers,
            timeframe: tfLabel,
            currency: state.activeCurrency,
            formulas: {
                mrr: `Demo preset baseline (${preset.name}); ARPU = ${formatCurrency(computedArpu, state.activeCurrency)}/customer; AOV = ${formatCurrency(b.aov || computedAov, state.activeCurrency)}/order (${totalChannelOrders || b.customers} orders); MoM growth = ${b.growth}%`,
                arr: `MRR (${formatCurrency(mrr, state.activeCurrency)}) × 12`,
                revenue: `MRR × ${multiplier} (${tfLabel})`,
                net_margin: `(Rev ${formatCurrency(revenue, state.activeCurrency)} - Exp ${formatCurrency(expenses, state.activeCurrency)} - Growth ${formatCurrency(growthSpend, state.activeCurrency)}${feeDeduction ? ` - Fees ${formatCurrency(feeDeduction, state.activeCurrency)}` : ''}) ÷ Rev`,
                cac: `Preset acquisition cost per new customer`,
                ltv: `Preset lifetime value per customer`,
                ltv_cac_ratio: `LTV (${formatCurrency(b.ltv, state.activeCurrency)}) ÷ CAC (${formatCurrency(b.cac, state.activeCurrency)})`,
                churn_rate: `Preset monthly logo churn (${b.churn}%)`,
                health_score: `Score from LTV/CAC (${ltvCac}x) & Net Margin (${netMargin}%)`,
                forecast_conservative: `Sample scenario: period revenue × (1 + sample growth ${b.growth}% ÷ 2)`,
                forecast_expected: `Sample scenario: period revenue × (1 + sample growth ${b.growth}%)`,
                forecast_aggressive: `Sample scenario: period revenue × (1 + sample growth ${b.growth}% × 1.5)`
            },
            source: 'demo',
            isLoss: netProfit < 0 || netMargin < 0
        };

        const report = {
            health_score: ltvCac >= 5 ? 92 : (ltvCac >= 3 ? 87 : (netMargin >= 20 ? 82 : 74)),
            executive_summary: `This sample business (${preset.businessType.toUpperCase()}) shows LTV/CAC of ${ltvCac}x, AOV of ${formatCurrency(b.aov || computedAov, state.activeCurrency)} (${totalChannelOrders || b.customers} orders) vs ARPU of ${formatCurrency(computedArpu, state.activeCurrency)}/buyer, and a ${netMargin}% net profit margin over ${tfLabel.toLowerCase()}.`,
            top_strengths: preset.strengths,
            top_risks: preset.risks,
            forecast: {
                conservative,
                expected,
                aggressive,
                time_horizon: getForecastHorizonLabel(timeframe)
            },
            strategic_actions: preset.actions
        };

        return { kpis, report };
    }

    function calculateFromManual(m, timeframe) {
        // All-empty manual input is the empty state, not a $0 business with
        // a health score and "Key Positives".
        if (!parseNum(m.revenue) && !parseNum(m.expenses) && !parseNum(m.adSpend) && !parseNum(m.customers)) {
            return unknownMetricsResult(timeframe, 'empty');
        }
        const mrr = Math.max(0, parseNum(m.revenue));
        const arr = mrr * 12;

        let multiplier = 3;
        let tfLabel = 'Last 90 Days';
        if (timeframe === '7d') {
            multiplier = 0.23;
            tfLabel = 'Last 7 Days';
        } else if (timeframe === '30d') {
            multiplier = 1;
            tfLabel = 'Last 30 Days';
        } else if (timeframe === '1y') {
            multiplier = 12;
            tfLabel = 'Trailing 12 Months';
        }

        const rawRevenue = Math.round(mrr * multiplier);
        const feeDeduction = Math.round(rawRevenue * (state.activeFeeRate / 100));
        const revenue = rawRevenue;
        const monthlyExp = Math.max(0, parseNum(m.expenses));
        const expenses = Math.round(monthlyExp * multiplier);
        const growthSpend = Math.round(Math.max(0, parseNum(m.adSpend)) * multiplier);
        const netProfit = revenue - expenses - growthSpend - feeDeduction;
        const netMargin = revenue > 0
            ? Math.round((netProfit / revenue) * 1000) / 10
            : (netProfit < 0 ? -100 : 0);

        const adSpend = Math.max(0, parseNum(m.adSpend));
        const newCust = Math.max(0, parseNum(m.newCustomers));
        const totalCust = Math.max(0, parseNum(m.customers));
        const churned = Math.max(0, parseNum(m.churned));

        const cac = newCust > 0 ? Math.round(adSpend / newCust) : null;
        // Churn can never exceed 100%; validation flags churned > active.
        const churnRate = totalCust > 0 ? Math.min(100, Math.round((churned / totalCust) * 1000) / 10) : null;
        const arpu = totalCust > 0 ? (mrr / totalCust) : 0;
        const aovInput = Math.max(0, parseNum(m.aov));
        // AOV is wired: it implies monthly order volume, and it is the
        // per-order profit base when no customer count is given.
        const impliedOrders = aovInput > 0 ? Math.round(mrr / aovInput) : null;
        // Use the actual margin: flooring it at 10% invented a positive LTV
        // for loss-making inputs. Non-positive margin => LTV not meaningful.
        const grossMarginPct = revenue > 0 ? (revenue - expenses - growthSpend) / revenue : 0;
        // Zero churn is the best case, not a penalty: lifetime is capped at
        // 24 months (labelled) instead of returning unknown.
        const lifetimeMonths = churnRate === null ? null
            : (churnRate > 0 ? Math.min(24, 100 / churnRate) : 24);
        const monthlyProfitPerCustomer = arpu > 0 ? arpu * grossMarginPct
            : (aovInput > 0 ? aovInput * grossMarginPct : 0);
        const ltv = (lifetimeMonths !== null && grossMarginPct > 0 && monthlyProfitPerCustomer > 0)
            ? Math.round(monthlyProfitPerCustomer * lifetimeMonths) : null;
        const ltvCac = (ltv && cac && cac > 0) ? Math.round((ltv / cac) * 10) / 10 : null;

        const isLoss = netProfit < 0 || netMargin < 0;
        const growth = null; // No prior-month input: MoM is unknown, never invent a proxy number.
        // Manual input is a single period: no history exists to forecast
        // from. Expected = flat run-rate (assumption, labelled); a range
        // would be invented, so conservative/aggressive stay unknown.
        const conservative = null;
        const expected = revenue;
        const aggressive = null;

        const kpis = {
            mrr,
            arr,
            revenue,
            expenses,
            fee_deduction: feeDeduction,
            growth_spend: growthSpend,
            net_profit: netProfit,
            net_margin: netMargin,
            customers: totalCust,
            cac: cac !== null ? cac : '—',
            ltv: ltv !== null ? ltv : '—',
            ltv_cac_ratio: ltvCac !== null ? ltvCac : '—',
            churn_rate: churnRate !== null ? churnRate : '—',
            mom_growth: growth,
            mom_growth_is_proxy: false,
            aov: aovInput || null,
            total_orders: impliedOrders,
            timeframe: tfLabel,
            currency: state.activeCurrency,
            source: 'manual',
            isLoss,
            formulas: {
                mrr: `Monthly revenue input (${formatCurrency(mrr, state.activeCurrency)}); MoM growth needs a prior-month input, so it is shown as —`,
                arr: `MRR (${formatCurrency(mrr, state.activeCurrency)}) × 12`,
                revenue: `MRR × ${multiplier} (${tfLabel})`,
                net_margin: `(Rev ${formatCurrency(revenue, state.activeCurrency)} - Exp ${formatCurrency(expenses, state.activeCurrency)} - Growth ${formatCurrency(growthSpend, state.activeCurrency)}${feeDeduction ? ` - Fees ${formatCurrency(feeDeduction, state.activeCurrency)}` : ''}) ÷ Rev`,
                cac: newCust > 0 ? `Ad Spend (${formatCurrency(adSpend, state.activeCurrency)}) ÷ New Cust (${newCust})` : 'Needs New Customers > 0',
                ltv: ltv !== null
                    ? `Monthly profit/customer (${formatCurrency(monthlyProfitPerCustomer, state.activeCurrency)}) × lifetime ${Math.round(lifetimeMonths * 10) / 10} mo${churnRate === 0 ? ' (0% churn, capped at 24 mo)' : ` (100 ÷ churn ${churnRate}%, capped 24 mo)`}${impliedOrders !== null ? `; AOV implies ~${impliedOrders} orders/mo` : ''}`
                    : 'Needs positive margin and churn/customer data',
                ltv_cac_ratio: (ltv !== null && cac && cac > 0) ? `LTV (${formatCurrency(ltv, state.activeCurrency)}) ÷ CAC (${formatCurrency(cac, state.activeCurrency)})` : 'Needs both LTV & CAC',
                churn_rate: totalCust > 0 ? `Churned (${churned}) ÷ Active (${totalCust}) × 100` : 'Needs Active Customers > 0',
                health_score: isLoss
                    ? `Deficit score: max(18, 45 + max(-35, ${netMargin}%))`
                    : `Profit score from Net Margin (${netMargin}%) & LTV/CAC (${ltvCac ?? '—'}x)`,
                forecast_conservative: 'Insufficient history — upload dated records for a range',
                forecast_expected: 'Assumption-based: flat run-rate (single-period input, no history)',
                forecast_aggressive: 'Insufficient history — upload dated records for a range'
            }
        };

        const healthScore = (revenue === 0 && expenses === 0)
            ? 0
            : isLoss
                ? Math.max(18, Math.round(45 + Math.max(-35, netMargin)))
                : ((ltvCac && ltvCac >= 3 && netMargin >= 20) ? 88 : (netMargin >= 20 ? 82 : (netMargin >= 5 ? 68 : 54)));

        const topStrengths = isLoss
            ? [
                `Gross revenue recorded at ${formatCurrency(revenue, state.activeCurrency)} across ${tfLabel.toLowerCase()}.`,
                `Annualized revenue run-rate is tracking at ${formatCurrency(arr, state.activeCurrency)}.`,
                ltvCac ? `Unit acquisition telemetry indicates an LTV/CAC ratio of ${ltvCac}x.` : `Tracked customer count stands at ${totalCust} active accounts.`
            ]
            : [
                `Net Profit Margin is tracking at ${netMargin}%, with total trailing profit of ${formatCurrency(netProfit, state.activeCurrency)}.`,
                ltvCac ? `Unit acquisition efficiency shows an LTV/CAC ratio of ${ltvCac}x.` : `Operating structure is established with ${totalCust} active accounts.`,
                `Projected Annual Run-Rate (ARR) reaches ${formatCurrency(arr, state.activeCurrency)}.`
            ];

        const topRisks = [
            isLoss
                ? `Operating deficit of ${formatCurrency(Math.abs(netProfit), state.activeCurrency)} (${netMargin}% net margin) means expenses exceed revenue.`
                : (netMargin < state.targetMargin
                    ? `Net margin (${netMargin}%) is currently below your ${state.targetMargin}% benchmark.`
                    : `Operating expenses at ${formatCurrency(expenses, state.activeCurrency)} require ongoing cost discipline.`),
            churnRate && churnRate > 5
                ? `Churn rate at ${churnRate}% exceeds the 3% target benchmark and creates a revenue leak.`
                : `CAC payback speed should be validated against 60-day customer cohort retention.`
        ];

        const strategicActions = isLoss
            ? [
                `Reduce period operating costs by at least ${formatCurrency(Math.abs(netProfit), state.activeCurrency)} or improve unit pricing to reach break-even before scaling spend.`,
                `Pause paid acquisition scaling in underperforming channels until net margin turns positive.`,
                `Audit recurring vendor overhead and retention drop-offs to stabilize cash flow.`
            ]
            : [
                `Reinvest 15% of net profit into the highest-converting customer acquisition channel.`,
                `Institute regular account check-ins to reduce churn and lift customer lifetime value.`,
                `Review vendor and operating expenses monthly to maintain net margin above ${state.targetMargin}%.`
            ];

        const report = {
            health_score: healthScore,
            executive_summary: isLoss
                ? `Calculated from your inputs over ${tfLabel.toLowerCase()}: Gross Revenue stands at ${formatCurrency(revenue, state.activeCurrency)} against ${formatCurrency(expenses + growthSpend + feeDeduction, state.activeCurrency)} in total costs (incl. growth spend), resulting in a net operating deficit of ${formatCurrency(Math.abs(netProfit), state.activeCurrency)} (${netMargin}% margin).`
                : `Calculated from your inputs over ${tfLabel.toLowerCase()}: Gross Revenue stands at ${formatCurrency(revenue, state.activeCurrency)} yielding ${formatCurrency(netProfit, state.activeCurrency)} in net operating profit (${netMargin}% margin).`,
            top_strengths: topStrengths,
            top_risks: topRisks,
            forecast: {
                conservative,
                expected,
                aggressive,
                time_horizon: 'Assumption-based flat run-rate (no history)'
            },
            strategic_actions: strategicActions
        };

        return { kpis, report };
    }

    function calculateFromRecords(allRecords, timeframe, cols) {
        // B2: genuinely filter by record date for the selected timeframe.
        const win = filterRecordsByTimeframe(allRecords, cols, timeframe);
        const records = win.records;
        if (!records.length) {
            const empty = unknownMetricsResult(timeframe, 'empty');
            empty.report.executive_summary = 'No records fall inside the selected timeframe. Widen the timeframe or upload newer data.';
            return empty;
        }
        let totalRev = 0;
        let totalExp = 0;
        let totalAdSpend = 0;
        let totalOrders = 0;
        let totalChurn = 0;
        let totalCustomers = 0;
        let totalNewCustomers = 0;
        const channelBuckets = {};

        records.forEach(r => {
            const rev = cols.revenue ? parseNum(r[cols.revenue]) : 0;
            const exp = cols.expenses ? parseNum(r[cols.expenses]) : 0;
            const ads = cols.adSpend ? parseNum(r[cols.adSpend]) : 0;
            const ord = cols.orders ? parseNum(r[cols.orders]) : 1;
            const chn = cols.churn ? parseNum(r[cols.churn]) : 0;
            const chan = cols.channel ? String(r[cols.channel] || 'General') : 'Direct';

            totalRev += rev;
            totalExp += exp;
            totalAdSpend += ads;
            totalOrders += ord;
            totalChurn += chn;
            if (cols.customers) totalCustomers += parseNum(r[cols.customers]);
            if (cols.newCustomers) totalNewCustomers += parseNum(r[cols.newCustomers]);

            channelBuckets[chan] = (channelBuckets[chan] || 0) + rev;
        });
        const prevRev = win.previous.reduce((acc, r) => acc + (cols.revenue ? parseNum(r[cols.revenue]) : 0), 0);
        const periodGrowth = (win.filtered && prevRev > 0)
            ? Math.round(((totalRev - prevRev) / prevRev) * 1000) / 10 : null;

        // Timeframe normalization
        let tfDays = 90;
        let tfLabel = 'Imported Dataset';
        if (timeframe === '7d') { tfDays = 7; tfLabel = 'Last 7 Days'; }
        else if (timeframe === '30d') { tfDays = 30; tfLabel = 'Last 30 Days'; }
        else if (timeframe === '90d') { tfDays = 90; tfLabel = 'Last 90 Days'; }
        else if (timeframe === '1y') { tfDays = 365; tfLabel = 'Trailing 12 Months'; }

        // MRR from the actual date window, never from row count (M3).
        const approxMonths = Math.max(0.25, (win.filtered ? win.days : tfDays) / 30.44);
        const mrr = Math.round(totalRev / approxMonths);
        const arr = mrr * 12;

        const feeDeduction = Math.round(totalRev * (state.activeFeeRate / 100));
        const netProfit = totalRev - totalExp - totalAdSpend - feeDeduction;
        const netMargin = totalRev > 0 ? Math.round((netProfit / totalRev) * 1000) / 10 : 0;
        const aov = totalOrders > 0 ? Math.round(totalRev / totalOrders) : Math.round(totalRev / Math.max(1, records.length));

        // MoM from real calendar months (date-sorted), never file halves (M4).
        const monthlyAll = groupRecords(allRecords, cols, 'monthly', 0);
        let momGrowth = null;
        if (monthlyAll.length >= 2) {
            const last = monthlyAll[monthlyAll.length - 1].revenue;
            const prev = monthlyAll[monthlyAll.length - 2].revenue;
            if (prev > 0) momGrowth = Math.round(((last - prev) / prev) * 1000) / 10;
        }
        const momGrowthIsProxy = false;

        // Honest unit economics: no invented 40%-new-buyers or ×2.8 factors.
        const cac = (totalAdSpend > 0 && totalNewCustomers > 0)
            ? Math.round(totalAdSpend / totalNewCustomers) : null;
        const churnBase = totalCustomers > 0 ? totalCustomers : totalOrders;
        const churnRateRaw = (cols.churn && churnBase > 0)
            ? Math.round((totalChurn / churnBase) * 1000) / 10 : null;
        const churnRate = churnRateRaw !== null ? Math.min(100, churnRateRaw) : null;
        const isLoss = netProfit < 0 || netMargin < 0;
        const grossMarginPct = totalRev > 0 ? netProfit / totalRev : 0;
        const arpuMonthly = totalCustomers > 0 ? (totalRev / approxMonths) / totalCustomers : 0;
        const lifetimeMonths = churnRate === null ? null
            : (churnRate > 0 ? Math.min(24, 100 / churnRate) : 24);
        const ltv = (!isLoss && lifetimeMonths !== null && arpuMonthly > 0 && grossMarginPct > 0)
            ? Math.round(arpuMonthly * grossMarginPct * lifetimeMonths) : null;
        const ltvCac = (ltv && cac && cac > 0) ? Math.round((ltv / cac) * 10) / 10 : null;
        // Data-driven forecast from monthly history; horizon = selected
        // timeframe length. Insufficient history => unknown, not fixed %.
        const monthsAhead = Math.max(1, Math.round(tfDays / 30.44));
        const fc = forecastFromSeries(monthlyAll.map(r => r.revenue), monthsAhead);
        const conservative = fc.conservative;
        const expected = fc.expected;
        const aggressive = fc.aggressive;

        const kpis = {
            mrr,
            arr,
            revenue: totalRev,
            expenses: totalExp,
            fee_deduction: feeDeduction,
            growth_spend: totalAdSpend,
            net_profit: netProfit,
            net_margin: netMargin,
            // Orders are not unique customers; customers unknown without a
            // customers column.
            customers: totalCustomers > 0 ? totalCustomers : null,
            total_orders: totalOrders,
            previous_period_revenue: win.filtered ? prevRev : null,
            period_growth: periodGrowth,
            cac: cac !== null ? cac : '—',
            ltv: ltv !== null ? ltv : '—',
            ltv_cac_ratio: ltvCac !== null ? ltvCac : '—',
            churn_rate: churnRate !== null ? churnRate : '—',
            mom_growth: momGrowth,
            mom_growth_is_proxy: momGrowthIsProxy,
            aov,
            timeframe: tfLabel,
            currency: state.activeCurrency,
            source: 'imported',
            isLoss,
            formulas: {
                mrr: `Window revenue (${formatCurrency(totalRev, state.activeCurrency)}) ÷ ${Math.round(approxMonths * 100) / 100} mo (${win.filtered ? `last ${win.days} days of dataset` : 'no date column — whole dataset'}); MoM = last calendar month vs previous`,
                arr: `MRR (${formatCurrency(mrr, state.activeCurrency)}) × 12`,
                revenue: `Sum of ${records.length} rows in ${tfLabel.toLowerCase()}${periodGrowth !== null ? `; previous period ${formatCurrency(prevRev, state.activeCurrency)} (${periodGrowth >= 0 ? '+' : ''}${periodGrowth}%)` : ''}${win.undated ? `; ${win.undated} undated rows excluded` : ''}`,
                net_margin: `(Rev ${formatCurrency(totalRev, state.activeCurrency)} - Exp ${formatCurrency(totalExp, state.activeCurrency)} - Growth ${formatCurrency(totalAdSpend, state.activeCurrency)}) ÷ Rev`,
                cac: cac !== null ? `Ad Spend (${formatCurrency(totalAdSpend, state.activeCurrency)}) ÷ New Customers (${totalNewCustomers})` : 'Needs ad-spend and new-customers columns',
                ltv: ltv !== null ? `Monthly ARPU (${formatCurrency(arpuMonthly, state.activeCurrency)}) × margin × lifetime ${Math.round(lifetimeMonths * 10) / 10} mo (capped 24)` : 'Needs customers + churn columns and positive margin',
                ltv_cac_ratio: ltvCac !== null ? `LTV (${formatCurrency(ltv, state.activeCurrency)}) ÷ CAC (${formatCurrency(cac, state.activeCurrency)})` : 'Needs both LTV & CAC',
                churn_rate: churnRate !== null ? `Churn (${totalChurn}) ÷ ${totalCustomers > 0 ? 'Customers' : 'Orders'} (${churnBase}) × 100` : 'No churn column detected',
                health_score: isLoss
                    ? `Deficit score: max(20, 45 + max(-35, ${netMargin}%))`
                    : `Profit score from Net Margin (${netMargin}%)`,
                forecast_conservative: fc.sufficient ? `Trend projection − residual spread (${fc.points} monthly points)` : 'Insufficient history (need 3+ months) — no forecast',
                forecast_expected: fc.sufficient ? `Linear trend of ${fc.points} monthly revenue points, ${monthsAhead} mo ahead` : 'Insufficient history (need 3+ months) — no forecast',
                forecast_aggressive: fc.sufficient ? `Trend projection + residual spread (${fc.points} monthly points)` : 'Insufficient history (need 3+ months) — no forecast'
            }
        };

        const sortedChannels = Object.entries(channelBuckets).sort((a, b) => b[1] - a[1]);
        const topChannel = sortedChannels[0] ? `${sortedChannels[0][0]} (${formatCurrency(sortedChannels[0][1], state.activeCurrency)})` : 'Primary Channel';

        const report = {
            health_score: isLoss ? Math.max(20, Math.round(45 + Math.max(-35, netMargin))) : (netMargin >= 25 ? 90 : (netMargin >= 15 ? 82 : 70)),
            executive_summary: isLoss
                ? `Analysis of ${records.length} parsed records reveals ${formatCurrency(totalRev, state.activeCurrency)} in gross revenue against higher expenses, resulting in a net deficit of ${formatCurrency(Math.abs(netProfit), state.activeCurrency)} (${netMargin}% margin).`
                : `Analysis of ${records.length} parsed records reveals ${formatCurrency(totalRev, state.activeCurrency)} in gross revenue, yielding ${formatCurrency(netProfit, state.activeCurrency)} net operating profit (${netMargin}% margin). ${sortedChannels.length > 1 ? `Top revenue driver is ${topChannel}.` : ''}`,
            top_strengths: isLoss
                ? [
                    `Total gross revenue of ${formatCurrency(totalRev, state.activeCurrency)} recorded across ${records.length} line items.`,
                    `Top revenue-contributing segment is ${topChannel}.`,
                    `Dataset provides complete visibility into expense drivers for margin recovery.`
                ]
                : [
                    `Total gross revenue of ${formatCurrency(totalRev, state.activeCurrency)} generated across ${records.length} line items.`,
                    `Net Profit Margin stands at ${netMargin}% with ${formatCurrency(netProfit, state.activeCurrency)} net cash generation.`,
                    `Top performing segment is ${topChannel}.`
                ],
            top_risks: [
                isLoss
                    ? `Net margin is negative (${netMargin}%) with an operating deficit of ${formatCurrency(Math.abs(netProfit), state.activeCurrency)}.`
                    : (netMargin < state.targetMargin ? `Current net margin (${netMargin}%) is below your target benchmark of ${state.targetMargin}%.` : `Operating costs represent ${Math.round((totalExp / (totalRev || 1)) * 100)}% of gross revenue.`),
                totalChurn > 0 ? `Detected ${totalChurn} refund/churn events that reduced gross proceeds.` : `Revenue concentration should be balanced across secondary acquisition channels.`
            ],
            forecast: {
                conservative,
                expected,
                aggressive,
                time_horizon: getForecastHorizonLabel(timeframe)
            },
            strategic_actions: isLoss
                ? [
                    `Pause variable ad spend growth and trim operating costs to restore positive net margin before scaling.`,
                    `Audit margin contribution on line items outside ${topChannel} to eliminate loss-making segments.`,
                    `Rebalance pricing tiers or bundle high-margin offerings to recover break-even performance.`
                ]
                : [
                    `Optimize high-margin product/service lines associated with ${topChannel}.`,
                    `Systematically reduce variable expenses by 5-8% to align net margin with the ${state.targetMargin}% benchmark.`,
                    `Deploy targeted retention workflows to protect customer lifetime value.`
                ]
        };

        return { kpis, report };
    }

    // DOM Elements Cache
    const el = {
        workspace: document.getElementById('analyticsWorkspace'),
        backBtn: document.getElementById('analyticsBackToStudio'),
        closeBtn: document.getElementById('analyticsWorkspaceClose'),
        status: document.getElementById('analyticsStatus'),
        generateBtn: document.getElementById('analyticsGenerateBtn'),

        // Settings
        currencySelect: document.getElementById('analyticsCurrency'),
        timeframeSelect: document.getElementById('analyticsTimeframe'),
        feeSelect: document.getElementById('analyticsFeeSelect'),
        printSummaryBtn: document.getElementById('analyticsPrintSummaryBtn'),

        // Tab Navigation & Panes
        tabBtns: document.querySelectorAll('.analytics-tab-btn'),
        paneUpload: document.getElementById('analyticsPaneUpload'),
        paneUrl: document.getElementById('analyticsPaneUrl'),
        paneManual: document.getElementById('analyticsPaneManual'),
        paneDemo: document.getElementById('analyticsPaneDemo'),

        // Upload Pane
        dropzone: document.getElementById('analyticsDropzone'),
        fileInput: document.getElementById('analyticsFileInput'),
        browseBtn: document.getElementById('analyticsBrowseBtn'),
        downloadSampleBtn: document.getElementById('analyticsDownloadSampleBtn'),
        loadDemoBtn: document.getElementById('analyticsLoadDemoBtn'),
        datasetBanner: document.getElementById('analyticsDatasetBanner'),
        datasetName: document.getElementById('analyticsDatasetName'),
        datasetStats: document.getElementById('analyticsDatasetStats'),
        detectedChips: document.getElementById('analyticsDetectedChips'),
        clearDataBtn: document.getElementById('analyticsClearDataBtn'),

        // URL & Website Intelligence Audit Pane
        urlInput: document.getElementById('analyticsUrlInput'),
        fetchUrlBtn: document.getElementById('analyticsFetchUrlBtn'),
        urlPreviewCard: document.getElementById('analyticsUrlPreviewCard'),
        previewType: document.getElementById('analyticsPreviewType'),
        previewRating: document.getElementById('analyticsPreviewRating'),
        previewTitle: document.getElementById('analyticsPreviewTitle'),
        previewDesc: document.getElementById('analyticsPreviewDesc'),
        previewScore: document.getElementById('analyticsPreviewScore'),
        stackBadges: document.getElementById('analyticsStackBadges'),
        pixelBadges: document.getElementById('analyticsPixelBadges'),
        paymentBadges: document.getElementById('analyticsPaymentBadges'),
        previewStats: document.getElementById('analyticsPreviewStats'),
        viewCatalogBtn: document.getElementById('analyticsViewCatalogBtn'),
        catalogNote: document.getElementById('analyticsCatalogNote'),

        // Manual Pane
        inputRevenue: document.getElementById('analyticsInputRevenue'),
        inputExpenses: document.getElementById('analyticsInputExpenses'),
        inputAdSpend: document.getElementById('analyticsInputAdSpend'),
        inputCustomers: document.getElementById('analyticsInputCustomers'),
        inputNewCustomers: document.getElementById('analyticsInputNewCustomers'),
        inputChurned: document.getElementById('analyticsInputChurned'),
        inputAov: document.getElementById('analyticsInputAov'),
        resetManualBtn: document.getElementById('analyticsResetManualBtn'),

        // Demo Pane
        presetSelect: document.getElementById('analyticsPresetSelect'),
        applyDemoBtn: document.getElementById('analyticsApplyDemoBtn'),

        // KPI Cards
        metricMrr: document.getElementById('analyticsMetricMrr'),
        metricArr: document.getElementById('analyticsMetricArr'),
        metricRevenue: document.getElementById('analyticsMetricRevenue'),
        metricMargin: document.getElementById('analyticsMetricMargin'),
        metricCac: document.getElementById('analyticsMetricCac'),
        metricLtv: document.getElementById('analyticsMetricLtv'),
        metricLtvCac: document.getElementById('analyticsMetricLtvCac'),
        metricChurn: document.getElementById('analyticsMetricChurn'),

        trendMrr: document.getElementById('analyticsTrendMrr'),
        trendArr: document.getElementById('analyticsTrendArr'),
        subRevenue: document.getElementById('analyticsSubRevenue'),
        trendMargin: document.getElementById('analyticsTrendMargin'),
        subCac: document.getElementById('analyticsSubCac'),
        subLtv: document.getElementById('analyticsSubLtv'),
        trendLtvCac: document.getElementById('analyticsTrendLtvCac'),
        trendChurn: document.getElementById('analyticsTrendChurn'),

        // Charts
        chartRevenue: document.getElementById('analyticsChartRevenue'),
        chartFunnel: document.getElementById('analyticsChartFunnel'),
        chartBadge: document.getElementById('analyticsChartBadge'),

        // Table
        tableCard: document.getElementById('analyticsTableCard'),
        tableNotice: document.getElementById('analyticsTableNotice'),
        noticeText: document.getElementById('analyticsNoticeText'),
        tableSearch: document.getElementById('analyticsTableSearch'),
        tableGroupBy: document.getElementById('analyticsTableGroupBy'),
        exportTableCsvBtn: document.getElementById('analyticsExportTableCsvBtn'),
        tableBody: document.getElementById('analyticsTableBody'),
        tableRowCount: document.getElementById('analyticsTableRowCount'),
        tablePrevBtn: document.getElementById('analyticsTablePrevBtn'),
        tablePageNum: document.getElementById('analyticsTablePageNum'),
        tableNextBtn: document.getElementById('analyticsTableNextBtn'),
        tableSortHeaders: document.querySelectorAll('#analyticsDataTable th.sortable'),

        // Report Card
        reportCard: document.getElementById('analyticsReportCard'),
        healthScore: document.getElementById('analyticsHealthScore'),
        execSummary: document.getElementById('analyticsExecSummary'),
        strengthsList: document.getElementById('analyticsStrengthsList'),
        risksList: document.getElementById('analyticsRisksList'),
        forecastConservative: document.getElementById('analyticsForecastConservative'),
        forecastExpected: document.getElementById('analyticsForecastExpected'),
        forecastAggressive: document.getElementById('analyticsForecastAggressive'),
        strategicActions: document.getElementById('analyticsStrategicActions'),
        copyReportBtn: document.getElementById('analyticsCopyReportBtn'),
        exportCsvBtn: document.getElementById('analyticsExportCsvBtn'),
        exportJsonBtn: document.getElementById('analyticsExportJsonBtn')
    };

    function setFormulaNote(anchorEl, id, text) {
        if (!anchorEl || !anchorEl.parentElement) return;
        let noteEl = document.getElementById(id);
        if (!noteEl) {
            noteEl = document.createElement('small');
            noteEl.id = id;
            noteEl.className = 'kpi-formula-note';
            noteEl.style.cssText = 'display:block; margin-top:4px; font-size:0.72rem; color:#94a3b8; line-height:1.35;';
            anchorEl.parentElement.appendChild(noteEl);
        }
        noteEl.textContent = text ? `Formula: ${text}` : '';
        noteEl.hidden = !text;
    }

    function isSampleData() {
        return currentSource() === 'demo';
    }

    function syncDemoBanner() {
        const demoBanner = document.getElementById('analyticsDemoBanner');
        if (!demoBanner) return;
        const show = isSampleData();
        demoBanner.hidden = !show;
        demoBanner.style.display = show ? '' : 'none';
        if (show) {
            // Banner text must match the preset actually loaded (M7).
            const preset = PRESETS[state.activePreset] || PRESETS.saas_50k;
            const b = preset.baseMetrics;
            const ltvCac = b.cac ? Math.round((b.ltv / b.cac) * 10) / 10 : '—';
            demoBanner.textContent = `Sample data preview: ${preset.name} — ${formatCurrency(b.mrr, state.activeCurrency)} MRR · ${ltvCac}x LTV/CAC. This is demo data, not your business. Upload your data or use Manual Metrics for real KPIs.`
                // r160: sample amounts are USD-based; a non-USD label does
                // not convert them — say so in the banner itself.
                + (state.activeCurrency !== 'USD'
                    ? ` ${analyticsT('Warning: sample amounts are USD sample values shown with the {currency} label — they have not been converted.', { currency: state.activeCurrency })}`
                    : '');
        }
    }

    // Table notice is only for scraped catalog rows or labelled sample rows.
    // In every other mode it is hidden and its text cleared, so a stale
    // "catalog products from the store URL" note can never linger.
    function syncTableNotice(source) {
        if (!el.tableNotice) return;
        let text = '';
        if (source === 'scraped_products') {
            text = (el.noticeText?.textContent || '').trim()
                || `Displaying ${state.scrapedProducts.length} catalog products extracted from the analyzed store URL.`;
            if (/^Displaying catalog products and pricing signals/i.test(text)) {
                text = `Displaying ${state.scrapedProducts.length} catalog products extracted from the analyzed store URL. Pricing and discounts reflect public storefront metadata.`;
            }
        } else if (source === 'sample') {
            text = 'Sample data: simulated monthly rows from the demo preset — not your recorded history.';
        } else if (source === 'website-audit') {
            text = 'Actual sales and financial data are unavailable from this public website audit.';
        } else if (source === 'empty') {
            text = 'No data loaded yet — upload records or enter manual metrics.';
        }
        if (el.noticeText) el.noticeText.textContent = text;
        el.tableNotice.hidden = !text;
        el.tableNotice.style.display = text ? '' : 'none';
    }

    // Render KPI Cards
    function renderKpiCards(kpis) {
        syncDemoBanner();
        state.kpis = kpis;
        // Guest/local disclosure if the page provides the element
        // (index.html integration: #analyticsGuestTries).
        const guestEl = document.getElementById('analyticsGuestTries');
        if (guestEl) {
            guestEl.textContent = `Data source: ${sourceLabelFor(kpis.source || currentSource())} · Local calculation: 0 credits`;
        }
        const curr = state.activeCurrency;
        const f = kpis.formulas || {};

        // 1. MRR
        if (el.metricMrr) el.metricMrr.textContent = formatCurrency(kpis.mrr, curr);
        if (el.trendMrr) {
            if (kpis.mom_growth === null || kpis.mom_growth === undefined) {
                el.trendMrr.innerHTML = '— MoM (no prior-month input)';
                el.trendMrr.className = 'kpi-trend';
            } else {
                const g = kpis.mom_growth || 0;
                const sign = g >= 0 ? '+' : '';
                const momLabel = kpis.mom_growth_is_proxy ? ' MoM (estimated proxy)' : (kpis.mom_growth_is_sample ? ' MoM (sample)' : ' MoM');
                el.trendMrr.innerHTML = `<i class="fas fa-${g >= 0 ? 'arrow-up' : 'arrow-down'}"></i> ${sign}${g}%${momLabel}`;
                el.trendMrr.className = `kpi-trend ${g >= 0 ? 'positive' : 'negative'}`;
            }
        }
        setFormulaNote(el.metricMrr, 'analyticsFormulaMrr', f.mrr);

        // 2. ARR
        if (el.metricArr) el.metricArr.textContent = formatCurrency(kpis.arr, curr);
        if (el.trendArr) {
            if (kpis.net_profit === null || kpis.net_profit === undefined) {
                el.trendArr.innerHTML = '— Unknown (no actual financial data)';
                el.trendArr.className = 'kpi-trend';
            } else {
                const isProfitable = kpis.net_profit > 0;
                el.trendArr.innerHTML = `<i class="fas fa-${isProfitable ? 'check' : 'triangle-exclamation'}"></i> ${isProfitable ? 'Profitable run-rate' : 'Run-rate at a loss'}`;
                el.trendArr.className = `kpi-trend ${isProfitable ? 'positive' : 'negative'}`;
            }
        }
        setFormulaNote(el.metricArr, 'analyticsFormulaArr', f.arr);

        // 3. Trailing Revenue
        if (el.metricRevenue) el.metricRevenue.textContent = formatCurrency(kpis.revenue, curr);
        if (el.subRevenue) el.subRevenue.textContent = kpis.timeframe || 'Active Period';
        setFormulaNote(el.metricRevenue, 'analyticsFormulaRevenue', f.revenue);

        // 4. Net Margin
        const marginKnown = kpis.net_margin !== null && kpis.net_margin !== undefined;
        const margin = marginKnown ? Number(kpis.net_margin) : 0;
        if (el.metricMargin) el.metricMargin.textContent = marginKnown ? `${margin}%` : '—';
        if (el.trendMargin && !marginKnown) {
            el.trendMargin.innerHTML = '— Unknown (no actual financial data)';
            el.trendMargin.className = 'kpi-trend';
        } else if (el.trendMargin) {
            if (margin >= 20) {
                el.trendMargin.innerHTML = `<i class="fas fa-shield"></i> Healthy (≥20%)`;
                el.trendMargin.className = 'kpi-trend positive';
            } else if (margin >= 5) {
                el.trendMargin.innerHTML = `<i class="fas fa-triangle-exclamation"></i> Tight (5-19%)`;
                el.trendMargin.className = 'kpi-trend warning';
            } else if (margin >= 0) {
                el.trendMargin.innerHTML = `<i class="fas fa-circle-info"></i> Break-even / Low (0-4%)`;
                el.trendMargin.className = 'kpi-trend warning';
            } else {
                el.trendMargin.innerHTML = `<i class="fas fa-circle-exclamation"></i> Loss (<0%)`;
                el.trendMargin.className = 'kpi-trend negative';
            }
        }
        setFormulaNote(el.metricMargin, 'analyticsFormulaMargin', f.net_margin);

        // 5. CAC
        if (el.metricCac) {
            el.metricCac.textContent = (typeof kpis.cac === 'number' && kpis.cac > 0) ? formatCurrency(kpis.cac, curr) : 'Not provided';
        }
        setFormulaNote(el.metricCac, 'analyticsFormulaCac', f.cac);

        // 6. LTV
        if (el.metricLtv) {
            el.metricLtv.textContent = typeof kpis.ltv === 'number' ? formatCurrency(kpis.ltv, curr) : '—';
        }
        setFormulaNote(el.metricLtv, 'analyticsFormulaLtv', f.ltv);

        // 7. LTV : CAC Ratio
        if (el.metricLtvCac) {
            el.metricLtvCac.textContent = typeof kpis.ltv_cac_ratio === 'number' ? `${kpis.ltv_cac_ratio}x` : '—';
        }
        if (el.trendLtvCac) {
            const ratio = typeof kpis.ltv_cac_ratio === 'number' ? kpis.ltv_cac_ratio : null;
            if (ratio === null) {
                el.trendLtvCac.innerHTML = `<i class="fas fa-info-circle"></i> Requires CAC &amp; LTV`;
                el.trendLtvCac.className = 'kpi-trend neutral';
            } else if (ratio >= 3.0) {
                el.trendLtvCac.innerHTML = `<i class="fas fa-trophy"></i> Strong (≥3x)`;
                el.trendLtvCac.className = 'kpi-trend positive';
            } else if (ratio >= 1.5) {
                el.trendLtvCac.innerHTML = `<i class="fas fa-check"></i> Healthy (1.5-3x)`;
                el.trendLtvCac.className = 'kpi-trend warning';
            } else {
                el.trendLtvCac.innerHTML = `<i class="fas fa-triangle-exclamation"></i> Critical (<1.5x)`;
                el.trendLtvCac.className = 'kpi-trend negative';
            }
        }
        setFormulaNote(el.metricLtvCac, 'analyticsFormulaLtvCac', f.ltv_cac_ratio);

        // 8. Churn Rate
        if (el.metricChurn) {
            el.metricChurn.textContent = typeof kpis.churn_rate === 'number' ? `${kpis.churn_rate}%` : '—';
        }
        if (el.trendChurn) {
            const churn = typeof kpis.churn_rate === 'number' ? kpis.churn_rate : null;
            if (churn === null) {
                el.trendChurn.innerHTML = `<i class="fas fa-circle-info"></i> Not provided`;
                el.trendChurn.className = 'kpi-trend neutral';
            } else if (churn <= 3.0) {
                el.trendChurn.innerHTML = `<i class="fas fa-circle-check"></i> Low Risk (≤3%)`;
                el.trendChurn.className = 'kpi-trend positive';
            } else if (churn <= 7.0) {
                el.trendChurn.innerHTML = `<i class="fas fa-triangle-exclamation"></i> Moderate (3-7%)`;
                el.trendChurn.className = 'kpi-trend warning';
            } else {
                el.trendChurn.innerHTML = `<i class="fas fa-circle-exclamation"></i> High Risk (>7%)`;
                el.trendChurn.className = 'kpi-trend negative';
            }
        }
        setFormulaNote(el.metricChurn, 'analyticsFormulaChurn', f.churn_rate);
    }

    // Render Real SVG Trajectory Chart
    function renderSvgCharts(kpis) {
        if (!el.chartRevenue) return;

        const curr = state.activeCurrency;
        let points = [];
        const source = kpis.source || currentSource();

        // Unknown/empty: no chart of invented numbers.
        if (source === 'website-audit' || source === 'empty') {
            el.chartRevenue.innerHTML = `<div class="analytics-simulated-note" role="note" style="font-size:0.85rem; padding:12px;">${source === 'website-audit'
                ? 'Actual sales and financial data are unavailable from this public website audit.'
                : 'No data loaded yet — upload records or enter manual metrics to see a chart.'}</div>`;
            renderChannelBreakdown(kpis);
            return;
        }

        // Real time series only in imported mode (B6: manual/demo must not
        // show a stale uploaded dataset), aggregated by day, timeframe-filtered.
        if (source === 'imported' && state.cleanedRecords && state.cleanedRecords.length >= 1) {
            const win = filterRecordsByTimeframe(state.cleanedRecords, state.detectedColumns, state.activeTimeframe);
            const daily = groupRecords(win.records, state.detectedColumns, state.detectedColumns.date ? 'daily' : 'raw', state.activeFeeRate);
            const step = Math.max(1, Math.ceil(daily.length / 12));
            points = daily.filter((_, i) => i % step === 0 || i === daily.length - 1).map(g => ({
                revenue: g.revenue, expenses: g.expenses, profit: g.profit, label: String(g.period).slice(0, 10)
            }));
        }

        // Fallback synthetic trajectory based on active KPIs. This is
        // simulated, not recorded history, and is labelled as such below.
        const isManualMode = state.activeTab === 'manual';
        if (!points.length && isManualMode) {
            // Manual input is one period only: show that single point, never
            // a fabricated rising history for a possibly loss-making input.
            points = [{
                revenue: Number(kpis.revenue) || 0,
                expenses: (Number(kpis.expenses) || 0) + (Number(kpis.growth_spend) || 0) + (Number(kpis.fee_deduction) || 0),
                profit: Number(kpis.net_profit) || 0,
                label: 'Current (input)'
            }];
        }
        const isSimulatedHistory = !points.length;
        if (isSimulatedHistory) {
            const baseRev = Number(kpis.revenue) || 120000;
            const baseExp = (Number(kpis.expenses) || 0) + (Number(kpis.growth_spend) || 0) + (Number(kpis.fee_deduction) || 0); // incl. growth+fees; missing expenses stay 0, never invented
            const intervals = ['Est. -5 mo', 'Est. -4 mo', 'Est. -3 mo', 'Est. -2 mo', 'Est. -1 mo', 'Current (input)'];
            const mults = [0.72, 0.78, 0.84, 0.91, 0.96, 1.0];
            points = intervals.map((lbl, idx) => {
                const rev = Math.round(baseRev * mults[idx]);
                const exp = Math.round(baseExp * (0.85 + (idx * 0.03)));
                return {
                    revenue: rev,
                    expenses: exp,
                    profit: rev - exp,
                    label: lbl
                };
            });
        }

        const maxVal = Math.max(...points.map(p => Math.max(p.revenue, p.expenses, p.profit, 100))) * 1.18;
        const minVal = Math.min(0, ...points.map(p => Math.min(p.revenue, p.expenses, p.profit)));
        const valRange = maxVal - minVal || 1;

        const w = 540, h = 200, padLeft = 45, padRight = 30, padTop = 20, padBottom = 30;
        const chartW = w - padLeft - padRight;
        const chartH = h - padTop - padBottom;

        const getCoord = (val, idx) => {
            const x = points.length > 1 ? padLeft + (idx * (chartW / (points.length - 1))) : padLeft + (chartW / 2);
            const y = padTop + chartH - (((val - minVal) / valRange) * chartH);
            return { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 };
        };

        const revCoords = points.map((p, i) => getCoord(p.revenue, i));
        const expCoords = points.map((p, i) => getCoord(p.expenses, i));
        const profitCoords = points.map((p, i) => getCoord(p.profit, i));

        const revAreaPath = `M ${revCoords[0].x},${padTop + chartH} L ${revCoords.map(c => `${c.x},${c.y}`).join(' L ')} L ${revCoords[revCoords.length - 1].x},${padTop + chartH} Z`;

        el.chartRevenue.innerHTML = `
            ${isSimulatedHistory ? '<div class="analytics-simulated-note" role="note" style="font-size:0.78rem; color:#fbbf24; margin-bottom:6px;">Sample data: simulated history from the demo preset — not recorded past data</div>' : ''}
            <div class="analytics-chart-legend">
                <span class="legend-item"><span class="legend-color-dot" style="background:#22d3ee;"></span> Gross Revenue</span>
                <span class="legend-item"><span class="legend-color-dot" style="background:#a78bfa;"></span> Expenses</span>
                <span class="legend-item"><span class="legend-color-dot" style="background:#34d399;"></span> Net Profit</span>
            </div>
            <svg viewBox="0 0 ${w} ${h}" class="analytics-svg-chart" preserveAspectRatio="none">
                <defs>
                    <linearGradient id="revAreaGrad" x1="0%" y1="0%" x2="0%" y2="100%">
                        <stop offset="0%" stop-color="#22d3ee" stop-opacity="0.35" />
                        <stop offset="100%" stop-color="#22d3ee" stop-opacity="0.0" />
                    </linearGradient>
                </defs>

                <!-- Grid Horizontal Lines -->
                <line x1="${padLeft}" y1="${padTop}" x2="${w - padRight}" y2="${padTop}" stroke="rgba(255,255,255,0.06)" stroke-dasharray="3,3" />
                <line x1="${padLeft}" y1="${padTop + (chartH / 2)}" x2="${w - padRight}" y2="${padTop + (chartH / 2)}" stroke="rgba(255,255,255,0.06)" stroke-dasharray="3,3" />
                <line x1="${padLeft}" y1="${padTop + chartH}" x2="${w - padRight}" y2="${padTop + chartH}" stroke="rgba(255,255,255,0.12)" />

                <!-- Area Fill -->
                <path d="${revAreaPath}" fill="url(#revAreaGrad)" />

                <!-- Polylines -->
                <polyline fill="none" stroke="#22d3ee" stroke-width="2.5" stroke-linecap="round" points="${revCoords.map(c => `${c.x},${c.y}`).join(' ')}" />
                <polyline fill="none" stroke="#a78bfa" stroke-width="2" stroke-linecap="round" stroke-dasharray="4,3" points="${expCoords.map(c => `${c.x},${c.y}`).join(' ')}" />
                <polyline fill="none" stroke="#34d399" stroke-width="2.5" stroke-linecap="round" points="${profitCoords.map(c => `${c.x},${c.y}`).join(' ')}" />

                <!-- Data Points & Labels -->
                ${points.map((p, i) => {
                    const rc = revCoords[i];
                    const ec = expCoords[i];
                    const pc = profitCoords[i];
                    const titleText = `${p.label} | Rev: ${formatCurrency(p.revenue, curr)} | Exp: ${formatCurrency(p.expenses, curr)} | Profit: ${formatCurrency(p.profit, curr)}`;
                    return `
                        <circle cx="${rc.x}" cy="${rc.y}" r="3.5" fill="#22d3ee" stroke="#0f172a" stroke-width="1.5"><title>${escapeHtml(titleText)}</title></circle>
                        <circle cx="${pc.x}" cy="${pc.y}" r="3.5" fill="#34d399" stroke="#0f172a" stroke-width="1.5"><title>${escapeHtml(titleText)}</title></circle>
                        <text x="${rc.x}" y="${h - 10}" fill="#94a3b8" font-size="10" text-anchor="middle">${escapeHtml(p.label)}</text>
                    `;
                }).join('')}
            </svg>
        `;

        renderChannelBreakdown(kpis);
    }

    function renderChannelBreakdown(kpis) {
        if (!el.chartFunnel) return;

        const curr = state.activeCurrency;
        let channels = [];
        const source = kpis.source || currentSource();
        if (source === 'website-audit' || source === 'empty') {
            el.chartFunnel.innerHTML = `<div style="font-size:0.85rem; padding:12px;">${source === 'website-audit'
                ? 'Channel revenue is unknown — a public website audit has no actual sales data.'
                : 'No channel data loaded yet.'}</div>`;
            return;
        }

        // Dataset channels only in imported mode, timeframe-filtered (B6).
        if (source === 'imported' && state.cleanedRecords && state.cleanedRecords.length > 0 && state.detectedColumns.channel) {
            const channelMap = {};
            const col = state.detectedColumns.channel;
            const revCol = state.detectedColumns.revenue;
            const ordCol = state.detectedColumns.orders;

            filterRecordsByTimeframe(state.cleanedRecords, state.detectedColumns, state.activeTimeframe).records.forEach(r => {
                const name = String(r[col] || 'Other').trim();
                const rev = revCol ? parseNum(r[revCol]) : 0;
                const ord = ordCol ? parseNum(r[ordCol]) : 1;
                if (!channelMap[name]) channelMap[name] = { revenue: 0, orders: 0 };
                channelMap[name].revenue += rev;
                channelMap[name].orders += ord;
            });

            const totalR = Object.values(channelMap).reduce((acc, c) => acc + c.revenue, 0) || 1;
            channels = Object.entries(channelMap).map(([name, data]) => ({
                name,
                revenue: data.revenue,
                orders: data.orders,
                share: Math.round((data.revenue / totalR) * 100)
            })).sort((a, b) => b.revenue - a.revenue).slice(0, 5);
        }

        // Fallback by source: manual/imported show their own total, only
        // demo shows preset channels.
        if (!channels.length) {
            if (source === 'manual' || source === 'imported') {
                const rev = Math.max(0, Number(kpis.revenue) || 0);
                channels = [
                    {
                        name: source === 'manual' ? 'Manual Calculator Revenue' : 'Imported Revenue (no channel column)',
                        revenue: rev,
                        share: rev > 0 ? 100 : 0,
                        orders: Number(kpis.total_orders) || Number(kpis.customers) || 0
                    }
                ];
            } else {
                const preset = PRESETS[state.activePreset] || PRESETS.saas_50k;
                channels = preset.channels || [
                    { name: "Direct / Organic", revenue: Math.round(kpis.revenue * 0.42), share: 42, orders: 180 },
                    { name: "Paid Acquisition", revenue: Math.round(kpis.revenue * 0.35), share: 35, orders: 145 },
                    { name: "Referrals & Partners", revenue: Math.round(kpis.revenue * 0.23), share: 23, orders: 90 }
                ];
            }
        }

        const colors = ['#22d3ee', '#818cf8', '#c084fc', '#34d399', '#f59e0b'];

        el.chartFunnel.innerHTML = `
            <div class="analytics-channel-list">
                ${channels.map((ch, idx) => `
                    <div class="channel-item-row">
                        <div class="channel-meta">
                            <span class="channel-name">
                                <span class="channel-dot" style="background:${colors[idx % colors.length]};"></span>
                                ${escapeHtml(ch.name)}
                            </span>
                            <span class="channel-revenue">${formatCurrency(ch.revenue, curr)} <small>(${ch.share}%)</small></span>
                        </div>
                        <div class="channel-bar-track">
                            <div class="channel-bar-fill" style="width: ${Math.max(5, Math.min(100, ch.share))}%; background: ${colors[idx % colors.length]};"></div>
                        </div>
                    </div>
                `).join('')}
            </div>
        `;
    }

    // Render Full Interactive Data Table (handles both Time-Series Rows and Scraped Product Catalogs)
    function renderDataTable() {
        if (!el.tableBody) return;

        const curr = state.activeCurrency;
        let rows = [];
        let tableSource = 'sample';

        // 1. Manual mode wins over any previous scrape/upload.
        if (state.activeTab === 'manual' && state.kpis) {
            tableSource = 'manual';
            rows = [{
                period: `Manual (${state.kpis.timeframe || 'Period'})`,
                orders: Number(state.kpis.customers || 0),
                revenue: Number(state.kpis.revenue || 0),
                expenses: Number(state.kpis.expenses || 0) + Number(state.kpis.growth_spend || 0) + Number(state.kpis.fee_deduction || 0), // incl. growth+fees so Revenue - Expenses = Net
                profit: Number(state.kpis.net_profit || 0),
                margin: Number(state.kpis.net_margin || 0),
                growth: state.kpis.mom_growth ?? null,
                growthIsProxy: Boolean(state.kpis.mom_growth_is_proxy)
            }];
        }
        // 2. Scraped Products Mode
        else if (state.activeTableMode === 'scraped_products' && state.scrapedProducts && state.scrapedProducts.length > 0) {
            tableSource = 'scraped_products';
            rows = state.scrapedProducts.map((p, idx) => {
                const price = typeof p.price === 'number' ? p.price : parseNum(p.price);
                const comparePrice = p.compareAtPrice ? (typeof p.compareAtPrice === 'number' ? p.compareAtPrice : parseNum(p.compareAtPrice)) : price;
                const discount = p.discountPct !== undefined ? p.discountPct : (comparePrice > price ? Math.round(((comparePrice - price) / comparePrice) * 100) : 0);
                const savings = comparePrice > price ? Math.round((comparePrice - price) * 100) / 100 : 0;
                return {
                    period: p.title || `Catalog Item #${idx + 1}`,
                    orders: p.category || 'Product Catalog',
                    revenue: price,
                    expenses: comparePrice,
                    profit: savings,
                    margin: discount,
                    growth: p.source || 'Store Metadata',
                    isProduct: true
                };
            });
        }
        // 2. Ingested Time-Series Records Mode
        else if (state.cleanedRecords && state.cleanedRecords.length > 0 && currentSource() === 'imported') {
            tableSource = 'records';
            const cols = state.detectedColumns;
            // B2/B3/B4: timeframe-filtered, real daily/weekly/monthly
            // grouping, expenses incl. ad spend + fees (same as KPI cards).
            const win = filterRecordsByTimeframe(state.cleanedRecords, cols, state.activeTimeframe);
            const groupBy = state.tableGroupBy === 'auto'
                ? (win.records.length > 40 ? 'monthly' : 'daily')
                : state.tableGroupBy;
            rows = groupRecords(win.records, cols, groupBy, state.activeFeeRate);
            if (false) {
            } else if (false && state.tableGroupBy === 'channel' && cols.channel) {
                const groupMap = {};
                [].forEach(r => {
                    const key = String(r[cols.channel] || 'General').trim();
                    if (!groupMap[key]) groupMap[key] = { period: key, orders: 0, revenue: 0, expenses: 0 };
                    groupMap[key].revenue += cols.revenue ? parseNum(r[cols.revenue]) : 0;
                    groupMap[key].expenses += cols.expenses ? parseNum(r[cols.expenses]) : 0;
                    groupMap[key].orders += cols.orders ? parseNum(r[cols.orders]) : 1;
                });
                rows = Object.values(groupMap).map(g => {
                    const profit = g.revenue - g.expenses;
                    const margin = g.revenue > 0 ? Math.round((profit / g.revenue) * 1000) / 10 : 0;
                    return {
                        period: g.period,
                        orders: g.orders,
                        revenue: g.revenue,
                        expenses: g.expenses,
                        profit,
                        margin,
                        growth: null
                    };
                });
            } else if (false && (state.tableGroupBy === 'monthly' || state.tableGroupBy === 'weekly')) {
                const groupMap = {};
                [].forEach((r, i) => {
                    let key = cols.date ? String(r[cols.date]).slice(0, 7) : `Month ${Math.floor(i / 30) + 1}`;
                    if (!key || key.length < 3) key = `Period ${Math.floor(i / 15) + 1}`;
                    if (!groupMap[key]) groupMap[key] = { period: key, orders: 0, revenue: 0, expenses: 0 };
                    groupMap[key].revenue += cols.revenue ? parseNum(r[cols.revenue]) : 0;
                    groupMap[key].expenses += cols.expenses ? parseNum(r[cols.expenses]) : 0;
                    groupMap[key].orders += cols.orders ? parseNum(r[cols.orders]) : 1;
                });
                rows = Object.values(groupMap).map((g, idx, arr) => {
                    const profit = g.revenue - g.expenses;
                    const margin = g.revenue > 0 ? Math.round((profit / g.revenue) * 1000) / 10 : 0;
                    const prevRev = idx > 0 ? arr[idx - 1].revenue : null;
                    const growth = (prevRev && prevRev > 0) ? Math.round(((g.revenue - prevRev) / prevRev) * 1000) / 10 : null;
                    return {
                        period: g.period,
                        orders: g.orders,
                        revenue: g.revenue,
                        expenses: g.expenses,
                        profit,
                        margin,
                        growth
                    };
                });
            } else if (false) {
                rows = [].map((r, i, arr) => {
                    const rev = cols.revenue ? parseNum(r[cols.revenue]) : 0;
                    const exp = cols.expenses ? parseNum(r[cols.expenses]) : 0;
                    const ord = cols.orders ? parseNum(r[cols.orders]) : 1;
                    const profit = rev - exp;
                    const margin = rev > 0 ? Math.round((profit / rev) * 1000) / 10 : 0;
                    const prevRev = i > 0 && cols.revenue ? parseNum(arr[i - 1][cols.revenue]) : null;
                    const growth = (prevRev && prevRev > 0) ? Math.round(((rev - prevRev) / prevRev) * 1000) / 10 : null;
                    const period = cols.date ? String(r[cols.date]).slice(0, 10) : (cols.channel ? String(r[cols.channel]) : `Item #${i + 1}`);
                    return {
                        period,
                        orders: ord,
                        revenue: rev,
                        expenses: exp,
                        profit,
                        margin,
                        growth
                    };
                });
            }
        } else if (state.activeTab === 'manual' && state.kpis) {
            tableSource = 'manual';
            rows = [{
                period: `Manual (${state.kpis.timeframe || 'Period'})`,
                orders: Number(state.kpis.customers || 0),
                revenue: Number(state.kpis.revenue || 0),
                expenses: Number(state.kpis.expenses || 0) + Number(state.kpis.growth_spend || 0) + Number(state.kpis.fee_deduction || 0), // incl. growth+fees so Revenue - Expenses = Net
                profit: Number(state.kpis.net_profit || 0),
                margin: Number(state.kpis.net_margin || 0),
                growth: state.kpis.mom_growth ?? null,
                growthIsProxy: Boolean(state.kpis.mom_growth_is_proxy)
            }];
        } else if (currentSource() !== 'demo') {
            // Website-audit / empty: no invented financial rows.
            tableSource = currentSource();
            rows = [];
        } else {
            // 3. Synthetic dataset rows from active preset (demo only)
            const preset = PRESETS[state.activePreset] || PRESETS.saas_50k;
            const b = preset.baseMetrics;
            const rev = b.mrr;
            const exp = Math.round(rev * b.expensesRatio) + (b.adSpend || 0); // incl. growth spend so Revenue - Expenses = Profit
            const months = ['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11'];
            rows = months.map((m, i) => {
                const factor = 0.82 + (i * 0.05);
                const r = Math.round(rev * factor);
                const e = Math.round(exp * (0.88 + (i * 0.03)));
                const p = r - e;
                const mgn = Math.round((p / r) * 1000) / 10;
                return {
                    period: m,
                    orders: Math.round(b.customers * (factor * 0.95)),
                    revenue: r,
                    expenses: e,
                    profit: p,
                    margin: mgn,
                    growth: i > 0 ? Math.round(((factor - (0.82 + ((i - 1) * 0.05))) / (0.82 + ((i - 1) * 0.05))) * 1000) / 10 : b.growth
                };
            });
        }

        syncTableNotice(tableSource);

        // Apply Search Filter
        const query = (state.tableSearchQuery || '').toLowerCase().trim();
        if (query) {
            rows = rows.filter(r =>
                String(r.period).toLowerCase().includes(query) ||
                String(r.orders).toLowerCase().includes(query) ||
                String(r.revenue).includes(query) ||
                (r.margin >= 20 && query.includes('healthy')) ||
                (r.margin < 0 && query.includes('loss'))
            );
        }

        // Apply Column Sorting
        const sortKey = state.tableSortCol || 'period';
        const sortDir = state.tableSortDir === 'asc' ? 1 : -1;
        rows.sort((a, b) => {
            const valA = a[sortKey] !== undefined ? a[sortKey] : '';
            const valB = b[sortKey] !== undefined ? b[sortKey] : '';
            if (typeof valA === 'number' && typeof valB === 'number') {
                return (valA - valB) * sortDir;
            }
            return String(valA).localeCompare(String(valB)) * sortDir;
        });

        state.tableProcessedRows = rows;

        // Apply Pagination
        const totalRows = rows.length;
        const totalPages = Math.max(1, Math.ceil(totalRows / state.tableRowsPerPage));
        if (state.tableCurrentPage > totalPages) state.tableCurrentPage = totalPages;
        const startIdx = (state.tableCurrentPage - 1) * state.tableRowsPerPage;
        const pageRows = rows.slice(startIdx, startIdx + state.tableRowsPerPage);

        // Update Pagination Controls
        if (el.tableRowCount) {
            const label = tableSource === 'scraped_products' ? 'store catalog products' : (tableSource === 'sample' ? 'sample entries' : 'entries');
            el.tableRowCount.textContent = totalRows > 0 ? `Showing ${startIdx + 1}–${Math.min(startIdx + pageRows.length, totalRows)} of ${totalRows} ${label}` : 'No matching records found';
        }
        if (el.tablePageNum) {
            el.tablePageNum.textContent = `Page ${state.tableCurrentPage} of ${totalPages}`;
        }
        if (el.tablePrevBtn) el.tablePrevBtn.disabled = state.tableCurrentPage <= 1;
        if (el.tableNextBtn) el.tableNextBtn.disabled = state.tableCurrentPage >= totalPages;

        // Render Table Body
        if (!pageRows.length) {
            el.tableBody.innerHTML = `
                <tr>
                    <td colspan="8" class="empty-table-cell">
                        <i class="fas fa-folder-open" style="font-size:24px; opacity:0.4; margin-bottom:8px; display:block;"></i>
                        No analytical rows found matching the active filters.
                    </td>
                </tr>
            `;
            return;
        }

        el.tableBody.innerHTML = pageRows.map(r => {
            if (r.isProduct) {
                // Scraped Product Row Display
                const hasDiscount = (r.margin || 0) > 0;
                return `
                    <tr>
                        <td><strong>${escapeHtml(r.period)}</strong></td>
                        <td><span class="chip-pill" style="background:rgba(255,255,255,0.06); font-size:11px;">${escapeHtml(r.orders)}</span></td>
                        <td><span class="mono-amount" style="color:#22d3ee; font-weight:700;">${formatCurrency(r.revenue, curr)}</span></td>
                        <td><span class="mono-amount text-muted">${r.expenses ? formatCurrency(r.expenses, curr) : '—'}</span></td>
                        <td><span class="mono-amount ${r.profit > 0 ? 'text-success' : 'text-muted'}">${r.profit > 0 ? `-${formatCurrency(r.profit, curr)}` : '—'}</span></td>
                        <td><span class="metric-pill ${hasDiscount ? 'pill-success' : 'pill-warning'}">${hasDiscount ? `${r.margin}% Off` : 'Full Price'}</span></td>
                        <td><span class="growth-delta" style="color:#94a3b8; font-size:11px;">${escapeHtml(r.growth)}</span></td>
                        <td>${hasDiscount ? '<span class="status-chip success"><i class="fas fa-tag"></i> Deal</span>' : '<span class="status-chip warning"><i class="fas fa-box"></i> Regular</span>'}</td>
                    </tr>
                `;
            }

            // Standard Financial Metrics Row
            let statusBadge = '<span class="status-chip success"><i class="fas fa-check"></i> Healthy</span>';
            if (r.margin < 0) {
                statusBadge = '<span class="status-chip danger"><i class="fas fa-xmark"></i> Deficit</span>';
            } else if (r.margin < 15) {
                statusBadge = '<span class="status-chip warning"><i class="fas fa-triangle-exclamation"></i> Tight</span>';
            }

            const growthSign = r.growth >= 0 ? '+' : '';
            const growthClass = r.growth >= 0 ? 'pos' : 'neg';
            const growthText = (r.growth === null || r.growth === undefined) ? '—' : `${growthSign}${r.growth}%${r.growthIsProxy ? ' (est. proxy)' : ''}`;

            return `
                <tr>
                    <td><strong>${escapeHtml(r.period)}</strong></td>
                    <td>${Number(r.orders || 0).toLocaleString()}</td>
                    <td><span class="mono-amount">${formatCurrency(r.revenue, curr)}</span></td>
                    <td><span class="mono-amount text-muted">${formatCurrency(r.expenses, curr)}</span></td>
                    <td><span class="mono-amount ${r.profit >= 0 ? 'text-success' : 'text-danger'}">${formatCurrency(r.profit, curr)}</span></td>
                    <td><span class="metric-pill ${r.margin >= 20 ? 'pill-success' : (r.margin >= 5 ? 'pill-warning' : 'pill-danger')}">${r.margin}%</span></td>
                    <td><span class="growth-delta ${growthClass}">${growthText}</span></td>
                    <td>${statusBadge}</td>
                </tr>
            `;
        }).join('');
    }

    // Render Executive Forecast Report Card
    function renderReport(report) {
        state.report = report;
        if (!el.reportCard) return;
        el.reportCard.hidden = false;

        const curr = state.activeCurrency;

        if (el.execSummary) el.execSummary.textContent = report.executive_summary || 'Performance analysis complete.';
        if (el.healthScore) {
            el.healthScore.textContent = (report.health_score === null || report.health_score === undefined)
                ? '—' : `${report.health_score}/100`;
            setFormulaNote(el.healthScore, 'analyticsFormulaHealth', state.kpis?.formulas?.health_score || `Derived from net margin (${state.kpis?.net_margin ?? 0}%) & LTV/CAC (${state.kpis?.ltv_cac_ratio ?? '—'})`);
        }

        const strengthsHeading = document.getElementById('analyticsStrengthsHeading');
        if (strengthsHeading) {
            const isDeficit = Boolean(state.kpis && (Number(state.kpis.net_profit) < 0 || Number(state.kpis.net_margin) < 0));
            strengthsHeading.innerHTML = `<i class="fas fa-arrow-trend-up"></i> ${isDeficit ? 'Key Observations' : 'Key Positives'}`;
        }

        if (el.strengthsList && Array.isArray(report.top_strengths)) {
            el.strengthsList.innerHTML = report.top_strengths.length ? report.top_strengths.map(s => `
                <li><i class="fas fa-check-circle" style="color:#4ade80; margin-right:8px;"></i> <span>${escapeHtml(s)}</span></li>
            `).join('') : '<li><span>Not available without actual financial data.</span></li>';
        }

        if (el.risksList && Array.isArray(report.top_risks)) {
            el.risksList.innerHTML = report.top_risks.map(r => `
                <li><i class="fas fa-triangle-exclamation" style="color:#fbbf24; margin-right:8px;"></i> <span>${escapeHtml(r)}</span></li>
            `).join('');
        }

        if (report.forecast) {
            const forecastHeading = document.querySelector('.forecast-scenarios-box h4');
            if (forecastHeading && report.forecast.time_horizon) {
                forecastHeading.innerHTML = `<i class="fas fa-calculator"></i> ${escapeHtml(report.forecast.time_horizon)}`;
            }
            const f = state.kpis?.formulas || {};
            if (el.forecastConservative) {
                el.forecastConservative.textContent = formatCurrency(report.forecast.conservative, curr);
                const lbl = el.forecastConservative.parentElement?.querySelector('.scen-label');
                if (lbl) lbl.textContent = 'Conservative';
                setFormulaNote(el.forecastConservative, 'analyticsFormulaForecastCons', f.forecast_conservative || '');
            }
            if (el.forecastExpected) {
                el.forecastExpected.textContent = formatCurrency(report.forecast.expected, curr);
                const lbl = el.forecastExpected.parentElement?.querySelector('.scen-label');
                if (lbl) lbl.textContent = 'Expected';
                setFormulaNote(el.forecastExpected, 'analyticsFormulaForecastExp', f.forecast_expected || '');
            }
            if (el.forecastAggressive) {
                el.forecastAggressive.textContent = formatCurrency(report.forecast.aggressive, curr);
                const lbl = el.forecastAggressive.parentElement?.querySelector('.scen-label');
                if (lbl) lbl.textContent = 'Aggressive';
                setFormulaNote(el.forecastAggressive, 'analyticsFormulaForecastAgg', f.forecast_aggressive || '');
            }
        }

        if (el.strategicActions && Array.isArray(report.strategic_actions)) {
            el.strategicActions.innerHTML = report.strategic_actions.map((act, i) => `
                <div class="analytics-action-pill glass">
                    <strong class="action-priority">P${i + 1}</strong>
                    <span class="action-text">${escapeHtml(act)}</span>
                </div>
            `).join('');
        }
    }

    // Master View Update
    function updateAllViews() {
        const presetKey = el.presetSelect ? el.presetSelect.value : state.activePreset;
        const timeframe = el.timeframeSelect ? el.timeframeSelect.value : state.activeTimeframe;
        state.activePreset = presetKey;
        state.activeTimeframe = timeframe;

        // Manual/uploaded data replaces the sample preset and any scraped
        // catalog table, so neither demo banner nor catalog note lingers.
        if (state.activeTab === 'manual' || (state.cleanedRecords && state.cleanedRecords.length > 0)) {
            if (state.activeTableMode === 'scraped_products') state.activeTableMode = 'records';
            state.isDemoLoaded = false;
        }
        if (state.websiteAudit && !(state.cleanedRecords && state.cleanedRecords.length > 0) && state.activeTab !== 'manual') {
            state.isDemoLoaded = false;
        }
        if (state.activeTab === 'demo') state.isDemoLoaded = true;
        state.source = currentSource();
        syncDemoBanner();

        const calculated = calculateMetrics(presetKey, timeframe);
        renderKpiCards(calculated.kpis);
        renderSvgCharts(calculated.kpis);
        renderDataTable();
        renderReport(calculated.report);
    }

    // Handle File Ingestion
    function handleIngestFile(file) {
        if (!file) return;
        if (file.size === 0) {
            if (el.status) {
                el.status.textContent = `File "${file.name}" is empty (0 bytes). Please upload a dataset with headers and rows.`;
                el.status.className = 'analytics-status-msg danger';
            }
            window.showToast?.('Uploaded dataset is empty.');
            return;
        }
        const maxBytes = 15 * 1024 * 1024;
        if (file.size > maxBytes) {
            if (el.status) {
                el.status.textContent = 'File exceeds the 15 MB browser limit. Please upload a smaller export.';
                el.status.className = 'analytics-status-msg danger';
            }
            window.showToast?.('File too large (max 15 MB).');
            return;
        }
        const fileNameLower = (file.name || '').toLowerCase();
        if (fileNameLower.endsWith('.xlsx') || fileNameLower.endsWith('.xls')) {
            const msg = 'Binary Excel (.xlsx/.xls) files are not decoded directly. Please save as CSV, TSV, or JSON first.';
            if (el.status) {
                el.status.textContent = msg;
                el.status.className = 'analytics-status-msg danger';
            }
            window.showToast?.(msg);
            return;
        }

        if (el.status) {
            el.status.textContent = `Reading and parsing ${file.name}...`;
            el.status.className = 'analytics-status-msg loading';
        }

        const reader = new FileReader();
        reader.onload = (e) => {
            try {
                const text = e.target.result;
                let records = [];

                if (fileNameLower.endsWith('.json')) {
                    const parsed = JSON.parse(text);
                    if (Array.isArray(parsed)) {
                        records = parsed;
                    } else if (parsed && typeof parsed === 'object') {
                        const nested = parsed.records || parsed.data;
                        records = Array.isArray(nested) ? nested : (Object.keys(parsed).length ? [parsed] : []);
                    }
                } else {
                    records = parseDelimitedText(text);
                }

                // Validate record shape before mutating state (M19).
                records = records.filter(r => r && typeof r === 'object' && !Array.isArray(r) && Object.keys(r).length > 0);
                if (!records.length) {
                    throw new Error('The uploaded file does not contain valid data rows (expected objects with named columns).');
                }

                state.websiteAudit = null;
                state.scrapedProducts = [];
                state.rawRows = records;
                state.cleanedRecords = records;
                state.detectedColumns = detectColumns(records);
                state.activeDatasetName = file.name;
                state.isDemoLoaded = false;
                state.activeTableMode = 'records';

                if (el.tableNotice) { el.tableNotice.hidden = true; el.tableNotice.style.display = 'none'; if (el.noticeText) el.noticeText.textContent = ''; }

                // Show banner
                if (el.datasetBanner) el.datasetBanner.hidden = false;
                if (el.datasetName) el.datasetName.textContent = file.name;
                if (el.datasetStats) {
                    el.datasetStats.textContent = `${records.length} rows imported • ${Object.keys(records[0]).length} columns detected`;
                }

                // Render detected column chips
                if (el.detectedChips) {
                    const chips = [];
                    const c = state.detectedColumns;
                    if (c.date) chips.push(`<span class="chip-pill"><i class="fas fa-calendar"></i> ${escapeHtml(c.date)}</span>`);
                    if (c.revenue) chips.push(`<span class="chip-pill"><i class="fas fa-dollar-sign"></i> ${escapeHtml(c.revenue)}</span>`);
                    if (c.expenses) chips.push(`<span class="chip-pill"><i class="fas fa-receipt"></i> ${escapeHtml(c.expenses)}</span>`);
                    if (c.orders) chips.push(`<span class="chip-pill"><i class="fas fa-box"></i> ${escapeHtml(c.orders)}</span>`);
                    if (c.channel) chips.push(`<span class="chip-pill"><i class="fas fa-tag"></i> ${escapeHtml(c.channel)}</span>`);
                    el.detectedChips.innerHTML = chips.join('');
                }

                updateAllViews();

                if (el.status) {
                    el.status.textContent = `Successfully ingested ${records.length} records from ${file.name}. All dynamic KPIs computed!`;
                    el.status.className = 'analytics-status-msg success';
                }
                window.showToast?.(`Loaded ${records.length} records from ${file.name}!`);
            } catch (err) {
                console.error('File parsing error:', err);
                if (el.status) {
                    el.status.textContent = `Error reading file: ${err.message}`;
                    el.status.className = 'analytics-status-msg danger';
                }
                window.showToast?.(`File parsing error: ${err.message}`);
            }
        };

        reader.onerror = () => {
            if (el.status) {
                el.status.textContent = 'Could not read the uploaded file.';
                el.status.className = 'analytics-status-msg danger';
            }
        };

        reader.readAsText(file);
    }

    // Handle URL / Google Sheets Ingestion & Deep Website Audit
    async function handleFetchUrl() {
        if (state.isFetchingUrl) return;
        const url = el.urlInput ? el.urlInput.value.trim() : '';
        if (!url) {
            window.showToast?.('Please enter a website or Google Sheet URL.');
            return;
        }

        state.isFetchingUrl = true;
        if (el.status) {
            el.status.textContent = 'Connecting and extracting business signals from URL...';
            el.status.className = 'analytics-status-msg loading';
        }
        if (el.fetchUrlBtn) {
            el.fetchUrlBtn.disabled = true;
            el.fetchUrlBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Ingesting...';
        }

        const fetchController = new AbortController();
        const fetchTimeoutId = setTimeout(() => fetchController.abort(), 20000);
        try {
            const fetchSession = await getSession().catch(() => null);
            const res = await fetch('/api/analytics/fetch-url', {
                method: 'POST',
                signal: fetchController.signal,
                headers: {
                    'Content-Type': 'application/json',
                    ...(fetchSession?.access_token ? { 'Authorization': `Bearer ${fetchSession.access_token}` } : {})
                },
                body: JSON.stringify({ url })
            });

            const result = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(result.error || 'Failed to fetch data from URL.');
            }

            if (result.type === 'sheet' && result.csv) {
                // Ingest Google Sheet as CSV
                const records = parseDelimitedText(result.csv);
                if (!records.length) throw new Error('Google Sheet returned an empty CSV.');

                state.websiteAudit = null;
                state.scrapedProducts = [];
                state.rawRows = records;
                state.cleanedRecords = records;
                state.detectedColumns = detectColumns(records);
                state.activeDatasetName = 'Google Sheets Live';
                state.isDemoLoaded = false;
                state.activeTableMode = 'records';

                if (el.tableNotice) { el.tableNotice.hidden = true; el.tableNotice.style.display = 'none'; if (el.noticeText) el.noticeText.textContent = ''; }
                if (el.datasetBanner) el.datasetBanner.hidden = false;
                if (el.datasetName) el.datasetName.textContent = 'Google Sheets Live Ingestion';
                if (el.datasetStats) {
                    el.datasetStats.textContent = `${records.length} rows imported from Google Docs`;
                }

                updateAllViews();

                if (el.status) {
                    el.status.textContent = `Connected to Google Sheets: ${records.length} rows loaded!`;
                    el.status.className = 'analytics-status-msg success';
                }
                window.showToast?.('Google Sheet rows imported successfully!');
            } else if (result.type === 'website') {
                // Real Live Website Intelligence & Store Audit
                const d = result.data;
                state.cleanedRecords = [];
                state.rawRows = [];
                state.activeDatasetName = d.title || url;
                if (el.datasetBanner) el.datasetBanner.hidden = true;
                state.websiteAudit = d;
                state.scrapedProducts = d.products || [];

                if (el.urlPreviewCard) el.urlPreviewCard.hidden = false;
                if (el.previewTitle) el.previewTitle.textContent = d.title || url;
                if (el.previewDesc) el.previewDesc.textContent = d.description || 'Live store signals and technical stack extracted.';
                if (el.previewScore) {
                    const parsedScore = Number(d.readinessScore);
                    el.previewScore.textContent = Number.isFinite(parsedScore) ? `${parsedScore}/100` : '—';
                    setFormulaNote(
                        el.previewScore,
                        'analyticsFormulaReadiness',
                        `Signals detected: ${(d.techStack || []).length} stack, ${(d.pixels || []).length} tracking tags, ${(d.paymentSignals || []).length} payment, ${d.ctaCount || 0} CTAs, ${d.formsCount || 0} forms`
                    );
                }
                if (el.previewRating) {
                    el.previewRating.textContent = d.readinessRating || 'Strong';
                }

                // 1. Tech Stack Badges
                if (el.stackBadges) {
                    const stacks = d.techStack && d.techStack.length ? d.techStack : ['Custom Web Stack'];
                    el.stackBadges.innerHTML = stacks.map(st => `<span class="audit-chip active"><i class="fas fa-layer-group"></i> ${escapeHtml(st)}</span>`).join('');
                }

                // 2. Analytics & Tag Signals
                if (el.pixelBadges) {
                    if (d.pixels && d.pixels.length > 0) {
                        el.pixelBadges.innerHTML = d.pixels.map(pix => `<span class="audit-chip active"><i class="fas fa-check-circle" style="color:#34d399;"></i> ${escapeHtml(pix)}</span>`).join('');
                    } else {
                        el.pixelBadges.innerHTML = `<span class="audit-chip" style="opacity:0.75;"><i class="fas fa-eye-slash"></i> No public ad pixels detected</span>`;
                    }
                }

                // 3. Checkout & Trust Signals
                if (el.paymentBadges) {
                    const allSignals = [...(d.paymentSignals || []), ...(d.trustSignals || [])];
                    if (allSignals.length > 0) {
                        el.paymentBadges.innerHTML = allSignals.map(sig => `<span class="audit-chip trust"><i class="fas fa-shield-halved"></i> ${escapeHtml(sig)}</span>`).join('');
                    } else {
                        el.paymentBadges.innerHTML = `<span class="audit-chip trust"><i class="fas fa-lock"></i> Standard Web Security</span>`;
                    }
                }

                // 4. Key Metrics Grid
                if (el.previewStats) {
                    const pr = d.pricing || {};
                    el.previewStats.innerHTML = `
                        <div class="preview-stat-item">
                            <span class="label">Server Response Time:</span>
                            <strong>${Number.isFinite(Number(d.latencyMs)) ? `${d.latencyMs} ms` : '—'}</strong>
                        </div>
                        <div class="preview-stat-item">
                            <span class="label">HTML Page Payload:</span>
                            <strong>${Number.isFinite(Number(d.htmlSizeKb)) ? `${d.htmlSizeKb} KB` : '—'}</strong>
                        </div>
                        <div class="preview-stat-item">
                            <span class="label">Extracted Catalog Items:</span>
                            <strong>${(d.products?.length || pr.count || 0)} products</strong>
                        </div>
                        <div class="preview-stat-item">
                            <span class="label">Catalog Price Range:</span>
                            <strong>${pr.count ? `${formatCurrency(pr.min, d.currency)} – ${formatCurrency(pr.max, d.currency)}` : '— (no public prices found)'}</strong>
                        </div>
                        <div class="preview-stat-item">
                            <span class="label">Average Catalog Price:</span>
                            <strong>${pr.count ? formatCurrency(pr.average, d.currency) : '—'}</strong>
                        </div>
                        <div class="preview-stat-item">
                            <span class="label">Average Discount Rate:</span>
                            <strong style="color:#34d399;">${pr.discountRatePct || 0}% Off</strong>
                        </div>
                        <div class="preview-stat-item">
                            <span class="label">CTAs &amp; Funnel Buttons:</span>
                            <strong>${d.ctaCount || 0} CTAs detected</strong>
                        </div>
                        <div class="preview-stat-item">
                            <span class="label">Forms &amp; Inquiry Inputs:</span>
                            <strong>${d.formsCount || 0} forms detected</strong>
                        </div>
                    `;
                }

                // 5. Action Bar & Catalog Note
                if (el.catalogNote) {
                    const pCount = d.products?.length || 0;
                    if (pCount > 0) {
                        el.catalogNote.textContent = `${pCount} live products extracted with real prices & discount rates.`;
                    } else {
                        el.catalogNote.textContent = `Scanned ${d.pricingCount || 0} price points across page markup.`;
                    }
                }

                // Switch table to show scraped products if available
                if (d.products && d.products.length > 0) {
                    state.activeTableMode = 'scraped_products';
                    if (el.tableNotice) {
                        el.tableNotice.hidden = false;
                        el.tableNotice.style.display = '';
                        if (el.noticeText) {
                            el.noticeText.textContent = `Displaying ${d.products.length} catalog products extracted from ${url}. Pricing and discounts reflect public storefront metadata.`;
                        }
                    }
                }

                // B1/C1: never write invented store metrics into Manual
                // inputs. Catalog price signals stay in the audit preview,
                // labelled as public storefront metadata only.
                state.isDemoLoaded = false;
                updateAllViews();

                if (el.status) {
                    el.status.textContent = `Audit complete! Stack: ${(d.techStack || []).join(', ')} • ${(d.pixels || []).length} pixels • Response: ${d.latencyMs}ms • Readiness: ${d.readinessScore}/100. Actual sales and financial data are unavailable from this public website audit.`;
                    el.status.className = 'analytics-status-msg success';
                }
                window.showToast?.('Website & Store Intelligence Audit complete!');
            }
        } catch (err) {
            console.error('Fetch URL error:', err);
            if (el.status) {
                el.status.textContent = err.message;
                el.status.className = 'analytics-status-msg danger';
            }
            window.showToast?.(`Import error: ${err.message}`);
        } finally {
            clearTimeout(fetchTimeoutId);
            state.isFetchingUrl = false;
            if (el.fetchUrlBtn) {
                el.fetchUrlBtn.disabled = false;
                el.fetchUrlBtn.innerHTML = '<i class="fas fa-magnifying-glass-chart"></i> Fetch &amp; Ingest';
            }
        }
    }

    // Sync Manual Input Fields
    function readManualInputs() {
        state.manualMetrics.revenue = parseNum(el.inputRevenue?.value);
        state.manualMetrics.expenses = parseNum(el.inputExpenses?.value);
        state.manualMetrics.adSpend = parseNum(el.inputAdSpend?.value);
        state.manualMetrics.customers = parseNum(el.inputCustomers?.value);
        state.manualMetrics.newCustomers = parseNum(el.inputNewCustomers?.value);
        state.manualMetrics.churned = parseNum(el.inputChurned?.value);
        state.manualMetrics.aov = parseNum(el.inputAov?.value);
    }

    function syncManualInputs() {
        const m = state.manualMetrics;
        if (el.inputRevenue) el.inputRevenue.value = m.revenue;
        if (el.inputExpenses) el.inputExpenses.value = m.expenses;
        if (el.inputAdSpend) el.inputAdSpend.value = m.adSpend;
        if (el.inputCustomers) el.inputCustomers.value = m.customers;
        if (el.inputNewCustomers) el.inputNewCustomers.value = m.newCustomers;
        if (el.inputChurned) el.inputChurned.value = m.churned;
        if (el.inputAov) el.inputAov.value = m.aov;
    }

    // Download Sample Business Dataset CSV
    function downloadSampleCsv() {
        const headers = [
            'Date',
            'Channel',
            'Orders',
            'Gross_Revenue',
            'Expenses',
            'Marketing_Spend',
            'Refunds_Count'
        ];

        const channels = ['Shopify Direct', 'Meta Ads', 'Google Shopping', 'Direct Newsletter'];
        const rows = [];
        const today = new Date();

        for (let i = 30; i >= 0; i--) {
            const d = new Date(today);
            d.setDate(today.getDate() - i);
            const dateStr = d.toISOString().split('T')[0];

            channels.forEach((ch, idx) => {
                const baseRev = (idx === 0 ? 1400 : (idx === 1 ? 1100 : (idx === 2 ? 800 : 500))) + Math.round((Math.random() * 300) - 150);
                const baseExp = Math.round(baseRev * 0.42);
                const adCost = idx === 1 ? Math.round(baseRev * 0.28) : (idx === 2 ? Math.round(baseRev * 0.22) : 0);
                const orders = Math.round(baseRev / 65);
                const refunds = Math.random() < 0.25 ? 1 : 0;

                rows.push([
                    dateStr,
                    ch,
                    orders,
                    baseRev,
                    baseExp,
                    adCost,
                    refunds
                ].map(v => `"${v}"`).join(','));
            });
        }

        const csv = [headers.join(','), ...rows].join('\n');
        downloadFile(`Jevexa_Sample_Business_Data.csv`, '\uFEFF' + csv, 'text/csv;charset=utf-8;');
        window.showToast?.('Sample business CSV downloaded!');
    }

    // Get Auth Session
    async function getSession() {
        if (typeof window.supabaseClient === 'undefined' || !window.supabaseClient?.auth?.getSession) {
            return null;
        }
        try {
            const { data } = await window.supabaseClient.auth.getSession();
            return data?.session || null;
        } catch {
            return null;
        }
    }

    // Last plan tier the server actually reported (never guessed). Used
    // only to warn before Generate when a known cap would block it.
    let lastKnownAnalyticsTier = null;
    function knownAnalyticsTier(session) {
        return lastKnownAnalyticsTier
            || window.JEVEXA_USER_TIER || window.JEVEXA_CURRENT_PLAN
            || session?.user?.app_metadata?.tier || session?.user?.user_metadata?.tier || null;
    }

    // In-app confirmation modal (no native browser dialogs). Resolves true
    // only when the action button is chosen; Cancel, Escape, backdrop click
    // and logout/account-switch dismissal all resolve false, so a cancelled
    // Generate makes no request and charges no credits. Cancel is focused
    // first so an accidental Enter can never spend credits on sample data.
    let confirmModalState = null;
    function dismissConfirmModal() {
        if (!confirmModalState) return;
        const { overlay, resolve, previouslyFocused, onKeydown } = confirmModalState;
        confirmModalState = null;
        document.removeEventListener('keydown', onKeydown, true);
        overlay.remove();
        if (previouslyFocused && previouslyFocused.isConnected) {
            setTimeout(() => { try { previouslyFocused.focus(); } catch (_) {} }, 0);
        }
        resolve(false);
    }
    function askConfirm({ title, message, actionLabel, cancelLabel, danger = false }) {
        if (confirmModalState) return Promise.resolve(false);
        return new Promise(resolve => {
            const previouslyFocused = document.activeElement;
            const overlay = document.createElement('div');
            overlay.className = 'jevexa-confirm-backdrop analytics-confirm-backdrop';
            overlay.style.cssText = 'position:fixed;inset:0;z-index:10000;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(0,0,0,0.55);';
            const panel = document.createElement('div');
            panel.className = 'jevexa-confirm-panel analytics-confirm-panel';
            panel.setAttribute('role', 'dialog');
            panel.setAttribute('aria-modal', 'true');
            panel.setAttribute('aria-labelledby', 'analyticsConfirmTitle');
            panel.setAttribute('aria-describedby', 'analyticsConfirmMessage');
            panel.style.cssText = 'width:100%;max-width:440px;max-height:calc(100vh - 32px);overflow:auto;padding:22px;border-radius:14px;border:1px solid var(--jv-border, rgba(127,127,127,0.45));background:var(--jv-surface, Canvas);color:var(--jv-text, CanvasText);box-shadow:0 24px 60px rgba(0,0,0,0.45);';
            const heading = document.createElement('h2');
            heading.id = 'analyticsConfirmTitle';
            heading.textContent = title;
            heading.style.cssText = 'margin:0 0 10px;font-size:18px;line-height:1.3;';
            const body = document.createElement('p');
            body.id = 'analyticsConfirmMessage';
            body.textContent = message;
            body.style.cssText = 'margin:0 0 20px;font-size:14px;line-height:1.55;overflow-wrap:anywhere;';
            const actions = document.createElement('div');
            actions.style.cssText = 'display:flex;flex-wrap:wrap;gap:10px;justify-content:flex-end;';
            const cancelBtn = document.createElement('button');
            cancelBtn.type = 'button';
            cancelBtn.className = 'btn btn-outline analytics-confirm-cancel';
            cancelBtn.textContent = cancelLabel;
            cancelBtn.style.cssText = 'min-height:44px;padding:8px 18px;';
            const actionBtn = document.createElement('button');
            actionBtn.type = 'button';
            actionBtn.className = 'btn analytics-confirm-action';
            actionBtn.textContent = actionLabel;
            actionBtn.style.cssText = danger
                ? 'min-height:44px;padding:8px 18px;border:1px solid rgba(220,38,38,0.65);color:#f87171;background:rgba(220,38,38,0.12);'
                : 'min-height:44px;padding:8px 18px;';
            actions.append(cancelBtn, actionBtn);
            panel.append(heading, body, actions);
            overlay.appendChild(panel);

            const finish = (result) => {
                if (!confirmModalState || confirmModalState.overlay !== overlay) return;
                confirmModalState = null;
                document.removeEventListener('keydown', onKeydown, true);
                overlay.remove();
                if (previouslyFocused && previouslyFocused.isConnected) {
                    setTimeout(() => { try { previouslyFocused.focus(); } catch (_) {} }, 0);
                }
                resolve(result);
            };
            const onKeydown = (e) => {
                if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    finish(false);
                } else if (e.key === 'Tab') {
                    const focusable = [cancelBtn, actionBtn];
                    const idx = focusable.indexOf(document.activeElement);
                    e.preventDefault();
                    const next = e.shiftKey
                        ? focusable[(idx <= 0 ? focusable.length : idx) - 1]
                        : focusable[(idx + 1) % focusable.length];
                    next.focus();
                }
            };
            confirmModalState = { overlay, resolve, previouslyFocused, onKeydown };
            document.addEventListener('keydown', onKeydown, true);
            overlay.addEventListener('click', (e) => { if (e.target === overlay) finish(false); });
            cancelBtn.addEventListener('click', () => finish(false));
            actionBtn.addEventListener('click', () => finish(true));
            document.body.appendChild(overlay);
            cancelBtn.focus();
        });
    }
    // Account switch / sign-out must never leave a stale modal (or a pending
    // credit-spending action) behind for the next identity.
    window.addEventListener('jevexa:auth-changed', dismissConfirmModal);

    // AI Executive Forecast Call
    async function runAnalyticsReport() {
        if (state.isAnalyzing) return;
        try {
            await generateForecast();
        } catch (error) {
            if (el.status) el.status.textContent = 'Could not calculate this forecast. Check your figures and retry.';
            console.warn('Forecast calculation failed', error);
        } finally {
            state.isAnalyzing = false;
            if (el.generateBtn) {
                el.generateBtn.disabled = false;
                el.generateBtn.innerHTML = '<i class="fas fa-chart-line"></i> Generate Executive Forecast';
            }
        }
    }

    async function generateForecast() {
        state.isAnalyzing = true;
        if (el.generateBtn) {
            el.generateBtn.disabled = true;
            el.generateBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Calculating AI Scenarios...';
        }
        if (el.status) {
            el.status.textContent = 'Synthesizing executive forecast and modeling growth scenarios...';
            el.status.className = 'analytics-status-msg loading';
        }

        const presetKey = el.presetSelect ? el.presetSelect.value : state.activePreset;
        const timeframe = el.timeframeSelect ? el.timeframeSelect.value : state.activeTimeframe;

        if (state.activeTab === 'manual') readManualInputs();
        updateAllViews();
        const source = currentSource();
        // Empty/website-audit: nothing real to analyse — block before any
        // credit charge instead of narrating invented numbers.
        if (source === 'empty' || source === 'website-audit') {
            const msg = source === 'website-audit'
                ? 'Actual sales and financial data are unavailable from this public website audit. Upload sales data or enter manual metrics first — no credits were charged.'
                : 'No data loaded yet. Upload a CSV/TSV/JSON file or enter manual metrics first — no credits were charged.';
            if (el.status) { el.status.textContent = msg; el.status.className = 'analytics-status-msg danger'; }
            window.showToast?.(msg);
            return;
        }
        if (source === 'manual') {
            const raw = {
                revenue: el.inputRevenue?.value, expenses: el.inputExpenses?.value,
                adSpend: el.inputAdSpend?.value, customers: el.inputCustomers?.value,
                newCustomers: el.inputNewCustomers?.value, churned: el.inputChurned?.value,
                aov: el.inputAov?.value
            };
            const check = validateManualMetrics(raw);
            if (check.errors.length) {
                const msg = check.errors.join(' ');
                if (el.status) { el.status.textContent = msg; el.status.className = 'analytics-status-msg danger'; }
                window.showToast?.(msg);
                return;
            }
            if (check.warnings.length && el.status) {
                el.status.textContent = check.warnings.join(' ');
                el.status.className = 'analytics-status-msg info';
            }
        }
        // B10: sample data must never silently charge credits.
        if (source === 'demo') {
            const ok = await askConfirm({
                title: 'Generate with sample data?',
                message: 'This is SAMPLE/demo data, not your real business data. The sample data report is free — no credits will be charged. Continue?',
                actionLabel: 'Continue',
                cancelLabel: 'Cancel'
            });
            if (!ok) {
                if (el.status) {
                    el.status.textContent = 'Cancelled — sample data was not analysed and no credits were charged.';
                    el.status.className = 'analytics-status-msg info';
                }
                return;
            }
        }
        const session = await Promise.race([getSession(), new Promise(resolve => setTimeout(() => resolve(null), 4000))]);
        // Known plan cap (e.g. Free 30 forecast days) vs selected horizon:
        // warn and stop before any request/charge instead of failing after.
        const capWarning = session ? preGenerateCapWarning(knownAnalyticsTier(session), timeframe) : null;
        if (capWarning) {
            if (el.status) { el.status.textContent = capWarning; el.status.className = 'analytics-status-msg danger'; }
            window.showToast?.(capWarning);
            window.JEVEXA_SHOW_UPGRADE_MODAL?.('Lite', 'Longer Business Analytics forecasts');
            return;
        }
        if (!session) {
            // Local calculation for guest demo
            {
                updateAllViews();
                const reportCard = document.getElementById('analyticsReportCard');
                window.JEVEXA_RENDER_USED_CREDITS_FOOTER?.(reportCard, 0, {
                    id: 'analyticsCreditReceipt',
                    allowZero: true,
                    note: 'Local fallback engine'
                });
                if (el.status) {
                    el.status.textContent = 'KPIs and scenario forecasts updated! (Sign in to sync with cloud wallet)';
                    el.status.className = 'analytics-status-msg success';
                }
                window.showToast?.('Business Analytics report updated!');
            }
            return;
        }

        if (window.JEVEXA_CONNECTIVITY?.isOnline() === false || (typeof navigator !== 'undefined' && !navigator.onLine)) {
            updateAllViews();
            const reportCard = document.getElementById('analyticsReportCard');
            window.JEVEXA_RENDER_USED_CREDITS_FOOTER?.(reportCard, 0, {
                id: 'analyticsCreditReceipt',
                allowZero: true,
                note: 'Offline local engine (no charge)'
            });
            if (el.status) {
                el.status.textContent = 'You are currently offline — KPIs updated locally (0 credits charged). Reconnect for Cloud AI.';
                el.status.className = 'analytics-status-msg info';
            }
            window.showToast?.('⚠️ You are currently offline. Reconnect to use Cloud Analytics AI.');
            return;
        }

        const requestId = generateUuid();
        const payload = {
            requestId,
            metrics: state.kpis,
            businessType: source === 'demo'
                ? (PRESETS[presetKey] || PRESETS.saas_50k).businessType
                : source,
            currency: state.activeCurrency,
            timeframe,
            datasetSummary: {
                totalRows: state.cleanedRecords.length,
                datasetName: state.activeDatasetName || sourceLabelFor(source),
                source,
                isSampleData: source === 'demo'
            }
        };

        const analyticsController = new AbortController();
        const analyticsTimeoutId = setTimeout(() => analyticsController.abort(), 28000);
        try {
            const res = await fetch('/api/analytics/report', {
                method: 'POST',
                signal: analyticsController.signal,
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${session.access_token}`,
                    'Idempotency-Key': requestId
                },
                body: JSON.stringify(payload)
            });

            const result = await res.json().catch(() => ({}));
            if (typeof result.tier === 'string' && result.tier) lastKnownAnalyticsTier = result.tier;
            if (!res.ok) {
                const cap = planCapMessage(result);
                if (cap) {
                    if (cap.plan) lastKnownAnalyticsTier = cap.plan.toLowerCase();
                    const err = new Error(cap.message);
                    err.status = res.status;
                    err.planCap = cap;
                    window.JEVEXA_SHOW_UPGRADE_MODAL?.(
                        cap.code === 'analytics_rows_exceeded' ? 'Pro' : 'Lite',
                        cap.code === 'analytics_rows_exceeded' ? 'Larger Business Analytics datasets' : 'Longer Business Analytics forecasts'
                    );
                    throw err;
                }
                if (res.status === 402) {
                    window.JEVEXA_SHOW_UPGRADE_MODAL?.('Pro', 'Business Analytics credits');
                }
                const err = new Error(result.error || 'Failed to generate analytics forecast.');
                err.status = res.status;
                err.unconfirmedSettlement = result?.unconfirmedSettlement === true;
                throw err;
            }

            window.JEVEXA_CONNECTIVITY?.reportSuccess?.();
            const activeKpis = (state.cleanedRecords.length || state.activeTab === 'manual')
                ? (state.kpis || result.kpis)
                : (result.kpis || state.kpis);
            const activeReport = (state.kpis && Number(state.kpis.net_profit) < 0 && Array.isArray(result.report?.top_strengths) && state.report)
                ? {
                    ...result.report,
                    top_strengths: state.report.top_strengths,
                    strategic_actions: state.report.strategic_actions
                }
                : result.report;
            renderKpiCards(activeKpis);
            renderSvgCharts(activeKpis);
            renderReport(activeReport);
            renderDataTable();
            const reportCard = document.getElementById('analyticsReportCard');
            const usage = window.JEVEXA_EXTRACT_CREDIT_USAGE?.(result);
            const analyticsCharged = usage?.used ?? (Number.isFinite(result.charged_credits) ? result.charged_credits : (Number.isFinite(result.credits_used) ? result.credits_used : null));
            const analyticsRemaining = usage?.remaining ?? result.remaining_credits;
            window.JEVEXA_RENDER_USED_CREDITS_FOOTER?.(reportCard, analyticsCharged, {
                id: 'analyticsCreditReceipt',
                remaining: analyticsRemaining,
                allowZero: true,
                tier: usage?.tier || result.tier
            });

            if (typeof analyticsRemaining === 'number') {
                window.JEVEXA_UPDATE_CREDIT_BALANCE?.(analyticsRemaining);
            }
            window.JEVEXA_CREDITS?.fetchBalance?.();
            window.JEVEXA_SYNC_WORKSPACE_CREDITS?.();

            if (el.status) {
                const engineLabel = window.JEVEXA_SANITIZE_ENGINE_NAME?.(usage?.tier || result.tier || 'Jevexa Fast') || 'Jevexa Fast';
                const costText = analyticsCharged !== null && analyticsRemaining !== undefined
                    ? ` (${engineLabel}   Used credit: ${analyticsCharged}   Remaining credit: ${analyticsRemaining})`
                    : (analyticsCharged ? ` (${engineLabel}   Used credit: ${analyticsCharged})` : '');
                el.status.textContent = `KPIs and scenario forecasts updated!${costText}`;
                el.status.className = 'analytics-status-msg success';
            }
            window.showToast?.('Business Analytics forecast generated!');
        } catch (err) {
            const reportCard = document.getElementById('analyticsReportCard');
            if (err?.unconfirmedSettlement || (err?.status && err.status >= 400 && err.status < 500)) {
                window.JEVEXA_CLEAR_USED_CREDITS_FOOTER?.(reportCard, 'analyticsCreditReceipt');
                if (el.status) {
                    el.status.textContent = err.message || 'Could not generate analytics forecast.';
                    el.status.className = 'analytics-status-msg danger';
                }
                window.showToast?.(err.message || 'Could not generate analytics forecast.');
                return;
            }
            console.warn('Analytics API notice, falling back to deterministic modeling:', err);
            updateAllViews();
            window.JEVEXA_RENDER_USED_CREDITS_FOOTER?.(reportCard, 0, {
                id: 'analyticsCreditReceipt',
                allowZero: true,
                note: 'Local fallback engine'
            });
            if (el.status) {
                el.status.textContent = 'Cloud AI unavailable — KPIs updated via local deterministic engine (local fallback).';
                el.status.className = 'analytics-status-msg info';
            }
            window.showToast?.('Analytics updated locally (local fallback).');
        } finally {
            clearTimeout(analyticsTimeoutId);
        }
    }

    // Initialize Controller
    let initialized = false;
    function init() {
        if (initialized) return;
        initialized = true;
        bindSafe(el.backBtn, 'click', () => window.JEVEXA_STUDIO?.closeWorkspaces?.());
        bindSafe(el.closeBtn, 'click', () => window.JEVEXA_STUDIO?.closeWorkspaces?.());
        bindSafe(el.generateBtn, 'click', runAnalyticsReport);

        // Tab Switching
        el.tabBtns.forEach(btn => {
            bindSafe(btn, 'click', () => {
                const tab = btn.getAttribute('data-tab');
                state.activeTab = tab;

                el.tabBtns.forEach(b => {
                    b.classList.remove('active');
                    b.setAttribute('aria-selected', 'false');
                });
                btn.classList.add('active');
                btn.setAttribute('aria-selected', 'true');

                if (el.paneUpload) el.paneUpload.hidden = tab !== 'upload';
                if (el.paneUrl) el.paneUrl.hidden = tab !== 'url';
                if (el.paneManual) el.paneManual.hidden = tab !== 'manual';
                if (el.paneDemo) el.paneDemo.hidden = tab !== 'demo';

                if (tab === 'manual') {
                    readManualInputs();
                }

                updateAllViews();
            });
        });

        // Settings Listeners
        if (el.currencySelect) {
            bindSafe(el.currencySelect, 'change', () => {
                state.activeCurrency = el.currencySelect.value;
                document.querySelectorAll('.input-currency-symbol').forEach(sym => {
                    sym.textContent = (CURRENCIES[state.activeCurrency] || CURRENCIES.USD).symbol;
                });
                updateAllViews();
            });
        }

        if (el.timeframeSelect) {
            bindSafe(el.timeframeSelect, 'change', () => {
                updateAllViews();
                if (el.status) {
                    el.status.textContent = `Time horizon switched to ${el.timeframeSelect.options[el.timeframeSelect.selectedIndex]?.text || el.timeframeSelect.value}.`;
                    el.status.className = 'analytics-status-msg info';
                }
            });
        }

        if (el.feeSelect) {
            bindSafe(el.feeSelect, 'change', () => {
                state.activeFeeRate = parseFloat(el.feeSelect.value) || 0;
                updateAllViews();
            });
        }

        // Print Executive Summary
        if (el.printSummaryBtn) {
            bindSafe(el.printSummaryBtn, 'click', () => {
                window.print();
            });
        }

        // File Ingestion Dropzone & Picker
        if (el.browseBtn && el.fileInput) {
            bindSafe(el.browseBtn, 'click', () => el.fileInput.click());
        }
        if (el.fileInput) {
            bindSafe(el.fileInput, 'change', (e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) handleIngestFile(file);
            });
        }
        if (el.dropzone) {
            bindSafe(el.dropzone, 'dragover', (e) => {
                e.preventDefault();
                el.dropzone.classList.add('drag-active');
            });
            bindSafe(el.dropzone, 'dragleave', () => {
                el.dropzone.classList.remove('drag-active');
            });
            bindSafe(el.dropzone, 'drop', (e) => {
                e.preventDefault();
                el.dropzone.classList.remove('drag-active');
                const file = e.dataTransfer?.files?.[0];
                if (file) handleIngestFile(file);
            });
        }

        // Sample CSV & Live Demo Buttons
        if (el.downloadSampleBtn) {
            bindSafe(el.downloadSampleBtn, 'click', downloadSampleCsv);
        }
        if (el.loadDemoBtn) {
            bindSafe(el.loadDemoBtn, 'click', () => {
                const demoTab = document.getElementById('analyticsTabDemo');
                if (demoTab) demoTab.click();
            });
        }

        // Clear Data
        if (el.clearDataBtn) {
            bindSafe(el.clearDataBtn, 'click', () => {
                state.rawRows = [];
                state.cleanedRecords = [];
                state.detectedColumns = {};
                state.activeDatasetName = null;
                state.scrapedProducts = [];
                state.websiteAudit = null;
                state.isDemoLoaded = false; // cleared = empty state, not demo
                state.activeTableMode = 'records';
                if (el.datasetBanner) el.datasetBanner.hidden = true;
                if (el.tableNotice) { el.tableNotice.hidden = true; el.tableNotice.style.display = 'none'; if (el.noticeText) el.noticeText.textContent = ''; }
                if (el.fileInput) el.fileInput.value = '';
                updateAllViews();
                if (el.status) {
                    el.status.textContent = 'Dataset cleared. No data loaded — upload records or enter manual metrics.';
                    el.status.className = 'analytics-status-msg info';
                }
            });
        }

        // URL / Google Sheets Ingestion
        if (el.fetchUrlBtn) {
            bindSafe(el.fetchUrlBtn, 'click', handleFetchUrl);
        }
        if (el.urlInput) {
            bindSafe(el.urlInput, 'keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    handleFetchUrl();
                }
            });
        }

        // View Scraped Catalog Shortcut
        if (el.viewCatalogBtn) {
            bindSafe(el.viewCatalogBtn, 'click', () => {
                state.activeTableMode = 'scraped_products';
                renderDataTable();
                if (el.tableCard) {
                    el.tableCard.scrollIntoView({ behavior: 'smooth' });
                }
            });
        }

        // Manual Calculator Input Listeners
        const manualInputs = [
            el.inputRevenue, el.inputExpenses, el.inputAdSpend,
            el.inputCustomers, el.inputNewCustomers, el.inputChurned, el.inputAov
        ];
        manualInputs.forEach(inp => {
            if (inp) {
                inp.addEventListener('input', () => {
                    state.activeTab = 'manual';
                    state.isDemoLoaded = false;
                    if (inp.value !== '' && parseNumStrict(inp.value) === null && el.status) {
                        el.status.textContent = 'That field is not a valid number — please enter digits only.';
                        el.status.className = 'analytics-status-msg danger';
                    }
                    readManualInputs();
                    updateAllViews();
                });
            }
        });

        if (el.resetManualBtn) {
            bindSafe(el.resetManualBtn, 'click', () => {
                state.manualMetrics = {
                    revenue: 48500,
                    expenses: 20370,
                    adSpend: 8400,
                    customers: 340,
                    newCustomers: 35,
                    churned: 7,
                    aov: 142
                };
                syncManualInputs();
                updateAllViews();
            });
        }

        // Preset Change & Apply
        if (el.presetSelect) {
            bindSafe(el.presetSelect, 'change', () => {
                state.activePreset = el.presetSelect.value;
                state.cleanedRecords = [];
                state.scrapedProducts = [];
                state.websiteAudit = null;
                state.isDemoLoaded = true;
                state.activeTableMode = 'records';
                if (el.datasetBanner) el.datasetBanner.hidden = true;
                if (el.tableNotice) { el.tableNotice.hidden = true; el.tableNotice.style.display = 'none'; if (el.noticeText) el.noticeText.textContent = ''; }
                updateAllViews();
                if (el.status) {
                    el.status.textContent = `Loaded ${PRESETS[el.presetSelect.value]?.name || 'model'}. All KPIs and scenario forecasts recalculated.`;
                    el.status.className = 'analytics-status-msg info';
                }
            });
        }
        if (el.applyDemoBtn) {
            bindSafe(el.applyDemoBtn, 'click', () => {
                state.activePreset = el.presetSelect ? el.presetSelect.value : 'saas_50k';
                state.cleanedRecords = [];
                state.scrapedProducts = [];
                state.websiteAudit = null;
                state.isDemoLoaded = true;
                state.activeTableMode = 'records';
                if (el.datasetBanner) el.datasetBanner.hidden = true;
                if (el.tableNotice) { el.tableNotice.hidden = true; el.tableNotice.style.display = 'none'; if (el.noticeText) el.noticeText.textContent = ''; }
                updateAllViews();
                window.showToast?.(`Loaded ${PRESETS[state.activePreset]?.name}!`);
            });
        }

        // Table Controls
        if (el.tableSearch) {
            bindSafe(el.tableSearch, 'input', (e) => {
                state.tableSearchQuery = e.target.value;
                state.tableCurrentPage = 1;
                renderDataTable();
            });
        }

        if (el.tableGroupBy) {
            bindSafe(el.tableGroupBy, 'change', (e) => {
                state.tableGroupBy = e.target.value;
                state.tableCurrentPage = 1;
                renderDataTable();
            });
        }

        if (el.tablePrevBtn) {
            bindSafe(el.tablePrevBtn, 'click', () => {
                if (state.tableCurrentPage > 1) {
                    state.tableCurrentPage--;
                    renderDataTable();
                }
            });
        }

        if (el.tableNextBtn) {
            bindSafe(el.tableNextBtn, 'click', () => {
                state.tableCurrentPage++;
                renderDataTable();
            });
        }

        el.tableSortHeaders.forEach(th => {
            bindSafe(th, 'click', () => {
                const col = th.getAttribute('data-sort');
                if (state.tableSortCol === col) {
                    state.tableSortDir = state.tableSortDir === 'asc' ? 'desc' : 'asc';
                } else {
                    state.tableSortCol = col;
                    state.tableSortDir = 'desc';
                }
                renderDataTable();
            });
        });

        // Export Table CSV
        if (el.exportTableCsvBtn) {
            bindSafe(el.exportTableCsvBtn, 'click', () => {
                const rows = state.tableProcessedRows || [];
                if (!rows.length) {
                    window.showToast?.('No table data to export.');
                    return;
                }
                const isProd = state.activeTableMode === 'scraped_products';
                const headers = isProd
                    ? ['Product Title', 'Category', 'Price', 'Compare-At Price', 'Discount Savings', 'Discount %', 'Source']
                    : ['Period / Item', 'Orders / Users', 'Gross Revenue', 'Expenses / Spend', 'Net Profit', 'Margin %', 'Growth %'];

                const escCsv = val => { const t = String(val ?? ''); return '"' + (/^[=+\-@\t\r]/.test(t) ? "'" + t : t).replace(/"/g, '""') + '"'; };
                const csvLines = rows.map(r => [
                    r.period,
                    r.orders,
                    r.revenue,
                    r.expenses,
                    r.profit,
                    r.margin,
                    r.growth
                ].map(escCsv).join(','));

                const filename = isProd
                    ? `Jevexa_Store_Catalog_${new Date().toISOString().split('T')[0]}.csv`
                    : `Jevexa_Analytical_Breakdown_${new Date().toISOString().split('T')[0]}.csv`;

                const csv = [headers.join(','), ...csvLines,
                    ['Data Source', sourceLabelFor(isProd ? 'website-audit' : currentSource()), '', '', '', '', ''].map(escCsv).join(',')
                ].join('\n');
                downloadFile(filename, '\uFEFF' + csv, 'text/csv;charset=utf-8;');
                window.showToast?.('Table data exported to CSV!');
            });
        }

        // Copy Report Action
        bindSafe(el.copyReportBtn, 'click', async () => {
            updateAllViews(); // exports always reflect one consistent state
            const curr = state.activeCurrency;
            const source = currentSource();
            const pct = v => (v === null || v === undefined || v === '—') ? '—' : `${v}%`;
            const ratio = v => (typeof v === 'number') ? `${v}x` : '—';
            const text = `JEVEXA EXECUTIVE REPORT\nData Source: ${sourceLabelFor(source)}${source === 'demo' ? ` (${PRESETS[state.activePreset]?.name || 'demo preset'})` : ''}\nTime Horizon: ${state.kpis?.timeframe || 'Last 90 Days'}\nHealth Score: ${state.report?.health_score ?? '—'}/100\n\nExecutive Summary:\n${state.report?.executive_summary}\n\nKey Metrics:\n• MRR: ${formatCurrency(state.kpis?.mrr, curr)}\n• ARR: ${formatCurrency(state.kpis?.arr, curr)}\n• Trailing Revenue: ${formatCurrency(state.kpis?.revenue, curr)}\n• Net Margin: ${pct(state.kpis?.net_margin)}\n• LTV: ${formatCurrency(typeof state.kpis?.ltv === 'number' ? state.kpis.ltv : null, curr)}\n• LTV/CAC Ratio: ${ratio(state.kpis?.ltv_cac_ratio)}\n• Logo Churn: ${pct(state.kpis?.churn_rate)}\n\nRevenue Scenarios (${state.report?.forecast?.time_horizon || 'forecast'}):\n• Conservative: ${formatCurrency(state.report?.forecast?.conservative, curr)}\n• Expected: ${formatCurrency(state.report?.forecast?.expected, curr)}\n• Aggressive: ${formatCurrency(state.report?.forecast?.aggressive, curr)}\n\nCore Strengths:\n${(state.report?.top_strengths || []).map(s => '• ' + s).join('\n') || '• Not available without actual financial data.'}\n\nRisks & Bottlenecks:\n${(state.report?.top_risks || []).map(r => '• ' + r).join('\n')}\n\nStrategic Actions:\n${(state.report?.strategic_actions || []).map((a, i) => `P${i + 1}: ${a}`).join('\n')}`;

            const ok = typeof window.JEVEXA_COPY_TO_CLIPBOARD === 'function'
                ? await window.JEVEXA_COPY_TO_CLIPBOARD(text, {
                    button: el.copyReportBtn,
                    copiedHtml: '<i class="fas fa-check"></i> Copied!',
                    toastMessage: 'Executive report copied to clipboard'
                })
                : await (async () => {
                    try {
                        await navigator.clipboard.writeText(text);
                        window.showToast?.('Executive report copied to clipboard');
                        return true;
                    } catch {
                        return false;
                    }
                })();
            if (ok && el.status) {
                el.status.textContent = 'Report copied to clipboard.';
                el.status.className = 'analytics-status-msg success';
            }
        });

        // Export KPIs CSV
        bindSafe(el.exportCsvBtn, 'click', () => {
            updateAllViews(); // same state as JSON export — values cannot disagree
            const headers = ['KPI Metric', 'Value', 'Time Horizon'];
            const tf = state.kpis?.timeframe || 'Last 90 Days';
            const curr = state.activeCurrency;
            const escCsv = val => { const t = String(val ?? ''); return '"' + (/^[=+\-@\t\r]/.test(t) ? "'" + t : t).replace(/"/g, '""') + '"'; };

            const rows = [
                ['Monthly Recurring Revenue (MRR)', formatCurrency(state.kpis?.mrr, curr), tf],
                ['Annual Run Rate (ARR)', formatCurrency(state.kpis?.arr, curr), tf],
                ['Trailing Revenue', formatCurrency(state.kpis?.revenue, curr), tf],
                ['Operating Expenses (excl. growth spend)', formatCurrency(state.kpis?.expenses, curr), tf],
                ['Growth / Operations Spend', formatCurrency(state.kpis?.growth_spend, curr), tf],
                ['Fee Deduction', formatCurrency(state.kpis?.fee_deduction, curr), tf],
                ['Net Profit (revenue - expenses - growth - fees)', formatCurrency(state.kpis?.net_profit, curr), tf],
                ['Net Profit Margin', (state.kpis?.net_margin === null || state.kpis?.net_margin === undefined) ? '—' : `${state.kpis.net_margin}%`, tf],
                ['Active Paying Customers', state.kpis?.customers ?? '—', tf],
                ['Total Orders', state.kpis?.total_orders ?? '—', tf],
                ['Customer Acquisition Cost (CAC)', typeof state.kpis?.cac === 'number' ? formatCurrency(state.kpis.cac, curr) : '—', tf],
                ['Customer Lifetime Value (LTV)', typeof state.kpis?.ltv === 'number' ? formatCurrency(state.kpis.ltv, curr) : '—', tf],
                ['LTV / CAC Ratio', typeof state.kpis?.ltv_cac_ratio === 'number' ? `${state.kpis.ltv_cac_ratio}x` : '—', tf],
                ['Churn Rate', typeof state.kpis?.churn_rate === 'number' ? `${state.kpis.churn_rate}%` : '—', tf],
                ['MoM Growth Rate', (state.kpis?.mom_growth === null || state.kpis?.mom_growth === undefined) ? '— (no prior-month input)' : `${state.kpis?.mom_growth}%${state.kpis?.mom_growth_is_proxy ? ' (estimated proxy)' : (state.kpis?.mom_growth_is_sample ? ' (sample)' : '')}`, tf],
                ['Scenario: Conservative', formatCurrency(state.report?.forecast?.conservative, curr), tf],
                ['Scenario: Expected', formatCurrency(state.report?.forecast?.expected, curr), tf],
                ['Scenario: Aggressive', formatCurrency(state.report?.forecast?.aggressive, curr), tf]
            ].map(r => r.map(escCsv).join(','));

            const sourceStamp = `Source: ${sourceLabelFor(currentSource())}`;
            const csv = [headers.join(','), ...rows, ['Data Source', sourceStamp, tf].map(escCsv).join(',')].join('\n');
            downloadFile(`Jevexa_KPI_Export_${new Date().toISOString().split('T')[0]}.csv`, '\uFEFF' + csv, 'text/csv;charset=utf-8;');
            window.showToast?.('KPI metrics exported to CSV!');
            if (el.status) {
                el.status.textContent = 'Exported KPIs to CSV.';
                el.status.className = 'analytics-status-msg success';
            }
        });

        // Export Report JSON
        bindSafe(el.exportJsonBtn, 'click', () => {
            updateAllViews(); // same state as CSV export
            const source = currentSource();
            const payload = {
                metadata: {
                    source,
                    dataSource: sourceLabelFor(source),
                    businessModel: source === 'demo' ? (PRESETS[state.activePreset]?.name || 'Demo preset') : null,
                    datasetName: state.activeDatasetName || null,
                    timeHorizon: state.kpis?.timeframe,
                    currency: state.activeCurrency,
                    currencyNote: 'Label only — amounts not converted',
                    generatedAt: new Date().toISOString()
                },
                kpis: state.kpis,
                report: state.report,
                websiteAudit: state.websiteAudit || null
            };
            downloadFile(`Jevexa_Analytics_Report_${new Date().toISOString().split('T')[0]}.json`, JSON.stringify(payload, null, 2), 'application/json');
            window.showToast?.('Executive report exported to JSON!');
            if (el.status) {
                el.status.textContent = 'Exported full report to JSON.';
                el.status.className = 'analytics-status-msg success';
            }
        });

        syncManualInputs();
        updateAllViews();
    }

    // Expose Global API for Studio and Automated Test Suite
    window.JEVEXA_ANALYTICS = {
        init,
        runReport: runAnalyticsReport,
        calculateMetrics,
        updateAllViews,
        loadPreset: (key) => {
            if (PRESETS[key]) {
                if (el.presetSelect) el.presetSelect.value = key;
                state.activePreset = key;
                state.cleanedRecords = [];
                state.scrapedProducts = [];
                state.websiteAudit = null;
                state.isDemoLoaded = true;
                state.activeTableMode = 'records';
                window.JEVEXA_CLEAR_USED_CREDITS_FOOTER?.(document.getElementById('analyticsReportCard'), 'analyticsCreditReceipt');
                updateAllViews();
            }
        },
        ingestFile: handleIngestFile,
        fetchUrl: handleFetchUrl,
        currentSource,
        helpers: {
            parseNum, parseNumStrict, parseRecordDate, formatCurrency,
            filterRecordsByTimeframe, groupRecords, forecastFromSeries,
            sourceLabelFor, validateManualMetrics
        },
        downloadSampleCsv,
        dismissConfirmModal,
        resetOnLogout: () => {
            dismissConfirmModal();
            state.isAnalyzing = false;
            state.isFetchingUrl = false;
            state.rawRows = [];
            state.cleanedRecords = [];
            state.scrapedProducts = [];
            state.websiteAudit = null;
            state.activeDatasetName = '';
            state.activeTableMode = 'records';
            if (el.fileInput) el.fileInput.value = '';
            if (el.urlInput) el.urlInput.value = '';
            if (el.datasetBanner) el.datasetBanner.hidden = true;
            if (el.urlPreviewCard) el.urlPreviewCard.hidden = true;
            if (el.status) { el.status.textContent = ''; el.status.className = 'analytics-status-msg'; }
            window.JEVEXA_CLEAR_USED_CREDITS_FOOTER?.(document.getElementById('analyticsReportCard'), 'analyticsCreditReceipt');
            updateAllViews();
        },
        state
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
