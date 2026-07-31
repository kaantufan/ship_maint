/* ============================================================
   Shared browser behaviour
   nav dropdown, accessible drawer, reveal,
   parallax, scrollspy, image-failure fallbacks
   ============================================================ */
(function () {
  'use strict';
  var root = document.documentElement;
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- nav dropdown (hover + click + keyboard) ---------- */
  document.querySelectorAll('.nav-links li').forEach(function (li) {
    var trg = li.querySelector('button[aria-haspopup]');
    if (!trg) return;
    function setDropdown(v) {
      li.classList.toggle('dd-open', v);
      trg.setAttribute('aria-expanded', v ? 'true' : 'false');
    }
    trg.addEventListener('click', function () { setDropdown(!li.classList.contains('dd-open')); });
    li.addEventListener('mouseenter', function () { setDropdown(true); });
    li.addEventListener('mouseleave', function () { setDropdown(false); });
    li.addEventListener('focusout', function () {
      setTimeout(function () { if (!li.contains(document.activeElement)) setDropdown(false); }, 0);
    });
    li.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && li.classList.contains('dd-open')) { setDropdown(false); trg.focus(); }
    });
    document.addEventListener('click', function (e) { if (!li.contains(e.target)) setDropdown(false); });
  });

  /* ---------- drawer: focus trap, Escape, focus return, scroll lock ---------- */
  var burger = document.getElementById('burger');
  var drawer = document.getElementById('drawer');
  if (burger && drawer) {
    var FOCUSABLE = 'a[href], button:not([disabled]), input, select, textarea, [tabindex]:not([tabindex="-1"])';
    function setDrawer(v) {
      drawer.classList.toggle('open', v);
      drawer.setAttribute('aria-hidden', v ? 'false' : 'true');
      burger.setAttribute('aria-expanded', v ? 'true' : 'false');
      document.body.classList.toggle('drawer-open', v);
      if (v) {
        var first = drawer.querySelector(FOCUSABLE);
        if (first) first.focus();
      } else if (document.activeElement && drawer.contains(document.activeElement)) {
        burger.focus();
      }
    }
    burger.addEventListener('click', function () { setDrawer(!drawer.classList.contains('open')); });
    drawer.addEventListener('keydown', function (e) {
      if (!drawer.classList.contains('open')) return;
      if (e.key === 'Escape') { setDrawer(false); burger.focus(); return; }
      if (e.key !== 'Tab') return;
      var items = [].slice.call(drawer.querySelectorAll(FOCUSABLE)).filter(function (el) { return el.offsetParent !== null; });
      if (!items.length) return;
      var first = items[0], last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && drawer.classList.contains('open')) { setDrawer(false); burger.focus(); }
    });
    drawer.querySelectorAll('a').forEach(function (a) {
      a.addEventListener('click', function () { setDrawer(false); });
    });
    var acc = drawer.querySelector('button.acc');
    if (acc) {
      acc.setAttribute('aria-expanded', 'false');
      acc.addEventListener('click', function () {
        var sub = drawer.querySelector('.sub');
        if (sub) { var v = !sub.classList.contains('open'); sub.classList.toggle('open', v); acc.setAttribute('aria-expanded', v ? 'true' : 'false'); }
      });
    }
  }

  /* ---------- scroll reveal — rAF rect check (IO-independent) ---------- */
  (function () {
    var hosts = [].slice.call(document.querySelectorAll('.rv-host'));
    if (!hosts.length) return;
    var pend = false;
    function check() {
      pend = false;
      var vh = window.innerHeight || document.documentElement.clientHeight || 800;
      for (var i = hosts.length - 1; i >= 0; i--) {
        var r = hosts[i].getBoundingClientRect();
        if (r.top < vh * 0.92 && r.bottom > 0) { hosts[i].classList.add('rv-go'); hosts.splice(i, 1); }
      }
      if (!hosts.length) { window.removeEventListener('scroll', onS); window.removeEventListener('resize', onS); }
    }
    function onS() { if (!pend) { pend = true; requestAnimationFrame(check); } }
    window.addEventListener('scroll', onS, { passive: true });
    window.addEventListener('resize', onS, { passive: true });
    if (document.readyState === 'complete') check();
    else window.addEventListener('load', check);
    check();
    setTimeout(check, 350);
  })();

  /* ---------- parallax (photo bands) — skipped under reduced motion ---------- */
  var plx = [].slice.call(document.querySelectorAll('[data-plx]'));
  if (plx.length && !reduce) {
    var tick = false;
    function run() {
      tick = false;
      if (root.getAttribute('data-anim') === 'off' || document.hidden) {
        plx.forEach(function (el) { el.style.transform = ''; });
        return;
      }
      var vh = window.innerHeight;
      plx.forEach(function (el) {
        var r = el.parentElement.getBoundingClientRect();
        if (r.bottom < 0 || r.top > vh) return;
        var p = (r.top + r.height / 2 - vh / 2) / (vh / 2 + r.height / 2);
        var amp = parseFloat(el.getAttribute('data-plx')) || 6;
        el.style.transform = 'translateY(' + (p * amp).toFixed(2) + '%)';
      });
    }
    function onScroll() { if (!tick) { tick = true; requestAnimationFrame(run); } }
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    document.addEventListener('visibilitychange', onScroll);
    run();
  }

  /* ---------- scrollspy for .secnav ---------- */
  var secnav = document.querySelector('.secnav');
  if (secnav) {
    var links = [].slice.call(secnav.querySelectorAll('a[href^="#"]'));
    var targets = links.map(function (a) { return document.getElementById(a.getAttribute('href').slice(1)); });
    var spyTick = false;
    function spy() {
      spyTick = false;
      var fromTop = window.scrollY + window.innerHeight * 0.4;
      var idx = -1;
      targets.forEach(function (t, i) { if (t && t.offsetTop <= fromTop) idx = i; });
      links.forEach(function (a, i) { a.classList.toggle('on', i === idx); });
      if (idx >= 0) {
        var on = links[idx], br = on.getBoundingClientRect();
        var inEl = secnav.querySelector('.in'), pr = inEl.getBoundingClientRect();
        if (br.left < pr.left || br.right > pr.right) {
          inEl.scrollTo({ left: on.offsetLeft - 40, behavior: reduce ? 'auto' : 'smooth' });
        }
      }
    }
    window.addEventListener('scroll', function () { if (!spyTick) { spyTick = true; requestAnimationFrame(spy); } }, { passive: true });
    spy();
  }

  /* ---------- scroll direction + scroll driven fallback ----------
     Native CSS scroll timelines drive --p and --c where supported.
     Elsewhere this loop writes the same custom properties, so the
     visual maths in motion.css stays the single source of truth. */
  (function () {
    var supportsScrollTimeline = !!(window.CSS && CSS.supports
      && CSS.supports('animation-timeline', 'view()')
      && CSS.supports('animation-timeline', 'scroll(root block)'));
    var drives = [].slice.call(document.querySelectorAll('[data-drive]'));
    var cards = [].slice.call(document.querySelectorAll('[data-card]'));
    var last = window.scrollY;
    var dir = 'down';
    var pending = false;

    root.setAttribute('data-dir', dir);
    root.setAttribute('data-top', window.scrollY < 48 ? 'yes' : 'no');

    function clamp01(value) { return value < 0 ? 0 : value > 1 ? 1 : value; }

    function writeProgress() {
      var vh = window.innerHeight || document.documentElement.clientHeight || 800;
      var docSpan = Math.max(1, document.documentElement.scrollHeight - vh);
      drives.forEach(function (el) {
        var mode = el.getAttribute('data-drive');
        var p;
        if (mode === 'root') p = window.scrollY / docSpan;
        else {
          var r = el.getBoundingClientRect();
          p = (mode === 'contain' && r.height > vh) ? (-r.top / (r.height - vh)) : ((vh - r.top) / (vh + r.height));
        }
        el.style.setProperty('--p', clamp01(p).toFixed(4));
      });
      cards.forEach(function (el) {
        var box = el.getBoundingClientRect();
        var stagger = parseFloat(el.getAttribute('data-stagger') || '0') * 0.1;
        el.style.setProperty('--c', clamp01((vh - box.top) / (vh * (0.4 + stagger) + box.height * 0.25)).toFixed(4));
      });
    }

    function readDirection() {
      var y = window.scrollY;
      root.setAttribute('data-top', y < 48 ? 'yes' : 'no');
      if (Math.abs(y - last) < 6) return;
      var next = y > last ? 'down' : 'up';
      if (next !== dir) { dir = next; root.setAttribute('data-dir', dir); }
      last = y;
    }

    function frame() {
      pending = false;
      readDirection();
      if (!supportsScrollTimeline && !reduce && root.getAttribute('data-anim') !== 'off') writeProgress();
    }
    function schedule() { if (!pending) { pending = true; requestAnimationFrame(frame); } }

    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule, { passive: true });
    frame();

    /* sector blueprints: pointer or focus selects, scroll position falls back */
    var prints = [].slice.call(document.querySelectorAll('[data-bp]'));
    var sources = [].slice.call(document.querySelectorAll('[data-bp-src]'));
    if (prints.length && sources.length) {
      var stages = [].slice.call(document.querySelectorAll('.sd-rail'));
      var labels = [].slice.call(document.querySelectorAll('[data-bp-label]'));
      var selectBlueprint = function (key) {
        prints.forEach(function (print) {
          print.setAttribute('data-on', print.getAttribute('data-bp') === key ? '1' : '0');
        });
        sources.forEach(function (source) {
          source.setAttribute('data-hot', source.getAttribute('data-bp-src') === key ? '1' : '0');
        });
        labels.forEach(function (label) {
          label.setAttribute('data-on', label.getAttribute('data-bp-label') === key ? '1' : '0');
        });
        stages.forEach(function (stage) { stage.setAttribute('data-active', key); });
      };
      sources.forEach(function (source) {
        var key = source.getAttribute('data-bp-src');
        source.addEventListener('pointerenter', function () { selectBlueprint(key); });
        source.addEventListener('focus', function () { selectBlueprint(key); });
      });
      /* idle motion only runs while the panel is on screen */
      var panels = [].slice.call(document.querySelectorAll('[data-idle]'));
      if (panels.length && 'IntersectionObserver' in window) {
        var idleWatcher = new IntersectionObserver(function (entries) {
          entries.forEach(function (entry) {
            entry.target.setAttribute('data-idle', entry.isIntersecting ? 'on' : 'off');
          });
        }, { rootMargin: '120px' });
        panels.forEach(function (panel) { idleWatcher.observe(panel); });
      }
      if ('IntersectionObserver' in window) {
        var walker = new IntersectionObserver(function (entries) {
          entries.forEach(function (entry) {
            if (entry.isIntersecting) selectBlueprint(entry.target.getAttribute('data-bp-src'));
          });
        }, { rootMargin: '-48% 0px -48% 0px' });
        sources.forEach(function (source) { walker.observe(source); });
      }
    }

    /* pointer position drives the aperture pupil and the blueprint tilt */
    if (!reduce && (document.querySelector('.sd-eye') || prints.length)) {
      window.addEventListener('pointermove', function (event) {
        var x = (event.clientX / (window.innerWidth || 1)) * 2 - 1;
        var y = (event.clientY / (window.innerHeight || 1)) * 2 - 1;
        root.style.setProperty('--ptr-x', x.toFixed(3));
        root.style.setProperty('--ptr-y', y.toFixed(3));
        root.style.setProperty('--eye-x', (x * 10).toFixed(2));
        root.style.setProperty('--eye-y', (y * 8).toFixed(2));
      }, { passive: true });
    }
  })();

  /* ---------- deliberate fallback when photography fails ---------- */
  document.querySelectorAll('.band-photo img, .ph-frame img, .outro .bgph img').forEach(function (img) {
    function fail() {
      var host = img.closest('.band-photo') || img.closest('.ph-frame') || img.closest('.outro');
      if (host) host.classList.add('img-fail');
    }
    if (img.complete && img.naturalWidth === 0) fail();
    else img.addEventListener('error', fail);
  });
})();
