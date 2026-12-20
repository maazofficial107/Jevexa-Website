// One delegated handler also covers the dynamically opened Credits panel.
document.addEventListener('click', event => {
    const link = event.target.closest?.('[data-boost]');
    if (!link || window.JEVEXA_SUPABASE_CONFIG?.boostPacks?.includes(link.dataset.boost)) return;
    event.preventDefault();
    const toast = link.closest('.boost-packs')?.querySelector('.boost-toast');
    if (!toast) return;
    toast.textContent = 'This Boost pack is coming soon.';
    toast.hidden = false;
    link.after(toast);
    clearTimeout(toast.hideTimer);
    toast.hideTimer = setTimeout(() => { toast.hidden = true; }, 3500);
});
