(function () {
  'use strict';

  var reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  var revealIO = null;
  var toastEl = null;
  var toastTimer = 0;
  var routeBar = null;

  var MARK_SVG = '<svg class="nh-intro-mark" viewBox="0 0 64 64" aria-hidden="true">' +
    '<rect class="m-bg" width="64" height="64" rx="14"/>' +
    '<rect class="m-fg" x="25" y="12" width="14" height="3.5" rx="1.75"/>' +
    '<rect class="m-fg" x="30.25" y="15" width="3.5" height="4.5"/>' +
    '<rect class="m-fg" x="10.5" y="30" width="4" height="10" rx="2"/>' +
    '<rect class="m-fg" x="49.5" y="30" width="4" height="10" rx="2"/>' +
    '<rect class="m-fg" x="14" y="19" width="36" height="32" rx="7"/>' +
    '<rect class="m-bg" x="18" y="23" width="28" height="14" rx="3.5"/>' +
    '<rect class="m-fg" x="24" y="27" width="4" height="6" rx="1.2"/>' +
    '<rect class="m-fg" x="36" y="27" width="4" height="6" rx="1.2"/>' +
    '<circle class="m-bg" cx="20.5" cy="44" r="1.4"/>' +
    '<circle class="m-bg" cx="25" cy="44" r="1.4"/>' +
    '<circle class="m-bg" cx="29.5" cy="44" r="1.4"/>' +
    '<rect class="m-bg" x="35" y="42.5" width="11" height="3" rx="1.5"/>' +
    '</svg>';

  /* ===== 1. Opening Boot Intro (first visit per session) ===== */
  function initIntro() {
    if (reduce) return;
    var seen = false;
    try { seen = sessionStorage.getItem('nh_intro_seen') === '1'; } catch (e) {}
    if (seen) return;
    try { sessionStorage.setItem('nh_intro_seen', '1'); } catch (e) {}

    var overlay = document.createElement('div');
    overlay.className = 'nh-intro';
    overlay.setAttribute('aria-hidden', 'true');
    overlay.innerHTML = '<div class="nh-intro-in">' + MARK_SVG +
      '<span class="nh-intro-brand">NeyhraBot</span>' +
      '<div class="nh-intro-bar"><i></i></div></div>';
    document.body.appendChild(overlay);

    var dismissed = false;
    function dismiss() {
      if (dismissed) return;
      dismissed = true;
      overlay.classList.add('done');
      document.documentElement.classList.remove('nh-booting');
      document.body.classList.add('nh-enter');
      setTimeout(function () { overlay.remove(); }, 460);
    }

    var minDone = false, ready = document.readyState !== 'loading';
    setTimeout(function () { minDone = true; if (ready) dismiss(); }, 480);
    if (!ready) {
      document.addEventListener('DOMContentLoaded', function () {
        ready = true;
        if (minDone) dismiss();
      }, { once: true });
    }
    setTimeout(dismiss, 950);
  }

  /* ===== 2. Smooth Cross-Page Navigation Transition ===== */
  function ensureRouteBar() {
    if (routeBar) return routeBar;
    routeBar = document.createElement('div');
    routeBar.className = 'nh-route-bar';
    routeBar.setAttribute('aria-hidden', 'true');
    document.body.appendChild(routeBar);
    return routeBar;
  }

  function initPageTransitions() {
    if (reduce) return;

    // Smooth entrance on normal navigation (when intro didn't play)
    if (!document.querySelector('.nh-intro')) {
      document.body.classList.add('nh-enter');
    }

    // Reset if restored from browser bfcache (Back/Forward button)
    window.addEventListener('pageshow', function (e) {
      if (e.persisted) {
        document.body.classList.remove('nh-leave');
        if (routeBar) routeBar.classList.remove('run', 'fin');
      }
    });

    // Intercept same-origin page links for smooth exit transition
    document.addEventListener('click', function (e) {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      var a = e.target.closest && e.target.closest('a[href]');
      if (!a) return;
      if (a.target && a.target !== '_self') return;
      if (a.hasAttribute('download')) return;
      var raw = a.getAttribute('href');
      if (!raw || raw.charAt(0) === '#' || raw.indexOf('mailto:') === 0 || raw.indexOf('tel:') === 0 || raw.indexOf('javascript:') === 0) return;

      var url;
      try { url = new URL(a.href, location.href); } catch (err) { return; }
      if (url.origin !== location.origin) return;
      if (url.pathname === location.pathname && url.search === location.search) return;
      // Don't delay OAuth redirects (/auth/*) beyond a snappy sweep
      var isAuth = url.pathname.indexOf('/auth/') === 0;

      e.preventDefault();
      var bar = ensureRouteBar();
      bar.classList.remove('fin');
      void bar.offsetWidth;
      bar.classList.add('run');
      if (!isAuth) document.body.classList.add('nh-leave');
      setTimeout(function () { location.href = url.href; }, isAuth ? 90 : 175);
    });
  }

  /* ===== 3. Scroll Reveal Observer ===== */
  function ensureIO() {
    if (revealIO || reduce || typeof IntersectionObserver === 'undefined') return revealIO;
    revealIO = new IntersectionObserver(function (entries) {
      for (var i = 0; i < entries.length; i++) {
        if (!entries[i].isIntersecting) continue;
        var el = entries[i].target;
        el.classList.add('in');
        revealIO.unobserve(el);
      }
    }, { rootMargin: '0px 0px -6% 0px', threshold: 0.04 });
    return revealIO;
  }

  function observe(root) {
    var nodes = (root || document).querySelectorAll('.rv:not(.in)');
    if (!nodes.length) return;
    if (reduce || typeof IntersectionObserver === 'undefined') {
      for (var i = 0; i < nodes.length; i++) nodes[i].classList.add('in');
      return;
    }
    var io = ensureIO();
    for (var j = 0; j < nodes.length; j++) io.observe(nodes[j]);
  }

  function stagger(selector, stepMs, maxMs, root) {
    var nodes = (root || document).querySelectorAll(selector);
    var step = stepMs || 45;
    var cap = maxMs || 260;
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (!el.classList.contains('rv')) el.classList.add('rv');
      el.style.setProperty('--rv-d', Math.min(i * step, cap) + 'ms');
    }
    observe(root);
  }

  function toast(message) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.className = 'ui-toast';
      toastEl.setAttribute('role', 'status');
      toastEl.setAttribute('aria-live', 'polite');
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = message;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastEl.classList.remove('show');
    }, 2400);
  }

  function applyTheme(next, btn) {
    var root = document.documentElement;
    var run = function () {
      root.dataset.theme = next;
      try { localStorage.setItem('theme', next); } catch (e) {}
    };
    if (!reduce && typeof document.startViewTransition === 'function') {
      document.startViewTransition(run);
    } else {
      run();
    }
    if (btn && !reduce) {
      btn.classList.remove('pop');
      void btn.offsetWidth;
      btn.classList.add('pop');
      setTimeout(function () { btn.classList.remove('pop'); }, 360);
    }
  }

  function animateNumber(el, target, formatFn) {
    if (!el) return;
    var fmt = formatFn || function (v) { return Math.round(v).toLocaleString('id-ID'); };
    if (reduce || !isFinite(target)) {
      el.textContent = fmt(target);
      return;
    }
    var start = 0;
    var dur = 500;
    var t0 = performance.now();
    function step(now) {
      var p = Math.min(1, (now - t0) / dur);
      var eased = 1 - Math.pow(1 - p, 3);
      el.textContent = fmt(start + (target - start) * eased);
      if (p < 1) requestAnimationFrame(step);
      else el.textContent = fmt(target);
    }
    requestAnimationFrame(step);
  }

  function initBackToTop() {
    if (document.querySelector('.ui-top')) return;
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ui-top';
    btn.setAttribute('aria-label', 'Kembali ke atas');
    btn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>';
    document.body.appendChild(btn);

    var ticking = false;
    var nav = document.querySelector('.navbar');
    function onScroll() {
      ticking = false;
      var y = window.scrollY || 0;
      btn.classList.toggle('show', y > 480);
      if (nav) nav.classList.toggle('scrolled', y > 12);
    }
    window.addEventListener('scroll', function () {
      if (!ticking) {
        ticking = true;
        requestAnimationFrame(onScroll);
      }
    }, { passive: true });
    onScroll();

    btn.addEventListener('click', function () {
      window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
    });
  }

  function initSearchShortcut(input) {
    if (!input) return;
    document.addEventListener('keydown', function (e) {
      if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        var tag = (document.activeElement && document.activeElement.tagName) || '';
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (document.activeElement && document.activeElement.isContentEditable)) return;
        if (input.offsetParent === null) return;
        e.preventDefault();
        input.focus({ preventScroll: false });
      } else if (e.key === 'Escape' && document.activeElement === input) {
        if (input.value) {
          input.value = '';
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }
        input.blur();
      }
    });
  }

  // Boot intro & page transitions immediately
  if (document.body) {
    initIntro();
    initPageTransitions();
  } else {
    document.addEventListener('DOMContentLoaded', function () {
      initIntro();
      initPageTransitions();
    }, { once: true });
  }

  var pulseT = 0;
  function pulseRoute() {
    if (reduce) return;
    var bar = ensureRouteBar();
    clearTimeout(pulseT);
    bar.style.transition = 'none';
    bar.classList.remove('run', 'fin');
    bar.style.transform = 'scaleX(0)';
    bar.style.opacity = '1';
    void bar.offsetWidth;
    bar.style.transition = '';
    bar.classList.add('run');
    pulseT = setTimeout(function () {
      bar.classList.remove('run');
      bar.classList.add('fin');
      pulseT = setTimeout(function () {
        bar.classList.remove('fin');
        bar.style.opacity = '';
        bar.style.transform = '';
      }, 240);
    }, 170);
  }

  function animateIn(el, cls) {
    if (!el || reduce) return;
    el.classList.remove('nh-slide-r', 'nh-slide-l', 'nh-sub-in', 'nh-app-in', 'nh-crumb-in');
    void el.offsetWidth;
    el.classList.add(cls || 'nh-sub-in');
  }

  window.UIMotion = {
    observe: observe,
    stagger: stagger,
    toast: toast,
    applyTheme: applyTheme,
    animateNumber: animateNumber,
    initBackToTop: initBackToTop,
    initSearchShortcut: initSearchShortcut,
    pulseRoute: pulseRoute,
    animateIn: animateIn
  };
})();
