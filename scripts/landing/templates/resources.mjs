import { escapeHtml } from '../escape-html.mjs';
import { routeHref } from './route-links.mjs';

function renderEvaluatorPath({ locale, content }) {
  return `<ol class="resource-path__list">${content.routeLinks.map((step, index) => `<li><span class="resource-path__number" aria-hidden="true">${String(index + 1).padStart(2, '0')}</span><a href="${escapeHtml(routeHref(locale, step.route))}"><span>${escapeHtml(step.label)}</span><span aria-hidden="true">↗</span></a></li>`).join('')}</ol>`;
}

export function renderResourcesPage({ page, language, locale }) {
  const content = language.resources;
  if (!content?.routesTitle || !Array.isArray(content.routeLinks) || content.routeLinks.length !== 3 || !Array.isArray(content.faqs) || content.faqs.length === 0) {
    throw new Error('Resources page requires an evaluator path');
  }
  return `<div class="page-shell page-shell--resources">
    <section class="page-intro page-intro--resources container" aria-labelledby="page-title" data-reveal>
      <p class="eyebrow">${escapeHtml(page.eyebrow)}</p>
      <h1 id="page-title">${escapeHtml(page.heading)}</h1>
      <p class="page-intro__lead">${escapeHtml(page.intro)}</p>
      <p class="page-intro__context">${escapeHtml(content.introNote)}</p>
    </section>
    <section class="resource-path container" aria-labelledby="resource-path-title">
      <div class="resource-path__header" data-reveal><p class="eyebrow">${escapeHtml(content.routesKicker)}</p><h2 id="resource-path-title">${escapeHtml(content.routesTitle)}</h2><p>${escapeHtml(content.routesLead)}</p></div>
      ${renderEvaluatorPath({ locale, content })}
    </section>
    <section class="resource-note container" aria-labelledby="resource-note-title" data-reveal>
      <div class="resource-note__mark" aria-hidden="true">N/</div>
      <div><p class="eyebrow">${escapeHtml(content.faqKicker)}</p><h2 id="resource-note-title">${escapeHtml(content.faqTitle)}</h2><dl>${content.faqs.map((item) => `<div><dt>${escapeHtml(item.title)}</dt><dd>${escapeHtml(item.body)}</dd></div>`).join('')}</dl></div>
    </section>
  </div>`;
}
