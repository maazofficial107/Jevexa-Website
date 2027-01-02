/**
 * JEVEXA AI Studio - Data Management Workspace Controller (flagship, local-first)
 *
 * Cleaning ALWAYS runs in the user's browser (guest and signed-in alike):
 * deterministic parsing/normalization needs no server, costs 0 credits, and
 * the dataset is never uploaded or archived. Exports download locally only.
 *
 * Pure core (parseDelimitedRecords .. buildQualityReport) has no DOM/window
 * dependencies so it can be extracted and unit-tested in Node.
 */
(() => {
    'use strict';

    // English source strings. window.JEVEXA_I18N.t() localizes known keys;
    // unknown keys fall back to English (coordinator: add these to dictionaries).
    const STRINGS = {
        localFree: 'Runs in your browser — free',
        localOnly: 'Your data stays on this device. Nothing is uploaded or archived.',
        pressClean: 'Loaded — press Clean & Normalize Dataset to clean it. Nothing runs automatically.',
        confirmOverwrite: 'Replace the data currently in the box? Your current input will be lost.',
        noRecordsExport: 'No cleaned records available to export. Load or paste a dataset first.',
        staleReclean: 'Input or settings changed since the last clean — re-cleaned with the current settings before exporting, so the export is never stale.',
        cleanedFirst: 'Cleaned with your current settings first, then exported.',
        exportLocal: 'Downloaded locally. Nothing was uploaded or archived.',
        searchViewOnly: 'Search rows (view only — export always includes all cleaned rows)',
        qualityFormula: 'Quality score = 100 − 0.5×missing% − 1.0×invalid% − 0.5×duplicate% (clamped 0–100). Missing = empty cells ÷ all cells. Invalid = flagged non-empty cells ÷ all cells. Duplicate = removed rows ÷ original rows.'
    };
    const t = (s) => {
        try { return window.JEVEXA_I18N?.t?.(s) || s; } catch (_) { return s; }
    };
    // r179 Regional Core: manual timezone / formats / number locale via
    // script.js window.JEVEXA_REGIONAL; device-zone fallback if absent.
    const regionalDate = (value, options) =>
        window.JEVEXA_REGIONAL?.formatDate?.(value, options) ?? new Date(value).toLocaleDateString(undefined, options);
    const regionalDateTime = (value, options) =>
        window.JEVEXA_REGIONAL?.formatDateTime?.(value, options) ?? new Date(value).toLocaleString(undefined, options);
    const regionalTime = (value, options) =>
        window.JEVEXA_REGIONAL?.formatTime?.(value, options) ?? new Date(value).toLocaleTimeString(undefined, options);
    const regionalNumber = (value, options) =>
        window.JEVEXA_REGIONAL?.formatNumber?.(value, options) ?? Number(value).toLocaleString(undefined, options);

    const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || one + 's')}`;

    const bindSafe = (target, type, handler, options) => {
        if (!target) return;
        if (window.JEVEXA_SAFE_INTERACTION?.bind) {
            window.JEVEXA_SAFE_INTERACTION.bind(target, type, handler, options);
        } else {
            target.addEventListener(type, handler, options?.listenerOptions);
        }
    };

    // Local download only. Deliberately NO cloud archiving of exports.
    function downloadFile(filename, content, mimeType = 'text/plain;charset=utf-8;') {
        const blob = content instanceof Blob ? content : new Blob([content], { type: mimeType });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(() => URL.revokeObjectURL(link.href), 1500);
    }

    const SAMPLE_DATASETS = {
        sample_contacts: `Name,Email,Phone,Created_Date,Budget
Alex Rivera,ALEX@CLOUDSCALE.IO,14155552671,2026-04-11,$15000
Sarah Chen , sarah.chen@fintech.co ,(415) 555-8902, 2026-11-08 , 28500
Alex Rivera,alex@cloudscale.io, 415-555-2671 ,2026-04-11,$15000
Marcus Vance,marcus.invalid-email,555-3419,15/11/2026,-500
Elena Rostova, elena@nexus.com , +1 (212) 555-9124 , 2026-12-11 , $42000
Sarah Chen,sarah.chen@fintech.co,4155558902,2026-11-08,28500`,

        ecommerce_orders: `Order_ID,Customer,Email,Order_Date,Amount,Status
