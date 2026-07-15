(() => {
  'use strict';

  const animationTriggers = ['go', 'show', 'flash', 'pop', 'glow', 'pulse', 'done', 'warn'];

  function replayPanel(panel) {
    const nodes = [panel, ...panel.querySelectorAll('*')];
    const active = nodes.map((node) => ({
      node,
      classes: animationTriggers.filter((name) => node.classList.contains(name)),
    })).filter(({ classes }) => classes.length);

    active.forEach(({ node, classes }) => classes.forEach((name) => node.classList.remove(name)));
    panel.querySelectorAll('.ts-mock').forEach((mock) => mock.classList.remove('swap'));
    void panel.offsetWidth;
    active.forEach(({ node, classes }) => classes.forEach((name) => node.classList.add(name)));
    panel.querySelectorAll('.ts-mock').forEach((mock) => mock.classList.add('swap'));
  }

  function motionConstrained() {
    return document.documentElement.dataset.anim === 'off'
      || window.matchMedia('(prefers-reduced-motion: reduce)').matches
      || navigator.connection?.saveData === true;
  }

  function createController({
    root,
    tabSelector,
    panelSelector,
    mirrorSelector,
    directionSelector,
    selectedClass,
    autoAdvance = false,
  }) {
    if (!root) return;
    const tabs = [...root.querySelectorAll(tabSelector)];
    const panels = [...root.querySelectorAll(panelSelector)];
    const mirrors = mirrorSelector ? [...root.querySelectorAll(mirrorSelector)] : [];
    const directions = [...root.querySelectorAll(directionSelector)];
    if (!tabs.length || tabs.length !== panels.length || (mirrors.length && mirrors.length !== panels.length)) return;

    let activeIndex = 0;
    let autoTimer;
    let stageVisible = false;
    let interactionPaused = false;

    function stopAutoAdvance() {
      window.clearTimeout(autoTimer);
      autoTimer = undefined;
    }

    function scheduleAutoAdvance() {
      stopAutoAdvance();
      if (!autoAdvance || !stageVisible || interactionPaused || document.hidden || motionConstrained()) return;
      autoTimer = window.setTimeout(() => {
        activate((activeIndex + 1) % tabs.length);
        scheduleAutoAdvance();
      }, 3600);
    }

    function activate(nextIndex, moveFocus = false) {
      activeIndex = Math.max(0, Math.min(tabs.length - 1, nextIndex));
      tabs.forEach((tab, index) => {
        const active = index === activeIndex;
        tab.classList.toggle(selectedClass, active);
        tab.setAttribute('aria-selected', String(active));
        tab.setAttribute('tabindex', active ? '0' : '-1');
        panels[index].classList.toggle('on', active);
        panels[index].hidden = !active;
        if (mirrors[index]) {
          mirrors[index].classList.toggle('on', active);
          mirrors[index].hidden = !active;
        }
      });
      directions.forEach((control) => {
        const direction = Number(control.dataset.direction);
        control.disabled = (direction < 0 && activeIndex === 0)
          || (direction > 0 && activeIndex === tabs.length - 1);
      });
      const status = root.querySelector('[data-controller-status]');
      if (status) status.textContent = `${String(activeIndex + 1).padStart(2, '0')} / ${String(tabs.length).padStart(2, '0')}`;
      replayPanel(panels[activeIndex]);
      if (moveFocus) tabs[activeIndex].focus();
    }

    tabs.forEach((tab, index) => tab.addEventListener('click', () => {
      activate(index);
      scheduleAutoAdvance();
    }));
    directions.forEach((control) => control.addEventListener('click', () => {
      activate(activeIndex + Number(control.dataset.direction), true);
      scheduleAutoAdvance();
    }));
    root.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowRight') activate(activeIndex + 1, true);
      else if (event.key === 'ArrowLeft') activate(activeIndex - 1, true);
      else if (event.key === 'Home') activate(0, true);
      else if (event.key === 'End') activate(tabs.length - 1, true);
      else return;
      event.preventDefault();
    });

    root.dataset.enhanced = 'true';
    activate(0);

    if (autoAdvance) {
      const observer = new IntersectionObserver(([entry]) => {
        stageVisible = entry.isIntersecting;
        scheduleAutoAdvance();
      }, { threshold: 0.35 });
      observer.observe(root);
      root.addEventListener('focusin', () => {
        interactionPaused = true;
        stopAutoAdvance();
      });
      root.addEventListener('focusout', (event) => {
        if (root.contains(event.relatedTarget)) return;
        interactionPaused = false;
        scheduleAutoAdvance();
      });
      document.addEventListener('visibilitychange', scheduleAutoAdvance);
    }
  }

  createController({
    root: document.querySelector('[data-product-tour]'),
    tabSelector: '[data-tour-tab]',
    panelSelector: '[data-tour-panel]',
    directionSelector: '[data-direction]',
    selectedClass: 'on',
  });

  createController({
    root: document.querySelector('[data-dashboard-scenes]'),
    tabSelector: '[data-dashboard-tab]',
    panelSelector: '[data-dashboard-panel]',
    mirrorSelector: '[data-dashboard-narrative]',
    directionSelector: '[data-direction]',
    selectedClass: 'on',
    autoAdvance: true,
  });
})();
