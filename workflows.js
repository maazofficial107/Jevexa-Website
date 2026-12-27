/**
 * JEVEXA AI Studio - Workflow Automation Workspace Controller
 * Handles multi-step workflow builder (Workspace Note -> AI Summary -> Content Draft -> Social Draft -> Analytics),
 * step-by-step visual execution progress, run history logs, workflow templates,
 * and mounting the Integrations/Webhooks panel (webhooks.js, lazy-loaded).
 * Honest state: the builder/simulator is internal; external webhooks live in
 * the Integrations panel below and stay "being prepared" until the backend
 * flag is enabled — no step here claims an external call happened.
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

    const STEP_ACTION_LABELS = {
        summarize_record: 'AI Summary / Analyze',
        draft_content: 'Draft Content / Summary',
        social_draft: 'Draft Social Post',
        analytics_log: 'Log Analytics / KPIs',
        webhook: 'Webhook / Alert',
        custom: 'Custom Action'
    };

    const TEMPLATES = {
        workspace_triage: {
            name: "Client Note & Brief Summary",
            trigger: { type: "workspace_note", name: "When New Workspace Note is Logged" },
            steps: [
                { id: "step_1", type: "summarize_record", name: "AI Note Summary & Context", desc: "Evaluates project scope and summarizes key client requirements." },
                { id: "step_2", type: "draft_content", name: "Draft Meeting Agenda", desc: "Prepares a structured meeting brief and action checklist for the team." }
            ]
        },
        content_repurposing: {
            name: "Multi-Channel Content Repurposing",
            trigger: { type: "blog_published", name: "When Core Article or Long-Form Post is Ready" },
            steps: [
                { id: "step_1", type: "social_draft", name: "Draft High-Impact LinkedIn Post", desc: "Extracts 3 core lessons with professional formatting." },
                { id: "step_2", type: "social_draft", name: "Draft Twitter / X Thread Hook", desc: "Formats punchy hook under 280 characters with hashtags." },
                { id: "step_3", type: "draft_content", name: "Draft Concise Blog Summary", desc: "Composes a structured digest sharing the main takeaway." }
            ]
        },
        expense_audit: {
            name: "Smart Expense & Receipt Processing",
            trigger: { type: "document_upload", name: "When Vendor Receipt or Invoice is Uploaded" },
            steps: [
                { id: "step_1", type: "summarize_record", name: "Extract Document OCR & Line Items", desc: "Extracts vendor, invoice number, line items, and totals." },
                { id: "step_2", type: "analytics_log", name: "Reconcile Against Monthly Budget", desc: "Matches against expense budget and flags anomalies." }
            ]
        }
    };

    const WORKFLOW_RUNS_STORAGE_KEY = 'jevexa_workflow_runs_cache';
    const WORKFLOW_STATE_STORAGE_KEY = 'jevexa_workflow_state_cache';

    function loadCachedWorkflowRuns() {
        try {
            const raw = localStorage.getItem(scopedKey(WORKFLOW_RUNS_STORAGE_KEY));
            if (raw) {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed) && parsed.length > 0) return parsed;
            }
        } catch (_) {}
        return null;
    }

    function saveCachedWorkflowRuns() {
        try {
            localStorage.setItem(scopedKey(WORKFLOW_RUNS_STORAGE_KEY), JSON.stringify(state.runs));
        } catch (_) {}
    }

    function loadCachedWorkflowState() {
        try {
            const raw = localStorage.getItem(scopedKey(WORKFLOW_STATE_STORAGE_KEY));
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed && Array.isArray(parsed.steps) && parsed.steps.length > 0) {
                    return parsed;
                }
            }
        } catch (_) {}
        return null;
    }

    function saveCachedWorkflowState() {
        try {
            localStorage.setItem(scopedKey(WORKFLOW_STATE_STORAGE_KEY), JSON.stringify({
                templateKey: state.templateKey,
                currentWorkflow: state.currentWorkflow,
                steps: state.steps
            }));
        } catch (_) {}
    }

    // Plan caps mirror worker TIER_PLAN_LIMITS (server enforces; client only
    // avoids building a workflow the server would reject).
    const WORKFLOW_PLAN_CAPS = Object.freeze({
        free: { maxSteps: 3, monthlyRuns: 20 },
        lite: { maxSteps: 5, monthlyRuns: 100 },
        starter: { maxSteps: 5, monthlyRuns: 100 },
        pro: { maxSteps: 10, monthlyRuns: 1000 },
        max: { maxSteps: 20, monthlyRuns: 10000 },
        business: { maxSteps: 20, monthlyRuns: 10000 },
        ultra: { maxSteps: 50, monthlyRuns: 50000 }
    });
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
        currentWorkflow: null,
        steps: [],
        runs: (loadCachedWorkflowRuns() || []).filter(run => run.id !== 'run_init_1'),
        isRunning: false,
        maxSteps: initialCaps.maxSteps,
        monthlyRuns: initialCaps.monthlyRuns,
        userTier: initialCaps.tier,
        editingStepIndex: null
    };
    function refreshWorkflowCaps() {
        const caps = resolveWorkflowCaps();
        state.maxSteps = caps.maxSteps;
        state.monthlyRuns = caps.monthlyRuns;
        state.userTier = caps.tier;
        return caps;
    }
    window.addEventListener('storage', event => {
        if (event.key === 'jevexa_persisted_plan') refreshWorkflowCaps();
    });

    // DOM Elements
    const workspace = document.getElementById('workflowsWorkspace');
    const backBtn = document.getElementById('workflowsBackToStudio');
    const closeBtn = document.getElementById('workflowsWorkspaceClose');

    const templateSelect = document.getElementById('workflowsTemplateSelect');
    const workflowTitleEl = document.getElementById('workflowBuilderTitle');
    const stepListEl = document.getElementById('workflowStepList');
    const addStepBtn = document.getElementById('workflowAddStepBtn');
    const runWorkflowBtn = document.getElementById('workflowRunBtn');
    const statusEl = document.getElementById('workflowStatus');

    // Execution Modal
    const execModal = document.getElementById('workflowExecModal');
    const execModalClose = document.getElementById('workflowExecClose');
    const execProgressFill = document.getElementById('workflowExecProgressFill');
    const execProgressText = document.getElementById('workflowExecProgressText');
    const execLogsEl = document.getElementById('workflowExecLogs');

    // History Table
    const historyTableBody = document.getElementById('workflowHistoryTableBody');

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

    function commitPendingStepEdit() {
        if (state.editingStepIndex === null || !stepListEl) return false;
        const idx = state.editingStepIndex;
        const editingCard = stepListEl.querySelector('.workflow-step-card.is-editing-step');
        if (editingCard && state.steps[idx]) {
            const nameInput = editingCard.querySelector('.edit-step-name');
            const descInput = editingCard.querySelector('.edit-step-desc');
            const actionSelect = editingCard.querySelector('.edit-step-action');
            if (nameInput && nameInput.value.trim()) state.steps[idx].name = nameInput.value.trim();
            if (descInput && descInput.value !== undefined) state.steps[idx].desc = descInput.value.trim();
            if (actionSelect && STEP_ACTION_LABELS[actionSelect.value]) state.steps[idx].type = actionSelect.value;
            saveCachedWorkflowState();
        }
        state.editingStepIndex = null;
        return true;
    }

    function loadTemplate(key, persist = true) {
        const resolvedKey = TEMPLATES[key] ? key : 'workspace_triage';
        const tmpl = TEMPLATES[resolvedKey];
        state.templateKey = resolvedKey;
        state.currentWorkflow = { name: tmpl.name, trigger: tmpl.trigger ? { ...tmpl.trigger } : { type: 'manual' } };
        state.steps = tmpl.steps ? JSON.parse(JSON.stringify(tmpl.steps)) : [];
        state.editingStepIndex = null;
        if (templateSelect && templateSelect.value !== resolvedKey) templateSelect.value = resolvedKey;
        if (workflowTitleEl) workflowTitleEl.textContent = tmpl.name;
        window.JEVEXA_CLEAR_USED_CREDITS_FOOTER?.(document.querySelector('#workflowsWorkspace .workflows-builder-card'), 'workflowCreditReceipt');
        renderSteps();
        if (persist) saveCachedWorkflowState();
        if (statusEl) {
            statusEl.textContent = `Loaded template: ${tmpl.name} (${state.steps.length} steps). Click "Run Workflow" to execute.`;
            statusEl.className = 'workflow-status-msg info';
        }
    }

    function renderSteps() {
        if (!stepListEl) return;
        stepListEl.innerHTML = '';

        state.steps.forEach((step, index) => {
            const isEditing = state.editingStepIndex === index;
            const actionType = STEP_ACTION_LABELS[step.type] ? step.type : 'custom';
            const actionLabel = STEP_ACTION_LABELS[actionType];
            const card = document.createElement('div');
            card.className = `workflow-step-card glass${isEditing ? ' is-editing-step' : ''}`;
            card.dataset.stepId = step.id || `step_${index + 1}`;
            card.style.position = 'relative';

            if (isEditing) {
                const actionOptionsHtml = Object.entries(STEP_ACTION_LABELS).map(([val, label]) =>
                    `<option value="${val}"${actionType === val ? ' selected' : ''}>${escapeHtml(label)}</option>`
                ).join('');
                card.innerHTML = `
                    <div class="workflow-step-badge">Step ${index + 1} (Editing)</div>
                    <div class="workflow-step-edit-form" style="width:100%; display:flex; flex-direction:column; gap:8px; margin:10px 0;">
                        <div style="display:grid; grid-template-columns:minmax(0,1.4fr) minmax(160px,1fr); gap:8px;">
                            <div>
                                <label style="font-size:11.5px; color:#94a3b8; display:block; margin-bottom:4px;">Step Title</label>
                                <input type="text" class="crm-input edit-step-name" value="${escapeHtml(step.name)}" style="width:100%; font-size:12.5px;">
                            </div>
                            <div>
                                <label style="font-size:11.5px; color:#94a3b8; display:block; margin-bottom:4px;">Action Type</label>
                                <select class="crm-select edit-step-action" style="width:100%; font-size:12.5px;">${actionOptionsHtml}</select>
                            </div>
                        </div>
                        <div>
                            <label style="font-size:11.5px; color:#94a3b8; display:block; margin-bottom:4px;">Step Description</label>
                            <input type="text" class="crm-input edit-step-desc" value="${escapeHtml(step.desc || '')}" style="width:100%; font-size:12px;">
                        </div>
                        <div style="display:flex; gap:8px; margin-top:4px;">
                            <button type="button" class="btn btn-xs btn-primary save-step-btn" data-step-index="${index}">Save Changes</button>
                            <button type="button" class="btn btn-xs btn-outline cancel-step-btn" data-step-index="${index}">Cancel</button>
                        </div>
                    </div>
                `;
            } else {
                card.innerHTML = `
                    <div class="workflow-step-badge">Step ${index + 1}</div>
                    <div class="workflow-step-info" style="flex:1;">
                        <strong style="color:#f1f5f9; display:block; font-size:13px;">${escapeHtml(step.name)}</strong>
                        <p style="color:#cbd5e1; font-size:12px; margin:4px 0 0;">${escapeHtml(step.desc || 'Automated action step')}</p>
                        <span class="workflow-step-action-tag" style="display:inline-block; margin-top:6px; font-size:10.5px; font-weight:700; color:#a5b4fc; background:rgba(99,102,241,0.14); border:1px solid rgba(99,102,241,0.3); border-radius:999px; padding:2px 8px;">${escapeHtml(actionLabel)}</span>
                    </div>
                    <div class="workflow-step-actions" style="display:flex; gap:6px;">
                        <button type="button" class="btn btn-xs btn-outline workflow-move-up-btn" data-step-index="${index}" title="Move Up" aria-label="Move Step ${index + 1} Up" ${index === 0 ? 'disabled' : ''}>
                            <i class="fas fa-arrow-up"></i>
                        </button>
                        <button type="button" class="btn btn-xs btn-outline workflow-move-down-btn" data-step-index="${index}" title="Move Down" aria-label="Move Step ${index + 1} Down" ${index === state.steps.length - 1 ? 'disabled' : ''}>
                            <i class="fas fa-arrow-down"></i>
                        </button>
                        <button type="button" class="btn btn-xs btn-outline workflow-configure-btn" data-step-index="${index}" title="Configure Step" aria-label="Configure Step ${index + 1}">
                            <i class="fas fa-sliders"></i>
                        </button>
                        <button type="button" class="btn btn-xs btn-outline workflow-del-step-btn" data-step-index="${index}" title="Remove Step" aria-label="Remove Step ${index + 1}">
                            <i class="fas fa-trash"></i>
                        </button>
                    </div>
                `;
            }

            stepListEl.appendChild(card);
        });

        // Step reordering event listeners
        stepListEl.querySelectorAll('.workflow-move-up-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                commitPendingStepEdit();
                const idx = Number(e.currentTarget.dataset.stepIndex);
                if (idx > 0) {
                    const temp = state.steps[idx];
                    state.steps[idx] = state.steps[idx - 1];
                    state.steps[idx - 1] = temp;
                    saveCachedWorkflowState();
                    renderSteps();
                    if (statusEl) {
                        statusEl.textContent = `Moved "${temp.name}" to Step ${idx}. (${state.steps.length} active steps)`;
                        statusEl.className = 'workflow-status-msg info';
                    }
                    window.showToast?.(`Moved Step ${idx + 1} up.`);
                }
            });
        });

        stepListEl.querySelectorAll('.workflow-move-down-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                commitPendingStepEdit();
                const idx = Number(e.currentTarget.dataset.stepIndex);
                if (idx < state.steps.length - 1) {
                    const temp = state.steps[idx];
                    state.steps[idx] = state.steps[idx + 1];
                    state.steps[idx + 1] = temp;
                    saveCachedWorkflowState();
                    renderSteps();
                    if (statusEl) {
                        statusEl.textContent = `Moved "${temp.name}" to Step ${idx + 2}. (${state.steps.length} active steps)`;
                        statusEl.className = 'workflow-status-msg info';
                    }
                    window.showToast?.(`Moved Step ${idx + 1} down.`);
                }
            });
        });

        // Step configure event listeners (clean inline editor)
        stepListEl.querySelectorAll('.workflow-configure-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                commitPendingStepEdit();
                const idx = Number(e.currentTarget.dataset.stepIndex);
                state.editingStepIndex = idx;
                renderSteps();
                stepListEl.querySelector('.edit-step-name')?.focus();
            });
        });

        stepListEl.querySelectorAll('.save-step-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                const idx = Number(e.currentTarget.dataset.stepIndex);
                const card = e.currentTarget.closest('.workflow-step-card');
                const nameInput = card?.querySelector('.edit-step-name');
                const descInput = card?.querySelector('.edit-step-desc');
                const actionSelect = card?.querySelector('.edit-step-action');
                if (state.steps[idx]) {
                    if (nameInput?.value.trim()) state.steps[idx].name = nameInput.value.trim();
                    if (descInput?.value !== undefined) state.steps[idx].desc = descInput.value.trim();
                    if (actionSelect && STEP_ACTION_LABELS[actionSelect.value]) state.steps[idx].type = actionSelect.value;
                }
                state.editingStepIndex = null;
                saveCachedWorkflowState();
                renderSteps();
                if (statusEl) {
                    statusEl.textContent = `Updated Step ${idx + 1}: "${state.steps[idx]?.name || ''}".`;
                    statusEl.className = 'workflow-status-msg success';
                }
                window.showToast?.(`Step ${idx + 1} configuration updated!`);
            });
        });

        stepListEl.querySelectorAll('.cancel-step-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                state.editingStepIndex = null;
                renderSteps();
            });
        });

        stepListEl.querySelectorAll('.edit-step-name, .edit-step-desc').forEach(inp => {
            inp.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    inp.closest('.workflow-step-card')?.querySelector('.save-step-btn')?.click();
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    state.editingStepIndex = null;
                    renderSteps();
                }
            });
        });

        // Step remove event listeners
        stepListEl.querySelectorAll('.workflow-del-step-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                commitPendingStepEdit();
                const idx = Number(e.currentTarget.dataset.stepIndex);
                if (state.steps.length <= 1) {
                    window.showToast?.('A workflow must have at least one step.');
                    return;
                }
                const removed = state.steps.splice(idx, 1)[0];
                saveCachedWorkflowState();
                renderSteps();
                if (statusEl) {
                    statusEl.textContent = `Removed "${removed?.name || 'step'}". ${state.steps.length} active steps remaining.`;
                    statusEl.className = 'workflow-status-msg info';
                }
                window.showToast?.('Step removed from workflow.');
            });
        });
    }

    function addCustomStep() {
        commitPendingStepEdit();
        refreshWorkflowCaps();
        if (state.steps.length >= state.maxSteps) {
            window.showToast?.(`Workflow step limit (${state.maxSteps} steps on your plan) reached. Upgrade plan to build longer workflows.`);
            return;
        }

        const newIndex = state.steps.length + 1;
        const catalog = [
            { type: "analytics_log", name: "Record Workspace Metrics & Log KPIs", desc: "Records workspace milestone event into Business Analytics dashboard." },
            { type: "summarize_record", name: "AI Context Enrichment & Tagging", desc: "Enriches payload with historical workspace context, priority tags, and summary." },
            { type: "webhook", name: "Save Internal Run Digest", desc: "Formats a structured JSON summary inside JEVEXA run history. External delivery is managed in the Integrations panel below (webhooks being prepared — not enabled yet)." },
            { type: "draft_content", name: "AI Content Summary & Formatting", desc: "Generates a clean summary or internal brief from workflow context." }
        ];

        const choice = catalog[(newIndex - 1) % catalog.length];
        state.steps.push({
            id: `step_${newIndex}_${Date.now()}`,
            type: choice.type,
            name: choice.name,
            desc: choice.desc
        });
        state.editingStepIndex = null;
        saveCachedWorkflowState();
        renderSteps();
        const addedCard = stepListEl?.lastElementChild;
        if (addedCard && typeof addedCard.scrollIntoView === 'function') {
            try { addedCard.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (_) {}
        }
        window.showToast?.(`Added Step ${newIndex}: "${choice.name}"!`);
        if (statusEl) {
            statusEl.textContent = `Workflow updated: ${state.steps.length} active steps. Ready to execute.`;
            statusEl.className = 'workflow-status-msg info';
        }
    }

    async function runWorkflow() {
        if (state.isRunning) return;
        refreshWorkflowCaps();
        if (state.steps.length > state.maxSteps) {
            window.showToast?.(`This workflow has ${state.steps.length} steps, above your plan limit of ${state.maxSteps}. Remove steps or upgrade.`);
            return;
        }
        if (commitPendingStepEdit()) renderSteps();
        if (!state.steps.length) {
            window.showToast?.('Add at least one step before running the workflow.');
            return;
        }

        state.isRunning = true;
        if (runWorkflowBtn) {
            runWorkflowBtn.disabled = true;
            runWorkflowBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Running Workflow...';
        }

        if (execModal) {
            execModal.hidden = false;
            execModal.removeAttribute('hidden');
            execModal.classList.add('open');
        }
        if (execProgressFill) execProgressFill.style.width = '10%';
        if (execProgressText) execProgressText.textContent = `Initializing workflow with ${state.steps.length} steps...`;
        if (execLogsEl) execLogsEl.innerHTML = '<div class="exec-log-line info" style="color:#38bdf8; padding:4px 0;">⚡ Workflow runner initialized. Validating steps...</div>';

        const runOwner = workspaceOwner;
        const requestId = generateUuid();
        const payload = {
            requestId,
            name: state.currentWorkflow?.name || "Automated Workflow",
            trigger: state.currentWorkflow?.trigger || { type: "manual" },
            steps: state.steps,
            inputData: {
                topic: document.getElementById('workflowInputNote')?.value.trim() || state.currentWorkflow?.name || "Workspace note"
            }
        };

        const session = await getSession();

        // Animated step execution simulator function
        const executeSimulatedSteps = async () => {
            const startedAt = performance.now();
            for (let i = 0; i < state.steps.length; i++) {
                if (workspaceOwner !== runOwner) return;
                const s = state.steps[i];
                const pct = Math.round(((i + 1) / state.steps.length) * 100);
                if (execProgressFill) execProgressFill.style.width = `${pct}%`;
                if (execProgressText) execProgressText.textContent = `Previewing step ${i + 1} of ${state.steps.length}: ${s.name}...`;

                await new Promise(r => setTimeout(r, 220));

                if (execLogsEl) {
                    const line = document.createElement('div');
                    line.className = 'exec-log-line success';
                    line.style.cssText = 'color:#4ade80; padding:3px 0; font-size:12px; display:flex; justify-content:space-between;';
                    line.innerHTML = `<span>✔ [Step ${i + 1}] ${escapeHtml(s.name)}</span> <span style="color:#94a3b8;">Preview</span>`;
                    execLogsEl.appendChild(line);
                }
            }

            if (execProgressText) {
                execProgressText.textContent = `Local preview complete. Reviewed ${state.steps.length} steps.`;
            }

            if (workspaceOwner !== runOwner) return;
            const historyEntry = {
                id: requestId,
                name: state.currentWorkflow?.name || "Workflow",
                stepsCount: state.steps.length,
                durationMs: Math.round(performance.now() - startedAt),
                status: "Preview",
                timestamp: new Date().toISOString()
            };
            state.runs.unshift(historyEntry);
            renderHistory();
            window.showToast?.('Local preview complete.');
        };

        if (!session) {
            // Local simulation for guest / demo
            await executeSimulatedSteps();
            window.JEVEXA_RENDER_USED_CREDITS_FOOTER?.(
                document.querySelector('#workflowExecModal .workflow-exec-body'),
                0,
                { id: 'workflowExecCreditReceipt', allowZero: true, note: 'Local fallback engine' }
            );
            window.JEVEXA_RENDER_USED_CREDITS_FOOTER?.(
                document.querySelector('#workflowsWorkspace .workflows-builder-card'),
                0,
                { id: 'workflowCreditReceipt', allowZero: true, note: 'Local fallback engine' }
            );
            state.isRunning = false;
            if (runWorkflowBtn) {
                runWorkflowBtn.disabled = false;
                runWorkflowBtn.innerHTML = '<i class="fas fa-play"></i> Run Workflow';
            }
            return;
        }

        if (window.JEVEXA_CONNECTIVITY?.isOnline() === false || (typeof navigator !== 'undefined' && !navigator.onLine)) {
            await executeSimulatedSteps();
            window.JEVEXA_RENDER_USED_CREDITS_FOOTER?.(
                document.querySelector('#workflowExecModal .workflow-exec-body'),
                0,
                { id: 'workflowExecCreditReceipt', allowZero: true, note: 'Offline local engine (no charge)' }
            );
            window.JEVEXA_RENDER_USED_CREDITS_FOOTER?.(
                document.querySelector('#workflowsWorkspace .workflows-builder-card'),
                0,
                { id: 'workflowCreditReceipt', allowZero: true, note: 'Offline local engine (no charge)' }
            );
            if (statusEl) {
                statusEl.textContent = 'You are currently offline — previewed locally (0 credits charged). Reconnect for Cloud Runner.';
                statusEl.className = 'workflow-status-msg info';
            }
            window.showToast?.('⚠️ You are currently offline. Reconnect to use Cloud Workflow Runner.');
            state.isRunning = false;
            if (runWorkflowBtn) {
                runWorkflowBtn.disabled = false;
                runWorkflowBtn.innerHTML = '<i class="fas fa-play"></i> Run Workflow';
            }
            return;
        }

        const wfController = new AbortController();
        const wfTimeoutId = setTimeout(() => wfController.abort(), 35000);
        try {
            const res = await fetch('/api/workflows/run', {
                method: 'POST',
                signal: wfController.signal,
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${session.access_token}`,
                    'Idempotency-Key': requestId
                },
                body: JSON.stringify(payload)
            });

            const result = await res.json().catch(() => ({}));
            if (workspaceOwner !== runOwner) return;
            if (!res.ok) {
                if (res.status === 402) {
                    window.JEVEXA_SHOW_UPGRADE_MODAL?.('Pro', 'Workflow Automation credits');
                }
                const err = new Error(result.error || 'Workflow execution failed.');
                err.status = res.status;
                throw err;
            }

            window.JEVEXA_CONNECTIVITY?.reportSuccess?.();
            if (execProgressFill) execProgressFill.style.width = '100%';
            const usage = window.JEVEXA_EXTRACT_CREDIT_USAGE?.(result);
            const wfCharged = usage?.used ?? (Number.isFinite(result.charged_credits) ? result.charged_credits : (Number.isFinite(result.credits_used) ? result.credits_used : null));
            const wfRemaining = usage?.remaining ?? result.remaining_credits;
            const engineLabel = window.JEVEXA_SANITIZE_ENGINE_NAME?.(usage?.tier || result.tier || 'Jevexa Core') || 'Jevexa Core';
            const chargedNote = wfCharged !== null && wfRemaining !== undefined
                ? ` (${engineLabel}   Used credit: ${wfCharged}   Remaining credit: ${wfRemaining})`
                : (wfCharged ? ` (${engineLabel}   Used credit: ${wfCharged})` : '');
            if (execProgressText) execProgressText.textContent = `Workflow ${result.status === "partial" ? "finished with skipped steps" : "completed"} in ${result.durationMs ?? 0}ms.${chargedNote}`;

            if (typeof wfRemaining === 'number') {
                window.JEVEXA_UPDATE_CREDIT_BALANCE?.(wfRemaining);
            }
            window.JEVEXA_CREDITS?.fetchBalance?.();
            window.JEVEXA_SYNC_WORKSPACE_CREDITS?.();

            if (execLogsEl && Array.isArray(result.stepsExecuted)) {
                result.stepsExecuted.forEach((step, i) => {
                    const line = document.createElement('div');
                    line.className = 'exec-log-line success';
                    line.style.cssText = 'color:#4ade80; padding:3px 0; font-size:12px; display:flex; flex-wrap:wrap; justify-content:space-between; gap:2px 8px;';
                    line.innerHTML = `<span>${step.status === 'skipped' ? 'Skipped' : '✔'} [Step ${i+1}] ${escapeHtml(step.name)}</span> <span style="color:#94a3b8;">${step.durationMs}ms</span>`;
                    if (step.output) {
                        const output = document.createElement('p');
                        output.className = 'workflow-step-output';
                        output.style.flexBasis = '100%';
                        output.textContent = step.output.text || step.output.result || JSON.stringify(step.output);
                        line.appendChild(output);
                    }
                    execLogsEl.appendChild(line);
                });
            }

            window.JEVEXA_RENDER_USED_CREDITS_FOOTER?.(
                document.querySelector('#workflowExecModal .workflow-exec-body'),
                wfCharged,
                { id: 'workflowExecCreditReceipt', remaining: wfRemaining, tier: usage?.tier || result.tier }
            );
            window.JEVEXA_RENDER_USED_CREDITS_FOOTER?.(
                document.querySelector('#workflowsWorkspace .workflows-builder-card'),
                wfCharged,
                { id: 'workflowCreditReceipt', remaining: wfRemaining, tier: usage?.tier || result.tier }
            );

            // Record to history
            if (workspaceOwner !== runOwner) return;
            const historyEntry = {
                id: requestId,
                name: state.currentWorkflow?.name || "Workflow",
                stepsCount: state.steps.length,
                durationMs: result.durationMs ?? 0,
                status: result.status === "partial" ? "Partial" : "Success",
                timestamp: new Date().toISOString()
            };
            state.runs.unshift(historyEntry);
            renderHistory();

            window.showToast?.(result.status === 'partial' ? 'Some workflow steps were skipped.' : 'Workflow completed.');
        } catch (err) {
            window.JEVEXA_CLEAR_USED_CREDITS_FOOTER?.(document.querySelector('#workflowExecModal .workflow-exec-body'), 'workflowExecCreditReceipt');
            window.JEVEXA_CLEAR_USED_CREDITS_FOOTER?.(document.querySelector('#workflowsWorkspace .workflows-builder-card'), 'workflowCreditReceipt');
            const reason = err.status ? err.message : 'Connection interrupted. Check your credit history before trying again.';
            if (execProgressFill) execProgressFill.style.width = '0%';
            if (execProgressText) execProgressText.textContent = reason;
            if (statusEl) {
                statusEl.textContent = reason;
                statusEl.className = 'workflow-status-msg error';
            }
        } finally {
            clearTimeout(wfTimeoutId);
            state.isRunning = false;
            if (runWorkflowBtn) {
                runWorkflowBtn.disabled = false;
                runWorkflowBtn.innerHTML = '<i class="fas fa-play"></i> Run Workflow';
            }
        }
    }

    function renderHistory() {
        if (!historyTableBody) return;
        historyTableBody.innerHTML = '';

        if (!state.runs.length) {
            historyTableBody.innerHTML = '<tr><td colspan="5" class="table-empty" style="text-align:center; padding:16px; color:#64748b;">No workflow executions yet. Click "Run Workflow" to execute.</td></tr>';
            return;
        }

        state.runs.forEach(run => {
            const tr = document.createElement('tr');
            tr.innerHTML = `
                <td><strong style="color:#f1f5f9; font-size:12.5px;">${escapeHtml(run.name)}</strong></td>
                <td><span style="font-size:12px; color:#cbd5e1;">${Number(run.stepsCount) || 0} steps</span></td>
                <td><span style="font-size:12px; color:#38bdf8;">${Number(run.durationMs) || 0}ms</span></td>
                <td><span class="workflow-status-badge status-ok" style="padding:2px 6px; border-radius:4px; font-size:11px; background:rgba(34,197,94,0.15); color:#4ade80; border:1px solid rgba(34,197,94,0.3);">${escapeHtml(run.status)}</span></td>
                <td><span class="history-time" style="font-size:12px; color:#94a3b8;">${new Date(run.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span></td>
            `;
            historyTableBody.appendChild(tr);
        });
        saveCachedWorkflowRuns();
    }

    function escapeHtml(str) {
        if (!str) return '';
        return String(str).replace(/[&<>"']/g, s => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[s]);
    }

    function exportWorkflowJson() {
        if (commitPendingStepEdit()) renderSteps();
        const wf = {
            name: state.currentWorkflow?.name || "Custom Workflow",
            template: state.templateKey || (templateSelect ? templateSelect.value : 'custom'),
            trigger: state.currentWorkflow?.trigger || { type: 'manual' },
            exportedAt: new Date().toISOString(),
            steps: state.steps
        };
        const jsonContent = JSON.stringify(wf, null, 2);
        const blob = new Blob([jsonContent], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `Jevexa_Workflow_${(state.currentWorkflow?.name || 'Routine').replace(/\s+/g, '_')}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        void window.JEVEXA_ARCHIVE_EXPORT?.(a.download, jsonContent, 'application/json', 'workflow_automation');
        window.showToast?.('Workflow exported as JSON file!');
    }

    function exportRunsCsv() {
        if (!state.runs.length) {
            window.showToast?.('No execution runs to export.');
            return;
        }
        const headers = ['Workflow Name', 'Steps Count', 'Duration (ms)', 'Status', 'Timestamp'];
        const csvCell = (val) => { const t = String(val ?? ''); return '"' + (/^[=+\-@\t\r]/.test(t) ? "'" + t : t).replace(/"/g, '""') + '"'; };
        const rows = state.runs.map(r => [
            csvCell(r.name),
            Number(r.stepsCount) || 0,
            Number(r.durationMs) || 0,
            csvCell(r.status),
            csvCell(r.timestamp)
        ].join(','));
        const csv = [headers.join(','), ...rows].join('\n');
        const csvContent = '\uFEFF' + csv;
        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `Jevexa_Workflow_Runs_${new Date().toISOString().split('T')[0]}.csv`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        void window.JEVEXA_ARCHIVE_EXPORT?.(a.download, csvContent, 'text/csv', 'workflow_automation');
        window.showToast?.('Workflow run history exported to CSV!');
    }

    // Integrations / Webhooks panel (webhooks.js). Lazy-loaded like the other
    // workspace modules so the homepage payload does not grow; the raw-file
    // fallback keeps local (non-built) serving working. If both fail, the
    // panel says so honestly instead of pretending integrations exist.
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
        if (window.JEVEXA_WEBHOOKS?.init) {
            window.JEVEXA_WEBHOOKS.init(mount);
            return;
        }
        if (!mount.dataset.whLoading) {
            mount.dataset.whLoading = '1';
            mount.innerHTML = '<p class="pane-sub" role="status">Loading integrations…</p>';
        }
        if (!webhooksLoadPromise) {
            const loadScript = src => new Promise((resolve, reject) => {
                const script = document.createElement('script');
                script.src = src;
                script.defer = true;
                script.onload = () => resolve();
                script.onerror = () => { script.remove(); reject(new Error(src)); };
                document.head.appendChild(script);
            });
            webhooksLoadPromise = loadScript('/assets/js/webhooks.min.js?v=r98i-20261227')
                .catch(() => loadScript('/webhooks.js'))
                .catch(() => {
                    webhooksLoadPromise = null;
                    delete mount.dataset.whLoading;
                    mount.innerHTML = '<p class="pane-sub" role="status">Integrations panel could not load. Refresh the page to try again — webhooks are being prepared and are not enabled yet.</p>';
                });
        }
        webhooksLoadPromise.then(() => {
            delete mount.dataset.whLoading;
            window.JEVEXA_WEBHOOKS?.init?.(mount);
        });
    }

    let initialized = false;
    function init() {
        if (initialized) return;
        initialized = true;
        bindSafe(backBtn, 'click', () => window.JEVEXA_STUDIO?.closeWorkspaces?.());
        bindSafe(closeBtn, 'click', () => window.JEVEXA_STUDIO?.closeWorkspaces?.());

        bindSafe(templateSelect, 'change', () => {
            if (templateSelect) loadTemplate(templateSelect.value);
        });

        bindSafe(addStepBtn, 'click', addCustomStep);
        bindSafe(runWorkflowBtn, 'click', runWorkflow);

        const exportBtn = document.getElementById('workflowExportBtn');
        const exportHistoryBtn = document.getElementById('workflowExportHistoryBtn');
        if (exportBtn) bindSafe(exportBtn, 'click', exportWorkflowJson);
        if (exportHistoryBtn) bindSafe(exportHistoryBtn, 'click', exportRunsCsv);

        function closeExecModal() {
            if (execModal) {
                execModal.hidden = true;
                execModal.setAttribute('hidden', '');
                execModal.classList.remove('open');
            }
        }
        window.closeWorkflowExecModal = closeExecModal;

        if (execModalClose) {
            bindSafe(execModalClose, 'click', closeExecModal);
        }

        if (execModal) {
            bindSafe(execModal, 'click', (e) => {
                if (e.target === execModal) closeExecModal();
            });
            document.addEventListener('keydown', (e) => {
                if (e.key === 'Escape' && !execModal.hidden) {
                    e.stopPropagation();
                    closeExecModal();
                }
            });
        }

        restoreWorkflow();
        ensureWebhooksPanel();
    }

    function restoreWorkflow() {
        const savedState = loadCachedWorkflowState();
        if (savedState && TEMPLATES[savedState.templateKey]) {
            state.templateKey = savedState.templateKey || 'workspace_triage';
            state.currentWorkflow = savedState.currentWorkflow || TEMPLATES[state.templateKey] || TEMPLATES.workspace_triage;
            state.steps = savedState.steps;
            if (templateSelect && TEMPLATES[state.templateKey]) {
                templateSelect.value = state.templateKey;
            }
            if (workflowTitleEl) workflowTitleEl.textContent = state.currentWorkflow?.name || 'Custom Workflow';
            renderSteps();
            if (statusEl) {
                statusEl.textContent = `Restored saved workflow: ${state.currentWorkflow?.name || 'Workflow'} (${state.steps.length} steps).`;
                statusEl.className = 'workflow-status-msg info';
            }
        } else {
            loadTemplate('workspace_triage', false);
        }
        renderHistory();
    }

    window.JEVEXA_WORKFLOWS = {
        init,
        loadTemplate,
        runWorkflow,
        addStep: addCustomStep,
        renderSteps,
        renderHistory,
        exportWorkflowJson,
        exportRunsCsv,
        resetOnLogout: () => {
            state.isRunning = false;
            state.runs = [];
            try {
                localStorage.removeItem(WORKFLOW_RUNS_STORAGE_KEY);
                localStorage.removeItem(WORKFLOW_STATE_STORAGE_KEY);
            } catch (_) {}
            window.JEVEXA_WORKFLOWS.closeExecModal();
            window.JEVEXA_CLEAR_USED_CREDITS_FOOTER?.(document.querySelector('#workflowExecModal .workflow-exec-body'), 'workflowExecCreditReceipt');
            window.JEVEXA_CLEAR_USED_CREDITS_FOOTER?.(document.querySelector('#workflowsWorkspace .workflows-builder-card'), 'workflowCreditReceipt');
            if (templateSelect) templateSelect.value = 'workspace_triage';
            loadTemplate('workspace_triage', false);
            window.JEVEXA_WEBHOOKS?.resetOnLogout?.();
        },
        closeExecModal: () => {
            const execModal = document.getElementById('workflowExecModal');
            if (execModal) {
                execModal.hidden = true;
                execModal.setAttribute('hidden', '');
                execModal.classList.remove('open');
            }
        }
    };

    window.addEventListener('jevexa:auth-changed', event => {
        const next = event.detail?.user?.id || 'guest';
        if (next === workspaceOwner) return;
        workspaceOwner = next;
        state.runs = (loadCachedWorkflowRuns() || []).filter(run => run.id !== 'run_init_1');
        const note = document.getElementById('workflowInputNote');
        if (note) note.value = '';
        restoreWorkflow();
        ensureWebhooksPanel();
    });

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