ORD-101,John Miller,JOHN@GMAIL.COM,10/24/2026,149.99,Completed
ORD-102,Lisa Wong,lisa.wong@yahoo.com,2026-10-25,89.50,Shipped
ORD-103,David Smith,dsmith@company.org,10/26/2026,340.00,Delivered
ORD-101,John Miller,john@gmail.com,10/24/2026,149.99,Completed
ORD-104,Emma Watson,not-an-email,10/28/2026,45.00,Pending`
    };

    /* ===================== PURE CORE (no DOM) ===================== */

    function parseDelimitedRecords(csvText) {
        const text = String(csvText || '').replace(/^\uFEFF/, '');
        if (!text.trim()) return { headers: [], rows: [], delimiter: ',' };
        const delimiter = detectDelimiter(text);
        const { headers, rows } = normalizeTable(parseDelimitedWith(text, delimiter));
        return { headers, rows, delimiter };
    }


    // Proper delimited parser: quotes are special only at field start,
    // "" and \" escape inside quoted fields, quoted delimiters/newlines are
    // preserved, quotes inside unquoted fields stay literal, and cells are
    // NOT trimmed here (trimming is an explicit cleaning operation).
    function parseDelimitedWith(text, delimiter, maxRows) {
        const rows = [];
        let row = [];
        let field = '';
        let inQuotes = false;
        let fieldStarted = false; // any char consumed for this field
        let quotedField = false;
        const pushField = () => { row.push(field); field = ''; fieldStarted = false; quotedField = false; };
        const pushRow = () => {
            pushField();
            // Skip truly empty lines; keep rows of delimiters (,,) as data.
            if (!(row.length === 1 && row[0] === '')) rows.push(row);
            row = [];
        };
        for (let i = 0; i < text.length; i++) {
            const ch = text[i];
            if (inQuotes) {
                if (ch === '"') {
                    if (text[i + 1] === '"') { field += '"'; i++; }
                    else inQuotes = false;
                } else if (ch === '\\' && text[i + 1] === '"') {
                    field += '"'; i++;
                } else {
                    field += ch;
                }
                continue;
            }
            if (ch === '"' && !fieldStarted) {
                inQuotes = true;
                quotedField = true;
                fieldStarted = true;
            } else if (ch === delimiter) {
                pushField();
            } else if (ch === '\r' || ch === '\n') {
                if (ch === '\r' && text[i + 1] === '\n') i++;
                pushRow();
                if (maxRows && rows.length >= maxRows) return rows;
            } else {
                field += ch;
                fieldStarted = true;
            }
        }
        if (fieldStarted || row.length) pushRow();
        return rows;
    }

    // Delimiter detection samples many lines and scores column-count
    // consistency, so "Name;Amount,USD" (semicolon data, comma inside a
    // header) and pipe-delimited files parse correctly.
    function detectDelimiter(text) {
        const sample = text.slice(0, 65536);
        let best = ',';
        let bestScore = -Infinity;
        for (const delimiter of ['\t', ';', '|', ',']) {
            const rows = parseDelimitedWith(sample, delimiter, 25);
            if (rows.length < 1) continue;
            const counts = rows.map(r => r.length);
            const modal = counts.slice().sort((a, b) =>
                counts.filter(c => c === b).length - counts.filter(c => c === a).length)[0];
            if (!modal || modal < 2) continue;
            const consistent = counts.filter(c => c === modal).length;
            const score = consistent * 100 + modal * 10 - (counts.length - consistent) * 25;
            if (score > bestScore) { bestScore = score; best = delimiter; }
        }
        return best;
    }

    // Disambiguate duplicate/blank headers (Name, Name_2) instead of
    // silently overwriting a column; ragged rows are padded and extra
    // cells are kept under extra_N columns.
    function normalizeTable(rawRows) {
        if (!rawRows.length) return { headers: [], rows: [] };
        const width = Math.max(...rawRows.map(r => r.length));
        const seen = new Map();
        const headers = [];
        for (let i = 0; i < width; i++) {
            let name = String(rawRows[0][i] ?? '').trim();
            if (!name) name = i >= rawRows[0].length ? `extra_${i - rawRows[0].length + 1}` : `column_${i + 1}`;
            if (seen.has(name.toLowerCase())) {
                let n = seen.get(name.toLowerCase()) + 1;
                let candidate = `${name}_${n}`;
                while (seen.has(candidate.toLowerCase())) { n++; candidate = `${name}_${n}`; }
                seen.set(name.toLowerCase(), n);
                seen.set(candidate.toLowerCase(), 1);
                name = candidate;
            } else {
                seen.set(name.toLowerCase(), 1);
            }
            headers.push(name);
        }
        const rows = rawRows.slice(1).map(r => {
            const out = new Array(width).fill('');
            for (let i = 0; i < r.length && i < width; i++) out[i] = r[i] ?? '';
            return out;
        });
        return { headers, rows };
    }

    // Urdu (۰-۹), Arabic-Indic (٠-٩) and fullwidth digits -> ASCII.
    function normalizeDigits(value) {
        return String(value ?? '').replace(/[۰-۹٠-٩０-９]/g, ch => {
            const code = ch.charCodeAt(0);
            if (code >= 0x06F0 && code <= 0x06F9) return String(code - 0x06F0);
            if (code >= 0x0660 && code <= 0x0669) return String(code - 0x0660);
            return String(code - 0xFF10);
        });
    }

    function flattenObject(obj, prefix, out) {
        for (const [key, value] of Object.entries(obj)) {
            const name = prefix ? `${prefix}.${key}` : key;
            if (value === null || value === undefined) out[name] = '';
            else if (Array.isArray(value)) out[name] = JSON.stringify(value);
            else if (typeof value === 'object') flattenObject(value, name, out);
            else out[name] = String(value);
        }
        return out;
    }

    function recordsToTable(records) {
        const flat = records.map(item => {
            if (item && typeof item === 'object' && !Array.isArray(item)) return flattenObject(item, '', {});
            return { value: Array.isArray(item) ? JSON.stringify(item) : String(item ?? '') };
        });
        const headers = [];
        for (const rec of flat) for (const key of Object.keys(rec)) if (!headers.includes(key)) headers.push(key);
        const rows = flat.map(rec => headers.map(h => rec[h] ?? ''));
        return { headers, rows };
    }

    // JSON array / single object / {records:[...]} wrapper (incl. JEVEXA's
    // own export) / NDJSON. Malformed JSON is a clear error, never garbage.
    function parseJsonRecords(text) {
        let parsed;
        try {
            parsed = JSON.parse(text);
        } catch (jsonError) {
            const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
            if (lines.length > 1 && lines.every(l => l.startsWith('{') || l.startsWith('['))) {
                try {
                    const items = lines.map(l => JSON.parse(l));
                    return { ...recordsToTable(items), format: 'ndjson' };
                } catch (_) { /* fall through to the clear error below */ }
            }
            throw new Error(`Invalid JSON: ${jsonError.message}. Fix the JSON, or paste CSV/TSV with a header row instead.`);
        }
        if (Array.isArray(parsed)) return { ...recordsToTable(parsed), format: 'json' };
        if (parsed && typeof parsed === 'object') {
            for (const key of ['records', 'data', 'rows', 'items', 'results']) {
                if (Array.isArray(parsed[key])) return { ...recordsToTable(parsed[key]), format: 'json' };
            }
            return { ...recordsToTable([parsed]), format: 'json' };
        }
        throw new Error('JSON must be an object, an array of objects, or {"records":[...]}.');
    }

    function parseInput(input) {
        if (input && typeof input === 'object' && Array.isArray(input.headers) && Array.isArray(input.rows)) {
            return { headers: input.headers.slice(), rows: input.rows, format: input.format || 'table' };
        }
        const text = String(input || '').replace(/^\uFEFF/, '');
        const trimmed = text.trim();
        if (!trimmed) return { headers: [], rows: [], format: 'empty' };
        if (trimmed.startsWith('[') || trimmed.startsWith('{')) return parseJsonRecords(trimmed);
        const parsed = parseDelimitedRecords(text);
        return { ...parsed, format: parsed.delimiter === '\t' ? 'tsv' : 'delimited' };
    }

    // Header classification: E-mail, WhatsApp, Contact Number, DOB,
    // Created, Salary etc. all resolve to their cleaning rule.
    function headerKind(header) {
        const h = String(header || '').toLowerCase();
        const compact = h.replace(/[^a-z0-9]/g, '');
        if (compact.includes('email') || compact === 'mail' || compact.endsWith('mailaddress')) return 'email';
        if (/^(phone|phonenumber|mobile|mobilenumber|tel|telephone|whatsapp|whatsappnumber|contactnumber|contactno|cell|cellphone|msisdn)$/.test(compact)
            || compact.includes('phone') || compact.includes('whatsapp')) return 'phone';
        if (compact.includes('date') || compact === 'dob' || compact.includes('dateofbirth')
            || compact.startsWith('created') || compact.startsWith('updated')
            || compact.includes('timestamp') || compact.includes('birth')) return 'date';
        if (/(amount|price|budget|salary|revenue|cost|total|value|deal|income|payment|balance|fee|rate)/.test(compact)) return 'money';
        if (/(name|customer|client|person|owner|contactname|fullname)/.test(compact)) return 'name';
        return 'text';
    }

    // Strict E.164 (no spaces). Extensions are preserved separately: +1... x123
    const DATA_PHONE_REGIONS = { international: null, us: '1', uk: '44', uae: '971', pk: '92', au: '61' };
    function normalizePhoneE164(value, region) {
        let raw = normalizeDigits(String(value || '')).trim();
        if (!raw) return { value: raw, reason: null };
        let extension = '';
        const extMatch = raw.match(/^(.*?)[\s,;]*(?:ext\.?|extension|x|#)\s*(\d{1,6})$/i);
        if (extMatch && /\d/.test(extMatch[1])) {
            raw = extMatch[1].trim();
            extension = ` x${extMatch[2]}`;
        }
        const digits = raw.replace(/\D/g, '');
        const preset = Object.prototype.hasOwnProperty.call(DATA_PHONE_REGIONS, region) ? region : 'international';
        const done = (intl) => ({ value: `+${intl}${extension}`, reason: null });
        let intl = null;
        if (raw.startsWith('+')) intl = digits;
        else if (digits.startsWith('00') && digits.length > 9) intl = digits.slice(2);
        else if (!digits.startsWith('0') && digits.length >= 11 && digits.length <= 15) intl = digits;
        if (intl) {
            if (intl.length >= 7 && intl.length <= 15 && !intl.startsWith('0')) return done(intl);
            return { value: String(value).trim(), reason: 'Invalid international phone number — kept original for review' };
        }
        if (digits.length === 10 && /^(?:\([2-9]\d{2}\)\s*|[2-9]\d{2}[-. ])[2-9]\d{2}[-. ]\d{4}$/.test(raw)) {
            return done(`1${digits}`);
        }
        if ((preset === 'pk' || preset === 'international') && /^03\d{9}$/.test(digits)) return done(`92${digits.slice(1)}`);
        if (preset === 'uk' && /^07\d{9}$/.test(digits)) return done(`44${digits.slice(1)}`);
        if (preset === 'uae' && /^05\d{8}$/.test(digits)) return done(`971${digits.slice(1)}`);
        if (preset === 'au' && /^04\d{8}$/.test(digits)) return done(`61${digits.slice(1)}`);
        if (preset === 'us' && digits.length === 10 && /^[2-9]\d{9}$/.test(digits)) return done(`1${digits}`);
        const original = String(value).trim();
        if (digits.length === 0) return { value: original, reason: 'Invalid phone number (no digits) — kept original for review' };
        if (digits.length < 10) return { value: original, reason: 'Incomplete phone number (<10 digits) — kept original for review' };
        if (digits.startsWith('0')) return { value: original, reason: 'Local trunk-0 number — select a phone region preset or use +country code (kept original for review)' };
        return { value: original, reason: 'Ambiguous phone number (no country code) — kept original for review' };
    }

    const MONTH_NAMES = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
        january: 1, february: 2, march: 3, april: 4, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12 };
    const DATE_PRESET_LABEL = { iso: 'ISO (YYYY-MM-DD)', us: 'US (MM/DD/YYYY)', eu: 'Regional (DD/MM/YYYY)' };

    function normalizeDateValue(value, format) {
        const original = String(value || '').trim();
        const raw = normalizeDigits(original);
        const fmt = ['iso', 'us', 'eu'].includes(format) ? format : 'iso';
        const valid = (y, m, d) => {
            if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
            const dt = new Date(Date.UTC(y, m - 1, d));
            return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
        };
        const render = (y, m, d, time) => {
            const date = fmt === 'iso'
                ? `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
                : fmt === 'us'
                    ? `${String(m).padStart(2, '0')}/${String(d).padStart(2, '0')}/${y}`
                    : `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`;
            return time ? `${date} ${time}` : date;
        };
        const pivotYear = (yText) => {
            if (yText.length !== 2) return Number(yText);
            const y = Number(yText);
            return y <= 69 ? 2000 + y : 1900 + y; // 00-69 -> 2000s, 70-99 -> 1900s
        };
        const invalid = () => ({ value: original, reason: `Invalid calendar date (${original}) under the ${DATE_PRESET_LABEL[fmt]} preset — kept original for review` });
        const finish = (y, m, d, time) => valid(y, m, d)
            ? { value: render(y, m, d, time), reason: null }
            : invalid();

        // Optional time part (datetime): 2026-03-15T10:30:00 / 15/03/2026 10:30
        let datePart = raw;
        let time = null;
        const timeMatch = raw.match(/^(.*?)[T ](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/);
        if (timeMatch && /\d/.test(timeMatch[1])) {
            datePart = timeMatch[1].trim();
            const hh = Number(timeMatch[2]);
            if (hh > 23 || Number(timeMatch[3]) > 59) return invalid();
            time = `${String(hh).padStart(2, '0')}:${timeMatch[3]}${timeMatch[4] ? ':' + timeMatch[4] : ''}`;
        }

        const iso = datePart.match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/);
        if (iso) return finish(Number(iso[1]), Number(iso[2]), Number(iso[3]), time);

        // Month names: 15 Mar 2026 / March 15, 2026 / 15-March-26
        const monthName = datePart.match(/^(?:(\d{1,2})[\s-]+)?([A-Za-z]{3,9})\.?(?:[\s-]+(\d{1,2})(?:st|nd|rd|th)?)?,?[\s-]+(\d{2,4})$/);
        if (monthName && MONTH_NAMES[monthName[2].toLowerCase()]) {
            const d = Number(monthName[1] || monthName[3]);
            if (d) return finish(pivotYear(monthName[4]), MONTH_NAMES[monthName[2].toLowerCase()], d, time);
        }

        // Excel serial (e.g. from XLSX date cells): 30000..60000 only.
        if (/^\d{5}(\.\d+)?$/.test(datePart)) {
            const serial = Math.floor(Number(datePart));
            if (serial >= 30000 && serial <= 60000) {
                const dt = new Date(Date.UTC(1899, 11, 30) + serial * 86400000);
                return finish(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate(), time);
            }
        }

        const slash = datePart.match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2,4})$/);
        if (!slash) return { value: original, reason: `Unrecognized date format (${original}) — kept original for review` };
        const a = Number(slash[1]);
        const b = Number(slash[2]);
        const y = pivotYear(slash[3]);
        if (a === 0 || b === 0 || (a > 12 && b > 12)) return invalid();
        if (fmt === 'us') return finish(y, a, b, time);
        if (fmt === 'eu') return finish(y, b, a, time);
        // ISO preset: only convert when the order is unambiguous.
        if (a > 12) return finish(y, b, a, time);
        if (b > 12) return finish(y, a, b, time);
        if (a === b) return finish(y, a, b, time);
        return { value: original, reason: `Ambiguous date (${original}) — the ${DATE_PRESET_LABEL[fmt]} preset is selected, which does not say whether this is DD/MM or MM/DD. Choose the US or Regional preset to normalize it (kept original for review)` };
    }

    // Money: $ € £ ¥ ₹ and PKR/Rs/USD/EUR/GBP/AED/INR codes, thousands
    // commas, (1,200) accounting negatives. Returns null when not numeric.
    function parseMoneyValue(value) {
        let text = normalizeDigits(String(value || '')).trim();
        if (!text) return null;
        let negative = false;
        if (/^\(.*\)$/.test(text)) { negative = true; text = text.slice(1, -1).trim(); }
        const hadMarker = /[$€£¥₹]|\b(PKR|USD|EUR|GBP|AED|INR|Rs\.?)\b/i.test(text);
        text = text.replace(/[$€£¥₹]/g, '')
            .replace(/\b(PKR|USD|EUR|GBP|AED|INR|Rs\.?)\b/gi, '')
            .replace(/[\s,]/g, '')
            .trim();
        if (!/^[+-]?\d+(\.\d+)?$/.test(text)) return null;
        const num = Number(text) * (negative ? -1 : 1);
        return { value: String(num), num, hadMarker };
    }

    function applyCaseTransform(value, mode) {
        const text = String(value ?? '');
        if (mode === 'upper') return text.toUpperCase();
        if (mode === 'lower') return text.toLowerCase();
        if (mode === 'title') {
            return text.toLowerCase().replace(/(^|[\s\-'])(\p{L})/gu, (_, sep, ch) => sep + ch.toUpperCase());
        }
        return text;
    }

    function levenshtein(a, b) {
        if (Math.abs(a.length - b.length) > 3) return 99;
        let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
        for (let i = 1; i <= a.length; i++) {
            const cur = [i];
            for (let j = 1; j <= b.length; j++) {
                cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
            }
            prev = cur;
        }
        return prev[b.length];
    }

    function resolveDedupColumn(headers, dedupKey) {
        if (!dedupKey) return -1;
        const wanted = String(dedupKey).trim().toLowerCase();
        let idx = headers.findIndex(h => h.trim().toLowerCase() === wanted);
        if (idx !== -1) return idx;
        const wantedKind = headerKind(dedupKey);
        if (['email', 'phone', 'name'].includes(wantedKind)) {
            idx = headers.findIndex(h => headerKind(h) === wantedKind);
        }
        return idx;
    }

    // Incremental cleaner: the UI feeds row chunks (progress + cancel);
    // cleanDatasetLocally() runs it synchronously. Counters/anomalies of a
    // purged duplicate never inflate the kept-rows summary.
    function createCleaner(headers, operations = {}, dedupKey = 'Email') {
        const kinds = headers.map(headerKind);
        const warnings = [];
        const dedupEnabled = operations.deduplicate !== false;
        const dedupColIndex = dedupEnabled ? resolveDedupColumn(headers, dedupKey) : -1;
        if (dedupEnabled && dedupColIndex === -1) {
            warnings.push(`Deduplicate column "${dedupKey}" was not found in this dataset (${headers.join(', ')}) — deduplication was skipped and no rows were removed. Pick an existing column and clean again.`);
        }
        let findReplace = null;
        if (operations.findReplace && operations.findReplace.find) {
            const fr = operations.findReplace;
            try {
                findReplace = {
                    regex: fr.regex ? new RegExp(fr.find, fr.caseSensitive ? 'g' : 'gi') : null,
                    find: String(fr.find),
                    replace: String(fr.replace ?? ''),
                    caseSensitive: !!fr.caseSensitive,
                    column: fr.column || null
                };
            } catch (err) {
                warnings.push(`Find/replace pattern is not a valid regular expression (${err.message}) — it was not applied.`);
            }
        }

        const state = {
            records: [], removedRecords: [], anomalies: [],
            originalCount: 0, duplicatesRemoved: 0, emailsCleaned: 0,
            datesFixed: 0, phonesFormatted: 0, cellsChanged: 0, findReplaceCount: 0,
            seen: new Map(), fuzzyBuckets: new Map(), fuzzyComparisons: 0, fuzzyTruncated: false
        };

        function processRow(cols, rowIndex) {
            state.originalCount++;
            const rowNumber = rowIndex + 2;
            const record = {};
            const localAnomalies = [];
            let emails = 0, dates = 0, phones = 0, changed = 0, replacements = 0;

            headers.forEach((h, colIdx) => {
                const kind = kinds[colIdx];
                const rawCell = cols[colIdx] ?? '';
                let val = String(rawCell);

                if (operations.cleanWhitespace !== false) {
                    // Trim + collapse spaces/tabs; quoted newlines survive.
                    val = val.replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ')
                        .replace(/ ?\n ?/g, '\n').trim();
                }

                if (findReplace && (!findReplace.column || findReplace.column === h) && val) {
                    const before = val;
                    if (findReplace.regex) {
                        val = val.replace(findReplace.regex, () => { replacements++; return findReplace.replace; });
                    } else if (findReplace.caseSensitive) {
                        const parts = val.split(findReplace.find);
                        replacements += parts.length - 1;
                        val = parts.join(findReplace.replace);
                    } else {
                        const escaped = findReplace.find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                        val = val.replace(new RegExp(escaped, 'gi'), () => { replacements++; return findReplace.replace; });
                    }
                    if (val === before) replacements = replacements; // count kept for reporting
                }

                if (kind === 'name' && operations.caseTransform && operations.caseTransform !== 'none' && val) {
                    val = applyCaseTransform(val, operations.caseTransform);
                }

                if (kind === 'email' && val.trim()) {
                    const candidate = val.replace(/\s+/g, '').replace(/,([a-zA-Z]{2,})$/, '.$1').toLowerCase();
                    const isValid = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(candidate);
                    if (!isValid) {
                        // Flagged regardless of the Normalize Emails toggle.
                        if (operations.detectAnomalies !== false) {
                            localAnomalies.push({ row: rowNumber, column: h, value: val.trim(), reason: 'Invalid email — kept for review' });
                        }
                    } else if (operations.normalizeEmails !== false) {
                        if (candidate !== val) emails++; // counted once, only when valid + changed
                        val = candidate;
                    }
                }

                if (kind === 'phone' && operations.formatPhones !== false && val.trim()) {
                    const phone = normalizePhoneE164(val, operations.phoneRegion);
                    if (phone.value !== val.trim()) phones++;
                    val = phone.value;
                    if (phone.reason && operations.detectAnomalies !== false) {
                        localAnomalies.push({ row: rowNumber, column: h, value: val, reason: phone.reason });
                    }
                }

                if (kind === 'date' && operations.normalizeDates !== false && val.trim()) {
                    const date = normalizeDateValue(val, operations.dateFormat);
                    if (date.value !== val.trim()) dates++;
                    val = date.value;
                    if (date.reason && operations.detectAnomalies !== false) {
                        localAnomalies.push({ row: rowNumber, column: h, value: val, reason: date.reason });
                    }
                }

                if (kind === 'money' && val.trim()) {
                    const money = parseMoneyValue(val);
                    if (!money) {
                        if (operations.detectAnomalies !== false) {
                            localAnomalies.push({ row: rowNumber, column: h, value: val.trim(), reason: 'Non-numeric monetary value flagged for review' });
                        }
                    } else {
                        if (money.hadMarker || /,/.test(val)) val = money.value;
                        if (money.num < 0 && operations.detectAnomalies !== false) {
                            localAnomalies.push({ row: rowNumber, column: h, value: val.trim(), reason: 'Negative monetary value (kept — verify it is intended)' });
                        }
                    }
                }

                if (!val.trim() && operations.detectAnomalies !== false) {
                    localAnomalies.push({ row: rowNumber, column: h, value: '', reason: 'Empty cell — missing value' });
                }

                if (val !== String(rawCell)) changed++;
                record[h] = val;
            });

            if (dedupEnabled && dedupColIndex !== -1) {
                const keyHeader = headers[dedupColIndex];
                const key = String(record[keyHeader] ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
                if (key) {
                    let duplicateOf = state.seen.get(key);
                    let fuzzy = false;
                    if (duplicateOf === undefined && operations.fuzzyDedupe) {
                        const compactKey = key.replace(/[^a-z0-9@.]/g, '');
                        const bucketId = compactKey.slice(0, 2);
                        const bucket = state.fuzzyBuckets.get(bucketId) || [];
                        for (const entry of bucket) {
                            if (state.fuzzyComparisons > 2000000) { state.fuzzyTruncated = true; break; }
                            state.fuzzyComparisons++;
                            const a = compactKey, b = entry.compact;
                            const tokenSort = s => s.split(/[^a-z0-9]+/).filter(Boolean).sort().join(' ');
                            const similar = tokenSort(key) === tokenSort(entry.key)
                                || (Math.max(a.length, b.length) >= 5
                                    && 1 - levenshtein(a, b) / Math.max(a.length, b.length) >= 0.88);
                            if (similar) { duplicateOf = entry.rowNumber; fuzzy = true; break; }
                        }
                        if (duplicateOf === undefined) {
                            bucket.push({ compact: compactKey, key, rowNumber });
                            state.fuzzyBuckets.set(bucketId, bucket);
                        }
                    }
                    if (duplicateOf !== undefined) {
                        state.duplicatesRemoved++;
                        state.removedRecords.push({
                            record, row: rowNumber, keptRow: duplicateOf,
                            reason: fuzzy
                                ? `Fuzzy duplicate of row ${duplicateOf} on "${keyHeader}"`
                                : `Exact duplicate of row ${duplicateOf} on "${keyHeader}"`
                        });
                        return;
                    }
                    state.seen.set(key, rowNumber);
                }
            }

            state.records.push(record);
            state.anomalies.push(...localAnomalies);
            state.emailsCleaned += emails;
            state.datesFixed += dates;
            state.phonesFormatted += phones;
            state.cellsChanged += changed;
            state.findReplaceCount += replacements;
        }

        function finish() {
            if (state.fuzzyTruncated) {
                warnings.push('Fuzzy deduplication hit its comparison safety limit on this large dataset — some near-duplicates may remain. Exact deduplication still ran fully.');
            }
            const summary = {
                originalCount: state.originalCount,
                cleanedCount: state.records.length,
                duplicatesRemoved: state.duplicatesRemoved,
                emailsCleaned: state.emailsCleaned,
                datesFixed: state.datesFixed,
                phonesFormatted: state.phonesFormatted,
                cellsChanged: state.cellsChanged,
                findReplaceCount: state.findReplaceCount,
                anomaliesDetected: state.anomalies.length
            };
            return {
                records: state.records,
                headers: headers.slice(),
                removedRecords: state.removedRecords,
                anomalies: state.anomalies,
                warnings,
                summary,
                quality: buildQualityProfile(headers, state.records, state.anomalies, summary)
            };
        }
        return { processRow, finish, warnings };
    }

    // Quality profile with a documented, reproducible score formula:
    // score = clamp(100 - 0.5*missing% - 1.0*invalid% - 0.5*duplicate%, 0, 100)
    function buildQualityProfile(headers, records, anomalies, summary) {
        const totalCells = Math.max(1, headers.length * records.length);
        let missingCells = 0;
        const perColumn = headers.map(h => {
            let missing = 0;
            const unique = new Set();
            let numeric = 0, filled = 0;
            for (const rec of records) {
                const v = String(rec[h] ?? '');
                if (!v.trim()) missing++;
                else {
                    filled++;
                    unique.add(v);
                    if (/^[+-]?\d+(\.\d+)?$/.test(v.trim())) numeric++;
                }
            }
            missingCells += missing;
            const kind = headerKind(h);
            const type = filled === 0 ? 'empty'
                : kind !== 'text' && kind !== 'name' ? kind
                : numeric === filled ? 'number' : 'text';
            return {
                column: h, type, missing,
                missingPct: records.length ? +(missing / records.length * 100).toFixed(1) : 0,
                unique: unique.size,
                invalid: anomalies.filter(a => a.column === h && a.value !== '').length
            };
        });
        const invalidCells = anomalies.filter(a => a.value !== '').length;
        const missingPct = missingCells / totalCells * 100;
        const invalidPct = invalidCells / totalCells * 100;
        const duplicatePct = summary.originalCount ? summary.duplicatesRemoved / summary.originalCount * 100 : 0;
        const score = Math.max(0, Math.min(100, Math.round(100 - 0.5 * missingPct - 1.0 * invalidPct - 0.5 * duplicatePct)));
        return {
            score,
            formula: '100 − 0.5×missing% − 1.0×invalid% − 0.5×duplicate% (clamped 0–100)',
            missingCells, invalidCells,
            missingPct: +missingPct.toFixed(1),
            invalidPct: +invalidPct.toFixed(1),
            duplicatePct: +duplicatePct.toFixed(1),
            perColumn
        };
    }

    function cleanDatasetLocally(input, operations = {}, dedupKey = 'Email') {
        let table;
        try {
            table = parseInput(input);
        } catch (err) {
            return {
                records: [], headers: [], removedRecords: [], anomalies: [],
                warnings: [], error: err.message,
                summary: { originalCount: 0, cleanedCount: 0, duplicatesRemoved: 0, emailsCleaned: 0, datesFixed: 0, phonesFormatted: 0, cellsChanged: 0, findReplaceCount: 0, anomaliesDetected: 0 },
                quality: null, format: 'invalid'
            };
        }
        if (!table.headers.length || !table.rows.length) {
            return {
                records: [], headers: table.headers, removedRecords: [], anomalies: [],
                warnings: [], error: table.headers.length ? 'Dataset has a header row but no data rows.' : 'No records could be parsed. Please check the format and try again.',
                summary: { originalCount: 0, cleanedCount: 0, duplicatesRemoved: 0, emailsCleaned: 0, datesFixed: 0, phonesFormatted: 0, cellsChanged: 0, findReplaceCount: 0, anomaliesDetected: 0 },
                quality: null, format: table.format
            };
        }
        const cleaner = createCleaner(table.headers, operations, dedupKey);
        table.rows.forEach((cols, i) => cleaner.processRow(cols, i));
        return { ...cleaner.finish(), format: table.format };
    }

    /* ---------- Export builders (pure) ---------- */

    function unionColumns(records, preferred) {
        const cols = [];
        for (const h of preferred || []) if (!cols.includes(h)) cols.push(h);
        for (const rec of records) for (const k of Object.keys(rec)) if (!cols.includes(k)) cols.push(k);
        return cols;
    }

    // Spreadsheet formula-injection guard that does not corrupt legitimate
    // negatives (-5), signed numbers, or phone numbers (+92 300 ...).
    function guardFormulaCell(value) {
        const text = String(value ?? '');
        const trimmed = text.trimStart();
        if (!/^[=+\-@]/.test(trimmed)) return text;
        if (/^[+-]?\d+(\.\d+)?$/.test(trimmed)) return text; // plain number
        if (/^\+\d[\d\s().-]*$/.test(trimmed)) return text; // phone-like
        if (/^[=+\-@][\d\s]/.test(trimmed) && !/[A-Za-z(]/.test(trimmed)) return text;
        return `'${text}`;
    }

    function buildDelimited(records, headers, delimiter) {
        const cols = unionColumns(records, headers);
        const cell = (v) => {
            const text = guardFormulaCell(v);
            const needsQuote = text.includes(delimiter) || text.includes('"')
                || text.includes('\n') || text.includes('\r') || text.includes('\t')
                || text !== text.trim();
            return needsQuote ? `"${text.replace(/"/g, '""')}"` : text;
        };
        const lines = [cols.map(cell).join(delimiter)];
        for (const rec of records) lines.push(cols.map(c => cell(rec[c] ?? '')).join(delimiter));
        return lines.join('\r\n');
    }
    const buildCsv = (records, headers) => '\uFEFF' + buildDelimited(records, headers, ',');
    // TSV quoting preserves embedded tabs/newlines instead of destroying them.
    const buildTsv = (records, headers) => buildDelimited(records, headers, '\t');

    function buildAnomaliesCsv(anomalies) {
        return buildCsv((anomalies || []).map(a => ({
            Row: a.row, Column: a.column, Value: a.value, Reason: a.reason
        })), ['Row', 'Column', 'Value', 'Reason']);
    }

    function buildRemovedCsv(removedRecords, headers) {
        const records = (removedRecords || []).map(r => ({
            Removed_Row: r.row, Kept_Row: r.keptRow, Reason: r.reason, ...r.record
        }));
        return buildCsv(records, ['Removed_Row', 'Kept_Row', 'Reason', ...(headers || [])]);
    }

    function buildQualityReport(result) {
        const s = result.summary || {};
        const q = result.quality;
        const lines = [
            'JEVEXA Data Management — Quality Report',
            `Generated: ${new Date().toISOString()}`,
            'Processing: Runs in your browser — free. Nothing was uploaded or archived.',
            '',
            `Original rows: ${s.originalCount ?? 0}`,
            `Cleaned rows: ${s.cleanedCount ?? 0}`,
            `Duplicates removed: ${s.duplicatesRemoved ?? 0}`,
            `Emails normalized: ${s.emailsCleaned ?? 0}`,
            `Dates standardized: ${s.datesFixed ?? 0}`,
            `Phones formatted (E.164): ${s.phonesFormatted ?? 0}`,
            `Cells changed: ${s.cellsChanged ?? 0}`,
            `Anomalies flagged: ${s.anomaliesDetected ?? 0}`,
            ''
        ];
        if (q) {
            lines.push(
                `Quality score: ${q.score}/100`,
                `Formula: ${q.formula}`,
                `Missing cells: ${q.missingCells} (${q.missingPct}%)`,
                `Invalid flagged cells: ${q.invalidCells} (${q.invalidPct}%)`,
                `Duplicate rows: ${q.duplicatePct}% of original`,
                '',
                'Per-column profile (column | type | missing | missing% | unique | invalid):',
                ...q.perColumn.map(c => `${c.column} | ${c.type} | ${c.missing} | ${c.missingPct}% | ${c.unique} | ${c.invalid}`),
                ''
            );
        }
        if (result.warnings?.length) lines.push('Warnings:', ...result.warnings.map(w => `- ${w}`), '');
        if (result.anomalies?.length) {
            lines.push('Anomalies (row | column | value | reason):',
                ...result.anomalies.map(a => `${a.row} | ${a.column} | ${a.value || '(empty)'} | ${a.reason}`));
        }
        return lines.join('\n');
    }

    /* ---------- Minimal XLSX writer (stored zip, CRC32) ---------- */

    const CRC_TABLE = (() => {
        const table = new Int32Array(256);
        for (let n = 0; n < 256; n++) {
            let c = n;
            for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
            table[n] = c;
        }
        return table;
    })();
    function crc32(bytes) {
        let crc = 0xFFFFFFFF;
        for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
        return (crc ^ 0xFFFFFFFF) >>> 0;
    }

    function zipStore(entries) {
        const encoder = new TextEncoder();
        const chunks = [];
        const central = [];
        let offset = 0;
        for (const { name, data } of entries) {
            const nameBytes = encoder.encode(name);
            const crc = crc32(data);
            const local = new DataView(new ArrayBuffer(30));
            local.setUint32(0, 0x04034b50, true);
            local.setUint16(4, 20, true);
            local.setUint16(6, 0x0800, true); // UTF-8 names
            local.setUint16(8, 0, true); // stored
            local.setUint16(10, 0, true);
            local.setUint16(12, 0x21, true); // 1980-01-01
            local.setUint32(14, crc, true);
            local.setUint32(18, data.length, true);
            local.setUint32(22, data.length, true);
            local.setUint16(26, nameBytes.length, true);
            chunks.push(new Uint8Array(local.buffer), nameBytes, data);

            const cen = new DataView(new ArrayBuffer(46));
            cen.setUint32(0, 0x02014b50, true);
            cen.setUint16(4, 20, true);
            cen.setUint16(6, 20, true);
            cen.setUint16(8, 0x0800, true);
            cen.setUint16(10, 0, true);
            cen.setUint16(12, 0, true);
            cen.setUint16(14, 0x21, true);
            cen.setUint32(16, crc, true);
            cen.setUint32(20, data.length, true);
            cen.setUint32(24, data.length, true);
            cen.setUint16(28, nameBytes.length, true);
            cen.setUint32(42, offset, true);
            central.push(new Uint8Array(cen.buffer), nameBytes);
            offset += 30 + nameBytes.length + data.length;
        }
        const centralSize = central.reduce((n, c) => n + c.length, 0);
        const end = new DataView(new ArrayBuffer(22));
        end.setUint32(0, 0x06054b50, true);
        end.setUint16(8, entries.length, true);
        end.setUint16(10, entries.length, true);
        end.setUint32(12, centralSize, true);
        end.setUint32(16, offset, true);
        const all = [...chunks, ...central, new Uint8Array(end.buffer)];
        const out = new Uint8Array(all.reduce((n, c) => n + c.length, 0));
        let pos = 0;
        for (const chunk of all) { out.set(chunk, pos); pos += chunk.length; }
        return out;
    }

    const escapeXml = (s) => String(s ?? '').replace(/[<>&"']/g,
        c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c])
        .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');

    function columnLetters(index) {
        let n = index + 1;
        let letters = '';
        while (n > 0) { const rem = (n - 1) % 26; letters = String.fromCharCode(65 + rem) + letters; n = Math.floor((n - 1) / 26); }
        return letters;
    }

    function buildXlsxBytes(records, headers) {
        const cols = unionColumns(records, headers);
        const encoder = new TextEncoder();
        const cellXml = (value, colIdx, rowIdx) => {
            const ref = `${columnLetters(colIdx)}${rowIdx}`;
            const text = String(value ?? '');
            // Canonical numbers stay numeric; phones/leading zeros stay text.
            if (/^-?(0|[1-9]\d*)(\.\d+)?$/.test(text)) return `<c r="${ref}"><v>${text}</v></c>`;
            if (!text) return `<c r="${ref}"/>`;
            return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`;
        };
        const rowsXml = [cols, ...records.map(r => cols.map(c => r[c] ?? ''))]
            .map((cells, i) => `<row r="${i + 1}">${cells.map((v, j) => cellXml(v, j, i + 1)).join('')}</row>`)
            .join('');
        const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml}</sheetData></worksheet>`;
        const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Cleaned" sheetId="1" r:id="rId1"/></sheets></workbook>`;
        const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`;
        const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
        const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`;
        return zipStore([
            { name: '[Content_Types].xml', data: encoder.encode(contentTypes) },
            { name: '_rels/.rels', data: encoder.encode(rootRels) },
            { name: 'xl/workbook.xml', data: encoder.encode(workbook) },
            { name: 'xl/_rels/workbook.xml.rels', data: encoder.encode(workbookRels) },
            { name: 'xl/worksheets/sheet1.xml', data: encoder.encode(sheet) }
        ]);
    }

    /* ---------- Minimal XLSX reader (first sheet) ---------- */

    function decodeXmlEntities(text) {
        return String(text)
            .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
            .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
            .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
            .replace(/&apos;/g, "'").replace(/&amp;/g, '&');
    }

    async function unzipEntries(arrayBuffer) {
        const bytes = new Uint8Array(arrayBuffer);
        const view = new DataView(arrayBuffer);
        // Find End Of Central Directory (scan last 64KiB).
        let eocd = -1;
        for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65558); i--) {
            if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
        }
        if (eocd === -1) throw new Error('This .xlsx file could not be read (not a valid XLSX/ZIP file). Export it as CSV from Excel and try again.');
        const count = view.getUint16(eocd + 10, true);
        let pos = view.getUint32(eocd + 16, true);
        const decoder = new TextDecoder('utf-8');
        const entries = new Map();
        for (let n = 0; n < count; n++) {
            if (view.getUint32(pos, true) !== 0x02014b50) break;
            const method = view.getUint16(pos + 10, true);
            const compressedSize = view.getUint32(pos + 20, true);
            const nameLen = view.getUint16(pos + 28, true);
            const extraLen = view.getUint16(pos + 30, true);
            const commentLen = view.getUint16(pos + 32, true);
            const localOffset = view.getUint32(pos + 42, true);
            const name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
            entries.set(name, { method, compressedSize, localOffset });
            pos += 46 + nameLen + extraLen + commentLen;
        }
        return {
            names: [...entries.keys()],
            async read(name) {
                const entry = entries.get(name);
                if (!entry) return null;
                const localNameLen = view.getUint16(entry.localOffset + 26, true);
                const localExtraLen = view.getUint16(entry.localOffset + 28, true);
                const start = entry.localOffset + 30 + localNameLen + localExtraLen;
                const data = bytes.subarray(start, start + entry.compressedSize);
                if (entry.method === 0) return data.slice();
                if (entry.method === 8) {
                    if (typeof DecompressionStream === 'undefined') {
                        throw new Error('This browser cannot decompress XLSX files. Export the sheet as CSV from Excel and upload that instead.');
                    }
                    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
                    return new Uint8Array(await new Response(stream).arrayBuffer());
                }
                throw new Error('This .xlsx file uses an unsupported compression method. Export it as CSV from Excel and try again.');
            }
        };
    }

    // First worksheet only; shared strings, inline strings, numbers,
    // booleans and sparse cells supported. Date cells arrive as Excel
    // serial numbers, which the date cleaner converts.
    async function parseXlsx(arrayBuffer) {
        const zip = await unzipEntries(arrayBuffer);
        const decoder = new TextDecoder('utf-8');
        const readText = async (name) => {
            const data = await zip.read(name);
            return data ? decoder.decode(data) : null;
        };
        let sheetPath = 'xl/worksheets/sheet1.xml';
        const workbookXml = await readText('xl/workbook.xml');
        const relsXml = await readText('xl/_rels/workbook.xml.rels');
        if (workbookXml && relsXml) {
            const firstSheet = workbookXml.match(/<sheet[^>]*r:id="([^"]+)"/);
            if (firstSheet) {
                const rel = relsXml.match(new RegExp(`<Relationship[^>]*Id="${firstSheet[1]}"[^>]*Target="([^"]+)"`))
                    || relsXml.match(new RegExp(`<Relationship[^>]*Target="([^"]+)"[^>]*Id="${firstSheet[1]}"`));
                if (rel) sheetPath = rel[1].startsWith('/') ? rel[1].slice(1) : `xl/${rel[1].replace(/^\.\//, '')}`;
            }
        }
        if (!zip.names.includes(sheetPath)) {
            sheetPath = zip.names.find(n => /^xl\/worksheets\/[^/]+\.xml$/.test(n)) || sheetPath;
        }
        const sheetXml = await readText(sheetPath);
        if (!sheetXml) throw new Error('This .xlsx file has no readable worksheet. Export it as CSV from Excel and try again.');

        const sharedStrings = [];
        const sharedXml = await readText('xl/sharedStrings.xml');
        if (sharedXml) {
            for (const si of sharedXml.matchAll(/<si>([\s\S]*?)<\/si>/g)) {
                sharedStrings.push([...si[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)]
                    .map(m => decodeXmlEntities(m[1])).join(''));
            }
        }

        const rawRows = [];
        for (const rowMatch of sheetXml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
            const cells = [];
            for (const cellMatch of rowMatch[1].matchAll(/<c\s+([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
                const attrs = cellMatch[1];
                const inner = cellMatch[2] || '';
                const ref = (attrs.match(/\br="([A-Z]+)\d+"/) || [])[1];
                let colIdx = cells.length;
                if (ref) {
                    colIdx = 0;
                    for (const ch of ref) colIdx = colIdx * 26 + (ch.charCodeAt(0) - 64);
                    colIdx -= 1;
                }
                const type = (attrs.match(/\bt="([^"]+)"/) || [])[1] || 'n';
                let value = '';
                if (type === 's') {
                    const idx = Number((inner.match(/<v>([\s\S]*?)<\/v>/) || [])[1]);
                    value = sharedStrings[idx] ?? '';
                } else if (type === 'inlineStr') {
                    value = [...inner.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)]
                        .map(m => decodeXmlEntities(m[1])).join('');
                } else if (type === 'b') {
                    value = /<v>1<\/v>/.test(inner) ? 'TRUE' : 'FALSE';
                } else if (type === 'e') {
                    value = decodeXmlEntities((inner.match(/<v>([\s\S]*?)<\/v>/) || [])[1] || '');
                } else {
                    const v = (inner.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
                    value = v === undefined ? '' : decodeXmlEntities(v);
                }
                while (cells.length < colIdx) cells.push('');
                cells[colIdx] = value;
            }
            rawRows.push(cells);
        }
        const { headers, rows } = normalizeTable(rawRows.filter(r => r.some(c => String(c).trim() !== '')));
        return { headers, rows, format: 'xlsx' };
    }

    // UTF-8 / UTF-16LE / UTF-16BE (BOM or Excel-style NUL pattern) decoding.
    function decodeTextBytes(arrayBuffer) {
        const bytes = new Uint8Array(arrayBuffer);
        if (bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) return new TextDecoder('utf-8').decode(bytes);
        if (bytes[0] === 0xFF && bytes[1] === 0xFE) return new TextDecoder('utf-16le').decode(bytes);
        if (bytes[0] === 0xFE && bytes[1] === 0xFF) return new TextDecoder('utf-16be').decode(bytes);
        let oddZeros = 0, evenZeros = 0;
        const sample = Math.min(bytes.length, 4096);
        for (let i = 0; i < sample; i++) if (bytes[i] === 0) { if (i % 2) oddZeros++; else evenZeros++; }
        if (oddZeros > sample / 8 && evenZeros === 0) return new TextDecoder('utf-16le').decode(bytes);
        if (evenZeros > sample / 8 && oddZeros === 0) return new TextDecoder('utf-16be').decode(bytes);
        try {
            return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        } catch (_) {
            return new TextDecoder('windows-1252').decode(bytes);
        }
    }

    /* ===================== UI ===================== */

    const state = {
        cleanedRecords: [],
        headers: [],
        removedRecords: [],
        anomalies: [],
        warnings: [],
        summary: null,
        quality: null,
        activeTab: 'cleaned',
        isProcessing: false,
        cancelRequested: false,
        page: 0,
        pageSize: 200,
        searchQuery: '',
        sortColumn: null,
        sortDirection: 1,
        lastCleanSignature: null,
        lastLoadedValue: '',
        undoStack: [],
        redoStack: [],
        transformations: []
    };

    const $ = (id) => document.getElementById(id);
    const backBtn = $('dataBackToStudio');
    const closeBtn = $('dataWorkspaceClose');
    const pasteInput = $('dataPasteInput');
    const fileInput = $('dataFileInput');
    const presetSelect = $('dataPresetSelect');
    const processBtn = $('dataProcessBtn');
    const statusEl = $('dataStatus');
    const opDedup = $('dataOpDedup');
    const opWhitespace = $('dataOpWhitespace');
    const opEmails = $('dataOpEmails');
    const opPhones = $('dataOpPhones');
    const opDates = $('dataOpDates');
    const opAnomalies = $('dataOpAnomalies');
    const dedupKeySelect = $('dataDedupKey');
    const phoneRegionSelect = $('dataPhoneRegion');
    const dateFormatSelect = $('dataDateFormat');
    const countOriginalEl = $('dataCountOriginal');
    const countCleanedEl = $('dataCountCleaned');
    const countDuplicatesEl = $('dataCountDuplicates');
    const countEmailsEl = $('dataCountEmails');
    const countDatesEl = $('dataCountDates');
    const countAnomaliesEl = $('dataCountAnomalies');
    const tabCleaned = $('dataTabCleaned');
    const tabRaw = $('dataTabRaw');
    const tabAnomalies = $('dataTabAnomalies');
    const paneCleaned = $('dataPaneCleaned');
    const paneRaw = $('dataPaneRaw');
    const paneAnomalies = $('dataPaneAnomalies');
    const cleanedTableHead = $('dataCleanedTableHead');
    const cleanedTableBody = $('dataCleanedTableBody');
    const rawTableView = $('dataRawTableView');
    const anomaliesListEl = $('dataAnomaliesList');
    const downloadCsvBtn = $('dataDownloadCsvBtn');
    const downloadJsonBtn = $('dataDownloadJsonBtn');
    const copyClipboardBtn = $('dataCopyClipboardBtn');

    const MAX_INPUT_CHARS = 10000000;
    const MAX_ROWS = 250000;
    const MAX_FILE_BYTES = 15 * 1024 * 1024;
    const ui = {}; // dynamically created controls (coordinator may style/place)

    function escapeHtml(str) {
        if (str === null || str === undefined) return '';
        return String(str).replace(/[&<>"']/g, s => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[s]);
    }

    function setStatus(message, kind = 'info') {
        if (!statusEl) return;
        statusEl.textContent = message;
        statusEl.className = `data-status-msg ${kind}`;
    }

    // In-app confirmation / inline-edit dialog (zero native dialogs rule).
    // Resolves true/false for confirmations, or the entered string / null
    // when inputValue is provided. Escape/backdrop/Cancel resolve safely.
    function showDataDialog({ title, body, confirmLabel = 'Confirm', inputValue = null }) {
        return new Promise(resolve => {
            const returnFocus = document.activeElement;
            const wrap = document.createElement('div');
            wrap.className = 'crm-modal-backdrop open';
            wrap.innerHTML = `<div class="crm-modal-card glass" role="dialog" aria-modal="true" aria-labelledby="dataDialogTitle" style="max-width:440px;">
                <div class="crm-modal-header"><h3 id="dataDialogTitle">${escapeHtml(title)}</h3>
                <button type="button" class="crm-modal-close" data-data-dialog-cancel aria-label="Close dialog">\u00d7</button></div>
                <div style="padding:4px 2px;">
                <p style="font-size:13.5px;line-height:1.55;">${escapeHtml(body)}</p>
                ${inputValue !== null ? `<input type="text" class="crm-input" data-data-dialog-input value="${escapeHtml(inputValue)}" style="width:100%;margin:8px 0;" aria-label="${escapeHtml(title)}">` : ''}
                <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px;">
                    <button type="button" class="btn btn-outline btn-sm" data-data-dialog-cancel>Cancel</button>
                    <button type="button" class="btn btn-primary btn-sm" data-data-dialog-confirm>${escapeHtml(confirmLabel)}</button>
                </div></div></div>`;
            let settled = false;
            const done = value => {
                if (settled) return; settled = true;
                document.removeEventListener('keydown', onKey, true);
                wrap.remove();
                returnFocus?.focus?.();
                resolve(value);
            };
            const cancelValue = inputValue !== null ? null : false;
            const onKey = e => {
                if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(cancelValue); }
                if (e.key === 'Enter' && inputValue !== null && e.target?.hasAttribute?.('data-data-dialog-input')) {
                    e.preventDefault(); done(wrap.querySelector('[data-data-dialog-input]').value);
                }
            };
            wrap.addEventListener('click', e => { if (e.target === wrap) done(cancelValue); });
            wrap.querySelectorAll('[data-data-dialog-cancel]').forEach(btn =>
                btn.addEventListener('click', () => done(cancelValue)));
            wrap.querySelector('[data-data-dialog-confirm]').addEventListener('click', () =>
                done(inputValue !== null ? wrap.querySelector('[data-data-dialog-input]').value : true));
            document.addEventListener('keydown', onKey, true);
            (document.querySelector('#dataWorkspace') || document.body).appendChild(wrap);
            const input = wrap.querySelector('[data-data-dialog-input]');
            if (input) { input.focus(); input.select(); }
            else wrap.querySelector('[data-data-dialog-confirm]')?.focus();
        });
    }

    function el(tag, attrs = {}, text) {
        const node = document.createElement(tag);
        for (const [key, value] of Object.entries(attrs)) {
            if (key === 'class') node.className = value;
            else if (key === 'style') node.style.cssText = value;
            else node.setAttribute(key, value);
        }
        if (text !== undefined) node.textContent = text;
        return node;
    }

    function makeButton(id, label, title) {
        const btn = el('button', { type: 'button', id, class: 'btn btn-xs btn-outline data-flagship-btn', title: title || label }, label);
        return btn;
    }

    // Advanced operations + flagship toolbar/panels are created from JS so
    // they work with the current index.html; ids are stable for styling.
    function buildFlagshipUi() {
        if (ui.built) return;
        ui.built = true;
        if (fileInput) fileInput.setAttribute('accept', '.csv,.tsv,.txt,.json,.ndjson,.xlsx');

        // Local-first badge + dirty note + progress, next to Clean/status.
        if (processBtn?.parentNode) {
            ui.localBadge = el('p', { id: 'dataLocalBadge', class: 'data-local-badge', role: 'note' },
                `${t(STRINGS.localFree)} · 0 credits · ${t(STRINGS.localOnly)}`);
            processBtn.parentNode.insertBefore(ui.localBadge, processBtn);
        }
        if (statusEl?.parentNode) {
            ui.dirtyNote = el('p', { id: 'dataDirtyNote', class: 'data-dirty-note', role: 'status', hidden: '' });
            statusEl.parentNode.insertBefore(ui.dirtyNote, statusEl.nextSibling);
            ui.progressWrap = el('div', { id: 'dataProgressWrap', class: 'data-progress-wrap', hidden: '' });
            ui.progressBar = el('progress', { id: 'dataProgressBar', class: 'data-progress-bar', max: '100', value: '0' });
            ui.progressLabel = el('span', { id: 'dataProgressLabel', class: 'data-progress-label' });
            ui.cancelBtn = makeButton('dataCancelBtn', 'Cancel');
            ui.progressWrap.append(ui.progressBar, ui.progressLabel, ui.cancelBtn);
            statusEl.parentNode.insertBefore(ui.progressWrap, ui.dirtyNote.nextSibling);
            bindSafe(ui.cancelBtn, 'click', () => { state.cancelRequested = true; });
        }

        // Advanced ops: fuzzy dedupe, name case, find/replace.
        const opsBox = document.querySelector('#dataWorkspace .data-operations-box');
        if (opsBox) {
            const advanced = el('div', { id: 'dataAdvancedOps', class: 'data-advanced-ops' });
            const fuzzyLabel = el('label', { class: 'data-check-item' });
            ui.opFuzzy = el('input', { type: 'checkbox', id: 'dataOpFuzzyDedup' });
            fuzzyLabel.append(ui.opFuzzy, document.createTextNode(' Fuzzy duplicates (near-identical keys)'));
            const caseLabel = el('label', { for: 'dataCaseTransform' }, 'Name case: ');
            ui.caseSelect = el('select', { id: 'dataCaseTransform', class: 'crm-select' });
            [['none', 'Keep as-is'], ['title', 'Title Case'], ['upper', 'UPPERCASE'], ['lower', 'lowercase']]
                .forEach(([v, label]) => ui.caseSelect.append(el('option', { value: v }, label)));
            const frRow = el('div', { class: 'data-find-replace-row' });
            ui.findInput = el('input', { type: 'text', id: 'dataFindInput', class: 'data-text-input', placeholder: 'Find', 'aria-label': 'Find text' });
            ui.replaceInput = el('input', { type: 'text', id: 'dataReplaceInput', class: 'data-text-input', placeholder: 'Replace with', 'aria-label': 'Replace with' });
            const regexLabel = el('label', { class: 'data-check-item' });
            ui.findRegex = el('input', { type: 'checkbox', id: 'dataFindRegex' });
            regexLabel.append(ui.findRegex, document.createTextNode(' Regex'));
            ui.findApplyBtn = makeButton('dataFindReplaceBtn', 'Apply find/replace');
            frRow.append(ui.findInput, ui.replaceInput, regexLabel, ui.findApplyBtn);
            advanced.append(fuzzyLabel, caseLabel, ui.caseSelect, frRow);
            opsBox.appendChild(advanced);
        }

        // Results toolbar: search, sort, column ops, undo/redo, pager.
        if (paneCleaned?.parentNode) {
            const toolbar = el('div', { id: 'dataResultsToolbar', class: 'data-results-toolbar glass' });
            ui.searchInput = el('input', {
                type: 'search', id: 'dataSearchInput', class: 'data-text-input',
                placeholder: t(STRINGS.searchViewOnly), 'aria-label': t(STRINGS.searchViewOnly)
            });
            ui.columnSelect = el('select', { id: 'dataColumnSelect', class: 'crm-select', 'aria-label': 'Column for sort and column operations' });
            ui.sortAscBtn = makeButton('dataSortAscBtn', 'Sort A→Z');
            ui.sortDescBtn = makeButton('dataSortDescBtn', 'Sort Z→A');
            ui.renameColBtn = makeButton('dataRenameColumnBtn', 'Rename column');
            ui.deleteColBtn = makeButton('dataDeleteColumnBtn', 'Delete column');
            ui.moveColLeftBtn = makeButton('dataMoveColumnLeftBtn', '← Move');
            ui.moveColRightBtn = makeButton('dataMoveColumnRightBtn', 'Move →');
            ui.undoBtn = makeButton('dataUndoBtn', 'Undo');
            ui.redoBtn = makeButton('dataRedoBtn', 'Redo');
            toolbar.append(ui.searchInput, ui.columnSelect, ui.sortAscBtn, ui.sortDescBtn,
                ui.renameColBtn, ui.deleteColBtn, ui.moveColLeftBtn, ui.moveColRightBtn,
                ui.undoBtn, ui.redoBtn);
            paneCleaned.parentNode.insertBefore(toolbar, paneCleaned);

            ui.pager = el('div', { id: 'dataPager', class: 'data-pager' });
            ui.pagerPrev = makeButton('dataPagerPrevBtn', '← Prev');
            ui.pagerInfo = el('span', { id: 'dataPagerInfo', class: 'data-pager-info', role: 'status' });
            ui.pagerNext = makeButton('dataPagerNextBtn', 'Next →');
            ui.pager.append(ui.pagerPrev, ui.pagerInfo, ui.pagerNext);
            paneCleaned.parentNode.insertBefore(ui.pager, paneCleaned.nextSibling);
        }

        // Quality + history panel before the export actions bar.
        const actionsBar = downloadCsvBtn?.parentNode;
        if (actionsBar?.parentNode) {
            ui.qualityPanel = el('div', { id: 'dataQualityPanel', class: 'data-quality-panel glass', hidden: '' });
            actionsBar.parentNode.insertBefore(ui.qualityPanel, actionsBar);
            ui.historyPanel = el('div', { id: 'dataHistoryPanel', class: 'data-history-panel glass', hidden: '' });
            actionsBar.parentNode.insertBefore(ui.historyPanel, actionsBar);
        }
        if (actionsBar) {
            ui.downloadXlsxBtn = makeButton('dataDownloadXlsxBtn', 'Download XLSX');
            ui.downloadTsvBtn = makeButton('dataDownloadTsvBtn', 'Download TSV');
            ui.downloadAnomaliesBtn = makeButton('dataDownloadAnomaliesBtn', 'Anomalies CSV');
            ui.downloadRemovedBtn = makeButton('dataDownloadRemovedBtn', 'Removed rows CSV');
            ui.downloadQualityBtn = makeButton('dataDownloadQualityBtn', 'Quality report');
            [ui.downloadXlsxBtn, ui.downloadTsvBtn, ui.downloadAnomaliesBtn, ui.downloadRemovedBtn, ui.downloadQualityBtn]
                .forEach(btn => { btn.className = 'btn btn-outline data-flagship-btn'; actionsBar.appendChild(btn); });
        }
    }

    function currentSettings() {
        return {
            operations: {
                deduplicate: opDedup ? opDedup.checked : true,
                cleanWhitespace: opWhitespace ? opWhitespace.checked : true,
                normalizeEmails: opEmails ? opEmails.checked : true,
                formatPhones: opPhones ? opPhones.checked : true,
                normalizeDates: opDates ? opDates.checked : true,
                detectAnomalies: opAnomalies ? opAnomalies.checked : true,
                fuzzyDedupe: ui.opFuzzy ? ui.opFuzzy.checked : false,
                caseTransform: ui.caseSelect ? ui.caseSelect.value : 'none',
                phoneRegion: phoneRegionSelect ? phoneRegionSelect.value : 'international',
                dateFormat: dateFormatSelect ? dateFormatSelect.value : 'iso'
            },
            dedupKey: dedupKeySelect ? dedupKeySelect.value : 'Email'
        };
    }

    function inputSignature() {
        const text = pasteInput ? pasteInput.value : '';
        const settings = JSON.stringify(currentSettings());
        let hash = 5381;
        const combined = `${text.length}:${settings}:${text}`;
        for (let i = 0; i < combined.length; i++) hash = ((hash << 5) + hash + combined.charCodeAt(i)) >>> 0;
        return `${text.length}-${hash.toString(36)}`;
    }

    function refreshDirtyNote() {
        if (!ui.dirtyNote) return;
        const dirty = state.cleanedRecords.length > 0
            && state.lastCleanSignature !== null
            && state.lastCleanSignature !== inputSignature();
        ui.dirtyNote.hidden = !dirty;
        if (dirty) {
            ui.dirtyNote.textContent = 'Input or settings changed since the last clean. Press Clean to refresh — exports re-clean automatically so they are never stale.';
        }
    }

    function switchTab(tabName) {
        state.activeTab = tabName;
        const tabs = [
            { name: 'cleaned', btn: tabCleaned, pane: paneCleaned },
            { name: 'raw', btn: tabRaw, pane: paneRaw },
            { name: 'anomalies', btn: tabAnomalies, pane: paneAnomalies }
        ];
        tabs.forEach(tab => {
            const isActive = tab.name === tabName;
            if (tab.btn) {
                tab.btn.classList.toggle('active', isActive);
                tab.btn.setAttribute('aria-selected', String(isActive));
                tab.btn.tabIndex = isActive ? 0 : -1;
            }
            if (tab.pane) {
                tab.pane.classList.toggle('active', isActive);
                tab.pane.hidden = !isActive;
            }
        });
    }

    function visibleRecords() {
        const query = state.searchQuery.trim().toLowerCase();
        if (!query) return state.cleanedRecords;
        return state.cleanedRecords.filter(rec =>
            state.headers.some(h => String(rec[h] ?? '').toLowerCase().includes(query)));
    }

    function renderTable() {
        if (!cleanedTableHead || !cleanedTableBody) return;
        const cols = state.headers.length ? state.headers : unionColumns(state.cleanedRecords, []);
        const visible = visibleRecords();
        const pageCount = Math.max(1, Math.ceil(visible.length / state.pageSize));
        state.page = Math.min(state.page, pageCount - 1);
        const start = state.page * state.pageSize;
        const pageRows = visible.slice(start, start + state.pageSize);

        cleanedTableHead.innerHTML = cols.length
            ? `<tr>${cols.map(c => {
                const arrow = state.sortColumn === c ? (state.sortDirection === 1 ? ' ▲' : ' ▼') : '';
                return `<th dir="auto" data-column="${escapeHtml(c)}" title="Click to sort" style="padding:10px; font-size:12px; font-weight:700; color:#38bdf8; background:rgba(15,23,42,0.8); cursor:pointer;">${escapeHtml(c)}${arrow}</th>`;
            }).join('')}</tr>`
            : '';
        cleanedTableHead.querySelectorAll('th[data-column]').forEach(th => {
            th.addEventListener('click', () => sortByColumn(th.getAttribute('data-column'),
                state.sortColumn === th.getAttribute('data-column') ? -state.sortDirection : 1));
        });

        if (!pageRows.length) {
            cleanedTableBody.innerHTML = `<tr><td style="padding:18px; text-align:center; font-size:12.5px; color:#94a3b8;">${state.cleanedRecords.length ? 'No rows match your search.' : 'Not cleaned yet — press Clean &amp; Normalize Dataset to see results here.'}</td></tr>`;
        } else {
            cleanedTableBody.innerHTML = pageRows.map(row =>
                `<tr>${cols.map(c => `<td dir="auto" style="padding:8px 10px; font-size:12px; color:#f1f5f9; border-bottom:1px solid rgba(255,255,255,0.05);">${escapeHtml(String(row[c] ?? ''))}</td>`).join('')}</tr>`
            ).join('');
        }
        if (ui.pagerInfo) {
            ui.pagerInfo.textContent = visible.length
                ? `Page ${state.page + 1} of ${pageCount} · rows ${start + 1}–${start + pageRows.length} of ${visible.length}${state.searchQuery ? ` (filtered from ${state.cleanedRecords.length})` : ''} · ${state.pageSize} per page`
                : 'No rows to show';
            ui.pagerPrev.disabled = state.page <= 0;
            ui.pagerNext.disabled = state.page >= pageCount - 1;
        }
        if (ui.columnSelect) {
            const previous = ui.columnSelect.value;
            ui.columnSelect.innerHTML = cols.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
            if (cols.includes(previous)) ui.columnSelect.value = previous;
        }
        if (ui.undoBtn) ui.undoBtn.disabled = !state.undoStack.length;
        if (ui.redoBtn) ui.redoBtn.disabled = !state.redoStack.length;
    }

    function renderQualityAndHistory() {
        if (ui.qualityPanel) {
            const q = state.quality;
            const s = state.summary;
            if (!q || !s) {
                ui.qualityPanel.hidden = true;
            } else {
                ui.qualityPanel.hidden = false;
                const warnings = state.warnings.length
                    ? `<div class="data-quality-warnings">${state.warnings.map(w => `<p>⚠ ${escapeHtml(w)}</p>`).join('')}</div>` : '';
                ui.qualityPanel.innerHTML = `
                    <h4>Data quality: ${q.score}/100</h4>
                    <p class="data-quality-formula">${escapeHtml(t(STRINGS.qualityFormula))}</p>
                    <p>Before: ${plural(s.originalCount, 'row')} → After: ${plural(s.cleanedCount, 'row')}
                       (${plural(s.duplicatesRemoved, 'duplicate')} removed, ${plural(s.cellsChanged, 'cell')} changed).
                       Missing ${q.missingPct}% · Invalid ${q.invalidPct}% · Duplicates ${q.duplicatePct}%.</p>
                    ${warnings}
                    <div class="table-responsive"><table class="crm-table data-quality-table">
                        <thead><tr><th>Column</th><th>Type</th><th>Missing</th><th>Missing %</th><th>Unique</th><th>Invalid</th></tr></thead>
                        <tbody>${q.perColumn.map(c => `<tr><td dir="auto">${escapeHtml(c.column)}</td><td>${escapeHtml(c.type)}</td><td>${c.missing}</td><td>${c.missingPct}%</td><td>${c.unique}</td><td>${c.invalid}</td></tr>`).join('')}</tbody>
                    </table></div>`;
            }
        }
        if (ui.historyPanel) {
            if (!state.transformations.length) {
                ui.historyPanel.hidden = true;
            } else {
                ui.historyPanel.hidden = false;
                ui.historyPanel.innerHTML = `<h4>Transformation history</h4><ol class="data-history-list">${
                    state.transformations.map(item => `<li>${escapeHtml(item.label)} <span class="data-history-time">${escapeHtml(item.time)}</span></li>`).join('')
                }</ol>`;
            }
        }
    }

    function renderResults(data, rawText) {
        state.cleanedRecords = data.records || [];
        state.headers = data.headers?.length ? data.headers : unionColumns(state.cleanedRecords, []);
        state.removedRecords = data.removedRecords || [];
        state.warnings = data.warnings || [];
        state.summary = data.summary || {};
        // Cleaned Rows counter = rows actually kept after dedupe.
        if (Array.isArray(data.records)) state.summary.cleanedCount = state.cleanedRecords.length;
        state.anomalies = data.anomalies || [];
        state.quality = data.quality || (state.headers.length
            ? buildQualityProfile(state.headers, state.cleanedRecords, state.anomalies, state.summary) : null);
        state.page = 0;

        if (countOriginalEl) countOriginalEl.textContent = state.summary.originalCount || 0;
        if (countCleanedEl) countCleanedEl.textContent = state.summary.cleanedCount || 0;
        if (countDuplicatesEl) countDuplicatesEl.textContent = state.summary.duplicatesRemoved || 0;
        if (countEmailsEl) countEmailsEl.textContent = state.summary.emailsCleaned || 0;
        if (countDatesEl) countDatesEl.textContent = state.summary.datesFixed || 0;
        if (countAnomaliesEl) countAnomaliesEl.textContent = state.summary.anomaliesDetected ?? state.anomalies.length;

        renderTable();
        if (rawTableView) rawTableView.textContent = rawText || JSON.stringify(state.cleanedRecords, null, 2);

        if (anomaliesListEl) {
            if (!state.anomalies.length) {
                anomaliesListEl.innerHTML = '<div class="data-no-anomalies" style="padding:14px; text-align:center; color:#4ade80; font-size:12.5px;"><i class="fas fa-check-circle"></i> No data anomalies detected.</div>';
            } else {
                const shown = state.anomalies.slice(0, 500);
                anomaliesListEl.innerHTML = shown.map(a => {
                    const reasonText = (a.reason && String(a.reason).trim()) || 'Flagged value requires manual review';
                    const displayVal = (a.value !== undefined && a.value !== null && String(a.value).trim() !== '') ? String(a.value) : '(empty)';
                    return `<div class="data-anomaly-item glass" style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; padding:10px 14px; margin-bottom:8px; border-radius:8px; background:rgba(239,68,68,0.1); border:1px solid rgba(239,68,68,0.25);">
                        <span class="anomaly-row-tag" style="font-size:11.5px; font-weight:700; color:#f87171;">Row ${a.row || 'N/A'} [${escapeHtml(a.column || 'Field')}]</span>
                        <strong dir="auto" style="font-size:12px; color:#f1f5f9;">${escapeHtml(displayVal)}</strong>
                        <span class="anomaly-reason" style="font-size:11.5px; color:#fca5a5;"><i class="fas fa-triangle-exclamation"></i> ${escapeHtml(reasonText)}</span>
                    </div>`;
                }).join('') + (state.anomalies.length > shown.length
                    ? `<p class="data-anomalies-more">Showing first ${shown.length} of ${state.anomalies.length} anomalies — download the Anomalies CSV for the full list.</p>` : '');
            }
        }
        renderQualityAndHistory();
        refreshDirtyNote();
    }

    function renderEmptyState(message) {
        state.cleanedRecords = [];
        state.headers = [];
        state.removedRecords = [];
        state.warnings = [];
        state.summary = null;
        state.quality = null;
        state.anomalies = [];
        state.lastCleanSignature = null;
        state.undoStack = [];
        state.redoStack = [];
        state.transformations = [];
        state.searchQuery = '';
        if (ui.searchInput) ui.searchInput.value = '';
        [countOriginalEl, countCleanedEl, countDuplicatesEl, countEmailsEl, countDatesEl, countAnomaliesEl]
            .forEach(elm => { if (elm) elm.textContent = '0'; });
        renderTable();
        if (rawTableView) rawTableView.textContent = '';
        if (anomaliesListEl) anomaliesListEl.innerHTML = '<div style="padding:14px; text-align:center; color:#94a3b8; font-size:12.5px;">Anomalies will appear here after cleaning.</div>';
        renderQualityAndHistory();
        refreshDirtyNote();
        if (message) setStatus(message, 'info');
    }

    /* ---------- Undo/redo + transformations ---------- */

    function snapshot() {
        return JSON.parse(JSON.stringify({
            headers: state.headers, records: state.cleanedRecords,
            removedRecords: state.removedRecords, anomalies: state.anomalies,
            warnings: state.warnings, summary: state.summary, quality: state.quality
        }));
    }

    function restoreSnapshot(snap) {
        state.headers = snap.headers;
        state.cleanedRecords = snap.records;
        state.removedRecords = snap.removedRecords;
        state.anomalies = snap.anomalies;
        state.warnings = snap.warnings;
        state.summary = snap.summary;
        state.quality = snap.quality;
        renderResults({
            records: state.cleanedRecords, headers: state.headers,
            removedRecords: state.removedRecords, anomalies: state.anomalies,
            warnings: state.warnings, summary: state.summary, quality: state.quality
        }, pasteInput ? pasteInput.value : '');
    }

    function applyTransformation(label, mutate) {
        if (!state.cleanedRecords.length && !state.headers.length) {
            setStatus('Clean a dataset first, then apply transformations.', 'error');
            return false;
        }
        const cells = state.headers.length * state.cleanedRecords.length;
        if (cells <= 2000000) {
            state.undoStack.push(snapshot());
            if (state.undoStack.length > 30) state.undoStack.shift();
        }
        state.redoStack = [];
        mutate();
        state.summary = { ...(state.summary || {}), cleanedCount: state.cleanedRecords.length };
        state.quality = buildQualityProfile(state.headers, state.cleanedRecords, state.anomalies, state.summary);
        state.transformations.push({ label, time: regionalTime(new Date()) });
        renderResults({
            records: state.cleanedRecords, headers: state.headers,
            removedRecords: state.removedRecords, anomalies: state.anomalies,
            warnings: state.warnings, summary: state.summary, quality: state.quality
        }, pasteInput ? pasteInput.value : '');
        setStatus(`${label} — done. ${t(STRINGS.localFree)} (0 credits).`, 'success');
        return true;
    }

    function sortByColumn(column, direction) {
        if (!column || !state.headers.includes(column)) return;
        applyTransformation(`Sorted by "${column}" ${direction === 1 ? 'ascending' : 'descending'}`, () => {
            state.sortColumn = column;
            state.sortDirection = direction;
            const numeric = v => /^[+-]?\d+(\.\d+)?$/.test(String(v ?? '').trim());
            state.cleanedRecords.sort((a, b) => {
                const av = String(a[column] ?? ''), bv = String(b[column] ?? '');
                if (!av.trim() && !bv.trim()) return 0;
                if (!av.trim()) return 1; // empties last either direction
                if (!bv.trim()) return -1;
                const cmp = numeric(av) && numeric(bv)
                    ? Number(av) - Number(bv)
                    : av.localeCompare(bv, undefined, { numeric: true, sensitivity: 'base' });
                return cmp * direction;
            });
        });
    }

    async function renameColumn(column) {
        if (!column) return;
        const next = await showDataDialog({
            title: 'Rename column', body: `Rename column "${column}" to:`,
            confirmLabel: 'Rename', inputValue: column
        });
        if (next === null) return;
        const trimmed = next.trim();
        if (!trimmed) { setStatus('Column name cannot be empty.', 'error'); return; }
        if (trimmed !== column && state.headers.some(h => h.toLowerCase() === trimmed.toLowerCase())) {
            setStatus(`A column named "${trimmed}" already exists — pick a different name.`, 'error');
            return;
        }
        applyTransformation(`Renamed column "${column}" → "${trimmed}"`, () => {
            state.headers = state.headers.map(h => h === column ? trimmed : h);
            state.cleanedRecords = state.cleanedRecords.map(rec => {
                const out = {};
                for (const h of Object.keys(rec)) out[h === column ? trimmed : h] = rec[h];
                return out;
            });
            state.anomalies = state.anomalies.map(a => a.column === column ? { ...a, column: trimmed } : a);
            if (state.sortColumn === column) state.sortColumn = trimmed;
        });
    }

    async function deleteColumn(column) {
        if (!column) return;
        const ok = await showDataDialog({
            title: 'Delete column',
            body: `Delete column "${column}" from the cleaned data? Undo can restore it.`,
            confirmLabel: 'Delete column'
        });
        if (!ok) return;
        applyTransformation(`Deleted column "${column}"`, () => {
            state.headers = state.headers.filter(h => h !== column);
            state.cleanedRecords.forEach(rec => { delete rec[column]; });
            state.anomalies = state.anomalies.filter(a => a.column !== column);
        });
    }

    function moveColumn(column, delta) {
        const idx = state.headers.indexOf(column);
        const target = idx + delta;
        if (idx === -1 || target < 0 || target >= state.headers.length) return;
        applyTransformation(`Moved column "${column}" ${delta < 0 ? 'left' : 'right'}`, () => {
            const headers = state.headers.slice();
            [headers[idx], headers[target]] = [headers[target], headers[idx]];
            state.headers = headers;
        });
    }

    function applyFindReplace() {
        const find = ui.findInput ? ui.findInput.value : '';
        if (!find) { setStatus('Enter text (or a regex) to find first.', 'error'); return; }
        const replace = ui.replaceInput ? ui.replaceInput.value : '';
        let regex = null;
        if (ui.findRegex?.checked) {
            try { regex = new RegExp(find, 'g'); }
            catch (err) { setStatus(`Invalid regular expression: ${err.message}`, 'error'); return; }
        }
        let count = 0;
        const ok = applyTransformation(`Find/replace ${regex ? 'regex ' : ''}"${find}" → "${replace}"`, () => {
            state.cleanedRecords.forEach(rec => {
                for (const h of state.headers) {
                    const before = String(rec[h] ?? '');
                    const after = regex
                        ? before.replace(regex, () => { count++; return replace; })
                        : before.split(find).join(replace);
                    if (!regex && after !== before) count += before.split(find).length - 1;
                    rec[h] = after;
                }
            });
        });
        if (ok) setStatus(`Find/replace done — ${plural(count, 'replacement')}. Undo can revert it.`, 'success');
    }

    /* ---------- Local-first cleaning (chunked, progress, cancel) ---------- */

    async function processData() {
        if (state.isProcessing) return null;
        const text = pasteInput ? pasteInput.value : '';
        if (!text.trim()) {
            setStatus('Please paste tabular data or choose a sample dataset above.', 'error');
            return null;
        }
        if (text.length > MAX_INPUT_CHARS) {
            setStatus(`This input is ${(text.length / 1048576).toFixed(1)} MB of text — over the ${(MAX_INPUT_CHARS / 1048576).toFixed(0)} MB in-browser safety limit, so the tab does not freeze. Split the dataset or clean it in parts. Nothing was uploaded.`, 'error');
            return null;
        }
        let table;
        try {
            table = parseInput(text);
        } catch (err) {
            setStatus(err.message, 'error');
            window.showToast?.(err.message);
            return null;
        }
        if (!table.headers.length || !table.rows.length) {
            const message = table.headers.length
                ? 'Dataset has a header row but no data rows. Add at least one data row.'
                : 'No records could be parsed. Include a header row and at least one data row, or valid JSON.';
            setStatus(message, 'error');
            window.showToast?.(message);
            return null;
        }
        if (table.rows.length > MAX_ROWS) {
            setStatus(`This dataset has ${regionalNumber(table.rows.length)} rows — over the ${regionalNumber(MAX_ROWS)}-row in-browser safety limit. Split it into parts. Nothing was uploaded.`, 'error');
            return null;
        }

        state.isProcessing = true;
        state.cancelRequested = false;
        const originalBtnHtml = processBtn ? processBtn.innerHTML : '';
        if (processBtn) {
            processBtn.disabled = true;
            processBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Cleaning in your browser...';
        }
        setStatus(`Cleaning ${plural(table.rows.length, 'row')} locally — ${t(STRINGS.localFree)}, 0 credits.`, 'loading');
        if (ui.progressWrap) ui.progressWrap.hidden = table.rows.length < 1000;

        const { operations, dedupKey } = currentSettings();
        const cleaner = createCleaner(table.headers, operations, dedupKey);
        const chunkSize = 500;
        try {
            for (let start = 0; start < table.rows.length; start += chunkSize) {
                if (state.cancelRequested) {
                    setStatus('Cleaning cancelled. Your input is unchanged and nothing was charged or uploaded.', 'info');
                    return null;
                }
                const end = Math.min(start + chunkSize, table.rows.length);
                for (let i = start; i < end; i++) cleaner.processRow(table.rows[i], i);
                if (ui.progressBar) ui.progressBar.value = Math.round(end / table.rows.length * 100);
                if (ui.progressLabel) ui.progressLabel.textContent = `${regionalNumber(end)} / ${regionalNumber(table.rows.length)} rows`;
                if (end < table.rows.length) await new Promise(resolve => setTimeout(resolve, 0));
            }
        } finally {
            state.isProcessing = false;
            if (processBtn) {
                processBtn.disabled = false;
                processBtn.innerHTML = originalBtnHtml || '<i class="fas fa-wand-magic-sparkles"></i> Clean & Normalize Dataset';
            }
            if (ui.progressWrap) ui.progressWrap.hidden = true;
        }

        const result = { ...cleaner.finish(), format: table.format };
        state.undoStack = [];
        state.redoStack = [];
        state.transformations = [{
            label: `Cleaned ${plural(result.summary.originalCount, 'row')} → ${plural(result.summary.cleanedCount, 'row')} (${t(STRINGS.localFree)})`,
            time: regionalTime(new Date())
        }];
        state.sortColumn = null;
        renderResults(result, text);
        state.lastCleanSignature = inputSignature();
        refreshDirtyNote();

        const container = document.querySelector('#dataWorkspace .tool-pane-preview');
        window.JEVEXA_RENDER_USED_CREDITS_FOOTER?.(container, 0, {
            id: 'dataCreditReceipt',
            allowZero: true,
            note: t(STRINGS.localFree)
        });
        const warningText = result.warnings.length ? ` ${result.warnings[0]}` : '';
        setStatus(`Cleaned ${plural(result.summary.cleanedCount, 'record')} (${plural(result.summary.duplicatesRemoved, 'duplicate')} removed, ${plural(result.summary.anomaliesDetected, 'anomaly', 'anomalies')} flagged). ${t(STRINGS.localFree)} — 0 credits.${warningText}`,
            result.warnings.length ? 'info' : 'success');
        window.showToast?.('Dataset cleaned in your browser — free.');
        return result;
    }

    /* ---------- Input loading (never auto-runs) ---------- */

    function hasUserContent() {
        if (!pasteInput) return false;
        const value = pasteInput.value;
        if (!value.trim()) return false;
        if (value === state.lastLoadedValue) return false;
        return !Object.values(SAMPLE_DATASETS).includes(value);
    }

    async function confirmOverwriteIfNeeded() {
        if (!hasUserContent()) return true;
        return showDataDialog({
            title: 'Replace current data?', body: t(STRINGS.confirmOverwrite),
            confirmLabel: 'Replace data'
        });
    }

    function loadIntoInput(text, label) {
        if (!pasteInput) return false;
        pasteInput.value = text;
        state.lastLoadedValue = text;
        renderEmptyState(`${label} ${t(STRINGS.pressClean)}`);
        populateDedupColumns();
        return true;
    }

    function populateDedupColumns() {
        if (!dedupKeySelect || !pasteInput) return;
        let headers = [];
        try {
            const text = pasteInput.value;
            if (text.trim() && text.length <= MAX_INPUT_CHARS) headers = parseInput(text).headers;
        } catch (_) { headers = []; }
        const previous = dedupKeySelect.value;
        const options = headers.length ? headers : ['Email', 'Name', 'Phone'];
        dedupKeySelect.innerHTML = options.map(h => `<option value="${escapeHtml(h)}">${escapeHtml(h)}</option>`).join('');
        if (options.includes(previous)) dedupKeySelect.value = previous;
        else {
            const emailCol = options.find(h => headerKind(h) === 'email');
            if (emailCol) dedupKeySelect.value = emailCol;
        }
    }

    async function handleDataFile(file) {
        if (!file) return;
        if (file.size > MAX_FILE_BYTES) {
            setStatus('Choose a CSV, TSV, TXT, JSON, NDJSON, or XLSX file under 15 MB.', 'error');
            return;
        }
        if (file.size === 0) {
            setStatus(`File "${file.name}" is empty (0 bytes). Please upload a file with records.`, 'error');
            return;
        }
        const ext = (file.name.split('.').pop() || '').toLowerCase();
        if (ext === 'xls') {
            setStatus('Old .xls files are not supported. Save the sheet as .xlsx or CSV in Excel, then upload it.', 'error');
            return;
        }
        if (!['csv', 'tsv', 'txt', 'json', 'ndjson', 'xlsx'].includes(ext)) {
            setStatus(`"${file.name}" is not a supported dataset file. Use CSV, TSV, TXT, JSON, NDJSON, or XLSX.`, 'error');
            return;
        }
        if (!(await confirmOverwriteIfNeeded())) {
            setStatus('File load cancelled — your current input is unchanged.', 'info');
            return;
        }
        try {
            const buffer = await file.arrayBuffer();
            let text;
            let label;
            if (ext === 'xlsx') {
                const table = await parseXlsx(buffer);
                if (!table.headers.length || !table.rows.length) {
                    setStatus(`"${file.name}" first sheet has no data rows to clean.`, 'error');
                    return;
                }
                const records = table.rows.map(row => Object.fromEntries(table.headers.map((h, i) => [h, row[i] ?? ''])));
                text = buildDelimited(records, table.headers, ',');
                label = `Loaded ${file.name} (first sheet, ${plural(table.rows.length, 'row')}).`;
            } else {
                text = decodeTextBytes(buffer);
                if (!text.trim()) {
                    setStatus(`File "${file.name}" contains no readable records.`, 'error');
                    return;
                }
                label = `Loaded ${file.name} (${(file.size / 1024).toFixed(1)} KB).`;
            }
            if (text.length > MAX_INPUT_CHARS) {
                setStatus(`"${file.name}" expands to over the ${(MAX_INPUT_CHARS / 1048576).toFixed(0)} MB in-browser safety limit. Split the dataset and clean it in parts.`, 'error');
                return;
            }
            loadIntoInput(text, label);
            window.showToast?.(`File "${file.name}" loaded — press Clean when ready.`);
        } catch (err) {
            setStatus(err.message || 'Could not read that file.', 'error');
        }
    }

    /* ---------- Export integrity ---------- */

    async function ensureCurrentCleanedForExport() {
        const signature = inputSignature();
        const stale = state.lastCleanSignature !== null && state.lastCleanSignature !== signature;
        if (!state.cleanedRecords.length || stale) {
            const hadResults = state.cleanedRecords.length > 0;
            const result = await processData();
            if (!result || !state.cleanedRecords.length) {
                if (!result) setStatus(t(STRINGS.noRecordsExport), 'error');
                return false;
            }
            setStatus(stale && hadResults ? t(STRINGS.staleReclean) : t(STRINGS.cleanedFirst), 'info');
            window.showToast?.(stale && hadResults ? t(STRINGS.staleReclean) : t(STRINGS.cleanedFirst));
        }
        return true;
    }

    function currentResult() {
        return {
            records: state.cleanedRecords, headers: state.headers,
            removedRecords: state.removedRecords, anomalies: state.anomalies,
            warnings: state.warnings, summary: state.summary, quality: state.quality
        };
    }

    const exportName = (ext) => `Jevexa_Cleaned_Dataset_${new Date().toISOString().split('T')[0]}.${ext}`;

    async function exportWith(builder, filename, mimeType, label) {
        if (!(await ensureCurrentCleanedForExport())) return;
        const content = builder(currentResult());
        downloadFile(filename, content, mimeType);
        setStatus(`${label} downloaded. ${t(STRINGS.exportLocal)}`, 'success');
        window.showToast?.(`${label} downloaded locally.`);
    }

    let initialized = false;
    function init() {
        if (initialized) return;
        initialized = true;
        buildFlagshipUi();
        bindSafe(backBtn, 'click', () => window.JEVEXA_STUDIO?.closeWorkspaces?.());
        bindSafe(closeBtn, 'click', () => window.JEVEXA_STUDIO?.closeWorkspaces?.());
        bindSafe(processBtn, 'click', () => { void processData(); });

        if (fileInput) {
            bindSafe(fileInput, 'change', (event) => {
                const file = event.target?.files?.[0];
                event.target.value = '';
                if (file) void handleDataFile(file);
            });
        }
        const dataDropzone = $('dataDropzone');
        const wireDrop = (zone, openOnClick) => {
            if (!zone) return;
            if (openOnClick && fileInput) {
                bindSafe(zone, 'click', () => fileInput.click());
                bindSafe(zone, 'keydown', (e) => {
                    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); }
                });
            }
            ['dragenter', 'dragover'].forEach(evt => zone.addEventListener(evt, (e) => {
                e.preventDefault(); e.stopPropagation(); zone.classList.add('dragover');
            }, false));
            ['dragleave', 'drop'].forEach(evt => zone.addEventListener(evt, (e) => {
                e.preventDefault(); e.stopPropagation(); zone.classList.remove('dragover');
            }, false));
            zone.addEventListener('drop', (e) => {
                const files = e.dataTransfer?.files;
                if (files?.length) void handleDataFile(files[0]);
            }, false);
        };
        wireDrop(dataDropzone, true);
        wireDrop(pasteInput, false);

        // Sample select loads only — it never auto-runs and never silently
        // overwrites the user's own data.
        if (presetSelect) {
            let lastPreset = presetSelect.value;
            bindSafe(presetSelect, 'change', async () => {
                const sample = SAMPLE_DATASETS[presetSelect.value];
                if (!sample) return;
                if (!(await confirmOverwriteIfNeeded())) {
                    presetSelect.value = lastPreset;
                    setStatus('Sample load cancelled — your current input is unchanged.', 'info');
                    return;
                }
                lastPreset = presetSelect.value;
                loadIntoInput(sample, `Loaded sample dataset (${presetSelect.value.replace(/_/g, ' ')}).`);
            });
        }

        // Tabs: click + arrow-key navigation (roving tabindex).
        const tabList = [
            { name: 'cleaned', btn: tabCleaned },
            { name: 'raw', btn: tabRaw },
            { name: 'anomalies', btn: tabAnomalies }
        ].filter(tab => tab.btn);
        tabList.forEach((tab, index) => {
            bindSafe(tab.btn, 'click', () => switchTab(tab.name));
            bindSafe(tab.btn, 'keydown', (e) => {
                let next = null;
                if (e.key === 'ArrowRight') next = tabList[(index + 1) % tabList.length];
                else if (e.key === 'ArrowLeft') next = tabList[(index - 1 + tabList.length) % tabList.length];
                else if (e.key === 'Home') next = tabList[0];
                else if (e.key === 'End') next = tabList[tabList.length - 1];
                if (next) {
                    e.preventDefault();
                    switchTab(next.name);
                    next.btn.focus();
                }
            });
        });

        // Dirty tracking: input/settings changes never silently stale-export.
        let dedupTimer = null;
        if (pasteInput) {
            bindSafe(pasteInput, 'input', () => {
                refreshDirtyNote();
                clearTimeout(dedupTimer);
                dedupTimer = setTimeout(populateDedupColumns, 400);
            });
        }
        [opDedup, opWhitespace, opEmails, opPhones, opDates, opAnomalies,
            dedupKeySelect, phoneRegionSelect, dateFormatSelect, ui.opFuzzy, ui.caseSelect]
            .filter(Boolean)
            .forEach(control => bindSafe(control, 'change', refreshDirtyNote));

        // Toolbar wiring.
        if (ui.searchInput) bindSafe(ui.searchInput, 'input', () => {
            state.searchQuery = ui.searchInput.value;
            state.page = 0;
            renderTable();
        });
        if (ui.sortAscBtn) bindSafe(ui.sortAscBtn, 'click', () => sortByColumn(ui.columnSelect?.value, 1));
        if (ui.sortDescBtn) bindSafe(ui.sortDescBtn, 'click', () => sortByColumn(ui.columnSelect?.value, -1));
        if (ui.renameColBtn) bindSafe(ui.renameColBtn, 'click', () => renameColumn(ui.columnSelect?.value));
        if (ui.deleteColBtn) bindSafe(ui.deleteColBtn, 'click', () => deleteColumn(ui.columnSelect?.value));
        if (ui.moveColLeftBtn) bindSafe(ui.moveColLeftBtn, 'click', () => moveColumn(ui.columnSelect?.value, -1));
        if (ui.moveColRightBtn) bindSafe(ui.moveColRightBtn, 'click', () => moveColumn(ui.columnSelect?.value, 1));
        if (ui.findApplyBtn) bindSafe(ui.findApplyBtn, 'click', applyFindReplace);
        if (ui.pagerPrev) bindSafe(ui.pagerPrev, 'click', () => { state.page--; renderTable(); });
        if (ui.pagerNext) bindSafe(ui.pagerNext, 'click', () => { state.page++; renderTable(); });
        const doUndo = () => {
            if (!state.undoStack.length) return;
            state.redoStack.push(snapshot());
            restoreSnapshot(state.undoStack.pop());
            state.transformations.push({ label: 'Undo', time: regionalTime(new Date()) });
            renderQualityAndHistory();
            renderTable();
            setStatus('Undone.', 'info');
        };
        const doRedo = () => {
            if (!state.redoStack.length) return;
            state.undoStack.push(snapshot());
            restoreSnapshot(state.redoStack.pop());
            state.transformations.push({ label: 'Redo', time: regionalTime(new Date()) });
            renderQualityAndHistory();
            renderTable();
            setStatus('Redone.', 'info');
        };
        if (ui.undoBtn) bindSafe(ui.undoBtn, 'click', doUndo);
        if (ui.redoBtn) bindSafe(ui.redoBtn, 'click', doRedo);
        const workspace = $('dataWorkspace');
        if (workspace) bindSafe(workspace, 'keydown', (e) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey
                && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '')) {
                e.preventDefault(); doUndo();
            } else if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'y'
                || (e.key.toLowerCase() === 'z' && e.shiftKey))
                && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '')) {
                e.preventDefault(); doRedo();
            }
        });

        // Exports: always from the current cleaned state (re-clean first if
        // input/settings changed), always local downloads, never archived.
        bindSafe(downloadCsvBtn, 'click', () => void exportWith(
            r => buildCsv(r.records, r.headers), exportName('csv'), 'text/csv;charset=utf-8;', 'Cleaned CSV'));
        bindSafe(downloadJsonBtn, 'click', () => void exportWith(
            r => JSON.stringify({
                metadata: {
                    cleanedAt: new Date().toISOString(),
                    totalRecords: r.records.length,
                    summary: r.summary,
                    quality: r.quality,
                    processing: STRINGS.localFree
                },
                records: r.records
            }, null, 2), exportName('json'), 'application/json', 'Cleaned JSON'));
        if (ui.downloadXlsxBtn) bindSafe(ui.downloadXlsxBtn, 'click', () => void exportWith(
            r => new Blob([buildXlsxBytes(r.records, r.headers)],
                { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
            exportName('xlsx'), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Cleaned XLSX'));
        if (ui.downloadTsvBtn) bindSafe(ui.downloadTsvBtn, 'click', () => void exportWith(
            r => buildTsv(r.records, r.headers), exportName('tsv'), 'text/tab-separated-values;charset=utf-8;', 'Cleaned TSV'));
        if (ui.downloadAnomaliesBtn) bindSafe(ui.downloadAnomaliesBtn, 'click', () => void exportWith(
            r => buildAnomaliesCsv(r.anomalies), exportName('anomalies.csv'), 'text/csv;charset=utf-8;', 'Anomalies CSV'));
        if (ui.downloadRemovedBtn) bindSafe(ui.downloadRemovedBtn, 'click', () => void exportWith(
            r => buildRemovedCsv(r.removedRecords, r.headers), exportName('removed.csv'), 'text/csv;charset=utf-8;', 'Removed rows CSV'));
        if (ui.downloadQualityBtn) bindSafe(ui.downloadQualityBtn, 'click', () => void exportWith(
            r => buildQualityReport(r), exportName('quality.txt'), 'text/plain;charset=utf-8;', 'Quality report'));

        bindSafe(copyClipboardBtn, 'click', async () => {
            if (!(await ensureCurrentCleanedForExport())) return;
            const tsv = buildTsv(state.cleanedRecords, state.headers);
            const ok = typeof window.JEVEXA_COPY_TO_CLIPBOARD === 'function'
                ? await window.JEVEXA_COPY_TO_CLIPBOARD(tsv, {
                    button: copyClipboardBtn,
                    copiedHtml: '<i class="fas fa-check"></i> Copied!',
                    toastMessage: 'TSV copied to clipboard (ready for Excel/Sheets)'
                })
                : await (async () => {
                    try { await navigator.clipboard.writeText(tsv); window.showToast?.('TSV copied to clipboard'); return true; }
                    catch (_) { return false; }
                })();
            if (ok) setStatus(`TSV copied to clipboard. ${t(STRINGS.exportLocal)}`, 'success');
        });

        // Load the sample input only. Results must not look pre-computed
        // before the user presses Clean.
        const defaultSample = presetSelect?.value && SAMPLE_DATASETS[presetSelect.value]
            ? SAMPLE_DATASETS[presetSelect.value] : SAMPLE_DATASETS.sample_contacts;
        if (pasteInput && !pasteInput.value) {
            pasteInput.value = defaultSample;
            state.lastLoadedValue = defaultSample;
        }
        populateDedupColumns();
        renderEmptyState(`Sample dataset loaded — press Clean & Normalize Dataset to see cleaned results. ${t(STRINGS.localFree)}.`);
    }

    window.JEVEXA_DATA = {
        init,
        processData,
        cleanDatasetLocally,
        renderResults,
        // Pure helpers exposed for tests/coordinator integration.
        parseInput,
        parseDelimitedRecords,
        detectDelimiter,
        normalizePhoneE164,
        normalizeDateValue,
        headerKind,
        buildCsv,
        buildTsv,
        buildAnomaliesCsv,
        buildRemovedCsv,
        buildQualityReport,
        buildXlsxBytes,
        parseXlsx,
        decodeTextBytes,
        STRINGS,
        loadSample: async (key) => {
            if (!SAMPLE_DATASETS[key] || !pasteInput) return false;
            if (!(await confirmOverwriteIfNeeded())) return false;
            return loadIntoInput(SAMPLE_DATASETS[key], `Loaded sample dataset (${key.replace(/_/g, ' ')}).`);
        },
        resetOnLogout: () => {
            state.isProcessing = false;
            state.cancelRequested = true;
            if (fileInput) fileInput.value = '';
            window.JEVEXA_CLEAR_USED_CREDITS_FOOTER?.(document.querySelector('#dataWorkspace .tool-pane-preview'), 'dataCreditReceipt');
            if (presetSelect) presetSelect.value = 'sample_contacts';
            if (pasteInput) {
                pasteInput.value = SAMPLE_DATASETS.sample_contacts;
                state.lastLoadedValue = SAMPLE_DATASETS.sample_contacts;
            }
            populateDedupColumns();
            renderEmptyState(`Sample dataset loaded — press Clean & Normalize Dataset to see cleaned results. ${t(STRINGS.localFree)}.`);
        }
    };
    window.JEVEXA_DATA_MGMT = window.JEVEXA_DATA;

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
