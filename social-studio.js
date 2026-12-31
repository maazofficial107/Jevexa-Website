/**
 * JEVEXA Social Studio (Phase B) — Studio UI.
 *
 * Honesty rules baked into this module:
 * - Everything is saved in localStorage on this device only, under a
 *   user-scoped key, and labelled "Saved on this device". There is no
 *   cloud sync and the UI never implies one.
 * - No social account is connected. Provider cards show BLOCKED with the
 *   exact external requirement; publishing jobs stay local in
 *   "queued — waiting for connected account" and are never shown as sent.
 * - Analytics/recommendations come only from numbers the user entered.
 * - No placeholder data is presented as real.
 *
 * Pure logic lives in ./social-studio-core.mjs (built in parallel). Every
 * core call goes through a defensive adapter: if a signature/return shape
 * differs, the adapter normalises it or falls back to a local equivalent so
 * the studio keeps working. Coordinator reconciles any API mismatch.
 *
 * XSS: user text is only ever assigned via textContent / value. SVG
 * previews are rendered as blob-URL <img> elements, never parsed into the
 * page DOM.
 */
import {
    PLATFORMS, generateVariants, buildCarouselScript, buildVideoScript,
    buildStrategyPlan, normalizeBrandKit, contrastRatio, renderDesignSvg,
    ASPECT_PRESETS, createCampaign, transitionApproval, validateMediaAsset,
    compareCompetitors, aggregateAnalytics, buildRecommendations,
    replySuggestions, createPublishJob, transitionPublishJob, PROVIDERS,
    buildAuthorizeUrl, reportToCsv, serializeStudioState, parseStudioState
} from './social-studio-core.mjs';

export const SOCIAL_STUDIO_TABS = [
    ['dashboard', 'Dashboard'],
    ['strategist', 'Strategist'],
    ['content', 'Content Studio'],
    ['brand', 'Brand Kit'],
    ['design', 'Design Studio'],
    ['carousel', 'Carousel'],
    ['video', 'Video Studio'],
    ['calendar', 'Calendar+'],
    ['campaigns', 'Campaigns'],
    ['approvals', 'Approvals'],
    ['media', 'Media Library'],
    ['analytics', 'Analytics'],
    ['competitor', 'Competitor'],
    ['inbox', 'Inbox'],
    ['recommendations', 'Recommendations'],
    ['accounts', 'Accounts'],
    ['queue', 'Publishing Queue'],
    ['reports', 'Reports']
];

const STORAGE_PREFIX = 'jevexaSocialStudio';
const QUEUED_LABEL = 'queued — waiting for connected account';

const FALLBACK_PLATFORMS = [
    { id: 'linkedin', label: 'LinkedIn', limit: 3000 },
    { id: 'x', label: 'X / Twitter', limit: 280 },
    { id: 'instagram', label: 'Instagram', limit: 2200 },
    { id: 'facebook', label: 'Facebook', limit: 5000 },
    { id: 'threads', label: 'Threads', limit: 500 },
    { id: 'tiktok', label: 'TikTok', limit: 2200 },
    { id: 'youtube', label: 'YouTube', limit: 5000 },
    { id: 'pinterest', label: 'Pinterest', limit: 500 }
];

const FALLBACK_ASPECTS = [
    { id: 'square', label: 'Square 1:1 (1080×1080)', width: 1080, height: 1080 },
    { id: 'portrait', label: 'Portrait 4:5 (1080×1350)', width: 1080, height: 1350 },
    { id: 'story', label: 'Story / Reel 9:16 (1080×1920)', width: 1080, height: 1920 },
    { id: 'landscape', label: 'Landscape 16:9 (1920×1080)', width: 1920, height: 1080 },
    { id: 'link', label: 'Link post 1.91:1 (1200×628)', width: 1200, height: 628 }
];

/* Provider connection truth: nothing is connected. Each card names the
   exact external gate that must clear before a Connect button can work. */
const FALLBACK_PROVIDERS = [
    { id: 'meta', label: 'Meta (Facebook + Instagram)', requirement: 'Meta App Review + Business Verification, then Page/Instagram permissions approval. No app is approved yet.' },
    { id: 'x', label: 'X / Twitter', requirement: 'Paid X API tier (spend approval needed) + app approval for posting access. No paid tier is active.' },
    { id: 'linkedin', label: 'LinkedIn', requirement: 'LinkedIn Marketing Developer Platform approval for posting permissions. Not applied for / not approved.' },
    { id: 'tiktok', label: 'TikTok', requirement: 'TikTok Content Posting API app audit; unaudited apps can only post privately. Audit not passed.' },
    { id: 'youtube', label: 'YouTube (Google)', requirement: 'Google OAuth app verification + YouTube API quota approval for uploads. Not verified.' },
    { id: 'pinterest', label: 'Pinterest', requirement: 'Pinterest app review for write access to Pins/boards. Not approved.' },
    { id: 'threads', label: 'Threads (Meta)', requirement: 'Meta App Review for Threads API publishing permissions + Business Verification. Not approved.' }
];

let mountedRoot = null;
let workspaceOwner = 'guest';
let state = null;
let activeTab = 'dashboard';
let lastVariants = [];
let blobUrls = [];
let authListenerBound = false;

const t = (source, params) => (typeof window !== 'undefined'
    && typeof window.JEVEXA_I18N?.t === 'function'
    ? window.JEVEXA_I18N.t(source, params) : source);

const scopedKey = () => `${STORAGE_PREFIX}:${workspaceOwner}`;
const uid = () => (typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);
const nowIso = () => new Date().toISOString();
const charCount = text => [...String(text || '')].length;
const asText = value => (value === null || value === undefined ? '' : String(value));

