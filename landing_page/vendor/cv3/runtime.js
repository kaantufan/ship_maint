// ===== INLINE BLOCK 1 (from HTML offset 172486) =====
(function(){
  var prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ===== Lenis smooth scroll (desktop only — disabled <1100px for native momentum) =====
  var isMobile = window.matchMedia('(max-width:1099px)').matches;
  var lenis = null;
  if (window.Lenis && !prefersReduced && !isMobile) {
    lenis = new Lenis({duration:1.1, easing:function(t){return Math.min(1,1.001-Math.pow(2,-10*t));}, smoothWheel:true, smoothTouch:false, syncTouch:false});
    function raf(time){ lenis.raf(time); requestAnimationFrame(raf); }
    requestAnimationFrame(raf);
    if (window.gsap && window.ScrollTrigger){
      lenis.on('scroll', ScrollTrigger.update);
      gsap.ticker.add(function(time){ lenis.raf(time*1000); });
      gsap.ticker.lagSmoothing(0);
    }
  }

  // ===== Lazy bg-img loading via IntersectionObserver =====
  var bgs = document.querySelectorAll('.bg-img[data-bg-src]');
  function resolveBgSrc(el){
    var rid = el.getAttribute('data-resource-id');
    if (rid) return rid;
    return el.getAttribute('data-bg-src');
  }
  var io = new IntersectionObserver(function(entries){
    entries.forEach(function(en){
      if (en.isIntersecting){
        var el = en.target;
        var src = resolveBgSrc(el);
        var img = new Image();
        img.onload = function(){ el.style.backgroundImage = 'url("'+src+'")'; el.classList.add('loaded'); };
        img.onerror = function(){ /* keep fallback */ };
        img.src = src;
        io.unobserve(el);
      }
    });
  }, {rootMargin:'600px 0px 600px 0px'});
  bgs.forEach(function(b){ io.observe(b); });

  // ===== Defensive fallback: 1500ms sonra hala yuklenmemis bg-img varsa
  //       observer'i bypass edip dogrudan yukle (Lenis init race condition).
  setTimeout(function(){
    document.querySelectorAll('.bg-img:not(.loaded)').forEach(function(el){
      var src = resolveBgSrc(el);
      if (!src) return;
      var img = new Image();
      img.onload = function(){ el.style.backgroundImage = 'url("'+src+'")'; el.classList.add('loaded'); };
      img.src = src;
    });
  }, 1500);

  // ===== Cinema chrome: removed (no progress / frame counter) =====
  // Chrome overlay V3 build'inde silindi. Sonraki script bloklari
  // "counter" / "progress" / "update" referanslari icin null-safe stub'lar.
  var progress = null;
  var counter = null;
  var sections = Array.prototype.slice.call(document.querySelectorAll('section[data-frame]'));
  function update(){ /* no-op */ }

  // ===== ScrollTrigger plugin register (GSAP 3.x requirement) =====
  if (window.gsap && window.ScrollTrigger){
    try { gsap.registerPlugin(ScrollTrigger); } catch(e) { console.warn('registerPlugin', e); }
  }

  // ===== 00 Cold open letters: stagger fade-in =====
  (function(){
    var cl = document.getElementById('coldLetters');
    if (!cl) return;
    if (prefersReduced) return; // letters already visible
    cl.classList.add('boot');
    var spans = cl.querySelectorAll('span');
    spans.forEach(function(s,i){ s.style.transitionDelay = (0.2 + i*0.12) + 's'; });
    requestAnimationFrame(function(){ requestAnimationFrame(function(){ cl.classList.add('in'); }); });
  })();

  // ===== Feature reel pin + scrub (desktop only — mobile falls back to vertical stack) =====
  if (window.gsap && window.ScrollTrigger && !prefersReduced && !isMobile){
    var fpin = document.getElementById('featurePin');
    var fcards = document.querySelectorAll('.feature-card');
    var fidx = document.querySelectorAll('#featureIndex .item');
    var ixU = document.getElementById('ixUnderline');
    var n = fcards.length;
    function setMorph(active){
      fcards.forEach(function(c,j){
        c.classList.toggle('is-current', j===active);
        c.classList.toggle('is-exit', j<active);
        // default (no class) = below state
      });
      fidx.forEach(function(it,j){ it.classList.toggle('is-active', j===active); });
      if (ixU && fidx[active]){
        var it = fidx[active];
        var parentLeft = it.parentNode.getBoundingClientRect().left;
        var x = it.getBoundingClientRect().left - parentLeft + it.parentNode.scrollLeft;
        ixU.style.transform = 'translateX(' + x + 'px)';
        ixU.style.width = it.offsetWidth + 'px';
      }
    }
    setMorph(0);
    try {
      ScrollTrigger.create({
        trigger:'.feature-reel',
        start:'top top',
        end:'+=' + (n*100) + '%',
        pin: fpin,
        scrub: 0.4,
        onToggle: function(self){
          fcards.forEach(function(c){ c.classList.toggle('in-pin', self.isActive); });
        },
        onUpdate: function(self){
          var p = self.progress;
          var i = Math.min(n-1, Math.floor(p*n));
          setMorph(i);
        }
      });
    } catch(stErr){
      console.warn('Feature reel ScrollTrigger.create failed, falling back to stacked layout:', stErr);
      fcards.forEach(function(c){c.classList.add('is-current');c.style.position='relative';c.style.minHeight='90vh';});
      if (fpin) fpin.style.height='auto';
    }
    window.addEventListener('resize', function(){
      var act = document.querySelector('.feature-card.is-current');
      if (!act) return;
      var idx = Array.prototype.indexOf.call(fcards, act);
      if (idx >= 0) setMorph(idx);
    });

    // ===== Loop fill animation tied to scroll =====
    var loopFill = document.getElementById('loopFill');
    var loopSteps = document.querySelectorAll('.loop-step');
    ScrollTrigger.create({
      trigger:'#loopSection',
      start:'top 80%',
      end:'bottom 60%',
      scrub: 0.4,
      onUpdate:function(self){
        var p = self.progress;
        loopFill.style.width = (p*100)+'%';
        var active = Math.min(loopSteps.length-1, Math.floor(p*loopSteps.length));
        loopSteps.forEach(function(s,i){ s.classList.toggle('is-active', i<=active); });
      }
    });
  } else {
    document.querySelectorAll('.feature-card').forEach(function(c){c.classList.add('is-current');c.style.position='relative';c.style.minHeight='90vh';});
    var fp = document.getElementById('featurePin'); if (fp) fp.style.height='auto';
  }

  // ===== KPI counter (dark dashboard) =====
  function animateCount(el, to, decimal){
    var start = 0; var dur = 1100; var t0 = null;
    function tick(t){
      if (!t0) t0 = t;
      var p = Math.min(1,(t-t0)/dur);
      var v = start + (to-start)*(1-Math.pow(1-p,3));
      el.textContent = decimal ? v.toFixed(decimal) : Math.round(v);
      if (p<1) requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }
  var kpiObs = new IntersectionObserver(function(en){
    en.forEach(function(e){
      if (e.isIntersecting){
        var el = e.target;
        var to = parseFloat(el.getAttribute('data-count'));
        var dec = parseInt(el.getAttribute('data-decimal')||'0');
        animateCount(el,to,dec);
        kpiObs.unobserve(el);
      }
    });
  },{threshold:.5});
  document.querySelectorAll('[data-count]').forEach(function(el){kpiObs.observe(el);});

  // ===== Paper-flip big counters =====
  var paperObs = new IntersectionObserver(function(en){
    en.forEach(function(e){
      if (e.isIntersecting){
        var el = e.target;
        var to = parseFloat(el.getAttribute('data-count-paper'));
        animateCount(el,to,0);
        paperObs.unobserve(el);
      }
    });
  },{threshold:.5});
  document.querySelectorAll('[data-count-paper]').forEach(function(el){paperObs.observe(el);});

})();

// ===== INLINE BLOCK 2 (from HTML offset 187190) =====
(function(){
  var reduce = matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  var mocks = [].slice.call(document.querySelectorAll('.feature-card .mock'));
  var dev   = document.querySelector('.product .device');
  if (dev) dev.classList.add('fm-target');

  // Per-target entry vector (px X, px Y, rotateY deg)
  var meta = new WeakMap();
  mocks.forEach(function(m){ meta.set(m, { x:0, y:28, ry:0, scrub:true }); });
  if (dev) meta.set(dev, { x:0, y:36, ry:0, scrub:true });

  var targets = mocks.concat(dev ? [dev] : []);
  if (!targets.length) return;

  // Apply initial vector to CSS vars
  targets.forEach(function(t){
    var v = meta.get(t);
    t.style.setProperty('--m-px', v.x + 'px');
    t.style.setProperty('--m-py', v.y + 'px');
    t.style.setProperty('--m-rotY', v.ry + 'deg');
  });

  // Enter / leave gate
  var io = new IntersectionObserver(function(entries){
    entries.forEach(function(e){
      if (e.isIntersecting){
        e.target.classList.add('fm-in','fm-active');
      } else {
        e.target.classList.remove('fm-active','fm-scrub');
        // reset scrub-driven values so the next entry replays from the entry vector
        var v = meta.get(e.target) || { x:0, y:28, ry:0 };
        e.target.style.setProperty('--m-px', v.x + 'px');
        e.target.style.setProperty('--m-py', v.y + 'px');
        e.target.style.setProperty('--m-rotY', v.ry + 'deg');
        e.target.style.removeProperty('--m-scale');
        e.target.style.removeProperty('--m-grade');
      }
    });
  }, { threshold:[0, .12, .4, 1], rootMargin:'-6% 0% -6% 0%' });
  targets.forEach(function(t){ io.observe(t); });

  if (reduce || window.innerWidth < 1100) return;

  // RAF scrub: scale 0.96 → 1.04, parallax cap ±18px, color-grade ramp 0 → 1
  var raf = 0;
  function tick(){
    raf = 0;
    var vh = window.innerHeight || document.documentElement.clientHeight;
    for (var i=0; i<targets.length; i++){
      var t = targets[i];
      if (!t.classList.contains('fm-active')) continue;
      t.classList.add('fm-scrub');
      var r = t.getBoundingClientRect();
      var range = vh + r.height;
      var p = (vh - r.top) / range;
      if (p < 0) p = 0; else if (p > 1) p = 1;

      // wrapper transform
      var scale = 0.96 + p * 0.08;            // 0.96 → 1.04
      var py    = (p - 0.5) * -36;            // -18 → +18 (slower than scroll, capped)
      t.style.setProperty('--m-scale', scale.toFixed(4));
      t.style.setProperty('--m-py',    py.toFixed(2) + 'px');
      // color-grade ramps from 0 (off-screen) up to 1 once mostly in view
      var grade = Math.min(1, Math.max(0, (p - 0.15) / 0.45));
      t.style.setProperty('--m-grade', grade.toFixed(3));

      // inner-layer parallax for the dashboard — three planes, different rates
      if (t === dev){
        var k = (p - 0.5) * 2; // -1 → +1
        t.style.setProperty('--ip-side', (k * -10).toFixed(2) + 'px');
        t.style.setProperty('--ip-kpi',  (k *   6).toFixed(2) + 'px');
        t.style.setProperty('--ip-tbl',  (k *  -4).toFixed(2) + 'px');
      }
    }
  }
  function onScroll(){ if (!raf) raf = requestAnimationFrame(tick); }
  setTimeout(function(){
    window.addEventListener('scroll', onScroll, { passive:true });
    window.addEventListener('resize', onScroll, { passive:true });
    tick();
  }, 760);
})();

// ===== INLINE BLOCK 3 (from HTML offset 190634) =====
(function(){
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  var ENTRY_DELAY = 900; // wait for entry motion to settle

  function findByText(root, sel, text){
    var out = null;
    root.querySelectorAll(sel).forEach(function(el){
      if (out) return;
      if (el.textContent.trim() === text) out = el;
    });
    return out;
  }
  function findByTextIncludes(root, sel, text){
    var out = null;
    root.querySelectorAll(sel).forEach(function(el){
      if (out) return;
      // descendant filter: skip parents that ALSO contain it
      if (el.textContent.indexOf(text) !== -1){
        var has = false;
        for (var i=0;i<el.children.length;i++){ if (el.children[i].textContent.indexOf(text)!==-1){ has=true; break; } }
        if (!has) out = el;
      }
    });
    return out;
  }
  function reflow(el){ void el.offsetWidth; }
  function pingClass(el, cls){ if(!el)return; el.classList.remove(cls); reflow(el); el.classList.add(cls); }

  // ===== FRAME 11 · DASHBOARD SCENARIO STAGE =====
  (function(){
    var stage = document.getElementById('dashboardStage');
    if (!stage) return;
    var blocks = stage.querySelectorAll('.scene-block');
    var counterIs = stage.querySelectorAll('.scene-counter');
    var mockup = document.getElementById('dsMockup');
    var device = stage.querySelector('.device');
    var detail = document.getElementById('dsDetail');
    var modal = document.getElementById('dsModal');
    if (!device) return;

    // canonical dashboard handles
    var kpiV = device.querySelectorAll('.kpi .v');
    var kpiTargets = [2,2,1,83];
    var tabs = device.querySelectorAll('.tabs .tab');
    var sidebar = device.querySelector('.sidebar');
    var sbWO = sidebar ? Array.from(sidebar.querySelectorAll('a')).find(function(a){return /Work Orders/.test(a.textContent);}) : null;
    var dayCells = device.querySelectorAll('.main-pane span[style*="font-family"]');
    var day8 = null, day11 = null, day14 = null;
    device.querySelectorAll('span[style*="font-family"]').forEach(function(s){
      var t = s.textContent.trim();
      if (t==='8' && /outline/.test(s.getAttribute('style')||'')) day8 = s;
      if (t==='11' && /4px;height:4px/.test(s.getAttribute('style')||'')) day11 = s;
      if (t==='14') day14 = s;
    });
    // recent activity container
    var recentPanel = null;
    device.querySelectorAll('div').forEach(function(el){
      if (!recentPanel && el.firstElementChild && el.firstElementChild.textContent==='Recent Activity') recentPanel = el;
    });
    var recentList = recentPanel ? recentPanel.querySelector('div[style*="flex-direction:column"]') : null;
    var canonicalRecent = recentList ? recentList.innerHTML : '';
    // critical attention card
    var critCard = null;
    device.querySelectorAll('div').forEach(function(el){
      if (!critCard && el.firstElementChild && el.firstElementChild.firstElementChild && /Critical Attention/.test(el.textContent)) {
        if (el.parentNode && el.parentNode.style && el.parentNode.style.gridTemplateColumns==='1fr 1fr') critCard = el;
      }
    });
    var canonicalCrit = critCard ? critCard.innerHTML : '';
    // showing banner anchor: the Recent Activity header
    var recentHeader = recentPanel ? recentPanel.querySelector('div[style*="font-size:14px"]') : null;
    if (recentHeader && !recentHeader.querySelector('.showing-banner')){
      recentHeader.style.display='flex';
      recentHeader.style.alignItems='center';
      recentHeader.insertAdjacentHTML('beforeend','<span class="showing-banner" id="dsBanner">SHOWING · MAY 11 · 3 ITEMS</span>');
    }
    var banner = document.getElementById('dsBanner');

    function setKpis(arr, animate){
      kpiV.forEach(function(el,i){
        var v = arr[i];
        if (i===3) el.innerHTML = v + '<span style="font-size:18px;color:rgba(31,138,91,.7);">%</span>';
        else el.textContent = v;
      });
    }
    function resetDashboard(){
      // base state
      tabs.forEach(function(t,i){ t.classList.toggle('active', i===0); });
      setKpis([2,2,1,83]);
      if (recentList) recentList.innerHTML = canonicalRecent;
      if (critCard) critCard.innerHTML = canonicalCrit;
      if (banner) banner.classList.remove('show');
      if (detail) detail.classList.remove('show');
      if (modal) modal.classList.remove('show');
      // clear modal state
      var mt = document.querySelector('#modalTitle .txt'); if (mt) mt.textContent='';
      var mf = document.querySelector('#modalFacility .txt'); if (mf){ mf.textContent='Select facility…'; mf.style.color='rgba(20,24,29,.45)'; }
      var dd = document.getElementById('modalDD'); if (dd) dd.classList.remove('show');
      document.querySelectorAll('#modalPriority .p').forEach(function(p){ p.classList.remove('is-on'); });
      var chipsRow = document.getElementById('modalChips');
      if (chipsRow) chipsRow.innerHTML = '<span class="p add">+ add</span>';
      // sidebar + day cells
      device.querySelectorAll('.sb-glow').forEach(function(e){ e.classList.remove('sb-glow'); });
      device.querySelectorAll('.row-tint, .pulse-bloom, .is-flash').forEach(function(e){ e.classList.remove('row-tint','pulse-bloom','is-flash'); });
      // sidebar item active state for Work Orders item
      if (sbWO) sbWO.classList.remove('sb-glow');
    }

    // click-style pulse on the target itself (replaces fake cursor)
    function pulseEl(el, withRing){
      if (!el) return Promise.resolve();
      el.classList.remove('click-pulse'); void el.offsetWidth; el.classList.add('click-pulse');
      if (withRing){ el.classList.remove('click-ring'); void el.offsetWidth; el.classList.add('click-ring'); }
      return new Promise(function(r){ setTimeout(function(){ el.classList.remove('click-pulse'); el.classList.remove('click-ring'); r(); }, withRing?340:260); });
    }
    function wait(ms){ return new Promise(function(r){ setTimeout(r,ms); }); }

    // ----- scene runners (returns a token; on cancel via runId mismatch, abort early) -----
    var runId = 0;
    function checkRun(id){ return id===runId; }

    function countTo(el, target, dur, suffix){
      var t0 = performance.now(), start = parseFloat(el.textContent)||0;
      return new Promise(function(res){
        (function tick(now){
          var p = Math.min(1,(now-t0)/dur), v = start + (target-start)*(1-Math.pow(1-p,3));
          if (suffix) el.innerHTML = Math.round(v)+'<span style="font-size:18px;color:rgba(31,138,91,.7);">%</span>';
          else el.textContent = Math.round(v);
          if (p<1) requestAnimationFrame(tick); else res();
        })(performance.now());
      });
    }

    async function scene1(id){
      /* reset handled by smoothSwap */
      await wait(220); if (!checkRun(id)) return;
      day8 && day8.classList.add('is-flash');
      await wait(800); if (!checkRun(id)) return;
      sbWO && sbWO.classList.add('sb-glow');
      await pulseEl(sbWO, true); if (!checkRun(id)) return;
      await wait(500); if (!checkRun(id)) return;
      var fuelRow = null;
      if (recentList) recentList.querySelectorAll(':scope > div').forEach(function(r){ if (/Fuel Pump Emergency Repair/.test(r.textContent)) fuelRow = r; });
      if (fuelRow){
        fuelRow.classList.add('row-tint');
        await pulseEl(fuelRow, true); if (!checkRun(id)) return;
        await wait(220); if (!checkRun(id)) return;
      }
      detail && detail.classList.add('show');
    }

    async function scene2(id){
      /* reset handled by smoothSwap */
      await wait(360); if (!checkRun(id)) return;
      if (day11) await pulseEl(day11, true);
      if (!checkRun(id)) return;
      day11 && day11.classList.add('is-flash');
      smoothDayEnter(day11);
      await wait(500); if (!checkRun(id)) return;
      // swap recent activity — stagger out / stagger in
      if (recentList){
        var G2 = window.gsap;
        var oldRows2 = Array.from(recentList.children);
        if (G2 && oldRows2.length){
          G2.to(oldRows2, {opacity:0, x:-14, duration:.32, stagger:.04, ease:'power2.in'});
        } else {
          recentList.style.transition='opacity .35s ease'; recentList.style.opacity='0';
        }
        await wait(380); if (!checkRun(id)) return;
        recentList.innerHTML = ''+
          '<div style="display:flex;gap:10px;align-items:flex-start;"><span style="font-size:11px;color:rgba(20,24,29,.5);">▤</span><div style="flex:1;min-width:0;"><div style="color:var(--ink);">Oil Filter Periodic Maintenance</div><div style="font-size:9.5px;color:rgba(20,24,29,.45);font-family:\'JetBrains Mono\',monospace;letter-spacing:.04em;margin-top:2px;">MV DEMO STAR · 09:00</div></div><span class="stat open" style="font-size:9px;padding:2px 8px;">Open</span></div>'+
          '<div style="display:flex;gap:10px;align-items:flex-start;"><span style="font-size:11px;color:rgba(20,24,29,.5);">▤</span><div style="flex:1;min-width:0;"><div style="color:var(--ink);">Compressor inspection</div><div style="font-size:9.5px;color:rgba(20,24,29,.45);font-family:\'JetBrains Mono\',monospace;letter-spacing:.04em;margin-top:2px;">MAIN WORKSHOP · 11:30</div></div><span class="stat" style="font-size:9px;padding:2px 8px;background:rgba(20,24,29,.06);color:rgba(20,24,29,.6);border:1px solid var(--line);">Planned</span></div>'+
          '<div style="display:flex;gap:10px;align-items:flex-start;"><span style="font-size:11px;color:rgba(20,24,29,.5);">▤</span><div style="flex:1;min-width:0;"><div style="color:var(--ink);">Generator weekly test</div><div style="font-size:9.5px;color:rgba(20,24,29,.45);font-family:\'JetBrains Mono\',monospace;letter-spacing:.04em;margin-top:2px;">MV DEMO STAR · 15:00</div></div><span class="stat" style="font-size:9px;padding:2px 8px;background:rgba(20,24,29,.06);color:rgba(20,24,29,.6);border:1px solid var(--line);">Planned</span></div>';
        var newRows2 = Array.from(recentList.children);
        if (G2){
          G2.fromTo(newRows2, {opacity:0, x:14}, {opacity:1, x:0, duration:.42, stagger:.06, ease:'power3.out', clearProps:'transform'});
        } else {
          recentList.style.opacity='1';
        }
      }
      await wait(700); if (!checkRun(id)) return;
      banner && banner.classList.add('show');
    }

    async function scene3(id){
      /* reset handled by smoothSwap */
      await wait(280); if (!checkRun(id)) return;
      // CTA glow + click ripple on the pill itself
      var cta = device.querySelector('.btn-primary');
      cta && cta.classList.add('pulse-bloom');
      await wait(380); if (!checkRun(id)) return;
      await pulseEl(cta, true); if (!checkRun(id)) return;
      modal && modal.classList.add('show');
      await wait(700); if (!checkRun(id)) return;
      // typewriter title
      var txt = document.querySelector('#modalTitle .txt');
      var msg = 'Replace cooling sensor on Engine 2', ti=0;
      await new Promise(function(res){
        (function step(){
          if (!checkRun(id)){ res(); return; }
          if (ti<=msg.length){ txt.textContent = msg.slice(0,ti++); setTimeout(step, 28); } else res();
        })();
      });
      if (!checkRun(id)) return;
      // facility dropdown
      var fac = document.getElementById('modalFacility');
      await pulseEl(fac, true); if (!checkRun(id)) return;
      var dd = document.getElementById('modalDD'); dd && dd.classList.add('show');
      await wait(400); if (!checkRun(id)) return;
      var ddItems = dd.querySelectorAll('a');
      await pulseEl(ddItems[0], false); if (!checkRun(id)) return;
      var mf = document.querySelector('#modalFacility .txt'); mf.textContent='MV Demo Star'; mf.style.color='var(--paper)';
      dd.classList.remove('show');
      await wait(300); if (!checkRun(id)) return;
      // priority high
      var pills = document.querySelectorAll('#modalPriority .p');
      var phi = pills[2];
      await pulseEl(phi, false); phi.classList.add('is-on');
      await wait(300); if (!checkRun(id)) return;
      // assignees
      var chipsRow = document.getElementById('modalChips');
      var addBtn = chipsRow.querySelector('.add');
      var avs = [['R','Recording Admin','#FFB347'],['MT','M. Torres','#4A9EB8'],['SA','S. Ahmed','#1F8A5B']];
      for (var i=0;i<avs.length;i++){
        if (!checkRun(id)) return;
        await pulseEl(addBtn, false);
        var c = document.createElement('span'); c.className='chip'; c.innerHTML='<span class="av" style="background:'+avs[i][2]+';">'+avs[i][0]+'</span>'+avs[i][1];
        chipsRow.insertBefore(c, addBtn);
        requestAnimationFrame(function(el){ return function(){ el.classList.add('show'); }; }(c));
        await wait(420);
      }
      // create
      var createBtn = document.querySelector('#dsModal .create');
      await pulseEl(createBtn, true); if (!checkRun(id)) return;
      modal.classList.remove('show');
      await wait(450); if (!checkRun(id)) return;
      // prepend new recent activity row
      if (recentList){
        var nr = document.createElement('div');
        nr.style.cssText='display:flex;gap:10px;align-items:flex-start;border-left:2px solid var(--cyan);padding-left:8px;background:rgba(74,158,184,.08);transition:background 1.2s ease, border-color 1.2s ease;';
        nr.innerHTML='<span style="font-size:11px;color:rgba(20,24,29,.5);">▤</span><div style="flex:1;min-width:0;"><div style="color:var(--ink);">Replace cooling sensor on Engine 2</div><div style="font-size:9.5px;color:rgba(20,24,29,.45);font-family:\'JetBrains Mono\',monospace;letter-spacing:.04em;margin-top:2px;">MV DEMO STAR · 3 ASSIGNEES · just now</div></div><span class="stat open" style="font-size:9px;padding:2px 8px;">Open</span>';
        recentList.insertBefore(nr, recentList.firstChild);
        setTimeout(function(){ nr.style.background='transparent'; nr.style.borderLeftColor='transparent'; }, 1200);
      }
      // KPI count 2 → 3
      await countTo(kpiV[1], 3, 600);
    }

    async function scene4(id){
      /* reset handled by smoothSwap */
      await wait(280); if (!checkRun(id)) return;
      var workshopTab = tabs[1];
      await pulseEl(workshopTab, false); if (!checkRun(id)) return;
      tabs[0].classList.remove('active'); tabs[1].classList.add('active');
      await wait(300); if (!checkRun(id)) return;
      // simultaneous KPI counts + recent fade
      Promise.all([
        countTo(kpiV[0], 1, 700),
        countTo(kpiV[1], 0, 700),
        countTo(kpiV[2], 0, 700),
        countTo(kpiV[3], 100, 800, true)
      ]);
      if (recentList){
        var G4 = window.gsap;
        var oldRows4 = Array.from(recentList.children);
        if (G4 && oldRows4.length){
          G4.to(oldRows4, {opacity:0, x:-14, duration:.32, stagger:.04, ease:'power2.in'});
        } else {
          recentList.style.transition='opacity .4s ease'; recentList.style.opacity='0';
        }
        await wait(420); if (!checkRun(id)) return;
        recentList.innerHTML = '<div style="display:flex;gap:10px;align-items:flex-start;"><span style="font-size:11px;color:rgba(20,24,29,.5);">▤</span><div style="flex:1;min-width:0;"><div style="color:var(--ink);">Forklift annual service</div><div style="font-size:9.5px;color:rgba(20,24,29,.45);font-family:\'JetBrains Mono\',monospace;letter-spacing:.04em;margin-top:2px;">MAIN WORKSHOP · 5 days ago</div></div><span class="stat" style="font-size:9px;padding:2px 8px;background:rgba(31,138,91,.14);color:var(--green);border:1px solid rgba(31,138,91,.4);">Completed</span></div>';
        var newRows4 = Array.from(recentList.children);
        if (G4){
          G4.fromTo(newRows4, {opacity:0, x:14}, {opacity:1, x:0, duration:.42, stagger:.06, ease:'power3.out', clearProps:'transform'});
        } else {
          recentList.style.opacity='1';
        }
      }
      // Critical card → all clear (crossfade)
      if (critCard){
        var G4c = window.gsap;
        if (G4c){ G4c.to(critCard, {opacity:0, duration:.28, ease:'power2.in'}); await wait(280); if (!checkRun(id)) return; }
        critCard.innerHTML = '<div style="display:flex;align-items:center;gap:8px;margin-bottom:12px;"><span style="display:inline-flex;width:18px;height:18px;align-items:center;justify-content:center;color:var(--green);font-size:13px;">✓</span><div style="font-size:14px;font-weight:500;color:var(--ink);">All Clear</div></div><div style="font-size:11.5px;color:rgba(20,24,29,.6);">Nothing critical · Main Workshop is 100% compliant.</div>';
        if (G4c) G4c.fromTo(critCard, {opacity:0, y:6}, {opacity:1, y:0, duration:.45, ease:'power3.out'});
      }
      // Day 11 dot fade-shrink out, day 14 dot rise in
      if (day11){
        var dot11 = day11.querySelector('i');
        if (dot11 && window.gsap) gsap.to(dot11, {opacity:0, scale:.6, duration:.3, ease:'power2.in', transformOrigin:'50% 50%'});
        else if (dot11) dot11.style.opacity='0';
      }
      if (day14){
        day14.style.position='relative'; day14.innerHTML='14<i style="position:absolute;bottom:2px;left:50%;transform:translate(-50%,0) scale(0);width:4px;height:4px;border-radius:50%;background:var(--green);opacity:0;"></i>';
        if (window.gsap){
          var d14 = day14.querySelector('i');
          gsap.to(d14, {opacity:1, scale:1, duration:.45, delay:.4, ease:'back.out(1.4)', transformOrigin:'50% 50%'});
        } else {
          setTimeout(function(){ var d=day14.querySelector('i'); if (d) d.style.opacity='1'; }, 400);
        }
      }
    }

    /* ---- PASS 14 · SNAP + WHOLE-PANE CROSSFADE ---- */
    var paneEls = [recentList, critCard].filter(Boolean);
    function smoothDayEnter(el){
      if (!el || !window.gsap) return;
      var dot = el.querySelector('i');
      if (!dot) return;
      gsap.fromTo(dot, {scale:0, opacity:0}, {scale:1, opacity:1, duration:.45, ease:'back.out(1.4)', delay:.06, transformOrigin:'50% 50%'});
    }

    var paneEl = mockup || stage.querySelector('.stage-mockup');
    var narEls = stage.querySelectorAll('.scene-block.is-on .scene-pill, .scene-block.is-on .scene-line, .scene-block.is-on .scene-blurb');
    var currentScene = -1;
    var isSwapping = false;
    var pendingIdx = null;
    var SWAP_OUT = 0.42;
    var SWAP_IN  = 0.55;

    function killClickFx(){
      stage.querySelectorAll('.click-pulse, .click-ring').forEach(function(el){
        el.classList.remove('click-pulse','click-ring');
      });
    }

    function requestScene(idx){
      if (isSwapping){ pendingIdx = idx; return; }
      if (idx === currentScene) return;
      var G = window.gsap;
      var reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

      // narration: toggle is-on class instantly so outgoing narration tweens are accurate
      var outgoingNar = stage.querySelectorAll('.scene-block.is-on .scene-pill, .scene-block.is-on .scene-line, .scene-block.is-on .scene-blurb');

      runId++;
      var id = runId;
      isSwapping = true;
      stage.classList.add('is-swapping');
      killClickFx();

      function finish(){
        isSwapping = false;
        stage.classList.remove('is-swapping');
        if (pendingIdx !== null && pendingIdx !== currentScene){
          var next = pendingIdx; pendingIdx = null; requestScene(next);
        }
      }

      if (reduced || !G){
        if (paneEl) paneEl.style.transition = 'opacity .18s linear';
        if (paneEl) paneEl.style.opacity = '0';
        setTimeout(function(){
          if (!checkRun(id)){ finish(); return; }
          currentScene = idx;
          stage.setAttribute('data-scene', idx);
          blocks.forEach(function(b){ b.classList.toggle('is-on', +b.getAttribute('data-s')===idx); });
          resetDashboard();
          [scene1, scene2, scene3, scene4][idx](id);
          if (paneEl) paneEl.style.opacity = '1';
          setTimeout(finish, 180);
        }, 180);
        return;
      }

      var tl = G.timeline({ onComplete: finish });

      // OUT — whole mockup pane + parallel narration fade
      tl.to(paneEl, {
        opacity: 0,
        scale: 0.985,
        filter: 'blur(4px) saturate(.92)',
        duration: SWAP_OUT,
        ease: 'power2.inOut'
      }, 0);
      if (outgoingNar.length){
        tl.to(outgoingNar, {
          opacity: 0,
          y: -6,
          duration: SWAP_OUT * 0.8,
          ease: 'power2.in'
        }, 0);
      }

      // Invisible DOM swap at bottom of fade
      tl.add(function(){
        currentScene = idx;
        stage.setAttribute('data-scene', idx);
        blocks.forEach(function(b){ b.classList.toggle('is-on', +b.getAttribute('data-s')===idx); });
        resetDashboard();
        // freshly visible narration items now that is-on toggled
        var incomingNar = stage.querySelectorAll('.scene-block.is-on .scene-pill, .scene-block.is-on .scene-line, .scene-block.is-on .scene-blurb');
        G.set(incomingNar, { opacity: 0, y: 8 });
        // start scene choreography during the fade-in
        [scene1, scene2, scene3, scene4][idx](id);
      });

      tl.set(paneEl, { y: 6 });

      // IN — whole pane back + narration parallel
      tl.to(paneEl, {
        opacity: 1,
        scale: 1,
        y: 0,
        filter: 'blur(0px) saturate(1)',
        duration: SWAP_IN,
        ease: 'power3.out'
      });
      tl.to('.dashboard-stage .scene-block.is-on .scene-pill, .dashboard-stage .scene-block.is-on .scene-line, .dashboard-stage .scene-block.is-on .scene-blurb', {
        opacity: 1,
        y: 0,
        duration: SWAP_IN,
        ease: 'power3.out',
        stagger: 0.04,
        clearProps: 'transform'
      }, '<');
    }

    function activate(idx){
      // initial activate at load — set scene without animating
      if (currentScene === -1 && !isSwapping){
        currentScene = idx;
        stage.setAttribute('data-scene', idx);
        blocks.forEach(function(b){ b.classList.toggle('is-on', +b.getAttribute('data-s')===idx); });
        runId++;
        [scene1, scene2, scene3, scene4][idx](runId);
        return;
      }
      requestScene(idx);
    }

    var prefersReduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced || window.innerWidth < 1100){
      blocks.forEach(function(b){ b.classList.add('is-on'); });
      stage.setAttribute('data-scene', 0);
      return;
    }

    // ScrollTrigger pin with SNAP to scene boundaries
    if (window.ScrollTrigger){
      ScrollTrigger.create({
        trigger: stage,
        start: 'top top',
        end: 'bottom bottom',
        pin: stage.querySelector('.ds-pin'),
        pinSpacing: false,
        snap: {
          snapTo: [0, 1/3, 2/3, 1],
          duration: { min: 0.45, max: 0.8 },
          delay: 0.05,
          ease: 'power2.inOut'
        },
        onUpdate: function(self){
          var p = self.progress;
          var idx = p < 0.166 ? 0 : p < 0.5 ? 1 : p < 0.833 ? 2 : 3;
          if (idx !== currentScene) requestScene(idx);
        }
      });
      activate(0);
    } else {
      activate(0);
    }
  })();

  // ===== FRAME 04 · WORK ORDERS =====
  (function(){
    var mock = document.querySelector('.feature-card[data-i="0"] .mock-wo');
    if (!mock) return;
    mock.classList.add('ad-wo-stage');
    var miniKpis = mock.querySelectorAll('.mini-kpi .v');
    var targets = [1,1,1,0,0];
    var critRow = mock.querySelector('.wo-row.crit');
    var dots = critRow ? critRow.querySelectorAll('.wo-row-prog .d') : [];
    var cta = findByText(mock, 'div', '+ New Work Order');

    var timers = [];
    function clear(){ timers.forEach(clearTimeout); timers=[]; }
    function loop(){
      clear();
      mock.classList.remove('ad-go');
      miniKpis.forEach(function(el){ el.textContent='0'; });
      if (critRow) critRow.classList.remove('ad-crit-tint','ad-crit-pulse');
      if (dots[1]) dots[1].classList.remove('ad-dot-fill');
      if (cta) cta.classList.remove('ad-cta-glow');
      reflow(mock);
      miniKpis.forEach(function(el,i){
        var t=targets[i];
        if (t===0){ el.textContent='0'; return; }
        var t0=performance.now(), dur=900;
        (function tick(now){
          var p=Math.min(1,(now-t0)/dur);
          el.textContent = Math.round(t*(1-Math.pow(1-p,3)));
          if (p<1) requestAnimationFrame(tick);
        })(performance.now());
      });
      timers.push(setTimeout(function(){ mock.classList.add('ad-go'); }, 1000));
      timers.push(setTimeout(function(){ if (critRow) critRow.classList.add('ad-crit-tint','ad-crit-pulse'); }, 2400));
      timers.push(setTimeout(function(){ if (dots[1]) dots[1].classList.add('ad-dot-fill'); }, 4000));
      timers.push(setTimeout(function(){ if (cta) cta.classList.add('ad-cta-glow'); }, 4800));
      timers.push(setTimeout(loop, 6800));
    }
    var io = new IntersectionObserver(function(en){
      en.forEach(function(e){ if (e.isIntersecting) loop(); else clear(); });
    }, {threshold:0.35});
    setTimeout(function(){ io.observe(mock); }, ENTRY_DELAY);
  })();

  // ===== FRAME 05 · AI CHAT =====
  (function(){
    var mock = document.querySelector('.feature-card[data-i="1"] .mock-chat');
    if (!mock) return;
    mock.classList.add('ad-chat-stage');
    var bubbles = Array.from(mock.querySelectorAll('.b'));
    var data = bubbles.map(function(b){
      var src = b.querySelector('.src');
      var srcHTML = src ? src.outerHTML : '';
      if (src) src.remove();
      return { el:b, text:b.textContent.trim(), srcHTML:srcHTML, isBot:b.classList.contains('bot') };
    });
    var typing = document.createElement('div');
    typing.className = 'ad-typing';
    typing.innerHTML = '<i></i><i></i><i></i>';
    mock.appendChild(typing);

    var timers = [];
    function clear(){ timers.forEach(clearTimeout); timers=[]; mock.classList.remove('ad-typing-on','ad-fadeout'); }
    function typewrite(el, text, after){
      el.textContent='';
      var i=0;
      (function step(){
        if (i<=text.length){
          el.textContent = text.slice(0,i++);
          timers.push(setTimeout(step, 28));
        } else if (after) after();
      })();
    }
    function showBubble(idx, after){
      var b = data[idx];
      if (b.isBot){
        if (typing.parentNode) typing.parentNode.removeChild(typing);
        mock.insertBefore(typing, b.el);
        mock.classList.add('ad-typing-on');
        timers.push(setTimeout(function(){
          mock.classList.remove('ad-typing-on');
          b.el.classList.add('ad-show');
          typewrite(b.el, b.text, function(){
            if (b.srcHTML) b.el.insertAdjacentHTML('beforeend', b.srcHTML);
            timers.push(setTimeout(function(){
              b.el.classList.add('ad-srcshow');
              if (after) timers.push(setTimeout(after, 350));
            }, 200));
          });
        }, 700));
      } else {
        b.el.classList.add('ad-show');
        typewrite(b.el, b.text, function(){ if (after) timers.push(setTimeout(after, 350)); });
      }
    }
    function loop(){
      clear();
      data.forEach(function(b){
        b.el.classList.remove('ad-show','ad-srcshow');
        var s = b.el.querySelector('.src'); if (s) s.remove();
        b.el.textContent='';
      });
      var i=0;
      (function next(){
        if (i<data.length){ showBubble(i++, next); }
        else timers.push(setTimeout(function(){
          mock.classList.add('ad-fadeout');
          timers.push(setTimeout(loop, 600));
        }, 2000));
      })();
    }
    var io = new IntersectionObserver(function(en){
      en.forEach(function(e){ if (e.isIntersecting) loop(); else clear(); });
    }, {threshold:0.35});
    setTimeout(function(){ io.observe(mock); }, ENTRY_DELAY);
  })();

  // ===== FRAME 07 · INVENTORY =====
  (function(){
    var mock = document.querySelector('.feature-card[data-i="3"] .mock-parts');
    if (!mock) return;
    mock.classList.add('ad-inv-stage');
    var rows = mock.querySelectorAll('tbody tr');
    var gasket = rows[1];
    var stockCell = gasket ? gasket.querySelectorAll('td')[2] : null;
    var warnGlyph = gasket ? gasket.querySelector('span[style*="amber"]') : null;
    var minMaxBar = null;
    if (gasket){
      var minTd = gasket.querySelectorAll('td')[3];
      if (minTd) minMaxBar = minTd.querySelector('div[style*="height:4px"]');
    }
    var lowChip = null;
    mock.querySelectorAll('span').forEach(function(s){ if (s.textContent.indexOf('Low Stock')!==-1 && !lowChip) lowChip = s; });

    var timers = [];
    function clear(){ timers.forEach(clearTimeout); timers=[]; }
    function loop(){
      clear();
      mock.classList.remove('ad-go');
      if (gasket) gasket.classList.remove('ad-inv-warm');
      if (stockCell) stockCell.classList.remove('ad-stock-flash');
      if (warnGlyph) warnGlyph.classList.remove('ad-shake');
      if (lowChip) lowChip.classList.remove('ad-chip-glow');
      var oldDot = mock.querySelector('.ad-thresh-dot'); if (oldDot) oldDot.remove();
      reflow(mock);
      timers.push(setTimeout(function(){ mock.classList.add('ad-go'); }, 30));
      timers.push(setTimeout(function(){ if (gasket) gasket.classList.add('ad-inv-warm'); }, 1400));
      timers.push(setTimeout(function(){ pingClass(warnGlyph,'ad-shake'); pingClass(stockCell,'ad-stock-flash'); }, 2400));
      timers.push(setTimeout(function(){ pingClass(lowChip,'ad-chip-glow'); }, 3800));
      timers.push(setTimeout(function(){
        if (!minMaxBar) return;
        var d = document.createElement('span');
        d.className = 'ad-thresh-dot';
        d.style.left = '50%';
        minMaxBar.appendChild(d);
        var t0=performance.now();
        (function tick(now){
          var p=Math.min(1,(now-t0)/700);
          d.style.left = (50+50*p)+'%';
          if (p<1) requestAnimationFrame(tick);
          else {
            d.animate([
              {transform:'translate(-50%,-50%) scale(1)',opacity:1},
              {transform:'translate(-50%,-50%) scale(1.6)',opacity:0}
            ],{duration:500,fill:'forwards'});
            timers.push(setTimeout(function(){ if (d.parentNode) d.remove(); }, 500));
          }
        })(performance.now());
      }, 5000));
      timers.push(setTimeout(loop, 7300));
    }
    var io = new IntersectionObserver(function(en){
      en.forEach(function(e){ if (e.isIntersecting) loop(); else clear(); });
    }, {threshold:0.35});
    setTimeout(function(){ io.observe(mock); }, ENTRY_DELAY);
  })();
})();
