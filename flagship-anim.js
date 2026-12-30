/*
 * JEVEXA flagship homepage animations (vanilla JS, no dependencies).
 * Minified by esbuild (target es2020) to assets/js/flagship-anim.min.js, loaded defer.
 *
 * CSS contract (flagship-anim.css):
 *   html.jv-anim-ready [data-jv-reveal]  -> hidden pre-reveal state
 *   [data-jv-reveal].jv-revealed         -> visible (transition uses --jv-delay)
 *   .tool-launcher-card / .flagship-preview spotlight via --jv-mx / --jv-my (%)
 *   .flagship-preview tilt via --jv-rx / --jv-ry (deg)
 *   html.jv-anim-paused                  -> heavy animations paused (tab hidden)
 *
 * Safety: content is only hidden (jv-anim-ready) when IntersectionObserver
 * exists and the user has not requested reduced motion. In every other case
 * elements are revealed immediately, so nothing can stay invisible.
 */
(function () {
  'use strict';

  if (window.__jvAnimInit) return;
  window.__jvAnimInit = true;

  var root = document.documentElement;
  var REDUCED = '(prefers-reduced-motion: reduce)';
  var FINE_POINTER = '(hover: hover) and (pointer: fine)';
  var MAX_DELAY = 600; // ms cap for any reveal stagger
  var STEP_DELAY = 70; // ms per index step within a parent
  var MAX_TILT = 4; // degrees, each axis

  function matches(query) {
    return typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
  }

  function revealAll(elements) {
    elements.forEach(function (el) {
      el.classList.add('jv-revealed');
    });
  }

  /* Parse data-jv-delay: "120", "120ms" or "0.12s" -> milliseconds (capped). */
  function parseDelay(raw) {
    if (raw == null || raw === '') return null;
    var value = parseFloat(raw);
    if (!isFinite(value) || value < 0) return null;
    if (/s$/i.test(raw.trim()) && !/ms$/i.test(raw.trim())) value *= 1000;
    return Math.min(Math.round(value), MAX_DELAY);
  }

  /* Stagger: explicit data-jv-delay wins, else index among reveal siblings. */
  function applyDelay(el) {
    var delay = parseDelay(el.getAttribute('data-jv-delay'));
    if (delay === null) {
      var parent = el.parentElement;
      var index = 0;
      if (parent) {
        var siblings = parent.querySelectorAll(':scope > [data-jv-reveal]');
        for (var i = 0; i < siblings.length; i++) {
          if (siblings[i] === el) { index = i; break; }
        }
      }
      delay = Math.min(index * STEP_DELAY, MAX_DELAY);
    }
    el.style.setProperty('--jv-delay', delay + 'ms');
  }

  function initReveal() {
    // Auto-tag flagship blocks for stagger reveal. Tagging happens in JS
    // only, so no-JS visitors always see content (no hidden markup state).
    document.querySelectorAll(
      '.tool-launcher-card, .step, .price-card, .faq-item, .jv-auto-node, .hero-stats .stat, .showcase-card, .about-card, .guide-card-mini'
    ).forEach(function (el) {
      if (!el.hasAttribute('data-jv-reveal')) el.setAttribute('data-jv-reveal', '');
    });
    var elements = Array.prototype.slice.call(
      document.querySelectorAll('[data-jv-reveal]')
    );
    if (!elements.length) return;

    if (matches(REDUCED) || typeof window.IntersectionObserver !== 'function') {
      revealAll(elements); // leave visible; never add jv-anim-ready
      return;
    }

    elements.forEach(applyDelay);
    root.classList.add('jv-anim-ready');

    var observer = new window.IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        // Reveal at ~12% visible; also reveal very tall elements that can
        // never reach 12% of their own height within one viewport.
        var tall = entry.boundingClientRect.height > window.innerHeight;
        if (entry.intersectionRatio >= 0.12 || tall) {
          entry.target.classList.add('jv-revealed');
          observer.unobserve(entry.target);
        }
      });
    }, { threshold: 0, rootMargin: '0px 0px 120px 0px' });

    elements.forEach(function (el) {
      if (!el.classList.contains('jv-revealed')) observer.observe(el);
    });
    // Anchor jump / fast scroll sweep: at-or-above viewport = visible.
    var sweep = function () {
      elements.forEach(function (el) {
        if (!el.classList.contains('jv-revealed') &&
            el.getBoundingClientRect().top < window.innerHeight + 120) {
          el.classList.add('jv-revealed');
          observer.unobserve(el);
        }
      });
    };
    window.addEventListener('hashchange', sweep);
    window.addEventListener('scroll', sweep, { passive: true });

    // If the user enables reduced motion mid-session, show everything.
    if (typeof window.matchMedia === 'function') {
      var mq = window.matchMedia(REDUCED);
      var onChange = function (event) {
        if (!event.matches) return;
        observer.disconnect();
        root.classList.remove('jv-anim-ready');
        revealAll(elements);
      };
      if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onChange);
      else if (typeof mq.addListener === 'function') mq.addListener(onChange);
    }
  }

  /*
   * Pointer spotlight (--jv-mx/--jv-my) on cards + preview, and tilt
   * (--jv-rx/--jv-ry, max ~4deg) on the preview only. Fine pointers only,
   * so touch/mobile and reduced-motion users get no pointer effects.
   * Updates are coalesced through requestAnimationFrame.
   */
  function initPointer() {
    if (matches(REDUCED) || !matches(FINE_POINTER)) return;

    var targets = document.querySelectorAll(
      '.tool-launcher-card, .flagship-preview, #how .step, .showcase-card, .about-card, .guide-card-mini, .login-feature, .info-item'
    );
    targets.forEach(function (el) {
      var tilt = el.classList.contains('flagship-preview');
      var frame = 0;
      var lastX = 0;
      var lastY = 0;

      function update() {
        frame = 0;
        var rect = el.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        var x = Math.min(1, Math.max(0, (lastX - rect.left) / rect.width));
        var y = Math.min(1, Math.max(0, (lastY - rect.top) / rect.height));
        el.style.setProperty('--jv-mx', (x * 100).toFixed(1) + '%');
        el.style.setProperty('--jv-my', (y * 100).toFixed(1) + '%');
        if (tilt) {
          el.style.setProperty('--jv-rx', ((0.5 - y) * MAX_TILT * 2).toFixed(2) + 'deg');
          el.style.setProperty('--jv-ry', ((x - 0.5) * MAX_TILT * 2).toFixed(2) + 'deg');
        }
      }

      el.addEventListener('pointermove', function (event) {
        if (event.pointerType && event.pointerType !== 'mouse' && event.pointerType !== 'pen') return;
        lastX = event.clientX;
        lastY = event.clientY;
        if (!frame) frame = window.requestAnimationFrame(update);
      }, { passive: true });

      el.addEventListener('pointerleave', function () {
        if (frame) window.cancelAnimationFrame(frame);
        frame = 0;
        el.style.removeProperty('--jv-mx');
        el.style.removeProperty('--jv-my');
        if (tilt) {
          el.style.setProperty('--jv-rx', '0deg');
          el.style.setProperty('--jv-ry', '0deg');
        }
      }, { passive: true });
    });
  }

  /*
   * Pricing toggle label sync. script.js already does this in
   * syncPricingDisplay() (change + input + label clicks); this handler only
   * re-applies the same state from `checked`, so it is idempotent and can
   * never fight or double-toggle the existing code. It also keeps labels
   * correct on any page that loads this file without script.js.
   */
  function initPricingToggle() {
    var toggle = document.getElementById('billingToggle');
    if (!toggle) return;
    var monthly = document.getElementById('monthlyToggleLabel');
    var annual = document.getElementById('annualToggleLabel');

    function sync() {
      var yearly = Boolean(toggle.checked);
      toggle.setAttribute('aria-checked', String(yearly));
      if (monthly) monthly.classList.toggle('active', !yearly);
      if (annual) annual.classList.toggle('active', yearly);
    }

    // Pricing toggle state is owned by script.js; sync labels once here.
    sync();
  }

  /* Pause heavy CSS animations while the tab is hidden. */
  function initVisibility() {
    function sync() {
      root.classList.toggle('jv-anim-paused', Boolean(document.hidden));
    }
    document.addEventListener('visibilitychange', sync);
    sync();
  }

  /* Pause decorative animations in sections that are offscreen so they
     never compete with scrolling paint. Sections start visible (no class)
     and only pause once the observer reports them outside the viewport
     margin, so first paint is never affected. */
  function initOffscreenPause() {
    if (typeof window.IntersectionObserver !== 'function') return;
    var blocks = document.querySelectorAll('section, footer, .flagship-trust-strip');
    if (!blocks.length) return;
    var observer = new window.IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        entry.target.classList.toggle('jv-offscreen', !entry.isIntersecting);
      });
    }, { rootMargin: '240px 0px 240px 0px' });
    blocks.forEach(function (el) { observer.observe(el); });
  }

  function init() {
    try {
      initReveal();
      initPointer();
      initPricingToggle();
      initVisibility();
      initOffscreenPause();
    } catch (err) {
      // Never leave content hidden because of an animation error.
      root.classList.remove('jv-anim-ready');
      revealAll(Array.prototype.slice.call(
        document.querySelectorAll('[data-jv-reveal]')
      ));
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }

  var scrollTimer=0,scrollTick=false;
  var reducedMotion=window.matchMedia&&window.matchMedia(REDUCED).matches;
  function setSmilPaused(paused){
    document.querySelectorAll('svg').forEach(function(s){
      try{ if(paused||reducedMotion){s.pauseAnimations&&s.pauseAnimations();}else{s.unpauseAnimations&&s.unpauseAnimations();} }catch(e){}
    });
  }
  if(reducedMotion) setSmilPaused(true);
  // r147 smoothness: capture phase so inner workspace/chat scrollers
  // (scroll does not bubble) also trigger the is-scrolling pause state.
  window.addEventListener('scroll',function(){
    if(!scrollTick){scrollTick=true;requestAnimationFrame(function(){scrollTick=false;root.classList.add('is-scrolling');setSmilPaused(true);});}
    clearTimeout(scrollTimer);scrollTimer=setTimeout(function(){root.classList.remove('is-scrolling');setSmilPaused(false);},140);
  },{passive:true,capture:true});
})();

/* r76: samples filter tabs (homepage). Cards are crawlable HTML; this only
   toggles visibility, so no-JS visitors still see all 10 samples. */
(function () {
  'use strict';
  function initSampleFilter() {
    var tabs = Array.prototype.slice.call(document.querySelectorAll('[data-sample-filter]'));
    var cards = Array.prototype.slice.call(document.querySelectorAll('.jv-sample-card'));
    var status = document.querySelector('.jv-sample-status');
    if (!tabs.length || !cards.length) return;
    tabs.forEach(function (tab) {
      tab.addEventListener('click', function () {
        var filter = tab.getAttribute('data-sample-filter');
        var shown = 0;
        tabs.forEach(function (other) {
          var active = other === tab;
          other.classList.toggle('is-active', active);
          other.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
        cards.forEach(function (card) {
          var show = filter === 'All' || card.getAttribute('data-sample-category') === filter;
          card.hidden = !show;
          if (show) shown += 1;
        });
        if (status) {
          status.textContent = filter === 'All'
            ? 'Showing all 10 tool samples.'
            : 'Showing ' + shown + ' ' + filter + ' tool samples.';
        }
      });
    });
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initSampleFilter, { once: true });
  } else {
    initSampleFilter();
  }
})();
