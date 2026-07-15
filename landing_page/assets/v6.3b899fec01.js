/* ============================================================
   NERYTH, v6 — shared behaviour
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
