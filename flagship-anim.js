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
    var sweepTick = false;
    var sweepThrottled = function () {
      if (sweepTick) return; sweepTick = true;
      requestAnimationFrame(function () { sweepTick = false; sweep(); });
    };
    window.addEventListener('hashchange', sweep);
    window.addEventListener('scroll', sweepThrottled, { passive: true });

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

/* V16 live workspace hero demo (r173): illustrative, no credits charged. */
(function(){var panel=document.getElementById('jv16Panel');if(!panel)return;
var SVC=[{"ic": "💬", "name": "AI Chat", "c": "#8b6cff", "k": "guest", "p": "My shop gets 20 orders a day and I forget follow-ups. Plan my week so nothing slips.", "lines": ["<b>Your week, sorted:</b>", "Mon — confirm all 20 orders + payment check", "Tue — supplier calls before noon", "Wed — follow-up day: 6 old leads, drafts ready", "Fri 10am — launch post, replies 12–2pm", "✓ Nothing slips. Want this as a daily reminder?"], "cost": 5}, {"ic": "✎", "name": "Content Generation", "c": "#ec4899", "k": "guest", "p": "Write a launch post for my new running shoes — Rs 2,500, cash on delivery, sizes 40–45.", "lines": ["<b>“Your feet will thank you 👟</b>", "New running shoes just landed — light, soft, all-day comfort.", "<b>Rs 2,500 only</b> · Sizes 40–45 · Cash on delivery", "Tap “Order” before your size sells out!”", "✓ Price, sizes, COD — all exact. Ready to post."], "cost": 4}, {"ic": "▤", "name": "Document OCR", "c": "#38bdf8", "k": "guest", "p": "Here is a supplier invoice photo. Extract everything and check if the total is honest.", "lines": ["<b>12 items extracted</b> — names, qty, rates", "Subtotal Rs 48,250 + tax Rs 8,685", "= <b>Rs 56,935</b> — matches printed total exactly", "✓ No hidden charges. CSV file ready to download."], "cost": 4}, {"ic": "#", "name": "Social Media", "c": "#f59e0b", "k": "guest", "p": "I run a clothing shop. Give me 7 days of posts that actually bring customers.", "lines": ["<b>7-day calendar ready:</b>", "Mon — “3 outfits, 1 budget” reel hook", "Wed — customer photo + price reveal", "Fri — weekend sale countdown", "Sun — poll: “Which colour wins?”", "✓ Captions + hashtags done. You review, you post."], "cost": 6}, {"ic": "↗", "name": "Business Analytics", "c": "#34d399", "k": "guest", "p": "I buy at Rs 700, sell at Rs 1,000, and sell 40 a week. Am I actually making money?", "lines": ["Profit per sale: <b>Rs 300</b> (margin 30%)", "Weekly profit: 40 × 300 = <b>Rs 12,000</b>", "Monthly: ≈ <b>Rs 52,000</b> before expenses", "Formula shown openly — nothing hidden ✓"], "cost": 2}, {"ic": "▦", "name": "Data Management", "c": "#22d3ee", "k": "guest", "p": "My customer list is a mess — wrong number formats, duplicates everywhere. Fix it.", "lines": ["<b>Cleaned:</b> 312 contacts checked", "✓ 286 numbers fixed to +92 format", "✓ 26 duplicates merged, none lost", "✓ Dates standardised, cities sorted", "Clean list ready to use."], "cost": 3}, {"ic": "👥", "name": "Team Admin", "c": "#a78bfa", "k": "acct", "p": "Add Sara as Member and Ali as Viewer — Ali must never edit anything.", "lines": ["<b>Invites created:</b> Sara (Member), Ali (Viewer)", "Copy-link invites — send on WhatsApp", "Viewer role enforced on the server:", "Ali can see, <b>never edit</b> ✓"], "cost": 2}, {"ic": "⚡", "name": "Workflow Automation", "c": "#facc15", "k": "acct", "p": "Every new order should auto-create a summary and a follow-up draft. Set it up.", "lines": ["<b>Workflow saved:</b>", "New order → summary → follow-up draft", "Credit estimate shown before it runs", "Every run logged — you approve before sending ✓"], "cost": 8}, {"ic": "▣", "name": "Mini CRM", "c": "#fb7185", "k": "acct", "p": "Who needs my attention today? I don't want to lose any client.", "lines": ["<b>3 clients need you today:</b>", "🔥 Ahmed — quote sent 2 days ago", "💰 Fatima — payment due today", "✨ Bilal — new lead, first reply pending", "Follow-up drafts ready for all three ✓"], "cost": 3}, {"ic": "✉", "name": "Email & Outreach", "c": "#60a5fa", "k": "acct", "p": "Write outreach emails for shop owners — polite, not spammy, in 3 steps.", "lines": ["<b>3-step sequence drafted:</b>", "1️⃣ Intro — who you are, one clear benefit", "2️⃣ Value — a result they care about", "3️⃣ Gentle reminder — short, respectful", "Drafts only. You approve, you send ✓"], "cost": 6}];
var chips=[].slice.call(document.querySelectorAll('[data-jv16-svc]'));
var tile=document.getElementById('jv16Tile'),nameEl=document.getElementById('jv16Name'),kind=document.getElementById('jv16Kind'),
promptEl=document.getElementById('jv16Prompt'),result=document.getElementById('jv16Result'),receipt=document.getElementById('jv16Receipt'),
walletEl=document.getElementById('jv16Wallet'),bar=document.getElementById('jv16Bar');
var idx=0,wallet=100,t1=null,t2=null,visible=true;
var reduced=window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;
function play(i){clearTimeout(t1);clearTimeout(t2);var s=SVC[i%SVC.length];idx=i;
chips.forEach(function(c,j){var on=j===i%SVC.length;c.classList.toggle('on',on);c.setAttribute('aria-pressed',on?'true':'false');});
tile.textContent=s.ic;tile.style.background=s.c;nameEl.textContent=s.name;
kind.textContent=s.k==='guest'?'GUEST OPEN — TRY NOW':'FREE ACCOUNT SERVICE';
kind.style.color=s.k==='guest'?'#34d399':'#fbbf24';promptEl.textContent=s.p;
receipt.textContent='Jevexa is working…';
bar.style.transition='none';bar.style.width='0';
requestAnimationFrame(function(){bar.style.transition='width 3.4s linear';bar.style.width='100%';});
if(reduced){result.innerHTML=s.lines.map(function(l){return '<div class="jv16-rline">'+l+'</div>';}).join('');
receipt.textContent='✓ Done in seconds · '+s.cost+' credits used · '+wallet+' remaining';return;}
result.innerHTML='<span class="jv16-thinking">✦ Jevexa is thinking…</span>';var li=0;
function show(){if(li===0)result.innerHTML='';
if(li<s.lines.length){var d=document.createElement('div');d.className='jv16-rline';d.innerHTML=s.lines[li];result.appendChild(d);li++;t1=setTimeout(show,520);}
else{wallet=Math.max(0,wallet-s.cost);if(wallet<=0)wallet=100;walletEl.textContent=wallet;
receipt.textContent='✓ Done in seconds · '+s.cost+' credits used · '+wallet+' remaining';
if(visible&&!document.hidden)t2=setTimeout(function(){play(idx+1);},3200);}}
t1=setTimeout(show,750);}
chips.forEach(function(c,j){c.addEventListener('click',function(){play(j);});});
if('IntersectionObserver' in window){new IntersectionObserver(function(e){visible=e[0].isIntersecting;
if(!visible){clearTimeout(t2);}else if(!t2){t2=setTimeout(function(){play(idx+1);},1200);}}).observe(panel);}
document.addEventListener('visibilitychange',function(){if(document.hidden)clearTimeout(t2);});
play(0);})();
