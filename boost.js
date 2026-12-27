// One delegated handler also covers the dynamically opened Credits panel.
// r98n: a pack missing from config.boostPacks is NOT proof it is unavailable
// (cold isolate / no env pins) — checkout resolves packs from the Polar
// catalog server-side. Only block the click when card checkout itself is
// off; otherwise let it through and let checkout answer honestly.
document.addEventListener('click', event => {
    const link = event.target.closest?.('[data-boost]');
    if (!link) return;
    const cfg = window.JEVEXA_SUPABASE_CONFIG || {};
    if (cfg.boostPacks?.includes(link.dataset.boost)) return;
    if (cfg.cardCheckoutAvailable === true && cfg.paymentsPaused === false) return;
    event.preventDefault();
    const toast = link.closest('.boost-packs')?.querySelector('.boost-toast');
    if (!toast) return;
    toast.textContent = 'This Boost pack is not available for purchase right now. Your current plan and credits are unchanged — contact support@jevexaai.com for help.';
    toast.hidden = false;
    link.after(toast);
    clearTimeout(toast.hideTimer);
    toast.hideTimer = setTimeout(() => { toast.hidden = true; }, 3500);
});
