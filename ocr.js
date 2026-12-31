/**
 * JEVEXA AI Studio - Document AI & OCR Workspace Controller
 * Handles document upload / text ingestion, structured data extraction (vendor, dates, totals, line items),
 * extraction mode labeling, multi-view inspection (Structured, JSON, Raw Text), and CSV/JSON export.
 */
(() => {
    'use strict';
    if (window.JEVEXA_OCR) return; // single authoritative handler set

    const bindSafe = (target, type, handler, options) => {
        if (!target) return;
        if (window.JEVEXA_SAFE_INTERACTION?.bind) {
            window.JEVEXA_SAFE_INTERACTION.bind(target, type, handler, options);
        } else {
            target.addEventListener(type, handler, options?.listenerOptions);
        }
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

    // Route dynamic OCR strings through the universal i18n dictionaries
    // (English source string is the key; {name} placeholders supported).
    function t(source, params) {
        return window.JEVEXA_I18N?.t ? window.JEVEXA_I18N.t(source, params) : source;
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
        void window.JEVEXA_ARCHIVE_EXPORT?.(filename, content, mimeType, 'document_ocr');
    }

    const state = {
        currentResult: null,
        isProcessing: false,
        activeTab: 'structured',
        userPlan: 'free',
        uploadedFileData: null,
        uploadedFileName: null,
        uploadedFileSize: null,
        uploadedFileType: null,
        textIsAutoLoaded: true,
        // r150 trust state: sample/stale results can never be exported,
        // paid Vision extraction needs an explicit confirm click, and a
        // retry after an unconfirmed settlement reuses the request ID.
        resultStale: false,
        confirmArmedFor: null,
        pendingIntent: null,
        inputSource: null,
        fileIsBinary: false
    };

    // DOM Elements
    const backBtn = document.getElementById('ocrBackToStudio');
    const closeBtn = document.getElementById('ocrWorkspaceClose');

    const fileInput = document.getElementById('ocrFileInput');
    const dropzone = document.getElementById('ocrDropzone');
    const browseBtn = document.getElementById('ocrBrowseBtn');
    const fileBadge = document.getElementById('ocrFileBadge');
    const fileBadgeName = document.getElementById('ocrFileBadgeName');
    const fileBadgeMeta = document.getElementById('ocrFileBadgeMeta');
    const clearFileBtn = document.getElementById('ocrClearFileBtn');
    const sampleSelect = document.getElementById('ocrSampleSelect');
    const textInput = document.getElementById('ocrTextInput');
    const docTypeSelect = document.getElementById('ocrDocType');
    const currencySelect = document.getElementById('ocrCurrency');
    const extractBtn = document.getElementById('ocrExtractBtn');
    const statusEl = document.getElementById('ocrStatus');
    const textCounterEl = document.getElementById('ocrTextCounter');
    const sourceChoiceEl = document.getElementById('ocrSourceChoice');
    const useFileBtn = document.getElementById('ocrUseFileBtn');
    const useTextBtn = document.getElementById('ocrUseTextBtn');
    const filePreviewEl = document.getElementById('ocrFilePreview');

    // Result elements
    const resultCard = document.getElementById('ocrResultCard');
    const vendorNameEl = document.getElementById('ocrVendorName');
    const docTypeBadgeEl = document.getElementById('ocrDocTypeBadge');
    const invoiceNumEl = document.getElementById('ocrInvoiceNumber');
    const dateEl = document.getElementById('ocrDate');
    const dueDateEl = document.getElementById('ocrDueDate');
    const paymentStatusEl = document.getElementById('ocrPaymentStatus');
    const confidenceEl = document.getElementById('ocrConfidence');
    const lineItemsBody = document.getElementById('ocrLineItemsTableBody');
    const subtotalEl = document.getElementById('ocrSubtotal');
    const taxEl = document.getElementById('ocrTax');
    const totalEl = document.getElementById('ocrTotal');
    const customerNameEl = document.getElementById('ocrCustomerName');
    const discountRowEl = document.getElementById('ocrDiscountRow');
    const discountEl = document.getElementById('ocrDiscount');
    const shippingRowEl = document.getElementById('ocrShippingRow');
    const shippingEl = document.getElementById('ocrShipping');
    const paidRowEl = document.getElementById('ocrPaidRow');
    const amountPaidEl = document.getElementById('ocrAmountPaid');
    const balanceRowEl = document.getElementById('ocrBalanceRow');
    const balanceDueEl = document.getElementById('ocrBalanceDue');
    const jsonViewEl = document.getElementById('ocrJsonView');
    const rawTextViewEl = document.getElementById('ocrRawTextView');

    // Tab buttons & panes
    const tabStructured = document.getElementById('ocrTabStructured');
    const tabJson = document.getElementById('ocrTabJson');
    const tabText = document.getElementById('ocrTabText');
    const paneStructured = document.getElementById('ocrPaneStructured');
    const paneJson = document.getElementById('ocrPaneJson');
    const paneText = document.getElementById('ocrPaneText');

    // Actions
    const copyJsonBtn = document.getElementById('ocrCopyJsonBtn');
    const downloadJsonBtn = document.getElementById('ocrDownloadJsonBtn');
    const exportCsvBtn = document.getElementById('ocrExportCsvBtn');
    const copyTextBtn = document.getElementById('ocrCopyTextBtn');
    const downloadTxtBtn = document.getElementById('ocrDownloadTxtBtn');

    const SAMPLE_DOCS = {
        saas_invoice: `DEMO CLOUD COMPUTING INC. (SAMPLE INVOICE)
100 Tech Promenade, Suite 400, San Francisco, CA 94107
Tax ID: 00-0000000
INVOICE #: INV-2026-8842
Date: 2026-11-15
Due Date: 2026-12-15
Billed To: Demo Tech Client Ltd.

Items:
1. Sample Compute Node (Nov 2026) - Qty: 1 - Unit Price: $450.00 - Total: $450.00
2. Sample SSD Volume 2TB - Qty: 2 - Unit Price: $65.00 - Total: $130.00
3. Sample Load Balancer Service - Qty: 1 - Unit Price: $120.00 - Total: $120.00

Subtotal: $700.00
Tax (8.25%): $57.75
Grand Total: $757.75
Payment Status: Pending`,

        office_receipt: `OFFICE ESSENTIALS DIRECT (SAMPLE RECEIPT)
Receipt No: REC-54910
Date: 2026-11-18
Cashier: Station 04
Store: #102 - Sample Store

1. Ergonomic Mesh Chair - Black - 1 @ $229.99 = $229.99
2. Dual Monitor Desk Mount - 1 @ $59.50 = $59.50
3. Recycled Copy Paper (Box) - 2 @ $32.00 = $64.00

Subtotal: $353.49
Sales Tax: $28.28
Total Paid: $381.77
Payment Status: Paid`,

        consulting_statement: `SAMPLE ADVISORY PARTNERS (SAMPLE SOW)
Statement of Account: SOW-2026-03
Date: 2026-11-01
Client: Demo Tech Client Ltd.

Services Rendered:
- Phase 1 System Architecture Discovery: 10 hrs @ $150.00 = $1,500.00
- Workflow Automation Blueprint: 15 hrs @ $150.00 = $2,250.00

Subtotal: $3,750.00
Tax: $0.00
Total Due: $3,750.00
Due Date: Upon completion`
    };

    const SAMPLE_PARSED = {
        saas_invoice: {
            vendor_name: "Demo Cloud Computing Inc.",
            customer_name: "Demo Tech Client Ltd.",
            document_type: "Invoice",
            invoice_number: "INV-2026-8842",
            date: "2026-11-15",
            due_date: "2026-12-15",
            payment_status: "Pending",
            currency: "USD",
            line_items: [
                { description: "Sample Compute Node (Nov 2026)", quantity: 1, unit_price: 450.00, total: 450.00 },
                { description: "Sample SSD Volume 2TB", quantity: 2, unit_price: 65.00, total: 130.00 },
                { description: "Sample Load Balancer Service", quantity: 1, unit_price: 120.00, total: 120.00 }
            ],
            subtotal: 700.00,
            tax_amount: 57.75,
            tax_rate: 8.25,
            total_amount: 757.75,
            extraction_source: "Sample Preset",
            is_sample: true
        },
        office_receipt: {
            vendor_name: "Office Essentials Direct",
            document_type: "Receipt",
            invoice_number: "REC-54910",
            date: "2026-11-18",
            due_date: "Not specified",
            payment_status: "Paid",
            currency: "USD",
            line_items: [
                { description: "Ergonomic Mesh Chair - Black", quantity: 1, unit_price: 229.99, total: 229.99 },
                { description: "Dual Monitor Desk Mount", quantity: 1, unit_price: 59.50, total: 59.50 },
                { description: "Recycled Copy Paper (Box)", quantity: 2, unit_price: 32.00, total: 64.00 }
            ],
            subtotal: 353.49,
            tax_amount: 28.28,
            tax_rate: 8.0,
            total_amount: 381.77,
            extraction_source: "Sample Preset",
            is_sample: true
        },
        consulting_statement: {
            vendor_name: "Sample Advisory Partners",
            customer_name: "Demo Tech Client Ltd.",
            document_type: "Contract / SOW",
            invoice_number: "SOW-2026-03",
            date: "2026-11-01",
            due_date: "Upon completion",
            payment_status: "Pending",
            currency: "USD",
            line_items: [
                { description: "Phase 1 System Architecture Discovery (10 hrs)", quantity: 10, unit_price: 150.00, total: 1500.00 },
                { description: "Workflow Automation Blueprint (15 hrs)", quantity: 15, unit_price: 150.00, total: 2250.00 }
            ],
            subtotal: 3750.00,
            tax_amount: 0.00,
            tax_rate: 0.0,
            total_amount: 3750.00,
            extraction_source: "Sample Preset",
            is_sample: true
        }
    };

    function parseDelimitedRow(line, delimiter = ',') {
        const out = [];
        let cur = '';
        let inQuotes = false;
        for (let i = 0; i < line.length; i++) {
            const ch = line[i];
            if (ch === '"') {
                if (inQuotes && line[i + 1] === '"') { cur += '"'; i++; }
                else inQuotes = !inQuotes;
            } else if (ch === delimiter && !inQuotes) {
                out.push(cur.trim()); cur = '';
            } else cur += ch;
        }
        out.push(cur.trim());
        return out;
    }

    // ---- OCR core parser (r150): identical logic in ocr.js (browser) and
    // worker.js (server) so guest, signed-in local and API results agree.
    // Keep this block self-contained: regression tests slice it out.

    function cleanOcrNumber(val) {
        if (val === null || val === undefined || val === '' || val === 'Not found' || val === 'Not specified') return null;
        return parseOcrAmount(val);
    }
    function cleanOcrNum(val) { return cleanOcrNumber(val); }

    const OCR_TEXT_LIMIT = 50000;
    const OCR_AMOUNT_PATTERN = '(?:\\d{1,3}(?:[.,\\s]\\d{3})+(?:[.,]\\d{1,2})?|\\d+(?:[.,]\\d{1,2})?)';
    const OCR_CURRENCY_PATTERN = '(?:Rs\\.?|PKR|rupay|rupees?|روپے|روپیہ|[$€£]|AED|SAR|درهم|ريال)';

    function normalizeOcrDigits(value) {
        return String(value ?? '')
            .replace(/[٠-٩]/g, ch => String(ch.charCodeAt(0) - 0x0660))
            .replace(/[۰-۹]/g, ch => String(ch.charCodeAt(0) - 0x06F0))
            .replace(/[०-९]/g, ch => String(ch.charCodeAt(0) - 0x0966))
            .replace(/[０-９]/g, ch => String(ch.charCodeAt(0) - 0xFF10))
            .replace(/٫/g, '.')
            .replace(/٬/g, ',');
    }

    // Locale-aware amount parsing: 1,234.56 (US), 1.234,56 (European),
    // 1 234,56, 1.234 (European thousands), 1234,56 (decimal comma).
    function parseOcrAmount(value) {
        if (value === null || value === undefined || value === '') return null;
        if (typeof value === 'number') return Number.isFinite(value) ? Math.round(value * 100) / 100 : null;
        let s = normalizeOcrDigits(String(value)).trim()
            .replace(/(?:Rs\.?|PKR|rupay|rupees?|روپے|روپیہ|[$€£]|AED|SAR|درهم|ريال)/gi, '')
            .replace(/[\s  ]/g, '')
            .replace(/[^0-9.,-]/g, '');
        if (!s || !/\d/.test(s)) return null;
        const negative = s.startsWith('-');
        s = s.replace(/-/g, '');
        let normalized;
        if (/^\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$/.test(s)) {
            normalized = s.replace(/\./g, '').replace(',', '.');
        } else if (/^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/.test(s)) {
            normalized = s.replace(/,/g, '');
        } else if (/^\d+,\d{1,2}$/.test(s)) {
            normalized = s.replace(',', '.');
        } else if (/^\d+(?:\.\d+)?$/.test(s)) {
            normalized = s;
        } else {
            normalized = s.replace(/,/g, '');
        }
        const n = parseFloat(normalized);
        if (!Number.isFinite(n)) return null;
        return Math.round((negative ? -n : n) * 100) / 100;
    }


    function normalizeOcrField(val, fallback = 'Not found') {
        if (val === null || val === undefined) return fallback;
        const s = String(val).trim();
        if (!s || /^(?:n\/?a|none|null|undefined|not specified|unknown)$/i.test(s)) return fallback;
        return s;
    }
    function normalizeOcrStr(val, fallback = 'Not found') { return normalizeOcrField(val, fallback); }

    function computeOcrVerification(result, rawText = '') {
        const items = Array.isArray(result.line_items) ? result.line_items : [];
        const subtotal = cleanOcrNumber(result.subtotal);
        const taxAmount = cleanOcrNumber(result.tax_amount);
        const discount = cleanOcrNumber(result.discount);
        const shipping = cleanOcrNumber(result.shipping);
        const total = cleanOcrNumber(result.total_amount);
        const amountPaid = cleanOcrNumber(result.amount_paid);
        const balanceDue = cleanOcrNumber(result.balance_due);
        const warnings = [];
        const lowConfidenceFields = [];
        if (normalizeOcrField(result.vendor_name) === 'Not found') lowConfidenceFields.push('vendor_name');
        if (normalizeOcrField(result.invoice_number) === 'Not found') lowConfidenceFields.push('invoice_number');
        if (normalizeOcrField(result.date) === 'Not found') lowConfidenceFields.push('date');

        let arithmeticStatus = 'unverified';
        let arithmeticMessage = 'Could not verify totals — line items or total missing';
        const adjustments = (taxAmount || 0) + (shipping || 0) - (discount || 0);
        const pricedItems = items.filter(it => cleanOcrNumber(it.total) !== null
            || (cleanOcrNumber(it.quantity) !== null && cleanOcrNumber(it.unit_price) !== null));
        const allItemsPriced = items.length > 0 && pricedItems.length === items.length;
        const checkExpected = (base) => {
            const expectedTotal = Math.round((base + adjustments) * 100) / 100;
            if (Math.abs(expectedTotal - total) > 0.02) {
                arithmeticStatus = 'mismatch';
                arithmeticMessage = 'Totals do not match — please verify';
                warnings.push(`Totals do not match — please verify (expected ${expectedTotal.toFixed(2)}, stated total is ${total.toFixed(2)}).`);
            } else {
                arithmeticStatus = expectedTotal > 0 ? 'ok' : 'unverified';
                arithmeticMessage = arithmeticStatus === 'ok' ? '' : 'Could not verify totals — line items or total missing';
            }
        };
        if (allItemsPriced) {
            const itemsSum = Math.round(items.reduce((acc, it) => acc
                + (cleanOcrNumber(it.total) ?? ((cleanOcrNumber(it.quantity) || 0) * (cleanOcrNumber(it.unit_price) || 0))), 0) * 100) / 100;
            if (subtotal !== null && Math.abs(itemsSum - subtotal) > 0.02) {
                arithmeticStatus = 'mismatch';
                arithmeticMessage = 'Totals do not match — please verify';
                warnings.push(`Totals do not match — please verify (line items sum to ${itemsSum.toFixed(2)}, stated subtotal is ${subtotal.toFixed(2)}).`);
            } else if (total !== null) {
                checkExpected(subtotal !== null ? subtotal : itemsSum);
            }
        } else if (subtotal !== null && total !== null && items.length > 0) {
            checkExpected(subtotal);
        }
        if (total !== null && amountPaid !== null && balanceDue !== null
            && Math.abs(amountPaid + balanceDue - total) > 0.02) {
            warnings.push(`Paid amount plus balance due (${(amountPaid + balanceDue).toFixed(2)}) does not equal the stated total (${total.toFixed(2)}) — please verify.`);
            if (arithmeticStatus === 'ok') {
                arithmeticStatus = 'mismatch';
                arithmeticMessage = 'Totals do not match — please verify';
            }
        }
        if (lowConfidenceFields.length > 0 && rawText && !result.is_sample) {
            warnings.push(`Missing or unconfirmed fields (${lowConfidenceFields.join(', ')}) marked as "Not found" — please verify against the source document.`);
        }
        return {
            arithmetic_status: arithmeticStatus,
            arithmetic_message: arithmeticStatus === 'ok'
                ? 'Arithmetic verified — line items sum to the stated total.'
                : (arithmeticMessage || null),
            arithmetic_warning: arithmeticStatus === 'ok' ? null : (arithmeticMessage || null),
            low_confidence_fields: lowConfidenceFields,
            verification_warning: warnings.length ? warnings.join(' ') : null
        };
    }
    function verifyOcrArithmeticAndFields(result, sourceText = '') {
        return computeOcrVerification(result, sourceText);
    }

    const OCR_SUMMARY_KEYWORDS = {
        discount: '(?:discount|riayat|رعایت|خصم|rabatt|remise|descuento|sconto)',
        shipping: '(?:shipping(?:\\s+charges?)?|delivery(?:\\s+charges?)?|freight|ڈیلیوری(?:\\s*چارجز)?|الشحن|versand(?:kosten)?|livraison|env[ií]o)',
        subtotal: '(?:sub\\s*-?\\s*total|zeeli\\s+kul|ذیلی\\s*کل|المجموع\\s+الفرعي|zwischensumme|sous-total|subtotal)',
        tax: '(?:sales\\s+tax|tax|vat|gst|hst|ٹیکس|ضريبة(?:\\s+القيمة\\s+المضافة)?|mwst\\.?|tva|iva)',
        paid: '(?:amount\\s+paid|paid\\s+amount|total\\s+paid|adaigi|ادائیگی|المبلغ\\s+المدفوع|bezahlt|payé|pagado)',
        balance: '(?:balance\\s+due|balance|remaining(?:\\s+amount)?|baqaya|baqi\\s+raqam|بقایا|باقی\\s*رقم|الرصيد(?:\\s+المستحق)?|restbetrag|solde|saldo)'
    };
    const OCR_TOTAL_KEYWORDS = '(?:grand\\s+total|total\\s+(?:due|amount|payable|paid)|kul\\s+raqam|total\\s+raqam|majmooa|کل\\s*رقم|مجموعہ|المجموع\\s+الإجمالي|الإجمالي|gesamtbetrag|montant\\s+total|importe\\s+total|totale)';
    const OCR_PLAIN_TOTAL_KEYWORDS = '(?:total|kul|کل|المجموع|gesamt|summe)';

    function ocrLineAmountAfter(line, keywordPattern) {
        const rx = new RegExp(keywordPattern + '\\s*(?:\\([^)]*\\))?\\s*[:\\-]?\\s*(?:' + OCR_CURRENCY_PATTERN + '\\s*)?(-?' + OCR_AMOUNT_PATTERN + ')\\s*(?:' + OCR_CURRENCY_PATTERN + ')?', 'i');
        const m = String(line).match(rx);
        if (!m) return null;
        // A lone percentage (e.g. "Discount: 10%") is a rate, not an amount.
        const after = String(line).slice(m.index + m[0].length);
        if (/^\s*%/.test(after) && !/[.,]\d/.test(m[1])) return null;
        return parseOcrAmount(m[1]);
    }

    function ocrSummaryAmount(lines, keywordPattern, excludePattern) {
        for (const line of lines) {
            if (excludePattern && excludePattern.test(line)) continue;
            const amount = ocrLineAmountAfter(line, keywordPattern);
            if (amount !== null) return amount;
        }
        return null;
    }

    function ocrIsSummaryDescription(desc) {
        const d = String(desc || '').trim();
        return new RegExp('^(?:' + OCR_TOTAL_KEYWORDS + '|' + OCR_PLAIN_TOTAL_KEYWORDS + '|'
            + OCR_SUMMARY_KEYWORDS.discount + '|' + OCR_SUMMARY_KEYWORDS.shipping + '|'
            + OCR_SUMMARY_KEYWORDS.subtotal + '|' + OCR_SUMMARY_KEYWORDS.tax + '|'
            + OCR_SUMMARY_KEYWORDS.paid + '|' + OCR_SUMMARY_KEYWORDS.balance
            + '|invoice|receipt|vendor|customer|client|date|due|store|cashier|phone|address|tax\\s*id)(?:\\b|(?=[\\s:：\\-]|$))', 'i').test(d);
    }

    function deterministicOcrCore(text, docType, currency, sourceLabel) {
        const rawOriginal = String(text || '');
        const trimmedRaw = rawOriginal.trim();
        const trimmed = normalizeOcrDigits(trimmedRaw);
        const rawLines = trimmed.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
        const docTypeLabel = (value) => {
            const v = String(value || '').trim().toLowerCase();
            if (v === 'invoice') return 'Invoice';
            if (v === 'receipt') return 'Receipt';
            if (v === 'contract' || v === 'sow' || v === 'contract / sow') return 'Contract';
            if (v === 'expense') return 'Expense';
            return null;
        };
        const requestedType = docTypeLabel(docType);
        const detectedCurrency = /\b(?:Rs\.?|PKR|rupay|rupees?)\b|روپے|روپیہ/i.test(trimmed) ? 'PKR'
            : (/€/.test(trimmed) ? 'EUR'
            : (/£/.test(trimmed) ? 'GBP'
            : (/\bAED\b|درهم/i.test(trimmed) ? 'AED'
            : (/\bSAR\b|ريال/i.test(trimmed) ? 'SAR'
            : (/\$/.test(trimmed) ? 'USD' : (currency || 'USD'))))));
        const finish = (obj) => {
            const out = {
                customer_name: 'Not found', discount: null, shipping: null,
                amount_paid: null, balance_due: null, notes: '', raw_text: trimmedRaw,
                ...obj
            };
            Object.assign(out, computeOcrVerification(out, trimmedRaw));
            return out;
        };

        // Structured JSON document parsing (never fabricate missing fields)
        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
            try {
                const rawJson = JSON.parse(trimmed);
                const obj = Array.isArray(rawJson) ? (rawJson[0] || {}) : rawJson;
                const rawItems = Array.isArray(obj.line_items || obj.items) ? (obj.line_items || obj.items) : [];
                const lineItems = rawItems
                    .filter(it => it && typeof it === 'object' && !Array.isArray(it))
                    .map((it) => {
                        const qty = cleanOcrNumber(it.quantity ?? it.qty);
                        const price = cleanOcrNumber(it.unit_price ?? it.price ?? it.rate);
                        const rowTotal = cleanOcrNumber(it.total ?? it.amount)
                            ?? (price !== null && qty !== null ? Math.round(qty * price * 100) / 100 : price);
                        const desc = normalizeOcrField(it.description || it.name || it.item, '');
                        return { description: desc || null, quantity: qty, unit_price: price, total: rowTotal };
                    });
                return finish({
                    vendor_name: normalizeOcrField(obj.vendor_name || obj.vendor || obj.company || obj.merchant || obj.seller),
                    customer_name: normalizeOcrField(obj.customer_name || obj.customer || obj.client || obj.buyer),
                    document_type: requestedType || docTypeLabel(obj.document_type || obj.type) || 'Document',
                    invoice_number: normalizeOcrField(obj.invoice_number || obj.invoice_id || obj.id),
                    date: normalizeOcrField(obj.date || obj.issued_at),
                    due_date: normalizeOcrField(obj.due_date || obj.terms),
                    payment_status: normalizeOcrField(obj.payment_status || obj.status),
                    currency: normalizeOcrField(obj.currency, detectedCurrency),
                    line_items: lineItems,
                    subtotal: cleanOcrNumber(obj.subtotal),
                    tax_amount: cleanOcrNumber(obj.tax_amount ?? obj.tax),
                    tax_rate: cleanOcrNumber(obj.tax_rate),
                    discount: cleanOcrNumber(obj.discount),
                    shipping: cleanOcrNumber(obj.shipping ?? obj.delivery),
                    amount_paid: cleanOcrNumber(obj.amount_paid ?? obj.paid),
                    balance_due: cleanOcrNumber(obj.balance_due ?? obj.balance),
                    total_amount: cleanOcrNumber(obj.total_amount ?? obj.total),
                    extraction_source: sourceLabel === 'server' ? 'Deterministic JSON Parser (Strict)' : 'Local JSON Parser (Strict)'
                });
            } catch (_) { /* fall through to text parsing */ }
        }

        // Structured CSV document parsing
        if (rawLines.length >= 2 && rawLines[0].includes(',')
            && !/^(?:INVOICE|RECEIPT|STATEMENT|SOW)/i.test(rawLines[0])
            && typeof parseDelimitedRow === 'function') {
            const headers = parseDelimitedRow(rawLines[0]).map(h => h.toLowerCase());
            const descIdx = headers.findIndex(h => /desc|item|service|product|name/.test(h));
            const qtyIdx = headers.findIndex(h => /qty|quantity|hours|count/.test(h));
            const priceIdx = headers.findIndex(h => /unit|price|rate/.test(h));
            const totalIdx = headers.findIndex(h => /total|amount|subtotal/.test(h));
            const vendorIdx = headers.findIndex(h => /vendor|merchant|company|supplier/.test(h));
            const customerIdx = headers.findIndex(h => /customer|client|buyer/.test(h));
            if (descIdx !== -1 || totalIdx !== -1 || priceIdx !== -1) {
                const csvItems = [];
                const summary = { subtotal: null, tax_amount: null, discount: null, shipping: null, total_amount: null, amount_paid: null, balance_due: null };
                let detectedVendor = '';
                let detectedCustomer = '';
                for (let i = 1; i < rawLines.length; i++) {
                    const cols = parseDelimitedRow(rawLines[i]);
                    if (!cols.length) continue;
                    if (!detectedVendor && vendorIdx !== -1 && cols[vendorIdx]) detectedVendor = cols[vendorIdx];
                    if (!detectedCustomer && customerIdx !== -1 && cols[customerIdx]) detectedCustomer = cols[customerIdx];
                    const desc = (descIdx !== -1 ? cols[descIdx] : cols[0]) || '';
                    const stated = totalIdx !== -1 ? cleanOcrNumber(cols[totalIdx]) : null;
                    const descTrim = String(desc).trim();
                    if (new RegExp('^' + OCR_SUMMARY_KEYWORDS.discount + '\\b', 'i').test(descTrim)) { summary.discount = stated; continue; }
                    if (new RegExp('^' + OCR_SUMMARY_KEYWORDS.shipping + '\\b', 'i').test(descTrim)) { summary.shipping = stated; continue; }
                    if (new RegExp('^' + OCR_SUMMARY_KEYWORDS.subtotal + '\\b', 'i').test(descTrim)) { summary.subtotal = stated; continue; }
                    if (new RegExp('^' + OCR_SUMMARY_KEYWORDS.tax + '\\b', 'i').test(descTrim)) { summary.tax_amount = stated; continue; }
                    if (new RegExp('^' + OCR_SUMMARY_KEYWORDS.paid + '\\b', 'i').test(descTrim)) { summary.amount_paid = stated; continue; }
                    if (new RegExp('^' + OCR_SUMMARY_KEYWORDS.balance + '\\b', 'i').test(descTrim)) { summary.balance_due = stated; continue; }
                    if (new RegExp('^(?:' + OCR_TOTAL_KEYWORDS + '|' + OCR_PLAIN_TOTAL_KEYWORDS + ')\\b', 'i').test(descTrim)) { summary.total_amount = stated; continue; }
                    if (!descTrim) continue;
                    const qty = qtyIdx !== -1 ? cleanOcrNumber(cols[qtyIdx]) : null;
                    const unit = priceIdx !== -1 ? cleanOcrNumber(cols[priceIdx]) : null;
                    const rowTot = stated ?? (unit !== null && qty !== null ? Math.round(qty * unit * 100) / 100 : unit);
                    csvItems.push({
                        description: descTrim, quantity: qty,
                        unit_price: unit !== null ? unit : (rowTot !== null && qty ? Math.round((rowTot / qty) * 100) / 100 : null),
                        total: rowTot
                    });
                }
                if (csvItems.length > 0) {
                    const sumTotal = summary.total_amount !== null ? summary.total_amount
                        : Math.round(csvItems.reduce((sum, it) => sum + (Number(it.total) || 0), 0) * 100) / 100;
                    return finish({
                        vendor_name: normalizeOcrField(detectedVendor),
                        customer_name: normalizeOcrField(detectedCustomer),
                        document_type: requestedType || 'Document',
                        invoice_number: 'Not found', date: 'Not found', due_date: 'Not found',
                        payment_status: 'Not found', currency: detectedCurrency,
                        line_items: csvItems, subtotal: summary.subtotal,
                        tax_amount: summary.tax_amount, tax_rate: null,
                        discount: summary.discount, shipping: summary.shipping,
                        amount_paid: summary.amount_paid, balance_due: summary.balance_due,
                        total_amount: sumTotal,
                        extraction_source: sourceLabel === 'server' ? 'Deterministic CSV Parser (Strict)' : 'Local CSV Parser (Strict)'
                    });
                }
            }
        }

        const lines = rawLines;
        const looksLikeVendor = (candidate) => {
            const v = String(candidate || '').trim();
            return Boolean(v) && v.length <= 80
                && !/^(?:invoice|receipt|date|total|subtotal|tax|grand total|description|item)\b/i.test(v)
                && !/^[A-Za-z]{1,6}-\d{2,}/.test(v)
                && !/^\d{4}-\d{2}-\d{2}$/.test(v)
                && !/^\d+\s*[x×]\s*/i.test(v)
                && !/[$€£]/.test(v)
                && !/\b(?:grand\s+total|subtotal|invoice\s*(?:#|no\.?|:)|unit\s+price)\b/i.test(v)
                && !/\d+(?:\.\d+)?\s*[x×]\s*[$€£]?\s*\d/i.test(v)
                && !/\d\s*(?:rupay|rupees?|روپے|€|\$|£)/i.test(v)
                && !/(?:Rs\.?|PKR)\s*\d/i.test(v)
                && !/^(?:رسید|فاتورة|انوائس|بل)$/.test(v)
                && !ocrIsSummaryDescription(v);
        };
        const labelledName = (pattern) => {
            const m = trimmed.match(pattern);
            if (!m) return 'Not found';
            const value = m[1].trim().replace(/^[#*\s]+/, '').replace(/[,;]+$/, '').trim();
            return value && value.length <= 80 ? value : 'Not found';
        };
        let vendor = labelledName(/\b(?:from|vendor|company|merchant|seller|dukaandaar|dukandar)\s*:\s*([^\n,;]+?)(?=\s+(?:date|dated|invoice|receipt|grand\s+total|subtotal|tax|total|due|customer|client)\b|[,;\n]|$)/i);
        if (vendor === 'Not found') vendor = labelledName(/\bvendor\s+([A-Za-z][^,;\n]*?)(?=\s+(?:date|dated|invoice|receipt|total|due)\b|[,;]|$)/i);
        if (vendor === 'Not found') vendor = labelledName(/(?:دکاندار|فروخت کنندہ|البائع|المتجر)\s*[:：]\s*([^\n,;]+)/);
        if (vendor === 'Not found') {
            const invoiceVendor = trimmed.match(/^(.{2,40}?)\s+(?:Invoice|Receipt)\b/i);
            if (invoiceVendor && looksLikeVendor(invoiceVendor[1])) {
                vendor = invoiceVendor[1].trim().replace(/^[#*\s]+/, '').replace(/[,;]+$/, '');
            }
        }
        if (vendor === 'Not found' && lines.length === 1 && trimmed.includes(',')) {
            const firstSeg = trimmed.split(',')[0].trim().replace(/^[#*\s]+/, '');
            if (looksLikeVendor(firstSeg)) vendor = firstSeg;
        } else if (vendor === 'Not found' && lines.length > 0) {
            const firstLine = lines[0].replace(/^[#*\s]+/, '').replace(/^(?:from|vendor|company):\s*/i, '').trim();
            const singleLineEcho = lines.length === 1 && firstLine.split(/\s+/).length > 5;
            if (!singleLineEcho && looksLikeVendor(firstLine)) vendor = firstLine;
        }

        let customer = labelledName(/\b(?:customer|client|billed\s+to|bill\s+to|buyer|gahak|grahak)\s*:\s*([^\n,;]+?)(?=\s+(?:date|dated|invoice|receipt|grand\s+total|subtotal|tax|total|due)\b|[,;\n]|$)/i);
        if (customer === 'Not found') customer = labelledName(/(?:گاہک|خریدار|کلائنٹ|العميل|المشتري)\s*[:：]\s*([^\n,;]+)/);

        let invoiceNumber = 'Not found';
        const labeledInv = trimmed.match(/(?:INVOICE|RECEIPT|STATEMENT|SOW|ORDER|REC|BILL|DOC)\s*(?:#|No\.?|Number)?\s*:?\s*([A-Za-z0-9][A-Za-z0-9\-_]{1,24})/i)
            || trimmed.match(/(?:رسید|انوائس|بل)\s*(?:نمبر|#)?\s*[:：]?\s*([A-Za-z0-9][A-Za-z0-9\-_]{1,24})/)
            || trimmed.match(/(?:رقم\s+الفاتورة|فاتورة)\s*(?:#)?\s*[:：]?\s*([A-Za-z0-9][A-Za-z0-9\-_]{1,24})/);
        if (labeledInv && /\d/.test(labeledInv[1])
            && !/^(?:date|dated|total|subtotal|tax|paid|due|amount|invoice|receipt)$/i.test(labeledInv[1].trim())) {
            invoiceNumber = labeledInv[1].trim();
        } else {
            const codeInv = trimmed.match(/\b([A-Za-z]{1,6}-\d{2,10}(?:-\d+)?)\b/);
            if (codeInv) invoiceNumber = codeInv[1].trim();
        }

        const datePattern = '([0-9]{4}[-/.](?:1[0-2]|0?[1-9])[-/.](?:3[01]|[12]\\d|0?[1-9])|[0-9]{1,2}[\\/\\-][0-9]{1,2}[\\/\\-][0-9]{4})';
        let date = 'Not found';
        const labeledDate = trimmed.match(new RegExp('(?:Date|Dated|Tareekh|تاریخ|التاريخ)\\s*[:：]\\s*' + datePattern, 'i'));
        if (labeledDate) date = labeledDate[1].replace(/[/.]/g, '-');
        else {
            const isoDate = trimmed.match(/\b([0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{1,2}\/[0-9]{1,2}\/[0-9]{4})\b/);
            if (isoDate) date = isoDate[1].trim();
        }

        let dueDate = 'Not found';
        const dueMatch = trimmed.match(/(?:Due\s+Date|Payment\s+Terms|Terms|Adaigi\s+ki\s+Tareekh|آخری\s+تاریخ|ادائیگی\s+کی\s+تاریخ|تاريخ\s+الاستحقاق)\s*[:：]\s*([^\n\r,]+)/i);
        if (dueMatch) dueDate = dueMatch[1].trim();

        const discount = ocrSummaryAmount(lines, OCR_SUMMARY_KEYWORDS.discount);
        const shipping = ocrSummaryAmount(lines, OCR_SUMMARY_KEYWORDS.shipping);
        const subtotal = ocrSummaryAmount(lines, OCR_SUMMARY_KEYWORDS.subtotal);
        let tax = ocrSummaryAmount(lines, OCR_SUMMARY_KEYWORDS.tax);
        let taxRate = null;
        const taxRateMatch = trimmed.match(new RegExp(OCR_SUMMARY_KEYWORDS.tax + '\\s*\\(?\\s*([0-9]+(?:[.,][0-9]+)?)\\s*%', 'i'));
        if (taxRateMatch) taxRate = parseOcrAmount(taxRateMatch[1]);
        const amountPaid = ocrSummaryAmount(lines, OCR_SUMMARY_KEYWORDS.paid);
        const balanceDue = ocrSummaryAmount(lines, OCR_SUMMARY_KEYWORDS.balance);
        let total = ocrSummaryAmount(lines, OCR_TOTAL_KEYWORDS);
        if (total === null) {
            total = ocrSummaryAmount(lines, OCR_PLAIN_TOTAL_KEYWORDS,
                new RegExp('(?:' + OCR_SUMMARY_KEYWORDS.subtotal + '|' + OCR_SUMMARY_KEYWORDS.discount + '|'
                    + OCR_SUMMARY_KEYWORDS.shipping + '|' + OCR_SUMMARY_KEYWORDS.tax + '|'
                    + OCR_SUMMARY_KEYWORDS.paid + '|' + OCR_SUMMARY_KEYWORDS.balance
                    + '|\\bqty\\b|\\bquantity\\b|unit\\s+price)', 'i'));
        }
        if (total === null) {
            const trailing = trimmed.match(new RegExp('(?:' + OCR_CURRENCY_PATTERN + '\\s*)?(' + OCR_AMOUNT_PATTERN + ')\\s*(?:' + OCR_CURRENCY_PATTERN + '\\s*)?(?:total|kul|کل)\\b', 'i'));
            if (trailing) total = parseOcrAmount(trailing[1]);
        }

        let paymentStatus = 'Not found';
        const statusExplicit = trimmed.match(/(?:Payment\s*Status|Status)\s*:\s*(Paid|Pending|Unpaid|Due|Overdue|Cancelled|Draft)/i);
        if (statusExplicit) {
            paymentStatus = statusExplicit[1].charAt(0).toUpperCase() + statusExplicit[1].slice(1).toLowerCase();
        } else if (amountPaid !== null && total !== null && amountPaid > 0 && amountPaid < total) {
            paymentStatus = 'Partially Paid';
        } else if (/\b(?:total\s+paid|payment\s+received|paid\s+in\s+full)\b/i.test(trimmed)
            || (amountPaid !== null && total !== null && amountPaid >= total)) {
            paymentStatus = 'Paid';
        } else if (balanceDue !== null && balanceDue > 0) {
            paymentStatus = 'Pending';
        }

        const items = [];
        const pushItem = (description, quantity, unitPrice, rowTotal) => {
            const desc = String(description || '').trim().replace(/[-–:\s]+$/, '');
            if (!desc || desc.length < 2 || ocrIsSummaryDescription(desc)) return;
            if (rowTotal === null && quantity !== null && unitPrice !== null) {
                rowTotal = Math.round(quantity * unitPrice * 100) / 100;
            }
            if (rowTotal === null && unitPrice !== null && quantity === null) rowTotal = unitPrice;
            items.push({ description: desc, quantity, unit_price: unitPrice, total: rowTotal });
        };

        // Column-table invoices: "Description Qty Unit Price Total" header + rows.
        const headerIdx = lines.findIndex(l => /\b(?:description|item|product|service)\b/i.test(l)
            && /\b(?:qty|quantity)\b/i.test(l)
            && /\b(?:total|amount|unit\s+price|price|rate)\b/i.test(l));
        if (headerIdx !== -1) {
            for (let i = headerIdx + 1; i < lines.length; i++) {
                const line = lines[i];
                if (ocrIsSummaryDescription(line)) break;
                const cells = line.split(/\s*(?:\||\t)\s*/).filter(Boolean);
                const rowText = cells.length >= 3 ? cells.join(' ') : line;
                let m = rowText.match(new RegExp('^(.+?)\\s+(\\d+(?:[.,]\\d+)?)\\s+(?:' + OCR_CURRENCY_PATTERN + '\\s*)?(' + OCR_AMOUNT_PATTERN + ')\\s+(?:' + OCR_CURRENCY_PATTERN + '\\s*)?(' + OCR_AMOUNT_PATTERN + ')(?:\\s*' + OCR_CURRENCY_PATTERN + ')?$', 'i'));
                if (m) {
                    pushItem(m[1], parseOcrAmount(m[2]), parseOcrAmount(m[3]), parseOcrAmount(m[4]));
                    continue;
                }
                m = rowText.match(new RegExp('^(.+?)\\s+(\\d+(?:[.,]\\d+)?)\\s+(?:' + OCR_CURRENCY_PATTERN + '\\s*)?(' + OCR_AMOUNT_PATTERN + ')(?:\\s*' + OCR_CURRENCY_PATTERN + ')?$', 'i'));
                if (m) pushItem(m[1], parseOcrAmount(m[2]), null, parseOcrAmount(m[3]));
            }
        }

        // Labelled rows: "1. Blue Notebook - Qty: 1 - Unit Price: Rs 900 - Total: Rs 900"
        // (labels: Qty|Quantity, Unit\s*Price|Price|Rate, Total)
        if (items.length === 0) lines.forEach(l => {
            const lm = l.match(new RegExp('^\\s*(?:\\d+[.)]\\s*|[-•*]\\s*)?(.+?)\\s*[-–|,;]?\\s*(?:Qty|Quantity|Miqdaar|مقدار|الكمية)\\s*:?\\s*(\\d+(?:[.,]\\d+)?)\\s*[-–|,;]?\\s*(?:Unit\\s*Price|Price|Rate|Qeemat|قیمت|السعر)\\s*:?\\s*(?:' + OCR_CURRENCY_PATTERN + '\\s*)?(' + OCR_AMOUNT_PATTERN + ')\\s*[-–|,;]?\\s*(?:Line\\s*)?(?:Total|Kul|کل)\\s*:?\\s*(?:' + OCR_CURRENCY_PATTERN + '\\s*)?(' + OCR_AMOUNT_PATTERN + ')', 'i'));
            if (!lm) return;
            pushItem(lm[1], parseOcrAmount(lm[2]), parseOcrAmount(lm[3]), parseOcrAmount(lm[4]));
        });

        if (items.length === 0) lines.forEach(l => {
            const itemMatch = l.match(new RegExp('^(?:\\d+[.)]|[-•*])\\s*([^@\\$\\-]+?)\\s*(?:[-–]|@|\\(Qty:|:)\\s*(?:Qty:\\s*(\\d+(?:[.,]\\d+)?)|(\\d+(?:[.,]\\d+)?)\\s*@)?\\s*(?:' + OCR_CURRENCY_PATTERN + '\\s*)?(' + OCR_AMOUNT_PATTERN + ')\\s*(?:=|Total:)?\\s*(?:' + OCR_CURRENCY_PATTERN + '\\s*)?(' + OCR_AMOUNT_PATTERN + ')?', 'i'));
            if (!itemMatch) return;
            const qty = itemMatch[2] || itemMatch[3] ? parseOcrAmount(itemMatch[2] || itemMatch[3]) : null;
            const rate = parseOcrAmount(itemMatch[4]);
            const rowTot = itemMatch[5] ? parseOcrAmount(itemMatch[5])
                : (qty !== null && rate !== null ? Math.round(qty * rate * 100) / 100 : rate);
            pushItem(itemMatch[1], qty, rate, rowTot);
        });

        if (items.length === 0) {
            const inlineRegex = new RegExp('\\b(\\d+(?:[.,]\\d+)?)\\s*[x×]\\s*([^$€£,\\n\\r=]*?)\\s*(?:@\\s*)?(?:' + OCR_CURRENCY_PATTERN + '\\s*)(' + OCR_AMOUNT_PATTERN + ')(?:\\s*=\\s*(?:' + OCR_CURRENCY_PATTERN + '\\s*)?(' + OCR_AMOUNT_PATTERN + '))?', 'gi');
            let m;
            while ((m = inlineRegex.exec(trimmed)) !== null) {
                const qty = parseOcrAmount(m[1]);
                const unitPrice = parseOcrAmount(m[3]);
                const lineTotal = m[4] ? parseOcrAmount(m[4])
                    : (qty !== null && unitPrice !== null ? Math.round(qty * unitPrice * 100) / 100 : null);
                if (m[2].trim()) pushItem(m[2], qty, unitPrice, lineTotal);
            }
        }

        if (items.length === 0) {
            const descFirstRegex = new RegExp('(?:^|[,;\\n])\\s*([^$€£,;\\n=]*?)\\s+(?:(\\d+(?:[.,]\\d+)?)\\s*[x×]\\s*|[x×]\\s*(\\d+(?:[.,]\\d+)?)\\s*@?\\s*)(?:' + OCR_CURRENCY_PATTERN + '\\s*)(' + OCR_AMOUNT_PATTERN + ')(?:\\s*=\\s*(?:' + OCR_CURRENCY_PATTERN + '\\s*)?(' + OCR_AMOUNT_PATTERN + '))?', 'gi');
            let dm;
            while ((dm = descFirstRegex.exec(trimmed)) !== null) {
                const desc = dm[1].trim().replace(/^(?:\d+[.)]|[-•*])\s*/, '');
                const qty = parseOcrAmount(dm[2] || dm[3]);
                const unitPrice = parseOcrAmount(dm[4]);
                const lineTotal = dm[5] ? parseOcrAmount(dm[5])
                    : (qty !== null && unitPrice !== null ? Math.round(qty * unitPrice * 100) / 100 : null);
                pushItem(desc, qty, unitPrice, lineTotal);
            }
        }

        if (items.length === 0) {
            const qtyFirstRegex = new RegExp('(?:^|[,;]|\\bItems?:)\\s*([^,;:=]*?)\\s+(?:Qty:?\\s*)?(\\d+(?:[.,]\\d+)?)\\s*[x×]\\s*(?:' + OCR_CURRENCY_PATTERN + '\\s*)?(' + OCR_AMOUNT_PATTERN + ')(?:\\s*=\\s*(?:' + OCR_CURRENCY_PATTERN + '\\s*)?(' + OCR_AMOUNT_PATTERN + '))?', 'gi');
            let qm;
            while ((qm = qtyFirstRegex.exec(trimmed)) !== null) {
                const desc = qm[1].trim().replace(/^(?:\d+[.)]|[-•*])\s*/, '');
                const qty = parseOcrAmount(qm[2]);
                const unitPrice = parseOcrAmount(qm[3]);
                const lineTotal = qm[4] ? parseOcrAmount(qm[4])
                    : (qty !== null && unitPrice !== null ? Math.round(qty * unitPrice * 100) / 100 : null);
                const arithmeticOk = !qm[4] || (qty !== null && unitPrice !== null && lineTotal !== null
                    && Math.abs(qty * unitPrice - lineTotal) < 0.01);
                if (arithmeticOk) pushItem(desc, qty, unitPrice, lineTotal);
            }
        }

        if (items.length === 0) {
            // Plain amount lines with an explicit currency marker, e.g.
            // "Item A Rs 900", "Aata 900 rupay", "آٹا 900 روپے", "Beratung 1.234,56 €".
            lines.forEach(l => {
                let m = l.match(new RegExp('^\\s*(?:\\d+[.)]\\s*|[-•*]\\s*)?(.+?)\\s*[:\\-]?\\s*(?:' + OCR_CURRENCY_PATTERN + ')\\s*(' + OCR_AMOUNT_PATTERN + ')\\s*$', 'i'));
                if (!m) {
                    m = l.match(new RegExp('^\\s*(?:\\d+[.)]\\s*|[-•*]\\s*)?(.+?)\\s*[:\\-]?\\s*(' + OCR_AMOUNT_PATTERN + ')\\s*(?:' + OCR_CURRENCY_PATTERN + ')\\s*$', 'i'));
                }
                if (!m) return;
                const desc = m[1].trim();
                if (/[:：]$/.test(desc) || /\b(?:qty|quantity|unit\s+price)\b/i.test(desc)) return;
                pushItem(desc, null, null, parseOcrAmount(m[2]));
            });
        }

        return finish({
            vendor_name: vendor,
            customer_name: customer,
            document_type: requestedType
                || (/receipt|رسید/i.test(trimmed) ? 'Receipt'
                    : (/statement|sow|contract/i.test(trimmed) ? 'Contract' : 'Invoice')),
            invoice_number: invoiceNumber,
            date, due_date: dueDate,
            payment_status: paymentStatus,
            currency: detectedCurrency,
            line_items: items,
            subtotal, tax_amount: tax, tax_rate: taxRate,
            discount, shipping, amount_paid: amountPaid, balance_due: balanceDue,
            total_amount: total,
            extraction_source: sourceLabel === 'server' ? 'Deterministic Parser (Strict)' : 'Local Parser (Strict)'
        });
    }

    function sanitizeOcrLlmResult(raw, sourceText = '', currency = 'USD') {
        const obj = (raw && typeof raw === 'object') ? { ...raw } : {};
        const trimmed = String(sourceText || '').trim();
        const hasExplicitSubtotal = trimmed ? new RegExp(OCR_SUMMARY_KEYWORDS.subtotal, 'i').test(normalizeOcrDigits(trimmed)) : true;
        const hasExplicitTax = trimmed ? new RegExp(OCR_SUMMARY_KEYWORDS.tax, 'i').test(normalizeOcrDigits(trimmed)) : true;
        const items = Array.isArray(obj.line_items)
            ? obj.line_items.filter(it => it && typeof it === 'object').map((it) => {
                const desc = normalizeOcrField(it.description, '');
                return {
                    description: desc || null,
                    quantity: cleanOcrNumber(it.quantity),
                    unit_price: cleanOcrNumber(it.unit_price),
                    total: cleanOcrNumber(it.total)
                };
            })
            : [];
        const rawVendor = normalizeOcrField(obj.vendor_name);
        const vendorEcho = trimmed && rawVendor !== 'Not found'
            && (rawVendor.length > 80
                || (trimmed.toLowerCase().includes(rawVendor.toLowerCase())
                    && /\b(?:invoice|grand total|items?)\b/i.test(rawVendor)));
        const sanitized = {
            vendor_name: vendorEcho ? 'Not found' : rawVendor,
            customer_name: normalizeOcrField(obj.customer_name || obj.customer || obj.client),
            document_type: normalizeOcrField(obj.document_type, 'Document'),
            invoice_number: normalizeOcrField(obj.invoice_number),
            date: normalizeOcrField(obj.date),
            due_date: normalizeOcrField(obj.due_date),
            currency: normalizeOcrField(obj.currency, currency || 'USD'),
            subtotal: hasExplicitSubtotal ? cleanOcrNumber(obj.subtotal) : null,
            tax_rate: hasExplicitTax ? cleanOcrNumber(obj.tax_rate) : null,
            tax_amount: hasExplicitTax ? cleanOcrNumber(obj.tax_amount) : null,
            discount: cleanOcrNumber(obj.discount),
            shipping: cleanOcrNumber(obj.shipping),
            amount_paid: cleanOcrNumber(obj.amount_paid),
            balance_due: cleanOcrNumber(obj.balance_due),
            total_amount: cleanOcrNumber(obj.total_amount),
            payment_status: normalizeOcrField(obj.payment_status),
            extraction_source: normalizeOcrField(obj.extraction_source, 'Cloud Vision / AI Extractor'),
            line_items: items,
            notes: typeof obj.notes === 'string' ? obj.notes.slice(0, 2000) : '',
            raw_text: typeof obj.raw_text === 'string' && obj.raw_text.trim()
                ? obj.raw_text.slice(0, OCR_TEXT_LIMIT)
                : trimmed
        };
        // Deterministic amounts override the AI ONLY when the parser's own
        // arithmetic verifies; otherwise AI amounts stand and the parser
        // only fills fields the AI left empty (r150 H-3).
        const det = trimmed ? deterministicOcrCore(trimmed, 'auto', currency, 'server') : null;
        if (det) {
            const fill = (key) => {
                if ((sanitized[key] === null || sanitized[key] === 'Not found')
                    && det[key] !== null && det[key] !== 'Not found' && det[key] !== undefined) {
                    sanitized[key] = det[key];
                }
            };
            ['vendor_name', 'customer_name', 'invoice_number', 'date', 'due_date',
                'payment_status', 'subtotal', 'tax_amount', 'tax_rate', 'discount',
                'shipping', 'amount_paid', 'balance_due', 'total_amount'].forEach(fill);
            if (!sanitized.line_items.length && det.line_items.length) {
                sanitized.line_items = det.line_items;
            }
            if (det.arithmetic_status === 'ok' && det.line_items.length) {
                sanitized.line_items = det.line_items;
                sanitized.subtotal = det.subtotal;
                sanitized.tax_amount = det.tax_amount;
                sanitized.tax_rate = det.tax_rate;
                sanitized.discount = det.discount;
                sanitized.shipping = det.shipping;
                sanitized.amount_paid = det.amount_paid;
                sanitized.balance_due = det.balance_due;
                sanitized.total_amount = det.total_amount;
                sanitized.currency = det.currency;
            }
        }
        return { ...sanitized, ...computeOcrVerification(sanitized, trimmed) };
    }

    // ---- Pure UI-state helpers (unit-tested) ----
    function getOcrExportBlockReason(result, flags = {}) {
        if (!result) return 'no-result';
        if (result.is_sample || flags.isSample) return 'sample';
        if (flags.isStale) return 'stale';
        return null;
    }

    function ocrCurrencyChangeDecision(result, nextCurrency, flags = {}) {
        if (!result || flags.isStale) return { allowed: true, reason: 'next-extraction' };
        if (!nextCurrency || nextCurrency === result.currency) return { allowed: true, reason: 'same' };
        return { allowed: false, reason: 'no-conversion', keepCurrency: result.currency };
    }

    function ocrTextLimitWarning(text) {
        const length = String(text || '').length;
        if (length <= OCR_TEXT_LIMIT) return null;
        return `Document text is ${length.toLocaleString('en-US')} characters — over the ${OCR_TEXT_LIMIT.toLocaleString('en-US')} character limit. Shorten it before extracting; nothing was cut automatically.`;
    }

    function ocrIntentKey(parts) {
        const joined = (Array.isArray(parts) ? parts : [parts]).join('|');
        let hash = 5381;
        for (let i = 0; i < joined.length; i++) hash = ((hash << 5) + hash + joined.charCodeAt(i)) >>> 0;
        return 'ocr-' + hash.toString(36) + '-' + joined.length;
    }

    function getOrCreateOcrRequestId(intentKey, existing, generate) {
        if (existing && existing.key === intentKey && existing.requestId) {
            return { key: intentKey, requestId: existing.requestId, reused: true };
        }
        return { key: intentKey, requestId: generate(), reused: false };
    }

    function csvOcrCell(value) {
        if (typeof value === 'number' && Number.isFinite(value)) return String(value);
        let s = value === null || value === undefined ? '' : String(value);
        if (/^\s*[=+\-@\t\r]/.test(s)) s = "'" + s;
        return '"' + s.replace(/"/g, '""') + '"';
    }

    function buildOcrSummaryText(result, symbol = '$') {
        const money = (val) => {
            const n = cleanOcrNumber(val);
            return n === null ? 'Not found' : `${symbol}${n.toFixed(2)}`;
        };
        const lines = [
            `Vendor: ${normalizeOcrField(result.vendor_name)}`,
            `Customer: ${normalizeOcrField(result.customer_name)}`,
            `Doc #: ${normalizeOcrField(result.invoice_number)}`,
            `Date: ${normalizeOcrField(result.date)}`,
            `Due Date: ${normalizeOcrField(result.due_date)}`,
            `Currency: ${normalizeOcrField(result.currency, 'USD')}`,
            '',
            'Line Items:'
        ];
        const items = Array.isArray(result.line_items) ? result.line_items : [];
        if (!items.length) lines.push('- No line items found');
        items.forEach(it => {
            const qty = cleanOcrNumber(it.quantity);
            const unit = cleanOcrNumber(it.unit_price);
            lines.push(`- ${it.description || '—'}${qty !== null ? ` × ${qty}` : ''}${unit !== null ? ` @ ${money(unit)}` : ''} = ${money(it.total)}`);
        });
        lines.push(
            '',
            `Subtotal: ${money(result.subtotal)}`,
            `Tax: ${money(result.tax_amount)}`,
            `Discount: ${money(result.discount)}`,
            `Shipping: ${money(result.shipping)}`,
            `Total: ${money(result.total_amount)}`,
            `Amount Paid: ${money(result.amount_paid)}`,
            `Balance Due: ${money(result.balance_due)}`,
            `Payment Status: ${normalizeOcrField(result.payment_status)}`
        );
        return lines.join('\n');
    }

    function deterministicClientOcr(text, docType, currency) {
        const trimmed = (text || '').trim();
        if (typeof SAMPLE_DOCS !== 'undefined' && typeof SAMPLE_PARSED !== 'undefined') {
            for (const [key, sampleText] of Object.entries(SAMPLE_DOCS)) {
                if (sampleText.trim() === trimmed && SAMPLE_PARSED[key]) {
                    const parsedClone = JSON.parse(JSON.stringify(SAMPLE_PARSED[key]));
                    parsedClone.is_sample = true;
                    parsedClone.raw_text = trimmed;
                    Object.assign(parsedClone, computeOcrVerification(parsedClone, trimmed));
                    return parsedClone;
                }
            }
        }
        return deterministicOcrCore(text, docType, currency, 'client');
    }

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

    function switchTab(tabName) {
        state.activeTab = tabName;
        const tabs = [
            { name: 'structured', btn: tabStructured, pane: paneStructured },
            { name: 'json', btn: tabJson, pane: paneJson },
            { name: 'text', btn: tabText, pane: paneText }
        ];

        tabs.forEach(t => {
            const isActive = t.name === tabName;
            if (t.btn) {
                t.btn.classList.toggle('active', isActive);
                t.btn.setAttribute('aria-selected', String(isActive));
                t.btn.tabIndex = isActive ? 0 : -1;
            }
            if (t.pane) {
                t.pane.classList.toggle('active', isActive);
                t.pane.hidden = !isActive;
            }
        });
    }

    function formatOcrMoney(val, symbol) {
        const n = cleanOcrNumber(val);
        return n === null ? 'Not found' : `${symbol}${n.toFixed(2)}`;
    }

    // Deterministic parse of the user's own text is authoritative for
    // amounts: an API/LLM result must never override labelled line items
    // or the stated grand total (live fail: API returned total 900, no
    // items, for a 900+800=1,700 labelled invoice). AI may only fill
    // vendor/date/invoice fields the deterministic parse could not find.
    function mergeAuthoritativeOcr(upstream, rawText, docType, currency) {
        const text = String(rawText || '').trim();
        if (!text || !upstream || upstream.is_sample) return upstream;
        const det = deterministicClientOcr(text, docType || 'auto', currency || upstream.currency || 'USD');
        if (!det.line_items.length && det.total_amount === null) return upstream;
        const merged = { ...upstream };
        // Fill only fields the upstream result left empty.
        const fill = (key) => {
            if ((merged[key] === null || merged[key] === undefined || merged[key] === 'Not found')
                && det[key] !== null && det[key] !== undefined && det[key] !== 'Not found') {
                merged[key] = det[key];
            }
        };
        ['vendor_name', 'customer_name', 'invoice_number', 'date', 'due_date',
            'payment_status', 'subtotal', 'tax_amount', 'tax_rate', 'discount',
            'shipping', 'amount_paid', 'balance_due', 'total_amount'].forEach(fill);
        if (!Array.isArray(merged.line_items) || !merged.line_items.length) {
            merged.line_items = det.line_items;
        }
        if (!merged.raw_text) merged.raw_text = det.raw_text || text;
        // Deterministic amounts override the AI ONLY when the parser's own
        // arithmetic verifies (r150 H-3) — a parser mistake must never
        // lock in over a correct AI result.
        if (det.arithmetic_status === 'ok' && det.line_items.length) {
            merged.line_items = det.line_items;
            merged.subtotal = det.subtotal;
            merged.tax_amount = det.tax_amount;
            merged.tax_rate = det.tax_rate;
            merged.discount = det.discount;
            merged.shipping = det.shipping;
            merged.amount_paid = det.amount_paid;
            merged.balance_due = det.balance_due;
            merged.total_amount = det.total_amount;
            merged.currency = det.currency;
        }
        return { ...merged, ...computeOcrVerification(merged, text) };
    }

    function syncOcrDemoBanner(isSampleDoc) {
        const demoBanner = document.getElementById('ocrDemoBanner');
        if (!demoBanner) return;
        const show = Boolean(isSampleDoc);
        demoBanner.hidden = !show;
        demoBanner.style.display = show ? '' : 'none';
    }

    function renderExtraction(data, rawText) {
        // An upstream result must not echo the whole input (or an invoice
        // code / total line) as the vendor heading.
        if (data && !data.is_sample) {
            const v = normalizeOcrField(data.vendor_name);
            const raw = String(rawText || '').trim();
            if (v !== 'Not found' && (v === raw || v.length > 80
                || /^[A-Za-z]{1,6}-\d{2,}/.test(v)
                || /[$€£]/.test(v)
                || /\b(?:grand\s+total|subtotal)\b/i.test(v))) {
                data = { ...data, vendor_name: 'Not found' };
            }
        }
        data = mergeAuthoritativeOcr(data, rawText);
        const verified = data ? { ...data, ...computeOcrVerification(data, rawText) } : data;
        state.currentResult = verified;
        state.resultStale = false;
        syncOcrDemoBanner(Boolean(verified?.is_sample));
        if (currencySelect && verified?.currency) {
            const hasOption = Array.from(currencySelect.options || []).some(opt => opt.value === verified.currency);
            if (hasOption) currencySelect.value = verified.currency;
        }
        if (!resultCard) return;

        resultCard.hidden = false;
        resultCard.classList.remove('is-empty');

        if (vendorNameEl) vendorNameEl.textContent = normalizeOcrField(verified.vendor_name);
        if (customerNameEl) customerNameEl.textContent = normalizeOcrField(verified.customer_name);
        if (docTypeBadgeEl) {
            const typeLabel = { invoice: 'Invoice', receipt: 'Receipt', contract: 'Contract', expense: 'Expense' }[String(verified.document_type || '').toLowerCase()];
            docTypeBadgeEl.textContent = typeLabel || normalizeOcrField(verified.document_type, 'Document');
        }
        if (invoiceNumEl) invoiceNumEl.textContent = normalizeOcrField(verified.invoice_number);
        if (dateEl) dateEl.textContent = normalizeOcrField(verified.date);
        if (dueDateEl) dueDateEl.textContent = normalizeOcrField(verified.due_date);
        if (paymentStatusEl) {
            const statusText = normalizeOcrField(verified.payment_status);
            paymentStatusEl.textContent = statusText;
            const lowerStatus = String(statusText).toLowerCase();
            paymentStatusEl.className = 'ocr-status-pill ' + (lowerStatus === 'paid' ? 'status-paid'
                : (lowerStatus === 'overdue' || lowerStatus === 'not found' ? 'status-overdue' : 'status-pending'));
        }
        if (confidenceEl) {
            confidenceEl.textContent = verified.is_sample
                ? `${verified.extraction_source || 'Sample Preset'} (Sample)`
                : (verified.extraction_source || 'Extracted');
        }

        let verifyBanner = document.getElementById('ocrVerificationBanner');
        if (!verifyBanner) {
            verifyBanner = document.createElement('div');
            verifyBanner.id = 'ocrVerificationBanner';
            verifyBanner.setAttribute('role', 'status');
            verifyBanner.style.cssText = 'margin:10px 0; padding:10px 12px; border-radius:8px; font-size:0.84rem; line-height:1.45;';
            resultCard.insertBefore(verifyBanner, document.getElementById('ocrPaneStructured'));
        }
        if (verified.arithmetic_status === 'ok') {
            verifyBanner.hidden = false;
            verifyBanner.style.background = 'rgba(52,211,153,0.12)';
            verifyBanner.style.border = '1px solid rgba(52,211,153,0.35)';
            verifyBanner.style.color = '#6ee7b7';
            verifyBanner.textContent = '✓ ' + (verified.arithmetic_message || 'Arithmetic verified — line items sum to the stated total.');
        } else if (verified.arithmetic_warning || verified.verification_warning) {
            verifyBanner.hidden = false;
            verifyBanner.style.background = verified.arithmetic_status === 'mismatch' ? 'rgba(239,68,68,0.14)' : 'rgba(245,158,11,0.12)';
            verifyBanner.style.border = verified.arithmetic_status === 'mismatch' ? '1px solid rgba(239,68,68,0.35)' : '1px solid rgba(245,158,11,0.34)';
            verifyBanner.style.color = verified.arithmetic_status === 'mismatch' ? '#fca5a5' : '#fde68a';
            verifyBanner.textContent = String(verified.verification_warning || verified.arithmetic_warning).replace(/\*\*/g, '');
        } else {
            verifyBanner.hidden = true;
            verifyBanner.textContent = '';
        }

        const curr = verified.currency || 'USD';
        const symbol = getCurrencySymbol(curr);

        // Render line items (never fabricate placeholder line items)
        if (lineItemsBody) {
            lineItemsBody.innerHTML = '';
            const items = Array.isArray(verified.line_items) ? verified.line_items : [];
            if (items.length === 0) {
                const tr = document.createElement('tr');
                tr.innerHTML = `<td colspan="4" style="text-align:center; color:#94a3b8; font-size:0.85rem;">No line items found in document.</td>`;
                lineItemsBody.appendChild(tr);
            } else {
                items.forEach(item => {
                    const tr = document.createElement('tr');
                    const unitNum = cleanOcrNumber(item.unit_price);
                    const totNum = cleanOcrNumber(item.total);
                    const qtyNum = cleanOcrNumber(item.quantity);
                    tr.innerHTML = `
                        <td class="ocr-item-desc">${escapeHtml(item.description || '—')}</td>
                        <td class="ocr-item-qty">${qtyNum === null ? '—' : escapeHtml(String(qtyNum))}</td>
                        <td class="ocr-item-rate">${unitNum === null ? '—' : `${symbol}${unitNum.toFixed(2)}`}</td>
                        <td class="ocr-item-total">${totNum === null ? '—' : `${symbol}${totNum.toFixed(2)}`}</td>
                    `;
                    lineItemsBody.appendChild(tr);
                });
            }
        }

        if (subtotalEl) subtotalEl.textContent = formatOcrMoney(verified.subtotal, symbol);
        if (taxEl) {
            const taxNum = cleanOcrNumber(verified.tax_amount);
            const rateNum = cleanOcrNumber(verified.tax_rate);
            if (taxNum === null && rateNum === null) {
                taxEl.textContent = 'Not found';
            } else if (taxNum !== null && rateNum !== null) {
                taxEl.textContent = `${symbol}${taxNum.toFixed(2)} (${rateNum}%)`;
            } else if (taxNum !== null) {
                taxEl.textContent = `${symbol}${taxNum.toFixed(2)}`;
            } else {
                taxEl.textContent = `Not found (${rateNum}%)`;
            }
        }
        if (totalEl) totalEl.textContent = formatOcrMoney(verified.total_amount, symbol);
        const toggleRow = (rowEl, valueEl, value) => {
            const n = cleanOcrNumber(value);
            if (rowEl) rowEl.hidden = n === null;
            if (valueEl) valueEl.textContent = n === null ? '—' : `${symbol}${n.toFixed(2)}`;
        };
        toggleRow(discountRowEl, discountEl, verified.discount);
        toggleRow(shippingRowEl, shippingEl, verified.shipping);
        toggleRow(paidRowEl, amountPaidEl, verified.amount_paid);
        toggleRow(balanceRowEl, balanceDueEl, verified.balance_due);

        // JSON View
        if (jsonViewEl) {
            jsonViewEl.textContent = JSON.stringify(verified, null, 2);
        }

        // Raw Text View: the document's actual extracted text (for
        // image/PDF this is the Vision model's raw_text), never JSON.
        if (rawTextViewEl) {
            rawTextViewEl.textContent = verified.raw_text || rawText
                || t('No raw text was returned for this document.');
        }
    }

    function getCurrencySymbol(curr) {
        const code = String(curr || 'USD').toUpperCase();
        if (code === 'EUR') return '€';
        if (code === 'GBP') return '£';
        if (code === 'PKR') return 'PKR ';
        if (code === 'AED') return 'AED ';
        if (code === 'SAR') return 'SAR ';
        if (code === 'CAD') return 'CA$';
        return '$';
    }

    function escapeHtml(str) {
        if (!str) return '';
        return String(str).replace(/[&<>"']/g, s => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[s]);
    }

    function setOcrStatus(message, kind = 'info') {
        if (!statusEl) return;
        statusEl.textContent = message;
        statusEl.className = 'ocr-status-msg ' + kind;
    }

    // Estimated Vision charge range shown BEFORE extraction. Billing is
    // measured tokens x2.5 (Smart rate) + image/PDF surcharge; the final
    // charge comes from actual usage and is shown after extraction.
    function estimateOcrVisionCredits() {
        const surcharge = String(state.uploadedFileType || '').startsWith('image/') ? 2 : 1;
        const low = Math.round((1200 * 2.5 / 1000 + surcharge) * 10) / 10;
        const high = Math.round((3600 * 2.5 / 1000 + surcharge) * 10) / 10;
        return { low, high, surcharge };
    }

    function currentOcrIntentKey() {
        return ocrIntentKey([
            state.uploadedFileName || '', state.uploadedFileSize || 0,
            textInput ? textInput.value : '',
            docTypeSelect ? docTypeSelect.value : 'auto',
            currencySelect ? currencySelect.value : 'USD'
        ]);
    }

    function refreshExtractButton() {
        if (!extractBtn || state.isProcessing) return;
        const hasBinary = Boolean(state.uploadedFileData);
        const intentKey = currentOcrIntentKey();
        if (state.pendingIntent && state.pendingIntent.key === intentKey && state.pendingIntent.unconfirmed) {
            extractBtn.innerHTML = '<i class="fas fa-rotate-right"></i> ' + escapeHtml(t('Retry extraction (same request — will not double-charge)'));
            return;
        }
        if (hasBinary && state.confirmArmedFor === intentKey) {
            const est = estimateOcrVisionCredits();
            extractBtn.innerHTML = '<i class="fas fa-check"></i> ' + escapeHtml(t('Confirm Vision extraction (est. ~{low}–{high} credits)', { low: est.low, high: est.high }));
            return;
        }
        if (hasBinary) {
            const est = estimateOcrVisionCredits();
            extractBtn.innerHTML = '<i class="fas fa-wand-magic-sparkles"></i> ' + escapeHtml(t('Extract with Vision AI (est. ~{low}–{high} credits)', { low: est.low, high: est.high }));
            return;
        }
        extractBtn.innerHTML = '<i class="fas fa-wand-magic-sparkles"></i> ' + escapeHtml(t('Extract Structured Data — 0 credits (local)'));
    }

    function markResultStale() {
        state.confirmArmedFor = null;
        if (state.currentResult && !state.currentResult.is_sample) {
            state.resultStale = true;
        }
        refreshExtractButton();
    }

    function clearResultForNewInput() {
        state.currentResult = null;
        state.resultStale = false;
        state.confirmArmedFor = null;
        syncOcrDemoBanner(false);
        window.JEVEXA_CLEAR_USED_CREDITS_FOOTER?.(resultCard, 'ocrCreditReceipt');
        if (vendorNameEl) vendorNameEl.textContent = t('No extraction yet');
        if (customerNameEl) customerNameEl.textContent = '—';
        if (invoiceNumEl) invoiceNumEl.textContent = '—';
        if (dateEl) dateEl.textContent = '—';
        if (dueDateEl) dueDateEl.textContent = '—';
        if (paymentStatusEl) paymentStatusEl.textContent = '—';
        if (confidenceEl) confidenceEl.textContent = '—';
        if (lineItemsBody) {
            lineItemsBody.innerHTML = `<tr><td colspan="4" style="text-align:center; color:#94a3b8; font-size:0.85rem;">${escapeHtml(t('Press Extract to see structured data.'))}</td></tr>`;
        }
        if (subtotalEl) subtotalEl.textContent = '—';
        if (taxEl) taxEl.textContent = '—';
        if (totalEl) totalEl.textContent = '—';
        [discountRowEl, shippingRowEl, paidRowEl, balanceRowEl].forEach(row => { if (row) row.hidden = true; });
        if (jsonViewEl) jsonViewEl.textContent = '{}';
        if (rawTextViewEl) rawTextViewEl.textContent = '';
        const banner = document.getElementById('ocrVerificationBanner');
        if (banner) { banner.hidden = true; banner.textContent = ''; }
        refreshExtractButton();
    }

    function updateTextCounter() {
        if (!textCounterEl || !textInput) return;
        const length = textInput.value.length;
        const warning = ocrTextLimitWarning(textInput.value);
        textCounterEl.textContent = warning
            ? t(warning)
            : `${length.toLocaleString('en-US')} / ${OCR_TEXT_LIMIT.toLocaleString('en-US')}`;
        textCounterEl.classList.toggle('is-over-limit', Boolean(warning));
    }

    async function extractDocument() {
        if (state.isProcessing) return;
        const text = textInput ? textInput.value.trim() : '';
        const hasBinary = Boolean(state.uploadedFileData);
        const typedText = Boolean(text) && !state.textIsAutoLoaded;

        // File + typed text is ambiguous: ask explicitly, never silently
        // ignore either input.
        if (hasBinary && typedText && !state.inputSource) {
            if (sourceChoiceEl) sourceChoiceEl.hidden = false;
            setOcrStatus(t('Both a file and typed text are present. Choose “Use file” or “Use text” above — nothing has been extracted or charged yet.'), 'info');
            return;
        }
        const useFile = hasBinary && state.inputSource !== 'text';
        const effectiveText = useFile && state.inputSource === 'file' ? '' : text;

        if (!effectiveText && !useFile) {
            setOcrStatus(t('Please paste document text or choose a sample document above.'), 'error');
            return;
        }
        const limitWarning = ocrTextLimitWarning(effectiveText);
        if (limitWarning) {
            setOcrStatus(t(limitWarning), 'error');
            return;
        }

        const docType = docTypeSelect ? docTypeSelect.value : 'auto';
        const curr = currencySelect ? currencySelect.value : 'USD';
        const session = await getSession();

        // Text/CSV/JSON always parses locally — guest AND signed-in —
        // at a verified 0 credits with no daily-quota burn (r150 H-2).
        if (!useFile) {
            state.isProcessing = true;
            if (extractBtn) extractBtn.disabled = true;
            setOcrStatus(t('Analyzing document layout and structured line items...'), 'loading');
            setTimeout(() => {
                const localData = deterministicClientOcr(effectiveText, docType, curr);
                renderExtraction(localData, effectiveText);
                window.JEVEXA_RENDER_USED_CREDITS_FOOTER?.(resultCard, 0, {
                    id: 'ocrCreditReceipt',
                    allowZero: true,
                    note: t('Local extraction — 0 credits'),
                    insertBefore: '.ocr-actions-bar'
                });
                state.isProcessing = false;
                if (extractBtn) extractBtn.disabled = false;
                refreshExtractButton();
                setOcrStatus(localData.is_sample
                    ? t('Sample document shown. Paste your own text or attach a file to extract real data.')
                    : t('Document structured data extracted locally — 0 credits charged.'), 'info');
                if (!localData.is_sample) window.showToast?.(t('Document data extracted locally — 0 credits!'));
            }, 200);
            return;
        }

        // Image/PDF Vision extraction is the only paid path.
        if (!session) {
            setOcrStatus(t('File "{name}" is attached. Sign in to run Vision AI extraction on images/PDFs, or paste document text for free local parsing.', { name: state.uploadedFileName || 'document' }), 'info');
            window.showToast?.(t('Sign in for image/PDF Vision OCR, or paste text to parse locally.'));
            return;
        }
        if (window.JEVEXA_CONNECTIVITY?.isOnline() === false || (typeof navigator !== 'undefined' && !navigator.onLine)) {
            setOcrStatus(t('You are offline — Vision AI extraction needs a connection. Nothing was charged. Paste document text to parse locally for free.'), 'error');
            return;
        }

        // Explicit confirmation with the estimated cost before any charge.
        const intentKey = currentOcrIntentKey();
        const isRetry = Boolean(state.pendingIntent
            && state.pendingIntent.key === intentKey && state.pendingIntent.unconfirmed);
        if (!isRetry && state.confirmArmedFor !== intentKey) {
            state.confirmArmedFor = intentKey;
            const est = estimateOcrVisionCredits();
            refreshExtractButton();
            setOcrStatus(t('Vision AI extraction is a paid run: estimated ~{low}–{high} credits (final charge by actual usage, shown after extraction). Press Confirm to run it — nothing has been charged yet.', { low: est.low, high: est.high }), 'info');
            return;
        }
        state.confirmArmedFor = null;

        state.isProcessing = true;
        if (extractBtn) {
            extractBtn.disabled = true;
            extractBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> ' + escapeHtml(t('Extracting Data...'));
        }
        setOcrStatus(t('Analyzing document layout and structured line items...'), 'loading');

        // Stable request ID per extraction intent: a retry after a
        // timeout reuses it, so the server can never double-charge.
        const intent = getOrCreateOcrRequestId(intentKey, state.pendingIntent, generateUuid);
        state.pendingIntent = { key: intent.key, requestId: intent.requestId, unconfirmed: false };
        const requestId = intent.requestId;
        const payload = {
            requestId,
            // Auto-loaded sample/file text is never sent as document
            // context for a Vision run — only text the user typed.
            documentText: (state.inputSource === 'file' || state.textIsAutoLoaded) ? '' : effectiveText,
            documentType: docType,
            currency: curr,
            fileData: state.uploadedFileData || undefined,
            fileName: state.uploadedFileName || undefined,
            fileSizeBytes: state.uploadedFileSize || undefined
        };

        const ocrController = new AbortController();
        const ocrTimeoutId = setTimeout(() => ocrController.abort(), 35000);
        try {
            const res = await fetch('/api/ocr/extract', {
                method: 'POST',
                signal: ocrController.signal,
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${session.access_token}`,
                    'Idempotency-Key': requestId
                },
                body: JSON.stringify(payload)
            });
            const result = await res.json().catch(() => ({}));
            if (!res.ok) {
                const err = new Error(result.error || t('Failed to extract document data.'));
                err.status = res.status;
                err.code = result.code || null;
                err.unconfirmedSettlement = result?.unconfirmedSettlement === true;
                throw err;
            }
            window.JEVEXA_CONNECTIVITY?.reportSuccess?.();
            state.pendingIntent = null;
            state.lastUploadedFile = result.file || null;
            renderExtraction(result.data, payload.documentText);
            const usage = window.JEVEXA_EXTRACT_CREDIT_USAGE?.(result);
            const ocrCharged = usage?.used ?? (Number.isFinite(result.charged_credits) ? result.charged_credits : (Number.isFinite(result.credits_used) ? result.credits_used : null));
            const ocrRemaining = usage?.remaining ?? result.remaining_credits;
            window.JEVEXA_RENDER_USED_CREDITS_FOOTER?.(resultCard, ocrCharged, {
                id: 'ocrCreditReceipt',
                remaining: ocrRemaining,
                allowZero: true,
                tier: usage?.tier || result.tier,
                insertBefore: '.ocr-actions-bar'
            });
            if (typeof ocrRemaining === 'number') window.JEVEXA_UPDATE_CREDIT_BALANCE?.(ocrRemaining);
            window.JEVEXA_CREDITS?.fetchBalance?.();
            window.JEVEXA_SYNC_WORKSPACE_CREDITS?.();
            const engineLabel = window.JEVEXA_SANITIZE_ENGINE_NAME?.(usage?.tier || result.tier || 'Jevexa Fast') || 'Jevexa Fast';
            const costText = ocrCharged !== null && ocrRemaining !== undefined && ocrRemaining !== null
                ? ` (${engineLabel}   Used credit: ${ocrCharged}   Remaining credit: ${ocrRemaining})`
                : (ocrCharged ? ` (${engineLabel}   Used credit: ${ocrCharged})` : '');
            setOcrStatus(`${t('Data extracted successfully!')}${costText}`, 'success');
            window.showToast?.(t('Document data extracted successfully!'));
        } catch (err) {
            if (err?.code === 'duplicate_request') {
                // The original request already reached the server; its
                // settlement stands and no second charge was made.
                state.pendingIntent = null;
                window.JEVEXA_CLEAR_USED_CREDITS_FOOTER?.(resultCard, 'ocrCreditReceipt');
                setOcrStatus(t('This extraction was already processed — no second charge was made. Check your credit balance/history; if no result arrived, press Extract again for a new run.'), 'error');
                window.JEVEXA_CREDITS?.fetchBalance?.();
                return;
            }
            if (err?.status && err.status >= 400 && err.status < 500 && !err.unconfirmedSettlement) {
                state.pendingIntent = null;
                if (err.status === 402) window.JEVEXA_SHOW_UPGRADE_MODAL?.('Pro', 'Document AI & OCR credits');
                window.JEVEXA_CLEAR_USED_CREDITS_FOOTER?.(resultCard, 'ocrCreditReceipt');
                setOcrStatus(err.message || t('Could not process document request.'), 'error');
                window.showToast?.(err.message || t('Could not process document request.'));
                return;
            }
            // Timeout / network / 5xx / unconfirmed settlement: the server
            // may still settle, so never claim 0 credits. Keep the same
            // request ID for a safe retry.
            if (state.pendingIntent) state.pendingIntent.unconfirmed = true;
            window.JEVEXA_CLEAR_USED_CREDITS_FOOTER?.(resultCard, 'ocrCreditReceipt');
            setOcrStatus(t('Settlement unconfirmed — the extraction may still complete and charge credits. Check your balance before retrying; Retry reuses the same request and will not double-charge.'), 'error');
            window.JEVEXA_CREDITS?.fetchBalance?.();
        } finally {
            clearTimeout(ocrTimeoutId);
            state.isProcessing = false;
            if (extractBtn) extractBtn.disabled = false;
            refreshExtractButton();
        }
    }

    function updateFileBadge() {
        if (!fileBadge) return;
        if (!state.uploadedFileName) {
            fileBadge.hidden = true;
            fileBadge.setAttribute('hidden', '');
            if (dropzone) dropzone.classList.remove('has-file');
            if (filePreviewEl) { filePreviewEl.hidden = true; filePreviewEl.removeAttribute('src'); }
            return;
        }
        const sizeBytes = Number(state.uploadedFileSize) || 0;
        const sizeLabel = sizeBytes >= 1024 * 1024
            ? `${(sizeBytes / (1024 * 1024)).toFixed(2)} MB`
            : `${Math.max(0.1, sizeBytes / 1024).toFixed(1)} KB`;
        const ext = (state.uploadedFileName.split('.').pop() || 'FILE').toUpperCase();
        // Full file name, never truncated to "te...".
        if (fileBadgeName) {
            fileBadgeName.textContent = state.uploadedFileName;
            fileBadgeName.title = state.uploadedFileName;
        }
        if (fileBadgeMeta) fileBadgeMeta.textContent = `${ext} · ${sizeLabel}`;
        if (filePreviewEl) {
            const isImage = String(state.uploadedFileType || '').startsWith('image/')
                && typeof state.uploadedFileData === 'string'
                && state.uploadedFileData.startsWith('data:image/');
            filePreviewEl.hidden = !isImage;
            if (isImage) filePreviewEl.src = state.uploadedFileData;
            else filePreviewEl.removeAttribute('src');
        }
        fileBadge.hidden = false;
        fileBadge.removeAttribute('hidden');
        if (dropzone) dropzone.classList.add('has-file');
    }

    function clearUploadedFile() {
        state.uploadedFileData = null;
        state.uploadedFileName = null;
        state.uploadedFileSize = null;
        state.uploadedFileType = null;
        state.fileIsBinary = false;
        state.inputSource = null;
        state.confirmArmedFor = null;
        if (sourceChoiceEl) sourceChoiceEl.hidden = true;
        if (fileInput) fileInput.value = '';
        updateFileBadge();
        markResultStale();
        setOcrStatus(t('Attached file cleared. Drop a new file or paste text below.'), 'info');
    }

    const SUPPORTED_EXTENSIONS = ['.pdf', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.txt', '.csv', '.json', '.md'];

    function handleOcrFiles(fileList) {
        const files = Array.from(fileList || []);
        if (!files.length) return;
        if (files.length > 1) {
            const extra = files.slice(1).map(f => f.name).join(', ');
            window.showToast?.(t('Only one file at a time — extra files were not added.'));
            handleOcrFile(files[0], extra);
            return;
        }
        handleOcrFile(files[0]);
    }

    // Attach-only: uploading NEVER starts a paid extraction (r150 H-1).
    // The user reviews the file + estimated cost, then confirms.
    function handleOcrFile(file, extraFilesNote = '') {
        if (!file) return;
        const nameLower = (file.name || '').toLowerCase();
        if (/\.(heic|heif)$/i.test(nameLower) || /image\/hei[cf]/i.test(file.type || '')) {
            setOcrStatus(t('HEIC/HEIF photos are not supported yet. Convert "{name}" to JPG or PNG, then attach it again.', { name: file.name }), 'error');
            window.showToast?.(t('HEIC not supported — convert to JPG/PNG.'));
            return;
        }
        const hasSupportedExt = SUPPORTED_EXTENSIONS.some(ext => nameLower.endsWith(ext));
        const allowedMime = /^(image\/(png|jpe?g|webp|gif)|application\/pdf|text\/|application\/(json|csv))/i;
        if (!hasSupportedExt && !(file.type && allowedMime.test(file.type))) {
            setOcrStatus(t('Unsupported file "{name}". Please upload PDF, PNG, JPG, WebP, GIF, TXT, CSV, JSON, or MD.', { name: file.name }), 'error');
            window.showToast?.(t('Unsupported file format.'));
            return;
        }
        if (file.size === 0) {
            setOcrStatus(t('File "{name}" is empty (0 bytes). Please upload a valid document.', { name: file.name }), 'error');
            window.showToast?.(t('Uploaded file is empty.'));
            return;
        }
        const isBinary = file.type.startsWith('image/')
            || file.type === 'application/pdf'
            || /\.(pdf|png|jpe?g|webp|gif)$/i.test(nameLower);
        if (isBinary && file.size > 3.5 * 1024 * 1024) {
            setOcrStatus(t('Images & PDFs must be under 3.5 MB for Vision OCR in this workspace. Compress the file, split pages, or paste text below.'), 'error');
            window.showToast?.(t('Image/PDF too large (max 3.5 MB for Vision OCR).'));
            return;
        }
        if (!isBinary && file.size > 2 * 1024 * 1024) {
            setOcrStatus(t('Text files must be under 2 MB. Paste the relevant document text below instead.'), 'error');
            window.showToast?.(t('Text file too large (max 2 MB).'));
            return;
        }

        // A new file replaces any sample/stale result immediately so it
        // can never be mistaken for this file's extraction.
        clearResultForNewInput();
        state.inputSource = null;
        if (sourceChoiceEl) sourceChoiceEl.hidden = true;
        if (sampleSelect) sampleSelect.value = '';
        state.uploadedFileName = file.name;
        state.uploadedFileSize = file.size;
        state.uploadedFileType = file.type || (isBinary ? 'application/octet-stream' : 'text/plain');
        state.fileIsBinary = isBinary;
        updateFileBadge();

        const extraNote = extraFilesNote
            ? ' ' + t('Only one file at a time — these extra files were not added: {names}.', { names: extraFilesNote })
            : '';
        const reader = new FileReader();
        reader.onerror = () => {
            setOcrStatus(t('Could not read "{name}". Please try another file.', { name: file.name }), 'error');
            window.showToast?.(t('Failed to read uploaded file.'));
        };
        if (isBinary) {
            reader.onload = (e) => {
                state.uploadedFileData = e.target?.result || null;
                updateFileBadge();
                refreshExtractButton();
                const est = estimateOcrVisionCredits();
                setOcrStatus(t('File "{name}" attached — nothing extracted or charged yet. Vision AI extraction costs an estimated ~{low}–{high} credits; press Extract, then Confirm, to run it.', { name: file.name, low: est.low, high: est.high }) + extraNote, 'info');
            };
            reader.readAsDataURL(file);
        } else {
            reader.onload = (e) => {
                state.uploadedFileData = null;
                const fileContent = String(e.target?.result || '');
                if (!fileContent.trim()) {
                    setOcrStatus(t('File "{name}" has no readable text content.', { name: file.name }), 'error');
                    window.showToast?.(t('Uploaded text file is empty.'));
                    return;
                }
                if (textInput) {
                    textInput.value = fileContent;
                    state.textIsAutoLoaded = true;
                    updateTextCounter();
                }
                refreshExtractButton();
                const warning = ocrTextLimitWarning(fileContent);
                setOcrStatus((warning ? t(warning) + ' ' : '')
                    + t('File "{name}" loaded — nothing extracted yet. Press Extract to parse it locally for 0 credits.', { name: file.name }) + extraNote,
                    warning ? 'error' : 'info');
            };
            reader.readAsText(file);
        }
    }

    let initialized = false;
    function init() {
        if (initialized) return;
        initialized = true;
        bindSafe(backBtn, 'click', () => window.JEVEXA_STUDIO?.closeWorkspaces?.());
        bindSafe(closeBtn, 'click', () => window.JEVEXA_STUDIO?.closeWorkspaces?.());
        bindSafe(extractBtn, 'click', extractDocument);

        // Sample preset selection (sample results are export-blocked)
        if (sampleSelect) {
            bindSafe(sampleSelect, 'change', () => {
                const val = sampleSelect.value;
                state.uploadedFileData = null;
                state.uploadedFileName = null;
                state.uploadedFileSize = null;
                state.uploadedFileType = null;
                state.fileIsBinary = false;
                state.inputSource = null;
                state.confirmArmedFor = null;
                if (sourceChoiceEl) sourceChoiceEl.hidden = true;
                updateFileBadge();
                if (SAMPLE_DOCS[val] && textInput) {
                    textInput.value = SAMPLE_DOCS[val];
                    state.textIsAutoLoaded = true;
                    updateTextCounter();
                    if (SAMPLE_PARSED[val]) renderExtraction(SAMPLE_PARSED[val], SAMPLE_DOCS[val]);
                    setOcrStatus(t('Sample loaded for preview only — copy/export is disabled for sample data. Paste your own text or attach a file to extract real data.'), 'info');
                } else {
                    syncOcrDemoBanner(false);
                    clearResultForNewInput();
                }
                refreshExtractButton();
            });
            if (sampleSelect.value && SAMPLE_DOCS[sampleSelect.value]) {
                if (textInput && !textInput.value.trim()) {
                    textInput.value = SAMPLE_DOCS[sampleSelect.value];
                    state.textIsAutoLoaded = true;
                }
            }
        }

        if (currencySelect) {
            bindSafe(currencySelect, 'change', () => {
                const nextCurr = currencySelect.value || 'USD';
                const decision = ocrCurrencyChangeDecision(state.currentResult, nextCurr, { isStale: state.resultStale });
                if (!decision.allowed) {
                    // Never relabel amounts into another currency without
                    // conversion — that would misstate every figure.
                    currencySelect.value = decision.keepCurrency;
                    setOcrStatus(t('Amounts stay in {currency}: changing the selector does not convert them. Edit the document and re-extract, or clear the result, to use a different currency.', { currency: decision.keepCurrency }), 'error');
                    return;
                }
                markResultStale();
            });
        }

        if (docTypeSelect) {
            bindSafe(docTypeSelect, 'change', () => {
                markResultStale();
                if (state.currentResult && !state.currentResult.is_sample) {
                    setOcrStatus(t('Document type changed — press Extract to re-run with the new type.'), 'info');
                }
            });
        }

        if (textInput) {
            textInput.addEventListener('input', () => {
                state.textIsAutoLoaded = false;
                state.inputSource = null;
                if (sampleSelect && sampleSelect.value) sampleSelect.value = '';
                syncOcrDemoBanner(false);
                updateTextCounter();
                markResultStale();
            });
            // Paste an image straight from the clipboard to attach it.
            textInput.addEventListener('paste', (e) => {
                const files = e.clipboardData?.files;
                if (files && files.length > 0) {
                    e.preventDefault();
                    handleOcrFiles(files);
                }
            });
        }

        if (useFileBtn) bindSafe(useFileBtn, 'click', () => {
            state.inputSource = 'file';
            if (sourceChoiceEl) sourceChoiceEl.hidden = true;
            extractDocument();
        });
        if (useTextBtn) bindSafe(useTextBtn, 'click', () => {
            state.inputSource = 'text';
            if (sourceChoiceEl) sourceChoiceEl.hidden = true;
            extractDocument();
        });

        if (clearFileBtn) {
            clearFileBtn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                clearUploadedFile();
            });
        }

        // File dropzone & real drag-and-drop file upload
        if (dropzone && fileInput) {
            let lastPickerOpenAt = 0;
            const openFilePicker = () => {
                const now = Date.now();
                if (now - lastPickerOpenAt < 250) return;
                lastPickerOpenAt = now;
                fileInput.click();
            };
            fileInput.addEventListener('click', (e) => { e.stopPropagation(); });
            if (browseBtn) {
                browseBtn.addEventListener('click', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    openFilePicker();
                });
            }
            dropzone.addEventListener('click', (e) => {
                if (e.target === fileInput || e.target.closest?.('#ocrBrowseBtn, #ocrClearFileBtn')) return;
                openFilePicker();
            });
            dropzone.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    openFilePicker();
                }
            });
            ['dragenter', 'dragover'].forEach(eventName => {
                dropzone.addEventListener(eventName, (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    dropzone.classList.add('dragover');
                }, false);
            });
            ['dragleave', 'drop'].forEach(eventName => {
                dropzone.addEventListener(eventName, (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    dropzone.classList.remove('dragover');
                }, false);
            });
            dropzone.addEventListener('drop', (e) => {
                handleOcrFiles(e.dataTransfer?.files);
            }, false);
            fileInput.addEventListener('change', () => {
                const files = fileInput.files;
                const snapshot = files ? Array.from(files) : [];
                fileInput.value = '';
                if (snapshot.length) handleOcrFiles(snapshot);
            });
        }

        // Tab navigation with arrow-key support (roving tabindex)
        const tabOrder = [
            { name: 'structured', btn: tabStructured },
            { name: 'json', btn: tabJson },
            { name: 'text', btn: tabText }
        ];
        tabOrder.forEach(({ name, btn }) => bindSafe(btn, 'click', () => switchTab(name)));
        tabOrder.forEach(({ btn }, idx) => {
            if (!btn) return;
            btn.addEventListener('keydown', (e) => {
                let nextIdx = null;
                if (e.key === 'ArrowRight') nextIdx = (idx + 1) % tabOrder.length;
                else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + tabOrder.length) % tabOrder.length;
                else if (e.key === 'Home') nextIdx = 0;
                else if (e.key === 'End') nextIdx = tabOrder.length - 1;
                if (nextIdx !== null) {
                    e.preventDefault();
                    switchTab(tabOrder[nextIdx].name);
                    tabOrder[nextIdx].btn?.focus();
                }
            });
        });

        // Export guard: sample and stale results can never be copied or
        // exported as if they were the user's real extraction.
        const exportBlocked = () => {
            const reason = getOcrExportBlockReason(state.currentResult, { isStale: state.resultStale });
            if (!reason) return false;
            const message = reason === 'sample'
                ? t('This is sample data — copy/export is disabled. Paste your own text or attach a file and extract first.')
                : reason === 'stale'
                    ? t('The document changed after extraction — press Extract again before copying or exporting.')
                    : t('Nothing to export yet — extract a document first.');
            setOcrStatus(message, 'error');
            window.showToast?.(message);
            return true;
        };
        const copyWithFallback = async (content, button, toastMessage) => {
            if (typeof window.JEVEXA_COPY_TO_CLIPBOARD === 'function') {
                return window.JEVEXA_COPY_TO_CLIPBOARD(content, {
                    button,
                    copiedHtml: '<i class="fas fa-check"></i> Copied!',
                    toastMessage
                });
            }
            try {
                await navigator.clipboard.writeText(content);
                window.showToast?.(toastMessage);
                return true;
            } catch {
                return false;
            }
        };
        const safeInvoiceName = () => String(state.currentResult?.invoice_number || 'document')
            .replace(/[^A-Za-z0-9._-]+/g, '_') || 'document';

        bindSafe(copyJsonBtn, 'click', async () => {
            if (exportBlocked()) return;
            const ok = await copyWithFallback(JSON.stringify(state.currentResult, null, 2), copyJsonBtn, t('Extracted JSON copied to clipboard'));
            if (ok) setOcrStatus(t('JSON copied to clipboard.'), 'success');
        });

        if (downloadJsonBtn) bindSafe(downloadJsonBtn, 'click', () => {
            if (exportBlocked()) return;
            downloadFile(`OCR_${safeInvoiceName()}.json`, JSON.stringify(state.currentResult, null, 2), 'application/json');
            window.showToast?.(t('Extracted JSON downloaded as file!'));
            setOcrStatus(t('JSON file downloaded.'), 'success');
        });

        bindSafe(copyTextBtn, 'click', async () => {
            if (exportBlocked()) return;
            const summary = buildOcrSummaryText(state.currentResult, getCurrencySymbol(state.currentResult.currency));
            const ok = await copyWithFallback(summary, copyTextBtn, t('Formatted summary copied to clipboard'));
            if (ok) setOcrStatus(t('Summary copied to clipboard.'), 'success');
        });

        if (downloadTxtBtn) bindSafe(downloadTxtBtn, 'click', () => {
            if (exportBlocked()) return;
            const summary = buildOcrSummaryText(state.currentResult, getCurrencySymbol(state.currentResult.currency));
            const raw = state.currentResult.raw_text;
            const content = raw && !summary.includes(raw) ? `${summary}\n\nRaw Text:\n${raw}` : summary;
            downloadFile(`OCR_Summary_${safeInvoiceName()}.txt`, content, 'text/plain');
            window.showToast?.(t('Summary downloaded as text file!'));
            setOcrStatus(t('Summary text file downloaded.'), 'success');
        });

        bindSafe(exportCsvBtn, 'click', () => {
            if (exportBlocked()) return;
            const result = state.currentResult;
            const items = Array.isArray(result.line_items) ? result.line_items : [];
            const rows = [[
                'Vendor', 'Customer', 'InvoiceNumber', 'Date', 'DueDate', 'Currency',
                'Description', 'Quantity', 'UnitPrice', 'Total'
            ].map(csvOcrCell).join(',')];
            items.forEach(it => {
                rows.push([
                    result.vendor_name, result.customer_name, result.invoice_number,
                    result.date, result.due_date, result.currency,
                    it.description ?? '', cleanOcrNumber(it.quantity),
                    cleanOcrNumber(it.unit_price), cleanOcrNumber(it.total)
                ].map(csvOcrCell).join(','));
            });
            const summaryRow = (label, value) => rows.push([
                '', '', '', '', '', result.currency, label, '', '', cleanOcrNumber(value)
            ].map(csvOcrCell).join(','));
            summaryRow('Subtotal', result.subtotal);
            summaryRow('Tax', result.tax_amount);
            summaryRow('Discount', result.discount);
            summaryRow('Shipping', result.shipping);
            summaryRow('Grand Total', result.total_amount);
            summaryRow('Amount Paid', result.amount_paid);
            summaryRow('Balance Due', result.balance_due);
            downloadFile(`OCR_${safeInvoiceName()}.csv`, '\uFEFF' + rows.join('\n'), 'text/csv;charset=utf-8;');
            window.showToast?.(t('Line items and totals exported to CSV!'));
            setOcrStatus(t('Exported {filename}', { filename: `OCR_${safeInvoiceName()}.csv` }), 'success');
        });

        // Initial default render (labelled sample, export-blocked)
        const initialSample = sampleSelect?.value || 'saas_invoice';
        const initialText = SAMPLE_DOCS[initialSample] || SAMPLE_DOCS.saas_invoice;
        const initialParsed = SAMPLE_PARSED[initialSample] || SAMPLE_PARSED.saas_invoice;
        if (textInput && !textInput.value.trim()) textInput.value = initialText;
        updateTextCounter();
        renderExtraction(initialParsed, initialText);
        refreshExtractButton();
    }

    window.JEVEXA_OCR = {
        init,
        mergeAuthoritativeOcr,
        deterministicClientOcr,
        getOcrExportBlockReason,
        ocrCurrencyChangeDecision,
        buildOcrSummaryText,
        extractDocument,
        renderExtraction,
        loadSample: (key) => {
            if (SAMPLE_DOCS[key]) {
                window.JEVEXA_CLEAR_USED_CREDITS_FOOTER?.(resultCard, 'ocrCreditReceipt');
                if (textInput) textInput.value = SAMPLE_DOCS[key];
                if (SAMPLE_PARSED[key]) renderExtraction(SAMPLE_PARSED[key], SAMPLE_DOCS[key]);
            }
        },
        resetOnLogout: () => {
            state.isProcessing = false;
            state.uploadedFileData = null;
            state.uploadedFileName = null;
            state.uploadedFileSize = null;
            state.uploadedFileType = null;
            state.fileIsBinary = false;
            state.inputSource = null;
            state.confirmArmedFor = null;
            state.pendingIntent = null;
            state.resultStale = false;
            state.textIsAutoLoaded = true;
            if (fileInput) fileInput.value = '';
            updateFileBadge();
            window.JEVEXA_CLEAR_USED_CREDITS_FOOTER?.(resultCard, 'ocrCreditReceipt');
            if (sampleSelect) sampleSelect.value = 'saas_invoice';
            if (textInput) textInput.value = SAMPLE_DOCS.saas_invoice;
            if (statusEl) { statusEl.textContent = ''; statusEl.className = 'ocr-status-msg'; }
            renderExtraction(SAMPLE_PARSED.saas_invoice, SAMPLE_DOCS.saas_invoice);
        }
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
