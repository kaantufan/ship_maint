(() => {
  'use strict';

  const scenarios = window.NerythWidgetScenarios;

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
    scenarioPlayback = false,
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

    function playActiveScenario() {
      if (!scenarioPlayback || !scenarios) return;
      const panel = panels[activeIndex];
      scenarios.play(panel, panel.dataset.widgetScenario);
    }

    function activate(nextIndex, moveFocus = false) {
      const previous = panels[activeIndex];
      activeIndex = Math.max(0, Math.min(tabs.length - 1, nextIndex));
      if (scenarioPlayback && scenarios) scenarios.cancel(previous);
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
      if (stageVisible) playActiveScenario();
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
      scheduleAutoAdvance();
      event.preventDefault();
    });

    root.dataset.enhanced = 'true';
    activate(0);

    if ('IntersectionObserver' in window) {
      const observer = new IntersectionObserver(([entry]) => {
        const wasVisible = stageVisible;
        stageVisible = entry.isIntersecting;
        if (stageVisible && !wasVisible) playActiveScenario();
        if (!stageVisible && scenarioPlayback && scenarios) scenarios.cancel(panels[activeIndex]);
        scheduleAutoAdvance();
      }, { threshold: autoAdvance ? 0.35 : 0.25 });
      observer.observe(root);
    } else {
      stageVisible = true;
      playActiveScenario();
      scheduleAutoAdvance();
    }

    if (autoAdvance) {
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
    if (scenarioPlayback && scenarios) {
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) scenarios.cancel(panels[activeIndex]);
        else if (stageVisible) playActiveScenario();
      });
    }
  }

  createController({
    root: document.querySelector('[data-product-tour]'),
    tabSelector: '[data-tour-tab]',
    panelSelector: '[data-tour-panel]',
    directionSelector: '[data-direction]',
    selectedClass: 'on',
    scenarioPlayback: true,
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
