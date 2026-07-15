function activateTab(tabList, nextTab) {
  const tabs = [...tabList.querySelectorAll('[data-product-proof-tab]')];
  const container = tabList.closest('[data-product-proof-controller]');
  if (!container || !tabs.includes(nextTab)) return;
  container.dataset.enhanced = 'true';

  for (const tab of tabs) {
    const selected = tab === nextTab;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    const controls = tab.getAttribute('aria-controls');
    const panel = [...container.querySelectorAll('[data-product-proof-panel]')]
      .find((candidate) => candidate.id === controls);
    if (panel) {
      panel.dataset.proofActive = String(selected);
      panel.setAttribute('aria-hidden', String(!selected));
      panel.tabIndex = selected ? 0 : -1;
      if ('inert' in panel) panel.inert = !selected;
    }
  }
}

for (const tabList of document.querySelectorAll('[data-product-proof-controller] [role="tablist"]')) {
  const initialTab = tabList.querySelector('[data-product-proof-tab][aria-selected="true"]');
  if (initialTab) activateTab(tabList, initialTab);

  tabList.addEventListener('click', (event) => {
    const tab = event.target instanceof Element ? event.target.closest('[data-product-proof-tab]') : null;
    if (tab) activateTab(tabList, tab);
  });

  tabList.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const tabs = [...tabList.querySelectorAll('[data-product-proof-tab]')];
    const current = tabs.indexOf(document.activeElement);
    if (current < 0) return;
    event.preventDefault();
    const nextIndex = event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? tabs.length - 1
        : (current + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    activateTab(tabList, tabs[nextIndex]);
    tabs[nextIndex].focus();
  });
}
