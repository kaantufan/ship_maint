import { SALES_EMAIL } from '../config.mjs';
import { escapeHtml } from '../escape-html.mjs';
import { createMailto } from '../mailto.mjs';
import { routeHref } from './route-links.mjs';

function renderPrinciples({ principles }) {
  return `<ol class="about-principles__list">${principles.map((principle, index) => `<li><span class="about-principles__number" aria-hidden="true">${String(index + 1).padStart(2, '0')}</span><div><h3>${escapeHtml(principle.title)}</h3><p>${escapeHtml(principle.body)}</p></div></li>`).join('')}</ol>`;
}

export function renderAboutPage({ page, language, locale }) {
  const content = language.about;
  if (!content?.quote || !Array.isArray(content.principles) || content.principles.length < 3) {
    throw new Error('About page requires a typographic narrative');
  }
  const mailto = createMailto({ to: SALES_EMAIL, subject: locale === 'tr' ? 'Neryth Görüşme Talebi' : 'Neryth Conversation Request' });
  return `<div class="page-shell page-shell--about">
    <section class="page-intro page-intro--about container" aria-labelledby="page-title" data-reveal>
      <p class="eyebrow">${escapeHtml(page.eyebrow)}</p>
      <h1 id="page-title">${escapeHtml(page.heading)}</h1>
      <p class="page-intro__lead">${escapeHtml(page.intro)}</p>
    </section>
    <section class="about-quote container" aria-label="${escapeHtml(content.quoteLabel)}" data-reveal><p class="about-quote__mark" aria-hidden="true">“</p><blockquote>${escapeHtml(content.quote)}</blockquote><p class="about-quote__caption">${escapeHtml(content.quoteCaption)}</p></section>
    <section class="about-principles container" aria-labelledby="principles-title">
      <div class="about-principles__intro" data-reveal><p class="eyebrow">${escapeHtml(content.principlesKicker)}</p><h2 id="principles-title">${escapeHtml(content.principlesTitle)}</h2><p>${escapeHtml(content.principlesLead)}</p></div>
      ${renderPrinciples({ principles: content.principles })}
    </section>
    <section class="page-cta page-cta--about container" aria-labelledby="about-cta-title" data-reveal>
      <div><p class="eyebrow">${escapeHtml(content.ctaKicker)}</p><h2 id="about-cta-title">${escapeHtml(content.ctaTitle)}</h2><p>${escapeHtml(content.ctaBody)}</p></div>
      <div class="page-cta__actions"><a class="button button--amber" href="${escapeHtml(mailto)}">${escapeHtml(content.ctaLabel)} <span aria-hidden="true">↗</span></a><a class="text-link" href="${escapeHtml(routeHref(locale, 'product'))}">${escapeHtml(language.actions.learnMore)} <span aria-hidden="true">↗</span></a></div>
    </section>
  </div>`;
}