/* ------------------------------------------------------------------ DOM */
function h(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined && text !== null) el.textContent = asText(text);
    return el;
}
function add(parent, ...children) {
    children.flat().forEach(child => {
        if (child === null || child === undefined || child === false) return;
        parent.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
    });
    return parent;
}
function btn(label, onClick, className = 'ss-btn', ariaLabel) {
    const el = h('button', className, label);
    el.type = 'button';
    if (ariaLabel) el.setAttribute('aria-label', ariaLabel);
    if (onClick) el.addEventListener('click', onClick);
    return el;
}
function field(labelText, control, hint) {
    const wrap = h('label', 'ss-field');
    add(wrap, h('span', 'ss-field-label', labelText), control);
    if (hint) add(wrap, h('span', 'ss-hint', hint));
    return wrap;
}
function textInput(value, attrs = {}) {
    const el = h('input', 'ss-input');
    el.type = attrs.type || 'text';
    el.value = asText(value);
    Object.entries(attrs).forEach(([k, v]) => { if (k !== 'type') el.setAttribute(k, v); });
    return el;
}
function textArea(value, rows = 4, attrs = {}) {
    const el = h('textarea', 'ss-input ss-textarea');
    el.rows = rows;
    el.value = asText(value);
    Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v));
    return el;
}
function selectInput(options, value, attrs = {}) {
    const el = h('select', 'ss-input ss-select');
    options.forEach(([optValue, optLabel]) => {
        const opt = h('option', '', optLabel);
        opt.value = optValue;
        el.appendChild(opt);
    });
    el.value = asText(value);
    if (el.selectedIndex < 0 && options.length) el.selectedIndex = 0;
    Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v));
    return el;
}
function emptyState(message) {
    return h('p', 'ss-empty', message);
}
function chip(text, tone = '') {
    return h('span', `ss-chip${tone ? ` ss-chip-${tone}` : ''}`, text);
}
function card(title, ...children) {
    const el = h('section', 'ss-card');
    if (title) add(el, h('h4', 'ss-card-title', title));
    add(el, ...children);
    return el;
}
/* Safe recursive renderer for core-module results of unknown shape. */
function renderValue(value, depth = 0) {
    if (value === null || value === undefined || value === '') return h('span', 'ss-muted', '—');
    if (typeof value !== 'object') return h('span', '', asText(value));
    if (depth > 4) return h('span', '', JSON.stringify(value));
    if (Array.isArray(value)) {
        if (!value.length) return h('span', 'ss-muted', 'None');
        const list = h('ul', 'ss-list');
        value.slice(0, 60).forEach(item => add(list, add(h('li'), renderValue(item, depth + 1))));
        return list;
    }
    const list = h('dl', 'ss-dl');
    Object.entries(value).slice(0, 40).forEach(([key, val]) => {
        add(list, h('dt', '', key), add(h('dd'), renderValue(val, depth + 1)));
    });
    return list;
}
function downloadBlob(filename, blob) {
    const url = URL.createObjectURL(blob);
    const link = h('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
}
const downloadText = (filename, content, type = 'text/plain;charset=utf-8') =>
    downloadBlob(filename, new Blob([content], { type }));
async function copyText(text, statusEl) {
    try {
        await navigator.clipboard.writeText(asText(text));
        setStatus(statusEl, t('Copied to clipboard.'));
    } catch (_) {
        setStatus(statusEl, t('Copy failed — select the text and copy it manually.'), true);
    }
}
function setStatus(statusEl, message, isError = false) {
    if (!statusEl) return;
    statusEl.textContent = message;
    statusEl.classList.toggle('ss-status-error', Boolean(isError));
}
function svgPreviewImg(svg, alt) {
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
    blobUrls.push(url);
    const img = h('img', 'ss-svg-preview');
    img.src = url;
    img.alt = alt;
    return img;
}
function revokeBlobUrls() {
    blobUrls.forEach(url => { try { URL.revokeObjectURL(url); } catch (_) { /* already gone */ } });
    blobUrls = [];
}

/* ------------------------------------------------- core-module adapters */
function callCore(fn, ...args) {
    try {
        if (typeof fn !== 'function') return { ok: false, value: null };
        return { ok: true, value: fn(...args) };
    } catch (_) {
        return { ok: false, value: null };
    }
}
function asArray(value, keys = []) {
    if (Array.isArray(value)) return value;
    if (value && typeof value === 'object') {
        for (const key of keys) if (Array.isArray(value[key])) return value[key];
        const entries = Object.entries(value);
        if (entries.length && entries.every(([, v]) => v && typeof v === 'object')) {
            return entries.map(([key, v]) => ({ id: key, ...v }));
        }
    }
    return [];
}
function platforms() {
    const fromCore = asArray(PLATFORMS, ['platforms', 'items']).map(p => ({
        id: asText(p.id || p.key || p.platform || p.name).toLowerCase(),
        label: asText(p.label || p.name || p.id || p.key),
        limit: Number(p.limit || p.charLimit || p.maxChars || p.characterLimit) || 0
    })).filter(p => p.id && p.label);
    const merged = [...fromCore];
    FALLBACK_PLATFORMS.forEach(fb => {
        const existing = merged.find(p => p.id === fb.id
            || (fb.id === 'x' && ['twitter', 'x/twitter'].includes(p.id)));
        if (existing) { if (!existing.limit) existing.limit = fb.limit; }
        else merged.push({ ...fb });
    });
    return merged.slice(0, Math.max(8, fromCore.length));
}
const platformLabel = id => platforms().find(p => p.id === id)?.label || asText(id);
const platformLimit = id => platforms().find(p => p.id === id)?.limit || 0;
function aspects() {
    const fromCore = asArray(ASPECT_PRESETS, ['presets', 'items']).map(a => ({
        id: asText(a.id || a.key || a.label || a.name),
        label: asText(a.label || a.name || a.id),
        width: Number(a.width) || 1080,
        height: Number(a.height) || 1080
    })).filter(a => a.id);
    return fromCore.length ? fromCore : FALLBACK_ASPECTS;
}
function providers() {
    const fromCore = asArray(PROVIDERS, ['providers', 'items']);
    return FALLBACK_PROVIDERS.map(fb => {
        const match = fromCore.find(p => asText(p.id || p.key).toLowerCase() === fb.id);
        return {
            ...fb,
            label: asText(match?.label || match?.name || fb.label),
            requirement: asText(match?.requirement || match?.blockedReason
                || (match?.reviewGate
                    ? `${match.reviewGate.name}: ${match.reviewGate.description}`
                    : '')
                || match?.reason || match?.blocked_reason || fb.requirement),
            clientId: match?.clientId || match?.client_id || '',
            redirectUri: match?.redirectUri || match?.redirect_uri || ''
        };
    });
}
/* Only ever build an authorize URL when a real client id exists. Without
   one there is nothing honest to link to, so Connect stays disabled. */
function authorizeUrlFor(provider) {
    if (!provider.clientId || !provider.redirectUri) return null;
    const result = callCore(buildAuthorizeUrl, provider.id, {
        clientId: provider.clientId, redirectUri: provider.redirectUri, state: uid()
    });
    return result.ok && typeof result.value === 'string' && result.value.startsWith('https://')
        ? result.value : null;
}

/* ---------------------------------------------------------------- state */
function defaultState() {
    return {
        version: 1,
        brandKit: {
            name: '', tagline: '', website: '', voice: 'professional',
            primary: '#8B5CF6', secondary: '#315BFF', accent: '#22D3EE',
            background: '#121831', text: '#F8FAFC', font: 'Inter, Arial, sans-serif'
        },
        contentForm: {
            topic: '', business: '', audience: '', tone: 'professional',
            goal: 'engagement', language: 'en', length: 'medium',
            emoji: 'light', hashtagCount: 5, scheduleDate: '', scheduleTime: ''
        },
        designDraft: { template: 'announcement', aspect: 'square', headline: '', subtext: '' },
        carouselDraft: { title: '', slides: [{ heading: '', body: '' }] },
        drafts: [], designs: [], carousels: [], videos: [],
        calendarExtras: [], campaigns: [], approvals: [], media: [],
        analytics: [], competitors: [], inbox: [], jobs: [], strategy: null
    };
}
function normalizeState(parsed) {
    const base = defaultState();
    if (!parsed || typeof parsed !== 'object') return base;
    const merged = { ...base, ...parsed };
    merged.brandKit = { ...base.brandKit, ...(parsed.brandKit || {}) };
    merged.contentForm = { ...base.contentForm, ...(parsed.contentForm || {}) };
    merged.designDraft = { ...base.designDraft, ...(parsed.designDraft || {}) };
    merged.carouselDraft = { ...base.carouselDraft, ...(parsed.carouselDraft || {}) };
    if (!Array.isArray(merged.carouselDraft.slides) || !merged.carouselDraft.slides.length) {
        merged.carouselDraft.slides = [{ heading: '', body: '' }];
    }
    ['drafts', 'designs', 'carousels', 'videos', 'calendarExtras', 'campaigns',
        'approvals', 'media', 'analytics', 'competitors', 'inbox', 'jobs']
        .forEach(key => { if (!Array.isArray(merged[key])) merged[key] = []; });
    return merged;
}
function loadState() {
    try {
        const raw = localStorage.getItem(scopedKey());
        if (!raw) return defaultState();
        const viaCore = callCore(parseStudioState, raw);
        if (viaCore.ok && viaCore.value && typeof viaCore.value === 'object') {
            return normalizeState(viaCore.value.data || viaCore.value.state || viaCore.value);
        }
        return normalizeState(JSON.parse(raw));
    } catch (_) {
        return defaultState();
    }
}
function saveState() {
    try {
        const viaCore = callCore(serializeStudioState, state);
        const raw = viaCore.ok
            ? (typeof viaCore.value === 'string' ? viaCore.value : JSON.stringify(viaCore.value))
            : JSON.stringify(state);
        localStorage.setItem(scopedKey(), raw);
    } catch (_) { /* storage full/blocked: UI label already says on-device */ }
}

/* ------------------------------------------------------------------ CSS */
const STUDIO_CSS = `
#socialStudio{--ss-purple:#8B5CF6;--ss-blue:#315BFF;--ss-cyan:#22D3EE;--ss-bg:#0B1026;
 --ss-surface:#121831;--ss-surface2:#171F42;--ss-text:#F8FAFC;--ss-muted:#A5B0CC;
 --ss-border:#2A3468;--ss-danger:#F87171;--ss-ok:#34D399;--ss-warn:#FBBF24;
 margin:28px auto;max-width:1180px;padding:0 16px;color:var(--ss-text);
 font-family:Inter,system-ui,Arial,sans-serif;box-sizing:border-box}
#socialStudio *,#socialStudio *::before,#socialStudio *::after{box-sizing:border-box}
.ss-shell{background:linear-gradient(160deg,#141B3D,#0B1026 55%);border:1px solid var(--ss-border);
 border-radius:20px;padding:20px;box-shadow:0 18px 50px rgba(0,0,0,.35)}
.ss-head{display:flex;flex-wrap:wrap;gap:12px;align-items:flex-start;justify-content:space-between}
.ss-title{margin:0;font-size:24px;line-height:1.2}
.ss-title .ss-grad{background:linear-gradient(90deg,var(--ss-purple),var(--ss-blue),var(--ss-cyan));
 -webkit-background-clip:text;background-clip:text;color:transparent}
.ss-subtitle{margin:6px 0 0;color:var(--ss-muted);font-size:13.5px;max-width:720px;line-height:1.55}
.ss-saved{flex:none;height:auto;align-self:flex-start;border:1px solid var(--ss-border);
 background:var(--ss-surface2);color:var(--ss-muted);border-radius:999px;
 padding:6px 12px;font-size:12px;white-space:nowrap}
.ss-tabs{display:flex;gap:8px;overflow-x:auto;padding:14px 2px 10px;scrollbar-width:thin}
.ss-tab{flex:none;height:auto;min-height:38px;border:1px solid var(--ss-border);
 background:var(--ss-surface);color:var(--ss-muted);border-radius:999px;
 padding:8px 14px;font-size:13px;font-weight:600;cursor:pointer;white-space:nowrap}
.ss-tab:hover{color:var(--ss-text);border-color:var(--ss-purple)}
.ss-tab[aria-selected="true"]{color:#fff;border-color:transparent;
 background:linear-gradient(90deg,var(--ss-purple),var(--ss-blue))}
.ss-panel{padding-top:8px}
.ss-panel:focus{outline:none}
.ss-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:14px}
.ss-grid-2{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:14px}
.ss-card{background:var(--ss-surface);border:1px solid var(--ss-border);
 border-radius:16px;padding:16px;min-width:0}
.ss-card-title{margin:0 0 12px;font-size:15px}
.ss-stat{font-size:30px;font-weight:800;line-height:1.1}
.ss-muted{color:var(--ss-muted);font-size:13px;line-height:1.55}
.ss-empty{color:var(--ss-muted);border:1px dashed var(--ss-border);border-radius:12px;
 padding:14px;font-size:13.5px;line-height:1.55;margin:0}
.ss-form{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px}
.ss-field{display:flex;flex-direction:column;gap:6px;font-size:13px;font-weight:600;min-width:0}
.ss-field-wide{grid-column:1/-1}
.ss-hint{font-weight:400;color:var(--ss-muted);font-size:12px;line-height:1.45}
.ss-input{width:100%;min-height:40px;border:1px solid var(--ss-border);border-radius:10px;
 background:#0D1330;color:var(--ss-text);padding:9px 11px;font-size:14px;font-family:inherit}
.ss-input:focus{outline:2px solid var(--ss-purple);outline-offset:1px}
.ss-textarea{line-height:1.55;resize:vertical}
.ss-color{padding:4px;height:42px;cursor:pointer}
.ss-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px;align-items:center}
.ss-btn{flex:none;height:auto;min-height:38px;border:1px solid var(--ss-border);
 background:var(--ss-surface2);color:var(--ss-text);border-radius:10px;
 padding:8px 14px;font-size:13px;font-weight:600;cursor:pointer}
.ss-btn:hover{border-color:var(--ss-purple)}
.ss-btn-primary{border-color:transparent;color:#fff;
 background:linear-gradient(90deg,var(--ss-purple),var(--ss-blue))}
.ss-btn-danger{color:var(--ss-danger)}
.ss-btn[disabled]{opacity:.55;cursor:not-allowed}
.ss-btn:focus-visible,.ss-tab:focus-visible{outline:2px solid var(--ss-cyan);outline-offset:2px}
.ss-chip{display:inline-flex;flex:none;height:auto;align-items:center;border-radius:999px;
 padding:3px 10px;font-size:11.5px;font-weight:700;border:1px solid var(--ss-border);
 color:var(--ss-muted);white-space:nowrap}
.ss-chip-blocked,.ss-chip-error{color:var(--ss-danger);border-color:var(--ss-danger)}
.ss-chip-ok{color:var(--ss-ok);border-color:var(--ss-ok)}
.ss-chip-warn{color:var(--ss-warn);border-color:var(--ss-warn)}
.ss-status{min-height:20px;font-size:13px;color:var(--ss-muted);margin:10px 0 0;line-height:1.5}
.ss-status-error{color:var(--ss-danger)}
.ss-list{margin:0;padding-left:18px;line-height:1.6;font-size:13.5px}
.ss-dl{display:grid;grid-template-columns:minmax(110px,auto) 1fr;gap:4px 14px;margin:0;font-size:13.5px}
.ss-dl dt{color:var(--ss-muted);font-weight:600;overflow-wrap:anywhere}
.ss-dl dd{margin:0;overflow-wrap:anywhere}
.ss-table-wrap{overflow-x:auto}
.ss-table{border-collapse:collapse;width:100%;font-size:13px}
.ss-table th,.ss-table td{border-bottom:1px solid var(--ss-border);
 padding:8px 10px;text-align:left;vertical-align:top;overflow-wrap:anywhere}
.ss-table th{color:var(--ss-muted)}
.ss-variant-head{display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between}
.ss-count{font-size:12px;color:var(--ss-muted);font-variant-numeric:tabular-nums}
.ss-count-over{color:var(--ss-danger);font-weight:700}
.ss-svg-preview{display:block;max-width:100%;height:auto;border-radius:12px;
 border:1px solid var(--ss-border);background:#fff}
.ss-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;
 border-bottom:1px solid var(--ss-border);padding:10px 0}
.ss-row:last-child{border-bottom:none}
.ss-row-main{min-width:0;flex:1 1 220px;overflow-wrap:anywhere;font-size:13.5px;line-height:1.55}
@media (max-width:640px){
 #socialStudio{padding:0 8px;margin:18px auto}
 .ss-shell{padding:14px;border-radius:16px}
 .ss-title{font-size:20px}
 .ss-grid,.ss-grid-2,.ss-form{grid-template-columns:minmax(0,1fr)}
 .ss-dl{grid-template-columns:minmax(0,1fr)}
}
`;

/* ------------------------------------------- local content generation */
function hashtagPool(input) {
    const words = `${input.topic} ${input.business} ${input.audience}`
        .replace(/[#@]/g, ' ').split(/[^\p{L}\p{N}]+/u)
        .filter(w => w.length > 2)
        .map(w => w.charAt(0).toUpperCase() + w.slice(1));
    const base = [...new Set(words)].slice(0, 8);
    const generic = ['SmallBusiness', 'Growth', 'Productivity', 'Marketing',
        'Entrepreneur', 'BusinessTips', 'Innovation', 'Community'];
    return [...base, ...generic.filter(g => !base.includes(g))];
}
function fitToLimit(text, hashtags, limit) {
    const tagLine = hashtags.join(' ');
    let body = text.trim();
    if (!limit) return [body, tagLine].filter(Boolean).join('\n\n');
    const room = limit - (tagLine ? charCount(tagLine) + 2 : 0);
    if (charCount(body) > room && room > 20) {
        body = [...body].slice(0, room - 1).join('').trimEnd() + '…';
    }
    return [body, tagLine].filter(Boolean).join('\n\n');
}
function localVariantText(platformId, input) {
    const topic = input.topic.trim();
    const business = input.business.trim();
    const audience = input.audience.trim();
    const emoji = input.emoji === 'none' ? ''
        : input.emoji === 'moderate' ? '🚀✨ ' : '✨ ';
    const tail = input.emoji === 'moderate' ? ' 👇💬' : input.emoji === 'light' ? ' 👇' : '';
    let lines;
    if (input.language === 'ur') {
        lines = [`${emoji}${topic}`,
            business ? `${business} کی طرف سے — ${audience || 'آپ سب'} کے لیے۔` : '',
            'آپ کی رائے کیا ہے؟ کمنٹ میں بتائیں۔'];
    } else if (input.language === 'roman-ur') {
        lines = [`${emoji}${topic}`,
            business ? `${business} ki taraf se — ${audience || 'aap sab'} ke liye.` : '',
            'Aap ki raaye kya hai? Comment mein batayein.'];
    } else {
        const goalLine = {
            engagement: 'What is your take? Tell us in the comments.',
            clicks: 'Learn more via the link in our profile.',
            awareness: 'Share this with someone who needs to see it.',
            sales: 'Send us a message to get started.',
            updates: 'More updates coming soon — stay tuned.'
        }[input.goal] || 'What is your take? Tell us in the comments.';
        lines = [`${emoji}${topic}`,
            business && audience ? `${business} — built for ${audience}.`
                : business ? `From ${business}.` : audience ? `For ${audience}.` : '',
            goalLine];
    }
    if (input.length === 'short') lines = [lines[0], lines[2]];
    if (input.length === 'long') {
        lines.splice(1, 0, input.language === 'en'
            ? `Here is why it matters: small, consistent improvements compound — and the right system makes them repeatable instead of accidental.`
            : input.language === 'ur'
                ? 'یہ اس لیے اہم ہے کہ چھوٹی مستقل بہتری وقت کے ساتھ بڑا فرق بناتی ہے۔'
                : 'Ye is liye ahem hai ke chhoti mustaqil behtari waqt ke saath bara farq banati hai.');
    }
    if (platformId === 'linkedin' && input.length !== 'short') {
        lines.push(input.language === 'en' ? '—' : '');
    }
    const body = lines.filter(Boolean).join('\n\n') + tail;
    const count = Math.max(0, Math.min(30, Number(input.hashtagCount) || 0));
    const hashtags = hashtagPool(input).slice(0, count).map(tag => `#${tag}`);
    return fitToLimit(body, hashtags, platformLimit(platformId));
}
function normalizeVariants(result, input) {
    const items = asArray(result, ['variants', 'posts', 'items', 'results']);
    const byPlatform = new Map();
    items.forEach(item => {
        if (!item || typeof item !== 'object') return;
        const id = asText(item.platform || item.id || item.key).toLowerCase();
        let text = asText(item.composed || item.text || item.content || item.copy || item.caption || item.body);
        const tags = Array.isArray(item.hashtags) ? item.hashtags.map(asText).filter(Boolean) : [];
        if (text && tags.length && !tags.some(tag => text.includes(tag))) {
            text = `${text.trim()}\n\n${tags.join(' ')}`;
        }
        if (id && text) byPlatform.set(id === 'twitter' ? 'x' : id, text);
    });
    /* Guarantee all 8 platforms: core output where present, local text
       where the core returned nothing for that platform. */
    return platforms().map(p => ({
        platform: p.id,
        label: p.label,
        limit: p.limit,
        text: byPlatform.get(p.id) || localVariantText(p.id, input)
    }));
}

/* ------------------------------------------------------- design helpers */
function escapeXml(text) {
    return asText(text).replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}
function wrapLines(text, maxChars) {
    const words = asText(text).split(/\s+/).filter(Boolean);
    const lines = [];
    let line = '';
    words.forEach(word => {
        if ((line + ' ' + word).trim().length > maxChars && line) { lines.push(line); line = word; }
        else line = (line + ' ' + word).trim();
    });
    if (line) lines.push(line);
    return lines.slice(0, 6);
}
function fallbackSvg(design) {
    const { width, height } = design;
    const brand = state.brandKit;
    const headlineLines = wrapLines(design.headline || brand.name || 'Your headline', 22);
    const subLines = wrapLines(design.subtext || brand.tagline || '', 38);
    const headSize = Math.round(width * 0.072);
    const subSize = Math.round(width * 0.034);
    let y = Math.round(height * 0.34);
    const headSvg = headlineLines.map(line => {
        const el = `<text x="${width / 2}" y="${y}" font-family="${escapeXml(brand.font)}" font-size="${headSize}" font-weight="700" fill="${escapeXml(brand.text)}" text-anchor="middle">${escapeXml(line)}</text>`;
        y += Math.round(headSize * 1.25);
        return el;
    }).join('');
    y += Math.round(subSize * 0.8);
    const subSvg = subLines.map(line => {
        const el = `<text x="${width / 2}" y="${y}" font-family="${escapeXml(brand.font)}" font-size="${subSize}" fill="${escapeXml(brand.text)}" opacity="0.85" text-anchor="middle">${escapeXml(line)}</text>`;
        y += Math.round(subSize * 1.4);
        return el;
    }).join('');
    const footer = brand.name
        ? `<text x="${width / 2}" y="${height - Math.round(height * 0.06)}" font-family="${escapeXml(brand.font)}" font-size="${subSize}" font-weight="600" fill="${escapeXml(brand.accent)}" text-anchor="middle">${escapeXml(brand.name)}</text>`
        : '';
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`
        + `<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">`
        + `<stop offset="0" stop-color="${escapeXml(brand.background)}"/>`
        + `<stop offset="1" stop-color="${escapeXml(brand.secondary)}"/></linearGradient></defs>`
        + `<rect width="${width}" height="${height}" fill="url(#bg)"/>`
        + `<rect x="0" y="0" width="${width}" height="${Math.round(height * 0.012)}" fill="${escapeXml(brand.primary)}"/>`
        + headSvg + subSvg + footer + '</svg>';
}
function designSvg(design) {
    const viaCore = callCore(renderDesignSvg, {
        ...design, brandKit: state.brandKit, brand: state.brandKit
    });
    if (viaCore.ok && typeof viaCore.value === 'string'
        && viaCore.value.trimStart().startsWith('<svg')) return viaCore.value;
    if (viaCore.ok && viaCore.value && typeof viaCore.value.svg === 'string'
        && viaCore.value.svg.trimStart().startsWith('<svg')) return viaCore.value.svg;
    return fallbackSvg(design);
}
function currentDesign() {
    const aspect = aspects().find(a => a.id === state.designDraft.aspect) || aspects()[0];
    return { ...state.designDraft, width: aspect.width, height: aspect.height, aspectLabel: aspect.label };
}
async function downloadPng(svg, filename, width, height) {
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
    try {
        const img = new Image();
        await new Promise((resolve, reject) => {
            img.onload = resolve;
            img.onerror = reject;
            img.src = url;
        });
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        canvas.getContext('2d').drawImage(img, 0, 0, width, height);
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
        if (!blob) throw new Error('png failed');
        downloadBlob(filename, blob);
        return true;
    } catch (_) {
        return false;
    } finally {
        URL.revokeObjectURL(url);
    }
}
function contrast(a, b) {
    const viaCore = callCore(contrastRatio, a, b);
    if (viaCore.ok && Number.isFinite(Number(viaCore.value))) return Number(viaCore.value);
    const lum = hex => {
        const m = /^#?([0-9a-f]{6})$/i.exec(asText(hex).trim());
        if (!m) return null;
        const n = parseInt(m[1], 16);
        const chan = v => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
        return 0.2126 * chan(n >> 16 & 255) + 0.7152 * chan(n >> 8 & 255) + 0.0722 * chan(n & 255);
    };
    const la = lum(a); const lb = lum(b);
    if (la === null || lb === null) return null;
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/* ---------------------------------------------------------------- panels */
function gotoTab(id) {
    activeTab = id;
    renderStudio();
    mountedRoot?.querySelector(`#ss-tab-${id}`)?.focus();
}
function statCard(label, value, note, tabId) {
    const el = card(label, h('div', 'ss-stat', asText(value)), h('p', 'ss-muted', note));
    if (tabId) add(el, add(h('div', 'ss-actions'), btn(t('Open'), () => gotoTab(tabId), 'ss-btn', `${t('Open')} ${label}`)));
    return el;
}
function panelDashboard(panel) {
    const blocked = providers().length;
    add(panel,
        add(h('div', 'ss-grid'),
            statCard(t('Saved drafts'), state.drafts.length, t('Content Studio generations saved on this device.'), 'content'),
            statCard(t('Designs'), state.designs.length, t('Editable design projects saved on this device.'), 'design'),
            statCard(t('Campaigns'), state.campaigns.length, t('Local campaign plans.'), 'campaigns'),
            statCard(t('Publishing jobs'), state.jobs.length, t('Local queue only — nothing has been sent to any platform.'), 'queue'),
            statCard(t('Calendar extras'), state.calendarExtras.length, t('Studio calendar entries saved on this device.'), 'calendar'),
            statCard(t('Connected accounts'), 0, `${blocked} ${t('providers are BLOCKED — see Accounts for the exact requirement for each.')}`, 'accounts')),
        h('p', 'ss-muted', t('Counts above come from your real saved studio data on this device. No numbers are invented, and no account is connected yet.')));
}

function panelStrategist(panel) {
    const form = state.strategyInput || { business: '', goal: 'awareness', audience: '', days: 30, postsPerWeek: 3 };
    const business = textInput(form.business, { placeholder: t('Business / brand name') });
    const audience = textInput(form.audience, { placeholder: t('Who is this for?') });
    const goal = selectInput([['awareness', 'Awareness'], ['engagement', 'Engagement'],
        ['clicks', 'Link clicks'], ['sales', 'Sales / leads'], ['updates', 'Product updates']], form.goal);
    const days = textInput(form.days, { type: 'number', min: '7', max: '90' });
    const perWeek = textInput(form.postsPerWeek, { type: 'number', min: '1', max: '14' });
    const status = h('p', 'ss-status'); status.setAttribute('role', 'status');
    const output = h('div');
    if (state.strategy) add(output, card(t('Saved strategy plan'), renderValue(state.strategy)));
    const generate = btn(t('Build strategy plan (free, on-device)'), () => {
        const input = {
            business: business.value.trim(), audience: audience.value.trim(),
            goal: goal.value, days: Number(days.value) || 30,
            postsPerWeek: Number(perWeek.value) || 3,
            platforms: platforms().map(p => p.id), brandKit: state.brandKit
        };
        if (!input.business) { setStatus(status, t('Add your business / brand name first.'), true); return; }
        state.strategyInput = input;
        const viaCore = callCore(buildStrategyPlan, input);
        state.strategy = viaCore.ok && viaCore.value ? viaCore.value : {
            business: input.business, goal: input.goal, audience: input.audience || '—',
            cadence: `${input.postsPerWeek} posts/week for ${input.days} days`,
            pillars: ['Teach one useful thing', 'Show proof / behind the scenes', 'Ask one clear question'],
            note: 'Local planning outline generated on this device. It is a plan, not a result.'
        };
        saveState();
        output.replaceChildren(card(t('Saved strategy plan'), renderValue(state.strategy)));
        setStatus(status, t('Strategy plan saved on this device.'));
    }, 'ss-btn ss-btn-primary');
    add(panel, card(t('Strategist'),
        h('p', 'ss-muted', t('A local planning outline from your inputs. It does not use live platform data and promises no results.')),
        add(h('div', 'ss-form'),
            field(t('Business / brand'), business), field(t('Audience'), audience),
            field(t('Goal'), goal), field(t('Plan length (days)'), days),
            field(t('Posts per week'), perWeek)),
        add(h('div', 'ss-actions'), generate), status), output);
}

function sendVariantToCalendar(variant, status) {
    const form = state.contentForm;
    const entry = {
        id: uid(), platform: variant.platform, content: variant.text,
        body: variant.text, hashtags: [], scheduledFor: form.scheduleDate || '',
        date: form.scheduleDate || '', scheduledTime: form.scheduleTime || '',
        status: 'Draft', is_sample: false, source: 'social-studio'
    };
    /* Use the existing calendar only if it exposes a per-entry hook. The
       current window.JEVEXA_SOCIAL.addToCalendar() takes no arguments and
       reads the main editor, so it is deliberately not called here. */
    const hook = ['addVariantToCalendar', 'addCalendarEntry', 'addEntryToCalendar']
        .map(name => window.JEVEXA_SOCIAL?.[name]).find(fn => typeof fn === 'function');
    if (hook) {
        try {
            hook(entry);
            setStatus(status, t('Sent to the Social Media Assistant calendar above.'));
            return;
        } catch (_) { /* fall through to studio calendar */ }
    }
    state.calendarExtras.push({ ...entry, createdAt: nowIso() });
    saveState();
    setStatus(status, t('Saved to the studio Calendar+ list on this device (existing calendar has no per-post hook yet).'));
}
function queueVariant(variant, status) {
    const job = makePublishJob({
        platform: variant.platform, text: variant.text,
        scheduledFor: state.contentForm.scheduleDate, scheduledTime: state.contentForm.scheduleTime
    });
    state.jobs.push(job);
    saveState();
    setStatus(status, `${t('Added to Publishing Queue')}: ${QUEUED_LABEL}.`);
}
function renderVariants(container, status) {
    container.replaceChildren();
    if (!lastVariants.length) {
        add(container, emptyState(t('No variants yet. Fill in the topic and generate — 8 platform versions are created locally, free, with no credits used.')));
        return;
    }
    const grid = h('div', 'ss-grid-2');
    lastVariants.forEach(variant => {
        const editor = textArea(variant.text, 7, { 'aria-label': `${variant.label} ${t('variant text')}` });
        const count = h('span', 'ss-count');
        const updateCount = () => {
            const n = charCount(editor.value);
            count.textContent = variant.limit ? `${n} / ${variant.limit} ${t('characters')}` : `${n} ${t('characters')}`;
            count.classList.toggle('ss-count-over', Boolean(variant.limit && n > variant.limit));
            variant.text = editor.value;
        };
        editor.addEventListener('input', updateCount);
        updateCount();
        add(grid, card(null,
            add(h('div', 'ss-variant-head'), h('strong', '', variant.label), count),
            editor,
            add(h('div', 'ss-actions'),
                btn(t('Copy'), () => copyText(editor.value, status)),
                btn(t('Send to calendar'), () => sendVariantToCalendar(variant, status)),
                btn(t('Queue publish'), () => queueVariant(variant, status)))));
    });
    add(container, grid);
}
function panelContent(panel) {
    const form = state.contentForm;
    const bind = (el, key, parse = v => v) => el.addEventListener('input', () => {
        form[key] = parse(el.value);
        saveState();
    });
    const topic = textArea(form.topic, 3, { placeholder: t('What is this post about?'), maxlength: '2000' });
    const business = textInput(form.business, { placeholder: t('Business / brand name') });
    const audience = textInput(form.audience, { placeholder: t('Who should read this?') });
    const tone = selectInput([['professional', 'Professional'], ['casual', 'Casual'],
        ['storytelling', 'Storytelling'], ['bold', 'Bold'], ['educational', 'Educational'],
        ['friendly', 'Friendly']], form.tone);
    const goal = selectInput([['engagement', 'Engagement / comments'], ['clicks', 'Link clicks'],
        ['awareness', 'Awareness / shares'], ['sales', 'Sales / leads'],
        ['updates', 'Product updates']], form.goal);
    const language = selectInput([['en', 'English'], ['ur', 'Urdu (اردو)'],
        ['roman-ur', 'Roman Urdu']], form.language);
    const length = selectInput([['short', 'Short'], ['medium', 'Medium'], ['long', 'Long']], form.length);
    const emoji = selectInput([['none', 'No emoji'], ['light', 'Light emoji'],
        ['moderate', 'Moderate emoji']], form.emoji);
    const hashtagCount = textInput(form.hashtagCount, { type: 'number', min: '0', max: '30', step: '1' });
    const scheduleDate = textInput(form.scheduleDate, { type: 'date' });
    const scheduleTime = textInput(form.scheduleTime, { type: 'time' });
    [['topic', topic], ['business', business], ['audience', audience]].forEach(([k, el]) => bind(el, k));
    [['tone', tone], ['goal', goal], ['language', language], ['length', length],
        ['emoji', emoji], ['scheduleDate', scheduleDate], ['scheduleTime', scheduleTime]]
        .forEach(([k, el]) => { el.addEventListener('change', () => { form[k] = el.value; saveState(); }); });
    bind(hashtagCount, 'hashtagCount', v => Math.max(0, Math.min(30, Number(v) || 0)));

    const status = h('p', 'ss-status'); status.setAttribute('role', 'status');
    const results = h('div');
    const generate = btn(t('Generate 8 platform variants (free, on-device)'), () => {
        const input = { ...form, topic: topic.value.trim(), business: business.value.trim(),
            audience: audience.value.trim(), hashtagCount: Number(hashtagCount.value) || 0,
            emojiLevel: form.emoji, platforms: platforms().map(p => p.id) };
        if (!input.topic) { setStatus(status, t('Add a topic first.'), true); topic.focus(); return; }
        Object.assign(form, input);
        const coreInput = { ...input,
            emoji: input.emoji === 'light' ? 'low' : input.emoji === 'moderate' ? 'high' : 'none' };
        const viaCore = callCore(generateVariants, coreInput);
        lastVariants = normalizeVariants(viaCore.ok ? viaCore.value : null, input);
        state.drafts.unshift({
            id: uid(), topic: input.topic, language: input.language,
            variants: lastVariants.map(v => ({ platform: v.platform, text: v.text })),
            createdAt: nowIso()
        });
        state.drafts = state.drafts.slice(0, 50);
        saveState();
        renderVariants(results, status);
        setStatus(status, t('8 variants generated locally and saved on this device. No credits used, nothing posted.'));
    }, 'ss-btn ss-btn-primary');
    const topicField = field(t('Topic / core message'), topic);
    topicField.classList.add('ss-field-wide');
    add(panel,
        card(t('Content Studio'),
            h('p', 'ss-muted', t('Length, emoji and hashtag-count controls apply to every variant. Generation runs locally in your browser — free, no credits, nothing is posted.')),
            add(h('div', 'ss-form'), topicField,
                field(t('Business / brand'), business), field(t('Audience'), audience),
                field(t('Tone'), tone), field(t('Goal'), goal),
                field(t('Language'), language), field(t('Length'), length),
                field(t('Emoji'), emoji), field(t('Hashtag count'), hashtagCount,
                    t('0–30. Character counts below include hashtags.')),
                field(t('Schedule date (optional)'), scheduleDate),
                field(t('Schedule time (optional)'), scheduleTime)),
            add(h('div', 'ss-actions'), generate), status),
        results);
    renderVariants(results, status);
}

function panelBrand(panel) {
    const kit = state.brandKit;
    const status = h('p', 'ss-status'); status.setAttribute('role', 'status');
    const contrastOut = h('p', 'ss-muted');
    const updateContrast = () => {
        const ratio = contrast(kit.text, kit.background);
        contrastOut.textContent = ratio === null
            ? t('Contrast: pick valid hex colours to check readability.')
            : `${t('Text/background contrast')}: ${ratio.toFixed(2)}:1 ${ratio >= 4.5
                ? t('(meets WCAG AA for normal text)') : t('(below WCAG AA 4.5:1 — text may be hard to read)')}`;
    };
    const textField = (label, key, placeholder = '') => {
        const input = textInput(kit[key], { placeholder });
        input.addEventListener('input', () => { kit[key] = input.value; saveState(); });
        return field(label, input);
    };
    const colorField = (label, key) => {
        const input = textInput(/^#[0-9a-f]{6}$/i.test(kit[key]) ? kit[key] : '#8B5CF6', { type: 'color' });
        input.classList.add('ss-color');
        input.addEventListener('input', () => { kit[key] = input.value; saveState(); updateContrast(); });
        return field(label, input);
    };
    const font = selectInput([
        ['Inter, Arial, sans-serif', 'Inter / Arial (sans)'],
        ['Georgia, serif', 'Georgia (serif)'],
        ['Verdana, sans-serif', 'Verdana (sans)'],
        ['"Courier New", monospace', 'Courier New (mono)']
    ], kit.font);
    font.addEventListener('change', () => { kit.font = font.value; saveState(); });
    const voice = selectInput([['professional', 'Professional'], ['friendly', 'Friendly'],
        ['bold', 'Bold'], ['educational', 'Educational']], kit.voice);
    voice.addEventListener('change', () => { kit.voice = voice.value; saveState(); });
    const normalize = btn(t('Normalise & save brand kit'), () => {
        const viaCore = callCore(normalizeBrandKit, { ...kit });
        if (viaCore.ok && viaCore.value && typeof viaCore.value === 'object') {
            const normalized = viaCore.value.brandKit || viaCore.value;
            const colors = normalized.colors || {};
            state.brandKit = { ...kit,
                ...(kit.name ? { name: normalized.name || kit.name } : {}),
                tagline: normalized.tagline ?? kit.tagline,
                voice: normalized.voice || kit.voice,
                font: normalized.fontFamily || kit.font,
                primary: colors.primary || kit.primary,
                secondary: colors.secondary || kit.secondary,
                accent: colors.accent || kit.accent,
                background: colors.background || kit.background,
                text: colors.text || kit.text };
            if (Array.isArray(normalized.warnings) && normalized.warnings.length) {
                setStatus(status, normalized.warnings.join(' '), true);
            }
        }
        saveState();
        renderStudio();
        setStatus(mountedRoot?.querySelector('.ss-panel .ss-status') || status,
            t('Brand kit saved on this device.'));
    }, 'ss-btn ss-btn-primary');
    add(panel, card(t('Brand Kit'),
        h('p', 'ss-muted', t('Used by Design Studio and Carousel. Autosaved on this device as you type.')),
        add(h('div', 'ss-form'),
            textField(t('Brand name'), 'name'), textField(t('Tagline'), 'tagline'),
            textField(t('Website'), 'website', 'https://'),
            field(t('Brand voice'), voice), field(t('Font'), font),
            colorField(t('Primary colour'), 'primary'),
            colorField(t('Secondary colour'), 'secondary'),
            colorField(t('Accent colour'), 'accent'),
            colorField(t('Background colour'), 'background'),
            colorField(t('Text colour'), 'text')),
        contrastOut,
        add(h('div', 'ss-actions'), normalize), status));
    updateContrast();
}

function panelDesign(panel) {
    const draft = state.designDraft;
    const status = h('p', 'ss-status'); status.setAttribute('role', 'status');
    const preview = h('div');
    const refreshPreview = () => {
        revokeBlobUrls();
        preview.replaceChildren(svgPreviewImg(designSvg(currentDesign()),
            t('Design preview (flat export preview; the project stays editable)')));
    };
    const template = selectInput([['announcement', 'Announcement'], ['quote', 'Quote'],
        ['promo', 'Promo'], ['educational', 'Educational'], ['minimal', 'Minimal'],
        ['bold', 'Bold']], draft.template);
    const aspect = selectInput(aspects().map(a => [a.id, a.label]), draft.aspect);
    const headline = textInput(draft.headline, { placeholder: t('Headline'), maxlength: '120' });
    const subtext = textArea(draft.subtext, 3, { placeholder: t('Supporting line'), maxlength: '240' });
    [['template', template], ['aspect', aspect]].forEach(([k, el]) =>
        el.addEventListener('change', () => { draft[k] = el.value; saveState(); refreshPreview(); }));
    [['headline', headline], ['subtext', subtext]].forEach(([k, el]) =>
        el.addEventListener('input', () => { draft[k] = el.value; saveState(); refreshPreview(); }));

    const savedList = h('div');
    const renderSaved = () => {
        savedList.replaceChildren();
        if (!state.designs.length) {
            add(savedList, emptyState(t('No saved designs yet. Save the current design to start a version list.')));
            return;
        }
        state.designs.forEach(design => {
            add(savedList, add(h('div', 'ss-row'),
                add(h('div', 'ss-row-main'),
                    h('strong', '', design.headline || t('Untitled design')),
                    ` — v${design.version} · ${design.aspectLabel || design.aspect} · ${asText(design.savedAt).slice(0, 10)}`),
                add(h('div', 'ss-actions'),
                    btn(t('Load'), () => {
                        state.designDraft = { template: design.template, aspect: design.aspect,
                            headline: design.headline, subtext: design.subtext };
                        saveState(); renderStudio();
                    }),
                    btn(t('Duplicate'), () => {
                        const copy = { ...design, id: uid(), version: design.version + 1,
                            headline: `${design.headline} (copy)`, savedAt: nowIso() };
                        state.designs.unshift(copy); saveState(); renderSaved();
                        setStatus(status, t('Design duplicated as a new version on this device.'));
                    }),
                    btn(t('Delete'), () => {
                        state.designs = state.designs.filter(d => d.id !== design.id);
                        saveState(); renderSaved();
                    }, 'ss-btn ss-btn-danger'))));
        });
    };
    const save = btn(t('Save design version'), () => {
        const design = currentDesign();
        const sameName = state.designs.filter(d => d.headline === design.headline).length;
        state.designs.unshift({ ...design, id: uid(), version: sameName + 1, savedAt: nowIso() });
        saveState(); renderSaved();
        setStatus(status, t('Editable design project saved on this device.'));
    }, 'ss-btn ss-btn-primary');
    const downloadSvg = btn(t('Download SVG (flat export)'), () => {
        downloadText('jevexa-design.svg', designSvg(currentDesign()), 'image/svg+xml;charset=utf-8');
        setStatus(status, t('Flat SVG export downloaded. Your editable project stays in Design Studio.'));
    });
    const downloadPngBtn = btn(t('Download PNG (flat export)'), async () => {
        const design = currentDesign();
        const ok = await downloadPng(designSvg(design), 'jevexa-design.png', design.width, design.height);
        setStatus(status, ok
            ? t('Flat PNG export downloaded. Your editable project stays in Design Studio.')
            : t('PNG export failed in this browser — the SVG export still works.'), !ok);
    });
    add(panel, add(h('div', 'ss-grid-2'),
        card(t('Design Studio'),
            h('p', 'ss-muted', `${t('Colours and font come from your Brand Kit')} (${state.brandKit.name || t('no brand name set yet')}). ${t('Exports are flat files; the project itself stays editable here.')}`),
            add(h('div', 'ss-form'),
                field(t('Template'), template), field(t('Aspect / size'), aspect),
                field(t('Headline'), headline), field(t('Subtext'), subtext)),
            add(h('div', 'ss-actions'), save, downloadSvg, downloadPngBtn,
                btn(t('Open Brand Kit'), () => gotoTab('brand'))),
            status),
        card(t('Live preview'), preview)),
        card(t('Saved designs & versions'), savedList));
    refreshPreview();
    renderSaved();
}

function slideSvg(slide, index, total) {
    return designSvg({
        template: 'carousel', aspect: 'portrait', width: 1080, height: 1350,
        headline: slide.heading || `Slide ${index + 1}`,
        subtext: [slide.body, `${index + 1} / ${total}`].filter(Boolean).join('\n')
    });
}
function panelCarousel(panel) {
    const draft = state.carouselDraft;
    const status = h('p', 'ss-status'); status.setAttribute('role', 'status');
    const title = textInput(draft.title, { placeholder: t('Carousel title') });
    title.addEventListener('input', () => { draft.title = title.value; saveState(); });
    const topic = textInput('', { placeholder: t('Topic to draft slides from (optional)') });
    const editor = h('div');
    const preview = h('div', 'ss-grid');
    const renderPreview = () => {
        revokeBlobUrls();
        preview.replaceChildren(...draft.slides.map((slide, i) =>
            svgPreviewImg(slideSvg(slide, i, draft.slides.length), `${t('Slide')} ${i + 1} ${t('preview')}`)));
    };
    const renderEditor = () => {
        editor.replaceChildren();
        draft.slides.forEach((slide, i) => {
            const heading = textInput(slide.heading, { placeholder: `${t('Slide')} ${i + 1} ${t('heading')}`, maxlength: '90' });
            const body = textArea(slide.body, 3, { placeholder: t('Slide text'), maxlength: '300' });
            heading.addEventListener('input', () => { slide.heading = heading.value; saveState(); renderPreview(); });
            body.addEventListener('input', () => { slide.body = body.value; saveState(); renderPreview(); });
            const move = dir => {
                const j = i + dir;
                if (j < 0 || j >= draft.slides.length) return;
                [draft.slides[i], draft.slides[j]] = [draft.slides[j], draft.slides[i]];
                saveState(); renderEditor(); renderPreview();
            };
            add(editor, card(`${t('Slide')} ${i + 1}`,
                add(h('div', 'ss-form'), field(t('Heading'), heading), field(t('Text'), body)),
                add(h('div', 'ss-actions'),
                    btn(t('Move up'), () => move(-1), 'ss-btn', `${t('Move slide')} ${i + 1} ${t('up')}`),
                    btn(t('Move down'), () => move(1), 'ss-btn', `${t('Move slide')} ${i + 1} ${t('down')}`),
                    btn(t('Remove slide'), () => {
                        if (draft.slides.length <= 1) { setStatus(status, t('A carousel needs at least one slide.'), true); return; }
                        draft.slides.splice(i, 1); saveState(); renderEditor(); renderPreview();
                    }, 'ss-btn ss-btn-danger'))));
        });
    };
    const generate = btn(t('Draft slides from topic (free, on-device)'), () => {
        const input = { topic: topic.value.trim() || draft.title, title: draft.title,
            brandKit: state.brandKit, slideCount: 5 };
        if (!input.topic) { setStatus(status, t('Add a topic or title first.'), true); return; }
        const viaCore = callCore(buildCarouselScript, input);
        const slides = asArray(viaCore.ok ? viaCore.value : null, ['slides', 'items'])
            .map(s => typeof s === 'string'
                ? { heading: s, body: '' }
                : { heading: asText(s.heading || s.title || s.headline), body: asText(s.body || s.text || s.content) })
            .filter(s => s.heading || s.body);
        draft.slides = slides.length ? slides : [
            { heading: input.topic, body: t('Swipe to see how it works.') },
            { heading: t('The problem'), body: t('Describe the pain point in one clear line.') },
            { heading: t('The fix'), body: t('Show the simplest step that solves it.') },
            { heading: t('Try it'), body: t('One clear next step for the reader.') }
        ];
        saveState(); renderEditor(); renderPreview();
        setStatus(status, t('Slides drafted locally — edit any slide; everything autosaves on this device.'));
    }, 'ss-btn ss-btn-primary');
    const exportAll = btn(t('Export all slides (SVG)'), () => {
        draft.slides.forEach((slide, i) => {
            setTimeout(() => downloadText(`carousel-slide-${i + 1}.svg`,
                slideSvg(slide, i, draft.slides.length), 'image/svg+xml;charset=utf-8'), i * 350);
        });
        setStatus(status, t('Flat SVG exports downloading, one file per slide. The editable carousel stays here.'));
    });
    const saveCarousel = btn(t('Save carousel'), () => {
        state.carousels.unshift({ id: uid(), title: draft.title || t('Untitled carousel'),
            slides: draft.slides.map(s => ({ ...s })), savedAt: nowIso() });
        saveState();
        setStatus(status, `${t('Carousel saved on this device')} (${state.carousels.length}).`);
    });
    add(panel, card(t('Carousel'),
        add(h('div', 'ss-form'), field(t('Title'), title), field(t('Topic'), topic)),
        add(h('div', 'ss-actions'), generate,
            btn(t('Add slide'), () => {
                draft.slides.push({ heading: '', body: '' });
                saveState(); renderEditor(); renderPreview();
            }), exportAll, saveCarousel),
        status),
        editor, card(t('Preview'), preview));
    renderEditor();
    renderPreview();
}

function panelVideo(panel) {
    const status = h('p', 'ss-status'); status.setAttribute('role', 'status');
    const topic = textInput('', { placeholder: t('Video topic') });
    const platform = selectInput(platforms().map(p => [p.id, p.label]), 'tiktok');
    const duration = selectInput([['15', '15 seconds'], ['30', '30 seconds'],
        ['60', '60 seconds'], ['90', '90 seconds']], '30');
    const tone = selectInput([['professional', 'Professional'], ['casual', 'Casual'],
        ['bold', 'Bold'], ['educational', 'Educational']], 'casual');
    const output = h('div');
    let lastScript = null;
    const generate = btn(t('Build video script (free, on-device)'), () => {
        const input = { topic: topic.value.trim(), platform: platform.value,
            durationSec: Number(duration.value), durationSeconds: Number(duration.value),
            tone: tone.value, brandKit: state.brandKit };
        if (!input.topic) { setStatus(status, t('Add a video topic first.'), true); return; }
        const viaCore = callCore(buildVideoScript, input);
        lastScript = viaCore.ok && viaCore.value ? viaCore.value : {
            hook: input.topic,
            scenes: [
                { time: '0–3s', visual: 'Face camera / product close-up', line: input.topic },
                { time: '3–15s', visual: 'Show the problem', line: 'Here is the part most people get wrong.' },
                { time: '15–25s', visual: 'Show the fix step by step', line: 'Do this instead — one step at a time.' },
                { time: '25–30s', visual: 'End card with brand name', line: 'Follow for the next part.' }
            ],
            caption: input.topic,
            note: 'Script outline generated on this device. No video has been rendered or posted.'
        };
        output.replaceChildren(card(t('Video script'), renderValue(lastScript),
            add(h('div', 'ss-actions'),
                btn(t('Copy script'), () => copyText(JSON.stringify(lastScript, null, 2), status)),
                btn(t('Save script'), () => {
                    state.videos.unshift({ id: uid(), topic: input.topic,
                        platform: input.platform, script: lastScript, savedAt: nowIso() });
                    saveState();
                    setStatus(status, t('Script saved on this device. No video file was created.'));
                }))));
        setStatus(status, t('Script ready. This is a script only — recording/rendering happens outside the studio.'));
    }, 'ss-btn ss-btn-primary');
    add(panel, card(t('Video Studio'),
        h('p', 'ss-muted', t('Hook, scenes and caption outline. The studio writes the script; it does not render or post video.')),
        add(h('div', 'ss-form'), field(t('Topic'), topic), field(t('Platform'), platform),
            field(t('Duration'), duration), field(t('Tone'), tone)),
        add(h('div', 'ss-actions'), generate), status),
        output,
        state.videos.length
            ? card(t('Saved scripts'), add(h('ul', 'ss-list'),
                state.videos.map(v => h('li', '', `${v.topic} — ${platformLabel(v.platform)} · ${asText(v.savedAt).slice(0, 10)}`))))
            : emptyState(t('No saved video scripts yet.')));
}

function listRows(items, renderItem, emptyMessage) {
    if (!items.length) return emptyState(emptyMessage);
    const wrap = h('div');
    items.forEach(item => add(wrap, renderItem(item)));
    return wrap;
}
function panelCalendar(panel) {
    const status = h('p', 'ss-status'); status.setAttribute('role', 'status');
    const date = textInput('', { type: 'date' });
    const time = textInput('', { type: 'time' });
    const platform = selectInput(platforms().map(p => [p.id, p.label]), 'linkedin');
    const text = textArea('', 3, { placeholder: t('Post text') });
    const list = h('div');
    const mainCalendarEntries = () => {
        try {
            const raw = localStorage.getItem(`jevexa_social_calendar_cache:${workspaceOwner}`);
            const parsed = raw ? JSON.parse(raw) : [];
            if (!Array.isArray(parsed)) return [];
            const extraIds = new Set(state.calendarExtras.map(e => e.id));
            return parsed.filter(e => e && typeof e === 'object' && !extraIds.has(e.id))
                .map(e => ({ ...e, __mainCalendar: true }));
        } catch (_) { return []; }
    };
    const renderList = () => {
        const sorted = [...state.calendarExtras, ...mainCalendarEntries()].sort((a, b) =>
            `${a.scheduledFor || a.date || ''} ${a.scheduledTime || ''}`
                .localeCompare(`${b.scheduledFor || b.date || ''} ${b.scheduledTime || ''}`));
        list.replaceChildren(listRows(sorted, entry => add(h('div', 'ss-row'),
            add(h('div', 'ss-row-main'),
                h('strong', '', `${entry.scheduledFor || entry.date || t('No date')} ${entry.scheduledTime || ''} · ${platformLabel(entry.platform)}${entry.__mainCalendar ? ` · ${t('Main calendar')}` : ''}${entry.is_sample ? ` · ${t('Sample')}` : ''}`),
                h('div', '', entry.composed_content || entry.content || entry.body || '')),
            add(h('div', 'ss-actions'),
                btn(t('Queue publish'), () => queueVariant(
                    { platform: entry.platform, text: entry.content || entry.body || '' }, status)),
                entry.__mainCalendar ? null : btn(t('Delete'), () => {
                    state.calendarExtras = state.calendarExtras.filter(e => e.id !== entry.id);
                    saveState(); renderList();
                }, 'ss-btn ss-btn-danger'))),
        t('No studio calendar entries yet. Send a Content Studio variant here, or add one below.')));
    };
    const addEntry = btn(t('Add to studio calendar'), () => {
        if (!text.value.trim()) { setStatus(status, t('Add the post text first.'), true); return; }
        state.calendarExtras.push({
            id: uid(), platform: platform.value, content: text.value.trim(),
            scheduledFor: date.value, scheduledTime: time.value,
            status: 'Draft', source: 'social-studio', createdAt: nowIso()
        });
        saveState(); text.value = ''; renderList();
        setStatus(status, t('Saved to the studio calendar on this device. This does not post anything.'));
    }, 'ss-btn ss-btn-primary');
    add(panel, card(t('Calendar+'),
        h('p', 'ss-muted', t('Studio calendar entries saved on this device. The main Social Media Assistant calendar above keeps working as before; entries here are planning drafts, not scheduled posts on any platform.')),
        list),
        card(t('Add entry'),
            add(h('div', 'ss-form'), field(t('Date'), date), field(t('Time'), time),
                field(t('Platform'), platform), field(t('Post text'), text)),
            add(h('div', 'ss-actions'), addEntry), status));
    renderList();
}

function panelCampaigns(panel) {
    const status = h('p', 'ss-status'); status.setAttribute('role', 'status');
    const name = textInput('', { placeholder: t('Campaign name') });
    const goal = selectInput([['awareness', 'Awareness'], ['engagement', 'Engagement'],
        ['clicks', 'Link clicks'], ['sales', 'Sales / leads']], 'awareness');
    const start = textInput('', { type: 'date' });
    const end = textInput('', { type: 'date' });
    const list = h('div');
    const renderList = () => list.replaceChildren(listRows(state.campaigns, campaign =>
        add(h('div', 'ss-row'),
            add(h('div', 'ss-row-main'),
                h('strong', '', campaign.name || t('Untitled campaign')),
                ` · ${campaign.goal || ''} · ${campaign.startDate || campaign.start || '—'} → ${campaign.endDate || campaign.end || '—'} `,
                chip(asText(campaign.status || 'planned'))),
            btn(t('Delete'), () => {
                state.campaigns = state.campaigns.filter(c => c.id !== campaign.id);
                saveState(); renderList();
            }, 'ss-btn ss-btn-danger')),
    t('No campaigns yet. Create a local campaign plan below.')));
    const create = btn(t('Create campaign'), () => {
        const input = { name: name.value.trim(), goal: goal.value,
            startDate: start.value, endDate: end.value, start: start.value, end: end.value };
        if (!input.name) { setStatus(status, t('Add a campaign name first.'), true); return; }
        const viaCore = callCore(createCampaign, input);
        const campaign = viaCore.ok && viaCore.value && typeof viaCore.value === 'object'
            ? { ...input, ...viaCore.value } : { ...input, status: 'planned' };
        campaign.id = campaign.id || uid();
        campaign.createdAt = campaign.createdAt || nowIso();
        state.campaigns.unshift(campaign);
        saveState(); name.value = ''; renderList();
        setStatus(status, t('Campaign plan saved on this device. No ads or posts were created anywhere.'));
    }, 'ss-btn ss-btn-primary');
    add(panel, card(t('Campaigns'),
        h('p', 'ss-muted', t('Local campaign plans only — creating one does not launch ads or posts.')),
        list),
        card(t('New campaign'),
            add(h('div', 'ss-form'), field(t('Name'), name), field(t('Goal'), goal),
                field(t('Start date'), start), field(t('End date'), end)),
            add(h('div', 'ss-actions'), create), status));
    renderList();
}

function panelApprovals(panel) {
    const status = h('p', 'ss-status'); status.setAttribute('role', 'status');
    const title = textInput('', { placeholder: t('What needs approval?') });
    const note = textArea('', 3, { placeholder: t('Draft text / note for the reviewer') });
    const list = h('div');
    const transition = (item, action) => {
        const viaCore = callCore(transitionApproval, item, action);
        const next = viaCore.ok && viaCore.value && typeof viaCore.value === 'object'
            ? { ...item, ...viaCore.value } : { ...item, status: action };
        if (!viaCore.ok || !next.status) next.status = action;
        state.approvals = state.approvals.map(a => (a.id === item.id ? next : a));
        saveState(); renderList();
        setStatus(status, `${t('Approval marked')}: ${next.status}. ${t('Local record only — nobody was notified.')}`);
    };
    const renderList = () => list.replaceChildren(listRows(state.approvals, item =>
        add(h('div', 'ss-row'),
            add(h('div', 'ss-row-main'),
                h('strong', '', item.title || t('Untitled')), ' ',
                chip(asText(item.status || 'pending'),
                    item.status === 'approved' ? 'ok' : item.status === 'rejected' ? 'error' : 'warn'),
                h('div', '', item.note || '')),
            add(h('div', 'ss-actions'),
                btn(t('Approve'), () => transition(item, 'approved')),
                btn(t('Request changes'), () => transition(item, 'changes_requested')),
                btn(t('Reject'), () => transition(item, 'rejected'), 'ss-btn ss-btn-danger'))),
    t('Nothing waiting for approval. Add an item below.')));
    const addItem = btn(t('Add for approval'), () => {
        if (!title.value.trim()) { setStatus(status, t('Add a title first.'), true); return; }
        state.approvals.unshift({ id: uid(), title: title.value.trim(),
            note: note.value.trim(), status: 'pending', createdAt: nowIso() });
        saveState(); title.value = ''; note.value = ''; renderList();
        setStatus(status, t('Saved locally as pending. No reviewer was notified — share it yourself.'));
    }, 'ss-btn ss-btn-primary');
    add(panel, card(t('Approvals'),
        h('p', 'ss-muted', t('A local approval checklist on this device. Approving here does not publish or notify anyone.')),
        list),
        card(t('New approval item'),
            add(h('div', 'ss-form'), field(t('Title'), title), field(t('Note / draft'), note)),
            add(h('div', 'ss-actions'), addItem), status));
    renderList();
}

function panelMedia(panel) {
    const status = h('p', 'ss-status'); status.setAttribute('role', 'status');
    const name = textInput('', { placeholder: t('Asset name') });
    const kind = selectInput([['image', 'Image'], ['video', 'Video'],
        ['audio', 'Audio'], ['document', 'Document'], ['other', 'Other']], 'image');
    const note = textInput('', { placeholder: t('Where is it stored? (folder / link / note)') });
    const file = textInput('', { type: 'file' });
    const list = h('div');
    const renderList = () => list.replaceChildren(listRows(state.media, asset =>
        add(h('div', 'ss-row'),
            add(h('div', 'ss-row-main'),
                h('strong', '', asset.name || t('Untitled asset')),
                ` · ${asset.kind || asset.type || ''}${asset.size ? ` · ${Math.round(asset.size / 1024)} KB` : ''}`,
                h('div', 'ss-muted', asset.note || '')),
            btn(t('Delete'), () => {
                state.media = state.media.filter(m => m.id !== asset.id);
                saveState(); renderList();
            }, 'ss-btn ss-btn-danger')),
    t('No media metadata saved yet.')));
    const addAsset = asset => {
        const viaCore = asset.manual ? { ok: false, value: null }
            : callCore(validateMediaAsset, asset);
        const verdict = viaCore.ok ? viaCore.value : null;
        const errors = verdict && typeof verdict === 'object'
            ? (verdict.errors || verdict.reasons || []) : [];
        if (verdict === false || (verdict && (verdict.ok === false || verdict.valid === false))) {
            setStatus(status, `${t('Asset not added')}: ${errors.join('; ') || t('validation failed')}`, true);
            return false;
        }
        state.media.unshift(asset);
        saveState(); renderList();
        return true;
    };
    file.addEventListener('change', () => {
        const picked = file.files?.[0];
        if (!picked) return;
        /* Metadata only: the file itself is never copied into storage. */
        if (addAsset({ id: uid(), name: picked.name, kind: picked.type.split('/')[0] || 'other',
            type: picked.type, size: picked.size,
            note: t('Metadata only — the file stays where it is on your device.'),
            addedAt: nowIso() })) {
            setStatus(status, t('File metadata saved on this device. The file itself was not uploaded or copied.'));
        }
        file.value = '';
    });
    const addManual = btn(t('Add media record'), () => {
        if (!name.value.trim()) { setStatus(status, t('Add an asset name first.'), true); return; }
        if (addAsset({ id: uid(), name: name.value.trim(), kind: kind.value,
            type: kind.value, manual: true, note: note.value.trim(), addedAt: nowIso() })) {
            name.value = ''; note.value = '';
            setStatus(status, t('Media record saved on this device.'));
        }
    }, 'ss-btn ss-btn-primary');
    add(panel, card(t('Media Library'),
        h('p', 'ss-muted', t('Metadata records saved on this device. Files themselves are not uploaded, copied or stored by the studio.')),
        list),
        card(t('Add media'),
            add(h('div', 'ss-form'), field(t('Name'), name), field(t('Type'), kind),
                field(t('Location / note'), note),
                field(t('Or pick a file (metadata only)'), file)),
            add(h('div', 'ss-actions'), addManual), status));
    renderList();
}

const ANALYTICS_FIELDS = ['impressions', 'reach', 'likes', 'comments', 'shares', 'saves', 'clicks', 'followersGained'];
const ANALYTICS_LABELS = { impressions: 'Impressions', reach: 'Reach', likes: 'Likes', comments: 'Comments', shares: 'Shares', saves: 'Saves', clicks: 'Clicks', followersGained: 'Followers gained' };
function panelAnalytics(panel) {
    const status = h('p', 'ss-status'); status.setAttribute('role', 'status');
    const platform = selectInput(platforms().map(p => [p.id, p.label]), 'instagram');
    const date = textInput('', { type: 'date' });
    const source = selectInput([['ACTUAL', 'ACTUAL — numbers I read from the platform'],
        ['ESTIMATED', 'ESTIMATED — my own estimate']], 'ACTUAL');
    const numberInputs = {};
    ANALYTICS_FIELDS.forEach(key => {
        numberInputs[key] = textInput('', { type: 'number', min: '0', step: '1', placeholder: '0' });
    });
    const list = h('div');
    const summary = h('div');
    const renderAll = () => {
        if (!state.analytics.length) {
            list.replaceChildren(emptyState(t('No metrics entered yet. Because no account is connected, live analytics are UNAVAILABLE — enter numbers you read from each platform and they will be labelled ACTUAL (you entered them) or ESTIMATED.')));
            summary.replaceChildren();
            return;
        }
        const table = h('table', 'ss-table');
        const head = h('tr');
        ['Date', 'Platform', 'Source', ...ANALYTICS_FIELDS.map(k => ANALYTICS_LABELS[k]), ''].forEach(label =>
            add(head, h('th', '', label)));
        add(table, add(h('thead'), head));
        const body = h('tbody');
        state.analytics.forEach(row => {
            const tr = h('tr');
            add(tr, h('td', '', row.date || '—'), h('td', '', platformLabel(row.platform)),
                add(h('td'), chip(row.source || 'ACTUAL', row.source === 'ESTIMATED' ? 'warn' : 'ok')),
                ANALYTICS_FIELDS.map(key => h('td', '', asText(row[key] ?? '—'))),
                add(h('td'), btn(t('Delete'), () => {
                    state.analytics = state.analytics.filter(r => r.id !== row.id);
                    saveState(); renderAll();
                }, 'ss-btn ss-btn-danger')));
            add(body, tr);
        });
        add(table, body);
        const unavailable = platforms().filter(p =>
            !state.analytics.some(row => row.platform === p.id));
        list.replaceChildren(add(h('div', 'ss-table-wrap'), table),
            unavailable.length
                ? h('p', 'ss-muted', `${t('UNAVAILABLE (no data entered, no account connected)')}: ${unavailable.map(p => p.label).join(', ')}`)
                : h('p', 'ss-muted', t('Every platform has at least one entered row.')));
        const viaCore = callCore(aggregateAnalytics, state.analytics);
        const totals = {};
        ANALYTICS_FIELDS.forEach(key => {
            totals[key] = state.analytics.reduce((sum, row) => sum + (Number(row[key]) || 0), 0);
        });
        summary.replaceChildren(card(t('Totals from entered rows only'),
            renderValue(viaCore.ok && viaCore.value ? viaCore.value : totals)));
    };
    const addRow = btn(t('Add metrics row'), () => {
        const row = { id: uid(), platform: platform.value, date: date.value,
            source: source.value, enteredAt: nowIso() };
        ANALYTICS_FIELDS.forEach(key => { row[key] = Number(numberInputs[key].value) || 0; });
        state.analytics.unshift(row);
        saveState(); renderAll();
        setStatus(status, `${t('Row saved on this device and labelled')} ${row.source}.`);
    }, 'ss-btn ss-btn-primary');
    add(panel, card(t('Analytics'),
        h('p', 'ss-muted', t('Manual entry only. ACTUAL = numbers you read from the platform yourself. ESTIMATED = your estimate. UNAVAILABLE = no data and no connected account. The studio never invents metrics.')),
        list, summary),
        card(t('Enter metrics'),
            add(h('div', 'ss-form'), field(t('Platform'), platform), field(t('Date'), date),
                field(t('Source label'), source),
                ANALYTICS_FIELDS.map(key => field(ANALYTICS_LABELS[key], numberInputs[key]))),
            add(h('div', 'ss-actions'), addRow), status));
    renderAll();
}

function panelCompetitor(panel) {
    const status = h('p', 'ss-status'); status.setAttribute('role', 'status');
    const name = textInput('', { placeholder: t('Competitor name') });
    const platform = selectInput(platforms().map(p => [p.id, p.label]), 'instagram');
    const followers = textInput('', { type: 'number', min: '0', placeholder: '0' });
    const postsPerWeek = textInput('', { type: 'number', min: '0', step: '0.5', placeholder: '0' });
    const engagement = textInput('', { type: 'number', min: '0', step: '0.1', placeholder: '%' });
    const list = h('div');
    const comparison = h('div');
    const renderAll = () => {
        list.replaceChildren(listRows(state.competitors, row => add(h('div', 'ss-row'),
            add(h('div', 'ss-row-main'),
                h('strong', '', row.name), ` · ${platformLabel(row.platform)} · `,
                `${row.followers} ${t('followers')} · ${row.postsPerWeek} ${t('posts/week')} · ${row.engagementRate}% ${t('engagement')} `,
                chip('ACTUAL — user-entered', 'ok')),
            btn(t('Delete'), () => {
                state.competitors = state.competitors.filter(r => r.id !== row.id);
                saveState(); renderAll();
            }, 'ss-btn ss-btn-danger')),
        t('No competitors entered yet. Add rows with numbers you observed yourself — nothing is fetched automatically.')));
        if (state.competitors.length < 2) { comparison.replaceChildren(); return; }
        const viaCore = callCore(compareCompetitors, state.competitors);
        const sorted = [...state.competitors].sort((a, b) => b.followers - a.followers);
        comparison.replaceChildren(card(t('Comparison (from your entered rows)'),
            renderValue(viaCore.ok && viaCore.value ? viaCore.value : {
                largestAudience: `${sorted[0].name} (${sorted[0].followers} followers)`,
                mostFrequent: [...state.competitors].sort((a, b) => b.postsPerWeek - a.postsPerWeek)[0].name,
                highestEngagement: [...state.competitors].sort((a, b) => b.engagementRate - a.engagementRate)[0].name
            })));
    };
    const addRow = btn(t('Add competitor'), () => {
        if (!name.value.trim()) { setStatus(status, t('Add a competitor name first.'), true); return; }
        state.competitors.unshift({
            id: uid(), name: name.value.trim(), platform: platform.value,
            followers: Number(followers.value) || 0,
            postsPerWeek: Number(postsPerWeek.value) || 0,
            engagementRate: Number(engagement.value) || 0,
            source: 'ACTUAL', enteredAt: nowIso()
        });
        saveState(); name.value = ''; renderAll();
        setStatus(status, t('Competitor row saved on this device.'));
    }, 'ss-btn ss-btn-primary');
    add(panel, card(t('Competitor'),
        h('p', 'ss-muted', t('User-entered rows only. The studio does not scrape or fetch competitor data.')),
        list, comparison),
        card(t('Add competitor row'),
            add(h('div', 'ss-form'), field(t('Name'), name), field(t('Platform'), platform),
                field(t('Followers'), followers), field(t('Posts per week'), postsPerWeek),
                field(t('Engagement rate %'), engagement)),
            add(h('div', 'ss-actions'), addRow), status));
    renderAll();
}

function panelInbox(panel) {
    const status = h('p', 'ss-status'); status.setAttribute('role', 'status');
    const comment = textArea('', 4, { placeholder: t('Paste a comment or message you received') });
    const tone = selectInput([['friendly', 'Friendly'], ['professional', 'Professional'],
        ['grateful', 'Grateful'], ['calm', 'Calm / de-escalating']], 'friendly');
    const output = h('div');
    const suggest = btn(t('Suggest replies (free, on-device)'), () => {
        const text = comment.value.trim();
        if (!text) { setStatus(status, t('Paste a comment first.'), true); return; }
        const viaCore = callCore(replySuggestions, text, { tone: tone.value });
        const alt = viaCore.ok ? null : callCore(replySuggestions, { comment: text, tone: tone.value });
        let suggestions = asArray(viaCore.ok ? viaCore.value : alt?.value,
            ['suggestions', 'replies', 'items'])
            .map(s => (typeof s === 'string' ? s : asText(s.text || s.reply || s.body)))
            .filter(Boolean);
        if (!suggestions.length) {
            suggestions = [
                'Thank you for your comment — we appreciate you taking the time to share this.',
                'Great point. We will look into it and follow up here.',
                'Thanks for reaching out. Could you share a little more detail so we can help properly?'
            ];
        }
        state.inbox.unshift({ id: uid(), comment: text, tone: tone.value,
            suggestions, savedAt: nowIso() });
        saveState();
        output.replaceChildren(card(t('Reply suggestions — copy and send them yourself'),
            add(h('div', 'ss-grid'), suggestions.map(s => card(null,
                h('p', '', s),
                add(h('div', 'ss-actions'), btn(t('Copy reply'), () => copyText(s, status))))))));
        setStatus(status, t('Suggestions ready. Nothing was sent — no inbox is connected.'));
    }, 'ss-btn ss-btn-primary');
    add(panel, card(t('Inbox'),
        h('p', 'ss-muted', t('No social inbox is connected. Paste a comment here to draft replies, then send the reply yourself on the platform.')),
        add(h('div', 'ss-form'), field(t('Comment / message'), comment), field(t('Reply tone'), tone)),
        add(h('div', 'ss-actions'), suggest), status),
        output,
        state.inbox.length
            ? card(t('Saved comment drafts'), add(h('ul', 'ss-list'),
                state.inbox.slice(0, 10).map(item => h('li', '', item.comment))))
            : emptyState(t('No saved comment drafts yet.')));
}

function panelRecommendations(panel) {
    const output = h('div');
    const hasData = state.analytics.length || state.competitors.length
        || state.campaigns.length || state.drafts.length;
    const render = () => {
        if (!hasData) {
            output.replaceChildren(emptyState(t('No recommendations yet — and none will be invented. Enter analytics or competitor rows first; recommendations are built only from data you entered on this device.')));
            return;
        }
        const viaCore = callCore(buildRecommendations, state.analytics);
        const result = viaCore.ok ? viaCore.value : null;
        const items = asArray(result, ['recommendations', 'items', 'actions']);
        output.replaceChildren(card(t('Recommendations from your entered data'),
            items.length ? renderValue(items)
                : h('p', 'ss-muted', asText(result?.reason)
                    || t('Your entered data does not support a specific recommendation yet. Add more analytics rows (with dates) so trends can be compared.'))));
    };
    add(panel, card(t('Recommendations'),
        h('p', 'ss-muted', t('Built only from analytics, competitor, campaign and draft data saved on this device.')),
        add(h('div', 'ss-actions'), btn(t('Refresh recommendations'), render, 'ss-btn ss-btn-primary'))),
        output);
    render();
}

function panelAccounts(panel) {
    const cards = providers().map(provider => {
        const url = authorizeUrlFor(provider);
        const connect = btn(t('Connect'), null, 'ss-btn');
        connect.disabled = true;
        connect.setAttribute('aria-disabled', 'true');
        connect.title = `${t('Not connected')}. ${provider.requirement}`;
        connect.setAttribute('aria-label',
            `${t('Connect')} ${provider.label} — ${t('disabled')}: ${provider.requirement}`);
        return card(provider.label,
            add(h('div', 'ss-actions'), chip('BLOCKED', 'blocked'), ' ', chip(t('not connected'))),
            h('p', 'ss-muted', `${t('Requirement')}: ${provider.requirement}`),
            h('p', 'ss-muted', url
                ? t('An authorize URL could be built, but connection stays disabled until the requirement above is approved.')
                : t('No approved app / client ID exists yet, so there is nothing honest to connect to.')),
            add(h('div', 'ss-actions'), connect));
    });
    add(panel,
        h('p', 'ss-muted', t('No social account is connected to JEVEXA yet. Every provider below is BLOCKED on an external approval — the exact requirement is named on each card. Connect buttons stay disabled until that approval exists; the studio will never fake a connection.')),
        add(h('div', 'ss-grid'), cards));
}

function makePublishJob(input) {
    const viaCore = callCore(createPublishJob, {
        ...input, content: input.text, status: 'queued', connected: false,
        scheduledAt: input.scheduledFor
            ? `${input.scheduledFor}T${input.scheduledTime || '09:00'}` : null
    });
    const job = viaCore.ok && viaCore.value && typeof viaCore.value === 'object'
        ? { ...input, ...viaCore.value } : { ...input };
    job.id = job.id || uid();
    job.platform = job.platform || input.platform;
    job.text = job.text || input.text;
    /* Local truth, whatever the core returned: no account is connected, so
       a job can only wait. It is never marked sent. */
    job.status = QUEUED_LABEL;
    job.createdAt = job.createdAt || nowIso();
    return job;
}
function panelQueue(panel) {
    const status = h('p', 'ss-status'); status.setAttribute('role', 'status');
    const platform = selectInput(platforms().map(p => [p.id, p.label]), 'linkedin');
    const date = textInput('', { type: 'date' });
    const time = textInput('', { type: 'time' });
    const text = textArea('', 4, { placeholder: t('Post text to queue') });
    const list = h('div');
    const renderList = () => list.replaceChildren(listRows(state.jobs, job =>
        add(h('div', 'ss-row'),
            add(h('div', 'ss-row-main'),
                h('strong', '', platformLabel(job.platform)), ' ',
                chip(QUEUED_LABEL, 'warn'),
                h('div', '', job.text || ''),
                h('div', 'ss-muted', `${job.scheduledFor || t('No date')} ${job.scheduledTime || ''}`)),
            btn(t('Cancel job'), () => {
                const viaCore = callCore(transitionPublishJob, job, 'cancelled');
                const next = viaCore.ok && viaCore.value && typeof viaCore.value === 'object'
                    ? { ...job, ...viaCore.value } : { ...job };
                next.status = 'cancelled (local)';
                state.jobs = state.jobs.map(j => (j.id === job.id ? next : j));
                saveState(); renderList();
                setStatus(status, t('Job cancelled locally. Nothing had been sent anywhere.'));
            }, 'ss-btn ss-btn-danger')),
    t('The publishing queue is empty. Queue a post below — it will wait locally until an account is genuinely connected.')));
    const queue = btn(t('Queue post'), () => {
        if (!text.value.trim()) { setStatus(status, t('Add the post text first.'), true); return; }
        state.jobs.unshift(makePublishJob({
            platform: platform.value, text: text.value.trim(),
            scheduledFor: date.value, scheduledTime: time.value
        }));
        saveState(); text.value = ''; renderList();
        setStatus(status, `${t('Queued locally')}: ${QUEUED_LABEL}. ${t('Nothing was posted.')}`);
    }, 'ss-btn ss-btn-primary');
    add(panel, card(t('Publishing Queue'),
        h('p', 'ss-muted', t('Scheduling here creates a local job only. Because no account is connected, every job stays "queued — waiting for connected account" and is never shown as sent. Copy the text and post it yourself, or wait until a provider approval clears (see Accounts).')),
        list),
        card(t('Queue a post'),
            add(h('div', 'ss-form'), field(t('Platform'), platform), field(t('Date'), date),
                field(t('Time'), time), field(t('Post text'), text)),
            add(h('div', 'ss-actions'), queue), status));
    renderList();
}

function studioCsv() {
    const rows = [
        ...state.drafts.map(d => ({ type: 'draft', date: asText(d.createdAt).slice(0, 10),
            platform: '', title: d.topic, status: 'saved on this device' })),
        ...state.campaigns.map(c => ({ type: 'campaign', date: c.startDate || '',
            platform: '', title: c.name, status: c.status || 'planned' })),
        ...state.calendarExtras.map(e => ({ type: 'calendar', date: e.scheduledFor || '',
            platform: e.platform, title: e.content || '', status: e.status || 'Draft' })),
        ...state.jobs.map(j => ({ type: 'publish-job', date: j.scheduledFor || '',
            platform: j.platform, title: j.text || '', status: j.status })),
        ...state.analytics.map(a => ({ type: 'analytics', date: a.date || '',
            platform: a.platform, title: `impressions ${a.impressions}`, status: a.source }))
    ];
    const viaCore = callCore(reportToCsv, rows);
    if (viaCore.ok && typeof viaCore.value === 'string' && viaCore.value.includes(',')) {
        return viaCore.value;
    }
    const esc = v => `"${asText(v).replace(/"/g, '""')}"`;
    return ['type,date,platform,title,status',
        ...rows.map(r => [r.type, r.date, r.platform, r.title, r.status].map(esc).join(','))]
        .join('\n');
}
function panelReports(panel) {
    const status = h('p', 'ss-status'); status.setAttribute('role', 'status');
    const importFile = textInput('', { type: 'file', accept: 'application/json,.json' });
    importFile.addEventListener('change', async () => {
        const picked = importFile.files?.[0];
        if (!picked) return;
        try {
            const raw = await picked.text();
            const viaCore = callCore(parseStudioState, raw);
            const parsed = viaCore.ok && viaCore.value && typeof viaCore.value === 'object'
                ? (viaCore.value.data || viaCore.value.state || viaCore.value) : JSON.parse(raw);
            state = normalizeState(parsed);
            lastVariants = [];
            saveState();
            renderStudio();
            setStatus(status, t('Studio data imported and saved on this device.'));
        } catch (_) {
            setStatus(status, t('Import failed — that file is not a valid studio JSON export.'), true);
        }
        importFile.value = '';
    });
    add(panel, card(t('Reports'),
        h('p', 'ss-muted', t('Exports contain only your studio data saved on this device.')),
        renderValue({
            drafts: state.drafts.length, designs: state.designs.length,
            carousels: state.carousels.length, videoScripts: state.videos.length,
            campaigns: state.campaigns.length, calendarEntries: state.calendarExtras.length,
            mediaRecords: state.media.length, analyticsRows: state.analytics.length,
            competitorRows: state.competitors.length, publishingJobs: state.jobs.length,
            connectedAccounts: 0
        }),
        add(h('div', 'ss-actions'),
            btn(t('Download report (CSV)'), () => {
                downloadText('jevexa-social-studio-report.csv', studioCsv(), 'text/csv;charset=utf-8');
                setStatus(status, t('CSV report downloaded.'));
            }, 'ss-btn ss-btn-primary'),
            btn(t('Download studio data (JSON)'), () => {
                const viaCore = callCore(serializeStudioState, state);
                downloadText('jevexa-social-studio-data.json',
                    viaCore.ok && typeof viaCore.value === 'string'
                        ? viaCore.value : JSON.stringify(state, null, 2),
                    'application/json');
                setStatus(status, t('JSON export downloaded. Keep it private — it is your studio data.'));
            })),
        add(h('div', 'ss-form'), field(t('Import studio JSON (replaces current studio data)'), importFile)),
        status));
}

const PANELS = {
    dashboard: panelDashboard, strategist: panelStrategist, content: panelContent,
    brand: panelBrand, design: panelDesign, carousel: panelCarousel,
    video: panelVideo, calendar: panelCalendar, campaigns: panelCampaigns,
    approvals: panelApprovals, media: panelMedia, analytics: panelAnalytics,
    competitor: panelCompetitor, inbox: panelInbox,
    recommendations: panelRecommendations, accounts: panelAccounts,
    queue: panelQueue, reports: panelReports
};

/* ----------------------------------------------------------------- shell */
function renderStudio() {
    if (!mountedRoot) return;
    revokeBlobUrls();
    const tabsEl = mountedRoot.querySelector('.ss-tabs');
    const panelEl = mountedRoot.querySelector('.ss-panel');
    if (!tabsEl || !panelEl) return;
    tabsEl.replaceChildren(...SOCIAL_STUDIO_TABS.map(([id, label]) => {
        const tab = btn(t(label), () => { activeTab = id; renderStudio(); }, 'ss-tab');
        tab.id = `ss-tab-${id}`;
        tab.setAttribute('role', 'tab');
        tab.setAttribute('aria-selected', id === activeTab ? 'true' : 'false');
        tab.setAttribute('aria-controls', 'ss-panel');
        tab.tabIndex = id === activeTab ? 0 : -1;
        return tab;
    }));
    panelEl.id = 'ss-panel';
    panelEl.setAttribute('role', 'tabpanel');
    panelEl.setAttribute('aria-labelledby', `ss-tab-${activeTab}`);
    panelEl.replaceChildren();
    (PANELS[activeTab] || panelDashboard)(panelEl);
}
function onTabsKeydown(event) {
    const ids = SOCIAL_STUDIO_TABS.map(([id]) => id);
    const index = ids.indexOf(activeTab);
    let next = null;
    if (event.key === 'ArrowRight') next = ids[(index + 1) % ids.length];
    else if (event.key === 'ArrowLeft') next = ids[(index - 1 + ids.length) % ids.length];
    else if (event.key === 'Home') next = ids[0];
    else if (event.key === 'End') next = ids[ids.length - 1];
    if (!next) return;
    event.preventDefault();
    gotoTab(next);
}

/**
 * Mount the Social Studio inside the Social Media Assistant workspace.
 * Idempotent: calling it again returns the existing section.
 * @returns {HTMLElement|null} the studio section, or null if the workspace
 *   is not in the DOM yet (it retries once on DOMContentLoaded).
 */
export function initSocialStudio() {
    if (typeof document === 'undefined') return null;
    const existing = document.getElementById('socialStudio');
    if (existing) { mountedRoot = existing; return existing; }

    const host = document.querySelector('#socialWorkspace .workspace-content-scroll')
        || document.getElementById('socialTool')
        || document.getElementById('socialWorkspace');
    if (!host) {
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', () => initSocialStudio(), { once: true });
        }
        return null;
    }

    workspaceOwner = window.JEVEXA_WORKSPACE_OWNER?.() || 'guest';
    state = loadState();

    if (!document.getElementById('socialStudioStyles')) {
        const style = h('style');
        style.id = 'socialStudioStyles';
        style.textContent = STUDIO_CSS;
        document.head.appendChild(style);
    }

    const root = h('section');
    root.id = 'socialStudio';
    root.setAttribute('aria-label', t('Social Studio'));
    const shell = h('div', 'ss-shell');
    const title = h('h3', 'ss-title');
    add(title, 'JEVEXA ', add(h('span', 'ss-grad'), t('Social Studio')));
    const head = add(h('div', 'ss-head'),
        add(h('div'), title,
            h('p', 'ss-subtitle', t('Plan, write, design and queue social content locally. Direct publishing is not connected yet — Accounts shows exactly what each provider still requires.'))),
        h('span', 'ss-saved', t('Saved on this device')));
    const tabs = h('div', 'ss-tabs');
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', t('Social Studio modules'));
    tabs.addEventListener('keydown', onTabsKeydown);
    const panel = h('div', 'ss-panel');
    add(shell, head, tabs, panel);
    add(root, shell);
    host.appendChild(root);
    mountedRoot = root;
    renderStudio();

    if (!authListenerBound) {
        authListenerBound = true;
        window.addEventListener('jevexa:auth-changed', event => {
            const next = event.detail?.user?.id || 'guest';
            if (next === workspaceOwner) return;
            if (next === 'guest') {
                /* Logout: erase the previous user's studio data from this
                   device, matching social.js shared-device privacy. */
                try { localStorage.removeItem(scopedKey()); } catch (_) { /* ignore */ }
            }
            workspaceOwner = next;
            state = loadState();
            lastVariants = [];
            renderStudio();
        });
    }
    return root;
}

export default initSocialStudio;
