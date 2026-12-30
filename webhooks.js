/**
 * JEVEXA AI Studio - Integrations / Webhooks UI (Phase 1)
 * Mounted inside the Workflow Automation workspace by workflows.js.
 *
 * Honesty rules baked in:
 * - Flag off (503 webhooks_not_enabled) shows a "being prepared" banner and
 *   disabled previews. Nothing here claims webhooks work before they do.
 * - Credit Rule A (owner-approved): included monthly quota of successful
 *   outbound deliveries; failed never count, inbound free, no credits used.
 * - Email trigger is draft-only (never auto-send) and, until a backend
 *   preference exists, the toggle is stored on this device only.
 * - Endpoint secrets are shown once (create / rotate), never persisted
 *   client-side, and wiped from the DOM when the dialog closes or on logout.
 *
 * API contract (backend Phase 1):
 *   GET/POST   /api/webhooks/endpoints            inbound endpoints
 *   PATCH/DEL  /api/webhooks/endpoints/:id        enable/disable, delete
 *   POST       /api/webhooks/endpoints/:id/rotate new secret (shown once)
 *   GET/POST   /api/webhooks/outbound             outbound subscriptions
 *   PATCH/DEL  /api/webhooks/outbound/:id
 *   POST       /api/webhooks/outbound/:id/test    send test.ping
 *   GET        /api/webhooks/deliveries           delivery log
 *   GET        /api/webhooks/usage                Credit Rule A quota usage
 *   Inbound URL: /api/webhooks/inbound/:endpointId
 *   Signature headers: x-jevexa-signature / x-jevexa-timestamp
 */
