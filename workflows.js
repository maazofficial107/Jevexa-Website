/**
 * JEVEXA AI Studio - Workflow Automation Workspace Controller (r150 flagship)
 *
 * Honesty rules baked in:
 * - Deterministic steps are labelled "Free • runs instantly" and are never
 *   called AI. Only type:"ai" steps call a real AI provider, are charged
 *   credits, and show a pre-run estimate + "data sent to AI provider"
 *   disclosure with a confirm dialog before Run.
 * - Guest runs are a clearly labelled Preview (0 credits, nothing executed
 *   on the server, AI steps not run). A 401 on a signed-in run shows a
 *   re-auth prompt — it never silently degrades to a preview.
 * - Saved workflows use server CRUD (/api/workflows) when available. If the
 *   backend answers 404/501 (migration pending) the library falls back to
 *   this browser's localStorage and says "saved in this browser" plainly.
 * - Exports download to the device only. Archiving a copy to account cloud
 *   files happens only if the user ticks the explicit opt-in checkbox
 *   (default off).
 * - Integrations/Webhooks panel (webhooks.js) is lazy-loaded below.
 *
 * Backend contract (coordinator, worker.js):
 *   POST /api/workflows/run {requestId,name,trigger,steps,inputData}
 *     -> {ok,workflowName,durationMs,stepsExecuted:[{stepId,name,type,
 *         status,output,durationMs}],status,creditsUsed,remainingCredits,
 *         estimate:{aiSteps,estimatedCredits,maxCredits,method}}
 *   GET/POST /api/workflows, GET/PUT/DELETE /api/workflows/:id,
 *   POST /api/workflows/:id/duplicate, GET /api/workflows/runs,
 *   schedules CRUD /api/workflows/schedules (+ PATCH /:id pause/resume)
 */
