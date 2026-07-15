import { APP_ORIGIN, SALES_EMAIL } from '../config.mjs';
import { escapeHtml } from '../escape-html.mjs';
import { createMailto } from '../mailto.mjs';
import { renderResponsiveMedia } from './media.mjs';
import { routeHref } from './route-links.mjs';

function renderModules(modules, locale) {
  const availability = {
    all: locale === 'tr' ? 'Tüm sektörler' : 'All sectors',
    dependent: locale === 'tr' ? 'Sektöre bağlı' : 'Sector-dependent',
  };
  return `<ol class="product-journey__steps">${modules.map((module, index) => `<li class="product-step" data-capability-group>
    <span class="product-step__number" aria-hidden="true">${String(index + 1).padStart(2, '0')}</span>
    <div class="product-capture" data-reveal data-reveal-order="${index % 2}"><div class="product-capture__meta"><p class="eyebrow">${escapeHtml(module.name)}</p><span class="availability-tag" data-availability="${index === 7 ? 'sector-dependent' : 'all-sectors'}">${escapeHtml(index === 7 ? availability.dependent : availability.all)}</span></div><h3>${escapeHtml(module.title)}</h3><p>${escapeHtml(module.body)}</p></div>
  </li>`).join('')}</ol>`;
}

function renderProofStrip(items, locale) {
  const label = locale === 'tr' ? 'Ürün bilgileri' : 'Product facts';
  return `<ul class="product-proof-strip" aria-label="${escapeHtml(label)}">${items.map((item) => `<li data-product-proof-item>${escapeHtml(item)}</li>`).join('')}</ul>`;
}

function renderProofTabs({ tabs, syntheticLabel, locale }) {
  const label = locale === 'tr' ? 'Ürün akışları' : 'Product workflows';
  const tabList = tabs.map((tab, index) => `<button type="button" role="tab" id="product-proof-tab-${escapeHtml(tab.id)}" aria-controls="product-proof-panel-${escapeHtml(tab.id)}" aria-selected="${index === 0}" tabindex="${index === 0 ? '0' : '-1'}" data-product-proof-tab="${escapeHtml(tab.id)}">${escapeHtml(tab.label)}</button>`).join('');
  const panels = tabs.map((tab, index) => `<article role="tabpanel" id="product-proof-panel-${escapeHtml(tab.id)}" aria-labelledby="product-proof-tab-${escapeHtml(tab.id)}" tabindex="0" aria-hidden="false" data-product-proof-panel="${escapeHtml(tab.id)}" data-proof-active="${index === 0}"><div class="product-proof-tabs__index" aria-hidden="true">${String(index + 1).padStart(2, '0')}</div><div><p class="eyebrow">${escapeHtml(syntheticLabel)}</p><h3>${escapeHtml(tab.title)}</h3><p>${escapeHtml(tab.body)}</p></div><div class="product-proof-tabs__visual" aria-hidden="true"><span></span><span></span><span></span></div></article>`).join('');
  return `<div class="product-proof-tabs" data-product-proof-controller><div role="tablist" aria-label="${escapeHtml(label)}">${tabList}</div><div class="product-proof-tabs__panels">${panels}</div></div>`;
}

export function renderProductPage({ page, language, locale, assetMap }) {
  const content = language.product;
  if (!Array.isArray(content?.modules) || content.modules.length !== 8 || !Array.isArray(content.proofStrip) || content.proofStrip.length !== 4 || !Array.isArray(content.proofTabs) || content.proofTabs.length !== 4) throw new Error('Product page requires the approved capability and proof contract');
  const actionLabel = locale === 'tr' ? 'Demo talep et' : 'Request demo';
  const mailto = createMailto({ to: SALES_EMAIL, subject: locale === 'tr' ? 'Neryth Demo Talebi' : 'Neryth Demo Request' });
  return `<div class="page-shell page-shell--product">
    <section class="page-intro page-intro--product container" aria-labelledby="page-title" data-reveal>
      <p class="eyebrow">${escapeHtml(page.eyebrow)}</p>
      <h1 id="page-title">${escapeHtml(page.heading)}</h1>
      <p class="page-intro__lead">${escapeHtml(page.intro)}</p>
      ${renderProofStrip(content.proofStrip, locale)}
      <div class="page-intro__actions"><a class="button button--amber" href="${escapeHtml(mailto)}">${escapeHtml(actionLabel)}</a><a class="button button--quiet" href="${escapeHtml(`${APP_ORIGIN}/login`)}">${escapeHtml(language.actions.appLogin)}</a></div>
    </section>
    <section class="product-proof container" aria-labelledby="product-proof-title">
      <div class="product-proof__intro"><p class="eyebrow">${escapeHtml(content.kicker)}</p><h2 id="product-proof-title">${escapeHtml(content.lead)}</h2></div>
      ${renderResponsiveMedia({ id: 'product-field', locale, assetMap, className: 'product-field-slot', loading: 'lazy', fetchPriority: 'low' })}
      ${renderModules(content.modules, locale)}
    </section>
    <section class="honest-process honest-process--product container" aria-labelledby="product-tour-title"><div data-reveal><p class="eyebrow"><span class="availability-tag" data-availability="private-beta">${escapeHtml(locale === 'tr' ? 'Özel beta' : 'Private beta')}</span></p><h2 id="product-tour-title">${escapeHtml(content.proofTitle)}</h2><p>${escapeHtml(content.proofLead)}</p></div>${renderProofTabs({ tabs: content.proofTabs, syntheticLabel: content.syntheticLabel, locale })}</section>
    <section class="page-cta container" aria-labelledby="product-cta-title" data-reveal><div><h2 id="product-cta-title">${escapeHtml(content.ctaTitle)}</h2><p>${escapeHtml(content.ctaBody)}</p></div><div class="page-cta__actions"><a class="button button--amber" href="${escapeHtml(mailto)}">${escapeHtml(actionLabel)}</a><a class="text-link" href="${escapeHtml(routeHref(locale, 'solutions'))}">${escapeHtml(locale === 'tr' ? 'Çözümleri gör' : 'See solutions')}</a></div></section>
  </div>`;
}
