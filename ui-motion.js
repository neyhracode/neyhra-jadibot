(function () {
  'use strict';

  var reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  var revealIO = null;
  var toastEl = null;
  var toastTimer = 0;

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
      setTimeout(function () { btn.classList.remove('pop'); }, 340);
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
    var dur = 460;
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

  window.UIMotion = {
    observe: observe,
    stagger: stagger,
    toast: toast,
    applyTheme: applyTheme,
    animateNumber: animateNumber,
    initBackToTop: initBackToTop,
    initSearchShortcut: initSearchShortcut
  };
})();
