import { APP_ORIGIN, SALES_EMAIL } from '../config.mjs';
import { escapeHtml } from '../escape-html.mjs';
import { createMailto } from '../mailto.mjs';
import { routeHref } from './route-links.mjs';

function renderModules(modules) {
  return `<ol class="product-journey__steps">${modules.map((module, index) => `<li class="product-step">
    <span class="product-step__number" aria-hidden="true">${String(index + 1).padStart(2, '0')}</span>
    <div class="product-capture"><p class="eyebrow">${escapeHtml(module.name)}</p><h3>${escapeHtml(module.title)}</h3><p>${escapeHtml(module.body)}</p></div>
  </li>`).join('')}</ol>`;
}

export function renderProductPage({ page, language, locale }) {
  const content = language.product;
  if (!Array.isArray(content?.modules) || content.modules.length !== 8) throw new Error('Product page requires eight approved modules');
  const actionLabel = locale === 'tr' ? 'Demo talep et' : 'Request demo';
  const mailto = createMailto({ to: SALES_EMAIL, subject: locale === 'tr' ? 'Neryth Demo Talebi' : 'Neryth Demo Request' });
  return `<div class="page-shell page-shell--product">
    <section class="page-intro page-intro--product container" aria-labelledby="page-title">
      <p class="eyebrow">${escapeHtml(page.eyebrow)}</p>
      <h1 id="page-title">${escapeHtml(page.heading)}</h1>
      <p class="page-intro__lead">${escapeHtml(page.intro)}</p>
      <div class="page-intro__actions"><a class="button button--amber" href="${escapeHtml(mailto)}">${escapeHtml(actionLabel)}</a><a class="button button--quiet" href="${escapeHtml(`${APP_ORIGIN}/login`)}">${escapeHtml(language.actions.appLogin)}</a></div>
    </section>
    <section class="product-proof container" aria-labelledby="product-proof-title">
      <div class="product-proof__intro"><p class="eyebrow">${escapeHtml(content.kicker)}</p><h2 id="product-proof-title">${escapeHtml(content.lead)}</h2></div>
      ${renderModules(content.modules)}
    </section>
    <section class="honest-process container" aria-labelledby="product-tour-title"><div><p class="eyebrow">${escapeHtml(content.syntheticLabel)}</p><h2 id="product-tour-title">${escapeHtml(content.tourTitle)}</h2><p>${escapeHtml(content.tourLead)}</p></div></section>
    <section class="page-cta container" aria-labelledby="product-cta-title"><div><h2 id="product-cta-title">${escapeHtml(content.ctaTitle)}</h2><p>${escapeHtml(content.ctaBody)}</p></div><div class="page-cta__actions"><a class="button button--amber" href="${escapeHtml(mailto)}">${escapeHtml(actionLabel)}</a><a class="text-link" href="${escapeHtml(routeHref(locale, 'solutions'))}">${escapeHtml(locale === 'tr' ? 'Çözümleri gör' : 'See solutions')}</a></div></section>
  </div>`;
}
