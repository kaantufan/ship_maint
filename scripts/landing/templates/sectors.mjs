import { escapeHtml } from '../escape-html.mjs';
import { en } from '../content/en.mjs';
import { tr } from '../content/tr.mjs';
import { renderResponsiveMedia } from './media.mjs';

export const SECTOR_IDS = Object.freeze([
  'default', 'maritime', 'aviation', 'manufacturing', 'facility', 'transportation',
  'energy', 'telecommunications', 'agriculture', 'construction', 'water',
]);

const COMPACT_IDS = Object.freeze(['maritime', 'aviation', 'manufacturing', 'energy', 'water']);

function getLanguage(locale, content) {
  if (content?.sectorAtlas) return content;
  if (locale === 'tr') return tr;
  if (locale === 'en') return en;
  throw new Error(`Unsupported landing locale: ${locale}`);
}

function getSectors(language) {
  const entries = language.sectorAtlas;
  if (!entries || typeof entries !== 'object') throw new Error('Missing sector atlas content');
  for (const id of SECTOR_IDS) {
    const sector = entries[id];
    if (!sector || typeof sector.name !== 'string' || typeof sector.proofLine !== 'string' || !Object.hasOwn(sector, 'imageKey') || typeof sector.href !== 'string') {
      throw new Error(`Incomplete sector atlas content: ${id}`);
    }
  }
  return entries;
}

function panelHref(href) {
  return href.replace(/#sector-([a-z-]+)$/, '#sector-panel-$1');
}

function renderFeaturedCard({ id, sector }) {
  return `<a class="sector-feature-card" href="${escapeHtml(panelHref(sector.href))}" data-sector-featured-link="${escapeHtml(id)}"><span class="sector-feature-card__name">${escapeHtml(sector.name)}</span><span class="sector-feature-card__arrow" aria-hidden="true">↗</span></a>`;
}

function renderPanel({ id, sector, locale, assetMap }) {
  const panelId = `sector-panel-${id}`;
  const headingId = `sector-heading-${id}`;
  const mediaKey = sector.imageKey ?? `sector-${id}`;
  const inspect = locale === 'tr' ? 'Bu sektörü incele' : 'Explore this sector';
  return `<article class="sector-panel" id="${escapeHtml(panelId)}" aria-labelledby="${escapeHtml(headingId)}" data-sector-panel="${escapeHtml(id)}" data-reveal>
    <div class="sector-panel__copy"><h3 id="${escapeHtml(headingId)}">${escapeHtml(sector.name)}</h3><p>${escapeHtml(sector.proofLine)}</p><a class="text-link sector-panel__anchor" href="${escapeHtml(panelHref(sector.href))}">${escapeHtml(inspect)}</a></div>
    ${renderResponsiveMedia({ id: mediaKey, locale, assetMap, className: 'sector-panel__media', loading: 'lazy', fetchPriority: 'low' })}
  </article>`;
}

function renderNativeSelect({ sectors, locale }) {
  const label = locale === 'tr' ? 'Sektör seçin' : 'Choose a sector';
  return `<label class="sector-atlas__select-label" for="sector-select">${escapeHtml(label)}<select id="sector-select" class="sector-atlas__select" data-sector-select>${SECTOR_IDS.map((id) => `<option value="${escapeHtml(id)}">${escapeHtml(sectors[id].name)}</option>`).join('')}</select></label>`;
}

function renderFullAtlas({ language, locale, sectors, assetMap }) {
  return `<section id="sector-atlas" class="sector-atlas sector-atlas--full" aria-labelledby="sector-atlas-title" data-sector-atlas><div class="container">
    <div class="sector-atlas__header" data-reveal><div><p class="eyebrow">${escapeHtml(locale === 'tr' ? 'Sektörler' : 'Sectors')}</p><h2 id="sector-atlas-title">${escapeHtml(language.home.sectors.atlasTitle)}</h2></div></div>
    <div class="sector-atlas__featured">${COMPACT_IDS.slice(0, 3).map((id) => renderFeaturedCard({ id, sector: sectors[id] })).join('')}</div>
    <div class="sector-atlas__mobile-control">${renderNativeSelect({ sectors, locale })}</div>
    <nav class="sector-atlas__tabs-wrap" aria-label="${escapeHtml(locale === 'tr' ? 'Sektör bağlantıları' : 'Sector links')}"><div class="sector-atlas__tabs" data-sector-tabs>${SECTOR_IDS.map((id) => `<a class="sector-tab" href="#sector-panel-${escapeHtml(id)}" data-sector-tab="${escapeHtml(id)}">${escapeHtml(sectors[id].name)}</a>`).join('')}</div></nav>
    <div class="sector-atlas__panels">${SECTOR_IDS.map((id) => renderPanel({ id, sector: sectors[id], locale, assetMap })).join('')}</div>
  </div></section>`;
}

function renderCompactAtlas({ language, locale, sectors }) {
  const explore = locale === 'tr' ? 'Sektörleri inceleyin' : 'Explore sectors';
  const href = locale === 'tr' ? '/tr/cozumler/' : '/en/solutions/';
  return `<section id="sector-atlas" class="home-section home-atlas sector-atlas sector-atlas--compact" aria-labelledby="sector-title" data-sector-atlas data-motion-scene="sector-atlas"><div class="container home-section__grid"><div class="home-section__intro" data-reveal><p class="eyebrow">${escapeHtml(locale === 'tr' ? 'Sektörler' : 'Sectors')}</p><h2 id="sector-title">${escapeHtml(language.home.sectors.title)}</h2></div><div class="home-atlas__body" data-reveal><div class="sector-atlas__compact-list">${COMPACT_IDS.map((id) => renderFeaturedCard({ id, sector: sectors[id] })).join('')}</div><a class="text-link" href="${escapeHtml(href)}">${escapeHtml(explore)} <span aria-hidden="true">↗</span></a></div></div></section>`;
}

export function renderSectorAtlas({ locale = 'tr', compact = false, content, assetMap } = {}) {
  const language = getLanguage(locale, content);
  const sectors = getSectors(language);
  return compact ? renderCompactAtlas({ language, locale, sectors }) : renderFullAtlas({ language, locale, sectors, assetMap });
}
