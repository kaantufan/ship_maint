const root = globalThis.document?.querySelector('[data-sector-atlas]');
const tabs = root ? [...root.querySelectorAll('[data-sector-tab]')] : [];
const panels = root ? [...root.querySelectorAll('[data-sector-panel]')] : [];
const select = root?.querySelector('[data-sector-select]');

function normalizeId(value) {
  const raw = String(value ?? '').replace(/^#/, '').replace(/^sector-(?:panel-|tab-)?/, '');
  return tabs.some((tab) => tab.dataset.sectorTab === raw) ? raw : tabs[0]?.dataset.sectorTab;
}

function setHash(id) {
  if (!id || !globalThis.history?.replaceState) return;
  const url = new URL(globalThis.location.href);
  url.hash = `sector-${id}`;
  globalThis.history.replaceState(null, '', url);
}

function scrollToPanel(id) {
  const panel = globalThis.document?.getElementById(`sector-panel-${id}`);
  const rect = panel?.getBoundingClientRect?.();
  if (!rect || typeof globalThis.scrollTo !== 'function') return;
  const headerOffset = 88;
  globalThis.scrollTo({ top: Math.max(0, rect.top + Number(globalThis.scrollY ?? 0) - headerOffset), behavior: 'auto' });
}

export function activateSector(id, { updateHash = false, focus = false, scroll = false } = {}) {
  if (!root || !tabs.length || !panels.length) return;
  const activeId = normalizeId(id);
  if (!activeId) return;
  root.dataset.enhanced = 'true';
  root.dataset.activeSector = activeId;
  for (const tab of tabs) {
    const selected = tab.dataset.sectorTab === activeId;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    if (selected && focus) tab.focus();
  }
  for (const panel of panels) panel.hidden = panel.dataset.sectorPanel !== activeId;
  if (select) select.value = activeId;
  if (updateHash) setHash(activeId);
  if (scroll) scrollToPanel(activeId);
}

function moveTab(currentId, direction) {
  const index = tabs.findIndex((tab) => tab.dataset.sectorTab === currentId);
  if (index < 0) return;
  const nextIndex = (index + direction + tabs.length) % tabs.length;
  activateSector(tabs[nextIndex].dataset.sectorTab, { updateHash: true, focus: true, scroll: true });
}

if (root) {
  const initialHash = globalThis.location?.hash ?? '';
  const initialId = normalizeId(initialHash);
  activateSector(initialId, { updateHash: false, scroll: Boolean(initialHash) });

  for (const tab of tabs) {
    tab.addEventListener('click', () => activateSector(tab.dataset.sectorTab, { updateHash: true, focus: false, scroll: true }));
    tab.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
        event.preventDefault();
        moveTab(tab.dataset.sectorTab, 1);
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
        event.preventDefault();
        moveTab(tab.dataset.sectorTab, -1);
      } else if (event.key === 'Home') {
        event.preventDefault();
        activateSector(tabs[0].dataset.sectorTab, { updateHash: true, focus: true, scroll: true });
      } else if (event.key === 'End') {
        event.preventDefault();
        activateSector(tabs.at(-1).dataset.sectorTab, { updateHash: true, focus: true, scroll: true });
      }
    });
  }

  select?.addEventListener('change', () => {
    activateSector(select.value, { updateHash: true, focus: false });
    scrollToPanel(normalizeId(select.value));
  });

  globalThis.addEventListener('hashchange', () => activateSector(globalThis.location.hash, { updateHash: false, scroll: true }));
}
