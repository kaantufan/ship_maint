(() => {
  'use strict';

  const root = document.querySelector('[data-showcase]');
  if (!root) return;

  const tabs = [...root.querySelectorAll('[data-showcase-tab]')];
  const panels = [...root.querySelectorAll('[data-showcase-panel]')];
  const arrows = [...root.querySelectorAll('[data-showcase-direction]')];
  const frame = root.querySelector('.sc-frame');
  if (!tabs.length || tabs.length !== panels.length) return;

  if (frame) {
    const motionAllowed = () => document.documentElement.dataset.anim !== 'off'
      && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    frame.addEventListener('pointerenter', () => {
      if (motionAllowed()) frame.classList.add('hovm');
    });
    frame.addEventListener('pointerleave', () => frame.classList.remove('hovm'));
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

  let activeIndex = 0;

  function activate(nextIndex, moveFocus = false) {
    activeIndex = Math.max(0, Math.min(tabs.length - 1, nextIndex));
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
        || (direction > 0 && activeIndex === tabs.length - 1);
    });
    if (moveFocus) tabs[activeIndex].focus();
  }

  tabs.forEach((tab, index) => tab.addEventListener('click', () => activate(index)));
  arrows.forEach((arrow) => arrow.addEventListener('click', () => {
    activate(activeIndex + Number(arrow.dataset.showcaseDirection), true);
  }));
  root.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowRight') activate(activeIndex + 1, true);
    else if (event.key === 'ArrowLeft') activate(activeIndex - 1, true);
    else if (event.key === 'Home') activate(0, true);
    else if (event.key === 'End') activate(tabs.length - 1, true);
    else return;
    event.preventDefault();
  });

  root.dataset.showcaseEnhanced = 'true';
  activate(0);
})();
