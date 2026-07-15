(() => {
  'use strict';

  const root = document.querySelector('[data-showcase]');
  const scenarios = window.NerythWidgetScenarios;
  if (!root || !scenarios) return;

  const tabs = [...root.querySelectorAll('[data-showcase-tab]')];
  const panels = [...root.querySelectorAll('[data-showcase-panel]')];
  const arrows = [...root.querySelectorAll('[data-showcase-direction]')];
  const frame = root.querySelector('.sc-frame');
  if (!tabs.length || tabs.length !== panels.length) return;

  let activeIndex = 0;
  let stageVisible = false;
  let interactionPaused = false;
  let autoTimer;

  function stopAutoAdvance() {
    window.clearTimeout(autoTimer);
    autoTimer = undefined;
  }

  function scheduleAutoAdvance() {
    stopAutoAdvance();
    if (!stageVisible || interactionPaused || document.hidden || scenarios.motionConstrained()) return;
    autoTimer = window.setTimeout(() => {
      activate((activeIndex + 1) % panels.length);
      scheduleAutoAdvance();
    }, 7800);
  }

  function playActivePanel() {
    const panel = panels[activeIndex];
    scenarios.play(panel, panel.dataset.widgetScenario);
  }

  function activate(nextIndex, moveFocus = false) {
    const previous = panels[activeIndex];
    activeIndex = ((nextIndex % panels.length) + panels.length) % panels.length;
    scenarios.cancel(previous);
    tabs.forEach((tab, index) => {
      const active = index === activeIndex;
      tab.classList.toggle('on', active);
      tab.setAttribute('aria-selected', String(active));
      tab.setAttribute('tabindex', active ? '0' : '-1');
      panels[index].classList.toggle('current', active);
      panels[index].hidden = !active;
    });
    arrows.forEach((arrow) => {
      const direction = Number(arrow.dataset.showcaseDirection);
      arrow.disabled = (direction < 0 && activeIndex === 0)
        || (direction > 0 && activeIndex === panels.length - 1);
    });
    if (stageVisible) playActivePanel();
    if (moveFocus) tabs[activeIndex].focus();
  }

  tabs.forEach((tab, index) => tab.addEventListener('click', () => {
    activate(index);
    scheduleAutoAdvance();
  }));
  arrows.forEach((arrow) => arrow.addEventListener('click', () => {
    activate(activeIndex + Number(arrow.dataset.showcaseDirection), true);
    scheduleAutoAdvance();
  }));
  root.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowRight') activate(activeIndex + 1, true);
    else if (event.key === 'ArrowLeft') activate(activeIndex - 1, true);
    else if (event.key === 'Home') activate(0, true);
    else if (event.key === 'End') activate(panels.length - 1, true);
    else return;
    scheduleAutoAdvance();
    event.preventDefault();
  });

  if (frame) {
    frame.addEventListener('pointerenter', () => {
      interactionPaused = true;
      stopAutoAdvance();
      if (!scenarios.motionConstrained()) frame.classList.add('hovm');
    });
    frame.addEventListener('pointerleave', () => {
      interactionPaused = false;
      frame.classList.remove('hovm');
      scheduleAutoAdvance();
    });
    frame.addEventListener('pointermove', (event) => {
      if (!frame.classList.contains('hovm')) return;
      const bounds = frame.getBoundingClientRect();
      frame.style.setProperty('--mx', `${event.clientX - bounds.left}px`);
      frame.style.setProperty('--my', `${event.clientY - bounds.top}px`);
      const cursor = frame.querySelector('.sc-cursor');
      if (cursor) {
        cursor.style.left = `${event.clientX - bounds.left}px`;
        cursor.style.top = `${event.clientY - bounds.top}px`;
      }
    });
  }

  root.addEventListener('focusin', () => {
    interactionPaused = true;
    stopAutoAdvance();
  });
  root.addEventListener('focusout', (event) => {
    if (root.contains(event.relatedTarget)) return;
    interactionPaused = false;
    scheduleAutoAdvance();
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && stageVisible) playActivePanel();
    scheduleAutoAdvance();
  });

  root.dataset.showcaseEnhanced = 'true';
  activate(0);

  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver(([entry]) => {
      const wasVisible = stageVisible;
      stageVisible = entry.isIntersecting;
      if (stageVisible && !wasVisible) playActivePanel();
      if (!stageVisible) scenarios.cancel(panels[activeIndex]);
      scheduleAutoAdvance();
    }, { threshold: 0.25 });
    observer.observe(root);
  } else {
    stageVisible = true;
    playActivePanel();
    scheduleAutoAdvance();
  }
})();
