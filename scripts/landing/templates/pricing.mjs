import { SALES_EMAIL } from '../config.mjs';
import { escapeHtml } from '../escape-html.mjs';
import { createMailto } from '../mailto.mjs';
import { routeHref } from './route-links.mjs';

export function renderPricingPage({ page, language, locale }) {
  const content = language.pricing;
  if (!content?.badge || !content.scopeNote || !content.ctaTitle || !content.ctaBody || !content.ctaLabel) {
    throw new Error('Pricing page requires concise contact content');
  }
  const subject = locale === 'tr' ? 'Neryth Görüşme Talebi' : 'Neryth Conversation Request';
  const mailto = createMailto({ to: SALES_EMAIL, subject });
  return `<div class="page-shell page-shell--pricing">
    <section class="page-intro page-intro--pricing container" aria-labelledby="page-title" data-reveal>
      <p class="eyebrow">${escapeHtml(page.eyebrow)}</p>
      <p class="beta-badge"><span class="beta-badge__dot" aria-hidden="true"></span>${escapeHtml(content.badge)}</p>
      <h1 id="page-title">${escapeHtml(page.heading)}</h1>
      <p class="page-intro__lead">${escapeHtml(page.intro)}</p>
      <p class="page-intro__context">${escapeHtml(content.scopeNote)}</p>
      <div class="page-intro__actions"><a class="button button--amber" href="${escapeHtml(mailto)}">${escapeHtml(language.actions.contact)} <span aria-hidden="true">↗</span></a><a class="button button--quiet" href="${escapeHtml(routeHref(locale, 'product'))}">${escapeHtml(language.actions.learnMore)}</a></div>
    </section>
    <section class="page-cta container" aria-labelledby="pricing-cta-title" data-reveal>
      <div><p class="eyebrow">${escapeHtml(content.ctaKicker)}</p><h2 id="pricing-cta-title">${escapeHtml(content.ctaTitle)}</h2><p>${escapeHtml(content.ctaBody)}</p></div>
      <a class="button button--amber" href="${escapeHtml(mailto)}">${escapeHtml(content.ctaLabel)} <span aria-hidden="true">↗</span></a>
    </section>
  </div>`;
}