(() => {
    'use strict';

    let workspaceOwner = window.JEVEXA_WORKSPACE_OWNER?.() || 'guest';
    const scopedKey = key => `${key}:${workspaceOwner}`;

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

    function escapeHtml(str) {
        if (str === null || str === undefined) return '';
        return String(str).replace(/[&<>"']/g, s => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[s]);
    }
    const MUTED = 'color:#94a3b8;color:light-dark(#475569,#94a3b8)';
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
    const fmtCredits = n => {
        const v = Number(n);
        if (!Number.isFinite(v)) return '—';
        return regionalNumber(Math.round(v * 100) / 100, { maximumFractionDigits: 2 });
    };

    /* ------------------------------------------------ step catalog */
    // kind:'free' = deterministic, 0 credits. kind:'ai' = real provider call.
    const OPERATORS = [
        ['equals', 'equals'], ['not_equals', 'does not equal'], ['contains', 'contains'],
        ['greater_than', 'is greater than'], ['less_than', 'is less than'],
        ['exists', 'exists / is not empty'], ['not_exists', 'does not exist / is empty']
    ];
    const STEP_TYPES = {
        ai: { label: 'AI Step', kind: 'ai', desc: 'Real AI call (summarize, generate, extract, classify, transform). Uses credits; your text is sent to the AI provider.',
            fields: [
                { key: 'task', label: 'AI task', input: 'select', options: [['summarize', 'Summarize'], ['generate', 'Generate text'], ['extract', 'Extract fields'], ['classify', 'Classify'], ['transform', 'Transform / rewrite'], ['custom', 'Custom instruction']] },
                { key: 'instruction', label: 'Instruction for the AI', input: 'textarea', placeholder: 'e.g. Summarize this note in 3 bullet points. Use {{input.topic}} or {{step.output}} to pass data in.' }
            ] },
        condition: { label: 'Condition (branch)', kind: 'free', desc: 'Checks a value and continues, skips the next step, or stops.',
            fields: [
                { key: 'field', label: 'Field to check', input: 'text', placeholder: 'e.g. input.topic or step.output' },
                { key: 'operator', label: 'Operator', input: 'select', options: OPERATORS },
                { key: 'value', label: 'Compare value', input: 'text', placeholder: 'Value to compare against' }
            ], branch: true },
        transform: { label: 'Transform Text (template)', kind: 'free', desc: 'Builds text from a template with {{input.topic}} and {{step.output}} variables. No AI.',
            fields: [{ key: 'template', label: 'Template', input: 'textarea', placeholder: 'e.g. Hello {{input.topic}}, summary: {{step.output}}' }] },
        filter: { label: 'Filter', kind: 'free', desc: 'Stops the run unless the value matches. No AI.',
            fields: [
                { key: 'field', label: 'Field to check', input: 'text', placeholder: 'e.g. input.topic' },
                { key: 'operator', label: 'Operator', input: 'select', options: OPERATORS },
                { key: 'value', label: 'Compare value', input: 'text', placeholder: 'Value to compare against' }
            ] },
        delay: { label: 'Delay (wait)', kind: 'free', desc: 'Waits a few seconds before the next step (server caps the maximum).',
            fields: [{ key: 'seconds', label: 'Seconds to wait (max 60)', input: 'number', min: 0, max: 60 }] },
        http: { label: 'HTTP Request', kind: 'free', desc: 'Server fetches your HTTPS URL (SSRF-guarded). Response becomes the step output.',
            fields: [
                { key: 'url', label: 'HTTPS URL', input: 'url', placeholder: 'https://example.com/api/…' },
                { key: 'method', label: 'Method', input: 'select', options: [['GET', 'GET'], ['POST', 'POST']] },
                { key: 'body', label: 'Request body (POST, optional, variables allowed)', input: 'textarea', placeholder: '{"topic":"{{input.topic}}"}' }
            ] },
        webhook_emit: { label: 'Send Webhook Event', kind: 'free', desc: 'Emits an event to your outbound webhook subscriptions (included quota, no credits).',
            fields: [
                { key: 'event', label: 'Event name', input: 'text', placeholder: 'e.g. workflow.completed' },
                { key: 'url', label: 'Direct HTTPS URL (optional — leave empty to use subscriptions)', input: 'url', placeholder: 'https://example.com/hooks/jevexa' }
            ] },
        crm_lead: { label: 'Create CRM Lead', kind: 'free', desc: 'Adds a lead to Mini CRM from the values below (variables allowed).',
            fields: [
                { key: 'name', label: 'Lead name', input: 'text', placeholder: '{{input.topic}}' },
                { key: 'email', label: 'Lead email', input: 'text', placeholder: 'name@example.com' },
                { key: 'phone', label: 'Lead phone (optional)', input: 'text', placeholder: '+92…' },
                { key: 'note', label: 'Note (optional)', input: 'textarea', placeholder: '{{step.output}}' }
            ] },
        email_draft: { label: 'Email Draft (never auto-sends)', kind: 'free', desc: 'Prepares an email draft for your review. JEVEXA never auto-sends it.',
            fields: [
                { key: 'to', label: 'To (optional)', input: 'text', placeholder: 'name@example.com' },
                { key: 'subject', label: 'Subject', input: 'text', placeholder: 'Follow-up: {{input.topic}}' },
                { key: 'body', label: 'Body template', input: 'textarea', placeholder: 'Hello,\n\n{{step.output}}' }
            ] },
        score_lead: { label: 'Score Lead (rules)', kind: 'free', desc: 'Rule-based lead score from the note text. No AI.',
            fields: [{ key: 'criteria', label: 'Scoring keywords (comma separated, optional)', input: 'text', placeholder: 'budget, urgent, decision maker' }] },
        summarize_record: { label: 'Quick Summary (first sentences)', kind: 'free', desc: 'Extracts the first sentences of your note. Instant, no AI — for a real AI summary use an AI Step.',
            fields: [{ key: 'maxSentences', label: 'Sentences to keep (1–10)', input: 'number', min: 1, max: 10 }] },
        generate_outreach: { label: 'Outreach Draft (template)', kind: 'free', desc: 'Fills a fixed outreach template with your note. No AI.',
            fields: [{ key: 'tone', label: 'Tone label', input: 'select', options: [['professional', 'Professional'], ['friendly', 'Friendly'], ['short', 'Short']] }] },
        draft_content: { label: 'Content Draft (template)', kind: 'free', desc: 'Formats your note into a structured brief using a fixed template. No AI.',
            fields: [{ key: 'format', label: 'Format', input: 'select', options: [['brief', 'Meeting brief'], ['summary', 'Digest'], ['checklist', 'Checklist']] }] },
        social_draft: { label: 'Social Post Draft (template)', kind: 'free', desc: 'Drafts post text from your note with a fixed template. No AI, nothing is posted.',
            fields: [{ key: 'platform', label: 'Platform label', input: 'select', options: [['linkedin', 'LinkedIn'], ['x', 'X / Twitter'], ['instagram', 'Instagram'], ['facebook', 'Facebook']] }] },
        analytics_log: { label: 'Log Analytics Event', kind: 'free', desc: 'Records this run in your analytics log. No AI.',
            fields: [{ key: 'event', label: 'Event label (optional)', input: 'text', placeholder: 'e.g. workflow_run' }] }
    };
    // Legacy step types from older saved workflows map to their real successors.
    const LEGACY_TYPE_MAP = { webhook: 'webhook_emit', custom: 'transform' };
    const normalizeType = t => STEP_TYPES[t] ? t : (LEGACY_TYPE_MAP[t] || 'transform');
    const STEP_ACTION_LABELS = Object.fromEntries(Object.entries(STEP_TYPES).map(([k, v]) => [k, v.label]));

    function defaultConfig(type) {
        const cfg = {};
        (STEP_TYPES[type]?.fields || []).forEach(f => {
            cfg[f.key] = f.input === 'select' ? f.options[0][0] : (f.input === 'number' ? (f.key === 'seconds' ? 5 : 3) : '');
        });
        if (type === 'ai') cfg.instruction = '';
        if (type === 'transform') cfg.template = '{{input.topic}}';
        if (type === 'webhook_emit') cfg.event = 'workflow.completed';
        return cfg;
    }
    function normalizeStep(step, index) {
        const type = normalizeType(step?.type);
        return {
            id: String(step?.id || `step_${index + 1}_${generateUuid().slice(0, 8)}`),
            type,
            name: String(step?.name || STEP_TYPES[type].label).slice(0, 120),
            desc: String(step?.desc || STEP_TYPES[type].desc).slice(0, 400),
            config: { ...defaultConfig(type), ...(step?.config && typeof step.config === 'object' ? step.config : {}) },
            ...(type === 'condition' ? {
                onTrue: ['continue', 'skip_next', 'stop'].includes(step?.onTrue) ? step.onTrue : 'continue',
                onFalse: ['continue', 'skip_next', 'stop'].includes(step?.onFalse) ? step.onFalse : 'skip_next'
            } : {})
        };
    }

    /* ------------------------------------------------ templates (honest) */
    const TEMPLATES = {
        workspace_triage: {
            name: 'Client Note — Quick Summary (free, no AI)',
            trigger: { type: 'manual' },
            steps: [
                { id: 'step_1', type: 'summarize_record', name: 'Extract first sentences of the note', desc: 'Free • runs instantly. Pulls the opening sentences — no AI involved.', config: { maxSentences: 3 } },
                { id: 'step_2', type: 'draft_content', name: 'Format note as a meeting brief', desc: 'Free • runs instantly. Fixed template formatting of your note.', config: { format: 'brief' } }
            ]
        },
        content_repurposing: {
            name: 'Note to Social Drafts (free templates)',
            trigger: { type: 'manual' },
            steps: [
                { id: 'step_1', type: 'social_draft', name: 'Draft social post text from the note', desc: 'Free • runs instantly. Template text only — nothing is posted for you.', config: { platform: 'linkedin' } },
                { id: 'step_2', type: 'draft_content', name: 'Draft a short digest', desc: 'Free • runs instantly. Fixed template digest of your note.', config: { format: 'summary' } },
                { id: 'step_3', type: 'analytics_log', name: 'Log this run', desc: 'Free • runs instantly. Records the run in analytics.', config: { event: 'content_draft' } }
            ]
        },
        expense_audit: {
            name: 'Invoice Note → AI Extract + Log (AI uses credits)',
            trigger: { type: 'manual' },
            steps: [
                { id: 'step_1', type: 'ai', name: 'AI extracts vendor, total and date from pasted text', desc: 'Real AI step — uses credits. Works on the text you paste in the note; it does not read files or do OCR.', config: { task: 'extract', instruction: 'Extract vendor name, invoice number, total amount and date from this text. If a field is missing, say "not found". Do not invent values.\n\n{{input.topic}}' } },
                { id: 'step_2', type: 'analytics_log', name: 'Log this run', desc: 'Free • runs instantly. Records the run in analytics.', config: { event: 'invoice_extract' } }
            ]
        },
        blank: { name: 'Untitled Workflow', trigger: { type: 'manual' }, steps: [] }
    };

    /* ------------------------------------------------ storage */
    const RUNS_KEY = 'jevexa_workflow_runs_cache';
    const STATE_KEY = 'jevexa_workflow_state_cache';
    const LIBRARY_KEY = 'jevexa_workflow_library_cache';
    const SCHEDULE_KEY = 'jevexa_workflow_schedule_draft';
    const MAX_HISTORY = 100;

    function readJson(key, fallback) {
        try { const raw = localStorage.getItem(scopedKey(key)); return raw ? JSON.parse(raw) : fallback; } catch (_) { return fallback; }
    }
    function writeJson(key, value) {
        try { localStorage.setItem(scopedKey(key), JSON.stringify(value)); } catch (_) {}
    }
    const loadCachedRuns = () => { const r = readJson(RUNS_KEY, []); return Array.isArray(r) ? r.slice(0, MAX_HISTORY) : []; };
    const saveCachedRuns = () => writeJson(RUNS_KEY, state.runs.slice(0, MAX_HISTORY));
    const loadCachedState = () => { const s = readJson(STATE_KEY, null); return s && Array.isArray(s.steps) ? s : null; };
    function saveCachedState() {
        writeJson(STATE_KEY, {
            templateKey: state.templateKey,
            currentId: state.currentId,
            currentWorkflow: state.currentWorkflow,
            steps: state.steps
        });
    }
    const loadLocalLibrary = () => { const l = readJson(LIBRARY_KEY, []); return Array.isArray(l) ? l : []; };
    const saveLocalLibrary = () => writeJson(LIBRARY_KEY, state.library);

    /* ------------------------------------------------ plan caps */
    const WORKFLOW_PLAN_CAPS = Object.freeze({
        free: { maxSteps: 3, monthlyRuns: 20 }, lite: { maxSteps: 5, monthlyRuns: 100 },
        starter: { maxSteps: 5, monthlyRuns: 100 }, pro: { maxSteps: 10, monthlyRuns: 1000 },
        max: { maxSteps: 20, monthlyRuns: 10000 }, business: { maxSteps: 20, monthlyRuns: 10000 },
        ultra: { maxSteps: 50, monthlyRuns: 50000 }
    });
    const PLAN_LABELS = { free: 'Free', lite: 'Lite', starter: 'Lite', pro: 'Pro', max: 'Max', business: 'Max', ultra: 'Ultra' };
    const NEXT_PLAN = { free: 'Lite', lite: 'Pro', starter: 'Pro', pro: 'Max', max: 'Ultra', business: 'Ultra', ultra: null };
    function resolveWorkflowCaps() {
        let tier = 'free';
        try { tier = String(localStorage.getItem('jevexa_persisted_plan') || 'free').trim().toLowerCase(); } catch (_) {}
        const caps = WORKFLOW_PLAN_CAPS[tier] || WORKFLOW_PLAN_CAPS.free;
        return { tier: WORKFLOW_PLAN_CAPS[tier] ? tier : 'free', ...caps };
    }
    window.JEVEXA_WORKFLOW_CAPS = WORKFLOW_PLAN_CAPS;
    window.JEVEXA_RESOLVE_WORKFLOW_CAPS = resolveWorkflowCaps;

    const initialCaps = resolveWorkflowCaps();
    const state = {
        templateKey: 'workspace_triage',
        currentId: null,               // server/local library id of open workflow
        currentWorkflow: null,         // {name, trigger}
        steps: [],
        runs: loadCachedRuns().filter(run => run.id !== 'run_init_1'),
        library: [],                   // [{id,name,trigger,steps,updatedAt,source}]
        libraryMode: 'unknown',        // server | local | guest
        librarySearch: '',
        schedules: [],
        scheduleMode: 'unknown',       // server | unavailable | guest
        isRunning: false,
        maxSteps: initialCaps.maxSteps,
        monthlyRuns: initialCaps.monthlyRuns,
        userTier: initialCaps.tier,
        editingStepIndex: null,
        dirty: false
    };
    function refreshWorkflowCaps() {
        const caps = resolveWorkflowCaps();
        state.maxSteps = caps.maxSteps; state.monthlyRuns = caps.monthlyRuns; state.userTier = caps.tier;
        return caps;
    }
    window.addEventListener('storage', event => {
        if (event.key === 'jevexa_persisted_plan') { refreshWorkflowCaps(); renderEstimate(); }
    });

    /* ------------------------------------------------ DOM refs */
    const workspace = document.getElementById('workflowsWorkspace');
    const backBtn = document.getElementById('workflowsBackToStudio');
    const closeBtn = document.getElementById('workflowsWorkspaceClose');
    const templateSelect = document.getElementById('workflowsTemplateSelect');
    const workflowTitleEl = document.getElementById('workflowBuilderTitle');
    const stepListEl = document.getElementById('workflowStepList');
    const addStepBtn = document.getElementById('workflowAddStepBtn');
    const runWorkflowBtn = document.getElementById('workflowRunBtn');
    const statusEl = document.getElementById('workflowStatus');
    const execModal = document.getElementById('workflowExecModal');
    const execModalClose = document.getElementById('workflowExecClose');
    const execProgressFill = document.getElementById('workflowExecProgressFill');
    const execProgressText = document.getElementById('workflowExecProgressText');
    const execLogsEl = document.getElementById('workflowExecLogs');
    const historyTableBody = document.getElementById('workflowHistoryTableBody');
    const noteEl = () => document.getElementById('workflowInputNote');

    function setStatus(msg, kind = 'info') {
        if (!statusEl) return;
        statusEl.textContent = msg;
        statusEl.className = `workflow-status-msg ${kind}`;
    }

    async function getSession() {
        if (typeof window.supabaseClient === 'undefined' || !window.supabaseClient?.auth?.getSession) return null;
        try { const { data } = await window.supabaseClient.auth.getSession(); return data?.session || null; }
        catch { return null; }
    }

    /* ------------------------------------------------ API helper */
    const FRIENDLY_ERRORS = {
        unsafe_url: 'That URL is not allowed (private/internal addresses are blocked). Use a public HTTPS URL.',
        invalid_url: 'That URL does not look valid. Check it and try again.',
        url_not_https: 'Only HTTPS URLs are allowed.',
        insufficient_credits: 'Not enough credits for the AI steps in this run.',
        quota_exceeded: 'Monthly workflow run quota reached for your plan.',
        run_quota_exceeded: 'Monthly workflow run quota reached for your plan.',
        step_limit_exceeded: 'This workflow has more steps than your plan allows.',
        workflow_limit_exceeded: 'Saved-workflow limit reached for your plan. Delete one first.',
        duplicate_request: 'This run was already submitted — check history before running again.',
        rate_limited: 'Too many requests right now. Wait a minute and try again.',
        provider_unavailable: 'The AI provider is unavailable right now. AI steps were not charged.',
        ai_unavailable: 'The AI provider is unavailable right now. AI steps were not charged.',
        not_found: 'That workflow no longer exists on the server.',
        validation_error: 'Some fields are invalid. Check the step settings and try again.',
        unauthorized: 'Your session has expired. Sign in again to continue.',
        signed_out: 'Your session has expired. Sign in again to continue.'
    };
    function friendlyMessage(code, fallback, status) {
        if (code && FRIENDLY_ERRORS[code]) return FRIENDLY_ERRORS[code];
        if (status === 401) return FRIENDLY_ERRORS.unauthorized;
        if (status === 402) return FRIENDLY_ERRORS.insufficient_credits;
        if (status === 429) return FRIENDLY_ERRORS.rate_limited;
        if (fallback && !/^[a-z0-9_]+$/i.test(String(fallback).trim())) return String(fallback);
        return fallback ? 'Something went wrong. Please try again.' : `Request failed (${status || 'network'}).`;
    }
    async function wfApi(path, options = {}) {
        const session = options.session || await getSession();
        if (!session) { const e = new Error(FRIENDLY_ERRORS.signed_out); e.status = 401; e.code = 'signed_out'; throw e; }
        let res;
        try {
            res = await fetch(path, {
                method: options.method || 'GET',
                signal: options.signal,
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${session.access_token}`,
                    ...(options.idempotencyKey ? { 'Idempotency-Key': options.idempotencyKey } : {})
                },
                body: options.body !== undefined ? JSON.stringify(options.body) : undefined
            });
        } catch (err) {
            if (err?.name === 'AbortError') throw err;
            const e = new Error('Connection interrupted. Check your connection (and credit history) before trying again.');
            e.status = 0; e.code = 'network_error'; throw e;
        }
        const payload = await res.json().catch(() => ({}));
        if (!res.ok) {
            const code = (typeof payload.error === 'string' ? payload.error : payload.error?.code) || payload.code || '';
            const rawMsg = (typeof payload.error === 'object' ? payload.error?.message : '') || payload.message || '';
            const e = new Error(friendlyMessage(code, rawMsg, res.status));
            e.status = res.status; e.code = code; e.payload = payload;
            throw e;
        }
        return payload;
    }
    const isBackendMissing = err => err && (err.status === 404 || err.status === 501);
    function pickList(payload, keys) {
        if (Array.isArray(payload)) return payload;
        for (const k of keys) {
            if (Array.isArray(payload?.[k])) return payload[k];
            if (Array.isArray(payload?.data?.[k])) return payload.data[k];
        }
        return Array.isArray(payload?.data) ? payload.data : [];
    }
    function pickItem(payload, keys) {
        if (!payload || typeof payload !== 'object') return {};
        for (const k of keys) if (payload[k] && typeof payload[k] === 'object') return payload[k];
        if (payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data)) return payload.data;
        return payload;
    }

    /* ------------------------------------------------ injected UI shell */
    // New panels are injected with existing classes so index.html ids keep
    // working untouched; coordinator adds CSS polish (see handoff notes).
    let ui = {};
    function ensureInjectedUi() {
        if (ui.libraryBar || !workspace) return;
        const builderCard = workspace.querySelector('.workflows-builder-card');
        if (!builderCard) return;
        // Honest template option labels (index.html text is superseded here).
        if (templateSelect) {
            [...templateSelect.options].forEach(opt => { if (TEMPLATES[opt.value]) opt.textContent = TEMPLATES[opt.value].name; });
            if (!templateSelect.querySelector('option[value="blank"]')) {
                const o = document.createElement('option');
                o.value = 'blank'; o.textContent = 'Blank workflow (start from scratch)';
                templateSelect.appendChild(o);
            }
        }
        const libraryBar = document.createElement('div');
        libraryBar.className = 'workflow-library-bar';
        libraryBar.innerHTML = `
            <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:10px 0;">
                <label for="workflowNameInput" style="${MUTED};font-size:12px;">Workflow name</label>
                <input id="workflowNameInput" class="crm-input" type="text" maxlength="120" style="flex:1 1 200px;font-size:13px;" autocomplete="off">
                <button type="button" class="btn btn-outline btn-sm" id="workflowSaveBtn"><i class="fas fa-check" aria-hidden="true"></i> Save</button>
                <button type="button" class="btn btn-outline btn-sm" id="workflowDuplicateBtn">Duplicate</button>
                <button type="button" class="btn btn-outline btn-sm" id="workflowBlankBtn">New blank</button>
                <button type="button" class="btn btn-outline btn-sm" id="workflowImportBtn">Import JSON</button>
                <input type="file" id="workflowImportFile" accept="application/json,.json" hidden aria-label="Import workflow JSON file">
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:6px 0;">
                <label for="workflowLibrarySearch" style="${MUTED};font-size:12px;">My workflows</label>
                <input id="workflowLibrarySearch" class="crm-input" type="search" placeholder="Search saved workflows…" style="flex:1 1 180px;font-size:13px;" autocomplete="off">
                <span id="workflowLibraryMode" role="status" style="${MUTED};font-size:12px;"></span>
            </div>
            <ul id="workflowLibraryList" class="workflow-library-list" style="list-style:none;margin:6px 0;padding:0;display:flex;flex-direction:column;gap:6px;"></ul>
            <label style="display:flex;gap:8px;align-items:flex-start;font-size:12px;${MUTED};margin:8px 0;">
                <input type="checkbox" id="workflowArchiveOptIn" style="margin-top:2px;">
                <span>Also save a copy of exports (JSON / runs CSV) to my JEVEXA account cloud files.
                Off by default — exports normally download to this device only and nothing is uploaded.</span>
            </label>`;
        const toolbar = builderCard.querySelector('.builder-toolbar');
        if (toolbar?.after) toolbar.after(libraryBar); else builderCard.prepend(libraryBar);

        const triggerPanel = document.createElement('div');
        triggerPanel.className = 'workflow-trigger-panel glass';
        triggerPanel.style.cssText = 'margin:10px 0;padding:12px;border-radius:12px;';
        triggerPanel.innerHTML = `
            <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
                <label for="workflowTriggerType" style="font-size:12.5px;font-weight:700;">Trigger</label>
                <select id="workflowTriggerType" class="crm-select" style="font-size:13px;">
                    <option value="manual">Manual — I press Run</option>
                    <option value="webhook">Webhook event</option>
                    <option value="schedule">Schedule (cron)</option>
                </select>
                <span id="workflowTriggerState" role="status" style="${MUTED};font-size:12px;"></span>
            </div>
            <div id="workflowTriggerWebhook" hidden style="margin-top:10px;">
                <label for="workflowTriggerEvent" style="${MUTED};font-size:12px;display:block;margin-bottom:4px;">Start when this inbound event arrives (endpoint setup is in Integrations below)</label>
                <select id="workflowTriggerEvent" class="crm-select" style="font-size:13px;">
                    <option value="lead.created">lead.created — new lead</option>
                    <option value="form.submitted">form.submitted — form submission</option>
                    <option value="lead.updated">lead.updated — lead updated</option>
                </select>
            </div>
            <div id="workflowTriggerSchedule" hidden style="margin-top:10px;">
                <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:end;">
                    <div><label for="workflowSchedulePreset" style="${MUTED};font-size:12px;display:block;margin-bottom:4px;">Repeat</label>
                        <select id="workflowSchedulePreset" class="crm-select" style="font-size:13px;">
                            <option value="daily">Daily</option><option value="weekly">Weekly</option>
                            <option value="monthly">Monthly</option><option value="custom">Custom cron</option>
                        </select></div>
                    <div><label for="workflowScheduleTime" style="${MUTED};font-size:12px;display:block;margin-bottom:4px;">Time</label>
                        <input id="workflowScheduleTime" class="crm-input" type="time" value="09:00" style="font-size:13px;"></div>
                    <div id="workflowScheduleWeekdayWrap" hidden><label for="workflowScheduleWeekday" style="${MUTED};font-size:12px;display:block;margin-bottom:4px;">Weekday</label>
                        <select id="workflowScheduleWeekday" class="crm-select" style="font-size:13px;">
                            ${['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'].map((d,i)=>`<option value="${i}"${i===1?' selected':''}>${d}</option>`).join('')}
                        </select></div>
                    <div id="workflowScheduleDomWrap" hidden><label for="workflowScheduleDom" style="${MUTED};font-size:12px;display:block;margin-bottom:4px;">Day of month</label>
                        <input id="workflowScheduleDom" class="crm-input" type="number" min="1" max="28" value="1" style="width:80px;font-size:13px;"></div>
                    <div id="workflowScheduleCronWrap" hidden><label for="workflowScheduleCron" style="${MUTED};font-size:12px;display:block;margin-bottom:4px;">Cron (minute hour day month weekday)</label>
                        <input id="workflowScheduleCron" class="crm-input" type="text" value="0 9 * * 1" spellcheck="false" style="font-size:13px;"></div>
                    <div><label for="workflowScheduleTz" style="${MUTED};font-size:12px;display:block;margin-bottom:4px;">Timezone</label>
                        <select id="workflowScheduleTz" class="crm-select" style="font-size:13px;max-width:220px;"></select></div>
                    <button type="button" class="btn btn-outline btn-sm" id="workflowScheduleSaveBtn">Save schedule</button>
                    <button type="button" class="btn btn-outline btn-sm" id="workflowScheduleToggleBtn" aria-pressed="false">Pause</button>
                </div>
                <p id="workflowSchedulePreview" role="status" style="${MUTED};font-size:12.5px;margin:8px 0 0;"></p>
            </div>`;
        const note = noteEl();
        if (note?.after) note.after(triggerPanel); else builderCard.appendChild(triggerPanel);

        const estimateBar = document.createElement('div');
        estimateBar.id = 'workflowEstimateBar';
        estimateBar.className = 'workflow-estimate-bar';
        estimateBar.setAttribute('role', 'status');
        estimateBar.style.cssText = 'margin:10px 0;padding:10px 12px;border-radius:12px;font-size:12.5px;border:1px solid rgba(148,163,184,.35);';
        if (stepListEl?.after) stepListEl.after(estimateBar); else builderCard.appendChild(estimateBar);

        const varsHint = document.createElement('p');
        varsHint.className = 'workflow-variables-hint';
        varsHint.style.cssText = `${MUTED};font-size:12px;margin:6px 0;`;
        varsHint.innerHTML = 'Variables: use <code>{{input.topic}}</code> for the workspace note and <code>{{step.output}}</code> for the previous step\'s output in templates, AI instructions and messages.';
        if (stepListEl?.before) stepListEl.before(varsHint);

        ui = {
            libraryBar,
            nameInput: libraryBar.querySelector('#workflowNameInput'),
            saveBtn: libraryBar.querySelector('#workflowSaveBtn'),
            duplicateBtn: libraryBar.querySelector('#workflowDuplicateBtn'),
            blankBtn: libraryBar.querySelector('#workflowBlankBtn'),
            importBtn: libraryBar.querySelector('#workflowImportBtn'),
            importFile: libraryBar.querySelector('#workflowImportFile'),
            searchInput: libraryBar.querySelector('#workflowLibrarySearch'),
            libraryMode: libraryBar.querySelector('#workflowLibraryMode'),
            libraryList: libraryBar.querySelector('#workflowLibraryList'),
            archiveOptIn: libraryBar.querySelector('#workflowArchiveOptIn'),
            triggerType: triggerPanel.querySelector('#workflowTriggerType'),
            triggerState: triggerPanel.querySelector('#workflowTriggerState'),
            triggerWebhook: triggerPanel.querySelector('#workflowTriggerWebhook'),
            triggerEvent: triggerPanel.querySelector('#workflowTriggerEvent'),
            triggerSchedule: triggerPanel.querySelector('#workflowTriggerSchedule'),
            schedulePreset: triggerPanel.querySelector('#workflowSchedulePreset'),
            scheduleTime: triggerPanel.querySelector('#workflowScheduleTime'),
            scheduleWeekdayWrap: triggerPanel.querySelector('#workflowScheduleWeekdayWrap'),
            scheduleWeekday: triggerPanel.querySelector('#workflowScheduleWeekday'),
            scheduleDomWrap: triggerPanel.querySelector('#workflowScheduleDomWrap'),
            scheduleDom: triggerPanel.querySelector('#workflowScheduleDom'),
            scheduleCronWrap: triggerPanel.querySelector('#workflowScheduleCronWrap'),
            scheduleCron: triggerPanel.querySelector('#workflowScheduleCron'),
            scheduleTz: triggerPanel.querySelector('#workflowScheduleTz'),
            scheduleSaveBtn: triggerPanel.querySelector('#workflowScheduleSaveBtn'),
            scheduleToggleBtn: triggerPanel.querySelector('#workflowScheduleToggleBtn'),
            schedulePreview: triggerPanel.querySelector('#workflowSchedulePreview'),
            estimateBar
        };
        // Timezone options
        let zones = [];
        try { zones = Intl.supportedValuesOf('timeZone'); } catch (_) {}
        if (!zones.length) zones = ['Asia/Karachi', 'UTC', 'Europe/London', 'America/New_York', 'Asia/Dubai', 'Asia/Kolkata'];
        const localTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
        if (!zones.includes(localTz)) zones.unshift(localTz);
        ui.scheduleTz.innerHTML = zones.map(z => `<option value="${escapeHtml(z)}"${z === localTz ? ' selected' : ''}>${escapeHtml(z)}</option>`).join('');
        bindInjectedUi();
    }

    /* ------------------------------------------------ cron helpers */
    function cronFromUi() {
        const preset = ui.schedulePreset?.value || 'daily';
        if (preset === 'custom') return (ui.scheduleCron?.value || '').trim();
        const [hh, mm] = (ui.scheduleTime?.value || '09:00').split(':').map(v => parseInt(v, 10) || 0);
        if (preset === 'weekly') return `${mm} ${hh} * * ${ui.scheduleWeekday?.value ?? 1}`;
        if (preset === 'monthly') return `${mm} ${hh} ${Math.min(28, Math.max(1, parseInt(ui.scheduleDom?.value, 10) || 1))} * *`;
        return `${mm} ${hh} * * *`;
    }
    function parseCronField(field, min, max) {
        const values = new Set();
        for (const part of String(field).split(',')) {
            const [range, stepRaw] = part.split('/');
            const step = stepRaw ? parseInt(stepRaw, 10) : 1;
            if (!Number.isFinite(step) || step < 1) return null;
            let lo = min, hi = max;
            if (range !== '*') {
                const [a, b] = range.split('-').map(v => parseInt(v, 10));
                if (!Number.isFinite(a)) return null;
                lo = a; hi = Number.isFinite(b) ? b : a;
            }
            if (lo < min || hi > max || lo > hi) return null;
            for (let v = lo; v <= hi; v += step) values.add(v);
        }
        return values.size ? values : null;
    }
    // Next run preview: scan minute-by-minute in the chosen timezone using
    // Intl parts (bounded to ~40 days). Preview only — server is authoritative.
    function nextCronRun(cron, timeZone, from = new Date()) {
        const parts = String(cron || '').trim().split(/\s+/);
        if (parts.length !== 5) return null;
        const [mins, hours, doms, months, dows] = [
            parseCronField(parts[0], 0, 59), parseCronField(parts[1], 0, 23),
            parseCronField(parts[2], 1, 31), parseCronField(parts[3], 1, 12),
            parseCronField(parts[4], 0, 7)
        ];
        if (!mins || !hours || !doms || !months || !dows) return null;
        if (dows.has(7)) dows.add(0);
        const domRestricted = parts[2] !== '*', dowRestricted = parts[4] !== '*';
        let fmt;
        try {
            fmt = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', minute: 'numeric', hour: 'numeric', day: 'numeric', month: 'numeric', weekday: 'short' });
        } catch (_) { return null; }
        const dowIndex = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
        let t = Math.floor(from.getTime() / 60000) * 60000 + 60000;
        const limit = t + 40 * 24 * 60 * 60000;
        while (t <= limit) {
            const p = Object.fromEntries(fmt.formatToParts(new Date(t)).map(x => [x.type, x.value]));
            const domOk = doms.has(Number(p.day)), dowOk = dows.has(dowIndex[p.weekday]);
            const dayOk = domRestricted && dowRestricted ? (domOk || dowOk) : (domOk && dowOk);
            if (mins.has(Number(p.minute)) && hours.has(Number(p.hour) % 24) && months.has(Number(p.month)) && dayOk) return new Date(t);
            t += 60000;
        }
        return null;
    }
    function renderSchedulePreview() {
        if (!ui.schedulePreview) return;
        const cron = cronFromUi();
        const tz = ui.scheduleTz?.value || 'UTC';
        const next = nextCronRun(cron, tz);
        const paused = ui.scheduleToggleBtn?.getAttribute('aria-pressed') === 'true';
        ui.schedulePreview.textContent = next
            ? `Cron: ${cron} (${tz}). Next run preview: ${regionalDateTime(next, { dateStyle: 'medium', timeStyle: 'short' })} your time${paused ? ' — currently paused, will not run until resumed' : ''}.`
            : `Cron "${cron}" is not a valid 5-field expression (minute hour day month weekday), or has no run in the next 40 days.`;
        if (ui.triggerState) {
            ui.triggerState.textContent = state.scheduleMode === 'server'
                ? 'Scheduling is active on the server for saved workflows.'
                : state.scheduleMode === 'guest'
                    ? 'Sign in to save schedules.'
                    : 'Scheduling backend is not available yet — schedules you set here are saved as a draft in this browser only and will NOT run automatically.';
        }
    }
    function syncTriggerUi() {
        if (!ui.triggerType) return;
        const trigger = state.currentWorkflow?.trigger || { type: 'manual' };
        ui.triggerType.value = ['manual', 'webhook', 'schedule'].includes(trigger.type) ? trigger.type : 'manual';
        if (ui.triggerEvent && trigger.event) ui.triggerEvent.value = trigger.event;
        ui.triggerWebhook.hidden = ui.triggerType.value !== 'webhook';
        ui.triggerSchedule.hidden = ui.triggerType.value !== 'schedule';
        const preset = ui.schedulePreset?.value || 'daily';
        if (ui.scheduleWeekdayWrap) ui.scheduleWeekdayWrap.hidden = preset !== 'weekly';
        if (ui.scheduleDomWrap) ui.scheduleDomWrap.hidden = preset !== 'monthly';
        if (ui.scheduleCronWrap) ui.scheduleCronWrap.hidden = preset !== 'custom';
        if (ui.scheduleTime) ui.scheduleTime.disabled = preset === 'custom';
        if (ui.triggerState && ui.triggerType.value === 'webhook') {
            ui.triggerState.textContent = 'Runs when a signed inbound event arrives at your endpoint (Integrations below). Save the workflow so the server knows this trigger.';
        } else if (ui.triggerState && ui.triggerType.value === 'manual') {
            ui.triggerState.textContent = 'Runs only when you press Run Workflow.';
        }
        renderSchedulePreview();
    }
    function currentTriggerFromUi() {
        const type = ui.triggerType?.value || state.currentWorkflow?.trigger?.type || 'manual';
        if (type === 'webhook') return { type, event: ui.triggerEvent?.value || 'lead.created' };
        if (type === 'schedule') return { type, cron: cronFromUi(), timezone: ui.scheduleTz?.value || 'UTC', enabled: ui.scheduleToggleBtn?.getAttribute('aria-pressed') !== 'true' };
        return { type: 'manual' };
    }

    /* ------------------------------------------------ estimate */
    function clientEstimate() {
        const aiSteps = state.steps.filter(s => s.type === 'ai').length;
        const noteChars = (noteEl()?.value || '').length;
        const instructionChars = state.steps.filter(s => s.type === 'ai')
            .reduce((n, s) => n + String(s.config?.instruction || '').length, 0);
        // Rough pre-run guide only (1 credit ≈ 1,000 tokens); the server
        // returns the authoritative estimate/charge with the run result.
        const estTokens = aiSteps ? Math.ceil((noteChars + instructionChars) / 4) + aiSteps * 350 : 0;
        const estimatedCredits = aiSteps ? Math.max(0.1 * aiSteps, Math.round((estTokens / 1000) * 100) / 100) : 0;
        return { aiSteps, estimatedCredits, maxCredits: aiSteps ? Math.round(estimatedCredits * 3 * 100) / 100 : 0, method: 'client rough estimate' };
    }
    function renderEstimate(serverEstimate) {
        if (!ui.estimateBar) return;
        const est = serverEstimate && Number.isFinite(Number(serverEstimate.aiSteps)) ? serverEstimate : clientEstimate();
        const freeCount = state.steps.length - est.aiSteps;
        if (!state.steps.length) {
            ui.estimateBar.innerHTML = 'No steps yet. Add a step to build your workflow — deterministic steps are <strong>Free • runs instantly</strong>.';
            return;
        }
        ui.estimateBar.innerHTML = est.aiSteps
            ? `<strong>${est.aiSteps} AI step${est.aiSteps === 1 ? '' : 's'}</strong> · estimated <strong>~${fmtCredits(est.estimatedCredits)} credits</strong> (rough estimate, max ~${fmtCredits(est.maxCredits)}; final charge is confirmed by the server after the run, failed AI steps charge 0). ` +
              `${freeCount} free step${freeCount === 1 ? '' : 's'} at 0 credits. <span style="${MUTED}">AI steps send your note and step data to the AI provider.</span>`
            : `<strong>Free run</strong> — all ${state.steps.length} step${state.steps.length === 1 ? ' is' : 's are'} deterministic (<strong>Free • runs instantly</strong>, 0 credits). No data is sent to an AI provider.`;
    }

    /* ------------------------------------------------ dialogs (focus trap) */
    let dialogReturnFocus = null;
    let dialogOnClose = null;
    function closeWorkflowDialog() {
        const onClose = dialogOnClose; dialogOnClose = null;
        document.getElementById('workflowDialogBackdrop')?.remove();
        onClose?.();
        document.removeEventListener('keydown', onDialogKeydown, true);
        if (dialogReturnFocus && document.contains(dialogReturnFocus)) dialogReturnFocus.focus();
        dialogReturnFocus = null;
    }
    function onDialogKeydown(e) {
        const dlg = document.getElementById('workflowDialogBackdrop');
        if (!dlg) return;
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeWorkflowDialog(); return; }
        if (e.key !== 'Tab') return;
        const focusables = [...dlg.querySelectorAll('button:not([disabled]), input:not([disabled]), select, textarea, [href], [tabindex]:not([tabindex="-1"])')]
            .filter(el => el.offsetParent !== null || el === document.activeElement);
        if (!focusables.length) return;
        const first = focusables[0], last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
    function openWorkflowDialog(title, bodyHtml) {
        closeWorkflowDialog();
        dialogReturnFocus = document.activeElement;
        const wrap = document.createElement('div');
        wrap.id = 'workflowDialogBackdrop';
        wrap.className = 'crm-modal-backdrop open';
        wrap.innerHTML = `<div class="crm-modal-card glass" role="dialog" aria-modal="true" aria-labelledby="workflowDialogTitle" style="max-height:88vh;overflow:auto;">
            <div class="crm-modal-header"><h3 id="workflowDialogTitle">${escapeHtml(title)}</h3>
            <button type="button" class="crm-modal-close" data-wf-dialog-close aria-label="Close dialog">×</button></div>
            <div class="workflow-dialog-body" style="padding:4px 2px;">${bodyHtml}</div></div>`;
        wrap.addEventListener('click', e => { if (e.target === wrap) closeWorkflowDialog(); });
        wrap.querySelector('[data-wf-dialog-close]').addEventListener('click', closeWorkflowDialog);
        (workspace || document.body).appendChild(wrap);
        document.addEventListener('keydown', onDialogKeydown, true);
        wrap.querySelector('[data-wf-dialog-initial]')?.focus() || wrap.querySelector('button')?.focus();
        return wrap;
    }
    function confirmAiRun(estimate) {
        return new Promise(resolve => {
            const wrap = openWorkflowDialog('Run AI steps?', `
                <p style="font-size:13.5px;line-height:1.55;">This workflow has <strong>${estimate.aiSteps} AI step${estimate.aiSteps === 1 ? '' : 's'}</strong>.
                Estimated charge <strong>~${fmtCredits(estimate.estimatedCredits)} credits</strong> (max ~${fmtCredits(estimate.maxCredits)}).
                The exact charge is confirmed by the server after the run; if the AI provider is unavailable the step fails honestly and charges 0.</p>
                <p style="font-size:13px;${MUTED}">Your workspace note and step data will be sent to the AI provider for these steps. Deterministic steps stay free (0 credits).</p>
                <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px;">
                    <button type="button" class="btn btn-outline btn-sm" data-wf-confirm-cancel data-wf-dialog-initial>Cancel</button>
                    <button type="button" class="btn btn-primary btn-sm" data-wf-confirm-run>Run and use ~${fmtCredits(estimate.estimatedCredits)} credits</button>
                </div>`);
            let settled = false;
            const done = val => { if (settled) return; settled = true; dialogOnClose = null; closeWorkflowDialog(); resolve(val); };
            dialogOnClose = () => { if (!settled) { settled = true; resolve(false); } };
            wrap.querySelector('[data-wf-confirm-cancel]').addEventListener('click', () => done(false));
            wrap.querySelector('[data-wf-confirm-run]').addEventListener('click', () => done(true));
        });
    }
    function openStepPicker() {
        commitPendingStepEdit();
        refreshWorkflowCaps();
        if (state.steps.length >= state.maxSteps) {
            window.showToast?.(`Workflow step limit (${state.maxSteps} steps on your ${PLAN_LABELS[state.userTier]} plan) reached. Remove a step or upgrade.`);
            return;
        }
        const cards = Object.entries(STEP_TYPES).map(([type, def]) => `
            <button type="button" class="btn btn-outline workflow-step-type-option" data-wf-step-type="${type}"
                style="text-align:left;display:block;width:100%;margin:0 0 8px;padding:10px 12px;height:auto;white-space:normal;">
                <strong style="display:block;font-size:13px;">${escapeHtml(def.label)}
                <span style="font-size:10.5px;font-weight:700;border-radius:999px;padding:2px 8px;margin-left:6px;${def.kind === 'ai'
                    ? 'color:#7c2d12;color:light-dark(#9a3412,#fdba74);background:rgba(249,115,22,.16);border:1px solid rgba(249,115,22,.4)'
                    : 'color:#166534;color:light-dark(#166534,#4ade80);background:rgba(34,197,94,.14);border:1px solid rgba(34,197,94,.35)'}">${def.kind === 'ai' ? 'AI • uses credits' : 'Free • runs instantly'}</span></strong>
                <span style="display:block;font-size:12px;${MUTED};margin-top:3px;">${escapeHtml(def.desc)}</span>
            </button>`).join('');
        const wrap = openWorkflowDialog('Add a step', `<p style="font-size:12.5px;${MUTED}">Free steps run instantly at 0 credits. AI steps call a real AI provider and show an estimate before running.</p>${cards}`);
        wrap.querySelectorAll('[data-wf-step-type]').forEach(btn => btn.addEventListener('click', () => {
            closeWorkflowDialog();
            addStepOfType(btn.dataset.wfStepType);
        }));
    }
    function addStepOfType(type) {
        const step = normalizeStep({ type, name: STEP_TYPES[type].label, desc: STEP_TYPES[type].desc }, state.steps.length);
        state.steps.push(step);
        state.editingStepIndex = state.steps.length - 1;
        markDirty();
        renderSteps();
        stepListEl?.querySelector('.edit-step-name')?.focus();
        setStatus(`Added step ${state.steps.length}: ${step.name}. Configure it, then Save.`);
    }

    /* ------------------------------------------------ steps render/edit */
    function markDirty() {
        state.dirty = true;
        saveCachedState();
        renderEstimate();
        if (ui.saveBtn) ui.saveBtn.innerHTML = '<i class="fas fa-check" aria-hidden="true"></i> Save •';
    }
    function configFieldsHtml(step, index) {
        const def = STEP_TYPES[step.type];
        const fields = (def.fields || []).map(f => {
            const id = `wfStep${index}-${f.key}`;
            const val = step.config?.[f.key] ?? '';
            const label = `<label for="${id}" style="font-size:11.5px;${MUTED};display:block;margin-bottom:4px;">${escapeHtml(f.label)}</label>`;
            if (f.input === 'select') {
                return `<div>${label}<select id="${id}" class="crm-select edit-step-config" data-config-key="${f.key}" style="width:100%;font-size:12.5px;">${
                    f.options.map(([v, l]) => `<option value="${escapeHtml(v)}"${String(val) === v ? ' selected' : ''}>${escapeHtml(l)}</option>`).join('')}</select></div>`;
            }
            if (f.input === 'textarea') {
                return `<div>${label}<textarea id="${id}" class="crm-input edit-step-config" data-config-key="${f.key}" rows="3" maxlength="4000" placeholder="${escapeHtml(f.placeholder || '')}" style="width:100%;font-size:12.5px;">${escapeHtml(val)}</textarea></div>`;
            }
            return `<div>${label}<input id="${id}" class="crm-input edit-step-config" data-config-key="${f.key}" type="${f.input}" value="${escapeHtml(val)}"
                ${f.min !== undefined ? `min="${f.min}"` : ''} ${f.max !== undefined ? `max="${f.max}"` : ''}
                placeholder="${escapeHtml(f.placeholder || '')}" style="width:100%;font-size:12.5px;" autocomplete="off" spellcheck="false"></div>`;
        }).join('');
        const branch = def.branch ? `
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
                <div><label for="wfStep${index}-onTrue" style="font-size:11.5px;${MUTED};display:block;margin-bottom:4px;">If condition is true</label>
                    <select id="wfStep${index}-onTrue" class="crm-select edit-step-ontrue" style="width:100%;font-size:12.5px;">
                        ${[['continue','Continue to next step'],['skip_next','Skip next step'],['stop','Stop workflow']].map(([v,l])=>`<option value="${v}"${step.onTrue===v?' selected':''}>${l}</option>`).join('')}
                    </select></div>
                <div><label for="wfStep${index}-onFalse" style="font-size:11.5px;${MUTED};display:block;margin-bottom:4px;">If condition is false</label>
                    <select id="wfStep${index}-onFalse" class="crm-select edit-step-onfalse" style="width:100%;font-size:12.5px;">
                        ${[['continue','Continue to next step'],['skip_next','Skip next step'],['stop','Stop workflow']].map(([v,l])=>`<option value="${v}"${step.onFalse===v?' selected':''}>${l}</option>`).join('')}
                    </select></div>
            </div>` : '';
        const aiNote = def.kind === 'ai'
            ? `<p style="font-size:12px;${MUTED};margin:0;">Real AI step — uses credits (estimate shown below the step list) and sends your note/step data to the AI provider. If the provider is unavailable this step fails and charges 0.</p>`
            : `<p style="font-size:12px;${MUTED};margin:0;">Free • runs instantly — deterministic, 0 credits, no AI provider involved.</p>`;
        return `${aiNote}${fields}${branch}`;
    }
    function readStepEditor(card, index) {
        const step = state.steps[index];
        if (!card || !step) return;
        const nameInput = card.querySelector('.edit-step-name');
        const descInput = card.querySelector('.edit-step-desc');
        const typeSelect = card.querySelector('.edit-step-action');
        if (nameInput?.value.trim()) step.name = nameInput.value.trim().slice(0, 120);
        if (descInput) step.desc = descInput.value.trim().slice(0, 400);
        const newType = typeSelect ? normalizeType(typeSelect.value) : step.type;
        if (newType !== step.type) {
            step.type = newType;
            step.config = { ...defaultConfig(newType), ...(step.config || {}) };
            // keep only keys the new type understands
            const allowed = new Set((STEP_TYPES[newType].fields || []).map(f => f.key));
            Object.keys(step.config).forEach(k => { if (!allowed.has(k)) delete step.config[k]; });
            if (newType === 'condition') { step.onTrue = step.onTrue || 'continue'; step.onFalse = step.onFalse || 'skip_next'; }
            else { delete step.onTrue; delete step.onFalse; }
        }
        card.querySelectorAll('.edit-step-config').forEach(el => {
            const key = el.dataset.configKey;
            let v = el.value;
            if (el.type === 'number') v = Math.max(Number(el.min || 0), Math.min(Number(el.max || 9999), Number(v) || 0));
            step.config[key] = v;
        });
        const onTrue = card.querySelector('.edit-step-ontrue');
        const onFalse = card.querySelector('.edit-step-onfalse');
        if (onTrue) step.onTrue = onTrue.value;
        if (onFalse) step.onFalse = onFalse.value;
    }
    function commitPendingStepEdit() {
        if (state.editingStepIndex === null || !stepListEl) return false;
        const card = stepListEl.querySelector('.workflow-step-card.is-editing-step');
        if (card) readStepEditor(card, state.editingStepIndex);
        state.editingStepIndex = null;
        saveCachedState();
        return true;
    }
    function stepBadgeHtml(step) {
        const def = STEP_TYPES[step.type];
        const style = def.kind === 'ai'
            ? 'color:#9a3412;color:light-dark(#9a3412,#fdba74);background:rgba(249,115,22,.16);border:1px solid rgba(249,115,22,.4)'
            : 'color:#166534;color:light-dark(#166534,#4ade80);background:rgba(34,197,94,.14);border:1px solid rgba(34,197,94,.35)';
        return `<span class="workflow-step-action-tag" style="display:inline-block;margin-top:6px;font-size:10.5px;font-weight:700;border-radius:999px;padding:2px 8px;${style}">${escapeHtml(def.label)} · ${def.kind === 'ai' ? 'AI • uses credits' : 'Free • runs instantly'}</span>`;
    }
    function renderSteps() {
        if (!stepListEl) return;
        stepListEl.innerHTML = '';
        if (!state.steps.length) {
            stepListEl.innerHTML = `<p style="${MUTED};font-size:13px;padding:12px 4px;">Blank workflow — click “Add Step” and pick a step type. Free steps run instantly at 0 credits; AI steps show a credit estimate before running.</p>`;
        }
        state.steps.forEach((step, index) => {
            const isEditing = state.editingStepIndex === index;
            const card = document.createElement('div');
            card.className = `workflow-step-card glass${isEditing ? ' is-editing-step' : ''}`;
            card.dataset.stepId = step.id;
            card.style.position = 'relative';
            if (isEditing) {
                const options = Object.entries(STEP_TYPES).map(([val, def]) =>
                    `<option value="${val}"${step.type === val ? ' selected' : ''}>${escapeHtml(def.label)} (${def.kind === 'ai' ? 'AI • credits' : 'Free'})</option>`).join('');
                card.innerHTML = `
                    <div class="workflow-step-badge">Step ${index + 1} (Editing)</div>
                    <div class="workflow-step-edit-form" style="width:100%;display:flex;flex-direction:column;gap:8px;margin:10px 0;">
                        <div style="display:grid;grid-template-columns:minmax(0,1.4fr) minmax(160px,1fr);gap:8px;">
                            <div><label for="wfStep${index}-name" style="font-size:11.5px;${MUTED};display:block;margin-bottom:4px;">Step title</label>
                                <input id="wfStep${index}-name" type="text" class="crm-input edit-step-name" value="${escapeHtml(step.name)}" maxlength="120" style="width:100%;font-size:12.5px;"></div>
                            <div><label for="wfStep${index}-type" style="font-size:11.5px;${MUTED};display:block;margin-bottom:4px;">Step type</label>
                                <select id="wfStep${index}-type" class="crm-select edit-step-action" style="width:100%;font-size:12.5px;">${options}</select></div>
                        </div>
                        <div><label for="wfStep${index}-desc" style="font-size:11.5px;${MUTED};display:block;margin-bottom:4px;">Step description</label>
                            <input id="wfStep${index}-desc" type="text" class="crm-input edit-step-desc" value="${escapeHtml(step.desc || '')}" maxlength="400" style="width:100%;font-size:12px;"></div>
                        ${configFieldsHtml(step, index)}
                        <p style="font-size:11.5px;${MUTED};margin:0;">Variables: <code>{{input.topic}}</code> = workspace note, <code>{{step.output}}</code> = previous step output.</p>
                        <div style="display:flex;gap:8px;margin-top:4px;">
                            <button type="button" class="btn btn-xs btn-primary save-step-btn" data-step-index="${index}">Save step</button>
                            <button type="button" class="btn btn-xs btn-outline cancel-step-btn" data-step-index="${index}">Cancel</button>
                        </div>
                    </div>`;
            } else {
                card.innerHTML = `
                    <div class="workflow-step-badge">Step ${index + 1}</div>
                    <div class="workflow-step-info" style="flex:1;min-width:0;">
                        <strong style="display:block;font-size:13px;">${escapeHtml(step.name)}</strong>
                        <p style="${MUTED};font-size:12px;margin:4px 0 0;">${escapeHtml(step.desc || STEP_TYPES[step.type].desc)}</p>
                        ${stepBadgeHtml(step)}
                    </div>
                    <div class="workflow-step-actions" style="display:flex;gap:6px;">
                        <button type="button" class="btn btn-xs btn-outline workflow-move-up-btn" data-step-index="${index}" aria-label="Move step ${index + 1} up" ${index === 0 ? 'disabled' : ''}><i class="fas fa-arrow-up" aria-hidden="true"></i></button>
                        <button type="button" class="btn btn-xs btn-outline workflow-move-down-btn" data-step-index="${index}" aria-label="Move step ${index + 1} down" ${index === state.steps.length - 1 ? 'disabled' : ''}><i class="fas fa-arrow-down" aria-hidden="true"></i></button>
                        <button type="button" class="btn btn-xs btn-outline workflow-configure-btn" data-step-index="${index}" aria-label="Configure step ${index + 1}"><i class="fas fa-sliders" aria-hidden="true"></i></button>
                        <button type="button" class="btn btn-xs btn-outline workflow-del-step-btn" data-step-index="${index}" aria-label="Remove step ${index + 1}"><i class="fas fa-trash" aria-hidden="true"></i></button>
                    </div>`;
            }
            stepListEl.appendChild(card);
        });
        stepListEl.querySelectorAll('.workflow-move-up-btn, .workflow-move-down-btn').forEach(btn => {
            btn.addEventListener('click', e => {
                commitPendingStepEdit();
                const idx = Number(e.currentTarget.dataset.stepIndex);
                const swap = e.currentTarget.classList.contains('workflow-move-up-btn') ? idx - 1 : idx + 1;
                if (swap < 0 || swap >= state.steps.length) return;
                [state.steps[idx], state.steps[swap]] = [state.steps[swap], state.steps[idx]];
                markDirty(); renderSteps();
                setStatus(`Moved "${state.steps[swap].name}" to step ${swap + 1} of ${state.steps.length}.`);
            });
        });
        stepListEl.querySelectorAll('.workflow-configure-btn').forEach(btn => {
            btn.addEventListener('click', e => {
                commitPendingStepEdit();
                state.editingStepIndex = Number(e.currentTarget.dataset.stepIndex);
                renderSteps();
                stepListEl.querySelector('.edit-step-name')?.focus();
            });
        });
        stepListEl.querySelectorAll('.save-step-btn').forEach(btn => {
            btn.addEventListener('click', e => {
                const idx = Number(e.currentTarget.dataset.stepIndex);
                readStepEditor(e.currentTarget.closest('.workflow-step-card'), idx);
                state.editingStepIndex = null;
                markDirty(); renderSteps();
                setStatus(`Updated step ${idx + 1}: "${state.steps[idx]?.name || ''}".`, 'success');
            });
        });
        stepListEl.querySelectorAll('.cancel-step-btn').forEach(btn => {
            btn.addEventListener('click', () => { state.editingStepIndex = null; renderSteps(); });
        });
        stepListEl.querySelectorAll('.edit-step-action').forEach(sel => {
            sel.addEventListener('change', e => {
                const card = e.currentTarget.closest('.workflow-step-card');
                readStepEditor(card, state.editingStepIndex);
                renderSteps();
                stepListEl.querySelector('.edit-step-action')?.focus();
            });
        });
        stepListEl.querySelectorAll('.edit-step-name, .edit-step-desc').forEach(inp => {
            inp.addEventListener('keydown', e => {
                if (e.key === 'Enter') { e.preventDefault(); inp.closest('.workflow-step-card')?.querySelector('.save-step-btn')?.click(); }
                else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); state.editingStepIndex = null; renderSteps(); }
            });
        });
        stepListEl.querySelectorAll('.workflow-del-step-btn').forEach(btn => {
            btn.addEventListener('click', e => {
                commitPendingStepEdit();
                const idx = Number(e.currentTarget.dataset.stepIndex);
                const removed = state.steps.splice(idx, 1)[0];
                markDirty(); renderSteps();
                setStatus(`Removed "${removed?.name || 'step'}". ${state.steps.length} step${state.steps.length === 1 ? '' : 's'} remaining.`);
            });
        });
        renderEstimate();
    }

    /* ------------------------------------------------ library (server + local fallback) */
    function normalizeWorkflowItem(item, source) {
        const def = item?.definition && typeof item.definition === 'object' ? item.definition : item;
        return {
            id: String(item?.id || def?.id || generateUuid()),
            name: String(def?.name || item?.name || 'Untitled Workflow').slice(0, 120),
            trigger: def?.trigger && typeof def.trigger === 'object' ? def.trigger : { type: 'manual' },
            steps: (Array.isArray(def?.steps) ? def.steps : []).map(normalizeStep),
            updatedAt: item?.updated_at || item?.updatedAt || def?.updatedAt || null,
            source
        };
    }
    function workflowPayload() {
        commitPendingStepEdit();
        const name = (ui.nameInput?.value.trim() || state.currentWorkflow?.name || 'Untitled Workflow').slice(0, 120);
        state.currentWorkflow = { name, trigger: currentTriggerFromUi() };
        return { name, trigger: state.currentWorkflow.trigger, steps: state.steps };
    }
    function renderLibrary() {
        if (!ui.libraryList) return;
        const modeText = state.libraryMode === 'server'
            ? 'Saved to your account (server).'
            : state.libraryMode === 'guest'
                ? 'Guest preview — sign in to save workflows to your account. Drafts here are saved in this browser only.'
                : 'Server library unavailable right now — workflows are saved in this browser only.';
        if (ui.libraryMode) ui.libraryMode.textContent = modeText;
        const q = state.librarySearch.trim().toLowerCase();
        const items = state.library.filter(w => !q || w.name.toLowerCase().includes(q));
        if (!items.length) {
            ui.libraryList.innerHTML = `<li style="${MUTED};font-size:12.5px;">${q ? 'No saved workflows match your search.' : 'No saved workflows yet — build one and press Save.'}</li>`;
            return;
        }
        ui.libraryList.innerHTML = items.map(w => `
            <li style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:8px 10px;border:1px solid rgba(148,163,184,.3);border-radius:10px;">
                <strong style="font-size:13px;flex:1 1 160px;min-width:0;">${escapeHtml(w.name)}${String(w.id) === String(state.currentId) ? ' <span style="font-size:11px;'+MUTED+'">(open)</span>' : ''}</strong>
                <span style="${MUTED};font-size:12px;">${w.steps.length} step${w.steps.length === 1 ? '' : 's'} · ${escapeHtml(w.trigger?.type || 'manual')}${w.updatedAt ? ' · ' + escapeHtml(regionalDateTime(w.updatedAt, { dateStyle: 'medium', timeStyle: 'short' })) : ''}</span>
                <button type="button" class="btn btn-outline btn-xs" data-wf-lib-open="${escapeHtml(w.id)}">Open</button>
                <button type="button" class="btn btn-outline btn-xs" data-wf-lib-duplicate="${escapeHtml(w.id)}">Duplicate</button>
                <button type="button" class="btn btn-outline btn-xs" data-wf-lib-delete="${escapeHtml(w.id)}" aria-label="Delete ${escapeHtml(w.name)}">Delete</button>
            </li>`).join('');
        ui.libraryList.querySelectorAll('[data-wf-lib-open]').forEach(b => b.addEventListener('click', () => openLibraryWorkflow(b.dataset.wfLibOpen)));
        ui.libraryList.querySelectorAll('[data-wf-lib-duplicate]').forEach(b => b.addEventListener('click', () => duplicateWorkflow(b.dataset.wfLibDuplicate)));
        ui.libraryList.querySelectorAll('[data-wf-lib-delete]').forEach(b => b.addEventListener('click', () => deleteWorkflow(b.dataset.wfLibDelete)));
    }
    async function loadLibrary() {
        const session = await getSession();
        if (!session) {
            state.libraryMode = 'guest';
            state.library = loadLocalLibrary().map(w => normalizeWorkflowItem(w, 'local'));
            state.scheduleMode = 'guest';
            renderLibrary(); syncTriggerUi();
            return;
        }
        try {
            const payload = await wfApi('/api/workflows', { session });
            state.library = pickList(payload, ['workflows', 'items']).map(w => normalizeWorkflowItem(w, 'server'));
            state.libraryMode = 'server';
        } catch (err) {
            // Migration pending (404/501) or server hiccup: honest local fallback.
            state.library = loadLocalLibrary().map(w => normalizeWorkflowItem(w, 'local'));
            state.libraryMode = 'local';
            if (!isBackendMissing(err) && err.status !== 401) setStatus('Could not load your server workflow library — showing workflows saved in this browser.', 'error');
        }
        renderLibrary();
        loadSchedules(session).catch(() => {});
        loadServerRuns(session).catch(() => {});
    }
    function openLibraryWorkflow(id) {
        const w = state.library.find(x => String(x.id) === String(id));
        if (!w) return;
        state.currentId = w.id;
        state.templateKey = 'custom';
        state.currentWorkflow = { name: w.name, trigger: { ...w.trigger } };
        state.steps = JSON.parse(JSON.stringify(w.steps)).map(normalizeStep);
        state.editingStepIndex = null;
        state.dirty = false;
        if (ui.nameInput) ui.nameInput.value = w.name;
        if (workflowTitleEl) workflowTitleEl.textContent = w.name;
        if (ui.saveBtn) ui.saveBtn.innerHTML = '<i class="fas fa-check" aria-hidden="true"></i> Save';
        saveCachedState();
        renderSteps(); renderLibrary(); syncTriggerUi();
        setStatus(`Opened "${w.name}" (${state.steps.length} steps)${w.source === 'local' ? ' — saved in this browser' : ''}.`);
    }
    async function saveWorkflow() {
        const payload = workflowPayload();
        if (workflowTitleEl) workflowTitleEl.textContent = payload.name;
        const session = await getSession();
        const saveLocal = () => {
            const id = state.currentId && state.library.some(w => String(w.id) === String(state.currentId)) ? state.currentId : `local_${generateUuid()}`;
            const item = { id, ...payload, updatedAt: new Date().toISOString(), source: 'local' };
            const idx = state.library.findIndex(w => String(w.id) === String(id));
            if (idx >= 0) state.library[idx] = item; else state.library.unshift(item);
            state.currentId = id;
            saveLocalLibrary();
            return item;
        };
        if (!session) {
            saveLocal();
            state.libraryMode = 'guest';
            state.dirty = false; renderLibrary(); saveCachedState();
            setStatus(`Saved "${payload.name}" in this browser. Sign in to save it to your account.`, 'success');
            return;
        }
        try {
            let saved;
            if (state.currentId && state.libraryMode === 'server' && !String(state.currentId).startsWith('local_')) {
                saved = pickItem(await wfApi(`/api/workflows/${encodeURIComponent(state.currentId)}`, { method: 'PUT', body: payload, session }), ['workflow', 'item']);
            } else {
                saved = pickItem(await wfApi('/api/workflows', { method: 'POST', body: payload, session }), ['workflow', 'item']);
            }
            const item = normalizeWorkflowItem({ ...payload, ...saved }, 'server');
            const idx = state.library.findIndex(w => String(w.id) === String(item.id));
            if (idx >= 0) state.library[idx] = item; else state.library.unshift(item);
            state.currentId = item.id;
            state.libraryMode = 'server';
            state.dirty = false;
            if (ui.saveBtn) ui.saveBtn.innerHTML = '<i class="fas fa-check" aria-hidden="true"></i> Save';
            renderLibrary(); saveCachedState();
            setStatus(`Saved "${payload.name}" to your account.`, 'success');
            if (payload.trigger.type === 'schedule') await saveSchedule(session);
        } catch (err) {
            if (isBackendMissing(err)) {
                saveLocal();
                state.libraryMode = 'local';
                state.dirty = false; renderLibrary(); saveCachedState();
                setStatus(`Server library is not available yet — saved "${payload.name}" in this browser only.`, 'success');
            } else if (err.status === 401) {
                showReauthPrompt('Your session expired, so this workflow was not saved to your account. Sign in again, then press Save.');
            } else {
                setStatus(`Could not save: ${err.message}`, 'error');
            }
        }
    }
    async function duplicateWorkflow(id) {
        const sourceId = id || state.currentId;
        const session = await getSession();
        if (session && sourceId && state.libraryMode === 'server' && !String(sourceId).startsWith('local_')) {
            try {
                const created = pickItem(await wfApi(`/api/workflows/${encodeURIComponent(sourceId)}/duplicate`, { method: 'POST', body: {}, session }), ['workflow', 'item']);
                const item = normalizeWorkflowItem(created, 'server');
                state.library.unshift(item);
                renderLibrary();
                setStatus(`Duplicated as "${item.name}".`, 'success');
                return;
            } catch (err) {
                if (!isBackendMissing(err)) { setStatus(`Could not duplicate: ${err.message}`, 'error'); return; }
            }
        }
        const src = state.library.find(w => String(w.id) === String(sourceId));
        const base = src || { ...workflowPayload() };
        const copy = normalizeWorkflowItem({
            id: `local_${generateUuid()}`, name: `${base.name} (copy)`.slice(0, 120),
            trigger: base.trigger, steps: JSON.parse(JSON.stringify(base.steps || state.steps)),
            updatedAt: new Date().toISOString()
        }, 'local');
        state.library.unshift(copy);
        if (state.libraryMode !== 'server') saveLocalLibrary();
        renderLibrary();
        setStatus(`Duplicated as "${copy.name}"${state.libraryMode === 'server' ? ' (saved in this browser — server duplicate unavailable)' : ' (saved in this browser)'}.`, 'success');
    }
    async function deleteWorkflow(id) {
        const w = state.library.find(x => String(x.id) === String(id));
        if (!w) return;
        const session = await getSession();
        if (session && state.libraryMode === 'server' && !String(id).startsWith('local_')) {
            try { await wfApi(`/api/workflows/${encodeURIComponent(id)}`, { method: 'DELETE', session }); }
            catch (err) { if (!isBackendMissing(err)) { setStatus(`Could not delete: ${err.message}`, 'error'); return; } }
        }
        state.library = state.library.filter(x => String(x.id) !== String(id));
        if (state.libraryMode !== 'server') saveLocalLibrary();
        if (String(state.currentId) === String(id)) state.currentId = null;
        renderLibrary(); saveCachedState();
        setStatus(`Deleted "${w.name}".`, 'success');
    }
    function loadTemplate(key, persist = true) {
        const resolvedKey = TEMPLATES[key] ? key : 'workspace_triage';
        const tmpl = TEMPLATES[resolvedKey];
        state.templateKey = resolvedKey;
        state.currentId = null;
        state.currentWorkflow = { name: tmpl.name, trigger: { ...tmpl.trigger } };
        state.steps = (tmpl.steps || []).map(normalizeStep);
        state.editingStepIndex = null;
        state.dirty = false;
        if (templateSelect && templateSelect.value !== resolvedKey) templateSelect.value = resolvedKey;
        if (workflowTitleEl) workflowTitleEl.textContent = tmpl.name;
        if (ui.nameInput) ui.nameInput.value = tmpl.name;
        window.JEVEXA_CLEAR_USED_CREDITS_FOOTER?.(document.querySelector('#workflowsWorkspace .workflows-builder-card'), 'workflowCreditReceipt');
        renderSteps(); syncTriggerUi(); renderLibrary();
        if (persist) saveCachedState();
        setStatus(resolvedKey === 'blank'
            ? 'Blank workflow. Add steps, name it, then Save.'
            : `Loaded template: ${tmpl.name} (${state.steps.length} steps). Press Run Workflow when ready.`);
    }

    /* ------------------------------------------------ schedules */
    async function loadSchedules(session) {
        try {
            const payload = await wfApi('/api/workflows/schedules', { session });
            state.schedules = pickList(payload, ['schedules', 'items']);
            state.scheduleMode = 'server';
        } catch (err) {
            state.schedules = [];
            state.scheduleMode = isBackendMissing(err) ? 'unavailable' : 'unavailable';
        }
        syncTriggerUi();
    }
    async function saveSchedule(sessionArg) {
        const trigger = currentTriggerFromUi();
        const cron = trigger.cron || cronFromUi();
        const timezone = trigger.timezone || ui.scheduleTz?.value || 'UTC';
        const enabled = trigger.enabled !== false;
        if (!nextCronRun(cron, timezone)) {
            setStatus(`Schedule not saved: cron "${cron}" is invalid or has no run in the next 40 days.`, 'error');
            return false;
        }
        // Always keep a local draft so the user's setting is not lost.
        writeJson(SCHEDULE_KEY, { workflowId: state.currentId, name: state.currentWorkflow?.name, cron, timezone, enabled });
        const session = sessionArg || await getSession();
        if (!session) {
            state.scheduleMode = 'guest';
            setStatus('Schedule draft saved in this browser. Sign in (and save the workflow) for server scheduling — it will not run automatically as a guest.', 'info');
            syncTriggerUi();
            return false;
        }
        try {
            const existing = state.schedules.find(s => String(s.workflowId || s.workflow_id) === String(state.currentId));
            const body = { workflowId: state.currentId, cron, timezone, enabled };
            let saved;
            if (existing?.id) {
                saved = pickItem(await wfApi(`/api/workflows/schedules/${encodeURIComponent(existing.id)}`, { method: 'PATCH', body, session }), ['schedule', 'item']);
            } else {
                saved = pickItem(await wfApi('/api/workflows/schedules', { method: 'POST', body, session }), ['schedule', 'item']);
            }
            state.scheduleMode = 'server';
            if (saved?.id) {
                const idx = state.schedules.findIndex(s => String(s.id) === String(saved.id));
                if (idx >= 0) state.schedules[idx] = saved; else state.schedules.unshift(saved);
            }
            setStatus(enabled ? `Schedule saved — next run preview shown above (${timezone}).` : 'Schedule saved and paused — it will not run until resumed.', 'success');
            syncTriggerUi();
            return true;
        } catch (err) {
            state.scheduleMode = 'unavailable';
            setStatus(isBackendMissing(err)
                ? 'Scheduling backend is not available yet — schedule saved as a draft in this browser only. It will NOT run automatically.'
                : `Could not save schedule: ${err.message} Draft kept in this browser.`, 'error');
            syncTriggerUi();
            return false;
        }
    }
    async function toggleSchedulePause() {
        const btn = ui.scheduleToggleBtn;
        const paused = btn?.getAttribute('aria-pressed') !== 'true';
        btn?.setAttribute('aria-pressed', paused ? 'true' : 'false');
        if (btn) btn.textContent = paused ? 'Resume' : 'Pause';
        renderSchedulePreview();
        const session = await getSession();
        const existing = state.schedules.find(s => String(s.workflowId || s.workflow_id) === String(state.currentId));
        if (session && existing?.id && state.scheduleMode === 'server') {
            try {
                await wfApi(`/api/workflows/schedules/${encodeURIComponent(existing.id)}`, { method: 'PATCH', body: { enabled: !paused }, session });
                existing.enabled = !paused;
                setStatus(paused ? 'Schedule paused on the server.' : 'Schedule resumed on the server.', 'success');
                return;
            } catch (err) {
                setStatus(`Could not ${paused ? 'pause' : 'resume'} on the server: ${err.message}`, 'error');
            }
        }
        setStatus(paused
            ? 'Marked paused in this browser draft. Save the schedule to apply it on the server.'
            : 'Marked active in this browser draft. Save the schedule to apply it on the server.');
    }

    function bindInjectedUi() {
        ui.nameInput?.addEventListener('input', () => {
            if (state.currentWorkflow) state.currentWorkflow.name = ui.nameInput.value;
            if (workflowTitleEl) workflowTitleEl.textContent = ui.nameInput.value || 'Untitled Workflow';
            markDirty();
        });
        ui.saveBtn?.addEventListener('click', () => saveWorkflow());
        ui.duplicateBtn?.addEventListener('click', () => duplicateWorkflow());
        ui.blankBtn?.addEventListener('click', () => loadTemplate('blank'));
        ui.importBtn?.addEventListener('click', () => ui.importFile?.click());
        ui.importFile?.addEventListener('change', async () => {
            const file = ui.importFile.files?.[0];
            ui.importFile.value = '';
            if (!file) return;
            try {
                const parsed = JSON.parse(await file.text());
                const item = normalizeWorkflowItem(parsed?.workflow || parsed, 'local');
                if (!item.steps.length) throw new Error('no steps');
                state.currentId = null;
                state.templateKey = 'custom';
                state.currentWorkflow = { name: item.name, trigger: item.trigger };
                state.steps = item.steps;
                state.editingStepIndex = null;
                if (ui.nameInput) ui.nameInput.value = item.name;
                if (workflowTitleEl) workflowTitleEl.textContent = item.name;
                markDirty(); renderSteps(); syncTriggerUi();
                setStatus(`Imported "${item.name}" (${item.steps.length} steps). Review it, then Save.`, 'success');
            } catch (_) {
                setStatus('Import failed — that file is not a valid workflow JSON export.', 'error');
            }
        });
        ui.searchInput?.addEventListener('input', () => { state.librarySearch = ui.searchInput.value; renderLibrary(); });
        ui.triggerType?.addEventListener('change', () => {
            if (state.currentWorkflow) state.currentWorkflow.trigger = currentTriggerFromUi();
            markDirty(); syncTriggerUi();
        });
        ui.triggerEvent?.addEventListener('change', () => { if (state.currentWorkflow) state.currentWorkflow.trigger = currentTriggerFromUi(); markDirty(); });
        [ui.schedulePreset, ui.scheduleTime, ui.scheduleWeekday, ui.scheduleDom, ui.scheduleCron, ui.scheduleTz]
            .forEach(el => el?.addEventListener('change', () => { syncTriggerUi(); markDirty(); }));
        ui.scheduleCron?.addEventListener('input', renderSchedulePreview);
        ui.scheduleSaveBtn?.addEventListener('click', async () => {
            if (!state.currentId || state.dirty) await saveWorkflow();
            if ((state.currentWorkflow?.trigger?.type || ui.triggerType?.value) === 'schedule') await saveSchedule();
        });
        ui.scheduleToggleBtn?.addEventListener('click', () => toggleSchedulePause());
        noteEl()?.addEventListener('input', renderEstimate);
    }

    /* ------------------------------------------------ history */
    const STATUS_BADGES = {
        success: ['Success', 'color:#166534;color:light-dark(#166534,#4ade80);background:rgba(34,197,94,.16);border:1px solid rgba(34,197,94,.4)'],
        completed: ['Success', 'color:#166534;color:light-dark(#166534,#4ade80);background:rgba(34,197,94,.16);border:1px solid rgba(34,197,94,.4)'],
        partial: ['Partial', 'color:#92400e;color:light-dark(#92400e,#fbbf24);background:rgba(245,158,11,.16);border:1px solid rgba(245,158,11,.45)'],
        preview: ['Preview', 'color:#334155;color:light-dark(#334155,#cbd5e1);background:rgba(148,163,184,.18);border:1px solid rgba(148,163,184,.45)'],
        failed: ['Failed', 'color:#991b1b;color:light-dark(#991b1b,#f87171);background:rgba(239,68,68,.14);border:1px solid rgba(239,68,68,.45)'],
        error: ['Failed', 'color:#991b1b;color:light-dark(#991b1b,#f87171);background:rgba(239,68,68,.14);border:1px solid rgba(239,68,68,.45)']
    };
    function statusBadge(status) {
        const [label, style] = STATUS_BADGES[String(status || '').toLowerCase()] || [String(status || 'Unknown'), STATUS_BADGES.preview[1]];
        return `<span class="workflow-status-badge" style="padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700;${style}">${escapeHtml(label)}</span>`;
    }
    function outputText(output) {
        if (output === null || output === undefined) return '';
        if (typeof output === 'string') return output;
        if (typeof output === 'object') {
            if (typeof output.text === 'string') return output.text;
            if (typeof output.result === 'string') return output.result;
            if (typeof output.output === 'string') return output.output;
            if (typeof output.error === 'string') return output.error;
            try { return JSON.stringify(output, null, 2); } catch (_) { return String(output); }
        }
        return String(output);
    }
    function recordRun(entry) {
        const normalized = {
            id: entry.id || generateUuid(),
            name: entry.name || state.currentWorkflow?.name || 'Workflow',
            stepsCount: entry.stepsCount ?? state.steps.length,
            durationMs: Number(entry.durationMs) || 0,
            status: entry.status || 'Success',
            timestamp: entry.timestamp || new Date().toISOString(),
            creditsUsed: entry.creditsUsed ?? null,
            error: entry.error || '',
            stepsExecuted: (entry.stepsExecuted || []).map(s => ({
                stepId: s.stepId || s.id || '', name: s.name || '', type: s.type || '',
                status: s.status || '', durationMs: Number(s.durationMs) || 0,
                output: outputText(s.output).slice(0, 4000)
            }))
        };
        state.runs = [normalized, ...state.runs.filter(r => String(r.id) !== String(normalized.id))].slice(0, MAX_HISTORY);
        renderHistory();
        return normalized;
    }
    function renderHistory() {
        if (!historyTableBody) return;
        state.runs = state.runs.slice(0, MAX_HISTORY);
        if (!state.runs.length) {
            historyTableBody.innerHTML = `<tr><td colspan="6" class="table-empty" style="text-align:center;padding:16px;${MUTED}">No workflow runs yet. Press "Run Workflow" to execute (guest runs are a free Preview).</td></tr>`;
            saveCachedRuns();
            return;
        }
        historyTableBody.innerHTML = state.runs.map(run => {
            const when = new Date(run.timestamp);
            const whenText = Number.isNaN(when.getTime()) ? String(run.timestamp || '')
                : regionalDateTime(when, { dateStyle: 'medium', timeStyle: 'short' });
            return `<tr>
                <td><strong style="font-size:12.5px;">${escapeHtml(run.name)}</strong>${run.error ? `<div style="font-size:11.5px;${MUTED}">${escapeHtml(run.error)}</div>` : ''}</td>
                <td><span style="font-size:12px;">${Number(run.stepsCount) || 0} steps</span></td>
                <td><span style="font-size:12px;">${Number(run.durationMs) || 0}ms${run.creditsUsed !== null && run.creditsUsed !== undefined ? ` · ${fmtCredits(run.creditsUsed)} credits` : ''}</span></td>
                <td>${statusBadge(run.status)}</td>
                <td><span class="history-time" style="font-size:12px;${MUTED}">${escapeHtml(whenText)}</span></td>
                <td>${(run.stepsExecuted || []).length
                    ? `<button type="button" class="btn btn-outline btn-xs" data-wf-run-outputs="${escapeHtml(run.id)}">Outputs</button>`
                    : `<span style="${MUTED};font-size:12px;">—</span>`}</td>
            </tr>`;
        }).join('');
        historyTableBody.querySelectorAll('[data-wf-run-outputs]').forEach(btn => {
            btn.addEventListener('click', () => {
                const run = state.runs.find(r => String(r.id) === String(btn.dataset.wfRunOutputs));
                if (run) showRunOutputs(run);
            });
        });
        saveCachedRuns();
    }
    function showRunOutputs(run) {
        const body = (run.stepsExecuted || []).map((s, i) => `
            <div style="margin:0 0 12px;">
                <strong style="font-size:13px;">Step ${i + 1}: ${escapeHtml(s.name || s.type || 'Step')}</strong>
                ${statusBadge(s.status === 'skipped' ? 'preview' : s.status)}
                <span style="${MUTED};font-size:12px;">${Number(s.durationMs) || 0}ms</span>
                <pre style="white-space:pre-wrap;word-break:break-word;font-size:12.5px;margin:6px 0 0;padding:10px;border-radius:10px;border:1px solid rgba(148,163,184,.35);">${escapeHtml(s.output || '(no output)')}</pre>
            </div>`).join('') || `<p style="${MUTED}">No per-step outputs were recorded for this run.</p>`;
        openWorkflowDialog(`${run.name} — step outputs`, `
            <p style="font-size:12.5px;${MUTED}">${escapeHtml(regionalDateTime(run.timestamp, { dateStyle: 'medium', timeStyle: 'short' }))} · ${escapeHtml(run.status)}${run.creditsUsed !== null && run.creditsUsed !== undefined ? ` · ${fmtCredits(run.creditsUsed)} credits used` : ''}</p>${body}`);
    }
    async function loadServerRuns(session) {
        try {
            const payload = await wfApi('/api/workflows/runs', { session });
            const serverRuns = pickList(payload, ['runs', 'items']).map(r => ({
                id: r.id || r.requestId || generateUuid(),
                name: r.workflowName || r.name || 'Workflow',
                stepsCount: r.stepsCount ?? (Array.isArray(r.stepsExecuted) ? r.stepsExecuted.length : 0),
                durationMs: Number(r.durationMs) || 0,
                status: r.status === 'partial' ? 'Partial' : r.status === 'failed' ? 'Failed' : 'Success',
                timestamp: r.created_at || r.createdAt || r.timestamp || new Date().toISOString(),
                creditsUsed: r.creditsUsed ?? r.credits_used ?? null,
                error: r.error || '',
                stepsExecuted: (r.stepsExecuted || []).map(s => ({ ...s, output: outputText(s.output).slice(0, 4000) }))
            }));
            if (!serverRuns.length) return;
            const seen = new Set(serverRuns.map(r => String(r.id)));
            state.runs = [...serverRuns, ...state.runs.filter(r => !seen.has(String(r.id)))]
                .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))
                .slice(0, MAX_HISTORY);
            renderHistory();
        } catch (_) { /* local history remains; server runs are best-effort */ }
    }

    /* ------------------------------------------------ exec modal */
    let execReturnFocus = null;
    function openExecModal() {
        if (!execModal) return;
        execReturnFocus = document.activeElement;
        execModal.hidden = false;
        execModal.removeAttribute('hidden');
        execModal.classList.add('open');
        execModalClose?.focus();
    }
    function closeExecModal() {
        if (execModal) {
            execModal.hidden = true;
            execModal.setAttribute('hidden', '');
            execModal.classList.remove('open');
        }
        if (execReturnFocus && document.contains(execReturnFocus)) execReturnFocus.focus();
        execReturnFocus = null;
    }
    function onExecKeydown(e) {
        if (!execModal || execModal.hidden) return;
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeExecModal(); return; }
        if (e.key !== 'Tab') return;
        const focusables = [...execModal.querySelectorAll('button:not([disabled]), input, select, textarea, [href], [tabindex]:not([tabindex="-1"])')]
            .filter(el => el.offsetParent !== null || el === document.activeElement);
        if (!focusables.length) return;
        const first = focusables[0], last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
    function execLogLine(html, colorStyle) {
        if (!execLogsEl) return;
        const line = document.createElement('div');
        line.className = 'exec-log-line';
        line.style.cssText = `padding:3px 0;font-size:12px;${colorStyle || ''}`;
        line.innerHTML = html;
        execLogsEl.appendChild(line);
    }
    function renderStepResults(stepsExecuted) {
        (stepsExecuted || []).forEach((step, i) => {
            const st = String(step.status || '').toLowerCase();
            const icon = st === 'failed' || st === 'error' ? '✖' : st === 'skipped' ? '↷' : '✔';
            const color = st === 'failed' || st === 'error'
                ? 'color:#991b1b;color:light-dark(#991b1b,#f87171)'
                : st === 'skipped' ? MUTED : 'color:#166534;color:light-dark(#166534,#4ade80)';
            execLogLine(`<span>${icon} [Step ${i + 1}] ${escapeHtml(step.name || step.type || 'Step')}</span>
                <span style="${MUTED}"> ${escapeHtml(step.status || '')} · ${Number(step.durationMs) || 0}ms</span>`, color);
            const text = outputText(step.output);
            if (text) {
                const out = document.createElement('pre');
                out.className = 'workflow-step-output';
                out.style.cssText = 'white-space:pre-wrap;word-break:break-word;font-size:12.5px;margin:4px 0 8px;padding:8px 10px;border-radius:8px;border:1px solid rgba(148,163,184,.35);';
                out.textContent = text;
                execLogsEl?.appendChild(out);
            }
        });
    }
    function showReauthPrompt(message) {
        openExecModal();
        if (execProgressFill) execProgressFill.style.width = '0%';
        if (execProgressText) execProgressText.textContent = message;
        if (execLogsEl) {
            execLogsEl.innerHTML = '';
            execLogLine(escapeHtml(message), 'color:#991b1b;color:light-dark(#991b1b,#f87171)');
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'btn btn-primary btn-sm';
            btn.textContent = 'Sign in again';
            btn.style.marginTop = '8px';
            btn.addEventListener('click', () => { closeExecModal(); window.openAuthModal?.('login'); });
            execLogsEl.appendChild(btn);
            btn.focus();
        }
        setStatus(message, 'error');
    }

    /* ------------------------------------------------ run */
    function substituteVars(text, inputTopic, prevOutput) {
        return String(text || '')
            .replace(/\{\{\s*input\.topic\s*\}\}/g, inputTopic)
            .replace(/\{\{\s*step\.output\s*\}\}/g, prevOutput || '');
    }
    async function runPreview(requestId, reason) {
        // Guest/offline preview: clearly labelled, 0 credits, AI steps NOT run.
        const startedAt = performance.now();
        const inputTopic = noteEl()?.value.trim() || '';
        const stepsExecuted = [];
        let prevOutput = '';
        for (let i = 0; i < state.steps.length; i++) {
            const s = state.steps[i];
            if (execProgressFill) execProgressFill.style.width = `${Math.round(((i + 1) / state.steps.length) * 100)}%`;
            if (execProgressText) execProgressText.textContent = `Preview — step ${i + 1} of ${state.steps.length}: ${s.name} (nothing is executed or charged)`;
            await new Promise(r => setTimeout(r, 160));
            let output;
            if (s.type === 'ai') output = 'AI step — sign in to run it for real. Not executed in preview, 0 credits.';
            else if (s.type === 'transform') output = substituteVars(s.config?.template, inputTopic, prevOutput);
            else if (s.type === 'summarize_record') output = inputTopic.split(/(?<=[.!?])\s+/).slice(0, Number(s.config?.maxSentences) || 3).join(' ') || '(empty note)';
            else output = `Preview only — "${STEP_TYPES[s.type].label}" runs on the server when signed in. Free • runs instantly, 0 credits.`;
            prevOutput = output;
            stepsExecuted.push({ stepId: s.id, name: s.name, type: s.type, status: 'preview', output, durationMs: 0 });
        }
        renderStepResults(stepsExecuted);
        if (execProgressText) execProgressText.textContent = `Preview complete — 0 credits charged. ${reason}`;
        recordRun({
            id: requestId, status: 'Preview', creditsUsed: 0,
            durationMs: Math.round(performance.now() - startedAt), stepsExecuted
        });
        window.JEVEXA_RENDER_USED_CREDITS_FOOTER?.(
            document.querySelector('#workflowExecModal .workflow-exec-body'), 0,
            { id: 'workflowExecCreditReceipt', allowZero: true, note: 'Preview — 0 credits' });
        window.JEVEXA_RENDER_USED_CREDITS_FOOTER?.(
            document.querySelector('#workflowsWorkspace .workflows-builder-card'), 0,
            { id: 'workflowCreditReceipt', allowZero: true, note: 'Preview — 0 credits' });
        setStatus(`Preview complete (0 credits). ${reason}`);
    }

    async function runWorkflow() {
        if (state.isRunning) return;
        ensureInjectedUi();
        refreshWorkflowCaps();
        if (commitPendingStepEdit()) renderSteps();
        if (!state.steps.length) { window.showToast?.('Add at least one step before running the workflow.'); return; }
        if (state.steps.length > state.maxSteps) {
            window.showToast?.(`This workflow has ${state.steps.length} steps, above your ${PLAN_LABELS[state.userTier]} plan limit of ${state.maxSteps}. Remove steps or upgrade.`);
            return;
        }
        const session = await getSession();
        const estimate = clientEstimate();
        if (session && estimate.aiSteps > 0) {
            const ok = await confirmAiRun(estimate);
            if (!ok) { setStatus('Run cancelled — no credits used.'); return; }
        }
        state.isRunning = true;
        if (runWorkflowBtn) {
            runWorkflowBtn.disabled = true;
            runWorkflowBtn.innerHTML = '<i class="fas fa-spinner fa-spin" aria-hidden="true"></i> Running…';
        }
        openExecModal();
        if (execProgressFill) execProgressFill.style.width = '10%';
        if (execProgressText) execProgressText.textContent = session
            ? `Running ${state.steps.length} steps…`
            : `Previewing ${state.steps.length} steps — guest preview, 0 credits, nothing executed on the server.`;
        if (execLogsEl) execLogsEl.innerHTML = '';
        execLogLine(session ? 'Workflow runner started.' : 'Preview mode: sign in free to run workflows for real (deterministic steps are free).', MUTED);

        const runOwner = workspaceOwner;
        const requestId = generateUuid();
        const payload = {
            requestId,
            name: (ui.nameInput?.value.trim() || state.currentWorkflow?.name || 'Automated Workflow').slice(0, 120),
            trigger: currentTriggerFromUi(),
            steps: state.steps,
            inputData: { topic: noteEl()?.value.trim() || '' }
        };
        try {
            if (!session) {
                await runPreview(requestId, 'Sign in free to run it for real.');
                return;
            }
            if (window.JEVEXA_CONNECTIVITY?.isOnline() === false || (typeof navigator !== 'undefined' && !navigator.onLine)) {
                await runPreview(requestId, 'You are offline — reconnect to run it on the server.');
                return;
            }
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 90000);
            let result;
            try {
                result = await wfApi('/api/workflows/run', {
                    method: 'POST', body: payload, session, signal: controller.signal, idempotencyKey: requestId
                });
            } finally { clearTimeout(timeoutId); }
            if (workspaceOwner !== runOwner) return;
            window.JEVEXA_CONNECTIVITY?.reportSuccess?.();
            if (execProgressFill) execProgressFill.style.width = '100%';
            const usage = window.JEVEXA_EXTRACT_CREDIT_USAGE?.(result);
            const charged = result.creditsUsed ?? usage?.used ?? result.credits_used ?? result.charged_credits ?? null;
            const remaining = result.remainingCredits ?? usage?.remaining ?? result.remaining_credits;
            const statusLabel = result.status === 'partial' ? 'Partial' : result.status === 'failed' ? 'Failed' : 'Success';
            if (execProgressText) {
                execProgressText.textContent = `Workflow ${statusLabel.toLowerCase()} in ${Number(result.durationMs) || 0}ms` +
                    (charged !== null ? ` · ${fmtCredits(charged)} credits used` : '') +
                    (remaining !== undefined && remaining !== null ? ` · ${fmtCredits(remaining)} remaining` : '') + '.';
            }
            renderStepResults(result.stepsExecuted || []);
            if (result.estimate) renderEstimate(result.estimate);
            if (typeof remaining === 'number') window.JEVEXA_UPDATE_CREDIT_BALANCE?.(remaining);
            window.JEVEXA_CREDITS?.fetchBalance?.();
            window.JEVEXA_SYNC_WORKSPACE_CREDITS?.();
            window.JEVEXA_RENDER_USED_CREDITS_FOOTER?.(
                document.querySelector('#workflowExecModal .workflow-exec-body'), charged,
                { id: 'workflowExecCreditReceipt', remaining, tier: usage?.tier || result.tier });
            window.JEVEXA_RENDER_USED_CREDITS_FOOTER?.(
                document.querySelector('#workflowsWorkspace .workflows-builder-card'), charged,
                { id: 'workflowCreditReceipt', remaining, tier: usage?.tier || result.tier });
            recordRun({
                id: requestId, name: result.workflowName || payload.name,
                durationMs: result.durationMs, status: statusLabel,
                creditsUsed: charged, stepsExecuted: result.stepsExecuted || []
            });
            setStatus(statusLabel === 'Partial'
                ? 'Run finished with some steps skipped or failed — see step outputs.'
                : statusLabel === 'Failed' ? 'Run failed — see step outputs. Failed AI steps charge 0.'
                : 'Workflow completed.', statusLabel === 'Success' ? 'success' : 'error');
            window.showToast?.(statusLabel === 'Success' ? 'Workflow completed.' : `Workflow ${statusLabel.toLowerCase()}.`);
        } catch (err) {
            if (workspaceOwner !== runOwner) return;
            window.JEVEXA_CLEAR_USED_CREDITS_FOOTER?.(document.querySelector('#workflowExecModal .workflow-exec-body'), 'workflowExecCreditReceipt');
            window.JEVEXA_CLEAR_USED_CREDITS_FOOTER?.(document.querySelector('#workflowsWorkspace .workflows-builder-card'), 'workflowCreditReceipt');
            const planLabel = PLAN_LABELS[state.userTier] || 'Free';
            let message = err?.name === 'AbortError'
                ? 'The run timed out. Check run history and credit history before trying again — it may still have completed.'
                : (err.message || 'Workflow execution failed.');
            if (err.status === 402) {
                const next = NEXT_PLAN[state.userTier];
                message = `Not enough credits on your ${planLabel} plan for this run's AI steps. ` +
                    (next ? `Top up with a Boost or upgrade to ${next} for more monthly credits.` : 'Top up with a Boost to continue.');
                if (next) window.JEVEXA_SHOW_UPGRADE_MODAL?.(next, 'Workflow Automation AI credits');
            }
            recordRun({ id: requestId, name: payload.name, status: 'Failed', durationMs: 0, error: message, stepsExecuted: err.payload?.stepsExecuted || [] });
            if (err.status === 401) {
                showReauthPrompt('Your session has expired — the workflow did NOT run and nothing was charged. Sign in again, then press Run.');
            } else {
                if (execProgressFill) execProgressFill.style.width = '0%';
                if (execProgressText) execProgressText.textContent = message;
                execLogLine(escapeHtml(message), 'color:#991b1b;color:light-dark(#991b1b,#f87171)');
                if (err.payload?.stepsExecuted) renderStepResults(err.payload.stepsExecuted);
                setStatus(message, 'error');
            }
        } finally {
            state.isRunning = false;
            if (runWorkflowBtn) {
                runWorkflowBtn.disabled = false;
                runWorkflowBtn.innerHTML = '<i class="fas fa-play" aria-hidden="true"></i> Run Workflow';
            }
        }
    }

    /* ------------------------------------------------ exports (opt-in archive) */
    function downloadFile(filename, content, mimeType) {
        const blob = new Blob([content], { type: mimeType });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = filename;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        // Cloud archiving ONLY on explicit opt-in (checkbox, default off).
        if (ui.archiveOptIn?.checked) {
            void window.JEVEXA_ARCHIVE_EXPORT?.(filename, content, mimeType, 'workflow_automation');
            window.showToast?.('Export downloaded, and a copy is being saved to your account cloud files (you opted in).');
        }
    }
    function exportWorkflowJson() {
        ensureInjectedUi();
        const payload = workflowPayload();
        const wf = { ...payload, template: state.templateKey, exportedAt: new Date().toISOString() };
        downloadFile(`Jevexa_Workflow_${payload.name.replace(/[^\w-]+/g, '_')}.json`, JSON.stringify(wf, null, 2), 'application/json');
        if (!ui.archiveOptIn?.checked) window.showToast?.('Workflow JSON downloaded to this device (not uploaded).');
    }
    function exportRunsCsv() {
        ensureInjectedUi();
        if (!state.runs.length) { window.showToast?.('No execution runs to export.'); return; }
        const headers = ['Workflow Name', 'Steps Count', 'Duration (ms)', 'Status', 'Credits Used', 'Timestamp'];
        const csvCell = val => { const t = String(val ?? ''); return '"' + (/^[=+\-@\t\r]/.test(t) ? "'" + t : t).replace(/"/g, '""') + '"'; };
        const rows = state.runs.map(r => [
            csvCell(r.name), Number(r.stepsCount) || 0, Number(r.durationMs) || 0,
            csvCell(r.status), r.creditsUsed ?? '', csvCell(r.timestamp)
        ].join(','));
        downloadFile(`Jevexa_Workflow_Runs_${new Date().toISOString().split('T')[0]}.csv`,
            '\uFEFF' + [headers.join(','), ...rows].join('\n'), 'text/csv;charset=utf-8;');
        if (!ui.archiveOptIn?.checked) window.showToast?.('Run history CSV downloaded to this device (not uploaded).');
    }

    /* ------------------------------------------------ webhooks panel loader */
    let webhooksLoadPromise = null;
    function ensureWebhooksPanel() {
        let mount = document.getElementById('webhookIntegrationsPanel');
        if (!mount && workspace) {
            mount = document.createElement('section');
            mount.id = 'webhookIntegrationsPanel';
            const historyCard = workspace.querySelector('.workflow-history-card');
            if (historyCard?.parentNode) historyCard.after(mount);
            else workspace.querySelector('.workspace-container')?.appendChild(mount);
        }
        if (!mount) return;
        if (window.JEVEXA_WEBHOOKS?.init) { window.JEVEXA_WEBHOOKS.init(mount); return; }
        if (!mount.dataset.whLoading) {
            mount.dataset.whLoading = '1';
            mount.innerHTML = '<p class="pane-sub" role="status">Loading integrations…</p>';
        }
        if (!webhooksLoadPromise) {
            const loadScript = src => new Promise((resolve, reject) => {
                const script = document.createElement('script');
                script.src = src; script.defer = true;
                script.onload = () => resolve();
                script.onerror = () => { script.remove(); reject(new Error(src)); };
                document.head.appendChild(script);
            });
            webhooksLoadPromise = loadScript('/assets/js/webhooks.min.js?v=r180-20270102')
                .catch(() => loadScript('/webhooks.js?v=r180-20270102'))
                .catch(() => {
                    webhooksLoadPromise = null;
                    delete mount.dataset.whLoading;
                    mount.innerHTML = '<p class="pane-sub" role="status">Integrations panel could not load. Refresh the page to try again.</p>';
                });
        }
        webhooksLoadPromise.then(() => {
            delete mount.dataset.whLoading;
            window.JEVEXA_WEBHOOKS?.init?.(mount);
        });
    }

    /* ------------------------------------------------ init / reset */
    function restoreWorkflow() {
        ensureInjectedUi();
        const saved = loadCachedState();
        if (saved && saved.currentWorkflow) {
            state.templateKey = saved.templateKey || 'custom';
            state.currentId = saved.currentId || null;
            state.currentWorkflow = saved.currentWorkflow;
            state.steps = (saved.steps || []).map(normalizeStep);
            if (templateSelect && TEMPLATES[state.templateKey]) templateSelect.value = state.templateKey;
            if (workflowTitleEl) workflowTitleEl.textContent = state.currentWorkflow.name || 'Custom Workflow';
            if (ui.nameInput) ui.nameInput.value = state.currentWorkflow.name || '';
            renderSteps(); syncTriggerUi();
            setStatus(`Restored "${state.currentWorkflow.name || 'workflow'}" (${state.steps.length} steps) from this browser.`);
        } else {
            loadTemplate('workspace_triage', false);
        }
        renderHistory();
    }
    function clearScopedKeysFor(owner) {
        const prefixes = [RUNS_KEY, STATE_KEY, LIBRARY_KEY, SCHEDULE_KEY];
        try {
            prefixes.forEach(k => localStorage.removeItem(`${k}:${owner}`));
            // Also sweep any legacy unscoped keys.
            prefixes.forEach(k => localStorage.removeItem(k));
        } catch (_) {}
    }
    function resetOnLogout() {
        // Clear the previous owner's scoped data so nothing leaks to the
        // next user of a shared device, then present a fresh guest state.
        clearScopedKeysFor(workspaceOwner);
        workspaceOwner = 'guest';
        state.isRunning = false;
        state.runs = [];
        state.library = [];
        state.schedules = [];
        state.currentId = null;
        state.libraryMode = 'guest';
        state.scheduleMode = 'guest';
        const note = noteEl();
        if (note) note.value = '';
        if (ui.searchInput) ui.searchInput.value = '';
        if (ui.archiveOptIn) ui.archiveOptIn.checked = false;
        closeWorkflowDialog();
        closeExecModal();
        window.JEVEXA_CLEAR_USED_CREDITS_FOOTER?.(document.querySelector('#workflowExecModal .workflow-exec-body'), 'workflowExecCreditReceipt');
        window.JEVEXA_CLEAR_USED_CREDITS_FOOTER?.(document.querySelector('#workflowsWorkspace .workflows-builder-card'), 'workflowCreditReceipt');
        loadTemplate('workspace_triage', false);
        renderHistory(); renderLibrary();
        window.JEVEXA_WEBHOOKS?.resetOnLogout?.();
    }
    window.jevexaWorkflowReset = resetOnLogout;

    let initialized = false;
    function init() {
        ensureInjectedUi();
        if (initialized) { ensureWebhooksPanel(); return; }
        initialized = true;
        bindSafe(backBtn, 'click', () => window.JEVEXA_STUDIO?.closeWorkspaces?.());
        bindSafe(closeBtn, 'click', () => window.JEVEXA_STUDIO?.closeWorkspaces?.());
        bindSafe(templateSelect, 'change', () => { if (templateSelect) loadTemplate(templateSelect.value); });
        bindSafe(addStepBtn, 'click', openStepPicker);
        bindSafe(runWorkflowBtn, 'click', runWorkflow);
        const exportBtn = document.getElementById('workflowExportBtn');
        const exportHistoryBtn = document.getElementById('workflowExportHistoryBtn');
        if (exportBtn) bindSafe(exportBtn, 'click', exportWorkflowJson);
        if (exportHistoryBtn) bindSafe(exportHistoryBtn, 'click', exportRunsCsv);
        window.closeWorkflowExecModal = closeExecModal;
        if (execModalClose) bindSafe(execModalClose, 'click', closeExecModal);
        if (execModal) {
            bindSafe(execModal, 'click', e => { if (e.target === execModal) closeExecModal(); });
            document.addEventListener('keydown', onExecKeydown, true);
        }
        restoreWorkflow();
        loadLibrary();
        ensureWebhooksPanel();
    }

    window.JEVEXA_WORKFLOWS = {
        init, loadTemplate, runWorkflow,
        addStep: openStepPicker, addStepOfType,
        renderSteps, renderHistory,
        exportWorkflowJson, exportRunsCsv,
        saveWorkflow, duplicateWorkflow, loadLibrary,
        resetOnLogout, closeExecModal,
        STEP_TYPES, TEMPLATES,
        _test: { nextCronRun, clientEstimate, normalizeStep, friendlyMessage }
    };

    window.addEventListener('jevexa:auth-changed', event => {
        const next = event.detail?.user?.id || 'guest';
        if (next === workspaceOwner) return;
        if (next === 'guest') { resetOnLogout(); return; }
        workspaceOwner = next;
        state.runs = loadCachedRuns().filter(run => run.id !== 'run_init_1');
        const note = noteEl();
        if (note) note.value = '';
        restoreWorkflow();
        loadLibrary();
        ensureWebhooksPanel();
    });

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
