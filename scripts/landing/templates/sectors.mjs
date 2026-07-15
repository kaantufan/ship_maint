import { escapeHtml } from '../escape-html.mjs';
import { AVAILABILITY_CONTRACT } from '../config.mjs';
import { en } from '../content/en.mjs';
import { tr } from '../content/tr.mjs';
import { renderResponsiveMedia } from './media.mjs';

export const SECTOR_IDS = Object.freeze([
  'default',
  'maritime',
  'aviation',
  'manufacturing',
  'facility',
  'transportation',
  'energy',
  'telecommunications',
  'agriculture',
  'construction',
  'water',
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
    if (!sector || typeof sector.name !== 'string' || typeof sector.proofLine !== 'string' || !Array.isArray(sector.terms) || !Array.isArray(sector.universalCapabilities) || !Array.isArray(sector.sectorDependentModules) || !sector.availability || !Object.hasOwn(sector, 'imageKey') || typeof sector.href !== 'string') {
      throw new Error(`Incomplete sector atlas content: ${id}`);
    }
  }
  return entries;
}

function renderTerms(terms) {
  return `<ul class="sector-panel__terms">${terms.map((term) => `<li>${escapeHtml(term)}</li>`).join('')}</ul>`;
}

function renderCapabilities(capabilities, dataAttribute) {
  return `<ul class="sector-panel__capabilities" ${dataAttribute}>${capabilities.map(({ id, label }) => `<li data-capability-id="${escapeHtml(id)}">${escapeHtml(label)}</li>`).join('')}</ul>`;
}

