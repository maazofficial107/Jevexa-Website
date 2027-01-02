/**
 * JEVEXA AI Studio - Team Admin Workspace Controller
 * Team management: copy-link invites, enforced Admin/Member/Viewer roles, status, audit log, CSV export.
 * Honesty rules: sample data is labelled sample, pending members are never
 * auto-activated, no invite email is claimed sent, unknown plan/seat values
 * are shown as unknown (never as a cached FREE PLAN fact), and "Last Active"
 * is shown only when the server marks it as verified activity.
 */

// === TEAM PURE HELPERS START (extracted by tests/team-flagship-20261231.test.mjs) ===
const TeamHelpers = (() => {
    'use strict';
    const PLAN_DISPLAY = {
        free: 'Free', lite: 'Lite', starter: 'Lite', pro: 'Pro',
        max: 'Max', business: 'Max', ultra: 'Ultra'
    };
    const PLAN_SEATS = { free: 3, lite: 5, starter: 5, pro: 15, max: 50, business: 50, ultra: 250 };
    const NEXT_PLAN = { free: 'Lite', lite: 'Pro', starter: 'Pro', pro: 'Max', max: 'Ultra', business: 'Ultra', ultra: null };

    function planDisplayName(tier) {
        if (!tier) return null;
        return PLAN_DISPLAY[String(tier).toLowerCase()] || null;
    }
    function nextPlanName(tier) {
        if (!tier) return 'Lite';
        const key = String(tier).toLowerCase();
        return Object.prototype.hasOwnProperty.call(NEXT_PLAN, key) ? NEXT_PLAN[key] : 'Lite';
    }
    // Strong, bounded email validation (client guard; server must re-validate).
    function validateTeamEmail(raw) {
        const email = String(raw || '').trim().toLowerCase();
        if (!email) return { ok: false, email, error: 'empty' };
        if (email.length > 254) return { ok: false, email, error: 'too_long' };
        const parts = email.split('@');
        if (parts.length !== 2) return { ok: false, email, error: 'format' };
        const [local, domain] = parts;
        if (!local || local.length > 64) return { ok: false, email, error: 'format' };
        if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) return { ok: false, email, error: 'format' };
        if (!/^[a-z0-9!#$%&'*+/=?^_`{|}~.-]+$/.test(local)) return { ok: false, email, error: 'format' };
        if (!domain || domain.length > 253 || domain.includes('..')) return { ok: false, email, error: 'format' };
        const labels = domain.split('.');
        if (labels.length < 2) return { ok: false, email, error: 'format' };
        for (const label of labels) {
            if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) return { ok: false, email, error: 'format' };
        }
        if (!/^[a-z]{2,}$/.test(labels[labels.length - 1])) return { ok: false, email, error: 'format' };
        return { ok: true, email, error: null };
    }
    function seatSummary(members, maxSeats) {
        const used = Array.isArray(members) ? members.length : 0;
        if (!Number.isFinite(maxSeats) || maxSeats <= 0) {
            return { used, total: null, open: null, full: false, percent: null, known: false };
        }
        return {
            used, total: maxSeats, open: Math.max(0, maxSeats - used),
            full: used >= maxSeats, percent: Math.min(100, Math.round((used / maxSeats) * 100)), known: true
        };
    }
    function isSampleMember(member) {
        return Boolean(member) && (member.is_sample === true || member.source === 'sample'
            || member.id === 'mem_1' || member.id === 'mem_2');
    }
    function isSampleState(owner, members) {
        if (!owner || owner === 'guest') return true;
        return Array.isArray(members) && members.length > 0 && members.every(isSampleMember);
    }
    // Pending can never be clicked into Active: only a real acceptance flow may
    // do that. Active <-> Suspended are the only owner-driven transitions.
    function nextStatusAction(status) {
        if (status === 'Active') return 'Suspended';
        if (status === 'Suspended') return 'Active';
        return null;
    }
    // Last Active is shown ONLY for server-verified activity. Invite dates and
    // "now" stamps are not activity, so they render as unknown.
    function lastActiveLabel(member) {
        if (!member || member.activity_verified !== true) return '—';
        const raw = member.last_active_at;
        if (!raw || Number.isNaN(Date.parse(raw))) return '—';
        return globalThis.JEVEXA_REGIONAL?.formatDate?.(raw) ?? new Date(raw).toLocaleDateString();
    }
    function filterMembers(members, filters = {}) {
        const query = String(filters.query || '').trim().toLowerCase();
        const role = filters.role || 'All';
        const status = filters.status || 'All';
        return (Array.isArray(members) ? members : []).filter(m => {
            if (role !== 'All' && m.role !== role) return false;
            if (status !== 'All' && (m.status || 'Active') !== status) return false;
            if (query && !`${m.name || ''} ${m.email || ''}`.toLowerCase().includes(query)) return false;
            return true;
        });
    }
    function sortMembers(members, sortKey = 'name') {
        const rank = { Owner: 0, Admin: 1, Member: 2, Viewer: 3 };
        const list = [...(Array.isArray(members) ? members : [])];
        const byName = (a, b) => String(a.name || a.email || '').localeCompare(String(b.name || b.email || ''));
        if (sortKey === 'role') list.sort((a, b) => ((rank[a.role] ?? 9) - (rank[b.role] ?? 9)) || byName(a, b));
        else if (sortKey === 'status') list.sort((a, b) => String(a.status || '').localeCompare(String(b.status || '')) || byName(a, b));
        else if (sortKey === 'email') list.sort((a, b) => String(a.email || '').localeCompare(String(b.email || '')));
        else list.sort((a, b) => ((rank[a.role] ?? 9) - (rank[b.role] ?? 9)) || byName(a, b));
        return list;
    }
    function paginate(items, page = 1, pageSize = 25) {
        const list = Array.isArray(items) ? items : [];
        const size = Math.max(1, Math.floor(pageSize) || 25);
        const totalPages = Math.max(1, Math.ceil(list.length / size));
        const safePage = Math.min(Math.max(1, Math.floor(page) || 1), totalPages);
        return {
            items: list.slice((safePage - 1) * size, safePage * size),
            page: safePage, pageSize: size, totalPages, total: list.length
        };
    }
    function csvEscape(val) {
        const t = String(val ?? '');
        return '"' + (/^[=+\-@\t\r]/.test(t) ? "'" + t : t).replace(/"/g, '""') + '"';
    }
    function memberRecordSource(member) {
        if (isSampleMember(member)) return 'Sample (excluded)';
        if (member && (member.local_only === true || member.source === 'local')) return 'Local (unconfirmed)';
        return 'Server';
    }
    // Sample rows are excluded from export; local/unconfirmed rows are included
    // but explicitly marked. Returns counts so the UI can report honestly.
    function buildTeamCsv(members, auditLogs) {
        const lines = [];
        let exportedMembers = 0, excludedSample = 0, localMarked = 0;
        lines.push('"# WORKSPACE TEAM MEMBERS"');
        lines.push('"Name","Email","Role","Status","Last Active (verified)","Record Source"');
        (Array.isArray(members) ? members : []).forEach(m => {
            if (isSampleMember(m)) { excludedSample += 1; return; }
            const source = memberRecordSource(m);
            if (source.startsWith('Local')) localMarked += 1;
            exportedMembers += 1;
            const lastActive = m.activity_verified === true && m.last_active_at ? m.last_active_at : '';
            lines.push([m.name || '', m.email || '', m.role || '', m.status || '', lastActive, source].map(csvEscape).join(','));
        });
        lines.push('');
        lines.push('"# WORKSPACE AUDIT LOG"');
        lines.push('"Timestamp","Action","Actor","Details","Status"');
        let exportedLogs = 0;
        (Array.isArray(auditLogs) ? auditLogs : []).forEach(l => {
            if (l && (l.status === 'Sample' || l.is_sample === true)) return;
            exportedLogs += 1;
            lines.push([l.timestamp || '', l.action || '', l.actor || '', l.details || '', l.status || ''].map(csvEscape).join(','));
        });
        return { csv: lines.join('\n'), exportedMembers, excludedSample, localMarked, exportedLogs };
    }
    // Invite link honesty: a link exists ONLY when the server returned a
    // token/accept_path. email_sent is never claimed true by this UI.
    function inviteLinkFromResponse(data, origin) {
        const invite = data && typeof data === 'object' ? data.invite : null;
        const base = typeof origin === 'string' && /^https?:\/\//.test(origin) ? origin.replace(/\/$/, '') : '';
        // Audit-failure responses carry the one-time link at top level
        // (accept_path) so it is never lost; honour that shape too.
        if ((!invite || typeof invite !== 'object')
            && typeof data?.accept_path === 'string' && data.accept_path.startsWith('/')) {
            return base + data.accept_path;
        }
        if (!invite || typeof invite !== 'object') return null;
        if (typeof invite.accept_path === 'string' && invite.accept_path.startsWith('/')) {
            return base + invite.accept_path;
        }
        if (typeof invite.token === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(invite.token)) {
            return `${base}/tools/team-admin?invite_token=${encodeURIComponent(invite.token)}`;
        }
        return null;
    }
    function inviteWarningFromResponse(data) {
        if (!data || typeof data !== 'object') return null;
        if (inviteLinkFromResponse(data, '')) return null;
        return typeof data.invite_warning === 'string' && data.invite_warning ? data.invite_warning : null;
    }
    // Extract a well-formed invite token from a URL string; anything else
    // is ignored. The token itself must never be logged or persisted
    // beyond sessionStorage (see controller).
    function parseInviteTokenFromUrl(urlString) {
        try {
            const token = new URL(String(urlString || ''), 'https://jevexaai.com').searchParams.get('invite_token') || '';
            return /^[A-Za-z0-9_-]{32,128}$/.test(token) ? token : null;
        } catch (_) { return null; }
    }
    function inviteErrorMessage(status, code, fallback) {
        if (status === 410 || code === 'invite_expired') return 'This invite link has expired. Ask the workspace owner to resend it.';
        if (status === 409 || code === 'invite_not_pending') return 'This invite link has already been used or revoked.';
        if (code === 'invite_email_mismatch') return 'Sign in with the invited email address to respond to this invitation.';
        if (status === 404 || code === 'invite_invalid') return 'This invite link is invalid.';
        if (code === 'team_invites_not_configured') return 'Secure team invites are not configured yet. Ask the workspace owner to try again later.';
        return typeof fallback === 'string' && fallback ? fallback : 'Could not confirm your response. Please retry.';
    }
    return {
        PLAN_DISPLAY, PLAN_SEATS, planDisplayName, nextPlanName, validateTeamEmail,
        seatSummary, isSampleMember, isSampleState, nextStatusAction, lastActiveLabel,
        filterMembers, sortMembers, paginate, csvEscape, memberRecordSource, buildTeamCsv,
        inviteLinkFromResponse, inviteWarningFromResponse, parseInviteTokenFromUrl, inviteErrorMessage
    };
})();
// === TEAM PURE HELPERS END ===

(() => {
    'use strict';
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
    const H = TeamHelpers;

    let workspaceOwner = window.JEVEXA_WORKSPACE_OWNER?.() || 'guest';
    const scopedKey = key => `${key}:${workspaceOwner}`;

    // i18n: route dynamic strings through the platform helper when present.
    // Every key used here needs a dictionary entry (see integration notes).
    function t(key, fallback, vars) {
        let text = null;
        try {
            const candidate = window.JEVEXA_I18N?.t?.(key) || window.JEVEXA_TRANSLATE?.(key) || window.t?.(key);
            if (typeof candidate === 'string' && candidate && candidate !== key) text = candidate;
        } catch (_) {}
        text = text || fallback;
        if (vars) Object.entries(vars).forEach(([k, v]) => { text = text.replaceAll(`{${k}}`, String(v)); });
        return text;
    }

    const bindSafe = (target, type, handler, options) => {
        if (!target) return;
        if (window.JEVEXA_SAFE_INTERACTION?.bind) {
            window.JEVEXA_SAFE_INTERACTION.bind(target, type, handler, options);
        } else {
            target.addEventListener(type, handler, options?.listenerOptions);
        }
    };

    function downloadFile(filename, content, mimeType = 'text/plain;charset=utf-8;') {
        const blob = new Blob([content], { type: mimeType });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(() => URL.revokeObjectURL(link.href), 1500);
    }

    // In-app confirmation modal (no native browser dialogs). Resolves true
    // only when the action button is chosen; Cancel, Escape, backdrop click
    // and logout/account-switch dismissal all resolve false, so callers make
    // no state change and no request on cancel. Cancel is focused first so
    // an accidental Enter can never suspend/remove/revoke.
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
    function askConfirm({ title, message, actionLabel, cancelLabel, danger = true }) {
        if (confirmModalState) return Promise.resolve(false);
        return new Promise(resolve => {
            const previouslyFocused = document.activeElement;
            const overlay = document.createElement('div');
            overlay.className = 'jevexa-confirm-backdrop team-confirm-backdrop';
            overlay.style.cssText = 'position:fixed;inset:0;z-index:10000;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(0,0,0,0.55);';
            const panel = document.createElement('div');
            panel.className = 'jevexa-confirm-panel team-confirm-panel';
            panel.setAttribute('role', 'dialog');
            panel.setAttribute('aria-modal', 'true');
            panel.setAttribute('aria-labelledby', 'teamConfirmTitle');
            panel.setAttribute('aria-describedby', 'teamConfirmMessage');
            panel.style.cssText = 'width:100%;max-width:440px;max-height:calc(100vh - 32px);overflow:auto;padding:22px;border-radius:14px;border:1px solid var(--jv-border, rgba(127,127,127,0.45));background:var(--jv-surface, Canvas);color:var(--jv-text, CanvasText);box-shadow:0 24px 60px rgba(0,0,0,0.45);';
            const heading = document.createElement('h2');
            heading.id = 'teamConfirmTitle';
            heading.textContent = title;
            heading.style.cssText = 'margin:0 0 10px;font-size:18px;line-height:1.3;';
            const body = document.createElement('p');
            body.id = 'teamConfirmMessage';
            body.textContent = message;
            body.style.cssText = 'margin:0 0 20px;font-size:14px;line-height:1.55;overflow-wrap:anywhere;';
            const actions = document.createElement('div');
            actions.style.cssText = 'display:flex;flex-wrap:wrap;gap:10px;justify-content:flex-end;';
            const cancelBtn = document.createElement('button');
            cancelBtn.type = 'button';
            cancelBtn.className = 'btn btn-outline team-confirm-cancel';
            cancelBtn.textContent = cancelLabel;
            cancelBtn.style.cssText = 'min-height:44px;padding:8px 18px;';
            const actionBtn = document.createElement('button');
            actionBtn.type = 'button';
            actionBtn.className = 'btn team-confirm-action';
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

    const DEFAULT_MEMBERS = [
        {
            id: 'mem_1',
            name: 'Demo Owner',
            email: 'owner.demo@example.com',
            role: 'Owner',
            status: 'Active',
            is_sample: true
        },
        {
            id: 'mem_2',
            name: 'Demo Collaborator',
            email: 'admin.demo@example.com',
            role: 'Admin',
            status: 'Active',
            is_sample: true
        }
    ];

    const DEFAULT_AUDIT_LOGS = [
        {
            timestamp: new Date(Date.now() - 1000 * 60 * 15).toISOString(),
            action: 'Role Assigned (Sample)',
            actor: 'Demo Owner (Owner)',
            details: 'Sample audit entry: assigned role Admin to admin.demo@example.com',
            status: 'Sample'
        },
        {
            timestamp: new Date(Date.now() - 1000 * 60 * 120).toISOString(),
            action: 'Member Invited (Sample)',
            actor: 'Demo Owner (Owner)',
            details: 'Sample audit entry: workspace invitation logged for member.demo@example.com',
            status: 'Sample'
        }
    ];

    const MEMBERS_STORAGE_KEY = 'jevexa_team_members_cache';
    const AUDIT_STORAGE_KEY = 'jevexa_team_audit_cache';
    const WORKSPACE_SELECTION_KEY = 'jevexa_team_selected_workspace';
    const AUDIT_RENDER_CAP = 200;

    // H1: selected workspace (own id or a linked workspace id),
    // persisted per signed-in account so a linked member returns to
    // the workspace they were viewing. Server re-checks access on
    // every call; this value alone grants nothing.
    function readSelectedWorkspaceId(owner) {
        if (!owner || owner === 'guest') return null;
        try {
            const raw = localStorage.getItem(`${WORKSPACE_SELECTION_KEY}:${owner}`);
            return raw && /^[A-Za-z0-9_-]{3,80}$/.test(raw) ? raw : null;
        } catch (_) { return null; }
    }
    function persistSelectedWorkspaceId() {
        if (workspaceOwner === 'guest') return;
        try {
            if (state.selectedWorkspaceId) {
                localStorage.setItem(scopedKey(WORKSPACE_SELECTION_KEY), state.selectedWorkspaceId);
            } else {
                localStorage.removeItem(scopedKey(WORKSPACE_SELECTION_KEY));
            }
        } catch (_) {}
    }
    // Workspace id to send on API calls; null means "my own workspace"
    // (the server defaults to the actor), so own-workspace calls keep
    // their previous shape.
    function activeWorkspaceParam() {
        return state.selectedWorkspaceId && state.selectedWorkspaceId !== workspaceOwner
            ? state.selectedWorkspaceId : null;
    }
    function withWorkspaceQuery(path) {
        const workspaceId = activeWorkspaceParam();
        if (!workspaceId) return path;
        return `${path}${path.includes('?') ? '&' : '?'}workspace_user_id=${encodeURIComponent(workspaceId)}`;
    }
    function withWorkspaceBody(payload) {
        const workspaceId = activeWorkspaceParam();
        return workspaceId ? { ...(payload || {}), workspace_user_id: workspaceId } : (payload || {});
    }

    function readCache(key) {
        try {
            const raw = localStorage.getItem(scopedKey(key));
            return raw ? JSON.parse(raw) : null;
        } catch (_) { return null; }
    }
    // Cache payload carries plan facts + timestamp so a cached team list never
    // masquerades as FREE PLAN / 3 seats. Legacy array caches load with
    // unknown plan (maxSeats null) until the server confirms.
    function loadCachedTeam() {
        const membersPayload = readCache(MEMBERS_STORAGE_KEY);
        const auditPayload = readCache(AUDIT_STORAGE_KEY);
        const members = Array.isArray(membersPayload) ? membersPayload
            : (Array.isArray(membersPayload?.members) ? membersPayload.members : null);
        const auditLogs = Array.isArray(auditPayload) ? auditPayload
            : (Array.isArray(auditPayload?.auditLogs) ? auditPayload.auditLogs : null);
        if (!members && !auditLogs) return null;
        // A cached team list belongs to one workspace only; never show
        // the own-workspace cache inside a linked workspace (or back).
        const cachedWorkspaceId = membersPayload?.workspace_user_id || null;
        const selectedId = readSelectedWorkspaceId(workspaceOwner);
        const wantedId = selectedId && selectedId !== workspaceOwner ? selectedId : null;
        if ((cachedWorkspaceId || null) !== wantedId) return null;
        return {
            members: members || [],
            auditLogs: auditLogs || [],
            maxSeats: Number.isFinite(membersPayload?.maxSeats) ? membersPayload.maxSeats : null,
            userTier: membersPayload?.userTier || null,
            savedAt: membersPayload?.savedAt || null
        };
    }
    function saveCachedTeam() {
        if (workspaceOwner === 'guest') return; // never persist sample/guest state as account data
        try {
            const savedAt = new Date().toISOString();
            localStorage.setItem(scopedKey(MEMBERS_STORAGE_KEY), JSON.stringify({
                members: state.members, maxSeats: state.maxSeats, userTier: state.userTier, savedAt,
                workspace_user_id: activeWorkspaceParam()
            }));
            localStorage.setItem(scopedKey(AUDIT_STORAGE_KEY), JSON.stringify({
                auditLogs: state.auditLogs.slice(0, AUDIT_RENDER_CAP), savedAt
            }));
        } catch (_) {}
    }
    // Privacy: remove EVERY account-scoped team cache key (any user suffix),
    // plus the legacy unscoped keys. Called on logout and account switch.
    function clearAllTeamCaches(keepSelectionForOwner = null) {
        try {
            const doomed = [];
            for (let i = 0; i < localStorage.length; i += 1) {
                const key = localStorage.key(i);
                if (!key) continue;
                if (key.startsWith(MEMBERS_STORAGE_KEY) || key.startsWith(AUDIT_STORAGE_KEY)) doomed.push(key);
                // Workspace selection is account-scoped too; only the
                // incoming account's own selection survives a switch.
                if (key.startsWith(WORKSPACE_SELECTION_KEY)
                    && key !== `${WORKSPACE_SELECTION_KEY}:${keepSelectionForOwner}`) doomed.push(key);
            }
            doomed.forEach(key => localStorage.removeItem(key));
        } catch (_) {}
    }

    const cachedAtBoot = workspaceOwner === 'guest' ? null : loadCachedTeam();
    const state = {
        members: cachedAtBoot?.members || (workspaceOwner === 'guest' ? [...DEFAULT_MEMBERS] : []),
        auditLogs: cachedAtBoot?.auditLogs || (workspaceOwner === 'guest' ? [...DEFAULT_AUDIT_LOGS] : []),
        maxSeats: workspaceOwner === 'guest' ? 3 : (cachedAtBoot?.maxSeats ?? null),
        userTier: workspaceOwner === 'guest' ? 'free' : (cachedAtBoot?.userTier ?? null),
        isLoading: workspaceOwner !== 'guest',
        isStale: Boolean(cachedAtBoot),
        serverConfirmed: false,
        legacyUnverified: [],
        actorRole: null,
        workspaces: [],
        selectedWorkspaceId: readSelectedWorkspaceId(workspaceOwner),
        auditPagination: null,
        auditLoadingMore: false,
        filters: { query: '', role: 'All', status: 'All', sort: 'name', page: 1, pageSize: 25 }
    };
    const INVITE_TOKEN_SESSION_KEY = 'jevexa_team_invite_token';

    const workspace = document.getElementById('teamAdminWorkspace');
    const backBtn = document.getElementById('teamAdminBackToStudio');
    const closeBtn = document.getElementById('teamAdminWorkspaceClose');
    const demoBannerEl = document.getElementById('teamDemoBanner');
    const seatCounterEl = document.getElementById('teamSeatCounter');
    const planBadgeEl = document.getElementById('teamPlanBadge');
    const roleSummaryEl = document.getElementById('teamRoleSummary');
    const statusEl = document.getElementById('teamAdminStatus');
    const inviteBtn = document.getElementById('teamInviteModalBtn');
    const memberTableBody = document.getElementById('teamMemberTableBody');
    const memberCountEl = document.getElementById('teamMemberCount');
    const inviteModal = document.getElementById('teamInviteModal');
    const inviteModalClose = document.getElementById('teamInviteClose');
    const inviteModalCancel = document.getElementById('teamInviteCancel');
    const inviteForm = document.getElementById('teamInviteForm');
    const inviteEmailInput = document.getElementById('teamInviteEmail');
    const inviteRoleSelect = document.getElementById('teamInviteRole');
    const inviteErrorEl = document.getElementById('teamInviteError');
    const auditTableBody = document.getElementById('teamAuditTableBody');
    const exportAuditCsvBtn = document.getElementById('teamExportAuditCsvBtn');
    const refreshAuditBtn = document.getElementById('teamRefreshAuditBtn');
    const workspaceSwitcherEl = document.getElementById('teamWorkspaceSwitcher');
    const workspaceSelectEl = document.getElementById('teamWorkspaceSelect');
    const actorRoleBadgeEl = document.getElementById('teamActorRoleBadge');

    // H1: sample banner ONLY for guest/sample state, never for a signed-in team.
    function syncDemoBanner() {
        const show = H.isSampleState(workspaceOwner, state.members);
        const banner = demoBannerEl || document.getElementById('teamDemoBanner');
        if (!banner) return;
        banner.hidden = !show;
        if (show) banner.removeAttribute('hidden'); else banner.setAttribute('hidden', '');
        banner.style.display = show ? '' : 'none';
    }

    function setAdminStatus(message, type = 'info') {
        if (!statusEl) return;
        statusEl.textContent = message || '';
        statusEl.className = message ? `team-status-msg ${type}` : 'team-status-msg';
    }
    function setInviteError(message) {
        if (!inviteErrorEl) return;
        inviteErrorEl.textContent = message || '';
        inviteErrorEl.hidden = !message;
        if (message) inviteErrorEl.removeAttribute('hidden'); else inviteErrorEl.setAttribute('hidden', '');
    }

    // H1 role-aware rendering. Server enforces the same matrix; this
    // only avoids showing controls the actor cannot use. Guest/sample
    // mode keeps its local demo controls. A linked workspace whose
    // role is not confirmed yet renders read-only (Viewer) until the
    // server answers.
    function effectiveActorRole() {
        if (workspaceOwner === 'guest') return 'Owner';
        if (state.actorRole) return state.actorRole;
        const workspaceId = activeWorkspaceParam();
        if (!workspaceId) return 'Owner';
        const entry = state.workspaces.find(w => w.workspace_user_id === workspaceId);
        return entry?.role || 'Viewer';
    }
    function actorCan(action) {
        const role = effectiveActorRole();
        if (action === 'invite' || action === 'manage') return role === 'Owner' || role === 'Admin';
        if (action === 'manage_admin') return role === 'Owner';
        if (action === 'audit') return role === 'Owner' || role === 'Admin' || role === 'Member';
        return true;
    }
    function roleLabel(role) {
        return t(role, role);
    }
    let workspaceSwitcherSignature = '';
    function renderWorkspaceSwitcher() {
        const show = workspaceOwner !== 'guest' && state.workspaces.length > 1;
        if (workspaceSwitcherEl) {
            workspaceSwitcherEl.hidden = !show;
            workspaceSwitcherEl.style.display = show ? 'flex' : 'none';
        }
        if (workspaceSelectEl && show) {
            const currentValue = state.selectedWorkspaceId || workspaceOwner;
            // Rebuilding options on every render would drop focus /
            // close an open dropdown; only rebuild when they change.
            const signature = `${currentValue}|${state.workspaces.map(w => `${w.workspace_user_id}:${w.role}:${w.owner_email || ''}`).join('|')}`;
            if (signature !== workspaceSwitcherSignature) {
                workspaceSwitcherSignature = signature;
                workspaceSelectEl.innerHTML = state.workspaces.map(entry => {
                    const label = entry.is_own
                        ? `${t('My workspace', 'My workspace')} (${roleLabel('Owner')})`
                        : `${entry.owner_email || t('Workspace', 'Workspace')} (${roleLabel(entry.role)})`;
                    return `<option value="${escapeHtml(entry.workspace_user_id)}"${entry.workspace_user_id === currentValue ? ' selected' : ''}>${escapeHtml(label)}</option>`;
                }).join('');
                workspaceSelectEl.value = currentValue;
            }
        }
        if (actorRoleBadgeEl) {
            const role = effectiveActorRole();
            const showBadge = workspaceOwner !== 'guest' && Boolean(activeWorkspaceParam());
            actorRoleBadgeEl.hidden = !showBadge;
            actorRoleBadgeEl.style.display = showBadge ? '' : 'none';
            if (showBadge) {
                actorRoleBadgeEl.textContent = `${t('Your role', 'Your role')}: ${roleLabel(role)}`;
            }
        }
    }
    // Hide controls the actor's role cannot use: invite for
    // Member/Viewer, the audit card for Viewer, and the Admin invite
    // option for anyone but the Owner.
    function applyRoleVisibility() {
        renderWorkspaceSwitcher();
        const canInvite = actorCan('invite');
        if (inviteBtn) {
            inviteBtn.hidden = !canInvite;
            inviteBtn.style.display = canInvite ? '' : 'none';
            if (!canInvite && inviteModal && !inviteModal.hidden) closeInviteModal();
        }
        const auditCard = workspace?.querySelector('.team-audit-card');
        if (auditCard) {
            const canAudit = workspaceOwner === 'guest' || actorCan('audit');
            auditCard.hidden = !canAudit;
            auditCard.style.display = canAudit ? '' : 'none';
        }
        if (inviteRoleSelect) {
            const adminOption = inviteRoleSelect.querySelector('option[value="Admin"]');
            if (adminOption) {
                const canPromoteAdmin = actorCan('manage_admin');
                adminOption.disabled = !canPromoteAdmin;
                adminOption.hidden = !canPromoteAdmin;
                if (!canPromoteAdmin && inviteRoleSelect.value === 'Admin') {
                    inviteRoleSelect.value = 'Member';
                }
            }
        }
    }

    async function fetchWithTimeout(url, options = {}, timeoutMs = 12000) {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
        try {
            return await fetch(url, { ...options, signal: controller.signal });
        } finally {
            clearTimeout(timeoutId);
        }
    }
    async function getSession() {
        if (typeof window.supabaseClient === 'undefined' || !window.supabaseClient?.auth?.getSession) return null;
        try {
            const { data } = await window.supabaseClient.auth.getSession();
            return data?.session || null;
        } catch { return null; }
    }

    function markStale(message) {
        state.isStale = true;
        state.isLoading = false;
        setAdminStatus(message || t('team.stale', 'Could not refresh from the server — showing the last saved team list, which may be out of date.'), 'error');
        renderMembers();
        renderAuditLogs();
    }

    // H1: own + linked workspaces for the switcher. A failure here
    // never blocks the team list; the switcher simply stays hidden.
    async function fetchWorkspaces() {
        const session = await getSession();
        if (!session || workspaceOwner !== session.user.id) return false;
        try {
            const res = await fetchWithTimeout('/api/team/workspaces', {
                headers: { 'Authorization': `Bearer ${session.access_token}` }
            });
            const data = await res.json().catch(() => ({}));
            if (workspaceOwner !== session.user.id) return false;
            if (res.ok && Array.isArray(data.workspaces)) {
                state.workspaces = data.workspaces.filter(w => w && w.workspace_user_id);
                // Selection pointing at a workspace we no longer have
                // access to falls back to the own workspace.
                if (state.selectedWorkspaceId
                    && !state.workspaces.some(w => w.workspace_user_id === state.selectedWorkspaceId)) {
                    state.selectedWorkspaceId = null;
                    state.actorRole = null;
                    persistSelectedWorkspaceId();
                }
                renderWorkspaceSwitcher();
                return true;
            }
            return false;
        } catch (err) {
            console.warn('Failed to load team workspaces from API:', err);
            return false;
        }
    }

    // Workspaces first (so role-aware rendering and the audit fetch
    // know the actor's role), then team list, then audit when allowed.
    async function loadTeamData() {
        await fetchWorkspaces();
        const roster = await fetchTeamMembers();
        const audit = actorCan('audit') ? await fetchAuditLogs() : false;
        if (!actorCan('audit')) {
            state.auditLogs = [];
            state.auditPagination = null;
            renderAuditLogs();
        }
        applyRoleVisibility();
        return { roster, audit };
    }

    async function switchWorkspace(workspaceId) {
        const nextId = workspaceId && workspaceId !== workspaceOwner ? workspaceId : null;
        if ((state.selectedWorkspaceId || null) === nextId && nextId !== null) return;
        state.selectedWorkspaceId = nextId;
        persistSelectedWorkspaceId();
        // Never carry one workspace's team list/audit into another.
        state.members = [];
        state.auditLogs = [];
        state.legacyUnverified = [];
        state.actorRole = null;
        state.maxSeats = null;
        state.userTier = null;
        state.isLoading = true;
        state.isStale = false;
        state.serverConfirmed = false;
        state.auditPagination = null;
        state.filters.page = 1;
        hideInvitePanel();
        renderLegacyPrompt();
        renderMembers();
        renderAuditLogs();
        await loadTeamData();
    }

    async function fetchTeamMembers() {
        const session = await getSession();
        if (!session) { state.isLoading = false; syncDemoBanner(); return false; }
        state.isLoading = true;
        renderMembers();
        try {
            const res = await fetchWithTimeout(withWorkspaceQuery('/api/team/members'), {
                headers: { 'Authorization': `Bearer ${session.access_token}` }
            });
            const data = await res.json().catch(() => ({}));
            if (workspaceOwner !== session.user.id) return false;
            if (res.status === 403 && activeWorkspaceParam()) {
                // Linked access was removed/suspended: fall back to the
                // own workspace instead of showing a dead team list.
                state.selectedWorkspaceId = null;
                state.actorRole = null;
                persistSelectedWorkspaceId();
                setAdminStatus(t('team.workspaceAccessRemoved', 'You no longer have access to that workspace. Showing your own workspace.'), 'error');
                void fetchWorkspaces();
                return fetchTeamMembers();
            }
            if (res.ok && Array.isArray(data.members)) {
                state.members = data.members;
                // Seat facts come from the server response only.
                state.maxSeats = Number.isFinite(data.maxSeats) ? data.maxSeats
                    : (H.PLAN_SEATS[String(data.tier || '').toLowerCase()] ?? null);
                state.userTier = data.tier || null;
                state.isLoading = false;
                state.isStale = false;
                state.serverConfirmed = true;
                state.legacyUnverified = Array.isArray(data.legacy_unverified) ? data.legacy_unverified : [];
                state.actorRole = typeof data.actor_role === 'string' ? data.actor_role : null;
                saveCachedTeam();
                renderMembers();
                renderLegacyPrompt();
                const usage = window.JEVEXA_EXTRACT_CREDIT_USAGE?.(data);
                window.JEVEXA_RENDER_USED_CREDITS_FOOTER?.(
                    document.querySelector('#teamAdminWorkspace .team-roster-card'),
                    usage?.used ?? 0,
                    { id: 'teamCreditReceipt', allowZero: true, tier: state.userTier, remaining: usage?.remaining, note: 'Included in plan' }
                );
                return true;
            }
            markStale(data.error || t('team.loadFailed', 'Could not load team members from server. Showing the last saved team list.'));
            return false;
        } catch (err) {
            console.warn('Failed to load team members from API:', err);
            if (workspaceOwner === session.user.id) markStale();
            return false;
        }
    }

    async function fetchAuditLogs(append = false) {
        // Viewer is read-only without audit access; don't fire a
        // request the server must 403.
        if (workspaceOwner !== 'guest' && !actorCan('audit')) {
            state.auditLogs = [];
            state.auditPagination = null;
            renderAuditLogs();
            return false;
        }
        const session = await getSession();
        if (!session) return false;
        if (append && state.auditLoadingMore) return false;
        const offset = append && state.auditPagination
            ? (state.auditPagination.offset || 0) + (state.auditPagination.returned || 0) : 0;
        if (append) state.auditLoadingMore = true;
        try {
            const res = await fetchWithTimeout(withWorkspaceQuery(`/api/team/audit?limit=50&offset=${offset}`), {
                headers: { 'Authorization': `Bearer ${session.access_token}` }
            });
            const data = await res.json().catch(() => ({}));
            if (workspaceOwner !== session.user.id) return false;
            if (res.ok && Array.isArray(data.logs)) {
                state.auditLogs = append ? [...state.auditLogs, ...data.logs] : data.logs;
                state.auditPagination = data.pagination && typeof data.pagination === 'object' ? data.pagination : null;
                saveCachedTeam();
                renderAuditLogs();
                return true;
            }
            setAdminStatus(data.error || t('team.auditLoadFailed', 'Could not load the audit log from the server.'), 'error');
            return false;
        } catch (err) {
            console.warn('Failed to load audit logs from API:', err);
            return false;
        } finally {
            state.auditLoadingMore = false;
        }
    }

    async function syncTeamMemberMutation(method, payload, query = '') {
        const owner = workspaceOwner;
        const session = await getSession();
        if (owner !== workspaceOwner) return { error: 'The active account changed.', status: 409 };
        if (!session && workspaceOwner === 'guest') return { localOnly: true };
        if (!session || workspaceOwner !== session.user.id) return { error: 'Sign in again to update this team.', status: 401 };
        try {
            const res = await fetchWithTimeout(withWorkspaceQuery(`/api/team/members${query}`), {
                method,
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.access_token}` },
                body: payload ? JSON.stringify(withWorkspaceBody(payload)) : undefined
            });
            const data = await res.json().catch(() => ({}));
            if (workspaceOwner !== session.user.id) return { error: 'The active account changed.', status: 409 };
            if (!res.ok || !data.ok) {
                return { error: data.error || 'Could not confirm this team change.', status: res.ok ? 503 : res.status };
            }
            return { ok: true, data };
        } catch (err) {
            return { error: 'Network error — this change was not saved on the server. Please retry.', status: 503 };
        }
    }

    function findMemberByButton(el) {
        const targetId = el?.dataset?.memberId || '';
        const targetEmail = (el?.dataset?.email || '').toLowerCase();
        return state.members.find(m =>
            (targetId && String(m.id) === String(targetId))
            || (targetEmail && String(m.email || '').toLowerCase() === targetEmail)
        );
    }

    function addLocalAudit(action, details) {
        // Local entries are explicitly unconfirmed until a server refresh replaces them.
        state.auditLogs.unshift({
            timestamp: new Date().toISOString(),
            action, actor: t('team.actorYou', 'You (this device)'),
            details, status: 'Local (unconfirmed)'
        });
    }

    // --- Copy-link invite panel (injected; token shown once, never logged) ---
    let invitePanelEl = null;
    function ensureInvitePanel() {
        if (invitePanelEl && invitePanelEl.isConnected) return invitePanelEl;
        if (!workspace) return null;
        invitePanelEl = document.createElement('div');
        invitePanelEl.className = 'team-invite-link-panel';
        invitePanelEl.setAttribute('role', 'status');
        invitePanelEl.style.cssText = 'margin:12px 0;padding:14px;border:1px solid rgba(127,127,127,0.4);border-radius:10px;';
        invitePanelEl.hidden = true;
        const anchor = memberTableBody?.closest('table');
        if (anchor?.parentNode) anchor.parentNode.insertBefore(invitePanelEl, anchor);
        else workspace.appendChild(invitePanelEl);
        return invitePanelEl;
    }
    function hideInvitePanel() {
        if (invitePanelEl) { invitePanelEl.hidden = true; invitePanelEl.innerHTML = ''; }
    }
    function showInviteLink(data, email) {
        const link = H.inviteLinkFromResponse(data, window.location.origin);
        const panel = ensureInvitePanel();
        if (!panel) return false;
        if (!link) {
            const warning = H.inviteWarningFromResponse(data);
            if (!warning) { hideInvitePanel(); return false; }
            panel.innerHTML = `<strong>${escapeHtml(t('team.inviteLinkUnavailable', 'Invite link unavailable'))}</strong>
                <p style="margin:6px 0 0;">${escapeHtml(warning)}</p>
                <p style="margin:6px 0 0;">${escapeHtml(t('team.inviteSavedPendingRoster', '{email} is saved as a pending member. No invite email was sent.', { email: email || '' }))}</p>`;
            panel.hidden = false;
            return true;
        }
        panel.innerHTML = `
            <strong>${escapeHtml(t('team.inviteLinkTitle', 'Invite link for {email}', { email: email || '' }))}</strong>
            <p style="margin:6px 0;">${escapeHtml(t('team.inviteNoEmail', 'No invite email was sent — share this link yourself. Link expires in 7 days, single use.'))}</p>
            <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
                <input type="text" readonly class="team-invite-link-input" value="${escapeHtml(link)}"
                    aria-label="${escapeHtml(t('team.inviteLinkLabel', 'Invite link'))}"
                    style="flex:1 1 260px;min-height:40px;padding:8px 10px;border-radius:8px;border:1px solid rgba(127,127,127,0.4);background:transparent;color:inherit;">
                <button type="button" class="btn btn-xs btn-outline team-invite-copy-btn" style="min-height:40px;padding:6px 14px;">${escapeHtml(t('team.copyInviteLink', 'Copy link'))}</button>
                <button type="button" class="btn btn-xs btn-outline team-invite-dismiss-btn" style="min-height:40px;padding:6px 14px;">${escapeHtml(t('team.dismiss', 'Dismiss'))}</button>
            </div>`;
        panel.hidden = false;
        const input = panel.querySelector('.team-invite-link-input');
        panel.querySelector('.team-invite-copy-btn')?.addEventListener('click', async () => {
            try {
                await navigator.clipboard.writeText(link);
                window.showToast?.(t('team.inviteLinkCopied', 'Invite link copied. Send it to your colleague yourself — no email was sent.'));
            } catch (_) {
                input?.focus(); input?.select();
                window.showToast?.(t('team.inviteLinkCopyManual', 'Copy the invite link from the field — no email was sent.'));
            }
        });
        panel.querySelector('.team-invite-dismiss-btn')?.addEventListener('click', hideInvitePanel);
        input?.focus(); input?.select();
        return true;
    }

    async function callInviteAction(action, payload) {
        const session = await getSession();
        if (!session || workspaceOwner !== session.user.id) {
            return { error: t('team.signInAgain', 'Sign in again to restore this member.'), status: 401 };
        }
        try {
            const res = await fetchWithTimeout(`/api/team/invite/${action}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.access_token}` },
                body: JSON.stringify(withWorkspaceBody(payload || {}))
            });
            const data = await res.json().catch(() => ({}));
            if (workspaceOwner !== session.user.id) return { error: 'The active account changed.', status: 409 };
            if (!res.ok || !data.ok) {
                return { error: H.inviteErrorMessage(res.status, data.code, data.error), status: res.status, data };
            }
            return { ok: true, data };
        } catch (_) {
            return { error: t('team.inviteActionNetwork', 'Network error — the invitation was not changed. Please retry.'), status: 503 };
        }
    }

    // --- Legacy unverified entries: explicit owner import only ---
    let legacyPanelEl = null;
    function renderLegacyPrompt() {
        const entries = workspaceOwner === 'guest' ? [] : (state.legacyUnverified || []);
        if (!entries.length) {
            if (legacyPanelEl) { legacyPanelEl.hidden = true; legacyPanelEl.innerHTML = ''; }
            return;
        }
        if (!legacyPanelEl || !legacyPanelEl.isConnected) {
            if (!workspace) return;
            legacyPanelEl = document.createElement('div');
            legacyPanelEl.className = 'team-legacy-import-panel';
            legacyPanelEl.style.cssText = 'margin:12px 0;padding:14px;border:1px solid rgba(234,179,8,0.55);border-radius:10px;';
            const anchor = memberTableBody?.closest('table');
            if (anchor?.parentNode) anchor.parentNode.insertBefore(legacyPanelEl, anchor);
            else workspace.appendChild(legacyPanelEl);
        }
        legacyPanelEl.innerHTML = `
            <strong>${escapeHtml(t('team.legacyTitle', 'Unverified legacy entries found'))}</strong>
            <p style="margin:6px 0;">${escapeHtml(t('team.legacyBody', 'These entries exist only in old account metadata. They do not count toward seats or permissions. Import only the people who are really on your team.'))}</p>
            ${entries.map((entry, i) => `
                <label style="display:flex;gap:8px;align-items:center;padding:4px 0;min-height:36px;">
                    <input type="checkbox" class="team-legacy-check" value="${escapeHtml(entry.email || '')}" ${i === 0 ? '' : ''}>
                    <span>${escapeHtml(entry.name ? `${entry.name} — ` : '')}${escapeHtml(entry.email || '')} (${escapeHtml(entry.role || 'Member')})</span>
                </label>`).join('')}
            <button type="button" class="btn btn-xs btn-outline team-legacy-import-btn" style="min-height:40px;padding:6px 14px;margin-top:8px;">${escapeHtml(t('team.legacyImportSelected', 'Import selected'))}</button>`;
        legacyPanelEl.hidden = false;
        legacyPanelEl.querySelector('.team-legacy-import-btn')?.addEventListener('click', async (e) => {
            const btn = e.currentTarget;
            const emails = [...legacyPanelEl.querySelectorAll('.team-legacy-check:checked')].map(c => c.value);
            if (!emails.length) {
                setAdminStatus(t('team.legacySelectOne', 'Select at least one legacy entry to import.'), 'error');
                return;
            }
            const session = await getSession();
            if (!session || workspaceOwner !== session.user.id) {
                setAdminStatus(t('team.signInAgain', 'Sign in again to restore this member.'), 'error');
                return;
            }
            btn.disabled = true;
            try {
                const res = await fetchWithTimeout('/api/team/members/import-legacy', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.access_token}` },
                    body: JSON.stringify({ emails })
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok || !data.ok) throw new Error(data.error || t('team.legacyImportFailed', 'Could not import the selected legacy entries.'));
                const imported = Array.isArray(data.imported) ? data.imported.length : 0;
                const skipped = Array.isArray(data.skipped) ? data.skipped.length : 0;
                setAdminStatus(t('team.legacyImported', 'Imported {imported} legacy entries{skipped}. They are pending members now — use Resend to create an invite link for each.', {
                    imported, skipped: skipped ? t('team.legacySkipped', ', skipped {count}', { count: skipped }) : ''
                }), 'success');
                await fetchTeamMembers();
                void fetchAuditLogs();
            } catch (err) {
                setAdminStatus(err.message || t('team.legacyImportFailed', 'Could not import the selected legacy entries.'), 'error');
            } finally {
                btn.disabled = false;
            }
        });
    }

    // --- Invite accept/decline panel (?invite_token=) ---
    // Token lives only in sessionStorage (survives sign-in in this tab),
    // is stripped from the URL immediately, and is never logged.
    let acceptPanelEl = null;
    function captureInviteTokenFromUrl() {
        const token = H.parseInviteTokenFromUrl(window.location.href);
        if (token) {
            try { sessionStorage.setItem(INVITE_TOKEN_SESSION_KEY, token); } catch (_) {}
            try {
                const url = new URL(window.location.href);
                url.searchParams.delete('invite_token');
                window.history.replaceState({}, '', url.pathname + url.search + url.hash);
            } catch (_) {}
        }
        try { return sessionStorage.getItem(INVITE_TOKEN_SESSION_KEY) || null; } catch (_) { return token; }
    }
    function clearStoredInviteToken() {
        try { sessionStorage.removeItem(INVITE_TOKEN_SESSION_KEY); } catch (_) {}
        try {
            const url = new URL(window.location.href);
            if (url.searchParams.has('invite_token')) {
                url.searchParams.delete('invite_token');
                window.history.replaceState({}, '', url.pathname + url.search + url.hash);
            }
        } catch (_) {}
    }
    async function renderAcceptPanel() {
        const token = captureInviteTokenFromUrl();
        if (!token || !workspace) {
            if (acceptPanelEl) { acceptPanelEl.hidden = true; acceptPanelEl.innerHTML = ''; }
            return;
        }
        if (!acceptPanelEl || !acceptPanelEl.isConnected) {
            acceptPanelEl = document.createElement('div');
            acceptPanelEl.className = 'team-invite-accept-panel';
            acceptPanelEl.setAttribute('role', 'region');
            acceptPanelEl.setAttribute('aria-label', t('team.inviteAcceptTitle', 'Team invitation'));
            acceptPanelEl.style.cssText = 'margin:12px 0;padding:14px;border:1px solid rgba(37,99,235,0.55);border-radius:10px;';
            workspace.insertBefore(acceptPanelEl, workspace.firstChild);
        }
        const session = await getSession();
        if (!session) {
            acceptPanelEl.innerHTML = `
                <strong>${escapeHtml(t('team.inviteAcceptTitle', 'Team invitation'))}</strong>
                <p style="margin:6px 0;">${escapeHtml(t('team.inviteSignInFirst', 'Sign in with the invited email address to accept or decline this invitation. Your invite link is kept in this tab while you sign in.'))}</p>
                <button type="button" class="btn btn-xs btn-outline team-invite-signin-btn" data-team-signin style="min-height:40px;padding:6px 14px;">${escapeHtml(t('team.signIn', 'Sign in'))}</button>`;
            acceptPanelEl.hidden = false;
            return;
        }
        acceptPanelEl.innerHTML = `
            <strong>${escapeHtml(t('team.inviteAcceptTitle', 'Team invitation'))}</strong>
            <p style="margin:6px 0;">${escapeHtml(t('team.inviteAcceptBody', 'You were invited to join a JEVEXA workspace. Accepting links this account ({email}) to that workspace with the invited role. Your own credits and billing stay separate.', { email: session.user.email || '' }))}</p>
            <div style="display:flex;flex-wrap:wrap;gap:8px;">
                <button type="button" class="btn btn-xs team-invite-accept-btn" style="min-height:40px;padding:6px 14px;">${escapeHtml(t('team.inviteAccept', 'Accept invitation'))}</button>
                <button type="button" class="btn btn-xs btn-outline team-invite-decline-btn" style="min-height:40px;padding:6px 14px;">${escapeHtml(t('team.inviteDecline', 'Decline'))}</button>
            </div>
            <p class="team-invite-accept-error" role="alert" style="margin:8px 0 0;" hidden></p>`;
        acceptPanelEl.hidden = false;
        const errorEl = acceptPanelEl.querySelector('.team-invite-accept-error');
        const respond = async (action, btn) => {
            const stored = captureInviteTokenFromUrl();
            if (!stored) return;
            acceptPanelEl.querySelectorAll('button').forEach(b => { b.disabled = true; });
            try {
                const res = await fetchWithTimeout(`/api/team/invite/${action}`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.access_token}` },
                    body: JSON.stringify({ token: stored })
                });
                const data = await res.json().catch(() => ({}));
                // Audit-failure 503 means the response WAS applied;
                // only the audit write is unconfirmed.
                const appliedDespiteAuditFailure = !res.ok
                    && data.code === 'audit_write_failed'
                    && (data.member?.id || data.declined === true);
                if ((!res.ok || !data.ok) && !appliedDespiteAuditFailure) {
                    const msg = H.inviteErrorMessage(res.status, data.code, data.error);
                    if (errorEl) { errorEl.textContent = msg; errorEl.hidden = false; }
                    // Terminal states: the link can never work again.
                    if ([404, 409, 410].includes(res.status)) clearStoredInviteToken();
                    return;
                }
                clearStoredInviteToken();
                acceptPanelEl.innerHTML = `<strong>${escapeHtml(action === 'accept'
                    ? t('team.inviteAccepted', 'Invitation accepted. Your account is now linked to this workspace.')
                    : t('team.inviteDeclined', 'Invitation declined.'))}</strong>`;
                setAdminStatus(action === 'accept'
                    ? t('team.inviteAccepted', 'Invitation accepted. Your account is now linked to this workspace.')
                    : t('team.inviteDeclined', 'Invitation declined.'), 'success');
                if (action === 'accept' && data.workspace_user_id
                    && data.workspace_user_id !== workspaceOwner) {
                    // Land in the workspace just joined; the switcher
                    // now lists it alongside the own workspace.
                    state.selectedWorkspaceId = data.workspace_user_id;
                    state.actorRole = data.actor_role || null;
                    persistSelectedWorkspaceId();
                    state.members = [];
                    state.auditLogs = [];
                    state.legacyUnverified = [];
                }
                await loadTeamData();
            } catch (_) {
                if (errorEl) {
                    errorEl.textContent = t('team.inviteActionNetwork', 'Network error — the invitation was not changed. Please retry.');
                    errorEl.hidden = false;
                }
            } finally {
                acceptPanelEl.querySelectorAll('button').forEach(b => { b.disabled = false; });
                void btn;
            }
        };
        acceptPanelEl.querySelector('.team-invite-accept-btn')?.addEventListener('click', (e) => void respond('accept', e.currentTarget));
        acceptPanelEl.querySelector('.team-invite-decline-btn')?.addEventListener('click', (e) => void respond('decline', e.currentTarget));
    }

    // --- Search / filter / sort / pagination toolbar (injected; no index.html edit needed) ---
    let toolbarEls = null;
    function ensureToolbar() {
        if (toolbarEls || !memberTableBody) return toolbarEls;
        const table = memberTableBody.closest('table');
        if (!table || !table.parentNode) return null;
        const bar = document.createElement('div');
        bar.className = 'team-roster-toolbar';
        bar.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:10px 0;';
        const fieldStyle = 'padding:7px 10px;font-size:13px;border-radius:8px;border:1px solid rgba(127,127,127,0.4);background:transparent;color:inherit;min-height:36px;';
        bar.innerHTML = `
            <input type="search" class="team-search-input" style="${fieldStyle};flex:1 1 180px;"
                placeholder="${escapeHtml(t('team.searchPlaceholder', 'Search name or email…'))}"
                aria-label="${escapeHtml(t('team.searchLabel', 'Search team members'))}">
            <select class="team-filter-role" style="${fieldStyle}" aria-label="${escapeHtml(t('team.filterRole', 'Filter by role'))}">
                <option value="All">${escapeHtml(t('team.allRoles', 'All roles'))}</option>
                <option>Owner</option><option>Admin</option><option>Member</option><option>Viewer</option>
            </select>
            <select class="team-filter-status" style="${fieldStyle}" aria-label="${escapeHtml(t('team.filterStatus', 'Filter by status'))}">
                <option value="All">${escapeHtml(t('team.allStatuses', 'All statuses'))}</option>
                <option>Active</option><option>Pending Invite</option><option>Suspended</option>
            </select>
            <select class="team-sort-select" style="${fieldStyle}" aria-label="${escapeHtml(t('team.sortLabel', 'Sort team members'))}">
                <option value="name">${escapeHtml(t('team.sortName', 'Sort: Name'))}</option>
                <option value="role">${escapeHtml(t('team.sortRole', 'Sort: Role'))}</option>
                <option value="status">${escapeHtml(t('team.sortStatus', 'Sort: Status'))}</option>
                <option value="email">${escapeHtml(t('team.sortEmail', 'Sort: Email'))}</option>
            </select>
            <span class="team-page-info" style="font-size:12.5px;opacity:.85;"></span>
            <button type="button" class="btn btn-xs btn-outline team-page-prev" style="min-height:36px;padding:6px 12px;">${escapeHtml(t('team.prev', 'Prev'))}</button>
            <button type="button" class="btn btn-xs btn-outline team-page-next" style="min-height:36px;padding:6px 12px;">${escapeHtml(t('team.next', 'Next'))}</button>`;
        table.parentNode.insertBefore(bar, table);
        toolbarEls = {
            bar,
            search: bar.querySelector('.team-search-input'),
            role: bar.querySelector('.team-filter-role'),
            status: bar.querySelector('.team-filter-status'),
            sort: bar.querySelector('.team-sort-select'),
            pageInfo: bar.querySelector('.team-page-info'),
            prev: bar.querySelector('.team-page-prev'),
            next: bar.querySelector('.team-page-next')
        };
        const onFilter = () => {
            state.filters.query = toolbarEls.search.value;
            state.filters.role = toolbarEls.role.value;
            state.filters.status = toolbarEls.status.value;
            state.filters.sort = toolbarEls.sort.value;
            state.filters.page = 1;
            renderMembers();
        };
        toolbarEls.search.addEventListener('input', onFilter);
        toolbarEls.role.addEventListener('change', onFilter);
        toolbarEls.status.addEventListener('change', onFilter);
        toolbarEls.sort.addEventListener('change', onFilter);
        toolbarEls.prev.addEventListener('click', () => { state.filters.page = Math.max(1, state.filters.page - 1); renderMembers(); });
        toolbarEls.next.addEventListener('click', () => { state.filters.page += 1; renderMembers(); });
        return toolbarEls;
    }

    function renderMembers() {
        syncDemoBanner();
        applyRoleVisibility();
        const seats = H.seatSummary(state.members, state.maxSeats);
        const planName = H.planDisplayName(state.userTier);
        if (seatCounterEl) {
            seatCounterEl.innerHTML = seats.known
                ? `<strong>${seats.used} / ${seats.total}</strong> ${escapeHtml(t('team.seatsUsed', 'Seats Used'))}` +
                  `<span class="team-seat-meter" role="img" aria-label="${seats.used} of ${seats.total} seats used" style="display:block;height:6px;border-radius:3px;background:rgba(127,127,127,0.25);margin-top:6px;overflow:hidden;"><span style="display:block;height:100%;width:${seats.percent}%;background:${seats.full ? '#dc2626' : '#2563eb'};"></span></span>`
                : `<strong>${seats.used} / —</strong> ${escapeHtml(t('team.seatsUsed', 'Seats Used'))} <span style="opacity:.8;">(${escapeHtml(t('team.loadingPlan', 'loading plan…'))})</span>`;
        }
        if (planBadgeEl) {
            planBadgeEl.textContent = planName
                ? `${planName.toUpperCase()} ${t('team.plan', 'PLAN')}`
                : t('team.loadingPlanBadge', 'LOADING PLAN…');
        }
        if (memberCountEl) {
            memberCountEl.textContent = `${state.members.length} ${state.members.length === 1 ? t('team.member', 'Member') : t('team.members', 'Members')}`;
        }
        if (roleSummaryEl) {
            const counts = { Owner: 0, Admin: 0, Member: 0, Viewer: 0 };
            state.members.forEach(m => { if (counts[m.role] !== undefined) counts[m.role] += 1; });
            const openText = seats.known
                ? `${seats.open} ${t('team.openSeats', 'open seats')}`
                : t('team.openSeatsUnknown', 'open seats unknown');
            roleSummaryEl.textContent = `${counts.Owner} Owner · ${counts.Admin} Admin · ${counts.Member} Member · ${counts.Viewer} Viewer · ${openText}${planName ? ` (${planName})` : ''}${state.isStale && workspaceOwner !== 'guest' ? ` · ${t('team.staleShort', 'may be out of date')}` : ''}`;
        }
        if (inviteBtn) {
            inviteBtn.title = seats.full
                ? t('team.seatLimitReached', 'Seat limit reached ({used}/{total})', { used: seats.used, total: seats.total })
                : t('team.addMember', 'Add a team member');
        }
        if (!memberTableBody) return;
        ensureToolbar();

        const filtered = H.sortMembers(H.filterMembers(state.members, state.filters), state.filters.sort);
        const page = H.paginate(filtered, state.filters.page, state.filters.pageSize);
        state.filters.page = page.page;
        if (toolbarEls) {
            toolbarEls.pageInfo.textContent = page.total === 0
                ? t('team.noResultsShort', 'No members')
                : t('team.pageInfo', 'Page {page} of {pages} · {total} shown', { page: page.page, pages: page.totalPages, total: page.total });
            toolbarEls.prev.disabled = page.page <= 1;
            toolbarEls.next.disabled = page.page >= page.totalPages;
            const hidePager = page.totalPages <= 1;
            toolbarEls.prev.style.display = hidePager ? 'none' : '';
            toolbarEls.next.style.display = hidePager ? 'none' : '';
        }

        memberTableBody.innerHTML = '';
        const emptyRow = (message) => {
            const tr = document.createElement('tr');
            tr.innerHTML = `<td colspan="5" class="team-empty-state" style="padding:22px 12px;text-align:center;opacity:.85;">${escapeHtml(message)}</td>`;
            memberTableBody.appendChild(tr);
        };
        if (state.isLoading && state.members.length === 0) {
            emptyRow(t('team.loading', 'Loading your team…'));
            return;
        }
        if (state.members.length === 0) {
            emptyRow(workspaceOwner === 'guest'
                ? t('team.emptyGuest', 'No sample members to show.')
                : t('team.empty', 'No team members yet. Add your first colleague to get started.'));
            return;
        }
        if (page.items.length === 0) {
            emptyRow(t('team.noResults', 'No members match your search or filters.'));
            return;
        }

        page.items.forEach(member => {
            const tr = document.createElement('tr');
            const isOwner = member.role === 'Owner';
            const statusText = member.status || 'Active';
            const isSuspended = statusText === 'Suspended';
            const isPending = statusText === 'Pending Invite';
            const statusClass = isSuspended ? 'suspended' : (isPending ? 'pending' : 'active');
            const statusBg = isSuspended ? 'rgba(239,68,68,0.16)' : (isPending ? 'rgba(234,179,8,0.18)' : 'rgba(34,197,94,0.16)');
            const statusBorder = isSuspended ? 'rgba(239,68,68,0.45)' : (isPending ? 'rgba(234,179,8,0.5)' : 'rgba(34,197,94,0.45)');
            const statusIcon = isSuspended ? 'ban' : (isPending ? 'clock' : 'check-circle');
            const nextStatus = H.nextStatusAction(statusText);
            // H1: Member/Viewer are read-only; an Admin manages only
            // Member/Viewer rows (Admin rows are Owner-managed).
            const canManageRow = !isOwner && actorCan('manage')
                && !(member.role === 'Admin' && !actorCan('manage_admin'));
            const canPromoteAdmin = actorCan('manage_admin');
            if (isSuspended) tr.style.opacity = '0.72';
            // H2: no hardcoded dark-theme text colours — theme CSS owns row text.
            tr.innerHTML = `
                <td>
                    <div class="team-member-cell" style="display:flex; align-items:center; gap:10px;">
                        <div class="team-avatar" aria-hidden="true" style="width:34px; height:34px; border-radius:50%; background:#2563eb; display:flex; align-items:center; justify-content:center; font-weight:700; color:#fff; font-size:13px;">${escapeHtml((member.name || 'U').charAt(0).toUpperCase())}</div>
                        <div>
                            <strong class="team-member-name" style="display:block; font-size:13px;">${escapeHtml(member.name || 'Team Member')}</strong>
                            <span class="team-email" style="font-size:11.5px; opacity:.78;">${escapeHtml(member.email || '')}</span>
                        </div>
                    </div>
                </td>
                <td>
                    ${isOwner ? '<span class="team-role-pill role-owner" style="padding:3px 8px; border-radius:6px; font-size:11.5px; font-weight:700; background:rgba(234,179,8,0.18); border:1px solid rgba(234,179,8,0.5);">Owner</span>' : (!canManageRow ? `
                        <span class="team-role-pill" style="padding:3px 8px; border-radius:6px; font-size:11.5px; font-weight:700; border:1px solid rgba(127,127,127,0.45);">${escapeHtml(roleLabel(member.role || 'Member'))}</span>
                    ` : `
                        <select class="team-role-select crm-select" data-member-id="${escapeHtml(member.id || '')}" data-email="${escapeHtml(member.email)}" aria-label="Change role for ${escapeHtml(member.email)}" ${isSuspended ? 'disabled title="' + escapeHtml(t('team.suspendedRoleLocked', 'Reactivate this member before changing their role')) + '"' : ''} style="padding:6px 8px; font-size:12px; min-height:36px;">
                            <option value="Admin"${member.role === 'Admin' ? ' selected' : ''}${canPromoteAdmin ? '' : ' disabled'}>Admin</option>
                            <option value="Member"${member.role === 'Member' ? ' selected' : ''}>Member</option>
                            <option value="Viewer"${member.role === 'Viewer' ? ' selected' : ''}>Viewer</option>
                        </select>
                    `)}
                </td>
                <td>
                    ${isOwner ? '<span class="team-status-pill status-active" style="padding:3px 8px; border-radius:6px; font-size:11.5px; font-weight:700; background:rgba(34,197,94,0.16); border:1px solid rgba(34,197,94,0.45);">Active</span>' : (nextStatus && canManageRow ? `
                        <button type="button" class="team-status-toggle status-${statusClass}" data-member-id="${escapeHtml(member.id || '')}" data-email="${escapeHtml(member.email)}" title="${escapeHtml(nextStatus === 'Suspended' ? t('team.suspendHint', 'Suspend this member') : t('team.reactivateHint', 'Reactivate this member'))}" aria-label="${escapeHtml(t('team.statusAction', '{status} — activate to set {next}', { status: statusText, next: nextStatus }))}" style="cursor:pointer; padding:6px 10px; min-height:36px; border-radius:6px; font-size:11.5px; font-weight:700; background:${statusBg}; color:inherit; border:1px solid ${statusBorder};">
                            <i class="fas fa-${statusIcon}" aria-hidden="true"></i> ${escapeHtml(statusText)}
                        </button>` : `
                        <span class="team-status-pill status-${statusClass}" ${isPending ? `title="${escapeHtml(t('team.pendingHint', 'Waiting for this colleague to accept. Copy-link invite — no email was sent.'))}"` : ''} style="display:inline-block; padding:6px 10px; border-radius:6px; font-size:11.5px; font-weight:700; background:${statusBg}; border:1px solid ${statusBorder};">
                            <i class="fas fa-${statusIcon}" aria-hidden="true"></i> ${escapeHtml(statusText)}
                        </span>`)}
                </td>
                <td><span class="team-last-active" style="font-size:12px;">${escapeHtml(H.lastActiveLabel(member))}</span></td>
                <td>
                    ${isOwner ? `<span class="team-action-locked">${escapeHtml(t('team.primaryOwner', 'Primary Owner'))}</span>` : (!canManageRow ? `
                        <span class="team-action-locked" aria-hidden="true">—</span>
                    ` : `
                        <span class="team-row-actions" style="display:flex;flex-wrap:wrap;gap:6px;">
                            ${isPending ? `
                            <button type="button" class="btn btn-xs btn-outline team-invite-resend-btn" data-member-id="${escapeHtml(member.id || '')}" data-email="${escapeHtml(member.email)}" aria-label="${escapeHtml(t('Resend invite', 'Resend invite'))} — ${escapeHtml(member.email || '')}" style="font-size:12px; padding:6px 12px; min-height:36px;">${escapeHtml(t('Resend invite', 'Resend invite'))}</button>
                            <button type="button" class="btn btn-xs btn-outline team-invite-revoke-btn" data-member-id="${escapeHtml(member.id || '')}" data-email="${escapeHtml(member.email)}" aria-label="${escapeHtml(t('Revoke invite', 'Revoke invite'))} — ${escapeHtml(member.email || '')}" style="font-size:12px; padding:6px 12px; min-height:36px;">${escapeHtml(t('Revoke invite', 'Revoke invite'))}</button>
                            ` : ''}
                            <button type="button" class="btn btn-xs btn-outline team-remove-btn" data-member-id="${escapeHtml(member.id || '')}" data-email="${escapeHtml(member.email)}" aria-label="${escapeHtml(t('team.removeLabel', 'Remove {email}', { email: member.email || '' }))}" style="font-size:12px; padding:6px 12px; min-height:36px;">${escapeHtml(t('team.remove', 'Remove'))}</button>
                        </span>
                    `)}
                </td>
            `;
            memberTableBody.appendChild(tr);
        });

        memberTableBody.querySelectorAll('.team-role-select').forEach(sel => {
            sel.addEventListener('change', async (e) => {
                const selectEl = e.currentTarget;
                const targetMember = findMemberByButton(selectEl);
                if (!targetMember) return;
                const newRole = selectEl.value;
                const prevRole = targetMember.role;
                if (newRole === prevRole) return;
                selectEl.disabled = true;
                const res = await syncTeamMemberMutation('PATCH', { id: targetMember.id, email: targetMember.email, role: newRole });
                selectEl.disabled = false;
                if (res.error && res.status && res.status >= 400) {
                    selectEl.value = prevRole;
                    setAdminStatus(res.error, 'error');
                    window.showToast?.(res.error);
                    return;
                }
                targetMember.role = newRole;
                addLocalAudit('Role Changed', `Assigned role ${newRole} to ${targetMember.email}`);
                saveCachedTeam();
                renderMembers();
                renderAuditLogs();
                const msg = t('team.roleUpdated', 'Updated role of {email} to {role}.', { email: targetMember.email, role: newRole });
                setAdminStatus(msg, 'success');
                window.showToast?.(msg);
            });
        });

        memberTableBody.querySelectorAll('.team-status-toggle').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                const btnEl = e.currentTarget;
                const targetMember = findMemberByButton(btnEl);
                if (!targetMember) return;
                const nextStatus = H.nextStatusAction(targetMember.status || 'Active');
                if (!nextStatus) return; // Pending never activates by click.
                if (nextStatus === 'Suspended' && !(await askConfirm({
                    title: t('team.confirmSuspendTitle', 'Suspend member?'),
                    message: t('team.confirmSuspend', 'Suspend {email}? They will lose access to this workspace until restored.', { email: targetMember.email }),
                    actionLabel: t('team.suspend', 'Suspend'),
                    cancelLabel: t('team.cancel', 'Cancel')
                }))) return;
                btnEl.disabled = true;
                const res = await syncTeamMemberMutation('PATCH', { id: targetMember.id, email: targetMember.email, status: nextStatus });
                btnEl.disabled = false;
                if (res.error && res.status && res.status >= 400) {
                    setAdminStatus(res.error, 'error');
                    window.showToast?.(res.error);
                    return;
                }
                targetMember.status = nextStatus;
                addLocalAudit('Status Changed', `Set ${targetMember.email} status to ${nextStatus}`);
                saveCachedTeam();
                renderMembers();
                renderAuditLogs();
                const msg = t('team.statusUpdated', 'Member {email} is now {status}.', { email: targetMember.email, status: nextStatus });
                setAdminStatus(msg, 'success');
                window.showToast?.(msg);
            });
        });

        memberTableBody.querySelectorAll('.team-remove-btn').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                const btnEl = e.currentTarget;
                const targetMember = findMemberByButton(btnEl);
                if (!targetMember) return;
                const snapshot = { ...targetMember };
                if (!(await askConfirm({
                    title: t('team.confirmRemoveTitle', 'Remove member?'),
                    message: t('team.confirmRemove', 'Remove {email} from this team? This revokes their access and frees one seat.', { email: snapshot.email }),
                    actionLabel: t('team.remove', 'Remove'),
                    cancelLabel: t('team.cancel', 'Cancel')
                }))) return;
                const query = targetMember.id
                    ? `?id=${encodeURIComponent(targetMember.id)}&email=${encodeURIComponent(snapshot.email)}`
                    : `?email=${encodeURIComponent(snapshot.email)}`;
                btnEl.disabled = true;
                const res = await syncTeamMemberMutation('DELETE', null, query);
                btnEl.disabled = false;
                if (res.error && res.status && res.status >= 400) {
                    setAdminStatus(res.error, 'error');
                    window.showToast?.(res.error);
                    return;
                }
                state.members = state.members.filter(m =>
                    snapshot.id ? String(m.id) !== String(snapshot.id) : m.email.toLowerCase() !== snapshot.email.toLowerCase()
                );
                addLocalAudit('Member Removed', `Removed team member ${snapshot.email}`);
                saveCachedTeam();
                renderMembers();
                renderAuditLogs();
                const seatsNow = H.seatSummary(state.members, state.maxSeats);
                setAdminStatus(t('team.removed', 'Removed member {email}. Seats used: {used} / {total}.', {
                    email: snapshot.email, used: seatsNow.used, total: seatsNow.known ? seatsNow.total : '—'
                }), 'info');
                window.showToast?.(t('team.removedShort', 'Removed member {email}.', { email: snapshot.email }));
                offerUndoRemove(snapshot);
            });
        });

        memberTableBody.querySelectorAll('.team-invite-resend-btn, .team-invite-revoke-btn').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                const btnEl = e.currentTarget;
                const targetMember = findMemberByButton(btnEl);
                if (!targetMember?.email) return;
                const isResend = btnEl.classList.contains('team-invite-resend-btn');
                if (!isResend && !(await askConfirm({
                    title: t('team.confirmRevokeInviteTitle', 'Revoke invite link?'),
                    message: t('team.confirmRevokeInvite', 'Revoke the pending invite link for {email}? The old link will stop working. They stay as a pending member until removed.', { email: targetMember.email }),
                    actionLabel: t('team.revokeInvite', 'Revoke invite'),
                    cancelLabel: t('team.cancel', 'Cancel')
                }))) return;
                btnEl.disabled = true;
                const res = await callInviteAction(isResend ? 'resend' : 'revoke', { email: targetMember.email });
                btnEl.disabled = false;
                if (res.error) {
                    // M1: an audit-failure response still carries the
                    // one-time copy-link; show it instead of losing it.
                    if (isResend && res.data && H.inviteLinkFromResponse(res.data, window.location.origin)) {
                        showInviteLink(res.data, targetMember.email);
                    }
                    setAdminStatus(res.error, 'error');
                    window.showToast?.(res.error);
                    return;
                }
                if (!isResend && res.data?.revoked === false) {
                    // Honest no-op: there was no live link to revoke.
                    hideInvitePanel();
                    const msg = res.data.message
                        || t('team.inviteNoneToRevoke', 'No active invite link exists for {email}, so nothing was revoked.', { email: targetMember.email });
                    setAdminStatus(msg, 'info');
                    window.showToast?.(msg);
                    return;
                }
                addLocalAudit(isResend ? 'Invite Resent' : 'Invite Revoked',
                    `${isResend ? 'Created a new copy-link invite' : 'Revoked pending invite'} for ${targetMember.email} (no email sent)`);
                renderAuditLogs();
                if (isResend) {
                    showInviteLink(res.data, targetMember.email);
                    setAdminStatus(t('team.inviteResent', 'New invite link created for {email}. Copy and send it yourself — no email was sent.', { email: targetMember.email }), 'success');
                } else {
                    hideInvitePanel();
                    setAdminStatus(t('team.inviteRevoked', 'Invite link for {email} revoked. They stay as a pending member until removed.', { email: targetMember.email }), 'info');
                }
                void fetchAuditLogs();
            });
        });
    }

    // Undo re-adds through the real server invite endpoint (honestly as a new
    // Pending entry), or restores locally in guest/sample mode.
    function offerUndoRemove(snapshot) {
        if (!statusEl || !snapshot?.email) return;
        const undoBtn = document.createElement('button');
        undoBtn.type = 'button';
        undoBtn.className = 'btn btn-xs btn-outline team-undo-remove';
        undoBtn.style.cssText = 'margin-left:10px;min-height:32px;padding:4px 12px;';
        undoBtn.textContent = t('team.undo', 'Undo');
        undoBtn.addEventListener('click', async () => {
            undoBtn.disabled = true;
            const session = await getSession();
            if (!session && workspaceOwner === 'guest') {
                state.members.push({ ...snapshot, status: snapshot.status || 'Pending Invite' });
                addLocalAudit('Member Restored', `Restored team member ${snapshot.email} (local)`);
                renderMembers(); renderAuditLogs();
                setAdminStatus(t('team.restoredLocal', 'Restored {email} on this device.', { email: snapshot.email }), 'success');
                return;
            }
            if (!session) { setAdminStatus(t('team.signInAgain', 'Sign in again to restore this member.'), 'error'); return; }
            try {
                const res = await fetchWithTimeout('/api/team/invite', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.access_token}` },
                    body: JSON.stringify(withWorkspaceBody({ email: snapshot.email, role: ['Admin', 'Member', 'Viewer'].includes(snapshot.role) ? snapshot.role : 'Member' }))
                });
                const data = await res.json().catch(() => ({}));
                // Audit-failure 503 still saved the member + link (M1).
                if ((!res.ok && !data.member?.id) || !data.member?.id) throw new Error(data.error || 'Could not restore this member.');
                if (workspaceOwner !== session.user.id) return;
                state.members.push(data.member);
                addLocalAudit('Member Restored', `Re-added ${snapshot.email} as a pending member`);
                saveCachedTeam();
                renderMembers(); renderAuditLogs();
                setAdminStatus(t('team.restoredPending', 'Restored {email} as a pending member.', { email: snapshot.email }), 'success');
                showInviteLink(data, snapshot.email);
            } catch (err) {
                setAdminStatus(err.message || t('team.restoreFailed', 'Could not restore this member.'), 'error');
            }
        });
        statusEl.appendChild(undoBtn);
        setTimeout(() => undoBtn.remove(), 15000);
    }

    function renderAuditLogs() {
        if (!auditTableBody) return;
        auditTableBody.innerHTML = '';
        if (!state.auditLogs.length) {
            const tr = document.createElement('tr');
            tr.innerHTML = `<td colspan="5" class="team-empty-state" style="padding:22px 12px;text-align:center;opacity:.85;">${escapeHtml(t('team.auditEmpty', 'No audit events yet. Team changes will appear here.'))}</td>`;
            auditTableBody.appendChild(tr);
            return;
        }
        const visible = state.auditLogs.slice(0, AUDIT_RENDER_CAP);
        visible.forEach(log => {
            const tr = document.createElement('tr');
            const when = log.timestamp && !Number.isNaN(Date.parse(log.timestamp))
                ? regionalDateTime(log.timestamp, { dateStyle: 'medium', timeStyle: 'short' })
                : '—';
            const statusText = String(log.status || '');
            const badgeBg = statusText.startsWith('Local') || statusText === 'Sample'
                ? 'rgba(234,179,8,0.18)' : (statusText === 'Failed' ? 'rgba(239,68,68,0.16)' : 'rgba(34,197,94,0.16)');
            const badgeBorder = statusText.startsWith('Local') || statusText === 'Sample'
                ? 'rgba(234,179,8,0.5)' : (statusText === 'Failed' ? 'rgba(239,68,68,0.45)' : 'rgba(34,197,94,0.45)');
            tr.innerHTML = `
                <td><span class="audit-time" style="font-size:12px;">${escapeHtml(when)}</span></td>
                <td><strong class="audit-action" style="font-size:12.5px;">${escapeHtml(log.action)}</strong></td>
                <td><span class="audit-actor" style="font-size:12px;">${escapeHtml(log.actor)}</span></td>
                <td><span class="audit-details" style="font-size:12px; opacity:.88;">${escapeHtml(log.details)}</span></td>
                <td><span class="audit-status-badge" style="padding:2px 6px; border-radius:4px; font-size:11px; background:${badgeBg}; border:1px solid ${badgeBorder};">${escapeHtml(statusText)}</span></td>
            `;
            auditTableBody.appendChild(tr);
        });
        if (state.auditLogs.length > AUDIT_RENDER_CAP) {
            const tr = document.createElement('tr');
            tr.innerHTML = `<td colspan="5" style="padding:10px 12px;text-align:center;opacity:.85;font-size:12.5px;">${escapeHtml(t('team.auditCapped', 'Showing the latest {cap} of {total} events. Export CSV for the loaded history.', { cap: AUDIT_RENDER_CAP, total: state.auditLogs.length }))}</td>`;
            auditTableBody.appendChild(tr);
        }
        if (state.auditPagination?.has_more && workspaceOwner !== 'guest') {
            const tr = document.createElement('tr');
            tr.innerHTML = `<td colspan="5" style="padding:10px 12px;text-align:center;">
                <button type="button" class="btn btn-xs btn-outline team-audit-load-more" style="min-height:40px;padding:6px 14px;" ${state.auditLoadingMore ? 'disabled' : ''}>${escapeHtml(t('team.auditLoadMore', 'Load more audit events'))}</button>
            </td>`;
            auditTableBody.appendChild(tr);
            tr.querySelector('.team-audit-load-more')?.addEventListener('click', async (e) => {
                e.currentTarget.disabled = true;
                await fetchAuditLogs(true);
            });
        }
    }

    function openInviteModal() {
        setInviteError('');
        applyRoleVisibility();
        if (workspaceOwner !== 'guest' && !actorCan('invite')) {
            const msg = t('team.inviteForbidden', 'Your workspace role cannot invite members.');
            setAdminStatus(msg, 'error');
            window.showToast?.(msg);
            return;
        }
        const seats = H.seatSummary(state.members, state.maxSeats);
        if (workspaceOwner !== 'guest' && !seats.known) {
            const msg = t('team.planLoadingWait', 'Your plan and seats are still loading — please wait a moment and try again.');
            setAdminStatus(msg, 'info');
            window.showToast?.(msg);
            void fetchTeamMembers();
            return;
        }
        if (seats.full) {
            const planName = H.planDisplayName(state.userTier) || 'Free';
            const msg = t('team.seatLimitPlan', 'Seat limit reached ({used}/{total}) for {plan} plan. Remove a member or upgrade your plan to add more.', { used: seats.used, total: seats.total, plan: planName });
            setAdminStatus(msg, 'error');
            window.showToast?.(msg);
            const next = H.nextPlanName(state.userTier);
            if (next && typeof window.JEVEXA_SHOW_UPGRADE_MODAL === 'function') {
                window.JEVEXA_SHOW_UPGRADE_MODAL(next, 'Additional workspace seats');
            }
            return;
        }
        if (inviteModal) {
            inviteModal.hidden = false;
            inviteModal.removeAttribute('hidden');
            inviteModal.classList.add('open');
            if (inviteEmailInput) {
                inviteEmailInput.value = '';
                inviteEmailInput.maxLength = 254;
                inviteEmailInput.setAttribute('autocomplete', 'email');
                inviteEmailInput.focus();
            }
        }
    }

    function closeInviteModal() {
        setInviteError('');
        if (inviteModal) {
            inviteModal.hidden = true;
            inviteModal.setAttribute('hidden', '');
            inviteModal.classList.remove('open');
            inviteBtn?.focus?.();
        }
        if (inviteForm) inviteForm.reset();
    }

    let inviteInFlight = false;
    async function handleInviteSubmit(e) {
        if (e) e.preventDefault();
        if (inviteInFlight) return;
        setInviteError('');
        const rawEmail = inviteEmailInput ? inviteEmailInput.value : '';
        const check = H.validateTeamEmail(rawEmail);
        const email = check.email;
        const rawRole = inviteRoleSelect ? inviteRoleSelect.value : 'Member';
        const role = ['Admin', 'Member', 'Viewer'].includes(rawRole) ? rawRole : 'Member';
        const submitBtn = document.getElementById('teamInviteSubmitBtn');

        if (!email) {
            setInviteError(t('team.emailRequired', 'Please enter a colleague email address.'));
            inviteEmailInput?.focus();
            return;
        }
        if (!check.ok) {
            setInviteError(check.error === 'too_long'
                ? t('team.emailTooLong', 'That email address is too long (maximum 254 characters).')
                : t('team.emailInvalid', 'Please enter a valid work email address (e.g. alex@company.com).'));
            inviteEmailInput?.focus();
            return;
        }
        if (state.members.some(m => (m.email || '').toLowerCase() === email)) {
            const dupMsg = t('team.emailDuplicate', 'Member with email {email} is already in the workspace.', { email });
            setInviteError(dupMsg);
            window.showToast?.(dupMsg);
            inviteEmailInput?.focus();
            return;
        }
        const seats = H.seatSummary(state.members, state.maxSeats);
        if (seats.full) {
            const capMsg = t('team.seatLimitPlanShort', 'Seat limit reached ({used}/{total}) for {plan} plan.', { used: seats.used, total: seats.total, plan: H.planDisplayName(state.userTier) || 'Free' });
            setInviteError(capMsg);
            window.showToast?.(capMsg);
            return;
        }
        if (workspaceOwner !== 'guest'
            && (window.JEVEXA_CONNECTIVITY?.isOnline() === false || (typeof navigator !== 'undefined' && !navigator.onLine))) {
            setAdminStatus(t('team.offline', 'You are currently offline. Please reconnect to sync team members.'), 'error');
            window.showToast?.(t('team.offlineShort', 'You are currently offline. Reconnect to manage your team.'));
            return;
        }

        inviteInFlight = true;
        if (submitBtn) submitBtn.disabled = true;
        const owner = workspaceOwner;
        try {
            const session = await getSession();
            if (owner !== workspaceOwner || (session && owner !== session.user.id)) return;
            if (!session && workspaceOwner !== 'guest') {
                setInviteError(t('team.signInAgainSave', 'Sign in again to save this member.'));
                return;
            }
            if (!session) {
                // Guest/sample mode: local only, honestly labelled, nothing sent.
                const newMember = {
                    id: 'mem_' + Date.now(),
                    name: email.split('@')[0].replace(/[._-]/g, ' ').replace(/\b\w/g, l => l.toUpperCase()),
                    email, role, status: 'Pending Invite', local_only: true, source: 'local'
                };
                state.members.push(newMember);
                addLocalAudit('Member Added (Local)', `Saved pending member locally for ${email} as ${role} (not sent)`);
                renderMembers();
                renderAuditLogs();
                closeInviteModal();
                setAdminStatus(t('team.savedLocal', 'Pending member saved on this device for {email}. No invite email was sent.', { email }), 'info');
                window.showToast?.(t('team.savedLocalShort', 'Saved locally for {email} — not sent yet.', { email }));
                return;
            }
            try {
                const res = await fetchWithTimeout('/api/team/invite', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.access_token}` },
                    body: JSON.stringify(withWorkspaceBody({ email, role }))
                });
                const data = await res.json().catch(() => ({}));
                // M1: audit-failure 503 after the member + copy-link
                // were created still returns both; treat it as saved
                // (with the audit warning) so the link is not lost.
                const savedDespiteAuditFailure = !res.ok
                    && data.code === 'audit_write_failed' && data.member?.id;
                if (!res.ok && !savedDespiteAuditFailure) {
                    if (res.status === 402 || res.status === 403) {
                        const next = H.nextPlanName(state.userTier);
                        if (next) window.JEVEXA_SHOW_UPGRADE_MODAL?.(next, 'Team seat expansion');
                    }
                    const err = new Error(data.error || 'Could not save pending member.');
                    err.status = res.status;
                    throw err;
                }
                if (!data.member?.id) throw new Error('Could not confirm the saved member. Refresh your team list.');
                if (workspaceOwner !== session.user.id) return;
                state.members.push(data.member);
                addLocalAudit('Member Added', `Recorded pending membership for ${email} as ${role}`);
                saveCachedTeam();
                renderMembers();
                renderAuditLogs();
                closeInviteModal();
                const inviteUsage = window.JEVEXA_EXTRACT_CREDIT_USAGE?.(data);
                window.JEVEXA_RENDER_USED_CREDITS_FOOTER?.(
                    document.querySelector('#teamAdminWorkspace .team-roster-card'),
                    inviteUsage?.used ?? 0,
                    { id: 'teamCreditReceipt', allowZero: true, tier: state.userTier, remaining: inviteUsage?.remaining, note: 'Included in plan' }
                );
                const seatsNow = H.seatSummary(state.members, state.maxSeats);
                setAdminStatus(savedDespiteAuditFailure
                    ? (data.error || t('team.auditWriteFailedSaved', 'Pending member saved for {email}, but the audit log write could not be confirmed. Copy the invite link below before refreshing.', { email }))
                    : t('team.savedPending', 'Pending member saved for {email} as {role} ({used}/{total} seats used). No invite email was sent.', {
                        email, role, used: seatsNow.used, total: seatsNow.known ? seatsNow.total : '—'
                    }), savedDespiteAuditFailure ? 'error' : 'success');
                showInviteLink(data, email);
                window.showToast?.(t('team.savedPendingShort', 'Pending member saved for {email} as {role}.', { email, role }));
            } catch (err) {
                setInviteError(err.message || t('team.saveFailed', 'Could not confirm this change. Refresh the team list before trying again.'));
                window.showToast?.(err.message || t('team.saveFailed', 'Could not confirm this change. Refresh the team list before trying again.'));
            }
        } finally {
            inviteInFlight = false;
            if (submitBtn) submitBtn.disabled = false;
        }
    }

    function escapeHtml(str) {
        if (!str) return '';
        return String(str).replace(/[&<>"']/g, s => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[s]);
    }

    let initialized = false;
    function init() {
        if (initialized) return;
        initialized = true;
        bindSafe(backBtn, 'click', () => window.JEVEXA_STUDIO?.closeWorkspaces?.());
        bindSafe(closeBtn, 'click', () => window.JEVEXA_STUDIO?.closeWorkspaces?.());
        bindSafe(inviteBtn, 'click', openInviteModal);
        bindSafe(workspaceSelectEl, 'change', () => { void switchWorkspace(workspaceSelectEl.value); });
        bindSafe(inviteModalClose, 'click', closeInviteModal);
        bindSafe(inviteModalCancel, 'click', closeInviteModal);
        bindSafe(inviteForm, 'submit', handleInviteSubmit);
        if (inviteModal) {
            bindSafe(inviteModal, 'click', (e) => { if (e.target === inviteModal) closeInviteModal(); });
            document.addEventListener('keydown', (e) => {
                if (e.key === 'Escape' && !inviteModal.hidden) {
                    e.stopPropagation();
                    closeInviteModal();
                }
            });
        }
        bindSafe(refreshAuditBtn, 'click', async () => {
            const icon = refreshAuditBtn.querySelector('i');
            if (icon) icon.classList.add('fa-spin');
            const { roster, audit } = await loadTeamData();
            setTimeout(() => {
                if (icon) icon.classList.remove('fa-spin');
                const nowTime = regionalTime(new Date(), { hour: '2-digit', minute: '2-digit', second: '2-digit' });
                window.showToast?.(roster && (audit || !actorCan('audit'))
                    ? t('team.refreshed', 'Team refreshed at {time}.', { time: nowTime })
                    : t('team.refreshFailed', 'Could not refresh the team. Check your connection and sign-in.'));
            }, 300);
        });
        bindSafe(exportAuditCsvBtn, 'click', () => {
            const timestamp = new Date().toISOString().split('T')[0];
            const result = H.buildTeamCsv(state.members, state.auditLogs);
            downloadFile(`Jevexa_Team_and_Audit_${timestamp}.csv`, '\uFEFF' + result.csv, 'text/csv;charset=utf-8;');
            const notes = [];
            if (result.excludedSample) notes.push(t('team.exportSampleExcluded', '{count} sample rows excluded', { count: result.excludedSample }));
            if (result.localMarked) notes.push(t('team.exportLocalMarked', '{count} local rows marked unconfirmed', { count: result.localMarked }));
            window.showToast?.(t('team.exported', 'Exported {members} members and {logs} audit events to CSV{notes}.', {
                members: result.exportedMembers, logs: result.exportedLogs,
                notes: notes.length ? ` (${notes.join('; ')})` : ''
            }));
        });
        renderMembers();
        renderAuditLogs();
        void renderAcceptPanel();
        if (workspaceOwner !== 'guest') { void loadTeamData(); }
    }

    function resetToGuestState() {
        dismissConfirmModal();
        clearAllTeamCaches();
        workspaceOwner = 'guest';
        state.members = [...DEFAULT_MEMBERS];
        state.auditLogs = [...DEFAULT_AUDIT_LOGS];
        state.maxSeats = 3;
        state.userTier = 'free';
        state.isLoading = false;
        state.isStale = false;
        state.serverConfirmed = false;
        state.legacyUnverified = [];
        state.actorRole = null;
        state.workspaces = [];
        state.selectedWorkspaceId = null;
        state.auditPagination = null;
        hideInvitePanel();
        renderLegacyPrompt();
        void renderAcceptPanel();
        state.filters = { query: '', role: 'All', status: 'All', sort: 'name', page: 1, pageSize: 25 };
        if (toolbarEls) {
            toolbarEls.search.value = '';
            toolbarEls.role.value = 'All';
            toolbarEls.status.value = 'All';
            toolbarEls.sort.value = 'name';
        }
        window.JEVEXA_CLEAR_USED_CREDITS_FOOTER?.(
            document.querySelector('#teamAdminWorkspace .team-roster-card'),
            'teamCreditReceipt'
        );
        closeInviteModal();
        renderMembers();
        renderAuditLogs();
    }

    window.JEVEXA_TEAM = {
        init,
        fetchTeamMembers,
        fetchAuditLogs,
        fetchWorkspaces,
        loadTeamData,
        switchWorkspace,
        openInvite: openInviteModal,
        closeInvite: closeInviteModal,
        renderMembers,
        renderAuditLogs,
        renderAcceptPanel,
        syncDemoBanner,
        dismissConfirmModal,
        resetOnLogout: resetToGuestState
    };
    window.JEVEXA_TEAM_HELPERS = H;

    window.addEventListener('jevexa:auth-changed', event => {
        const next = event.detail?.user?.id || 'guest';
        if (next === workspaceOwner) return;
        dismissConfirmModal();
        // Account switch: previous identity's cached team list must not
        // persist; only the incoming account's workspace selection is kept.
        clearAllTeamCaches(next === 'guest' ? null : next);
        if (next === 'guest') { resetToGuestState(); return; }
        workspaceOwner = next;
        state.members = [];
        state.auditLogs = [];
        state.maxSeats = null;
        state.userTier = null;
        state.isLoading = true;
        state.isStale = false;
        state.serverConfirmed = false;
        state.legacyUnverified = [];
        state.actorRole = null;
        state.workspaces = [];
        state.selectedWorkspaceId = readSelectedWorkspaceId(next);
        state.auditPagination = null;
        state.filters.page = 1;
        hideInvitePanel();
        renderLegacyPrompt();
        renderMembers();
        renderAuditLogs();
        void renderAcceptPanel();
        void loadTeamData();
    });

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
