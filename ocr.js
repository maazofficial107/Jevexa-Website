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
        textIsAutoLoaded: true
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
                if (inQuotes && line[i + 1] === '"') {
                    cur += '"';
                    i++;
                } else {
                    inQuotes = !inQuotes;
                }
            } else if (ch === delimiter && !inQuotes) {
                out.push(cur.trim());
                cur = '';
            } else {
                cur += ch;
            }
        }
        out.push(cur.trim());
        return out;
    }

    function cleanOcrNumber(val) {
        if (val === null || val === undefined || val === '' || val === 'Not found' || val === 'Not specified') return null;
        const n = typeof val === 'number' ? val : parseFloat(String(val).replace(/[^0-9.-]/g, ''));
        return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
    }

    function normalizeOcrField(val, fallback = 'Not found') {
        if (val === null || val === undefined) return fallback;
        const s = String(val).trim();
        if (!s || /^(?:n\/?a|none|null|undefined|not specified|unknown)$/i.test(s)) return fallback;
        return s;
    }

    function computeOcrVerification(result, rawText = '') {
        const items = Array.isArray(result.line_items) ? result.line_items : [];
        const subtotal = cleanOcrNumber(result.subtotal);
        const taxAmount = cleanOcrNumber(result.tax_amount);
        const discount = cleanOcrNumber(result.discount);
        const total = cleanOcrNumber(result.total_amount);

        const warnings = [];
        const lowConfidenceFields = [];

        if (normalizeOcrField(result.vendor_name) === 'Not found') lowConfidenceFields.push('vendor_name');
        if (normalizeOcrField(result.invoice_number) === 'Not found') lowConfidenceFields.push('invoice_number');
        if (normalizeOcrField(result.date) === 'Not found') lowConfidenceFields.push('date');

        let arithmeticStatus = 'unverified';
        let arithmeticMessage = 'Could not verify totals — line items or total missing';

        const pricedItems = items.filter(it => cleanOcrNumber(it.total) !== null || (cleanOcrNumber(it.quantity) !== null && cleanOcrNumber(it.unit_price) !== null));
        const allItemsPriced = items.length > 0 && pricedItems.length === items.length;
        if (allItemsPriced) {
            const itemsSum = Math.round(items.reduce((acc, it) => acc + (cleanOcrNumber(it.total) ?? ((cleanOcrNumber(it.quantity) || 0) * (cleanOcrNumber(it.unit_price) || 0))), 0) * 100) / 100;
            if (subtotal !== null && Math.abs(itemsSum - subtotal) > 0.02) {
                arithmeticStatus = 'mismatch';
                arithmeticMessage = 'Totals do not match — please verify';
                warnings.push(`Totals do not match — please verify (line items sum to ${itemsSum.toFixed(2)}, stated subtotal is ${subtotal.toFixed(2)}).`);
            } else if (total !== null) {
                const base = subtotal !== null ? subtotal : itemsSum;
                const expectedTotal = Math.round((base + (taxAmount || 0) - (discount || 0)) * 100) / 100;
                if (Math.abs(expectedTotal - total) > 0.02) {
                    arithmeticStatus = 'mismatch';
                    arithmeticMessage = 'Totals do not match — please verify';
                    warnings.push(`Totals do not match — please verify (line items/subtotal${taxAmount !== null ? ' + tax' : ''} = ${expectedTotal.toFixed(2)}, stated total is ${total.toFixed(2)}).`);
                } else {
                    arithmeticStatus = expectedTotal > 0 ? 'ok' : 'unverified';
                    arithmeticMessage = arithmeticStatus === 'ok' ? '' : 'Could not verify totals — line items or total missing';
                }
            }
        } else if (subtotal !== null && total !== null) {
            const expectedTotal = Math.round((subtotal + (taxAmount || 0) - (discount || 0)) * 100) / 100;
            if (Math.abs(expectedTotal - total) > 0.02) {
                arithmeticStatus = 'mismatch';
                arithmeticMessage = 'Totals do not match — please verify';
                warnings.push(`Totals do not match — please verify (subtotal${taxAmount !== null ? ' + tax' : ''} = ${expectedTotal.toFixed(2)}, stated total is ${total.toFixed(2)}).`);
            } else if (items.length > 0) {
                arithmeticStatus = expectedTotal > 0 ? 'ok' : 'unverified';
                arithmeticMessage = arithmeticStatus === 'ok' ? '' : 'Could not verify totals — line items or total missing';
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

    function deterministicClientOcr(text, docType, currency) {
        const trimmed = (text || '').trim();
        for (const [key, sampleText] of Object.entries(SAMPLE_DOCS)) {
            if (sampleText.trim() === trimmed) {
                if (SAMPLE_PARSED[key]) {
                    const parsedClone = JSON.parse(JSON.stringify(SAMPLE_PARSED[key]));
                    if (currency && currency !== 'USD') parsedClone.currency = currency;
                    parsedClone.is_sample = true;
                    Object.assign(parsedClone, computeOcrVerification(parsedClone, trimmed));
                    return parsedClone;
                }
            }
        }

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
                        const rowTotal = cleanOcrNumber(it.total ?? it.amount) ?? (price !== null && qty !== null ? Math.round(qty * price * 100) / 100 : null);
                        return {
                            description: String(it.description || it.name || it.item || 'Not found'),
                            quantity: qty,
                            unit_price: price,
                            total: rowTotal
                        };
                    });
                const subtotal = cleanOcrNumber(obj.subtotal);
                const taxAmount = cleanOcrNumber(obj.tax_amount ?? obj.tax);
                const taxRate = cleanOcrNumber(obj.tax_rate);
                const totalAmount = cleanOcrNumber(obj.total_amount ?? obj.total);
                const resObj = {
                    vendor_name: normalizeOcrField(obj.vendor_name || obj.vendor || obj.company || obj.merchant),
                    document_type: docType === 'auto' ? normalizeOcrField(obj.document_type || obj.type, 'Document') : docType,
                    invoice_number: normalizeOcrField(obj.invoice_number || obj.invoice_id || obj.id),
                    date: normalizeOcrField(obj.date || obj.issued_at),
                    due_date: normalizeOcrField(obj.due_date || obj.terms),
                    payment_status: normalizeOcrField(obj.payment_status || obj.status),
                    currency: currency || normalizeOcrField(obj.currency, 'USD'),
                    line_items: lineItems,
                    subtotal,
                    tax_amount: taxAmount,
                    tax_rate: taxRate,
                    total_amount: totalAmount,
                    extraction_source: 'Local JSON Parser (Strict)'
                };
                Object.assign(resObj, computeOcrVerification(resObj, trimmed));
                return resObj;
            } catch (_) {}
        }

        // Structured CSV document parsing
        const rawLines = (text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
        if (rawLines.length >= 2 && rawLines[0].includes(',') && !/^(?:INVOICE|RECEIPT|STATEMENT|SOW)/i.test(rawLines[0])) {
            const headers = parseDelimitedRow(rawLines[0]).map(h => h.toLowerCase());
            const descIdx = headers.findIndex(h => /desc|item|service|product|name/.test(h));
            const qtyIdx = headers.findIndex(h => /qty|quantity|hours|count/.test(h));
            const priceIdx = headers.findIndex(h => /unit|price|rate/.test(h));
            const totalIdx = headers.findIndex(h => /total|amount|subtotal/.test(h));
            const vendorIdx = headers.findIndex(h => /vendor|merchant|company|supplier/.test(h));
            if (descIdx !== -1 || totalIdx !== -1 || priceIdx !== -1) {
                const csvItems = [];
                let csvStatedTotal = null;
                let detectedVendor = '';
                for (let i = 1; i < rawLines.length; i++) {
                    const cols = parseDelimitedRow(rawLines[i]);
                    if (!cols.length) continue;
                    if (!detectedVendor && vendorIdx !== -1 && cols[vendorIdx]) detectedVendor = cols[vendorIdx];
                    const desc = (descIdx !== -1 ? cols[descIdx] : cols[0]) || `Row ${i}`;
                    if (/^(?:grand\s+total|subtotal|total|tax|vat|gst)\b/i.test(String(desc).trim())) {
                        const stated = totalIdx !== -1 ? cleanOcrNumber(cols[totalIdx]) : null;
                        if (stated !== null && /^grand\s+total|^total\b/i.test(String(desc).trim())) csvStatedTotal = stated;
                        continue;
                    }
                    const qty = qtyIdx !== -1 ? (parseFloat(String(cols[qtyIdx] || '1').replace(/[^0-9.-]/g, '')) || 1) : 1;
                    const unit = priceIdx !== -1 ? cleanOcrNumber(cols[priceIdx]) : null;
                    const rowTot = totalIdx !== -1 ? cleanOcrNumber(cols[totalIdx]) : (unit !== null ? Math.round(qty * unit * 100) / 100 : null);
                    csvItems.push({ description: desc, quantity: qty, unit_price: unit !== null ? unit : (rowTot !== null && qty ? Math.round((rowTot / qty) * 100) / 100 : null), total: rowTot });
                }
                if (csvItems.length > 0) {
                    const sumTotal = csvStatedTotal !== null ? csvStatedTotal : Math.round(csvItems.reduce((sum, it) => sum + (Number(it.total) || 0), 0) * 100) / 100;
                    const csvObj = {
                        vendor_name: normalizeOcrField(detectedVendor),
                        document_type: docType === 'auto' ? 'Document' : docType,
                        invoice_number: 'Not found',
                        date: 'Not found',
                        due_date: 'Not found',
                        payment_status: 'Not found',
                        currency: currency || 'USD',
                        line_items: csvItems,
                        subtotal: null,
                        tax_amount: null,
                        tax_rate: null,
                        total_amount: sumTotal,
                        extraction_source: 'Local CSV Parser (Strict)'
                    };
                    Object.assign(csvObj, computeOcrVerification(csvObj, trimmed));
                    return csvObj;
                }
            }
        }

        const lines = rawLines;
        let vendor = 'Not found';
        const looksLikeVendor = (candidate) => {
            const v = String(candidate || '').trim();
            return Boolean(v)
                && v.length <= 80
                && !/^(?:invoice|receipt|date|total|subtotal|tax|grand total)\b/i.test(v)
                && !/^[A-Za-z]{1,6}-\d{2,}/.test(v)
                && !/^\d{4}-\d{2}-\d{2}$/.test(v)
                && !/^\d+\s*[x×]\s*/i.test(v)
                && !/[$€£]/.test(v)
                && !/\b(?:grand\s+total|subtotal|invoice\s*(?:#|no\.?|:))\b/i.test(v)
                && !/\d+(?:\.\d+)?\s*[x×]\s*[$€£]?\s*\d/i.test(v);
        };
        const invoiceVendor = trimmed.match(/^(.{2,40}?)\s+(?:Invoice|Receipt)\b/i);
        if (invoiceVendor && looksLikeVendor(invoiceVendor[1])) {
            vendor = invoiceVendor[1].trim().replace(/^[#\*\s]+/, '').replace(/^(?:from|vendor|company|merchant|seller)\s*:\s*/i, '').replace(/[,;]+$/, '');
        }
        const labeledVendor = trimmed.match(/\b(?:from|vendor|company|merchant|seller)\s*:\s*([^\n,;]+?)(?=\s+(?:date|dated|invoice|receipt|grand\s+total|subtotal|tax|total|due)\b|[,;\n]|$)/i)
            || trimmed.match(/\bvendor\s+([A-Za-z][^,;\n]*?)(?=\s+(?:date|invoice|total)\b|[,;]|$)/i);
        if (vendor === 'Not found' && labeledVendor && looksLikeVendor(labeledVendor[1])) {
            vendor = labeledVendor[1].trim().replace(/^[#\*\s]+/, '').replace(/^(?:from|vendor|company|merchant|seller)\s*:\s*/i, '');
        } else if (lines.length === 1 && trimmed.includes(',')) {
            const firstSeg = trimmed.split(',')[0].trim().replace(/^[#\*\s]+/, '');
            if (looksLikeVendor(firstSeg)) vendor = firstSeg;
        } else if (lines.length > 0) {
            const firstLine = lines[0].replace(/^[#\*\s]+/, '').replace(/^(?:from|vendor|company):\s*/i, '').trim();
            // A single-line document's first line is the whole input, not a
            // vendor heading, unless it is a short plain name.
            const singleLineEcho = lines.length === 1 && firstLine.split(/\s+/).length > 5;
            if (!singleLineEcho && looksLikeVendor(firstLine)) vendor = firstLine;
        }

        let invoiceNumber = 'Not found';
        const labeledInv = trimmed.match(/(?:INVOICE|RECEIPT|STATEMENT|SOW|ORDER|REC|BILL|DOC)\s*(?:#|No\.?|Number)?\s*:?\s*([A-Za-z0-9][A-Za-z0-9\-_]{1,24})/i);
        if (labeledInv && /\d/.test(labeledInv[1]) && !/^(?:date|dated|total|subtotal|tax|paid|due|amount|invoice|receipt)$/i.test(labeledInv[1].trim())) {
            invoiceNumber = labeledInv[1].trim();
        } else {
            const codeInv = trimmed.match(/\b([A-Za-z]{1,6}-\d{2,10}(?:-\d+)?)\b/);
            if (codeInv) invoiceNumber = codeInv[1].trim();
        }

        let date = 'Not found';
        const labeledDate = trimmed.match(/(?:Date|Dated)\s*:\s*([0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{1,2}[\/\-][0-9]{1,2}[\/\-][0-9]{4})/i);
        if (labeledDate) {
            date = labeledDate[1].trim();
        } else {
            const isoDate = trimmed.match(/\b([0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{1,2}\/[0-9]{1,2}\/[0-9]{4})\b/);
            if (isoDate) date = isoDate[1].trim();
        }

        let dueDate = 'Not found';
        const dueMatch = trimmed.match(/(?:Due Date|Payment Terms|Terms)\s*:\s*([^\n\r,]+)/i);
        if (dueMatch) dueDate = dueMatch[1].trim();

        let paymentStatus = 'Not found';
        const statusExplicit = trimmed.match(/(?:Payment\s*Status|Status)\s*:\s*(Paid|Pending|Unpaid|Due|Overdue|Cancelled|Draft)/i);
        if (statusExplicit) {
            paymentStatus = statusExplicit[1].charAt(0).toUpperCase() + statusExplicit[1].slice(1).toLowerCase();
        } else if (/\b(?:total\s+paid|payment\s+received|paid\s+in\s+full)\b/i.test(trimmed)) {
            paymentStatus = 'Paid';
        }

        const items = [];
        // Labelled invoice rows first (common real format):
        // "1. Blue Notebook - Qty: 1 - Unit Price: Rs 900 - Total: Rs 900"
        lines.forEach(l => {
            const lm = l.match(/^\s*(?:\d+[.)]\s*|[-•*]\s*)?(.+?)\s*[-–|,;]?\s*(?:Qty|Quantity)\s*:?\s*(\d+(?:\.\d+)?)\s*[-–|,;]?\s*(?:Unit\s*Price|Price|Rate)\s*:?\s*(?:Rs\.?|PKR|[$€£])?\s*([\d,]+(?:\.\d{1,2})?)\s*[-–|,;]?\s*(?:Line\s*)?Total\s*:?\s*(?:Rs\.?|PKR|[$€£])?\s*([\d,]+(?:\.\d{1,2})?)/i);
            if (!lm) return;
            const desc = lm[1].trim().replace(/[-–:\s]+$/, '');
            const qty = Number(lm[2]);
            const unitPrice = parseFloat(lm[3].replace(/,/g, ''));
            const lineTotal = parseFloat(lm[4].replace(/,/g, ''));
            if (desc && !/^(?:grand\s+total|total|subtotal|tax|invoice|receipt)\b/i.test(desc)
                && Number.isFinite(qty) && Number.isFinite(unitPrice) && Number.isFinite(lineTotal)) {
                items.push({ description: desc, quantity: qty, unit_price: unitPrice, total: lineTotal });
            }
        });
        if (items.length === 0) lines.forEach(l => {
            const itemMatch = l.match(/^(?:\d+\.|[\-•*])\s*([^@\$\-]+?)\s*(?:[-–]|@|\(Qty:|\:)\s*(?:Qty:\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*@)?\s*[\$€£]?\s*([\d,]+(?:\.\d{1,2})?)\s*(?:=|Total:)?\s*[\$€£]?\s*([\d,]+(?:\.\d{1,2})?)?/i);
            if (itemMatch) {
                const desc = itemMatch[1].trim();
                const qty = Number(itemMatch[2] || itemMatch[3] || 1);
                const rate = parseFloat((itemMatch[4] || '0').replace(/,/g, ''));
                const rowTot = itemMatch[5] ? parseFloat(itemMatch[5].replace(/,/g, '')) : (Number.isFinite(rate) ? Math.round(qty * rate * 100) / 100 : null);
                if (desc.length > 1) {
                    items.push({ description: desc, quantity: qty, unit_price: Number.isFinite(rate) ? rate : null, total: rowTot });
                }
            }
        });
        if (items.length === 0) {
            const inlineRegex = /\b(\d+(?:\.\d+)?)\s*[x×]\s*([A-Za-z0-9][^$€£,\n\r=]*?)\s*(?:@\s*)?[$€£]\s*([\d,]+(?:\.\d{1,2})?)(?:\s*=\s*[$€£]\s*([\d,]+(?:\.\d{1,2})?))?/gi;
            let m;
            while ((m = inlineRegex.exec(trimmed)) !== null) {
                const qty = Number(m[1]);
                const desc = m[2].trim().replace(/[-–:\s]+$/, '');
                const unitPrice = parseFloat(m[3].replace(/,/g, ''));
                const lineTotal = m[4] ? parseFloat(m[4].replace(/,/g, '')) : Math.round(qty * unitPrice * 100) / 100;
                if (desc && Number.isFinite(qty) && Number.isFinite(unitPrice)) {
                    items.push({ description: desc, quantity: qty, unit_price: unitPrice, total: lineTotal });
                }
            }
        }

        if (items.length === 0) {
            const descFirstRegex = /(?:^|[,;\n])\s*([A-Za-z][^$€£,;\n=]*?)\s+(?:(\d+(?:\.\d+)?)\s*[x×]\s*|[x×]\s*(\d+(?:\.\d+)?)\s*@?\s*)[$€£]\s*([\d,]+(?:\.\d{1,2})?)(?:\s*=\s*[$€£]\s*([\d,]+(?:\.\d{1,2})?))?/gi;
            let dm;
            while ((dm = descFirstRegex.exec(trimmed)) !== null) {
                const desc = dm[1].trim().replace(/^(?:\d+\.|[-•*])\s*/, '').replace(/[-–:\s]+$/, '');
                const qty = Number(dm[2] || dm[3]);
                const unitPrice = parseFloat(dm[4].replace(/,/g, ''));
                const lineTotal = dm[5] ? parseFloat(dm[5].replace(/,/g, '')) : Math.round(qty * unitPrice * 100) / 100;
                if (desc && !/^(?:grand\s+total|total|subtotal|tax|invoice|receipt)\b/i.test(desc)
                    && Number.isFinite(qty) && Number.isFinite(unitPrice)) {
                    items.push({ description: desc, quantity: qty, unit_price: unitPrice, total: lineTotal });
                }
            }
        }

        if (items.length === 0) {
            // Single-line "Items: Desc Qty 2 x 500 = 1000, Desc2 Qty 4 x 250 = 1000"
            // format: optional Qty token, optional currency symbol.
            const qtyFirstRegex = /(?:^|[,;]|\bItems?:)\s*([A-Za-z][^,;:=]*?)\s+(?:Qty:?\s*)?(\d+(?:\.\d+)?)\s*[x×]\s*[$€£]?\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)(?:\s*=\s*[$€£]?\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?))?/gi;
            let qm;
            while ((qm = qtyFirstRegex.exec(trimmed)) !== null) {
                const desc = qm[1].trim().replace(/^(?:\d+\.|[-•*])\s*/, '').replace(/[-–:\s]+$/, '');
                const qty = Number(qm[2]);
                const unitPrice = parseFloat(qm[3].replace(/,/g, ''));
                const lineTotal = qm[4] ? parseFloat(qm[4].replace(/,/g, '')) : Math.round(qty * unitPrice * 100) / 100;
                const arithmeticOk = !qm[4] || Math.abs(qty * unitPrice - lineTotal) < 0.01;
                if (desc && !/^(?:grand\s+total|total|subtotal|tax|invoice|receipt|items?)\b/i.test(desc)
                    && Number.isFinite(qty) && Number.isFinite(unitPrice) && arithmeticOk) {
                    items.push({ description: desc, quantity: qty, unit_price: unitPrice, total: lineTotal });
                }
            }
        }

        if (items.length === 0) {
            // Plain Rs/PKR amount lines, e.g. "Item A Rs 900" / "Item B: PKR 800"
            // (audit invoice). Skip labelled totals/tax/subtotal lines.
            lines.forEach(l => {
                const m = l.match(/^\s*(?:\d+[.)]\s*|[-•*]\s*)?([A-Za-z][^:]*?)\s*[:\-]?\s*(?:Rs\.?|PKR)\s*([\d,]+(?:\.\d{1,2})?)\s*$/i);
                if (!m) return;
                const desc = m[1].trim().replace(/[-–:\s]+$/, '');
                if (!desc || /^(?:grand\s+total|total|subtotal|tax|vat|gst|invoice|receipt|vendor|date)\b/i.test(desc)) return;
                const amt = parseFloat(m[2].replace(/,/g, ''));
                if (Number.isFinite(amt)) items.push({ description: desc, quantity: 1, unit_price: amt, total: amt });
            });
        }

        let total = null;
        const totalLabeled = trimmed.match(/\bGrand\s+Total(?:\s*:\s*(?:[$€£]|Rs\.?|PKR)?\s*|\s+(?:[$€£]|Rs\.?|PKR)\s*)([\d,]+(?:\.\d{1,2})?)/i)
            || trimmed.match(/\b(?:Total\s+Paid|Total\s+Due|Total\s+Amount)(?:\s*:\s*(?:[$€£]|Rs\.?|PKR)?\s*|\s+(?:[$€£]|Rs\.?|PKR)\s*)([\d,]+(?:\.\d{1,2})?)/i)
            || trimmed.split(/\r?\n/).filter(l => !/\b(?:qty|quantity|unit\s*price)\b/i.test(l)).join('\n')
                .match(/\b(?<!Sub)Total(?:\s*:\s*(?:[$€£]|Rs\.?|PKR)?\s*|\s+(?:[$€£]|Rs\.?|PKR)\s*)([\d,]+(?:\.\d{1,2})?)/i);
        if (totalLabeled) {
            total = parseFloat(totalLabeled[1].replace(/,/g, ''));
        } else {
            const totalTrailing = trimmed.match(/(?:[$€£]|Rs\.?|PKR)\s*([\d,]+(?:\.\d{1,2})?)\s*total\b/i);
            if (totalTrailing) total = parseFloat(totalTrailing[1].replace(/,/g, ''));
        }
        if (total !== null && !Number.isFinite(total)) total = null;

        let subtotal = null;
        const subMatch = trimmed.match(/\bSubtotal(?:\s*:\s*(?:[$€£]|Rs\.?|PKR)?\s*|\s+(?:[$€£]|Rs\.?|PKR)\s*)([\d,]+(?:\.\d{1,2})?)/i);
        if (subMatch) {
            const parsedSub = parseFloat(subMatch[1].replace(/,/g, ''));
            if (Number.isFinite(parsedSub)) subtotal = parsedSub;
        }

        let tax = null;
        let taxRate = null;
        const taxMatch = trimmed.match(/\b(?:Sales\s+Tax|Tax|VAT|GST)(?:\s*\(([\d.]+)%\))?(?:\s*:\s*(?:[$€£]|Rs\.?|PKR)?\s*|\s+(?:[$€£]|Rs\.?|PKR)\s*)([\d,]+(?:\.\d{1,2})?)/i);
        if (taxMatch) {
            if (taxMatch[1]) {
                const parsedRate = parseFloat(taxMatch[1]);
                if (Number.isFinite(parsedRate)) taxRate = parsedRate;
            }
            const parsedTax = parseFloat(taxMatch[2].replace(/,/g, ''));
            if (Number.isFinite(parsedTax)) tax = parsedTax;
        } else {
            const pctOnly = trimmed.match(/\b(?:Sales\s+Tax|Tax|VAT|GST)\s*\(?([\d.]+)%\)?/i);
            if (pctOnly) {
                const parsedRate = parseFloat(pctOnly[1]);
                if (Number.isFinite(parsedRate)) taxRate = parsedRate;
            }
        }
        const out = {
            vendor_name: vendor,
            document_type: docType === 'auto' ? (/receipt/i.test(trimmed) ? 'Receipt' : (/statement|sow|contract/i.test(trimmed) ? 'Contract' : 'Invoice')) : docType,
            invoice_number: invoiceNumber,
            date,
            due_date: dueDate,
            payment_status: paymentStatus,
            currency: /\b(?:Rs\.?|PKR)\b/i.test(trimmed) ? 'PKR' : (currency || 'USD'),
            line_items: items,
            subtotal,
            tax_amount: tax,
            tax_rate: taxRate,
            total_amount: total,
            extraction_source: 'Local Parser (Strict)'
        };
        Object.assign(out, computeOcrVerification(out, trimmed));
        return out;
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
        const keep = (detVal, upVal) => (detVal && detVal !== 'Not found') ? detVal : upVal;
        return {
            ...upstream,
            vendor_name: keep(det.vendor_name, upstream.vendor_name),
            invoice_number: keep(det.invoice_number, upstream.invoice_number),
            date: keep(det.date, upstream.date),
            due_date: keep(det.due_date, upstream.due_date),
            payment_status: keep(det.payment_status, upstream.payment_status),
            currency: det.currency,
            line_items: det.line_items.length ? det.line_items : upstream.line_items,
            subtotal: det.subtotal,
            tax_amount: det.tax_amount,
            tax_rate: det.tax_rate,
            total_amount: det.total_amount,
            arithmetic_status: det.arithmetic_status,
            arithmetic_message: det.arithmetic_message,
            arithmetic_warning: det.arithmetic_warning,
            low_confidence_fields: det.low_confidence_fields,
            verification_warning: det.verification_warning
        };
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
        const manualCurrency = state.manualCurrencyOverride;
        data = mergeAuthoritativeOcr(data, rawText);
        if (manualCurrency) {
            data = { ...data, currency: manualCurrency };
        }
        const verified = data ? { ...data, ...computeOcrVerification(data, rawText) } : data;
        state.currentResult = verified;
        syncOcrDemoBanner(Boolean(verified?.is_sample));
        if (currencySelect && verified?.currency) {
            const hasOption = Array.from(currencySelect.options || []).some(opt => opt.value === verified.currency);
            if (hasOption) currencySelect.value = verified.currency;
        }
        if (!resultCard) return;

        resultCard.hidden = false;
        resultCard.classList.remove('is-empty');

        if (vendorNameEl) vendorNameEl.textContent = normalizeOcrField(verified.vendor_name);
        if (docTypeBadgeEl) docTypeBadgeEl.textContent = normalizeOcrField(verified.document_type, 'Document');
        if (invoiceNumEl) invoiceNumEl.textContent = normalizeOcrField(verified.invoice_number);
        if (dateEl) dateEl.textContent = normalizeOcrField(verified.date);
        if (dueDateEl) dueDateEl.textContent = normalizeOcrField(verified.due_date);
        if (paymentStatusEl) {
            const statusText = normalizeOcrField(verified.payment_status);
            paymentStatusEl.textContent = statusText;
            const lowerStatus = String(statusText).toLowerCase();
            paymentStatusEl.className = 'ocr-status-pill ' + (lowerStatus === 'paid' ? 'status-paid' : 'status-pending');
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
                    tr.innerHTML = `
                        <td class="ocr-item-desc">${escapeHtml(item.description || 'Item')}</td>
                        <td class="ocr-item-qty">${item.quantity ?? 'Not found'}</td>
                        <td class="ocr-item-rate">${unitNum === null ? 'Not found' : `${symbol}${unitNum.toFixed(2)}`}</td>
                        <td class="ocr-item-total">${totNum === null ? 'Not found' : `${symbol}${totNum.toFixed(2)}`}</td>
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

        // JSON View
        if (jsonViewEl) {
            jsonViewEl.textContent = JSON.stringify(verified, null, 2);
        }

        // Raw Text View
        if (rawTextViewEl) {
            rawTextViewEl.textContent = rawText || JSON.stringify(verified, null, 2);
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

    async function extractDocument() {
        if (state.isProcessing) return;
        const text = textInput ? textInput.value.trim() : '';
        if (!text && !state.uploadedFileData) {
            if (statusEl) {
                statusEl.textContent = 'Please paste document text or choose a sample document above.';
                statusEl.className = 'ocr-status-msg error';
            }
            return;
        }

        state.isProcessing = true;
        state.manualCurrencyOverride = null;
        if (!state.textIsAutoLoaded) {
            syncOcrDemoBanner(false);
        }
        if (extractBtn) {
            extractBtn.disabled = true;
            extractBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Extracting Data...';
        }
        if (statusEl) {
            statusEl.textContent = 'Analyzing document layout and structured line items...';
            statusEl.className = 'ocr-status-msg loading';
        }

        const session = await getSession();
        const docType = docTypeSelect ? docTypeSelect.value : 'auto';
        const curr = currencySelect ? currencySelect.value : 'USD';

        if (!session) {
            if (!text && state.uploadedFileData) {
                state.isProcessing = false;
                if (extractBtn) {
                    extractBtn.disabled = false;
                    extractBtn.innerHTML = '<i class="fas fa-wand-magic-sparkles"></i> Extract Structured Data';
                }
                if (statusEl) {
                    statusEl.textContent = `File "${state.uploadedFileName || 'document'}" is ready. Sign in to run Vision AI extraction on images/PDFs, or paste document text above for local parsing.`;
                    statusEl.className = 'ocr-status-msg info';
                }
                window.showToast?.('Sign in for image/PDF Vision OCR, or paste text to parse locally.');
                return;
            }
            // Instant local extraction for guest mode
            setTimeout(() => {
                const localData = deterministicClientOcr(text, docType, curr);
                renderExtraction(localData, text);
                window.JEVEXA_RENDER_USED_CREDITS_FOOTER?.(resultCard, 0, {
                    id: 'ocrCreditReceipt',
                    allowZero: true,
                    note: 'Local fallback engine',
                    insertBefore: '.ocr-actions-bar'
                });
                state.isProcessing = false;
                if (extractBtn) {
                    extractBtn.disabled = false;
                    extractBtn.innerHTML = '<i class="fas fa-wand-magic-sparkles"></i> Extract Structured Data';
                }
                if (statusEl) {
                    statusEl.textContent = 'Document structured data extracted locally. Sign in for Vision AI & cloud wallet sync.';
                    statusEl.className = 'ocr-status-msg info';
                }
                window.showToast?.('Document data extracted locally!');
            }, 300);
            return;
        }

        if (window.JEVEXA_CONNECTIVITY?.isOnline() === false || (typeof navigator !== 'undefined' && !navigator.onLine)) {
            const offlineData = deterministicClientOcr(text, docType, curr);
            renderExtraction(offlineData, text);
            window.JEVEXA_RENDER_USED_CREDITS_FOOTER?.(resultCard, 0, {
                id: 'ocrCreditReceipt',
                allowZero: true,
                note: 'Offline local engine (no charge)',
                insertBefore: '.ocr-actions-bar'
            });
            state.isProcessing = false;
            if (extractBtn) {
                extractBtn.disabled = false;
                extractBtn.innerHTML = '<i class="fas fa-wand-magic-sparkles"></i> Extract Structured Data';
            }
            if (statusEl) {
                statusEl.textContent = 'You are currently offline — extracted locally via client engine (0 credits charged). Reconnect for Cloud AI.';
                statusEl.className = 'ocr-status-msg info';
            }
            window.showToast?.('⚠️ You are currently offline. Reconnect to use Cloud OCR.');
            return;
        }

        const requestId = generateUuid();
        const payload = {
            requestId,
            documentText: text,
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
                if (res.status === 402) {
                    window.JEVEXA_SHOW_UPGRADE_MODAL?.('Pro', 'Document AI & OCR credits');
                }
                const err = new Error(result.error || 'Failed to extract document data.');
                err.status = res.status;
                err.unconfirmedSettlement = result?.unconfirmedSettlement === true;
                throw err;
            }

            window.JEVEXA_CONNECTIVITY?.reportSuccess?.();
            state.lastUploadedFile = result.file || null;
            renderExtraction(result.data, text);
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
            if (typeof ocrRemaining === 'number') {
                window.JEVEXA_UPDATE_CREDIT_BALANCE?.(ocrRemaining);
            }
            window.JEVEXA_CREDITS?.fetchBalance?.();
            window.JEVEXA_SYNC_WORKSPACE_CREDITS?.();

            if (statusEl) {
                const engineLabel = window.JEVEXA_SANITIZE_ENGINE_NAME?.(usage?.tier || result.tier || 'Jevexa Core') || 'Jevexa Core';
                const costText = ocrCharged !== null && ocrRemaining !== undefined
                    ? ` (${engineLabel}   Used credit: ${ocrCharged}   Remaining credit: ${ocrRemaining})`
                    : (ocrCharged ? ` (${engineLabel}   Used credit: ${ocrCharged})` : '');
                statusEl.textContent = `Data extracted successfully!${costText}`;
                statusEl.className = 'ocr-status-msg success';
            }
            window.showToast?.('Document data extracted successfully!');
        } catch (err) {
            if (err?.unconfirmedSettlement || (err?.status && err.status >= 400 && err.status < 500)) {
                window.JEVEXA_CLEAR_USED_CREDITS_FOOTER?.(resultCard, 'ocrCreditReceipt');
                if (statusEl) {
                    statusEl.textContent = err.message || 'Could not process document request.';
                    statusEl.className = 'ocr-status-msg error';
                }
                window.showToast?.(err.message || 'Could not process document request.');
                return;
            }
            console.warn('OCR Cloud API notice, activating deterministic fallback:', err);
            const fallbackData = deterministicClientOcr(text, docType, curr);
            renderExtraction(fallbackData, text);
            window.JEVEXA_RENDER_USED_CREDITS_FOOTER?.(resultCard, 0, {
                id: 'ocrCreditReceipt',
                allowZero: true,
                note: 'Local fallback engine',
                insertBefore: '.ocr-actions-bar'
            });
            if (statusEl) {
                statusEl.textContent = 'Cloud AI unavailable — parsed locally via deterministic engine (local fallback).';
                statusEl.className = 'ocr-status-msg info';
            }
            window.showToast?.('Parsed locally via deterministic fallback (local fallback).');
        } finally {
            clearTimeout(ocrTimeoutId);
            state.isProcessing = false;
            if (extractBtn) {
                extractBtn.disabled = false;
                extractBtn.innerHTML = '<i class="fas fa-wand-magic-sparkles"></i> Extract Structured Data';
            }
        }
    }

    function updateFileBadge() {
        if (!fileBadge) return;
        if (!state.uploadedFileName) {
            fileBadge.hidden = true;
            fileBadge.setAttribute('hidden', '');
            if (dropzone) dropzone.classList.remove('has-file');
            return;
        }
        const sizeBytes = Number(state.uploadedFileSize) || 0;
        const sizeLabel = sizeBytes >= 1024 * 1024
            ? `${(sizeBytes / (1024 * 1024)).toFixed(2)} MB`
            : `${Math.max(0.1, sizeBytes / 1024).toFixed(1)} KB`;
        const ext = (state.uploadedFileName.split('.').pop() || 'FILE').toUpperCase();
        if (fileBadgeName) fileBadgeName.textContent = state.uploadedFileName;
        if (fileBadgeMeta) fileBadgeMeta.textContent = `${ext} · ${sizeLabel}`;
        fileBadge.hidden = false;
        fileBadge.removeAttribute('hidden');
        if (dropzone) dropzone.classList.add('has-file');
    }

    function clearUploadedFile() {
        state.uploadedFileData = null;
        state.uploadedFileName = null;
        state.uploadedFileSize = null;
        state.uploadedFileType = null;
        if (fileInput) fileInput.value = '';
        updateFileBadge();
        if (statusEl) {
            statusEl.textContent = 'Attached file cleared. Drop a new file or paste text below.';
            statusEl.className = 'ocr-status-msg info';
        }
    }

    const SUPPORTED_EXTENSIONS = ['.pdf', '.png', '.jpg', '.jpeg', '.webp', '.txt', '.csv', '.json', '.md'];

    function handleOcrFile(file) {
        if (!file) return;
        const nameLower = (file.name || '').toLowerCase();
        const hasSupportedExt = SUPPORTED_EXTENSIONS.some(ext => nameLower.endsWith(ext));
        const allowedMime = /^(image\/(png|jpe?g|webp|gif)|application\/pdf|text\/|application\/(json|csv))/i;
        if (!hasSupportedExt && !(file.type && allowedMime.test(file.type))) {
            if (statusEl) {
                statusEl.textContent = `Unsupported file "${file.name}". Please upload PDF, PNG, JPG, WebP, TXT, CSV, JSON, or MD.`;
                statusEl.className = 'ocr-status-msg error';
            }
            window.showToast?.('Unsupported file format.');
            return;
        }
        if (file.size === 0) {
            if (statusEl) {
                statusEl.textContent = `File "${file.name}" is empty (0 bytes). Please upload a valid document.`;
                statusEl.className = 'ocr-status-msg error';
            }
            window.showToast?.('Uploaded file is empty.');
            return;
        }
        const maxBytes = 10 * 1024 * 1024;
        if (file.size > maxBytes) {
            if (statusEl) {
                statusEl.textContent = 'File exceeds the 10 MB upload limit. Please choose a smaller document.';
                statusEl.className = 'ocr-status-msg error';
            }
            window.showToast?.('File too large (max 10 MB).');
            return;
        }
        const isBinary = file.type.startsWith('image/')
            || file.type === 'application/pdf'
            || /\.(pdf|png|jpe?g|webp|gif)$/i.test(nameLower);
        if (isBinary && file.size > 3.5 * 1024 * 1024) {
            if (statusEl) {
                statusEl.textContent = 'Images & PDFs must be under 3.5 MB for inline cloud Vision OCR (5 MB encoded JSON limit). Compress the file, split pages, or paste text below.';
                statusEl.className = 'ocr-status-msg error';
            }
            window.showToast?.('Image/PDF too large (max 3.5 MB for inline Vision OCR).');
            return;
        }
        state.uploadedFileName = file.name;
        state.uploadedFileSize = file.size;
        state.uploadedFileType = file.type || (isBinary ? 'application/octet-stream' : 'text/plain');
        updateFileBadge();

        const reader = new FileReader();
        reader.onerror = () => {
            if (statusEl) {
                statusEl.textContent = `Could not read "${file.name}". Please try another file.`;
                statusEl.className = 'ocr-status-msg error';
            }
            window.showToast?.('Failed to read uploaded file.');
        };

        if (isBinary) {
            reader.onload = (e) => {
                state.uploadedFileData = e.target?.result || null;
                if (textInput && state.textIsAutoLoaded) {
                    textInput.value = '';
                }
                if (statusEl) {
                    statusEl.textContent = `Document "${file.name}" attached (${(file.size / 1024).toFixed(1)} KB). Analyzing with OCR...`;
                    statusEl.className = 'ocr-status-msg info';
                }
                extractDocument();
                window.showToast?.(`Loaded "${file.name}" for OCR analysis.`);
            };
            reader.readAsDataURL(file);
        } else {
            reader.onload = (e) => {
                state.uploadedFileData = null;
                const fileContent = String(e.target?.result || '');
                if (!fileContent.trim()) {
                    if (statusEl) {
                        statusEl.textContent = `File "${file.name}" has no readable text content.`;
                        statusEl.className = 'ocr-status-msg error';
                    }
                    window.showToast?.('Uploaded text file is empty.');
                    return;
                }
                if (textInput) {
                    textInput.value = fileContent;
                    state.textIsAutoLoaded = true;
                }
                if (statusEl) {
                    statusEl.textContent = `File "${file.name}" loaded (${(file.size / 1024).toFixed(1)} KB). Extracting structured data...`;
                    statusEl.className = 'ocr-status-msg info';
                }
                // Automatically run extraction on file load
                extractDocument();
                window.showToast?.(`Loaded "${file.name}" successfully.`);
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

        // Sample preset selection
        if (sampleSelect) {
            bindSafe(sampleSelect, 'change', () => {
                const val = sampleSelect.value;
                state.uploadedFileData = null;
                state.uploadedFileName = null;
                state.uploadedFileSize = null;
                state.uploadedFileType = null;
                state.manualCurrencyOverride = null;
                updateFileBadge();
                if (SAMPLE_DOCS[val] && textInput) {
                    textInput.value = SAMPLE_DOCS[val];
                    state.textIsAutoLoaded = true;
                    if (SAMPLE_PARSED[val]) {
                        renderExtraction(SAMPLE_PARSED[val], SAMPLE_DOCS[val]);
                    }
                    if (statusEl) {
                        statusEl.textContent = `Loaded sample ${val.replace(/_/g, ' ')}. Extracted views updated.`;
                        statusEl.className = 'ocr-status-msg info';
                    }
                } else {
                    syncOcrDemoBanner(false);
                }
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
                state.manualCurrencyOverride = nextCurr;
                if (state.currentResult) {
                    const updated = { ...state.currentResult, currency: nextCurr };
                    renderExtraction(updated, textInput ? textInput.value : '');
                }
            });
        }

        if (textInput) {
            textInput.addEventListener('input', () => {
                state.textIsAutoLoaded = false;
                state.manualCurrencyOverride = null;
                if (sampleSelect && sampleSelect.value) {
                    sampleSelect.value = '';
                }
                syncOcrDemoBanner(false);
            });
        }

        if (clearFileBtn) {
            clearFileBtn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                clearUploadedFile();
            });
        }

        // File dropzone & real drag-and-drop file upload (direct native activation without preventDefault interference)
        if (dropzone && fileInput) {
            let lastPickerOpenAt = 0;
            const openFilePicker = () => {
                const now = Date.now();
                if (now - lastPickerOpenAt < 250) return;
                lastPickerOpenAt = now;
                fileInput.click();
            };

            fileInput.addEventListener('click', (e) => {
                e.stopPropagation();
            });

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
                const files = e.dataTransfer?.files;
                if (files && files.length > 0) {
                    handleOcrFile(files[0]);
                }
            }, false);

            fileInput.addEventListener('change', () => {
                const file = fileInput.files?.[0];
                fileInput.value = '';
                if (file) handleOcrFile(file);
            });
        }

        // Tab navigation
        bindSafe(tabStructured, 'click', () => switchTab('structured'));
        bindSafe(tabJson, 'click', () => switchTab('json'));
        bindSafe(tabText, 'click', () => switchTab('text'));

        // Copy JSON action
        bindSafe(copyJsonBtn, 'click', async () => {
            if (!state.currentResult) {
                const curText = textInput ? textInput.value.trim() : '';
                state.currentResult = deterministicClientOcr(curText || SAMPLE_DOCS.saas_invoice, 'auto', 'USD');
                renderExtraction(state.currentResult, curText || SAMPLE_DOCS.saas_invoice);
            }
            const jsonStr = JSON.stringify(state.currentResult, null, 2);
            const ok = typeof window.JEVEXA_COPY_TO_CLIPBOARD === 'function'
                ? await window.JEVEXA_COPY_TO_CLIPBOARD(jsonStr, {
                    button: copyJsonBtn,
                    copiedHtml: '<i class="fas fa-check"></i> Copied!',
                    toastMessage: 'Extracted JSON copied to clipboard'
                })
                : await (async () => {
                    try {
                        await navigator.clipboard.writeText(jsonStr);
                        window.showToast?.('Extracted JSON copied to clipboard');
                        return true;
                    } catch {
                        return false;
                    }
                })();
            if (ok && statusEl) {
                statusEl.textContent = 'JSON copied to clipboard.';
                statusEl.className = 'ocr-status-msg success';
            }
        });

        // Download JSON file action
        if (downloadJsonBtn) {
            bindSafe(downloadJsonBtn, 'click', () => {
                if (!state.currentResult) {
                    const curText = textInput ? textInput.value.trim() : '';
                    state.currentResult = deterministicClientOcr(curText || SAMPLE_DOCS.saas_invoice, 'auto', 'USD');
                    renderExtraction(state.currentResult, curText || SAMPLE_DOCS.saas_invoice);
                }
                const jsonStr = JSON.stringify(state.currentResult, null, 2);
                downloadFile(`OCR_${state.currentResult.invoice_number || 'document'}.json`, jsonStr, 'application/json');
                window.showToast?.('Extracted JSON downloaded as file!');
                if (statusEl) {
                    statusEl.textContent = 'JSON file downloaded.';
                    statusEl.className = 'ocr-status-msg success';
                }
            });
        }

        // Copy Text action
        bindSafe(copyTextBtn, 'click', async () => {
            if (!state.currentResult) {
                const curText = textInput ? textInput.value.trim() : '';
                state.currentResult = deterministicClientOcr(curText || SAMPLE_DOCS.saas_invoice, 'auto', 'USD');
                renderExtraction(state.currentResult, curText || SAMPLE_DOCS.saas_invoice);
            }
            const sym = getCurrencySymbol(state.currentResult.currency);
            const summary = `Vendor: ${state.currentResult.vendor_name}\nDoc #: ${state.currentResult.invoice_number}\nDate: ${state.currentResult.date}\nDue Date: ${state.currentResult.due_date}\nSubtotal: ${formatOcrMoney(state.currentResult.subtotal, sym)}\nTax: ${formatOcrMoney(state.currentResult.tax_amount, sym)}\nTotal: ${formatOcrMoney(state.currentResult.total_amount, sym)}\nPayment Status: ${state.currentResult.payment_status}`;
            const ok = typeof window.JEVEXA_COPY_TO_CLIPBOARD === 'function'
                ? await window.JEVEXA_COPY_TO_CLIPBOARD(summary, {
                    button: copyTextBtn,
                    copiedHtml: '<i class="fas fa-check"></i> Copied!',
                    toastMessage: 'Formatted summary copied to clipboard'
                })
                : await (async () => {
                    try {
                        await navigator.clipboard.writeText(summary);
                        window.showToast?.('Formatted summary copied to clipboard');
                        return true;
                    } catch {
                        return false;
                    }
                })();
            if (ok && statusEl) {
                statusEl.textContent = 'Summary copied to clipboard.';
                statusEl.className = 'ocr-status-msg success';
            }
        });

        // Download TXT file action
        if (downloadTxtBtn) {
            bindSafe(downloadTxtBtn, 'click', () => {
                if (!state.currentResult) {
                    const curText = textInput ? textInput.value.trim() : '';
                    state.currentResult = deterministicClientOcr(curText || SAMPLE_DOCS.saas_invoice, 'auto', 'USD');
                    renderExtraction(state.currentResult, curText || SAMPLE_DOCS.saas_invoice);
                }
                const sym = getCurrencySymbol(state.currentResult.currency);
                const summary = `Vendor: ${state.currentResult.vendor_name}\nDoc #: ${state.currentResult.invoice_number}\nDate: ${state.currentResult.date}\nDue Date: ${state.currentResult.due_date}\nSubtotal: ${formatOcrMoney(state.currentResult.subtotal, sym)}\nTax: ${formatOcrMoney(state.currentResult.tax_amount, sym)}\nTotal: ${formatOcrMoney(state.currentResult.total_amount, sym)}\nPayment Status: ${state.currentResult.payment_status}`;
                downloadFile(`OCR_Summary_${state.currentResult.invoice_number || 'document'}.txt`, summary, 'text/plain');
                window.showToast?.('Summary downloaded as text file!');
                if (statusEl) {
                    statusEl.textContent = 'Summary text file downloaded.';
                    statusEl.className = 'ocr-status-msg success';
                }
            });
        }

        // Export CSV action
        bindSafe(exportCsvBtn, 'click', () => {
            if (!state.currentResult) {
                const curText = textInput ? textInput.value.trim() : '';
                state.currentResult = deterministicClientOcr(curText || SAMPLE_DOCS.saas_invoice, 'auto', 'USD');
                renderExtraction(state.currentResult, curText || SAMPLE_DOCS.saas_invoice);
            }
            const items = state.currentResult.line_items || [];
            const headers = ['Description', 'Quantity', 'UnitPrice', 'Total'];
            const rows = items.map(it => [
                '"' + (/^[=+\-@\t\r]/.test(String(it.description || '')) ? "'" + String(it.description || '') : String(it.description || '')).replace(/"/g, '""') + '"',
                it.quantity ?? 'Not found',
                it.unit_price ?? 'Not found',
                it.total ?? 'Not found'
            ].join(','));
            rows.push(`"Subtotal",,,${state.currentResult.subtotal ?? 'Not found'}`);
            rows.push(`"Tax",,,${state.currentResult.tax_amount ?? 'Not found'}`);
            rows.push(`"Grand Total",,,${state.currentResult.total_amount ?? 'Not found'}`);
            const csv = [headers.join(','), ...rows].join('\n');
            downloadFile(`OCR_${state.currentResult.invoice_number || 'document'}.csv`, '\uFEFF' + csv, 'text/csv;charset=utf-8;');
            window.showToast?.('Line items and totals exported to CSV!');
            if (statusEl) {
                statusEl.textContent = `Exported OCR_${state.currentResult.invoice_number || 'document'}.csv`;
                statusEl.className = 'ocr-status-msg success';
            }
        });

        // Initial default render
        const initialSample = sampleSelect?.value || 'saas_invoice';
        const initialText = SAMPLE_DOCS[initialSample] || SAMPLE_DOCS.saas_invoice;
        const initialParsed = SAMPLE_PARSED[initialSample] || SAMPLE_PARSED.saas_invoice;
        if (textInput && !textInput.value.trim()) {
            textInput.value = initialText;
        }
        renderExtraction(initialParsed, initialText);
    }

    window.JEVEXA_OCR = {
        init,
        mergeAuthoritativeOcr,
        deterministicClientOcr,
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
