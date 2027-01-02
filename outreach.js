/**
 * JEVEXA AI Studio - Email & Outreach AI Workspace Controller
 * Handles contact/lead auto-filling from Mini CRM, campaign configuration,
 * anti-spam compliance confirmation, token-metered 3-step sequence generation
 * (Initial + A/B, Day 3 Follow-up, Day 7 Breakup), 1-click Gmail web compose,
 * clipboard copying, Markdown export, CRM sync, and saved sequences history.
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
    // Helper: RFC4122 v4 UUID generator (guaranteed to match /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
    function generateUuid() {
        if (typeof window.crypto?.randomUUID === 'function') {
            try {
                return window.crypto.randomUUID();
            } catch (_) {}
        }
        return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
            const r = (Math.random() * 16) | 0;
            const v = c === 'x' ? r : (r & 0x3 | 0x8);
            return v.toString(16);
        });
    }

    // State
    const state = {
        activeStep: 1, // 1 | 2 | 3
        linkedLead: null,
        crmLeads: [],
        savedSequences: [],
        currentSequence: null,
        currentSequenceId: null,
        requestInFlight: false,
        useAlternativeSubject: false
    };

    // DOM Elements
    const workspace = document.getElementById('outreachWorkspace');
    const backBtn = document.getElementById('outreachBackToStudio');
    const closeBtn = document.getElementById('outreachWorkspaceClose');

    // Campaign inputs
    const form = document.getElementById('outreachForm');
    const leadSelect = document.getElementById('outreachLeadSelect');
    const recipientNameInput = document.getElementById('outreachRecipientName');
    const recipientEmailInput = document.getElementById('outreachRecipientEmail');
    const companyInput = document.getElementById('outreachCompany');
    const roleInput = document.getElementById('outreachRole');
    const websiteInput = document.getElementById('outreachWebsite');
    const valuePropInput = document.getElementById('outreachValueProp');
    const ctaSelect = document.getElementById('outreachCta');
    const toneSelect = document.getElementById('outreachTone');
    const depthSelect = document.getElementById('outreachDepth');
    const complianceCheck = document.getElementById('outreachComplianceCheck');
    const senderNameInput = document.getElementById('outreachSenderName');
    const senderCompanyInput = document.getElementById('outreachSenderCompany');
    const senderAddressInput = document.getElementById('outreachSenderAddress');
    const languageSelect = document.getElementById('outreachLanguage');
    const lengthSelect = document.getElementById('outreachLength');
    const templateSelect = document.getElementById('outreachTemplateSelect');
    const campaignNameInput = document.getElementById('outreachCampaignName');
    const suppressEmailInput = document.getElementById('outreachSuppressEmail');
    const suppressBtn = document.getElementById('outreachSuppressBtn');
    const saveStatusEl = document.getElementById('outreachSaveStatus');
    const generateBtn = document.getElementById('outreachGenerateBtn');
    const statusEl = document.getElementById('outreachStatus');

    // Sequence tabs & fields
    const tabStep1 = document.getElementById('outreachTabStep1');
    const tabStep2 = document.getElementById('outreachTabStep2');
    const tabStep3 = document.getElementById('outreachTabStep3');
    const emailSubjectInput = document.getElementById('outreachEmailSubject');
    const emailBodyInput = document.getElementById('outreachEmailBody');
    const abSubjectContainer = document.getElementById('outreachAbSubjectContainer');
    const abSubjectText = document.getElementById('outreachAbSubjectText');
    const abSubjectToggleBtn = document.getElementById('outreachAbSubjectToggleBtn');

    // Sequence action buttons
    const openGmailBtn = document.getElementById('outreachOpenGmailBtn');
    const copyEmailBtn = document.getElementById('outreachCopyEmailBtn');
    const syncCrmBtn = document.getElementById('outreachSyncCrmBtn');
    const exportSeqBtn = document.getElementById('outreachExportBtn');
    const sequenceStatusPill = document.getElementById('outreachSequenceStatusPill');

    // Saved sequences history drawer
    const historyBtn = document.getElementById('outreachHistoryBtn');
    const historyDrawer = document.getElementById('outreachHistoryDrawer');
    const historyBackdrop = document.getElementById('outreachHistoryBackdrop');
    const historyCloseBtn = document.getElementById('outreachHistoryClose');
    const historyList = document.getElementById('outreachHistoryList');

    // Helpers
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

    function escapeHtml(str) {
        if (!str) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    // D8: shared status/error surface (script.js helper, local fallback).
    function setStatus(msg, type = 'info') {
        if (typeof window.JEVEXA_SURFACE_TOOL_STATUS === 'function') {
            window.JEVEXA_SURFACE_TOOL_STATUS(statusEl, msg, type);
            return;
        }
        if (!statusEl) return;
        statusEl.textContent = msg;
        statusEl.className = `crm-status-msg status-${type}`;
    }

    // Load CRM Contacts / Leads for auto-fill dropdown
    async function loadCrmLeads() {
        if (!leadSelect) return;
        const session = await getSession();
        if (!session?.user?.id) {
            leadSelect.innerHTML = '<option value="">-- Manual Entry Mode --</option>';
            return;
        }

        try {
            let list = null;
            try {
                const res = await fetch('/api/crm/contacts', {
                    headers: { 'Authorization': `Bearer ${session.access_token}` }
                });
                if (res.ok) {
                    const data = await res.json();
                    if (Array.isArray(data?.contacts)) list = data.contacts;
                }
            } catch (_) {}

            if (!list && window.supabaseClient) {
                const { data, error } = await window.supabaseClient
                    .from('crm_leads')
                    .select('id,name,company,email,role,website,notes,ai_summary')
                    .eq('user_id', session.user.id)
                    .order('created_at', { ascending: false });
                if (!error && Array.isArray(data)) {
                    list = data;
                }
            }

            if (workspaceOwner !== session.user.id) return;
            if (Array.isArray(list)) {
                const combined = [...list];
                if (state.linkedLead && !combined.some(l => l.id === state.linkedLead.id)) {
                    combined.unshift(state.linkedLead);
                }
                state.crmLeads = combined;
                const options = [
                    '<option value="">-- Manual Entry / Custom Prospect --</option>',
                    ...combined.map(lead => {
                        const label = lead.company ? `${lead.name} (${lead.company})` : lead.name;
                        return `<option value="${escapeHtml(lead.id)}">${escapeHtml(label)}</option>`;
                    })
                ];
                leadSelect.innerHTML = options.join('');
                if (state.linkedLead?.id) {
                    leadSelect.value = state.linkedLead.id;
                }
            }
        } catch (err) {
            console.warn('Could not load CRM contacts for outreach:', err);
        }
    }

    // Handle lead selection
    function handleLeadSelection(leadId) {
        if (!leadId) {
            state.linkedLead = null;
            return;
        }
        const lead = state.crmLeads.find(l => l.id === leadId);
        if (!lead) return;

        state.linkedLead = lead;
        if (recipientNameInput) recipientNameInput.value = lead.name || '';
        if (recipientEmailInput) recipientEmailInput.value = lead.email || '';
        if (companyInput) companyInput.value = lead.company || '';
        if (roleInput) roleInput.value = lead.role || '';
        if (websiteInput) websiteInput.value = lead.website || '';

        const defaultPlaceholderOffer = 'Scale operational productivity and qualification speed with AI automation.';
        const currentOffer = valuePropInput ? valuePropInput.value.trim() : '';
        const angle = lead.suggested_outreach_angle || lead.suggested_next_step || '';
        if (valuePropInput && (!currentOffer || currentOffer === defaultPlaceholderOffer || currentOffer.startsWith('Suggested hook:') || currentOffer.startsWith('Prospect context:') || currentOffer.startsWith('Lead background:'))) {
            if (angle) {
                valuePropInput.value = `Suggested hook: ${angle}\n\nProspect context: ${lead.ai_summary || lead.notes || 'Scale operational productivity with AI automation.'}`;
            } else if (lead.ai_summary) {
                valuePropInput.value = `Prospect context: ${lead.ai_summary}\n\nOur solution helps them streamline operations with AI automation.`;
            } else if (lead.notes) {
                valuePropInput.value = `Lead background: ${lead.notes}`;
            }
        }
    }

    // Pre-fill directly from Mini CRM shortcut button
    function prefillLead(lead) {
        if (!lead) return;
        state.linkedLead = lead;

        if (!state.crmLeads.some(l => l.id === lead.id)) {
            state.crmLeads.unshift(lead);
            const opt = document.createElement('option');
            opt.value = lead.id;
            opt.textContent = lead.company ? `${lead.name} (${lead.company})` : lead.name;
            leadSelect?.insertBefore(opt, leadSelect.children[1] || null);
        }

        if (leadSelect) leadSelect.value = lead.id;
        if (recipientNameInput) recipientNameInput.value = lead.name || '';
        if (recipientEmailInput) recipientEmailInput.value = lead.email || '';
        if (companyInput) companyInput.value = lead.company || '';
        if (roleInput) roleInput.value = lead.role || '';
        if (websiteInput) websiteInput.value = lead.website || '';

        const angle = lead.suggested_outreach_angle || lead.suggested_next_step || '';
        if (valuePropInput) {
            if (angle) {
                valuePropInput.value = `Focus angle: ${angle}\n\nContext: ${lead.ai_summary || lead.notes || 'B2B automation'}`;
            } else if (lead.ai_summary) {
                valuePropInput.value = `Context: ${lead.ai_summary}\n\nHelp them scale with JEVEXA AI automation solutions.`;
            } else if (lead.notes) {
                valuePropInput.value = `Context: ${lead.notes}`;
            }
            valuePropInput.focus();
        }
    }

    function loadCachedSequences() {
        try {
            const raw = sessionStorage.getItem(scopedKey('jevexa_outreach_sequences_cache'));
            if (raw) {
                const parsed = JSON.parse(raw);
                if (Array.isArray(parsed) && parsed.length > 0) {
                    state.savedSequences = parsed;
                    renderSavedSequencesList();
                    return true;
                }
            }
        } catch (_) {}
        return false;
    }

    // Load saved sequences history
    async function loadSavedSequences() {
        const session = await getSession();
        if (!session?.user?.id) return;

        try {
            let seqs = null;
            try {
                const res = await fetch('/api/outreach/sequences', {
                    headers: { 'Authorization': `Bearer ${session.access_token}` }
                });
                if (res.ok) {
                    const data = await res.json();
                    if (Array.isArray(data?.sequences)) seqs = data.sequences;
                }
            } catch (_) {}

            if (!seqs && window.supabaseClient) {
                const { data, error } = await window.supabaseClient
                    .from('outreach_sequences')
                    .select('*')
                    .eq('user_id', session.user.id)
                    .order('created_at', { ascending: false });
                if (!error && Array.isArray(data)) {
                    seqs = data;
                }
            }

            if (workspaceOwner !== session.user.id) return;
            if (seqs) {
                state.savedSequences = seqs;
                try {
                    sessionStorage.setItem(scopedKey('jevexa_outreach_sequences_cache'), JSON.stringify(seqs));
                } catch (_) {}
            }
            renderSavedSequencesList();
        } catch (err) {
            console.warn('Could not load saved sequences:', err);
        }
    }

    function renderSavedSequencesList() {
        if (!historyList) return;
        if (state.savedSequences.length === 0) {
            historyList.innerHTML = '<div class="crm-table-empty"><p>No saved sequences found.</p></div>';
            return;
        }

        const itemsHtml = state.savedSequences.map(seq => {
            const title = seq.campaign_name || (seq.company
                ? `${seq.recipient_name || 'Prospect'} (${seq.company})`
                : (seq.recipient_name || seq.initial_subject || 'Outreach Campaign'));

            const dateStr = regionalDate(seq.created_at, {
                month: 'short', day: 'numeric', year: 'numeric'
            });

            return `
                <div class="outreach-history-item" data-seq-id="${seq.id}">
                    <div class="outreach-history-top">
                        <strong class="outreach-history-title">${escapeHtml(title)}</strong>
                        <span class="crm-stage-pill stage-${(seq.status || 'draft').toLowerCase().replace(/\s+/g, '-')}">${escapeHtml(seq.status || 'Draft')}</span>
                    </div>
                    <p class="outreach-history-subject">${escapeHtml(seq.initial_subject || 'No subject')}</p>
                    <div class="outreach-history-meta">
                        <span><i class="far fa-clock"></i> ${dateStr}</span>
                        <div class="outreach-history-actions">
                            <button type="button" class="btn btn-sm btn-outline load-seq-btn" data-seq-id="${seq.id}">Load</button>
                            <button type="button" class="btn btn-sm btn-outline dup-seq-btn" data-seq-id="${seq.id}">Duplicate</button>
                            <button type="button" class="btn btn-sm btn-outline rename-seq-btn" data-seq-id="${seq.id}">Rename</button>
                            <button type="button" class="btn btn-sm btn-icon-del del-seq-btn" data-seq-id="${seq.id}" title="Delete" aria-label="Delete campaign"><i class="fas fa-trash-alt"></i></button>
                        </div>
                    </div>
                </div>
            `;
        }).join('');

        historyList.innerHTML = itemsHtml;

        historyList.querySelectorAll('.load-seq-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const seq = state.savedSequences.find(s => s.id === btn.dataset.seqId);
                if (seq) {
                    window.JEVEXA_CLEAR_USED_CREDITS_FOOTER?.(document.querySelector('#outreachWorkspace .outreach-pane-preview'), 'outreachCreditReceipt');
                    loadSequenceIntoWorkspace(seq);
                    closeHistoryDrawer();
                }
            });
        });

        historyList.querySelectorAll('.del-seq-btn').forEach(btn => {
            btn.addEventListener('click', async () => {
                const confirmed = typeof window.JEVEXA_CONFIRM === 'function'
                    ? await window.JEVEXA_CONFIRM({
                        title: 'Delete outreach sequence?',
                        message: 'Are you sure you want to delete this saved outreach sequence?',
                        confirmText: 'Delete Sequence',
                        danger: true,
                        iconClass: 'fa-trash-can'
                    })
                    : false;
                if (!confirmed) return;
                await deleteSavedSequence(btn.dataset.seqId);
            });
        });
        historyList.querySelectorAll('.dup-seq-btn').forEach(btn => {
            btn.addEventListener('click', async () => {
                const session = await getSession();
                if (!session?.user?.id) return;
                try {
                    const res = await fetch('/api/outreach/sequences', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.access_token}` },
                        body: JSON.stringify({ duplicate_id: btn.dataset.seqId })
                    });
                    if (!res.ok) throw new Error('duplicate failed');
                    window.showToast?.('Campaign duplicated.');
                    await loadSavedSequences();
                } catch (_) { window.showToast?.('Could not duplicate campaign.'); }
            });
        });
        historyList.querySelectorAll('.rename-seq-btn').forEach(btn => {
            btn.addEventListener('click', async () => {
                const seq = state.savedSequences.find(x => x.id === btn.dataset.seqId);
                const next = campaignNameInput?.value?.trim() || '';
                if (!next) {
                    if (campaignNameInput) { campaignNameInput.value = seq?.campaign_name || ''; campaignNameInput.focus(); }
                    window.showToast?.('Type the new campaign name in the Campaign name field, then press Rename again.');
                    return;
                }
                const session = await getSession();
                if (!session?.user?.id) return;
                try {
                    const res = await fetch('/api/outreach/sequences', {
                        method: 'PATCH',
                        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.access_token}` },
                        body: JSON.stringify({ id: btn.dataset.seqId, campaign_name: next.trim().slice(0, 200) })
                    });
                    const data = await res.json().catch(() => ({}));
                    if (!res.ok || !data.ok) throw new Error(data.error || 'rename failed');
                    if (data.full_persistence === false) {
                        window.showToast?.('Rename needs the database upgrade; name was not saved.');
                        return;
                    }
                    window.showToast?.('Campaign renamed.');
                    await loadSavedSequences();
                } catch (err) { window.showToast?.(err.message || 'Could not rename campaign.'); }
            });
        });
    }

    // (duplicate/rename wiring is attached in renderSavedSequencesList below)
    async function deleteSavedSequence(seqId) {
        const session = await getSession();
        if (!session?.user?.id) {
            window.showToast?.('Sign in to delete saved campaigns.');
            return;
        }
        try {
            const res = await fetch(`/api/outreach/sequences?id=${encodeURIComponent(seqId)}`, {
                method: 'DELETE',
                headers: { 'Authorization': `Bearer ${session.access_token}` }
            });
            const delData = await res.json().catch(() => ({}));
            if (res.status === 404) {
                // Already gone on the server: drop the stale local copy.
                state.savedSequences = state.savedSequences.filter(s => s.id !== seqId);
                try {
                    sessionStorage.setItem(scopedKey('jevexa_outreach_sequences_cache'), JSON.stringify(state.savedSequences));
                } catch (_) {}
                renderSavedSequencesList();
                window.showToast?.('That campaign was already deleted.');
                return;
            }
            if (!res.ok || !delData.ok) throw new Error(delData.error || 'Delete failed.');

            state.savedSequences = state.savedSequences.filter(s => s.id !== seqId);
            try {
                sessionStorage.setItem(scopedKey('jevexa_outreach_sequences_cache'), JSON.stringify(state.savedSequences));
            } catch (_) {}
            renderSavedSequencesList();
            if (typeof window.showToast === 'function') window.showToast('Sequence deleted.');
        } catch (err) {
            console.error('Delete sequence failed:', err);
            window.showToast?.(err.message || 'Could not delete sequence.');
        }
    }

    function loadSequenceIntoWorkspace(seq) {
        state.currentSequenceId = seq.id;
        state.useAlternativeSubject = false;
        const steps = seq.steps || null;
        const initSubject = seq.initial_subject || steps?.initial?.subject || '';
        state.currentSequence = {
            initial: {
                subject: initSubject,
                alternative_subject: seq.alternative_subject || steps?.initial?.alternative_subject || '',
                body: seq.initial_body || steps?.initial?.body || ''
            },
            followup_1: {
                day: 'Day 3',
                subject: seq.followup_1_subject || steps?.followup_1?.subject || '',
                body: seq.followup_1_body || steps?.followup_1?.body || ''
            },
            followup_2: {
                day: 'Day 7',
                subject: seq.followup_2_subject || steps?.followup_2?.subject || '',
                body: seq.followup_2_body || steps?.followup_2?.body || ''
            }
        };

        if (recipientNameInput) recipientNameInput.value = seq.recipient_name || '';
        if (recipientEmailInput) recipientEmailInput.value = seq.recipient_email || '';
        if (companyInput) companyInput.value = seq.company || '';
        if (roleInput && seq.role) roleInput.value = seq.role;
        if (valuePropInput) valuePropInput.value = seq.goal || '';
        if (toneSelect && seq.tone) toneSelect.value = seq.tone;
        if (campaignNameInput) campaignNameInput.value = seq.campaign_name || '';
        if (senderNameInput) senderNameInput.value = seq.sender_name || '';
        if (senderCompanyInput) senderCompanyInput.value = seq.sender_company || '';
        if (senderAddressInput) senderAddressInput.value = seq.sender_address || '';
        if (ctaSelect && seq.call_to_action) ctaSelect.value = seq.call_to_action;
        if (depthSelect && seq.personalization_depth) depthSelect.value = seq.personalization_depth;
        if (languageSelect && seq.language) languageSelect.value = seq.language;
        if (lengthSelect && seq.length) lengthSelect.value = seq.length;
        setSaveStatus(seq.archived_at ? 'Archived campaign loaded.' : 'Saved campaign loaded. Edits autosave.');

        if (seq.lead_id && leadSelect) {
            leadSelect.value = seq.lead_id;
            state.linkedLead = state.crmLeads.find(l => l.id === seq.lead_id) || null;
        } else {
            if (leadSelect) leadSelect.value = '';
            state.linkedLead = null;
        }

        updateSequenceStatusPill(seq.status || 'Draft');
        switchStep(1);
        if (typeof window.showToast === 'function') {
            window.showToast('Loaded sequence into editor.');
        }
    }

    // Step Switching
    function switchStep(stepNum) {
        state.activeStep = stepNum;

        tabStep1?.classList.toggle('active', stepNum === 1);
        tabStep2?.classList.toggle('active', stepNum === 2);
        tabStep3?.classList.toggle('active', stepNum === 3);

        tabStep1?.setAttribute('aria-selected', stepNum === 1 ? 'true' : 'false');
        tabStep2?.setAttribute('aria-selected', stepNum === 2 ? 'true' : 'false');
        tabStep3?.setAttribute('aria-selected', stepNum === 3 ? 'true' : 'false');

        if (!state.currentSequence) return;

        let stepData;
        if (stepNum === 1) stepData = state.currentSequence.initial;
        else if (stepNum === 2) stepData = state.currentSequence.followup_1;
        else stepData = state.currentSequence.followup_2;

        if (emailSubjectInput) {
            emailSubjectInput.value = stepData?.subject || '';
        }
        if (emailBodyInput) {
            emailBodyInput.value = stepData?.body || '';
        }

        // A/B Subject handling (for Step 1 only)
        if (stepNum === 1 && state.currentSequence.initial?.alternative_subject) {
            if (abSubjectContainer) {
                abSubjectContainer.hidden = false;
                abSubjectContainer.removeAttribute('hidden');
            }
            if (abSubjectText) abSubjectText.textContent = state.currentSequence.initial.alternative_subject;
            if (abSubjectToggleBtn) {
                abSubjectToggleBtn.textContent = state.useAlternativeSubject ? 'Use Primary Subject' : 'Use A/B Subject';
            }
        } else {
            if (abSubjectContainer) {
                abSubjectContainer.hidden = true;
                abSubjectContainer.setAttribute('hidden', '');
            }
        }
    }

    function toggleAbSubject() {
        if (!state.currentSequence?.initial) return;
        state.useAlternativeSubject = !state.useAlternativeSubject;

        if (state.useAlternativeSubject) {
            const alt = state.currentSequence.initial.alternative_subject;
            if (emailSubjectInput && alt) emailSubjectInput.value = alt;
            if (abSubjectToggleBtn) abSubjectToggleBtn.textContent = 'Use Primary Subject';
            if (typeof window.showToast === 'function') window.showToast('Switched to A/B test subject line.');
        } else {
            const prim = state.currentSequence.initial.subject;
            if (emailSubjectInput && prim) emailSubjectInput.value = prim;
            if (abSubjectToggleBtn) abSubjectToggleBtn.textContent = 'Use A/B Subject';
            if (typeof window.showToast === 'function') window.showToast('Switched back to primary subject line.');
        }
    }

    function deterministicClientOutreach(name, company, role, website, goal, tone, cta) {
        const pName = name || '[Recipient Name]';
        const firstName = String(pName).trim().split(/\s+/)[0] || pName;
        const pComp = company || '[Company]';
        const pCta = cta || 'Book a 15-minute intro call';
        const offer = (goal || '[Your offer]').trim();
        const senderName = senderNameInput?.value?.trim() || '[Your Name]';
        const senderCompany = senderCompanyInput?.value?.trim() || '';
        const senderAddress = senderAddressInput?.value?.trim() || '';
        const signature = ['Best regards,', senderName, senderCompany, senderAddress].filter(Boolean).join('\n');
        const optOut = 'If this is not relevant, reply "unsubscribe" and I will not contact you again.';
        const subject1 = `Quick question for ${pComp}`;
        return {
            initial: {
                subject: subject1,
                alternative_subject: `Idea for ${firstName} at ${pComp}`,
                body: `Hi ${firstName},\n\n${role ? `I am reaching out because of your role as ${role} at ${pComp}.` : `I am reaching out to ${pComp} directly.`}\n\n${offer}\n\n${pCta} — would a short conversation this week work?\n\n${signature}\n\n${optOut}`
            },
            followup_1: {
                subject: `Re: ${subject1}`,
                body: `Hi ${firstName},\n\nFollowing up on my previous note. In short: ${offer}\n\n${pCta} — happy to keep it brief.\n\n${signature}\n\n${optOut}`
            },
            followup_2: {
                subject: 'Should I close the loop?',
                body: `Hi ${firstName},\n\nI will pause here so I do not fill your inbox. If ${pComp} looks at this later, feel free to reply.\n\n${signature}\n\n${optOut}`
            }
        };
    }

    // Generate 3-Step Sequence Submit
    async function handleGenerateSubmit(e) {
        e.preventDefault();
        if (state.requestInFlight) return;

        const valueProp = valuePropInput?.value?.trim() || '';
        if (!valueProp) {
            setStatus('Please describe your offer or value proposition.', 'error');
            valuePropInput?.focus();
            return;
        }

        if (complianceCheck && !complianceCheck.checked) {
            setStatus('Please confirm the anti-spam & permission-based outreach compliance checkbox before generating.', 'error');
            complianceCheck.focus();
            if (typeof window.showToast === 'function') {
                window.showToast('Please confirm lawful anti-spam compliance (CAN-SPAM / GDPR / opt-in contacts) first.');
            }
            return;
        }

        state.requestInFlight = true;
        if (generateBtn) {
            generateBtn.disabled = true;
            generateBtn.innerHTML = '<i class="fas fa-circle-notch fa-spin"></i> <span>Drafting 3-Step Sequence…</span>';
        }
        setStatus('AI analyzing recipient context and drafting personalized 3-step email sequence…', 'loading');

        const session = await getSession();
        if (!session?.user?.id) {
            // Sign-in required tool: no free local generation bypass.
            state.requestInFlight = false;
            if (generateBtn) {
                generateBtn.disabled = false;
                generateBtn.innerHTML = '<i class="fas fa-wand-magic-sparkles"></i> <span>Generate 3-Step Sequence</span>';
            }
            setStatus('Please sign in to generate outreach sequences. Free accounts include 100 welcome credits.', 'error');
            if (typeof window.openAuthModal === 'function') window.openAuthModal('signup');
            else if (typeof window.openLogin === 'function') window.openLogin();
            return;
        }
        if (!recipientNameInput?.value?.trim()) {
            state.requestInFlight = false;
            if (generateBtn) { generateBtn.disabled = false; generateBtn.innerHTML = '<i class="fas fa-wand-magic-sparkles"></i> <span>Generate 3-Step Sequence</span>'; }
            setStatus('Please enter the recipient name.', 'error');
            recipientNameInput?.focus();
            return;
        }
        if (window.JEVEXA_CONNECTIVITY?.isOnline() === false || (typeof navigator !== 'undefined' && !navigator.onLine)) {
            state.requestInFlight = false;
            if (generateBtn) { generateBtn.disabled = false; generateBtn.innerHTML = '<i class="fas fa-wand-magic-sparkles"></i> <span>Generate 3-Step Sequence</span>'; }
            setStatus('You are currently offline. Reconnect to generate — no draft was created and no credits were charged.', 'error');
            return;
        }

        const requestId = generateUuid();

        const payload = {
            lead_id: state.linkedLead?.id || leadSelect?.value || null,
            recipient_name: recipientNameInput?.value?.trim() || '',
            recipient_email: recipientEmailInput?.value?.trim() || null,
            company: companyInput?.value?.trim() || null,
            role: roleInput?.value?.trim() || null,
            website: websiteInput?.value?.trim() || null,
            goal: valueProp,
            tone: toneSelect?.value || 'professional',
            call_to_action: ctaSelect?.value || 'Book a 15-minute intro call',
            personalization_depth: depthSelect?.value || 'standard',
            language: languageSelect?.value || 'auto',
            length: lengthSelect?.value || 'standard',
            sender_name: senderNameInput?.value?.trim() || null,
            sender_company: senderCompanyInput?.value?.trim() || null,
            sender_address: senderAddressInput?.value?.trim() || null,
            compliance_confirmed: complianceCheck ? Boolean(complianceCheck.checked) : false,
            requestId
        };

        const outreachController = new AbortController();
        const outreachTimeoutId = setTimeout(() => outreachController.abort(), 35000);
        const outreachPreview = document.querySelector('#outreachWorkspace .outreach-pane-preview');
        try {
            const res = await fetch('/api/outreach/generate', {
                method: 'POST',
                signal: outreachController.signal,
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${session.access_token}`,
                    'Idempotency-Key': requestId
                },
                body: JSON.stringify(payload)
            });

            const data = await res.json().catch(() => ({}));
            if (!res.ok && data?.code === 'persist_failed' && data.sequence) {
                state.currentSequence = data.sequence;
                state.currentSequenceId = null;
                state.useAlternativeSubject = false;
                updateSequenceStatusPill('Draft');
                switchStep(1);
                setStatus(data.error, 'error');
                setSaveStatus('Not saved yet — use Save Draft to retry.');
                window.showToast?.('Draft generated but not saved. Copy it or use Save Draft.');
                return;
            }
            if (!res.ok) {
                if (res.status === 402) {
                    if (typeof window.JEVEXA_SHOW_UPGRADE_MODAL === 'function') {
                        window.JEVEXA_SHOW_UPGRADE_MODAL('Pro', 'Email & Outreach AI credits');
                    }
                }
                const err = new Error(data?.error || 'Sequence generation failed.');
                err.status = res.status;
                err.unconfirmedSettlement = data?.unconfirmedSettlement === true;
                throw err;
            }

            window.JEVEXA_CONNECTIVITY?.reportSuccess?.();
            state.currentSequence = data.sequence;
            state.currentSequenceId = data.sequence_id || null;
            state.useAlternativeSubject = false;
            const usage = window.JEVEXA_EXTRACT_CREDIT_USAGE?.(data);
            const outreachCharged = usage?.used ?? (Number.isFinite(data.charged_credits) ? data.charged_credits : (Number.isFinite(data.credits_used) ? data.credits_used : null));
            const outreachRemaining = usage?.remaining ?? data.remaining_credits;
            window.JEVEXA_RENDER_USED_CREDITS_FOOTER?.(outreachPreview, outreachCharged, {
                id: 'outreachCreditReceipt',
                remaining: outreachRemaining,
                allowZero: true,
                tier: usage?.tier || data.tier
            });

            // Immediately update credits in UI
            if (typeof outreachRemaining === 'number') {
                if (typeof window.JEVEXA_UPDATE_CREDIT_BALANCE === 'function') {
                    window.JEVEXA_UPDATE_CREDIT_BALANCE(outreachRemaining);
                }
                if (typeof window.JEVEXA_SYNC_WORKSPACE_CREDITS === 'function') {
                    window.JEVEXA_SYNC_WORKSPACE_CREDITS();
                }
            }

            updateSequenceStatusPill('Draft');
            switchStep(1);
            const engineLabel = window.JEVEXA_SANITIZE_ENGINE_NAME?.(usage?.tier || data.tier || 'Jevexa Fast') || 'Jevexa Fast';
            const costText = outreachCharged !== null && outreachRemaining !== undefined
                ? ` (${engineLabel}   Used credit: ${outreachCharged}   Remaining credit: ${outreachRemaining})`
                : (outreachCharged ? ` (${engineLabel}   Used credit: ${outreachCharged})` : '');
            setStatus(data.generation_mode === 'deterministic'
                ? `Template draft generated (AI unavailable — deterministic fallback, 0 credits). Review before sending.${costText}`
                : `3-step outreach sequence generated successfully!${costText}`, 'success');
            setSaveStatus('Saved to your account. Edits autosave.');
            await loadSavedSequences();

            if (typeof window.showToast === 'function') {
                window.showToast(data.generation_mode === 'deterministic'
                    ? 'Template draft ready (not AI). Review before sending.'
                    : 'Outreach sequence generated! Ready to review and send.');
            }
        } catch (err) {
            if (err?.unconfirmedSettlement || (err?.status && err.status >= 400 && err.status < 500)) {
                window.JEVEXA_CLEAR_USED_CREDITS_FOOTER?.(outreachPreview, 'outreachCreditReceipt');
                setStatus(err.message || 'Sequence generation failed.', 'error');
                if (typeof window.showToast === 'function') {
                    window.showToast(err.message || 'Sequence generation failed.');
                }
                return;
            }
            window.JEVEXA_CLEAR_USED_CREDITS_FOOTER?.(outreachPreview, 'outreachCreditReceipt');
            setStatus('Generation could not be confirmed. No local draft was substituted; check your credit history and saved campaigns before retrying.', 'error');
            window.showToast?.('Generation unconfirmed — check credit history before retrying.');
        } finally {
            clearTimeout(outreachTimeoutId);
            state.requestInFlight = false;
            if (generateBtn) {
                generateBtn.disabled = false;
                generateBtn.innerHTML = '<i class="fas fa-wand-magic-sparkles"></i> <span>Generate 3-Step Sequence</span>';
            }
        }
    }

    function setSaveStatus(msg) {
        if (saveStatusEl) saveStatusEl.textContent = msg;
    }

    function mergeVariables(text) {
        const recipient = recipientNameInput?.value?.trim() || '';
        const values = {
            first_name: recipient.split(/\s+/)[0] || '',
            recipient_name: recipient,
            company: companyInput?.value?.trim() || '',
            job_title: roleInput?.value?.trim() || '',
            sender_name: senderNameInput?.value?.trim() || '',
            sender_company: senderCompanyInput?.value?.trim() || ''
        };
        return String(text || '').replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (match, key) =>
            Object.hasOwn(values, key) && values[key] ? values[key] : match);
    }
    function unresolvedVariables(text) {
        return [...String(text || '').matchAll(/\{\{\s*([a-z_]+)\s*\}\}/g)].map(m => m[1]);
    }
    function guardUnresolved(subject, body) {
        const missing = [...new Set([...unresolvedVariables(mergeVariables(subject)), ...unresolvedVariables(mergeVariables(body))])];
        if (missing.length) {
            setStatus(`Fill these merge variables before sending: ${missing.map(m => '{{' + m + '}}').join(', ')}`, 'error');
            window.showToast?.('Unresolved merge variables — fill them before sending.');
            return false;
        }
        return true;
    }

    function sequencePayload() {
        const seq = state.currentSequence;
        if (!seq) return null;
        return {
            lead_id: state.linkedLead?.id || leadSelect?.value || null,
            recipient_name: recipientNameInput?.value?.trim() || null,
            recipient_email: recipientEmailInput?.value?.trim() || null,
            company: companyInput?.value?.trim() || null,
            role: roleInput?.value?.trim() || null,
            website: websiteInput?.value?.trim() || null,
            goal: valuePropInput?.value?.trim() || null,
            tone: toneSelect?.value || 'professional',
            call_to_action: ctaSelect?.value || null,
            personalization_depth: depthSelect?.value || 'standard',
            language: languageSelect?.value || 'auto',
            length: lengthSelect?.value || 'standard',
            sender_name: senderNameInput?.value?.trim() || null,
            sender_company: senderCompanyInput?.value?.trim() || null,
            sender_address: senderAddressInput?.value?.trim() || null,
            campaign_name: campaignNameInput?.value?.trim() || null,
            initial_subject: seq.initial?.subject || '',
            alternative_subject: seq.initial?.alternative_subject || null,
            initial_body: seq.initial?.body || '',
            followup_1_subject: seq.followup_1?.subject || '',
            followup_1_body: seq.followup_1?.body || '',
            followup_2_subject: seq.followup_2?.subject || '',
            followup_2_body: seq.followup_2?.body || ''
        };
    }

    let autosaveTimer = null;
    let autosaveInFlight = false;
    function scheduleAutosave() {
        if (!state.currentSequence) return;
        setSaveStatus(state.currentSequenceId ? 'Unsaved edits…' : 'Not saved yet — use Save Draft.');
        clearTimeout(autosaveTimer);
        autosaveTimer = setTimeout(() => { void saveSequenceEdits({ quiet: true }); }, 900);
    }
    async function saveSequenceEdits({ quiet = false } = {}) {
        if (!state.currentSequence || autosaveInFlight) return false;
        const session = await getSession();
        if (!session?.user?.id) {
            if (!quiet) setStatus('Sign in to save this draft.', 'error');
            return false;
        }
        const payload = sequencePayload();
        if (!payload?.initial_body) return false;
        autosaveInFlight = true;
        setSaveStatus('Saving…');
        try {
            const isNew = !state.currentSequenceId;
            const res = await fetch('/api/outreach/sequences', {
                method: isNew ? 'POST' : 'PATCH',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.access_token}` },
                body: JSON.stringify(isNew ? payload : { id: state.currentSequenceId, ...payload })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data.ok) throw new Error(data.error || 'Save failed.');
            if (data.sequence?.id) state.currentSequenceId = data.sequence.id;
            setSaveStatus(data.full_persistence === false
                ? 'Saved (core fields). Full persistence activates after the database upgrade.'
                : `Saved ${regionalTime(new Date(), { hour: '2-digit', minute: '2-digit' })}. Edits autosave.`);
            if (!quiet) window.showToast?.('Draft saved.');
            void loadSavedSequences();
            return true;
        } catch (err) {
            setSaveStatus('Save failed — edits are still in the editor. Use Save Draft to retry.');
            if (!quiet) setStatus(err.message || 'Save failed.', 'error');
            return false;
        } finally {
            autosaveInFlight = false;
        }
    }

    async function duplicateCurrentSequence() {
        if (!state.currentSequenceId) {
            window.showToast?.('Save this draft first, then duplicate it.');
            return;
        }
        const session = await getSession();
        if (!session?.user?.id) return;
        try {
            const res = await fetch('/api/outreach/sequences', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.access_token}` },
                body: JSON.stringify({ duplicate_id: state.currentSequenceId })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data.ok) throw new Error(data.error || 'Duplicate failed.');
            window.showToast?.('Campaign duplicated.');
            await loadSavedSequences();
        } catch (err) {
            setStatus(err.message || 'Duplicate failed.', 'error');
        }
    }

    async function archiveCurrentSequence() {
        if (!state.currentSequenceId) {
            window.showToast?.('Save this draft first, then archive it.');
            return;
        }
        const session = await getSession();
        if (!session?.user?.id) return;
        try {
            const res = await fetch('/api/outreach/sequences', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.access_token}` },
                body: JSON.stringify({ id: state.currentSequenceId, archive: true })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data.ok) throw new Error(data.error || 'Archive failed.');
            if (data.full_persistence === false) {
                window.showToast?.('Archive needs the database upgrade; campaign was not archived.');
                return;
            }
            setSaveStatus('Campaign archived.');
            window.showToast?.('Campaign archived.');
            await loadSavedSequences();
        } catch (err) {
            setStatus(err.message || 'Archive failed.', 'error');
        }
    }

    async function addSuppression() {
        const email = suppressEmailInput?.value?.trim().toLowerCase() || '';
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
            setStatus('Enter a valid email for the do-not-contact list.', 'error');
            return;
        }
        const session = await getSession();
        if (!session?.user?.id) {
            setStatus('Sign in to manage your do-not-contact list.', 'error');
            return;
        }
        try {
            const res = await fetch('/api/outreach/suppressions', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.access_token}` },
                body: JSON.stringify({ email, reason: 'manual' })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data.ok) throw new Error(data.error || 'Could not add suppression.');
            if (suppressEmailInput) suppressEmailInput.value = '';
            window.showToast?.(`${email} added to your do-not-contact list.`);
            setStatus(`${email} will be blocked from future generation.`, 'success');
        } catch (err) {
            setStatus(err.message || 'Could not add suppression.', 'error');
        }
    }

    const OUTREACH_TEMPLATES = {
        intro: {
            goal: 'We help teams like {{company}} save time on repetitive manual work. Happy to share a short, practical walkthrough tailored to your current process.',
            cta: 'Book a 15-minute intro call', tone: 'professional'
        },
        audit: {
            goal: 'We offer a free, no-obligation audit of your current workflow and share concrete findings you can use whether or not we work together.',
            cta: 'Request a free personalized audit / demo', tone: 'consultative'
        },
        followup: {
            goal: 'Following up briefly: if improving this workflow is on your roadmap this quarter, a short conversation could help you compare options with real numbers from your own process.',
            cta: 'Quick reply with your thoughts', tone: 'friendly'
        }
    };
    function applyTemplate(key) {
        const tpl = OUTREACH_TEMPLATES[key];
        if (!tpl) return;
        if (valuePropInput) valuePropInput.value = tpl.goal;
        if (ctaSelect) ctaSelect.value = tpl.cta;
        if (toneSelect) toneSelect.value = tpl.tone;
        setStatus('Template applied — edit the offer so it is true for your business before generating.', 'info');
    }

    // 1-Click Open in Gmail
    function handleOpenInGmail() {
        const to = recipientEmailInput?.value?.trim() || '';
        const subject = mergeVariables(emailSubjectInput?.value?.trim() || '');
        const body = mergeVariables(emailBodyInput?.value || '');
        if (!state.currentSequence || !subject || !body.trim()) {
            setStatus('Generate or load a sequence first.', 'error');
            return;
        }
        if (to && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(to)) {
            setStatus('Recipient email format is invalid.', 'error');
            recipientEmailInput?.focus();
            return;
        }
        if (!guardUnresolved(subject, body)) return;

        const gmailUrl = `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(to)}&su=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
        const fallbackMailto = `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;

        const win = window.open(gmailUrl, '_blank', 'noopener,noreferrer');
        if (!win || win.closed || typeof win.closed === 'undefined') {
            window.location.href = fallbackMailto;
            if (typeof window.showToast === 'function') {
                window.showToast('Opened email client.');
            }
        } else {
            if (typeof window.showToast === 'function') {
                window.showToast('Opened Gmail web compose draft in a new tab (review & send manually).');
            }
        }

        updateSequenceStatus('Opened in Gmail');
    }

    // Copy to Clipboard
    async function handleCopyEmail() {
        const subject = mergeVariables(emailSubjectInput?.value?.trim() || '');
        const body = mergeVariables(emailBodyInput?.value || '');
        if (!subject || !body.trim()) {
            setStatus('Generate or load a sequence first.', 'error');
            return;
        }
        if (!guardUnresolved(subject, body)) return;
        const fullText = `Subject: ${subject}\n\n${body}`;

        if (typeof window.JEVEXA_COPY_TO_CLIPBOARD === 'function') {
            await window.JEVEXA_COPY_TO_CLIPBOARD(fullText, {
                button: copyEmailBtn,
                copiedHtml: '<i class="fas fa-check"></i> Copied!',
                toastMessage: 'Subject and email body copied to clipboard'
            });
            return;
        }
        try {
            await navigator.clipboard.writeText(fullText);
            window.showToast?.('Subject and email body copied to clipboard');
        } catch {
            const ta = document.createElement('textarea');
            ta.value = fullText;
            ta.setAttribute('readonly', '');
            ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0;pointer-events:none;';
            document.body.appendChild(ta);
            ta.select();
            try { document.execCommand('copy'); } catch (_) {}
            ta.remove();
            window.showToast?.('Copied to clipboard');
        }
    }

    // Mark as Sent & Sync CRM
    async function handleSyncCrm() {
        const session = await getSession();
        if (!session?.user?.id) {
            if (typeof window.openAuthModal === 'function') window.openAuthModal('signup');
            return;
        }

        const confirmed = typeof window.JEVEXA_CONFIRM === 'function'
            ? await window.JEVEXA_CONFIRM({
                title: 'Did you send this yourself?',
                message: 'JEVEXA never sends email automatically. Only confirm if you personally sent this email from your own mailbox. The CRM contact will move to Active with a 3-day follow-up.',
                confirmText: 'Yes, I sent it myself',
                iconClass: 'fa-paper-plane'
            }) : false;
        if (!confirmed) return;
        const leadId = state.linkedLead?.id || leadSelect?.value || null;
        const saved = await updateSequenceStatus('Sent', leadId);
        if (saved) {
            setStatus(leadId ? 'Recorded as sent by you. Contact follow-up and activity are saved.' : 'Recorded as sent by you.', 'success');
            window.JEVEXA_CRM?.fetchContacts?.();
        }
    }

    async function updateSequenceStatus(newStatus, leadId = null) {
        const id = state.currentSequenceId;
        const session = await getSession();
        if (!session?.user?.id || !id) {
            setStatus('Save this sequence to your account to update its status.', 'info');
            return false;
        }
        try {
            const response = await fetch('/api/outreach/sequences', {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
                body: JSON.stringify({ id, status: newStatus, sync_crm: Boolean(leadId), lead_id: leadId, manual_send_confirmed: newStatus === 'Sent' })
            });
            const result = await response.json();
            if (!response.ok || !result.ok) throw new Error(result.error || 'Could not save sequence status.');
            if (state.currentSequenceId === id) updateSequenceStatusPill(newStatus);
            const saved = state.savedSequences.find(sequence => sequence.id === id);
            if (saved) saved.status = newStatus;
            renderSavedSequencesList();
            return true;
        } catch (error) {
            setStatus(error.message || 'Could not confirm the sequence update.', 'error');
            return false;
        }
    }

    function updateSequenceStatusPill(status) {
        if (!sequenceStatusPill) return;
        sequenceStatusPill.textContent = status;
        sequenceStatusPill.className = `crm-stage-pill stage-${status.toLowerCase().replace(/\s+/g, '-')}`;
    }

    // History Drawer - Strict open/close state handling
    function openHistoryDrawer() {
        loadSavedSequences();
        if (historyDrawer) {
            historyDrawer.hidden = false;
            historyDrawer.removeAttribute('hidden');
            historyDrawer.classList.add('open');
            historyDrawer.setAttribute('aria-hidden', 'false');
        }
        if (historyBackdrop) {
            historyBackdrop.hidden = false;
            historyBackdrop.removeAttribute('hidden');
            historyBackdrop.classList.add('open');
            historyBackdrop.setAttribute('aria-hidden', 'false');
        }
    }

    function closeHistoryDrawer() {
        if (historyDrawer) {
            historyDrawer.classList.remove('open');
            historyDrawer.setAttribute('aria-hidden', 'true');
            historyDrawer.setAttribute('hidden', '');
            historyDrawer.hidden = true;
        }
        if (historyBackdrop) {
            historyBackdrop.classList.remove('open');
            historyBackdrop.setAttribute('aria-hidden', 'true');
            historyBackdrop.setAttribute('hidden', '');
            historyBackdrop.hidden = true;
        }
    }

    // Event Bindings
    // D8: init guard — re-running init must never double-bind handlers.
    let eventsInitialized = false;
    function initEvents() {
        if (eventsInitialized) return;
        eventsInitialized = true;
        // Ensure starting closed
        closeHistoryDrawer();

        // M9: script.js is the single owner of Back/Close navigation
        // (returnToStudio); this module only cleans up its own drawer.
        bindSafe(backBtn, 'click', () => {
            closeHistoryDrawer();
        });
        bindSafe(closeBtn, 'click', () => {
            closeHistoryDrawer();
        });

        bindSafe(form, 'submit', handleGenerateSubmit);

        // Lead selector change
        bindSafe(leadSelect, 'change', (e) => {
            handleLeadSelection(e.target.value);
        });

        // Step tabs
        bindSafe(tabStep1, 'click', () => switchStep(1));
        bindSafe(tabStep2, 'click', () => switchStep(2));
        bindSafe(tabStep3, 'click', () => switchStep(3));

        // A/B Subject toggle
        bindSafe(abSubjectToggleBtn, 'click', toggleAbSubject);

        // Actions
        bindSafe(openGmailBtn, 'click', handleOpenInGmail);
        bindSafe(copyEmailBtn, 'click', handleCopyEmail);
        bindSafe(syncCrmBtn, 'click', handleSyncCrm);
        if (exportSeqBtn) bindSafe(exportSeqBtn, 'click', exportSequenceMarkdown);

        // History Drawer
        bindSafe(historyBtn, 'click', openHistoryDrawer);
        bindSafe(historyCloseBtn, 'click', closeHistoryDrawer);
        bindSafe(historyBackdrop, 'click', closeHistoryDrawer);

        // Escape key to close drawer safely with event propagation stopped
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' || e.key === 'Esc') {
                const isDrawerOpen = historyDrawer && (!historyDrawer.hidden || historyDrawer.classList.contains('open'));
                if (isDrawerOpen) {
                    e.preventDefault();
                    e.stopImmediatePropagation();
                    closeHistoryDrawer();
                }
            }
        });

        bindSafe(suppressBtn, 'click', addSuppression);
        bindSafe(templateSelect, 'change', () => applyTemplate(templateSelect.value));
        // Injected flagship actions next to Export.
        if (exportSeqBtn && !document.getElementById('outreachSaveDraftBtn')) {
            const bar = exportSeqBtn.parentNode;
            const mkBtn = (id, label, handler) => {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.id = id;
                btn.className = 'btn btn-outline';
                btn.innerHTML = `<span>${label}</span>`;
                btn.addEventListener('click', handler);
                bar.appendChild(btn);
                return btn;
            };
            mkBtn('outreachSaveDraftBtn', 'Save Draft', () => saveSequenceEdits());
            mkBtn('outreachDuplicateBtn', 'Duplicate', duplicateCurrentSequence);
            mkBtn('outreachArchiveBtn', 'Archive', archiveCurrentSequence);
            mkBtn('outreachCopyAllBtn', 'Copy All Steps', async () => {
                if (!state.currentSequence) { setStatus('Generate or load a sequence first.', 'error'); return; }
                const seq = state.currentSequence;
                const text = [seq.initial, seq.followup_1, seq.followup_2]
                    .map((step, i) => `Step ${i + 1}\nSubject: ${mergeVariables(step?.subject || '')}\n\n${mergeVariables(step?.body || '')}`)
                    .join('\n\n---\n\n');
                if (!guardUnresolved('', text)) return;
                try { await navigator.clipboard.writeText(text); window.showToast?.('All 3 steps copied.'); }
                catch (_) { window.showToast?.('Copy failed — use Export instead.'); }
            });
            mkBtn('outreachExportEmlBtn', 'Export .eml', () => {
                if (!state.currentSequence) { setStatus('Generate or load a sequence first.', 'error'); return; }
                const subject = mergeVariables(emailSubjectInput?.value?.trim() || '');
                const body = mergeVariables(emailBodyInput?.value || '');
                if (!guardUnresolved(subject, body)) return;
                const eml = `To: ${recipientEmailInput?.value?.trim() || ''}\r\nSubject: ${subject}\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n${body}`;
                const blob = new Blob([eml], { type: 'message/rfc822' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = 'jevexa-outreach-draft.eml';
                document.body.appendChild(a);
                a.click();
                a.remove();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
            });
        }

        // Update active sequence fields when user types in inputs
        if (emailSubjectInput) {
            emailSubjectInput.addEventListener('input', () => {
                if (!state.currentSequence) return;
                if (state.activeStep === 1) {
                    if (state.useAlternativeSubject) state.currentSequence.initial.alternative_subject = emailSubjectInput.value;
                    else state.currentSequence.initial.subject = emailSubjectInput.value;
                }
                else if (state.activeStep === 2) state.currentSequence.followup_1.subject = emailSubjectInput.value;
                else state.currentSequence.followup_2.subject = emailSubjectInput.value;
                scheduleAutosave();
            });
        }
        if (emailBodyInput) {
            emailBodyInput.addEventListener('input', () => {
                if (!state.currentSequence) return;
                if (state.activeStep === 1) state.currentSequence.initial.body = emailBodyInput.value;
                else if (state.activeStep === 2) state.currentSequence.followup_1.body = emailBodyInput.value;
                else state.currentSequence.followup_2.body = emailBodyInput.value;
                scheduleAutosave();
            });
        }
    }

    function exportSequenceMarkdown() {
        if (!state.currentSequence) {
            window.showToast?.('Please generate a sequence first.');
            return;
        }
        const pName = recipientNameInput?.value?.trim() || 'Prospect';
        const pComp = companyInput?.value?.trim() || 'Company';
        const seq = state.currentSequence;
        const md = `# JEVEXA OUTREACH SEQUENCE\nProspect: ${pName} (${pComp})\nExported: ${new Date().toISOString()}\n\n---\n\n## Step 1: Initial Outreach Email\n**Subject:** ${seq.initial?.subject || ''}\n${seq.initial?.alternative_subject ? `**Alternative Subject (A/B Test):** ${seq.initial.alternative_subject}\n` : ''}\n${seq.initial?.body || ''}\n\n---\n\n## Step 2: Day 3 Follow-up\n**Subject:** ${seq.followup_1?.subject || `Re: ${seq.initial?.subject || ''}`}\n\n${seq.followup_1?.body || ''}\n\n---\n\n## Step 3: Day 7 Breakup Email\n**Subject:** ${seq.followup_2?.subject || 'Final Check-In'}\n\n${seq.followup_2?.body || ''}\n`;
        const exportFilename = `Jevexa_Outreach_Sequence_${pName.replace(/\s+/g, '_')}.md`;
        const blob = new Blob([md], { type: 'text/markdown;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = exportFilename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        void window.JEVEXA_ARCHIVE_EXPORT?.(exportFilename, md, 'text/markdown', 'outreach_ai');
        window.showToast?.('3-step sequence exported as Markdown file!');
    }

    // Public API
    window.JEVEXA_OUTREACH = {
        init: () => {
            loadCrmLeads();
            loadSavedSequences();
        },
        loadCrmLeads,
        loadSavedSequences,
        prefillLead: prefillLead,
        openWithLead: prefillLead,
        switchStep,
        exportSequence: exportSequenceMarkdown,
        openHistoryDrawer,
        closeHistoryDrawer,
        getSequences: () => state.savedSequences,
        getCurrentSequence: () => state.currentSequence,
        resetOnLogout: () => {
            state.savedSequences = [];
            state.crmLeads = [];
            state.linkedLead = null;
            state.currentSequenceId = null;
            state.useAlternativeSubject = false;
            state.requestInFlight = false;
            state.currentSequence = JSON.parse(JSON.stringify(DEFAULT_SEQUENCE));
            try {
                // Clear every scoped cache key, not just the unscoped one,
                // so no campaign PII survives logout on a shared device.
                for (let i = sessionStorage.length - 1; i >= 0; i--) {
                    const key = sessionStorage.key(i);
                    if (key && key.startsWith('jevexa_outreach_sequences_cache')) sessionStorage.removeItem(key);
                }
                localStorage.removeItem('jevexa_cached_outreach_sequences');
            } catch (_) {}
            window.JEVEXA_CLEAR_USED_CREDITS_FOOTER?.(document.querySelector('#outreachWorkspace .outreach-pane-preview'), 'outreachCreditReceipt');
            if (leadSelect) leadSelect.innerHTML = '<option value="">-- Manual Entry Mode --</option>';
            if (recipientNameInput) recipientNameInput.value = '';
            if (recipientEmailInput) recipientEmailInput.value = '';
            if (companyInput) companyInput.value = '';
            if (roleInput) roleInput.value = '';
            if (websiteInput) websiteInput.value = '';
            if (valuePropInput) valuePropInput.value = '';
            if (senderNameInput) senderNameInput.value = '';
            if (senderCompanyInput) senderCompanyInput.value = '';
            if (senderAddressInput) senderAddressInput.value = '';
            setSaveStatus('');
            if (complianceCheck) complianceCheck.checked = false;
            closeHistoryDrawer();
            renderSavedSequencesList();
            switchStep(1);
        }
    };

    const DEFAULT_SEQUENCE = {
        initial: { subject: '', alternative_subject: '', body: '' },
        followup_1: { day: 'Day 3', subject: '', body: '' },
        followup_2: { day: 'Day 7', subject: '', body: '' }
    };

    function checkAutoMount() {
        loadCachedSequences();
        initEvents();
        loadCrmLeads();
        if (!state.currentSequence) {
            state.currentSequence = JSON.parse(JSON.stringify(DEFAULT_SEQUENCE));
            switchStep(1);
            setSaveStatus('Fill recipient + offer, confirm compliance, then Generate. Drafts are never sent automatically.');
        }
        if (workspace && (!workspace.hidden || workspace.classList.contains('open') || window.location.pathname.startsWith('/tools/outreach') || window.location.pathname === '/tools/email-outreach')) {
            loadSavedSequences();
        }
        window.dispatchEvent(new CustomEvent('outreach:ready'));
        document.dispatchEvent(new CustomEvent('outreach:ready'));
    }

    window.addEventListener('jevexa:auth-changed', event => {
        const next = event.detail?.user?.id || 'guest';
        if (next === workspaceOwner) return;
        workspaceOwner = next;
        window.JEVEXA_OUTREACH.resetOnLogout();
        loadCachedSequences();
        if (next !== 'guest') void loadSavedSequences();
    });

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', checkAutoMount);
    } else {
        checkAutoMount();
    }
})();
