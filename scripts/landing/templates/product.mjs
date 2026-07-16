import { APP_ORIGIN, SALES_EMAIL } from '../config.mjs';
import { escapeHtml } from '../escape-html.mjs';
import { createMailto } from '../mailto.mjs';
import { renderResponsiveMedia } from './media.mjs';
import { routeHref } from './route-links.mjs';

function renderModules(modules) {
  return `<div class="product-journey__steps">${modules.map((module, index) => `<article class="product-step" data-capability-group data-reveal data-reveal-order="${index % 2}"><h3>${escapeHtml(module.name)}</h3></article>`).join('')}</div>`;
}

export function renderProductPage({ page, language, locale, assetMap }) {
  const content = language.product;
  if (!Array.isArray(content?.modules) || content.modules.length < 3 || content.modules.length > 4 || content.modules.some((module) => typeof module?.name !== 'string')) {
    throw new Error('Product page requires three or four concise product areas');
  }
  const actionLabel = locale === 'tr' ? 'Görüşme isteyin' : 'Request a conversation';
  const mailto = createMailto({ to: SALES_EMAIL, subject: locale === 'tr' ? 'Neryth Görüşme Talebi' : 'Neryth Conversation Request' });
  return `<div class="page-shell page-shell--product">
    <section class="page-intro page-intro--product container" aria-labelledby="page-title" data-reveal>
      <p class="eyebrow">${escapeHtml(page.eyebrow)}</p>
      <h1 id="page-title">${escapeHtml(page.heading)}</h1>
      <p class="page-intro__lead">${escapeHtml(page.intro)}</p>
      <div class="page-intro__actions"><a class="button button--amber" href="${escapeHtml(mailto)}">${escapeHtml(actionLabel)}</a><a class="button button--quiet" href="${escapeHtml(`${APP_ORIGIN}/login`)}">${escapeHtml(language.actions.appLogin)}</a></div>
    </section>
    <section class="product-proof container" aria-labelledby="product-areas-title">
      <div class="product-proof__intro"><p class="eyebrow">${escapeHtml(content.kicker)}</p><h2 id="product-areas-title">${escapeHtml(content.lead)}</h2></div>
      ${renderResponsiveMedia({ id: 'product-field', locale, assetMap, className: 'product-field-slot', loading: 'lazy', fetchPriority: 'low' })}
      ${renderModules(content.modules)}
    </section>
    <section class="page-cta container" aria-labelledby="product-cta-title" data-reveal><div><h2 id="product-cta-title">${escapeHtml(content.ctaTitle)}</h2><p>${escapeHtml(content.ctaBody)}</p></div><div class="page-cta__actions"><a class="button button--amber" href="${escapeHtml(mailto)}">${escapeHtml(actionLabel)}</a><a class="text-link" href="${escapeHtml(routeHref(locale, 'solutions'))}">${escapeHtml(locale === 'tr' ? 'Çözümleri gör' : 'See solutions')}</a></div></section>
  </div>`;
}
