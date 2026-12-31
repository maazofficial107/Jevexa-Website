import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
// Execute the REAL pure helpers from analytics.js (Node export guard at the
// top of the IIFE), not re-implementations.
await import('../analytics.js');
const {
    parseNum, parseNumStrict, parseRecordDate, formatCurrency,
    filterRecordsByTimeframe, groupRecords, forecastFromSeries,
    sourceLabelFor, validateManualMetrics, isoWeekKey,
    timeframeDays, knownForecastCapDays, preGenerateCapWarning, planCapMessage
} = globalThis.__JEVEXA_ANALYTICS_HELPERS__;

test('parseNumStrict: accounting negatives, European decimals, scientific, garbage', () => {
    assert.equal(parseNumStrict('(500)'), -500);
    assert.equal(parseNumStrict('1.234,56'), 1234.56);
    assert.equal(parseNumStrict('1,234.56'), 1234.56);
    assert.equal(parseNumStrict('1,234'), 1234);
    assert.equal(parseNumStrict('12,5'), 12.5);
    assert.equal(parseNumStrict('$1,000'), 1000);
    assert.equal(parseNumStrict('1e3'), 1000);
    assert.equal(parseNumStrict('abc'), null);
    assert.equal(parseNumStrict('12-34'), null);
    assert.equal(parseNumStrict(''), null);
    assert.equal(parseNum('abc'), 0); // lenient sum wrapper only
});

test('formatCurrency: unknown is dash, huge values compact, negatives signed', () => {
    assert.equal(formatCurrency(null), '—');
    assert.equal(formatCurrency('—'), '—');
    assert.equal(formatCurrency(-500), '-$500');
    assert.ok(formatCurrency(999999999999999).length <= 12, 'compact, no card clipping');
    assert.equal(formatCurrency(48500), '$48,500');
});

test('B2: timeframe genuinely filters records by date, anchored to dataset', () => {
    const cols = { date: 'Date', revenue: 'Revenue' };
    const records = [
        { Date: '2026-01-01', Revenue: 100 },
        { Date: '2026-06-01', Revenue: 200 },
        { Date: '2026-06-20', Revenue: 300 },
        { Date: '2026-06-29', Revenue: 400 },
        { Date: 'not-a-date', Revenue: 999 }
    ];
    const win7 = filterRecordsByTimeframe(records, cols, '7d');
    assert.equal(win7.filtered, true);
    assert.deepEqual(win7.records.map(r => r.Revenue), [400]);
    assert.equal(win7.undated, 1);
    const win30 = filterRecordsByTimeframe(records, cols, '30d');
    assert.deepEqual(win30.records.map(r => r.Revenue), [200, 300, 400]);
    // Previous 30-day window contains nothing here; 1y contains all dated.
    assert.equal(filterRecordsByTimeframe(records, cols, '1y').records.length, 4);
    // No date column: unfiltered, honestly flagged.
    const noDate = filterRecordsByTimeframe(records, { revenue: 'Revenue' }, '7d');
    assert.equal(noDate.filtered, false);
    assert.equal(noDate.records.length, 5);
});

test('B3/B4: weekly != monthly, daily aggregates, expenses include ad spend + fees', () => {
    const cols = { date: 'Date', revenue: 'Revenue', expenses: 'Expenses', adSpend: 'Ads', orders: 'Orders' };
    const records = [
        { Date: '2026-06-01', Revenue: 1000, Expenses: 400, Ads: 100, Orders: 10 }, // Monday
        { Date: '2026-06-03', Revenue: 500, Expenses: 200, Ads: 50, Orders: 5 },
        { Date: '2026-06-09', Revenue: 800, Expenses: 300, Ads: 80, Orders: 8 },
        { Date: '2026-07-01', Revenue: 2000, Expenses: 900, Ads: 200, Orders: 20 }
    ];
    const weekly = groupRecords(records, cols, 'weekly', 0);
    const monthly = groupRecords(records, cols, 'monthly', 0);
    assert.equal(monthly.length, 2);
    assert.equal(weekly.length, 3);
    assert.notDeepEqual(weekly.map(r => r.period), monthly.map(r => r.period));
    // June monthly: revenue 2300, expenses incl ads 400+100+200+50+300+80=1130
    assert.equal(monthly[0].revenue, 2300);
    assert.equal(monthly[0].expenses, 1130);
    assert.equal(monthly[0].profit, 1170);
    assert.equal(monthly[0].margin, Math.round((1170 / 2300) * 1000) / 10);
    // Fee rate adds to expenses so table margin matches KPI definition.
    const withFees = groupRecords(records, cols, 'monthly', 10);
    assert.equal(withFees[0].expenses, 1130 + 230);
    const daily = groupRecords(records, cols, 'daily', 0);
    assert.equal(daily.length, 4);
    assert.equal(isoWeekKey(parseRecordDate('2026-06-03')), '2026-06-01');
    // Growth is chronological even if input is newest-first.
    const reversed = groupRecords([...records].reverse(), cols, 'monthly', 0);
    assert.equal(reversed[1].growth, Math.round(((2000 - 2300) / 2300) * 1000) / 10);
});

test('forecast: data-driven trend, insufficient history is unknown, no fixed %', () => {
    const fc = forecastFromSeries([100, 110, 120, 130], 1);
    assert.equal(fc.sufficient, true);
    assert.equal(fc.expected, 140);
    assert.ok(fc.conservative <= fc.expected && fc.aggressive >= fc.expected);
    const down = forecastFromSeries([400, 300, 200, 100], 1);
    assert.equal(down.expected, 0); // declining trend, not +15%
    const few = forecastFromSeries([100, 120], 3);
    assert.equal(few.sufficient, false);
    assert.equal(few.expected, null);
});