(() => {
    'use strict';

    const API = {
        endpoints: '/api/webhooks/endpoints',
        outbound: '/api/webhooks/outbound',
        deliveries: '/api/webhooks/deliveries',
        usage: '/api/webhooks/usage'
    };
    const EVENT_TYPES = [
        { id: 'lead.created', label: 'Lead created', desc: 'A new lead is added (e.g. in Mini CRM or via an inbound form).' },
        { id: 'lead.updated', label: 'Lead updated', desc: 'An existing lead changes status or details.' },
        { id: 'form.submitted', label: 'Form submitted', desc: 'A connected form sends a submission to JEVEXA.' },
        { id: 'workflow.completed', label: 'Workflow completed', desc: 'A workflow run finishes successfully.' },
        { id: 'test.ping', label: 'Test ping', desc: 'Manual test events only. Use it to verify a connection safely.' }
    ];
    const EMAIL_DRAFT_PREF_KEY = 'jevexa_webhook_email_draft_trigger';
    // Lazy panel stylesheet (kept out of the shared bundle budget).
    if (!document.querySelector('link[data-jevexa-webhooks-css]')) {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = '/assets/webhooks.min.css?v=r128-20261230';
        link.dataset.jevexaWebhooksCss = '1';
        link.onerror = () => { link.onerror = null; link.href = '/webhooks.css'; };
        document.head.appendChild(link);
    }

    const state = {
        mount: null,
        mode: 'idle', // idle | loading | gate | flagoff | ready | error
        endpoints: [],
        outbound: [],
        deliveries: [],
        usage: null,
        errorMessage: '',
        busy: false,
        lastFocus: null,
        owner: window.JEVEXA_WORKSPACE_OWNER?.() || 'guest'
    };

    /* ------------------------------------------------ helpers */
    function escapeHtml(str) {
        if (str === null || str === undefined) return '';
        return String(str).replace(/[&<>"']/g, s => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[s]);
    }
    function eventLabel(id) {
        return EVENT_TYPES.find(e => e.id === id)?.label || id;
    }
    // Backend public shapes are camelCase (eventTypes/secretHint/inboundUrl);
    // accept snake_case too so either naming renders correctly.
    function itemEvents(item) { return Array.isArray(item?.event_types) ? item.event_types : (Array.isArray(item?.eventTypes) ? item.eventTypes : []); }
    function inboundUrl(endpoint) {
        if (endpoint?.inboundUrl) return String(endpoint.inboundUrl);
        if (endpoint?.url) return String(endpoint.url);
        return `${window.location.origin}/api/webhooks/inbound/${encodeURIComponent(endpoint?.id || '')}`;
    }
    async function getSession() {
        if (typeof window.supabaseClient === 'undefined' || !window.supabaseClient?.auth?.getSession) return null;
        try {
            const { data } = await window.supabaseClient.auth.getSession();
            return data?.session || null;
        } catch {
            return null;
        }
    }
    // Tolerate {ok, endpoints:[...]} / {ok, data:[...]} / bare arrays so a
    // small backend naming difference never blanks the panel.
    function pickList(payload, keys) {
        if (Array.isArray(payload)) return payload;
        for (const key of keys) {
            if (Array.isArray(payload?.[key])) return payload[key];
            if (Array.isArray(payload?.data?.[key])) return payload.data[key];
        }
        if (Array.isArray(payload?.data)) return payload.data;
        return [];
    }
    function pickItem(payload, keys) {
        if (!payload || typeof payload !== 'object') return {};
        for (const key of keys) {
            if (payload[key] && typeof payload[key] === 'object') return payload[key];
        }
        if (payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data)) return payload.data;
        return payload;
    }
    async function api(path, options = {}) {
        const session = await getSession();
        if (!session) {
            const err = new Error('signed_out');
            err.status = 401;
            throw err;
        }
        const res = await fetch(path, {
            method: options.method || 'GET',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${session.access_token}`
            },
            body: options.body ? JSON.stringify(options.body) : undefined
        });
        const payload = await res.json().catch(() => ({}));
        if (!res.ok) {
            const errorMessage = (typeof payload.error === 'string' ? payload.error : payload.error?.message) || payload.message || `Request failed (${res.status})`;
            const err = new Error(errorMessage);
            err.status = res.status;
            err.code = (typeof payload.error === 'string' ? payload.error : payload.error?.code) || payload.code || '';
            throw err;
        }
        return payload;
    }
    async function copyText(text, successMsg) {
        try {
            await navigator.clipboard.writeText(text);
            window.showToast?.(successMsg);
            announce(successMsg);
            return true;
        } catch {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.setAttribute('readonly', '');
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            let ok = false;
            try { ok = document.execCommand('copy'); } catch { ok = false; }
            ta.remove();
            window.showToast?.(ok ? successMsg : 'Copy failed — select the text and copy it manually.');
            return ok;
        }
    }
    function announce(msg) {
        const live = state.mount?.querySelector('[data-wh-live]');
        if (live) live.textContent = msg;
    }
    function formatTime(value) {
        if (!value) return '—';
        const d = new Date(value);
        if (Number.isNaN(d.getTime())) return String(value);
        return d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    }
    function emailDraftPref() {
        try { return localStorage.getItem(`${EMAIL_DRAFT_PREF_KEY}:${state.owner}`) === 'on'; } catch { return false; }
    }
    function setEmailDraftPref(on) {
        try { localStorage.setItem(`${EMAIL_DRAFT_PREF_KEY}:${state.owner}`, on ? 'on' : 'off'); } catch { /* private mode */ }
    }

    /* ------------------------------------------------ shared fragments */
    function creditNoteHtml() {
        const u = state.usage;
        const usageText = u
            ? ` This month: ${Number(u.used || 0).toLocaleString()} of ${Number(u.quota || 0).toLocaleString()} successful deliveries used (${escapeHtml(u.plan || 'free')} plan), resets ${escapeHtml(String(u.resetsAt || '').slice(0, 10))}.`
            : ' Included monthly quota by plan: Free 100 · Lite 1,000 · Pro 5,000 · Max 20,000 · Ultra 100,000 successful deliveries.';
        return `<p class="jv-wh-note"><i class="fas fa-coins" aria-hidden="true"></i>
            Webhooks are included in your plan — no credits are used. Only successful outbound deliveries (including test pings) count toward the monthly quota; failed deliveries and inbound events are free. If the quota is reached, deliveries pause until next month.${usageText}</p>`;
    }
    function crmExplainHtml() {
        return `<div class="jv-wh-explain">
            <h4><i class="fas fa-address-book" aria-hidden="true"></i> Mini CRM lead capture</h4>
            <p>When webhooks are enabled, a form on your website can POST a new lead to your inbound
            endpoint URL. JEVEXA verifies the signature, then the lead can land in Mini CRM and fire
            <code>lead.created</code> to your outbound subscriptions — no manual copy-paste.
            Until then, Mini CRM lead entry stays manual inside JEVEXA.</p>
        </div>`;
    }
    function emailDraftHtml(disabled) {
        const on = emailDraftPref();
        return `<div class="jv-wh-explain">
            <div class="jv-wh-toggle-row">
                <div>
                    <h4 id="whEmailDraftLabel"><i class="fas fa-envelope-open-text" aria-hidden="true"></i> Email draft on new lead</h4>
                    <p>When a <code>lead.created</code> event arrives, prepare an email <strong>draft</strong> in
                    Email &amp; Outreach for your review. Draft-only — JEVEXA never auto-sends email from a webhook.</p>
                </div>
                <button type="button" class="jv-wh-switch" role="switch" aria-checked="${on ? 'true' : 'false'}"
                    aria-labelledby="whEmailDraftLabel" data-wh-action="email-draft-toggle" ${disabled ? 'disabled aria-disabled="true"' : ''}>
                    <span class="jv-wh-switch-knob" aria-hidden="true"></span>
                    <span class="jv-wh-switch-text">${on ? 'On' : 'Off'}</span>
                </button>
            </div>
            <p class="jv-wh-note">Default is off. Saved on this device and applied to new inbound endpoints you create.</p>
        </div>`;
    }
    function eventCheckboxesHtml(prefix, checkedIds = []) {
        return `<fieldset class="jv-wh-fieldset">
            <legend>Event types</legend>
            <div class="jv-wh-events">
            ${EVENT_TYPES.map(ev => `
                <label class="jv-wh-event">
                    <input type="checkbox" name="${prefix}-event" value="${ev.id}" ${checkedIds.includes(ev.id) ? 'checked' : ''}>
                    <span><strong>${escapeHtml(ev.label)}</strong> <code>${ev.id}</code><small>${escapeHtml(ev.desc)}</small></span>
                </label>`).join('')}
            </div>
        </fieldset>`;
    }
    function selectedEvents(form, prefix) {
        return [...form.querySelectorAll(`input[name="${prefix}-event"]:checked`)].map(i => i.value);
    }

    /* ------------------------------------------------ render: states */
    function shellHtml(inner) {
        return `
        <div class="jv-wh-head">
            <div>
                <span class="crm-ai-tag"><i class="fas fa-link" aria-hidden="true"></i> INTEGRATIONS</span>
                <h3 id="webhookPanelTitle">Webhooks &amp; Integrations</h3>
                <p class="pane-sub">Receive leads and form events into JEVEXA, and send JEVEXA events to your other tools.</p>
            </div>
            ${state.mode === 'ready' ? `<button type="button" class="btn btn-outline btn-sm jv-wh-btn" data-wh-action="refresh" aria-label="Refresh webhook lists"><i class="fas fa-arrows-rotate" aria-hidden="true"></i> Refresh</button>` : ''}
        </div>
        <p class="jv-wh-live" data-wh-live role="status" aria-live="polite"></p>
        ${inner}`;
    }

    function renderLoading() {
        state.mode = 'loading';
        state.mount.innerHTML = shellHtml(`
            <div class="jv-wh-state" aria-busy="true">
                <i class="fas fa-spinner fa-spin" aria-hidden="true"></i>
                <p>Checking integration status…</p>
            </div>`);
    }

    function renderGate() {
        state.mode = 'gate';
        state.mount.innerHTML = shellHtml(`
            <div class="jv-wh-state">
                <i class="fas fa-lock" aria-hidden="true"></i>
                <h4>Integrations — free sign-in required</h4>
                <p>Webhook endpoints belong to your account, so they need a signed-in workspace.
                Sign in free (100 welcome credits) to manage them. You can keep browsing — nothing opens until you choose.</p>
                <button type="button" class="btn btn-primary jv-wh-btn" data-wh-action="signin">Sign in / Create free account</button>
            </div>
            ${crmExplainHtml()}
            ${creditNoteHtml()}`);
    }

    function renderFlagOff() {
        state.mode = 'flagoff';
        state.mount.innerHTML = shellHtml(`
            <div class="jv-wh-banner" role="status">
                <i class="fas fa-bolt" aria-hidden="true"></i>
                <div>
                    <strong>Webhooks are being prepared — not enabled yet.</strong>
                    <p>The interface below is a preview of what is coming. No endpoint can be created and
                    no event will be sent or received until the owner applies the database migration and
                    switches the feature on. We will not claim it works before it does.</p>
                    <ol class="jv-wh-unlock">
                        <li>Database migration applied (endpoint + delivery tables)</li>
                        <li>Webhook feature flag enabled by the owner</li>
                        <li>End-to-end test event verified, then this panel goes live</li>
                    </ol>
                </div>
            </div>
            <div class="jv-wh-grid" aria-disabled="true">
                <section class="jv-wh-card is-disabled" aria-labelledby="whInboundTitleOff">
                    <h4 id="whInboundTitleOff"><i class="fas fa-download" aria-hidden="true"></i> Inbound endpoints</h4>
                    <p>Your website or form POSTs signed events to a JEVEXA URL
                    (<code>/api/webhooks/inbound/…</code>, verified with <code>x-jevexa-signature</code>).</p>
                    <button type="button" class="btn btn-outline jv-wh-btn" disabled aria-disabled="true">Create endpoint (not enabled yet)</button>
                </section>
                <section class="jv-wh-card is-disabled" aria-labelledby="whOutboundTitleOff">
                    <h4 id="whOutboundTitleOff"><i class="fas fa-arrow-up-from-bracket" aria-hidden="true"></i> Outbound subscriptions</h4>
                    <p>JEVEXA POSTs signed events (lead, form, workflow) to your HTTPS URL, with a delivery log and retries.</p>
                    <button type="button" class="btn btn-outline jv-wh-btn" disabled aria-disabled="true">Add subscription (not enabled yet)</button>
                </section>
            </div>
            ${crmExplainHtml()}
            ${emailDraftHtml(true)}
            ${creditNoteHtml()}`);
    }

    function renderError(message) {
        state.mode = 'error';
        state.errorMessage = message;
        state.mount.innerHTML = shellHtml(`
            <div class="jv-wh-state is-error" role="alert">
                <i class="fas fa-triangle-exclamation" aria-hidden="true"></i>
                <h4>Could not load integrations</h4>
                <p>${escapeHtml(message)}</p>
                <button type="button" class="btn btn-primary jv-wh-btn" data-wh-action="refresh">Try again</button>
            </div>`);
    }

    /* ------------------------------------------------ render: ready */
    function endpointRowHtml(ep) {
        const url = inboundUrl(ep);
        const events = itemEvents(ep);
        return `<li class="jv-wh-row">
            <div class="jv-wh-row-main">
                <div class="jv-wh-row-title">
                    <strong>${escapeHtml(ep.name || 'Untitled endpoint')}</strong>
                    <span class="jv-wh-badge ${ep.enabled ? 'is-on' : 'is-off'}">${ep.enabled ? 'Enabled' : 'Disabled'}</span>
                </div>
                <div class="jv-wh-url">
                    <code title="${escapeHtml(url)}">${escapeHtml(url)}</code>
                    <button type="button" class="btn btn-outline btn-sm jv-wh-btn" data-wh-action="copy-url" data-id="${escapeHtml(ep.id)}" aria-label="Copy inbound URL for ${escapeHtml(ep.name || 'endpoint')}"><i class="fas fa-copy" aria-hidden="true"></i> Copy URL</button>
                </div>
                <p class="jv-wh-meta">Events: ${events.length ? events.map(e => `<code>${escapeHtml(e)}</code>`).join(' ') : 'none selected'}
                ${(ep.secret_hint || ep.secretHint) ? ` · Secret <code>${escapeHtml(ep.secret_hint || ep.secretHint)}</code>` : ''}</p>
            </div>
            <div class="jv-wh-row-actions">
                <button type="button" class="btn btn-outline btn-sm jv-wh-btn" data-wh-action="toggle-endpoint" data-id="${escapeHtml(ep.id)}" aria-pressed="${ep.enabled ? 'true' : 'false'}">${ep.enabled ? 'Disable' : 'Enable'}</button>
                <button type="button" class="btn btn-outline btn-sm jv-wh-btn" data-wh-action="rotate" data-id="${escapeHtml(ep.id)}">Rotate secret</button>
                <button type="button" class="btn btn-outline btn-sm jv-wh-btn is-danger" data-wh-action="delete-endpoint" data-id="${escapeHtml(ep.id)}" aria-label="Delete endpoint ${escapeHtml(ep.name || '')}">Delete</button>
            </div>
        </li>`;
    }

    function outboundRowHtml(ob) {
        const events = itemEvents(ob);
        const failures = Number(ob.consecutive_failures ?? ob.consecutiveFailures) || 0;
        return `<li class="jv-wh-row">
            <div class="jv-wh-row-main">
                <div class="jv-wh-row-title">
                    <strong>${escapeHtml(ob.name || 'Untitled subscription')}</strong>
                    <span class="jv-wh-badge ${ob.enabled ? 'is-on' : 'is-off'}">${ob.enabled ? 'Enabled' : 'Disabled'}</span>
                    ${failures > 0 ? `<span class="jv-wh-badge is-warn">${failures} consecutive failure${failures === 1 ? '' : 's'}</span>` : ''}
                </div>
                <div class="jv-wh-url"><code title="${escapeHtml(ob.url || '')}">${escapeHtml(ob.url || '')}</code></div>
                <p class="jv-wh-meta">Events: ${events.length ? events.map(e => `<code>${escapeHtml(e)}</code>`).join(' ') : 'none selected'}</p>
            </div>
            <div class="jv-wh-row-actions">
                <button type="button" class="btn btn-outline btn-sm jv-wh-btn" data-wh-action="test-outbound" data-id="${escapeHtml(ob.id)}">Send test event</button>
                <button type="button" class="btn btn-outline btn-sm jv-wh-btn" data-wh-action="toggle-outbound" data-id="${escapeHtml(ob.id)}" aria-pressed="${ob.enabled ? 'true' : 'false'}">${ob.enabled ? 'Disable' : 'Enable'}</button>
                <button type="button" class="btn btn-outline btn-sm jv-wh-btn is-danger" data-wh-action="delete-outbound" data-id="${escapeHtml(ob.id)}" aria-label="Delete subscription ${escapeHtml(ob.name || '')}">Delete</button>
            </div>
        </li>`;
    }

    function deliveriesHtml() {
        if (!state.deliveries.length) {
            return `<div class="jv-wh-empty">
                <i class="fas fa-envelope" aria-hidden="true"></i>
                <p>No deliveries yet. Send a test event to an outbound subscription and it will appear here.</p>
            </div>`;
        }
        const rows = state.deliveries.map(d => {
            const status = String(d.status || 'unknown');
            const ok = /success|delivered|ok|2\d\d/i.test(status);
            const failed = /fail|error|dead/i.test(status);
            return `<tr>
                <td>${escapeHtml(formatTime(d.created_at || d.createdAt || d.time || d.timestamp))}</td>
                <td><code>${escapeHtml(d.event_type || d.eventType || d.event || '—')}</code></td>
                <td><span class="jv-wh-badge ${ok ? 'is-on' : failed ? 'is-warn' : 'is-off'}">${escapeHtml(status)}</span></td>
                <td>${escapeHtml(String(d.attempts ?? d.attempt_count ?? '—'))}</td>
                <td class="jv-wh-error-cell">${escapeHtml(d.error || d.last_error || d.lastError || '—')}</td>
            </tr>`;
        }).join('');
        return `<div class="table-responsive jv-wh-table-wrap" role="region" aria-label="Webhook delivery log" tabindex="0">
            <table class="crm-table jv-wh-table">
                <thead><tr><th>Time</th><th>Event</th><th>Status</th><th>Attempts</th><th>Error</th></tr></thead>
                <tbody>${rows}</tbody>
            </table>
        </div>`;
    }

    function renderReady() {
        state.mode = 'ready';
        state.mount.innerHTML = shellHtml(`
            <div class="jv-wh-grid">
                <section class="jv-wh-card" aria-labelledby="whInboundTitle">
                    <div class="jv-wh-card-head">
                        <h4 id="whInboundTitle"><i class="fas fa-download" aria-hidden="true"></i> Inbound endpoints</h4>
                        <button type="button" class="btn btn-primary btn-sm jv-wh-btn" data-wh-action="show-inbound-form" aria-expanded="false" aria-controls="whInboundForm"><i class="fas fa-plus" aria-hidden="true"></i> New endpoint</button>
                    </div>
                    <p class="jv-wh-card-sub">Your website or form POSTs events to the endpoint URL, signed with
                    HMAC-SHA256 over <code>timestamp + '.' + rawBody</code> in <code>x-jevexa-signature</code>
                    (with <code>x-jevexa-timestamp</code>). Never send the secret itself.</p>
                    <form id="whInboundForm" class="jv-wh-form" hidden novalidate>
                        <label for="whInboundName">Endpoint name</label>
                        <input id="whInboundName" class="crm-input jv-wh-input" type="text" maxlength="80" required
                            placeholder="e.g. Website contact form" autocomplete="off">
                        ${eventCheckboxesHtml('inbound', ['lead.created', 'form.submitted'])}
                        <p class="jv-wh-form-error" data-wh-form-error role="alert" hidden></p>
                        <div class="jv-wh-form-actions">
                            <button type="submit" class="btn btn-primary jv-wh-btn">Create endpoint</button>
                            <button type="button" class="btn btn-outline jv-wh-btn" data-wh-action="hide-inbound-form">Cancel</button>
                        </div>
                    </form>
                    ${state.endpoints.length
                        ? `<ul class="jv-wh-list">${state.endpoints.map(endpointRowHtml).join('')}</ul>`
                        : `<div class="jv-wh-empty"><i class="fas fa-envelope" aria-hidden="true"></i><p>No inbound endpoints yet. Create one to receive leads or form submissions.</p></div>`}
                </section>

                <section class="jv-wh-card" aria-labelledby="whOutboundTitle">
                    <div class="jv-wh-card-head">
                        <h4 id="whOutboundTitle"><i class="fas fa-arrow-up-from-bracket" aria-hidden="true"></i> Outbound subscriptions</h4>
                        <button type="button" class="btn btn-primary btn-sm jv-wh-btn" data-wh-action="show-outbound-form" aria-expanded="false" aria-controls="whOutboundForm"><i class="fas fa-plus" aria-hidden="true"></i> New subscription</button>
                    </div>
                    <p class="jv-wh-card-sub">JEVEXA POSTs signed events to your HTTPS URL. Failed deliveries retry and are never charged.</p>
                    <form id="whOutboundForm" class="jv-wh-form" hidden novalidate>
                        <label for="whOutboundName">Subscription name</label>
                        <input id="whOutboundName" class="crm-input jv-wh-input" type="text" maxlength="80" required
                            placeholder="e.g. My CRM receiver" autocomplete="off">
                        <label for="whOutboundUrl">Destination URL (HTTPS only)</label>
                        <input id="whOutboundUrl" class="crm-input jv-wh-input" type="url" inputmode="url" required
                            placeholder="https://example.com/hooks/jevexa" autocomplete="off" spellcheck="false">
                        ${eventCheckboxesHtml('outbound', ['lead.created'])}
                        <p class="jv-wh-form-error" data-wh-form-error role="alert" hidden></p>
                        <div class="jv-wh-form-actions">
                            <button type="submit" class="btn btn-primary jv-wh-btn">Create subscription</button>
                            <button type="button" class="btn btn-outline jv-wh-btn" data-wh-action="hide-outbound-form">Cancel</button>
                        </div>
                    </form>
                    ${state.outbound.length
                        ? `<ul class="jv-wh-list">${state.outbound.map(outboundRowHtml).join('')}</ul>`
                        : `<div class="jv-wh-empty"><i class="fas fa-envelope" aria-hidden="true"></i><p>No outbound subscriptions yet. Add one to send JEVEXA events to your other tools.</p></div>`}
                </section>
            </div>

            <section class="jv-wh-card" aria-labelledby="whDeliveriesTitle">
                <div class="jv-wh-card-head">
                    <h4 id="whDeliveriesTitle"><i class="fas fa-list-check" aria-hidden="true"></i> Delivery log</h4>
                    <button type="button" class="btn btn-outline btn-sm jv-wh-btn" data-wh-action="refresh-deliveries">Refresh log</button>
                </div>
                ${deliveriesHtml()}
            </section>

            ${crmExplainHtml()}
            ${emailDraftHtml(false)}
            ${creditNoteHtml()}`);
        bindForms();
    }

    /* ------------------------------------------------ dialogs */
    function closeDialog() {
        const dlg = state.mount?.querySelector('[data-wh-dialog]');
        if (!dlg) return;
        // Wipe any secret from the DOM before removing the node.
        dlg.querySelectorAll('[data-wh-secret]').forEach(el => { el.textContent = ''; el.value = ''; });
        dlg.remove();
        document.removeEventListener('keydown', onDialogKeydown, true);
        if (state.lastFocus && document.contains(state.lastFocus)) state.lastFocus.focus();
        state.lastFocus = null;
    }
    function onDialogKeydown(e) {
        if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            closeDialog();
        } else if (e.key === 'Tab') {
            const dlg = state.mount?.querySelector('[data-wh-dialog]');
            if (!dlg) return;
            const focusables = [...dlg.querySelectorAll('button:not([disabled]), input, [href], [tabindex]:not([tabindex="-1"])')];
            if (!focusables.length) return;
            const first = focusables[0];
            const last = focusables[focusables.length - 1];
            if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
            else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        }
    }
    function openDialog(html, labelledBy) {
        closeDialog();
        state.lastFocus = document.activeElement;
        const wrap = document.createElement('div');
        wrap.className = 'jv-wh-dialog-backdrop';
        wrap.setAttribute('data-wh-dialog', '');
        wrap.innerHTML = `<div class="jv-wh-dialog" role="dialog" aria-modal="true" aria-labelledby="${labelledBy}">${html}</div>`;
        wrap.addEventListener('click', e => { if (e.target === wrap) closeDialog(); });
        state.mount.appendChild(wrap);
        document.addEventListener('keydown', onDialogKeydown, true);
        wrap.querySelector('[data-wh-dialog-initial]')?.focus()
            || wrap.querySelector('button')?.focus();
        return wrap;
    }
    function showSecretDialog(title, endpointName, url, secret) {
        const wrap = openDialog(`
            <h4 id="whSecretTitle"><i class="fas fa-lock" aria-hidden="true"></i> ${escapeHtml(title)}</h4>
            <p class="jv-wh-warn" role="alert"><strong>Copy this secret now — it is shown only once.</strong>
            Store it somewhere safe. Anyone with this secret can sign events as this endpoint.
            If you lose it, rotate the secret to get a new one.</p>
            ${endpointName ? `<p class="jv-wh-meta">Endpoint: <strong>${escapeHtml(endpointName)}</strong></p>` : ''}
            ${url ? `<label class="jv-wh-dialog-label" for="whSecretUrl">Inbound URL</label>
            <div class="jv-wh-url"><code id="whSecretUrl">${escapeHtml(url)}</code>
            <button type="button" class="btn btn-outline btn-sm jv-wh-btn" data-wh-action="copy-dialog-url">Copy URL</button></div>` : ''}
            <label class="jv-wh-dialog-label" for="whSecretValue">Signing secret</label>
            <div class="jv-wh-url"><code id="whSecretValue" data-wh-secret></code>
            <button type="button" class="btn btn-primary btn-sm jv-wh-btn" data-wh-action="copy-secret" data-wh-dialog-initial>Copy secret</button></div>
            <p class="jv-wh-note"><strong>Never send this secret itself.</strong> For each inbound request, compute <code>HMAC-SHA256(secret, timestamp + '.' + rawBody)</code> as hex and send it as <code>x-jevexa-signature: sha256=&lt;hex&gt;</code> with <code>x-jevexa-timestamp</code> (Unix seconds). Outbound events from JEVEXA are signed the same way — verify them with this secret.</p>
            <div class="jv-wh-form-actions">
                <button type="button" class="btn btn-outline jv-wh-btn" data-wh-action="close-dialog">I saved it — close</button>
            </div>`, 'whSecretTitle');
        // Set via textContent so the secret never passes through innerHTML.
        wrap.querySelector('[data-wh-secret]').textContent = secret;
        wrap.querySelector('[data-wh-action="copy-secret"]').addEventListener('click', () => copyText(secret, 'Secret copied. Store it safely.'));
        if (url) wrap.querySelector('[data-wh-action="copy-dialog-url"]').addEventListener('click', () => copyText(url, 'Inbound URL copied.'));
    }
    function showConfirmDialog({ title, body, confirmLabel, onConfirm }) {
        const wrap = openDialog(`
            <h4 id="whConfirmTitle">${escapeHtml(title)}</h4>
            <p>${escapeHtml(body)}</p>
            <div class="jv-wh-form-actions">
                <button type="button" class="btn btn-outline jv-wh-btn" data-wh-action="close-dialog" data-wh-dialog-initial>Cancel</button>
                <button type="button" class="btn btn-primary jv-wh-btn is-danger-solid" data-wh-confirm>${escapeHtml(confirmLabel)}</button>
            </div>`, 'whConfirmTitle');
        wrap.querySelector('[data-wh-confirm]').addEventListener('click', async e => {
            e.currentTarget.disabled = true;
            closeDialog();
            await onConfirm();
        });
    }

    /* ------------------------------------------------ actions */
    function formError(form, msg) {
        const el = form.querySelector('[data-wh-form-error]');
        if (el) { el.textContent = msg; el.hidden = !msg; }
        if (msg) announce(msg);
    }
    function validateHttpsUrl(raw) {
        let url;
        try { url = new URL(raw); } catch { return 'Enter a valid URL, for example https://example.com/hooks/jevexa.'; }
        if (url.protocol !== 'https:') return 'Destination must use HTTPS. Plain http:// URLs are not accepted.';
        if (url.username || url.password) return 'Remove the username/password from the URL.';
        if (!url.hostname.includes('.')) return 'Enter a public hostname, for example example.com.';
        return '';
    }

    async function loadAll() {
        if (!state.mount || state.busy) return;
        const session = await getSession();
        if (!session) { renderGate(); return; }
        renderLoading();
        try {
            const [eps, obs, usage, dels] = await Promise.all([
                api(API.endpoints),
                api(API.outbound),
                api(API.usage).catch(() => null),
                api(API.deliveries).catch(err => {
                    if (err.status === 503) throw err;
                    return { deliveries: [] };
                })
            ]);
            state.endpoints = pickList(eps, ['endpoints', 'items']);
            state.outbound = pickList(obs, ['outbound', 'subscriptions', 'items']);
            state.deliveries = pickList(dels, ['deliveries', 'items']);
            state.usage = usage?.usage || null;
            renderReady();
        } catch (err) {
            if (err.status === 503 || err.code === 'webhooks_not_enabled') renderFlagOff();
            else if (err.status === 401) renderGate();
            else renderError('Something went wrong while loading integrations. Check your connection and try again.');
        }
    }

    async function refreshDeliveries() {
        try {
            const dels = await api(API.deliveries);
            state.deliveries = pickList(dels, ['deliveries', 'items']);
            if (state.mode === 'ready') renderReady();
        } catch (err) {
            if (err.status === 503 || err.code === 'webhooks_not_enabled') renderFlagOff();
            else announce('Could not refresh the delivery log.');
        }
    }

    async function mutate(action, fn, successMsg) {
        if (state.busy) return;
        state.busy = true;
        try {
            const result = await fn();
            if (successMsg) { window.showToast?.(successMsg); announce(successMsg); }
            return result;
        } catch (err) {
            if (err.status === 503 || err.code === 'webhooks_not_enabled') { renderFlagOff(); return null; }
            if (err.status === 401) { renderGate(); return null; }
            const msg = err.message && err.message !== 'signed_out' ? err.message : 'That action failed. Please try again.';
            window.showToast?.(msg);
            announce(msg);
            return null;
        } finally {
            state.busy = false;
        }
    }

    function bindForms() {
        const inboundForm = state.mount.querySelector('#whInboundForm');
        inboundForm?.addEventListener('submit', async e => {
            e.preventDefault();
            const name = state.mount.querySelector('#whInboundName').value.trim();
            const events = selectedEvents(inboundForm, 'inbound');
            if (!name) return formError(inboundForm, 'Give the endpoint a name first.');
            if (!events.length) return formError(inboundForm, 'Choose at least one event type.');
            formError(inboundForm, '');
            const created = await mutate('create-endpoint',
                () => api(API.endpoints, { method: 'POST', body: { name, event_types: events, eventTypes: events, email_draft_enabled: emailDraftPref(), emailDraftEnabled: emailDraftPref() } }));
            if (!created) return;
            const ep = pickItem(created, ['endpoint', 'item']);
            const secret = ep.secret || created.secret || '';
            await loadAll();
            if (secret) showSecretDialog('Endpoint created', ep.name || name, inboundUrl(ep), secret);
            else { window.showToast?.('Endpoint created.'); announce('Endpoint created.'); }
        });

        const outboundForm = state.mount.querySelector('#whOutboundForm');
        outboundForm?.addEventListener('submit', async e => {
            e.preventDefault();
            const name = state.mount.querySelector('#whOutboundName').value.trim();
            const url = state.mount.querySelector('#whOutboundUrl').value.trim();
            const events = selectedEvents(outboundForm, 'outbound');
            if (!name) return formError(outboundForm, 'Give the subscription a name first.');
            const urlError = validateHttpsUrl(url);
            if (urlError) return formError(outboundForm, urlError);
            if (!events.length) return formError(outboundForm, 'Choose at least one event type.');
            formError(outboundForm, '');
            const created = await mutate('create-outbound',
                () => api(API.outbound, { method: 'POST', body: { name, url, event_types: events, eventTypes: events } }),
                'Subscription created.');
            if (created) await loadAll();
        });
    }

    function onMountClick(e) {
        const btn = e.target.closest('[data-wh-action]');
        if (!btn || btn.disabled) return;
        const action = btn.dataset.whAction;
        const id = btn.dataset.id;

        if (action === 'signin') { window.openAuthModal?.('signup'); return; }
        if (action === 'refresh') { loadAll(); return; }
        if (action === 'refresh-deliveries') { refreshDeliveries(); return; }
        if (action === 'close-dialog') { closeDialog(); return; }
        if (action === 'email-draft-toggle') {
            const next = !emailDraftPref();
            setEmailDraftPref(next);
            btn.setAttribute('aria-checked', next ? 'true' : 'false');
            btn.querySelector('.jv-wh-switch-text').textContent = next ? 'On' : 'Off';
            announce(`Email draft on new lead is now ${next ? 'on (draft-only, never auto-send)' : 'off'}. Saved on this device.`);
            // Sync existing endpoints server-side (best-effort; pref still applies to new ones).
            (state.endpoints || []).forEach(ep => {
                api(`${API.endpoints}/${encodeURIComponent(ep.id)}`, { method: 'PATCH', body: { emailDraftEnabled: next, email_draft_enabled: next } }).catch(() => {});
            });
            return;
        }
        if (action === 'show-inbound-form' || action === 'show-outbound-form') {
            const form = state.mount.querySelector(action === 'show-inbound-form' ? '#whInboundForm' : '#whOutboundForm');
            if (form) {
                form.hidden = false;
                btn.setAttribute('aria-expanded', 'true');
                form.querySelector('input[type="text"]')?.focus();
            }
            return;
        }
        if (action === 'hide-inbound-form' || action === 'hide-outbound-form') {
            const form = btn.closest('form');
            if (form) form.hidden = true;
            state.mount.querySelector(`[aria-controls="${form?.id}"]`)?.focus();
            return;
        }
        if (action === 'copy-url') {
            const ep = state.endpoints.find(x => String(x.id) === String(id));
            if (ep) copyText(inboundUrl(ep), 'Inbound URL copied.');
            return;
        }
        if (action === 'toggle-endpoint' || action === 'toggle-outbound') {
            const isEndpoint = action === 'toggle-endpoint';
            const item = (isEndpoint ? state.endpoints : state.outbound).find(x => String(x.id) === String(id));
            if (!item) return;
            mutate(action, () => api(`${isEndpoint ? API.endpoints : API.outbound}/${encodeURIComponent(id)}`,
                { method: 'PATCH', body: { enabled: !item.enabled } }),
                `${item.name || 'Item'} ${item.enabled ? 'disabled' : 'enabled'}.`)
                .then(r => { if (r) loadAll(); });
            return;
        }
        if (action === 'rotate') {
            const ep = state.endpoints.find(x => String(x.id) === String(id));
            showConfirmDialog({
                title: 'Rotate signing secret?',
                body: `A new secret will be created for "${ep?.name || 'this endpoint'}" and the old secret will stop working immediately. Update your sender before rotating.`,
                confirmLabel: 'Rotate secret',
                onConfirm: async () => {
                    const result = await mutate('rotate',
                        () => api(`${API.endpoints}/${encodeURIComponent(id)}/rotate`, { method: 'POST', body: {} }));
                    if (!result) return;
                    const item = pickItem(result, ['endpoint', 'item']);
                    const secret = item.secret || result.secret || '';
                    await loadAll();
                    if (secret) showSecretDialog('New signing secret', ep?.name, inboundUrl(ep || item), secret);
                    else window.showToast?.('Secret rotated.');
                }
            });
            return;
        }
        if (action === 'delete-endpoint' || action === 'delete-outbound') {
            const isEndpoint = action === 'delete-endpoint';
            const item = (isEndpoint ? state.endpoints : state.outbound).find(x => String(x.id) === String(id));
            showConfirmDialog({
                title: isEndpoint ? 'Delete this endpoint?' : 'Delete this subscription?',
                body: `"${item?.name || 'This item'}" will be removed and ${isEndpoint ? 'events sent to its URL will be rejected' : 'no more events will be sent to its URL'}. This cannot be undone.`,
                confirmLabel: 'Delete',
                onConfirm: async () => {
                    const r = await mutate(action,
                        () => api(`${isEndpoint ? API.endpoints : API.outbound}/${encodeURIComponent(id)}`, { method: 'DELETE' }),
                        'Deleted.');
                    if (r) loadAll();
                }
            });
            return;
        }
        if (action === 'test-outbound') {
            btn.disabled = true;
            const original = btn.textContent;
            btn.textContent = 'Sending…';
            mutate('test', async () => {
                    const r = await api(`${API.outbound}/${encodeURIComponent(id)}/test`, { method: 'POST', body: { event_type: 'test.ping' } });
                    const status = r?.delivery?.status;
                    if (status === 'quota_paused') throw new Error('Monthly webhook quota reached — test paused until next month. No credits used.');
                    if (status !== 'delivered') throw new Error('Test event was not delivered. Check the delivery log below.');
                    return r;
                }, 'Test event sent. Check the delivery log below.')
                .then(async r => {
                    btn.disabled = false;
                    btn.textContent = original;
                    if (r) {
                        const usage = await api(API.usage).catch(() => null);
                        if (usage?.usage) state.usage = usage.usage;
                        await refreshDeliveries();
                    }
                });
        }
    }

    /* ------------------------------------------------ public API */
    function init(mountEl) {
        const mount = mountEl || document.getElementById('webhookIntegrationsPanel');
        if (!mount) return false;
        if (state.mount === mount && state.mode !== 'idle') return true;
        state.mount = mount;
        mount.classList.add('jv-wh-panel');
        mount.setAttribute('aria-labelledby', 'webhookPanelTitle');
        mount.addEventListener('click', onMountClick);
        loadAll();
        return true;
    }

    function resetOnLogout() {
        closeDialog();
        state.endpoints = [];
        state.outbound = [];
        state.deliveries = [];
        state.usage = null;
        state.owner = 'guest';
        if (state.mount) renderGate();
    }

    window.addEventListener('jevexa:auth-changed', event => {
        const next = event.detail?.user?.id || 'guest';
        if (next === state.owner && state.mode !== 'idle') return;
        state.owner = next;
        closeDialog();
        state.endpoints = [];
        state.outbound = [];
        state.deliveries = [];
        state.usage = null;
        if (state.mount) loadAll();
    });

    window.JEVEXA_WEBHOOKS = { init, refresh: loadAll, resetOnLogout, EVENT_TYPES };
})();
