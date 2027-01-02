/**
 * JEVEXA AI Studio - Mini CRM Workspace Controller
 * Handles internal workspace contacts, Kanban board, table view, CSV import/export,
 * 50-contact free tier enforcement, contact detail drawer, activity timeline,
 * and token-metered AI Workspace Summary & Priority indexing with real-time balance sync.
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

    // D8: shared status/error surface (script.js helper, toast fallback).
    const surfaceError = (message) => {
        if (typeof window.JEVEXA_SURFACE_TOOL_STATUS === 'function') {
            window.JEVEXA_SURFACE_TOOL_STATUS(null, message, 'error', { toast: true });
        } else if (typeof window.showToast === 'function') {
            window.showToast(message);
        }
    };

    // Helper: normalize external website links safely without allowing unsafe URI schemes
    function normalizeExternalUrl(rawUrl) {
        const trimmed = String(rawUrl || '').trim();
        if (!trimmed) return '';
        if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) && !/^https?:\/\//i.test(trimmed)) {
            return '';
        }
        return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    }

    // Helper: RFC4122 v4 UUID generator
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

    const STAGES = ['Inbox', 'Active', 'In Review', 'Priority', 'Completed', 'Archived'];
    const CACHE_KEY = 'jevexa_crm_contacts_cache';

    function stageCssClass(stage) {
        return String(stage || 'Inbox').toLowerCase().replace(/\s+/g, '-');
    }

    // State
    const state = {
        currentUserId: null,
        contacts: [],
        activities: {}, // contactId -> array of activities
        activeView: 'kanban', // 'kanban' | 'table'
        selectedContactId: null,
        userPlan: 'free',
        searchQuery: '',
        filterStage: 'all',
        filterScore: 'all',
        filterReminder: 'all',
        sortBy: 'newest',
        tablePage: 1,
        bulkSelected: new Set(),
        totalContacts: null,
        editingNoteId: null,
        maxFreeContacts: 50,
        isAiScoring: false,
        isLoadingContacts: false
    };

    // DOM Elements
    const workspace = document.getElementById('crmWorkspace');
    const backBtn = document.getElementById('crmBackToStudio');
    const closeBtn = document.getElementById('crmWorkspaceClose');
    const viewKanbanBtn = document.getElementById('crmViewKanban');
    const viewTableBtn = document.getElementById('crmViewTable');
    const kanbanContainer = document.getElementById('crmKanbanContainer');
    const tableContainer = document.getElementById('crmTableContainer');
    const searchInput = document.getElementById('crmSearchInput');
    const stageFilter = document.getElementById('crmFilterStage');
    const scoreFilter = document.getElementById('crmFilterScore');
    const sortSelect = document.getElementById('crmSortSelect');
    const reminderFilter = document.getElementById('crmFilterReminder');
    const addContactBtn = document.getElementById('crmAddContactBtn');
    const importCsvBtn = document.getElementById('crmImportCsvBtn');
    const csvFileInput = document.getElementById('crmCsvFileInput');
    const exportCsvBtn = document.getElementById('crmExportCsvBtn');

    // Metrics elements
    const metricTotalContacts = document.getElementById('crmMetricTotalContacts');
    const metricScopeVal = document.getElementById('crmMetricScopeVal');
    const metricActiveCount = document.getElementById('crmMetricActiveCount');
    const metricAvgScore = document.getElementById('crmMetricAvgScore');
    const freeTierBar = document.getElementById('crmFreeTierBar');
    const freeTierProgress = document.getElementById('crmFreeTierProgress');
    const freeTierText = document.getElementById('crmFreeTierText');
    const freeTierUpgradeBtn = document.getElementById('crmFreeTierUpgradeBtn');

    // Modal elements
    const contactModal = document.getElementById('crmContactModal');
    const contactForm = document.getElementById('crmContactForm');
    const contactModalTitle = document.getElementById('crmContactModalTitle');
    const contactModalCloseBtn = document.getElementById('crmContactModalClose');
    const contactModalCancelBtn = document.getElementById('crmContactModalCancel');
    const contactIdInput = document.getElementById('crmContactId');
    const contactNameInput = document.getElementById('crmContactName');
    const contactEmailInput = document.getElementById('crmContactEmail');
    const contactPhoneInput = document.getElementById('crmContactPhone');
    const contactCompanyInput = document.getElementById('crmContactCompany');
    const contactRoleInput = document.getElementById('crmContactRole');
    const contactWebsiteInput = document.getElementById('crmContactWebsite');
    const contactValueInput = document.getElementById('crmContactValue');
    const contactStageInput = document.getElementById('crmContactStage');
    const contactReminderInput = document.getElementById('crmContactReminder');
    const contactNotesInput = document.getElementById('crmContactNotes');
    const contactTagsInput = document.getElementById('crmContactTags');
    const contactSourceInput = document.getElementById('crmContactSource');

    // Drawer elements
    const contactDrawer = document.getElementById('crmContactDrawer');
    const drawerBackdrop = document.getElementById('crmDrawerBackdrop');
    const drawerCloseBtn = document.getElementById('crmDrawerClose');
    const drawerContactName = document.getElementById('crmDrawerContactName');
    const drawerContactRoleCompany = document.getElementById('crmDrawerContactRoleCompany');
    const drawerContactStageBadge = document.getElementById('crmDrawerContactStageBadge');
    const drawerEmail = document.getElementById('crmDrawerEmail');
    const drawerPhone = document.getElementById('crmDrawerPhone');
    const drawerWebsite = document.getElementById('crmDrawerWebsite');
    const drawerValue = document.getElementById('crmDrawerValue');
    const drawerReminder = document.getElementById('crmDrawerReminder');
    const drawerLastUpdated = document.getElementById('crmDrawerLastContacted');
    const drawerNotes = document.getElementById('crmDrawerNotes');
    const drawerAiScoreBox = document.getElementById('crmDrawerAiScoreBox');
    const drawerAiScoreValue = document.getElementById('crmDrawerAiScoreValue');
    const drawerAiLikelihood = document.getElementById('crmDrawerAiLikelihood');
    const drawerAiSummary = document.getElementById('crmDrawerAiSummary');
    const drawerAiAction = document.getElementById('crmDrawerAiAction');
    const drawerAiScoreBtn = document.getElementById('crmAiScoreBtn');
    const drawerDraftOutreachBtn = document.getElementById('crmDraftOutreachBtn');
    const drawerEditBtn = document.getElementById('crmDrawerEditBtn');
    const drawerDeleteBtn = document.getElementById('crmDrawerDeleteBtn');
    const drawerNoteInput = document.getElementById('crmDrawerNoteInput');
    const drawerAddNoteBtn = document.getElementById('crmDrawerAddNoteBtn');
    const drawerTimeline = document.getElementById('crmActivityTimeline');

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
    function formatCurrency(val) {
        const num = Number(val) || 0;
        return '$' + regionalNumber(num, { maximumFractionDigits: 0 });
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

    async function checkUserPlan(session) {
        try {
            const { data, error } = await window.supabaseClient
                .from('user_credits')
                .select('plan')
                .eq('user_id', session.user.id)
                .maybeSingle();
            return !error && data?.plan ? data.plan.toLowerCase() : 'free';
        } catch {
            return 'free';
        }
    }

    function isPaidPlan() {
        return ['lite', 'starter', 'pro', 'max', 'business', 'ultra'].includes(state.userPlan);
    }

    function getContactScore(contact) {
        if (typeof contact?.priority_score === 'number') return contact.priority_score;
        return null;
    }

    function loadCachedContacts(userId) {
        try {
            const raw = sessionStorage.getItem(CACHE_KEY);
            if (raw && userId) {
                const parsed = JSON.parse(raw);
                // Cache is user-scoped: never render another account's contacts.
                if (parsed && parsed.userId === userId && Array.isArray(parsed.contacts) && parsed.contacts.length > 0) {
                    state.contacts = parsed.contacts;
                    renderAll();
                    return true;
                }
            }
        } catch (_) {}
        return false;
    }

    function saveCachedContacts() {
        try {
            if (!state.currentUserId) return;
            sessionStorage.setItem(CACHE_KEY, JSON.stringify({ userId: state.currentUserId, contacts: state.contacts }));
        } catch (_) {}
    }

    let contactsRevision = 0;
    // An older fetch cannot write into a newer session or repopulate a cleared cache.
    async function fetchContacts() {
        const revision = ++contactsRevision;
        const session = await getSession();
        if (revision !== contactsRevision) return;
        if (!session?.user?.id) {
            state.contacts = [];
            state.activities = {};
            state.isLoadingContacts = false;
            state.userPlan = 'free';
            state.currentUserId = null;
            try { sessionStorage.removeItem(CACHE_KEY); } catch (_) {}
            renderAll();
            return;
        }
        if (state.currentUserId !== session.user.id) {
            state.contacts = [];
            state.activities = {};
            state.currentUserId = session.user.id;
        }
        if (state.contacts.length === 0) {
            loadCachedContacts(session.user.id);
        }

        state.isLoadingContacts = true;
        try {
            const plan = await checkUserPlan(session);
            if (revision !== contactsRevision) return;
            state.userPlan = plan;

            // Server-side pagination: page through 500 at a time so a
            // 25,000-contact account never loads in one giant response.
            const all = [];
            let offset = 0;
            let total = null;
            for (let page = 0; page < 60; page++) {
                const res = await fetch(`/api/crm/contacts?limit=500&offset=${offset}`, {
                    headers: { 'Authorization': `Bearer ${session.access_token}` }
                });
                if (!res.ok) throw new Error('Contact list unavailable');
                const data = await res.json();
                if (revision !== contactsRevision) return;
                if (!Array.isArray(data?.contacts)) throw new Error('Invalid contact list');
                all.push(...data.contacts);
                total = typeof data.total === 'number' ? data.total : all.length;
                offset += data.contacts.length;
                if (data.contacts.length === 0 || offset >= total) break;
            }
            state.contacts = all;
            state.totalContacts = total;
            saveCachedContacts();
        } catch (err) {
            if (revision !== contactsRevision) return;
            console.error('Error fetching contacts:', err);
            surfaceError('Could not load workspace contacts. Please try again.');
        } finally {
            if (revision === contactsRevision) {
                state.isLoadingContacts = false;
                renderAll();
                window.JEVEXA_SYNC_WORKSPACE_CREDITS?.();
            }
        }
    }

    // Load activities for a contact via Worker API
    async function fetchActivities(contactId) {
        if (!contactId) return [];
        const session = await getSession();
        if (!session) return [];

        try {
            const res = await fetch(`/api/crm/activities?contactId=${encodeURIComponent(contactId)}`, {
                headers: { 'Authorization': `Bearer ${session.access_token}` }
            });
            if (res.ok) {
                const data = await res.json();
                if (state.currentUserId !== session.user?.id) return [];
                if (Array.isArray(data?.activities)) {
                    state.activities[contactId] = data.activities;
                    return data.activities;
                }
            }
        } catch (err) {
            console.warn('Error fetching activities:', err);
        }
        return state.activities[contactId] || [];
    }

    function getFilteredContacts() {
        const q = state.searchQuery.trim().toLowerCase();
        const filtered = state.contacts.filter(contact => {
            if (q) {
                const haystack = [contact.name, contact.company, contact.email, contact.role,
                    contact.phone, contact.website, contact.notes, contact.lead_source,
                    ...(Array.isArray(contact.tags) ? contact.tags : [])]
                    .filter(Boolean).join(' ').toLowerCase();
                if (!haystack.includes(q)) return false;
            }
            if (state.filterReminder !== 'all') {
                const reminder = contact.reminder_at ? new Date(contact.reminder_at).getTime() : null;
                const now = Date.now();
                if (state.filterReminder === 'overdue' && !(reminder && reminder < now)) return false;
                if (state.filterReminder === 'upcoming' && !(reminder && reminder >= now)) return false;
                if (state.filterReminder === 'none' && reminder) return false;
            }
            if (state.filterStage !== 'all' && contact.stage !== state.filterStage) {
                return false;
            }
            if (state.filterScore !== 'all') {
                const score = getContactScore(contact);
                if (state.filterScore === 'unscored' && (score !== null && score !== undefined)) return false;
                if (state.filterScore === 'high' && (score === null || score < 70)) return false;
                if (state.filterScore === 'medium' && (score === null || score < 40 || score >= 70)) return false;
                if (state.filterScore === 'low' && (score === null || score >= 40)) return false;
            }
            return true;
        });
        const by = {
            newest: (a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')),
            oldest: (a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')),
            name: (a, b) => String(a.name || '').localeCompare(String(b.name || '')),
            budget_desc: (a, b) => (Number(b.project_budget) || 0) - (Number(a.project_budget) || 0),
            score_desc: (a, b) => (getContactScore(b) ?? -1) - (getContactScore(a) ?? -1),
            reminder: (a, b) => String(a.reminder_at || '9999').localeCompare(String(b.reminder_at || '9999'))
        }[state.sortBy] || null;
        return by ? filtered.sort(by) : filtered;
    }

    function renderMetrics() {
        const total = state.contacts.length;
        let scopeVal = 0;
        let activeCount = 0;
        let totalScore = 0;
        let scoredCount = 0;

        let overdueCount = 0;
        state.contacts.forEach(contact => {
            // Pipeline value counts open stages only, not Completed/Archived.
            if (!['Completed', 'Archived'].includes(contact.stage)) {
                scopeVal += Number(contact.project_budget) || 0;
            }
            if (contact.reminder_at && new Date(contact.reminder_at).getTime() < Date.now()
                && !['Completed', 'Archived'].includes(contact.stage)) overdueCount++;
            if (['Priority', 'Completed'].includes(contact.stage)) activeCount++;
            const score = getContactScore(contact);
            if (typeof score === 'number' && score >= 0) {
                totalScore += score;
                scoredCount++;
            }
        });

        const avgScore = scoredCount > 0 ? Math.round(totalScore / scoredCount) : 0;

        if (metricTotalContacts) metricTotalContacts.textContent = String(total);
        if (metricScopeVal) metricScopeVal.textContent = formatCurrency(scopeVal);
        if (metricActiveCount) metricActiveCount.textContent = String(activeCount);
        if (metricAvgScore) metricAvgScore.textContent = scoredCount > 0 ? `${avgScore}/100` : '—';

        if (freeTierBar) {
            const planCap = getMaxContactsForPlan();
            const planLabel = state.userPlan === 'free' ? 'Free' : state.userPlan.toUpperCase();
            const completedCount = state.contacts.filter(c => c.stage === 'Completed').length;
            const conversion = total > 0 ? Math.round((completedCount / total) * 100) : 0;
            const extra = ` · ${conversion}% completed${overdueCount ? ` · ${overdueCount} overdue` : ''}`;
            if (isPaidPlan()) {
                const pct = Math.min(100, Math.round((total / planCap) * 100));
                if (freeTierProgress) {
                    freeTierProgress.style.width = `${pct}%`;
                    freeTierProgress.className = pct >= 90 ? 'crm-progress-fill is-danger' : 'crm-progress-fill';
                    freeTierProgress.setAttribute('role', 'progressbar');
                    freeTierProgress.setAttribute('aria-valuenow', String(pct));
                }
                if (freeTierText) freeTierText.innerHTML = `<strong>${regionalNumber(total)} / ${regionalNumber(planCap)}</strong> ${planLabel} Contacts${extra}`;
                if (freeTierUpgradeBtn) freeTierUpgradeBtn.hidden = state.userPlan === 'ultra';
            } else {
                const pct = Math.min(100, Math.round((total / state.maxFreeContacts) * 100));
                if (freeTierProgress) {
                    freeTierProgress.style.width = `${pct}%`;
                    freeTierProgress.className = pct >= 90 ? 'crm-progress-fill is-danger' : pct >= 70 ? 'crm-progress-fill is-warning' : 'crm-progress-fill';
                }
                if (freeTierText) {
                    freeTierText.innerHTML = `<strong>${total} / ${state.maxFreeContacts}</strong> Free Contacts Used${extra}`;
                }
                if (freeTierUpgradeBtn) freeTierUpgradeBtn.hidden = false;
            }
        }
    }

    function renderKanban() {
        if (!kanbanContainer) return;
        const filtered = getFilteredContacts();

        const columnsHtml = STAGES.map(stage => {
            const stageContacts = filtered.filter(c => (c.stage || 'Inbox') === stage);
            const stageVal = stageContacts.reduce((acc, c) => acc + (Number(c.project_budget) || 0), 0);

            const visibleStageContacts = stageContacts.slice(0, 100);
            const cardsHtml = visibleStageContacts.map(contact => {
                const score = getContactScore(contact);
                const scorePill = score !== null && score !== undefined
                    ? `<span class="crm-score-pill ${score >= 70 ? 'score-high' : score >= 40 ? 'score-med' : 'score-low'}"><i class="fas fa-bolt"></i> ${score}</span>`
                    : `<span class="crm-score-pill score-none">Unindexed</span>`;

                const isOverdue = contact.reminder_at && new Date(contact.reminder_at).getTime() < Date.now()
                    && !['Completed', 'Archived'].includes(contact.stage);
                const reminderBadge = contact.reminder_at
                    ? `<span class="crm-card-reminder${isOverdue ? ' is-overdue' : ''}"><i class="far fa-calendar-alt"></i> ${isOverdue ? 'Overdue ' : ''}${regionalDate(contact.reminder_at, { month: 'short', day: 'numeric' })}</span>`
                    : '';
                const tagChips = Array.isArray(contact.tags) && contact.tags.length
                    ? contact.tags.slice(0, 3).map(t => `<span class="crm-tag-chip">${escapeHtml(t)}</span>`).join('')
                    : '';

                return `
                    <div class="crm-kanban-card" data-contact-id="${escapeHtml(contact.id)}">
                        <div class="crm-card-header">
                            <h4 class="crm-card-title"><button type="button" class="crm-open-contact">${escapeHtml(contact.name)}</button></h4>
                            <span class="crm-card-value">${formatCurrency(contact.project_budget)}</span>
                        </div>
                        <div class="crm-card-sub">
                            ${contact.role ? `<span>${escapeHtml(contact.role)}</span>` : ''}
                            ${contact.role && contact.company ? `<span>•</span>` : ''}
                            ${contact.company ? `<strong>${escapeHtml(contact.company)}</strong>` : ''}
                        </div>
                        <div class="crm-card-meta">
                            ${scorePill}
                            ${reminderBadge}
                            ${tagChips}
                        </div>
                        <div class="crm-card-actions">
                            <select class="crm-stage-mover" data-contact-id="${escapeHtml(contact.id)}" aria-label="Change stage for ${escapeHtml(contact.name)}">
                                ${STAGES.map(s => `<option value="${s}" ${s === stage ? 'selected' : ''}>Move: ${s}</option>`).join('')}
                            </select>
                        </div>
                    </div>
                `;
            }).join('');

            return `
                <div class="crm-kanban-col" data-stage="${stage}">
                    <div class="crm-col-header">
                        <div class="crm-col-title-wrap">
                            <span class="crm-col-dot stage-${stageCssClass(stage)}"></span>
                            <h3 class="crm-col-title">${stage}</h3>
                            <span class="crm-col-count">${stageContacts.length}</span>
                        </div>
                        <span class="crm-col-val">${formatCurrency(stageVal)}</span>
                    </div>
                    <div class="crm-col-body">
                        ${cardsHtml.length > 0 ? cardsHtml : `<div class="crm-col-empty">No contacts in ${stage}</div>`}
                        ${stageContacts.length > visibleStageContacts.length ? `<div class="crm-col-empty">Showing first 100 of ${stageContacts.length} — use search/filter to narrow.</div>` : ''}
                    </div>
                </div>
            `;
        }).join('');

        kanbanContainer.innerHTML = columnsHtml;

        kanbanContainer.querySelectorAll('.crm-kanban-card').forEach(card => {
            const contactId = card.dataset.contactId;
            card.addEventListener('click', event => {
                if (!event.target.closest('.crm-card-actions')) openContactDrawer(contactId);
            });
        });

        kanbanContainer.querySelectorAll('.crm-stage-mover').forEach(select => {
            select.addEventListener('change', async (e) => {
                const contactId = select.dataset.contactId;
                const newStage = e.target.value;
                await updateContactStage(contactId, newStage);
            });
        });
    }

    function renderTable() {
        if (!tableContainer) return;
        const filtered = getFilteredContacts();

        if (filtered.length === 0) {
            tableContainer.innerHTML = `
                <div class="crm-table-empty">
                    <i class="fas fa-search"></i>
                    <p>No contacts match your current search and filters.</p>
                </div>
            `;
            return;
        }

        const pageSize = 50;
        const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
        if (state.tablePage > pageCount) state.tablePage = pageCount;
        const pageRows = filtered.slice((state.tablePage - 1) * pageSize, state.tablePage * pageSize);
        const rowsHtml = pageRows.map(contact => {
            const score = getContactScore(contact);
            const scoreBadge = score !== null && score !== undefined
                ? `<span class="crm-score-pill ${score >= 70 ? 'score-high' : score >= 40 ? 'score-med' : 'score-low'}">${score}</span>`
                : `<span class="crm-score-pill score-none">—</span>`;

            const reminderStr = contact.reminder_at
                ? regionalDate(contact.reminder_at, { month: 'short', day: 'numeric', year: 'numeric' })
                : '—';

            return `
                <tr data-contact-id="${contact.id}">
                    <td>
                        <label class="crm-bulk-check"><input type="checkbox" class="crm-bulk-checkbox" data-contact-id="${contact.id}" ${state.bulkSelected.has(contact.id) ? 'checked' : ''} aria-label="Select ${escapeHtml(contact.name)}"></label>
                        <div class="crm-table-name-cell">
                            <strong>${escapeHtml(contact.name)}</strong>
                            <small>${escapeHtml(contact.role || 'No title')}${Array.isArray(contact.tags) && contact.tags.length ? ' · ' + contact.tags.map(escapeHtml).join(', ') : ''}</small>
                        </div>
                    </td>
                    <td>
                        <div class="crm-table-company-cell">
                            <span>${escapeHtml(contact.company || '—')}</span>
                            ${(() => { const safeSite = normalizeExternalUrl(contact.website); return safeSite ? `<a href="${escapeHtml(safeSite)}" target="_blank" rel="noopener noreferrer" class="crm-web-link"><i class="fas fa-external-link-alt"></i></a>` : ''; })()}
                        </div>
                    </td>
                    <td>
                        <span class="crm-stage-pill stage-${stageCssClass(contact.stage || 'Inbox')}">${escapeHtml(contact.stage || 'Inbox')}</span>
                    </td>
                    <td><strong>${formatCurrency(contact.project_budget)}</strong></td>
                    <td>${scoreBadge}</td>
                    <td>${reminderStr}</td>
                    <td>
                        <div class="crm-table-actions">
                            <button type="button" class="crm-row-btn crm-view-btn" data-contact-id="${contact.id}" title="View Notes" aria-label="View Notes"><i class="fas fa-eye"></i></button>
                            <button type="button" class="crm-row-btn crm-edit-btn" data-contact-id="${contact.id}" title="Edit Contact" aria-label="Edit Contact"><i class="fas fa-pencil-alt"></i></button>
                            <button type="button" class="crm-row-btn crm-del-btn" data-contact-id="${contact.id}" title="Delete Contact" aria-label="Delete Contact"><i class="fas fa-trash-alt"></i></button>
                        </div>
                    </td>
                </tr>
            `;
        }).join('');

        tableContainer.innerHTML = `
            <div class="crm-bulk-bar" ${state.bulkSelected.size ? '' : 'hidden'}>
                <span>${state.bulkSelected.size} selected</span>
                <select class="crm-bulk-stage crm-select" aria-label="Bulk move to stage">
                    <option value="">Move to stage…</option>
                    ${STAGES.map(st => `<option value="${st}">${st}</option>`).join('')}
                </select>
                <input type="text" class="crm-bulk-tag-input crm-input" maxlength="30" placeholder="Tag name" aria-label="Tag to add to selected contacts">
                <button type="button" class="btn btn-sm btn-outline crm-bulk-tag-btn">Add tag</button>
                <button type="button" class="btn btn-sm btn-outline crm-bulk-delete-btn">Delete selected</button>
                <button type="button" class="btn btn-sm btn-outline crm-bulk-clear-btn">Clear</button>
            </div>
            <table class="crm-table" role="table">
                <thead>
                    <tr>
                        <th scope="col">Workspace Contact</th>
                        <th scope="col">Organization</th>
                        <th scope="col">Stage</th>
                        <th scope="col">Project Budget</th>
                        <th scope="col">Priority</th>
                        <th scope="col">Next Check-in</th>
                        <th scope="col">Actions</th>
                    </tr>
                </thead>
                <tbody>
                    ${rowsHtml}
                </tbody>
            </table>
            <div class="crm-table-pager">
                <button type="button" class="btn btn-sm btn-outline crm-page-prev" ${state.tablePage <= 1 ? 'disabled' : ''}>Previous</button>
                <span>Page ${state.tablePage} of ${pageCount} · ${filtered.length} contacts</span>
                <button type="button" class="btn btn-sm btn-outline crm-page-next" ${state.tablePage >= pageCount ? 'disabled' : ''}>Next</button>
            </div>
        `;
        tableContainer.querySelectorAll('.crm-bulk-checkbox').forEach(box => {
            box.addEventListener('change', () => {
                if (box.checked) state.bulkSelected.add(box.dataset.contactId);
                else state.bulkSelected.delete(box.dataset.contactId);
                renderTable();
            });
        });
        tableContainer.querySelector('.crm-page-prev')?.addEventListener('click', () => { state.tablePage--; renderTable(); });
        tableContainer.querySelector('.crm-page-next')?.addEventListener('click', () => { state.tablePage++; renderTable(); });
        tableContainer.querySelector('.crm-bulk-clear-btn')?.addEventListener('click', () => { state.bulkSelected.clear(); renderTable(); });
        tableContainer.querySelector('.crm-bulk-stage')?.addEventListener('change', (e) => {
            if (e.target.value) bulkAction('stage', { stage: e.target.value });
        });
        tableContainer.querySelector('.crm-bulk-delete-btn')?.addEventListener('click', () => bulkAction('delete', {}));
        tableContainer.querySelector('.crm-bulk-tag-btn')?.addEventListener('click', async () => {
            const tag = tableContainer.querySelector('.crm-bulk-tag-input')?.value?.trim() || '';
            if (tag) bulkAction('tag', { tag });
            else window.showToast?.('Type a tag name first.');
        });

        tableContainer.querySelectorAll('.crm-view-btn').forEach(btn => {
            btn.addEventListener('click', () => openContactDrawer(btn.dataset.contactId));
        });
        tableContainer.querySelectorAll('.crm-edit-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const contact = state.contacts.find(c => c.id === btn.dataset.contactId);
                if (contact) openContactModal(contact);
            });
        });
        tableContainer.querySelectorAll('.crm-del-btn').forEach(btn => {
            btn.addEventListener('click', () => deleteContact(btn.dataset.contactId));
        });
    }

    function renderAll() {
        renderMetrics();
        if (state.activeView === 'kanban') {
            if (kanbanContainer) kanbanContainer.hidden = false;
            if (tableContainer) tableContainer.hidden = true;
            renderKanban();
        } else {
            if (kanbanContainer) kanbanContainer.hidden = true;
            if (tableContainer) tableContainer.hidden = false;
            renderTable();
        }
    }

    async function bulkAction(action, extra) {
        const ids = [...state.bulkSelected];
        if (!ids.length) return;
        if (action === 'delete') {
            const confirmed = typeof window.JEVEXA_CONFIRM === 'function'
                ? await window.JEVEXA_CONFIRM({
                    title: 'Delete selected contacts?',
                    message: `Delete ${ids.length} selected contact(s)?`,
                    confirmText: 'Delete', danger: true, iconClass: 'fa-trash-can'
                }) : false;
            if (!confirmed) return;
        }
        const session = await getSession();
        if (!session?.user?.id) return;
        try {
            const res = await fetch('/api/crm/contacts/bulk', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.access_token}` },
                body: JSON.stringify({ ids, action, ...extra })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok && !data.succeeded) throw new Error(data.error || 'Bulk action failed.');
            window.showToast?.(`Bulk ${action}: ${data.succeeded || 0} done${data.failed ? `, ${data.failed} failed` : ''}.`);
            state.bulkSelected.clear();
            await fetchContacts();
        } catch (err) {
            surfaceError(err.message || 'Bulk action failed.');
        }
    }

    async function updateContactStage(contactId, newStage) {
        const session = await getSession();
        if (!session) return;
        const contact = state.contacts.find(c => c.id === contactId);
        if (!contact || contact.stage === newStage) return;

        const oldStage = contact.stage;
        contact.stage = newStage;
        saveCachedContacts();
        renderAll();

        try {
            const res = await fetch(`/api/crm/contacts/${encodeURIComponent(contactId)}`, {
                method: 'PATCH',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${session.access_token}`
                },
                body: JSON.stringify({ stage: newStage })
            });
            if (!res.ok) throw new Error('Stage update failed');

            // Stage change is saved; a failed activity-log write must be
            // surfaced, never silently swallowed (audit B48).
            let activityLogFailed = false;
            try {
                const actRes = await fetch('/api/crm/activities', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${session.access_token}`
                    },
                    body: JSON.stringify({
                        contactId,
                        type: 'stage_change',
                        description: `Moved workspace stage from ${oldStage} to ${newStage}`
                    })
                });
                if (!actRes.ok) activityLogFailed = true;
            } catch (_) { activityLogFailed = true; }
            if (activityLogFailed && typeof window.showToast === 'function') {
                window.showToast('Stage saved, but the activity log could not be updated. Refresh to check the timeline.');
            }

            if (state.selectedContactId === contactId) {
                await renderDrawerTimeline(contactId);
                if (drawerContactStageBadge) {
                    drawerContactStageBadge.textContent = newStage;
                    drawerContactStageBadge.className = `crm-stage-pill stage-${stageCssClass(newStage)}`;
                }
            }
            if (typeof window.showToast === 'function') {
                window.showToast(`Contact moved to ${newStage}`);
            }
        } catch (err) {
            console.error('Error updating stage:', err);
            contact.stage = oldStage;
            saveCachedContacts();
            renderAll();
            if (typeof window.showToast === 'function') {
                window.showToast('Could not move contact — stage was not changed. Please try again.');
            }
        }
    }

    function showCrmUpgradeModal() {
        const next = { free: 'Lite', lite: 'Pro', starter: 'Pro', pro: 'Max', max: 'Ultra', business: 'Ultra' }[state.userPlan];
        if (!next || typeof window.JEVEXA_SHOW_UPGRADE_MODAL !== 'function') return;
        const caps = { Lite: '250', Pro: '1,000', Max: '5,000', Ultra: '25,000' };
        window.JEVEXA_SHOW_UPGRADE_MODAL(next, `expanded CRM contact limits (up to ${caps[next]} contacts)`);
    }

    function getMaxContactsForPlan() {
        const limits = { free: 50, lite: 250, starter: 250, pro: 1000, max: 5000, business: 5000, ultra: 25000 };
        return limits[state.userPlan] || 50;
    }

    function openContactModal(contactToEdit = null) {
        const planCap = getMaxContactsForPlan();
        if (!contactToEdit && state.contacts.length >= planCap) {
            const limitMsg = state.userPlan === 'free'
                ? `Free plan limit reached (${planCap} contacts). Please upgrade your plan for higher CRM limits.`
                : `${state.userPlan.toUpperCase()} plan limit reached (${regionalNumber(planCap)} contacts). Upgrade your plan for higher limits.`;
            if (typeof window.showToast === 'function') {
                window.showToast(limitMsg);
            }
            showCrmUpgradeModal();
            return;
        }

        if (contactModalTitle) {
            contactModalTitle.textContent = contactToEdit ? 'Edit Workspace Contact' : 'Add Workspace Contact';
        }
        if (contactIdInput) contactIdInput.value = contactToEdit ? contactToEdit.id : '';
        if (contactNameInput) contactNameInput.value = contactToEdit ? contactToEdit.name : '';
        if (contactEmailInput) contactEmailInput.value = contactToEdit ? (contactToEdit.email || '') : '';
        if (contactPhoneInput) contactPhoneInput.value = contactToEdit ? (contactToEdit.phone || '') : '';
        if (contactCompanyInput) contactCompanyInput.value = contactToEdit ? (contactToEdit.company || '') : '';
        if (contactRoleInput) contactRoleInput.value = contactToEdit ? (contactToEdit.role || '') : '';
        if (contactWebsiteInput) contactWebsiteInput.value = contactToEdit ? (contactToEdit.website || '') : '';
        if (contactValueInput) contactValueInput.value = contactToEdit ? (contactToEdit.project_budget || 0) : '';
        if (contactStageInput) contactStageInput.value = contactToEdit ? (contactToEdit.stage || 'Inbox') : 'Inbox';
        if (contactReminderInput) {
            contactReminderInput.value = contactToEdit && contactToEdit.reminder_at
                ? contactToEdit.reminder_at.split('T')[0]
                : '';
        }
        if (contactNotesInput) contactNotesInput.value = contactToEdit ? (contactToEdit.notes || '') : '';
        if (contactTagsInput) contactTagsInput.value = contactToEdit && Array.isArray(contactToEdit.tags) ? contactToEdit.tags.join(', ') : '';
        if (contactSourceInput) contactSourceInput.value = contactToEdit ? (contactToEdit.lead_source || '') : '';

        if (contactModal) {
            contactModal.hidden = false;
            contactModal.removeAttribute('hidden');
            contactModal.classList.add('open');
            contactModal.setAttribute('aria-hidden', 'false');
            setTimeout(() => contactNameInput?.focus(), 60);
        }
    }

    function closeContactModal() {
        if (contactModal) {
            contactModal.classList.remove('open');
            contactModal.setAttribute('aria-hidden', 'true');
            contactModal.setAttribute('hidden', '');
            contactModal.hidden = true;
        }
        if (contactForm) contactForm.reset();
    }

    async function handleContactFormSubmit(e) {
        e.preventDefault();
        const saveBtn = document.getElementById('crmContactModalSave');
        const session = await getSession();
        if (!session?.user?.id) {
            if (typeof window.openAuthModal === 'function') window.openAuthModal('signup');
            else if (typeof window.openLogin === 'function') window.openLogin();
            return;
        }

        const id = contactIdInput?.value?.trim() || null;
        const name = contactNameInput?.value?.trim() || '';
        if (!name) {
            if (typeof window.showToast === 'function') window.showToast('Contact name is required.');
            return;
        }

        const planCap = getMaxContactsForPlan();
        if (!id && state.contacts.length >= planCap) {
            closeContactModal();
            showCrmUpgradeModal();
            return;
        }

        if (saveBtn) saveBtn.disabled = true;

        const payload = {
            name,
            email: contactEmailInput?.value?.trim() || null,
            phone: contactPhoneInput?.value?.trim() || null,
            company: contactCompanyInput?.value?.trim() || null,
            role: contactRoleInput?.value?.trim() || null,
            website: contactWebsiteInput?.value?.trim() || null,
            project_budget: Number(contactValueInput?.value) || 0,
            stage: contactStageInput?.value || 'Inbox',
            reminder_at: contactReminderInput?.value ? new Date(contactReminderInput.value).toISOString() : null,
            notes: contactNotesInput?.value?.trim() || null,
            tags: (contactTagsInput?.value || '').split(',').map(t => t.trim()).filter(Boolean).slice(0, 10),
            lead_source: contactSourceInput?.value?.trim() || null
        };

        try {
            if (id) {
                const res = await fetch(`/api/crm/contacts/${encodeURIComponent(id)}`, {
                    method: 'PATCH',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${session.access_token}`
                    },
                    body: JSON.stringify(payload)
                });
                const resJson = await res.json().catch(() => ({}));
                if (!res.ok || !resJson?.contact) {
                    throw new Error((typeof resJson?.error === 'string' ? resJson.error : resJson?.error?.message) || resJson?.message || 'Could not update contact.');
                }

                const idx = state.contacts.findIndex(c => c.id === id);
                if (idx !== -1) {
                    state.contacts[idx] = { ...state.contacts[idx], ...resJson.contact };
                }
                saveCachedContacts();
                if (typeof window.showToast === 'function') window.showToast('Contact updated successfully!');
            } else {
                const res = await fetch('/api/crm/contacts', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${session.access_token}`
                    },
                    body: JSON.stringify(payload)
                });
                const resJson = await res.json().catch(() => ({}));
                if (!res.ok || !resJson?.contact) {
                    throw new Error((typeof resJson?.error === 'string' ? resJson.error : resJson?.error?.message) || resJson?.message || 'Could not create contact.');
                }

                state.contacts.unshift(resJson.contact);
                saveCachedContacts();
                if (typeof window.showToast === 'function') window.showToast('Contact saved successfully!');
            }

            closeContactModal();
            renderAll();
        } catch (err) {
            console.error('Error saving contact:', err);
            surfaceError('Could not save contact: ' + (err.message || 'Error'));
        } finally {
            if (saveBtn) saveBtn.disabled = false;
        }
    }

    async function deleteContact(contactId) {
        const confirmed = typeof window.JEVEXA_CONFIRM === 'function'
            ? await window.JEVEXA_CONFIRM({
                title: 'Delete contact?',
                message: 'Are you sure you want to delete this workspace contact? All associated notes will also be removed.',
                confirmText: 'Delete Contact',
                danger: true,
                iconClass: 'fa-trash-can'
            })
            : false;
        if (!confirmed) {
            return;
        }
        const session = await getSession();
        if (!session?.user?.id) return;

        try {
            const res = await fetch(`/api/crm/contacts/${encodeURIComponent(contactId)}`, {
                method: 'DELETE',
                headers: { 'Authorization': `Bearer ${session.access_token}` }
            });
            if (!res.ok) throw new Error('Delete failed');

            const deletedContact = state.contacts.find(c => c.id === contactId);
            state.contacts = state.contacts.filter(c => c.id !== contactId);
            saveCachedContacts();
            if (state.selectedContactId === contactId) closeContactDrawer();
            renderAll();
            const delData = await res.json().catch(() => ({}));
            if (delData.undo_available && deletedContact) {
                showUndoDelete(contactId, deletedContact);
            } else if (typeof window.showToast === 'function') {
                window.showToast('Contact deleted.');
            }
        } catch (err) {
            console.error('Error deleting contact:', err);
            if (typeof window.showToast === 'function') window.showToast('Could not delete contact.');
        }
    }

    function showUndoDelete(contactId, deletedContact) {
        document.querySelector('.crm-undo-bar')?.remove();
        const bar = document.createElement('div');
        bar.className = 'crm-undo-bar';
        bar.setAttribute('role', 'status');
        bar.innerHTML = `<span>Contact deleted.</span> <button type="button" class="btn btn-sm btn-outline">Undo</button>`;
        document.body.appendChild(bar);
        const timer = setTimeout(() => bar.remove(), 10000);
        bar.querySelector('button').addEventListener('click', async () => {
            clearTimeout(timer);
            bar.remove();
            const session = await getSession();
            if (!session?.user?.id) return;
            try {
                const res = await fetch(`/api/crm/contacts/${encodeURIComponent(contactId)}`, {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.access_token}` },
                    body: JSON.stringify({ restore: true })
                });
                if (!res.ok) throw new Error('restore failed');
                state.contacts.unshift(deletedContact);
                saveCachedContacts();
                renderAll();
                window.showToast?.('Contact restored.');
            } catch (_) {
                window.showToast?.('Could not restore contact.');
            }
        });
    }

    function exportCsv() {
        const exportList = getFilteredContacts();
        if (exportList.length === 0) {
            if (typeof window.showToast === 'function') window.showToast('No contacts match the current filters to export.');
            return;
        }

        const headers = ['name', 'email', 'phone', 'company', 'role', 'website', 'project_budget', 'stage', 'priority_score', 'tags', 'lead_source', 'notes', 'reminder_at'];
        const csvRows = [headers.join(',')];

        exportList.forEach(contact => {
            const row = headers.map(h => {
                const t = h === 'tags' ? (Array.isArray(contact.tags) ? contact.tags.join('; ') : '') : String(contact[h] ?? '');
                return '"' + (/^[=+\-@\t\r]/.test(t) ? "'" + t : t).replace(/"/g, '""') + '"';
            });
            csvRows.push(row.join(','));
        });

        const csvContent = '\uFEFF' + csvRows.join('\n');
        const exportFilename = `jevexa-crm-contacts-${new Date().toISOString().slice(0, 10)}.csv`;
        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = exportFilename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        void window.JEVEXA_ARCHIVE_EXPORT?.(exportFilename, csvContent, 'text/csv', 'mini_crm');
        if (typeof window.showToast === 'function') window.showToast(`Exported ${exportList.length} contacts to CSV.`);
    }

    function parseCsvRows(rawText) {
        const cleanText = String(rawText || '').replace(/^\uFEFF/, '').trim();
        if (!cleanText) return [];
        const rows = [];
        let row = [];
        let cur = '';
        let inQuotes = false;
        for (let i = 0; i < cleanText.length; i++) {
            const ch = cleanText[i];
            if (ch === '"') {
                if (inQuotes && cleanText[i + 1] === '"') {
                    cur += '"';
                    i++;
                } else {
                    inQuotes = !inQuotes;
                }
            } else if (ch === ',' && !inQuotes) {
                row.push(cur.trim());
                cur = '';
            } else if ((ch === '\r' || ch === '\n') && !inQuotes) {
                if (ch === '\r' && cleanText[i + 1] === '\n') i++;
                row.push(cur.trim());
                if (row.some(cell => cell !== '')) rows.push(row);
                row = [];
                cur = '';
            } else {
                cur += ch;
            }
        }
        row.push(cur.trim());
        if (row.some(cell => cell !== '')) rows.push(row);
        return rows;
    }

    async function handleCsvImport(file) {
        if (!file) return;
        if (file.size === 0) {
            window.showToast?.(`File "${file.name}" is empty (0 bytes).`);
            return;
        }
        // Client and server agree: 2 MB file cap, chunked 200 rows/request.
        if (file.size > 2 * 1024 * 1024) {
            window.showToast?.('CSV file exceeds the 2 MB import limit.');
            return;
        }
        const session = await getSession();
        if (!session?.user?.id) {
            if (typeof window.openAuthModal === 'function') window.openAuthModal('signup');
            return;
        }
        if (window.JEVEXA_CONNECTIVITY?.isOnline() === false || (typeof navigator !== 'undefined' && !navigator.onLine)) {
            window.showToast?.('⚠️ You are currently offline. Please reconnect to import contacts.');
            return;
        }

        const text = await file.text();
        const parsedRows = parseCsvRows(text);
        if (parsedRows.length <= 1) {
            window.showToast?.('CSV file is empty or missing headers.');
            return;
        }
        const HEADER_ALIASES = {
            name: ['name', 'full name', 'contact', 'contact name', 'lead name'],
            email: ['email', 'email address', 'e-mail', 'mail'],
            phone: ['phone', 'phone number', 'mobile', 'telephone', 'contact number'],
            company: ['company', 'organization', 'organisation', 'business', 'account'],
            role: ['role', 'title', 'job title', 'position'],
            website: ['website', 'url', 'domain', 'site'],
            project_budget: ['project_budget', 'budget', 'value', 'deal value', 'deal_value', 'amount'],
            stage: ['stage', 'status', 'pipeline stage'],
            notes: ['notes', 'note', 'background', 'comments'],
            tags: ['tags', 'tag', 'labels'],
            lead_source: ['lead_source', 'source', 'lead source'],
            reminder_at: ['reminder_at', 'reminder', 'checkin', 'check-in', 'next check-in', 'follow-up', 'followup']
        };
        const headerMap = parsedRows[0].map(h => {
            const clean = h.trim().toLowerCase();
            for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
                if (aliases.includes(clean)) return field;
            }
            return null;
        });
        if (!headerMap.includes('name')) {
            window.showToast?.('CSV needs a name column (name / full name / contact name).');
            return;
        }
        const DB_STAGE_LABELS = { New: 'Inbox', Contacted: 'Active', Replied: 'In Review', Qualified: 'Priority', Won: 'Completed', Lost: 'Archived' };
        const existingKeys = new Set(state.contacts.map(c => c.email
            ? `email:${c.email.trim().toLowerCase()}`
            : `name:${(c.name || '').trim().toLowerCase()}|${(c.company || '').trim().toLowerCase()}`));
        const seenKeys = new Set(existingKeys);
        const newContacts = [];
        const rowErrors = [];
        let duplicateCount = 0;
        for (let i = 1; i < parsedRows.length; i++) {
            const values = parsedRows[i];
            const contactObj = { project_budget: 0, stage: 'Inbox', lead_source: 'csv_import' };
            headerMap.forEach((field, idx) => {
                if (!field) return;
                const val = (values[idx] || '').trim();
                if (!val) return;
                if (field === 'project_budget') contactObj.project_budget = Number(val.replace(/[^0-9.-]/g, '')) || 0;
                else if (field === 'stage') contactObj.stage = STAGES.includes(val) ? val : (DB_STAGE_LABELS[val] || 'Inbox');
                else if (field === 'tags') contactObj.tags = val.split(/[;,]/).map(t => t.trim()).filter(Boolean).slice(0, 10);
                else if (field === 'reminder_at') {
                    const parsedDate = new Date(val);
                    contactObj.reminder_at = !isNaN(parsedDate.getTime()) ? parsedDate.toISOString() : null;
                } else contactObj[field] = val;
            });
            if (!contactObj.name) {
                rowErrors.push(`Row ${i + 1}: missing name`);
                continue;
            }
            if (contactObj.email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(contactObj.email)) {
                rowErrors.push(`Row ${i + 1}: invalid email`);
                continue;
            }
            const key = contactObj.email
                ? `email:${contactObj.email.trim().toLowerCase()}`
                : `name:${contactObj.name.trim().toLowerCase()}|${(contactObj.company || '').trim().toLowerCase()}`;
            if (seenKeys.has(key)) {
                duplicateCount++;
                continue;
            }
            seenKeys.add(key);
            newContacts.push(contactObj);
        }
        if (newContacts.length === 0) {
            window.showToast?.(`No new contacts to import. ${duplicateCount} duplicate(s), ${rowErrors.length} invalid row(s) skipped.`);
            return;
        }
        const planCap = getMaxContactsForPlan();
        const availableSlots = Math.max(0, planCap - state.contacts.length);
        const contactsToInsert = newContacts.slice(0, availableSlots);
        const capSkipped = newContacts.length - contactsToInsert.length;
        if (contactsToInsert.length === 0) {
            window.showToast?.(`${state.userPlan.toUpperCase()} plan limit reached (${regionalNumber(planCap)} contacts). Upgrade to import more.`);
            showCrmUpgradeModal();
            return;
        }
        // Preview before anything is written.
        const preview = `Import ${contactsToInsert.length} contact(s)?\n`
            + `${duplicateCount} duplicate(s) will be skipped.\n`
            + `${rowErrors.length} invalid row(s) will be skipped${rowErrors.length ? ` (${rowErrors.slice(0, 3).join('; ')})` : ''}.\n`
            + (capSkipped ? `${capSkipped} contact(s) exceed your plan limit and will be skipped.\n` : '')
            + `First contacts: ${contactsToInsert.slice(0, 3).map(c => c.name).join(', ')}`;
        const confirmed = typeof window.JEVEXA_CONFIRM === 'function'
            ? await window.JEVEXA_CONFIRM({
                title: 'Import CSV contacts?',
                message: preview,
                confirmText: 'Import Contacts',
                iconClass: 'fa-file-import'
            })
            : false;
        if (!confirmed) return;

        let insertedTotal = 0;
        let rejectedTotal = 0;
        try {
            for (let start = 0; start < contactsToInsert.length; start += 200) {
                const chunk = contactsToInsert.slice(start, start + 200);
                const res = await fetch('/api/crm/contacts', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${session.access_token}`
                    },
                    body: JSON.stringify({ contacts: chunk })
                });
                const resJson = await res.json().catch(() => ({}));
                if (!res.ok && !resJson.inserted_count) {
                    throw new Error(resJson?.error || 'Import failed');
                }
                const inserted = Array.isArray(resJson?.contacts) ? resJson.contacts : [];
                insertedTotal += typeof resJson.inserted_count === 'number' ? resJson.inserted_count : inserted.length;
                rejectedTotal += typeof resJson.rejected_count === 'number' ? resJson.rejected_count : 0;
                if (inserted.length > 0) {
                    state.contacts = [...inserted, ...state.contacts];
                }
            }
            saveCachedContacts();
            renderAll();
            window.showToast?.(`Imported ${insertedTotal} contact(s). ${duplicateCount + rejectedTotal} duplicate/rejected, ${rowErrors.length} invalid, ${capSkipped} over plan limit.`);
            if (capSkipped) setTimeout(showCrmUpgradeModal, 800);
        } catch (err) {
            console.error('Error importing CSV:', err);
            if (insertedTotal > 0) {
                saveCachedContacts();
                renderAll();
                window.showToast?.(`Imported ${insertedTotal} contact(s) before an error: ${err.message}`);
            } else {
                window.showToast?.('CSV import failed: ' + err.message);
            }
        }
    }

    async function openContactDrawer(contactId) {
        const contact = state.contacts.find(c => c.id === contactId);
        if (!contact) return;
        state.selectedContactId = contactId;

        if (drawerContactName) drawerContactName.textContent = contact.name;
        if (drawerContactRoleCompany) {
            const role = contact.role || '';
            const company = contact.company || '';
            drawerContactRoleCompany.textContent = (role && company) ? `${role} at ${company}` : (role || company || 'No organization specified');
        }
        if (drawerContactStageBadge) {
            const st = contact.stage || 'Inbox';
            drawerContactStageBadge.textContent = st;
            drawerContactStageBadge.className = `crm-stage-pill stage-${stageCssClass(st)}`;
        }
        if (drawerEmail) {
            drawerEmail.innerHTML = contact.email
                ? `<a href="mailto:${escapeHtml(contact.email)}">${escapeHtml(contact.email)}</a>`
                : '<span class="text-muted">Not provided</span>';
        }
        if (drawerPhone) {
            drawerPhone.innerHTML = contact.phone
                ? `<a href="tel:${escapeHtml(contact.phone)}">${escapeHtml(contact.phone)}</a>`
                : '<span class="text-muted">Not provided</span>';
        }
        if (drawerWebsite) {
            const safeSite = normalizeExternalUrl(contact.website);
            drawerWebsite.innerHTML = safeSite
                ? `<a href="${escapeHtml(safeSite)}" target="_blank" rel="noopener noreferrer">${escapeHtml(contact.website)} <i class="fas fa-external-link-alt"></i></a>`
                : '<span class="text-muted">Not provided</span>';
        }
        if (drawerValue) drawerValue.textContent = formatCurrency(contact.project_budget);
        if (drawerReminder) {
            drawerReminder.textContent = contact.reminder_at
                ? regionalDate(contact.reminder_at, { month: 'short', day: 'numeric', year: 'numeric' })
                : 'None scheduled';
        }
        if (drawerLastUpdated) {
            drawerLastUpdated.textContent = contact.updated_at
                ? regionalDate(contact.updated_at, { month: 'short', day: 'numeric', year: 'numeric' })
                : 'Recently';
        }
        if (drawerNotes) {
            drawerNotes.textContent = contact.notes || 'No notes added yet.';
        }

        renderAiStrategyBox(contact);
        await renderDrawerTimeline(contactId);

        if (contactDrawer) {
            contactDrawer.hidden = false;
            contactDrawer.removeAttribute('hidden');
            contactDrawer.classList.add('open');
            contactDrawer.setAttribute('aria-hidden', 'false');
        }
        if (drawerBackdrop) {
            drawerBackdrop.hidden = false;
            drawerBackdrop.removeAttribute('hidden');
            drawerBackdrop.classList.add('open');
            drawerBackdrop.setAttribute('aria-hidden', 'false');
        }
    }

    function closeContactDrawer() {
        state.selectedContactId = null;
        if (contactDrawer) {
            contactDrawer.classList.remove('open');
            contactDrawer.setAttribute('aria-hidden', 'true');
            contactDrawer.setAttribute('hidden', '');
            contactDrawer.hidden = true;
        }
        if (drawerBackdrop) {
            drawerBackdrop.classList.remove('open');
            drawerBackdrop.setAttribute('aria-hidden', 'true');
            drawerBackdrop.setAttribute('hidden', '');
            drawerBackdrop.hidden = true;
        }
    }

    function renderAiStrategyBox(contact) {
        if (!drawerAiScoreBox) return;
        const score = getContactScore(contact);
        if (score !== null && score !== undefined) {
            drawerAiScoreBox.hidden = false;
            drawerAiScoreBox.removeAttribute('hidden');
            if (drawerAiScoreValue) drawerAiScoreValue.textContent = String(score);
            if (drawerAiLikelihood) {
                const priorityLabel = score >= 70 ? 'High Priority' : score >= 40 ? 'Medium Priority' : 'Low Priority';
                drawerAiLikelihood.textContent = priorityLabel;
                drawerAiLikelihood.className = `crm-ai-likelihood ${score >= 70 ? 'high' : score >= 40 ? 'med' : 'low'}`;
            }
            const aiTag = drawerAiScoreBox.querySelector('.crm-ai-tag');
            if (aiTag) {
                aiTag.innerHTML = contact.ai_generation_mode === 'deterministic'
                    ? '<i class="fas fa-calculator"></i> DETERMINISTIC ESTIMATE (NOT AI)'
                    : '<i class="fas fa-sparkles"></i> AI WORKSPACE SUMMARY';
            }
            if (drawerAiSummary) {
                drawerAiSummary.textContent = contact.ai_summary || 'No summary saved yet. Run AI Summary & Priority to generate one.';
            }
            if (drawerAiAction) {
                drawerAiAction.textContent = contact.ai_recommended_action || contact.suggested_next_step || 'Review account notes and prepare next scheduled check-in.';
            }
            if (contact.ai_score_credits !== null && contact.ai_score_credits !== undefined) {
                window.JEVEXA_RENDER_USED_CREDITS_FOOTER?.(drawerAiScoreBox, contact.ai_score_credits, {
                    id: 'crmScoreCreditReceipt',
                    remaining: contact.ai_score_remaining,
                    allowZero: contact.ai_score_credits === 0,
                    note: contact.ai_score_note || undefined
                });
            } else {
                window.JEVEXA_CLEAR_USED_CREDITS_FOOTER?.(drawerAiScoreBox, 'crmScoreCreditReceipt');
            }
        } else {
            window.JEVEXA_CLEAR_USED_CREDITS_FOOTER?.(drawerAiScoreBox, 'crmScoreCreditReceipt');
            drawerAiScoreBox.hidden = true;
            drawerAiScoreBox.setAttribute('hidden', '');
        }
    }

    async function renderDrawerTimeline(contactId) {
        if (!drawerTimeline) return;
        drawerTimeline.innerHTML = '<div class="crm-timeline-loading"><i class="fas fa-circle-notch fa-spin"></i> Loading activity...</div>';

        const activities = await fetchActivities(contactId);
        if (activities.length === 0) {
            drawerTimeline.innerHTML = '<div class="crm-timeline-empty">No activity recorded for this contact yet.</div>';
            return;
        }

        const icons = {
            note: 'fa-sticky-note',
            stage_change: 'fa-exchange-alt',
            ai_score: 'fa-wand-magic-sparkles',
            email_generated: 'fa-file-lines',
            email_sent: 'fa-check-circle'
        };

        const timelineHtml = activities.map(act => {
            const icon = icons[act.type] || 'fa-circle-dot';
            const dateStr = regionalDateTime(act.created_at, {
                month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
            });

            return `
                <div class="crm-timeline-item type-${act.type || 'note'}">
                    <div class="crm-timeline-icon"><i class="fas ${icon}"></i></div>
                    <div class="crm-timeline-content">
                        <div class="crm-timeline-header">
                            <span class="crm-timeline-type">${formatActivityType(act.type)}</span>
                            <span class="crm-timeline-date">${dateStr}</span>
                        </div>
                        <p class="crm-timeline-desc">${escapeHtml(act.description)}</p>
                        ${act.type === 'note' ? `<div class="crm-timeline-actions">
                            <button type="button" class="btn btn-sm btn-outline crm-note-edit-btn" data-activity-id="${escapeHtml(act.id)}">Edit</button>
                            <button type="button" class="btn btn-sm btn-outline crm-note-delete-btn" data-activity-id="${escapeHtml(act.id)}">Delete</button>
                        </div>` : ''}
                    </div>
                </div>
            `;
        }).join('');

        drawerTimeline.innerHTML = timelineHtml;
        drawerTimeline.querySelectorAll('.crm-note-edit-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const act = activities.find(a => a.id === btn.dataset.activityId);
                if (!act || !drawerNoteInput) return;
                state.editingNoteId = act.id;
                drawerNoteInput.value = act.description || '';
                drawerNoteInput.focus();
                window.showToast?.('Editing note — change the text, then press Add Note to save.');
            });
        });
        drawerTimeline.querySelectorAll('.crm-note-delete-btn').forEach(btn => {
            btn.addEventListener('click', async () => {
                const session = await getSession();
                if (!session?.user?.id) return;
                try {
                    const res = await fetch(`/api/crm/activities?id=${encodeURIComponent(btn.dataset.activityId)}`, {
                        method: 'DELETE',
                        headers: { 'Authorization': `Bearer ${session.access_token}` }
                    });
                    if (!res.ok) throw new Error('delete failed');
                    await renderDrawerTimeline(contactId);
                    window.showToast?.('Note deleted.');
                } catch (_) { window.showToast?.('Could not delete note.'); }
            });
        });
    }

    function formatActivityType(type) {
        switch (type) {
            case 'stage_change': return 'Stage Updated';
            case 'ai_score': return 'Priority Summary';
            case 'email_generated': return 'Memo Drafted';
            case 'email_sent': return 'Note Logged';
            default: return 'Note Added';
        }
    }

    async function submitContactNote() {
        const contactId = state.selectedContactId;
        if (!contactId || !drawerNoteInput) return;
        const note = drawerNoteInput.value.trim();
        if (!note) return;

        const session = await getSession();
        if (!session?.user?.id) {
            if (typeof window.openAuthModal === 'function') window.openAuthModal('signup');
            return;
        }

        if (window.JEVEXA_CONNECTIVITY?.isOnline() === false || (typeof navigator !== 'undefined' && !navigator.onLine)) {
            window.showToast?.('⚠️ You are currently offline. Please reconnect to save workspace notes.');
            return;
        }

        if (drawerAddNoteBtn) drawerAddNoteBtn.disabled = true;
        try {
            const editing = state.editingNoteId;
            const res = await fetch('/api/crm/activities', {
                method: editing ? 'PATCH' : 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${session.access_token}`
                },
                body: JSON.stringify(editing
                    ? { id: editing, description: note }
                    : { contactId, type: 'note', description: note })
            });
            if (!res.ok) throw new Error('Could not save note');

            state.editingNoteId = null;
            drawerNoteInput.value = '';
            await renderDrawerTimeline(contactId);
            if (typeof window.showToast === 'function') window.showToast(editing ? 'Note updated.' : 'Note added to timeline.');
        } catch (err) {
            console.error('Error adding note:', err);
            if (typeof window.showToast === 'function') window.showToast('Could not add note.');
        } finally {
            if (drawerAddNoteBtn) drawerAddNoteBtn.disabled = false;
        }
    }

    function deterministicClientCrmScore(contact = {}) {
        const name = contact.name || "Workspace Contact";
        const company = contact.company || "Client Organization";
        const role = String(contact.role || "").toLowerCase();
        const budget = Number(contact.project_budget) || 0;
        const stage = contact.stage || "Inbox";

        let baseScore = 65;
        if (budget >= 10000) baseScore += 15;
        else if (budget >= 2500) baseScore += 8;

        if (role.includes("founder") || role.includes("ceo") || role.includes("vp") || role.includes("head") || role.includes("director")) {
            baseScore += 12;
        } else if (role.includes("manager") || role.includes("principal")) {
            baseScore += 6;
        }

        if (contact.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact.email)) baseScore += 5;
        if (contact.phone) baseScore += 3;
        if (stage === "Priority" || stage === "In Review") baseScore += 5;

        const score = Math.max(25, Math.min(98, baseScore));
        const priorityLevel = score >= 75 ? "High" : score >= 50 ? "Medium" : "Low";

        return {
            priority_score: score,
            priority_level: priorityLevel,
            summary: `${name} at ${company} is marked as ${priorityLevel.toLowerCase()}-priority with ${role ? role : "key project ownership"} and an estimated scope of $${regionalNumber(budget)}.`,
            key_topics: [
                "Manual multi-step administrative tasks",
                "Consolidating workspace tools",
                "Improving project turnaround time"
            ],
            recommended_action: score >= 75
                ? "Prepare a structured project brief and review milestones at your next scheduled meeting."
                : "Update workspace notes with current requirements and review at next check-in.",
            suggested_next_step: `Summarize how unified workspace tools can simplify document and data tasks for ${company}.`
        };
    }

    async function handleAiScore() {
        const contactId = state.selectedContactId;
        const contact = state.contacts.find(c => c.id === contactId);
        if (!contact || state.isAiScoring) return;

        const session = await getSession();
        if (!session?.user?.id) {
            if (typeof window.openAuthModal === 'function') window.openAuthModal('signup');
            return;
        }

        if (window.JEVEXA_CONNECTIVITY?.isOnline() === false || (typeof navigator !== 'undefined' && !navigator.onLine)) {
            const offlineFallback = deterministicClientCrmScore(contact);
            contact.priority_score = offlineFallback.priority_score;
            contact.ai_summary = offlineFallback.summary;
            contact.suggested_next_step = offlineFallback.suggested_next_step;
            contact.ai_score_credits = 0;
            contact.ai_score_remaining = window.JEVEXA_GET_CREDITS_BALANCE?.() ?? undefined;
            contact.ai_generation_mode = 'deterministic';
            contact.ai_score_note = 'Offline deterministic local estimate (not Cloud AI; no request sent, no charge)';
            renderAiStrategyBox(contact);
            renderAll();
            window.showToast?.('⚠️ You are currently offline — deterministic local estimate shown (not Cloud AI; 0 credits charged). Reconnect for Cloud AI.');
            return;
        }

        state.isAiScoring = true;
        if (drawerAiScoreBtn) {
            drawerAiScoreBtn.disabled = true;
            drawerAiScoreBtn.innerHTML = '<i class="fas fa-circle-notch fa-spin"></i> <span>Summarizing…</span>';
        }

        const requestId = generateUuid();

        const crmScoreController = new AbortController();
        const crmScoreTimeoutId = setTimeout(() => crmScoreController.abort(), 35000);
        try {
            const res = await fetch('/api/crm/score', {
                method: 'POST',
                signal: crmScoreController.signal,
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${session.access_token}`,
                    'Idempotency-Key': requestId
                },
                body: JSON.stringify({
                    contact: {
                        id: contact.id,
                        name: contact.name,
                        company: contact.company,
                        role: contact.role,
                        website: contact.website,
                        project_budget: contact.project_budget,
                        stage: contact.stage,
                        notes: contact.notes
                    },
                    requestId
                })
            });

            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                if (res.status === 402) {
                    if (typeof window.JEVEXA_SHOW_UPGRADE_MODAL === 'function') {
                        window.JEVEXA_SHOW_UPGRADE_MODAL('Pro', 'AI Workspace Summary credits');
                    }
                }
                const err = new Error((typeof data?.error === 'string' ? data.error : data?.error?.message) || data?.message || 'AI summary request failed.');
                err.status = res.status;
                err.unconfirmedSettlement = data?.unconfirmedSettlement === true;
                throw err;
            }

            window.JEVEXA_CONNECTIVITY?.reportSuccess?.();
            const usage = window.JEVEXA_EXTRACT_CREDIT_USAGE?.(data);
            const scoreVal = typeof data.priority_score === 'number' ? data.priority_score : null;
            if (scoreVal === null) throw new Error('Summary response was incomplete. Please try again.');
            contact.ai_generation_mode = data.generation_mode || null;
            contact.ai_recommended_action = data.recommended_action || null;
            contact.ai_key_topics = Array.isArray(data.key_topics) ? data.key_topics : null;
            const levelVal = data.priority_level || (scoreVal >= 70 ? 'High' : scoreVal >= 40 ? 'Medium' : 'Low');
            contact.priority_score = scoreVal;
            contact.ai_summary = data.summary;
            contact.ai_score_credits = usage?.used ?? (Number.isFinite(data.charged_credits) ? data.charged_credits : (Number.isFinite(data.credits_used) ? data.credits_used : null));
            contact.ai_score_remaining = usage?.remaining ?? (Number.isFinite(data.remaining_credits) ? data.remaining_credits : undefined);
            contact.ai_score_note = null;
            if (data.suggested_next_step) {
                contact.suggested_next_step = data.suggested_next_step;
            }
            saveCachedContacts();

            if (typeof contact.ai_score_remaining === 'number') {
                if (typeof window.JEVEXA_UPDATE_CREDIT_BALANCE === 'function') {
                    window.JEVEXA_UPDATE_CREDIT_BALANCE(contact.ai_score_remaining);
                }
                if (typeof window.JEVEXA_SYNC_WORKSPACE_CREDITS === 'function') {
                    window.JEVEXA_SYNC_WORKSPACE_CREDITS();
                }
            }

            renderAiStrategyBox(contact);
            renderAll();
            await renderDrawerTimeline(contactId);

            if (typeof window.showToast === 'function') {
                window.showToast(data.generation_mode === 'deterministic'
                    ? `Deterministic estimate (not AI): ${scoreVal}/100 (${levelVal} Priority). 0 credits charged.`
                    : `AI Summary ready: ${scoreVal}/100 (${levelVal} Priority)`);
            }
        } catch (err) {
            if (err?.unconfirmedSettlement || (err?.status && err.status >= 400 && err.status < 500)) {
                window.showToast?.(err.message || 'Could not summarize contact.');
                return;
            }
            console.warn('AI Summary API request failed, applying deterministic fallback:', err);
            const fallback = deterministicClientCrmScore(contact);
            contact.priority_score = fallback.priority_score;
            contact.ai_summary = fallback.summary;
            contact.suggested_next_step = fallback.suggested_next_step;
            // Timeout/5xx/network: the backend may still settle this
            // request, so never claim 0/no charge before it confirms
            // (audit B36). Credits stay unknown until history reconciles.
            contact.ai_score_credits = null;
            contact.ai_score_remaining = undefined;
            contact.ai_generation_mode = 'deterministic';
            contact.ai_score_note = 'Deterministic local estimate (not Cloud AI) — credit charge unconfirmed; check your credit history.';

            renderAiStrategyBox(contact);
            renderAll();
            await renderDrawerTimeline(contactId);

            if (typeof window.showToast === 'function') {
                window.showToast(`Deterministic local estimate (not Cloud AI): ${fallback.priority_score}/100 (${fallback.priority_level}). Credit charge unconfirmed — check your credit history.`);
            }
        } finally {
            clearTimeout(crmScoreTimeoutId);
            state.isAiScoring = false;
            if (drawerAiScoreBtn) {
                drawerAiScoreBtn.disabled = false;
                drawerAiScoreBtn.innerHTML = '<i class="fas fa-wand-magic-sparkles"></i> <span>AI Summary & Priority</span>';
            }
        }
    }

    // D8: init guard — re-running init must never double-bind handlers.
    let eventsInitialized = false;
    function initEvents() {
        if (eventsInitialized) return;
        eventsInitialized = true;
        closeContactModal();
        closeContactDrawer();

        // M9: script.js is the single owner of Back/Close navigation
        // (returnToStudio); this module only cleans up its own modal/drawer.
        bindSafe(backBtn, 'click', () => {
            closeContactModal();
            closeContactDrawer();
        });
        bindSafe(closeBtn, 'click', () => {
            closeContactModal();
            closeContactDrawer();
        });

        bindSafe(viewKanbanBtn, 'click', () => {
            state.activeView = 'kanban';
            viewKanbanBtn?.classList.add('active');
            viewTableBtn?.classList.remove('active');
            renderAll();
        });
        bindSafe(viewTableBtn, 'click', () => {
            state.activeView = 'table';
            viewTableBtn?.classList.add('active');
            viewKanbanBtn?.classList.remove('active');
            renderAll();
        });

        let searchDebounce = null;
        bindSafe(searchInput, 'input', () => {
            clearTimeout(searchDebounce);
            searchDebounce = setTimeout(() => {
                state.searchQuery = searchInput.value;
                state.tablePage = 1;
                renderAll();
            }, 250);
        });
        bindSafe(sortSelect, 'change', () => {
            state.sortBy = sortSelect.value;
            state.tablePage = 1;
            renderAll();
        });
        bindSafe(reminderFilter, 'change', () => {
            state.filterReminder = reminderFilter.value;
            state.tablePage = 1;
            renderAll();
        });
        bindSafe(stageFilter, 'change', () => {
            state.filterStage = stageFilter.value;
            renderAll();
        });
        bindSafe(scoreFilter, 'change', () => {
            state.filterScore = scoreFilter.value;
            renderAll();
        });

        bindSafe(addContactBtn, 'click', () => openContactModal());
        bindSafe(contactModalCloseBtn, 'click', closeContactModal);
        bindSafe(contactModalCancelBtn, 'click', closeContactModal);
        bindSafe(contactModal, 'click', (e) => {
            if (e.target === contactModal) {
                e.preventDefault();
                closeContactModal();
            }
        });
        bindSafe(contactForm, 'submit', handleContactFormSubmit);

        bindSafe(exportCsvBtn, 'click', exportCsv);
        // Saved views: remember search/filter/sort combo per account.
        if (exportCsvBtn && !document.getElementById('crmSaveViewBtn')) {
            const saveViewBtn = document.createElement('button');
            saveViewBtn.type = 'button';
            saveViewBtn.id = 'crmSaveViewBtn';
            saveViewBtn.className = 'btn btn-sm btn-outline';
            saveViewBtn.innerHTML = '<i class="fas fa-filter"></i> <span>Saved View</span>';
            saveViewBtn.setAttribute('aria-label', 'Save or apply saved view');
            exportCsvBtn.parentNode.insertBefore(saveViewBtn, exportCsvBtn);
            saveViewBtn.addEventListener('click', async () => {
                const key = `jevexa_crm_saved_view:${state.currentUserId || 'guest'}`;
                let saved = null;
                try { saved = JSON.parse(localStorage.getItem(key) || 'null'); } catch (_) {}
                const applySaved = saved && typeof window.JEVEXA_CONFIRM === 'function'
                    ? await window.JEVEXA_CONFIRM({
                        title: 'Saved view',
                        message: 'Apply your saved view? Cancel saves the current view instead.',
                        confirmText: 'Apply saved view'
                    }) : false;
                if (applySaved) {
                    state.searchQuery = saved.searchQuery || '';
                    state.filterStage = saved.filterStage || 'all';
                    state.filterScore = saved.filterScore || 'all';
                    state.filterReminder = saved.filterReminder || 'all';
                    state.sortBy = saved.sortBy || 'newest';
                    if (searchInput) searchInput.value = state.searchQuery;
                    if (stageFilter) stageFilter.value = state.filterStage;
                    if (scoreFilter) scoreFilter.value = state.filterScore;
                    if (reminderFilter) reminderFilter.value = state.filterReminder;
                    if (sortSelect) sortSelect.value = state.sortBy;
                    state.tablePage = 1;
                    renderAll();
                    window.showToast?.('Saved view applied.');
                } else {
                    try {
                        localStorage.setItem(key, JSON.stringify({
                            searchQuery: state.searchQuery, filterStage: state.filterStage,
                            filterScore: state.filterScore, filterReminder: state.filterReminder,
                            sortBy: state.sortBy
                        }));
                        window.showToast?.('Current view saved.');
                    } catch (_) { window.showToast?.('Could not save view.'); }
                }
            });
        }
        bindSafe(importCsvBtn, 'click', () => csvFileInput?.click());
        bindSafe(csvFileInput, 'change', (e) => {
            const file = e.target.files?.[0];
            if (file) handleCsvImport(file);
            csvFileInput.value = '';
        });

        bindSafe(freeTierUpgradeBtn, 'click', () => {
            showCrmUpgradeModal();
        });

        bindSafe(drawerCloseBtn, 'click', closeContactDrawer);
        bindSafe(drawerBackdrop, 'click', closeContactDrawer);
        bindSafe(drawerAddNoteBtn, 'click', submitContactNote);
        bindSafe(drawerAiScoreBtn, 'click', handleAiScore);
        bindSafe(drawerDraftOutreachBtn, 'click', () => {
            const contact = state.contacts.find(c => c.id === state.selectedContactId);
            if (!contact) return;
            closeContactDrawer();
            if (typeof window.JEVEXA_STUDIO?.openOutreach === 'function') {
                window.JEVEXA_STUDIO.openOutreach(contact);
            } else if (typeof window.openOutreachWorkspace === 'function') {
                window.openOutreachWorkspace(true, contact);
            } else if (typeof window.JEVEXA_OUTREACH?.prefillLead === 'function') {
                window.JEVEXA_OUTREACH.prefillLead(contact);
            }
        });
        bindSafe(drawerEditBtn, 'click', () => {
            const contact = state.contacts.find(c => c.id === state.selectedContactId);
            if (contact) {
                closeContactDrawer();
                openContactModal(contact);
            }
        });
        bindSafe(drawerDeleteBtn, 'click', () => {
            if (state.selectedContactId) deleteContact(state.selectedContactId);
        });

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' || e.key === 'Esc') {
                const isModalOpen = contactModal && (!contactModal.hidden || contactModal.classList.contains('open'));
                const isDrawerOpen = contactDrawer && (!contactDrawer.hidden || contactDrawer.classList.contains('open'));

                if (isModalOpen) {
                    e.preventDefault();
                    e.stopImmediatePropagation();
                    closeContactModal();
                } else if (isDrawerOpen) {
                    e.preventDefault();
                    e.stopImmediatePropagation();
                    closeContactDrawer();
                }
            }
        });
    }

    const crmApi = window.JEVEXA_CRM = {
        fetchContacts,
        fetchLeads: fetchContacts,
        openContactDrawer,
        closeContactDrawer,
        openContactModal,
        closeContactModal,
        deleteContact,
        exportCsv,
        getContacts: () => state.contacts,
        getLeads: () => state.contacts,
        resetOnLogout: () => {
            contactsRevision++;
            state.currentUserId = null;
            state.activities = {};
            state.userPlan = 'free';
            state.contacts = [];
            state.selectedContactId = null;
            state.isLoadingContacts = false;
            state.isAiScoring = false;
            state.bulkSelected.clear();
            state.tablePage = 1;
            try { sessionStorage.removeItem(CACHE_KEY); } catch (_) {}
            window.JEVEXA_CLEAR_USED_CREDITS_FOOTER?.(drawerAiScoreBox, 'crmScoreCreditReceipt');
            closeContactModal();
            closeContactDrawer();
            renderAll();
        }
    };

    window.addEventListener('jevexa:auth-changed', event => {
        if (!(event instanceof CustomEvent)) return;
        if ((event.detail?.user?.id || null) !== state.currentUserId) {
            crmApi.resetOnLogout();
            if (event.detail?.user?.id && workspace?.classList.contains('open')) void fetchContacts();
        }
    });

    function checkAutoMount() {
        loadCachedContacts();
        initEvents();
        if (workspace && (!workspace.hidden || workspace.classList.contains('open') || window.location.pathname === '/tools/crm')) {
            fetchContacts();
        }
        window.dispatchEvent(new CustomEvent('crm:ready'));
        document.dispatchEvent(new CustomEvent('crm:ready'));
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', checkAutoMount);
    } else {
        checkAutoMount();
    }
})();