function panelHref(href) {
  return href.replace(/#sector-([a-z-]+)$/, '#sector-panel-$1');
}

function renderFeaturedCard({ id, sector }) {
  // Point no-JS navigation at the actual panel id. The enhanced atlas accepts
  // both `sector-*` and `sector-panel-*` hashes, so this remains compatible
  // with the shorter hash written by the interaction controller.
  const href = panelHref(sector.href);
  return `<a class="sector-feature-card" href="${escapeHtml(href)}" data-sector-featured-link="${escapeHtml(id)}">
    <span class="sector-feature-card__name">${escapeHtml(sector.name)}</span>
    <span class="sector-feature-card__arrow" aria-hidden="true">↗</span>
  </a>`;
}

function renderTab({ id, sector }) {
  return `<a class="sector-tab" href="#sector-panel-${escapeHtml(id)}" data-sector-tab="${escapeHtml(id)}">${escapeHtml(sector.name)}</a>`;
}

function renderPanel({ id, sector, index, locale, assetMap }) {
  const panelId = `sector-panel-${id}`;
  const headingId = `sector-heading-${id}`;
  const mediaKey = sector.imageKey ?? `sector-${id}`;
  const labels = locale === 'tr'
    ? { all: 'Tüm sektörler', dependent: 'Sektöre bağlı', terminology: 'Tesis terminolojisi', inspect: 'Bu sektörü incele' }
    : { all: 'All sectors', dependent: 'Sector-dependent', terminology: 'Facility terminology', inspect: 'Explore this sector' };
  const dependent = sector.sectorDependentModules.length > 0
    ? `
        <div class="sector-panel__capability-group" data-sector-dependent-group>
        <span class="availability-tag" data-availability="${escapeHtml(sector.availability.sectorDependent)}">${escapeHtml(labels.dependent)}</span>
        ${renderCapabilities(sector.sectorDependentModules, 'data-sector-dependent-modules')}
      </div>`
    : '';
  return `<article class="sector-panel" id="${escapeHtml(panelId)}" aria-labelledby="${escapeHtml(headingId)}" data-sector-panel="${escapeHtml(id)}" data-image-key="${escapeHtml(mediaKey)}" data-sector-index="${index}" data-reveal data-reveal-order="${index % 2}">
    <div class="sector-panel__index" aria-hidden="true">${String(index + 1).padStart(2, '0')}</div>
    <div class="sector-panel__copy">
      <p class="eyebrow">${escapeHtml(sector.name)}</p>
      <h3 id="${escapeHtml(headingId)}">${escapeHtml(sector.proofLine)}</h3>
      <div class="sector-panel__availability">
        <div class="sector-panel__capability-group">
          <span class="availability-tag" data-availability="${escapeHtml(sector.availability.universal)}">${escapeHtml(labels.all)}</span>
          ${renderCapabilities(sector.universalCapabilities, 'data-universal-capabilities')}
        </div>${dependent}
      </div>
      <p class="sector-panel__terminology-label">${escapeHtml(labels.terminology)}</p>
      ${renderTerms(sector.terms)}
      <a class="text-link sector-panel__anchor" href="${escapeHtml(panelHref(sector.href))}">${escapeHtml(labels.inspect)} <span aria-hidden="true">#</span></a>
    </div>
    ${renderResponsiveMedia({ id: mediaKey, locale, assetMap, className: 'sector-panel__media', loading: 'lazy', fetchPriority: 'low' })}
  </article>`;
}

function renderNativeSelect({ sectors, locale }) {
  const label = locale === 'tr' ? 'Sektör seçin' : 'Choose a sector';
  return `<label class="sector-atlas__select-label" for="sector-select">${escapeHtml(label)}
    <select id="sector-select" class="sector-atlas__select" data-sector-select>
      ${SECTOR_IDS.map((id) => `<option value="${escapeHtml(id)}">${escapeHtml(sectors[id].name)}</option>`).join('')}
    </select>
  </label>`;
}

function renderFullAtlas({ language, locale, sectors, assetMap }) {
  const label = locale === 'tr' ? 'Sektörler' : 'Sectors';
  const intro = locale === 'tr'
    ? 'Sektör dili değişir; iş emrinin kayıt disiplini görünür kalır.'
    : 'The sector language changes; the record discipline of a work order stays visible.';
  const betaLabel = AVAILABILITY_CONTRACT.stage === 'private-beta' ? (locale === 'tr' ? 'Özel beta' : 'Private beta') : '';
  return `<section id="sector-atlas" class="sector-atlas sector-atlas--full" aria-labelledby="sector-atlas-title" data-sector-atlas>
    <div class="container">
      <div class="sector-atlas__header" data-reveal>
        <div><p class="eyebrow">${escapeHtml(label)}${betaLabel ? ` · ${escapeHtml(betaLabel)}` : ''}</p><h2 id="sector-atlas-title">${escapeHtml(language.home.sectors.atlasTitle)}</h2></div>
        <p class="sector-atlas__intro">${escapeHtml(intro)}</p>
      </div>
      <div class="sector-atlas__featured" aria-label="${escapeHtml(locale === 'tr' ? 'Öne çıkan sektörler' : 'Featured sectors')}">
        ${COMPACT_IDS.slice(0, 3).map((id) => renderFeaturedCard({ id, sector: sectors[id] })).join('')}
      </div>
      <div class="sector-atlas__mobile-control">${renderNativeSelect({ sectors, locale })}</div>
      <nav class="sector-atlas__tabs-wrap" aria-label="${escapeHtml(locale === 'tr' ? 'Sektör bağlantıları' : 'Sector links')}">
        <div class="sector-atlas__tabs" data-sector-tabs>
          ${SECTOR_IDS.map((id) => renderTab({ id, sector: sectors[id] })).join('')}
        </div>
      </nav>
      <div class="sector-atlas__panels">
        ${SECTOR_IDS.map((id, index) => renderPanel({ id, sector: sectors[id], index, locale, assetMap })).join('')}
      </div>
    </div>
  </section>`;
}

function renderCompactAtlas({ language, locale, sectors }) {
  const intro = locale === 'tr'
    ? 'Sektör değişir; kayıt disiplininin omurgası aynı kalır.'
    : 'The sector changes; the backbone of a good record stays clear.';
  const explore = locale === 'tr' ? '11 sektörün tamamını incele' : 'Explore all 11 sectors';
  const href = locale === 'tr' ? '/tr/cozumler/' : '/en/solutions/';
  return `<section id="sector-atlas" class="home-section home-atlas sector-atlas sector-atlas--compact" aria-labelledby="sector-title" data-sector-atlas data-motion-scene="sector-atlas">
    <div class="container home-section__grid">
      <div class="home-section__intro" data-reveal><p class="home-section__index" aria-hidden="true">02</p><p class="eyebrow">${escapeHtml(locale === 'tr' ? 'Bağlamı koruyan' : 'Context-aware')}</p><h2 id="sector-title">${escapeHtml(language.home.sectors.title)}</h2></div>
      <div class="home-atlas__body" data-reveal><p class="home-atlas__lead">${escapeHtml(intro)}</p><div class="sector-atlas__compact-list">${COMPACT_IDS.map((id) => renderFeaturedCard({ id, sector: sectors[id] })).join('')}</div><a class="text-link" href="${escapeHtml(href)}">${escapeHtml(explore)} <span aria-hidden="true">↗</span></a></div>
    </div>
  </section>`;
}

export function renderSectorAtlas({ locale = 'tr', compact = false, content, assetMap } = {}) {
  const language = getLanguage(locale, content);
  const sectors = getSectors(language);
  return compact ? renderCompactAtlas({ language, locale, sectors }) : renderFullAtlas({ language, locale, sectors, assetMap });
}