test('manual validation: empty, text, negative, churn over 100%', () => {
    assert.ok(validateManualMetrics({}).errors.length > 0);
    assert.ok(validateManualMetrics({ revenue: 'abc' }).errors.some(e => e.includes('not a valid number')));
    assert.ok(validateManualMetrics({ revenue: -5 }).errors.some(e => e.includes('negative')));
    assert.ok(validateManualMetrics({ revenue: 1000, customers: 10, churned: 20 })
        .errors.some(e => e.includes('over 100%')));
    assert.equal(validateManualMetrics({ revenue: 500000, expenses: 300000, customers: 1000, churned: 0 }).errors.length, 0);
});

test('source labels are honest per state', () => {
    assert.match(sourceLabelFor('demo'), /Sample\/demo/);
    assert.match(sourceLabelFor('website-audit'), /no actual sales/);
    assert.match(sourceLabelFor('imported'), /imported/);
    assert.match(sourceLabelFor('manual'), /manually entered/);
});

test('C1/B1/B5/B10 honesty guards present in analytics.js source', () => {
    const src = fs.readFileSync('analytics.js', 'utf8');
    // Website audit / empty never fall through to demo preset.
    assert.ok(src.includes("state.source === 'website-audit' || state.source === 'empty'"));
    assert.ok(src.includes('Actual sales and financial data are unavailable from this public website audit.'));
    // No invented manual metrics from a website audit.
    assert.ok(!src.includes('estAov * 450'));
    assert.ok(!src.includes('customers = 380'));
    // No fixed-percentage forecast presented as prediction.
    assert.ok(!src.includes('revenue * 1.15'));
    assert.ok(!src.includes('Conservative (+6%)'));
    // XLSX not claimed as decoded.
    assert.ok(src.includes('Binary Excel (.xlsx/.xls) files are not decoded'));
    // Sample-data credit confirmation gate.
    assert.ok(src.includes('SAMPLE/demo data, not your real business data'));
    // Exports carry true provenance.
    assert.ok(src.includes('sourceLabelFor(currentSource())'));
    assert.ok(!src.includes("'Source: your entered/imported data'"));
});

test('plan caps: Free forecast cap warned pre-Generate, unknown caps never invented', () => {
    assert.equal(timeframeDays('90d'), 90);
    assert.equal(timeframeDays('bogus'), null);
    assert.equal(knownForecastCapDays('free'), 30);
    assert.equal(knownForecastCapDays('pro'), null, 'unknown client-side cap must not be invented');
    assert.equal(preGenerateCapWarning('free', '30d'), null);
    assert.match(preGenerateCapWarning('free', '90d'), /Free plan forecast limit is 30 days/);
    assert.match(preGenerateCapWarning('free', '90d'), /Nothing has been charged/);
    assert.equal(preGenerateCapWarning('lite', '1y'), null);
    assert.equal(preGenerateCapWarning(null, '90d'), null);
});

test('plan caps: server cap errors map to honest limit messages, others pass through', () => {
    const forecast = planCapMessage({ code: 'analytics_forecast_days_exceeded', limit: 30, plan: 'free', error: 'raw' });
    assert.equal(forecast.limit, 30);
    assert.match(forecast.message, /Free plan allows up to 30 forecast days/);
    assert.match(forecast.message, /No credits were charged/);
    const rows = planCapMessage({ code: 'analytics_rows_exceeded', maxRows: 1000, tier: 'lite' });
    assert.match(rows.message, /Lite plan allows up to 1,000 rows/);
    const noLimit = planCapMessage({ code: 'analytics_rows_exceeded', error: 'Too many rows for your plan.' });
    assert.match(noLimit.message, /Too many rows/);
    assert.equal(planCapMessage({ code: 'something_else', error: 'x' }), null);
    assert.equal(planCapMessage(null), null);
    const src = fs.readFileSync('analytics.js', 'utf8');
    assert.ok(src.includes('preGenerateCapWarning(knownAnalyticsTier(session), timeframe)'));
    assert.ok(src.includes('planCapMessage(result)'));
});

test('analytics.js source: in-app confirm modal, zero native dialogs, logout dismisses', () => {
    const src = fs.readFileSync('analytics.js', 'utf8');
    assert.doesNotMatch(src, /\b(?:window\.)?(?:confirm|prompt|alert)\s*\(/, 'no native dialogs');
    assert.match(src, /const ok = await askConfirm\(/, 'sample Generate awaits the modal');
    assert.ok(src.includes('This is SAMPLE/demo data, not your real business data. The sample data report is free — no credits will be charged. Continue?'),
        'sample report is free (worker charges 0 for sample data) — copy must say so');
    assert.ok(src.includes('Cancelled — sample data was not analysed and no credits were charged.'),
        'cancel = no analysis, no charge');
    assert.match(src, /setAttribute\('role', 'dialog'\)/);
    assert.match(src, /setAttribute\('aria-modal', 'true'\)/);
    assert.match(src, /aria-labelledby', 'analyticsConfirmTitle'/);
    assert.match(src, /aria-describedby', 'analyticsConfirmMessage'/);
    assert.match(src, /e\.key === 'Escape'/, 'Escape cancels');
    assert.match(src, /e\.target === overlay/, 'backdrop click cancels');
    assert.match(src, /cancelBtn\.focus\(\)/, 'Cancel focused first so Enter cannot spend credits');
    assert.match(src, /resetOnLogout: \(\) => \{\s*dismissConfirmModal\(\);/, 'logout removes the modal');
    assert.match(src, /addEventListener\('jevexa:auth-changed', dismissConfirmModal\)/, 'account switch removes the modal');
});
