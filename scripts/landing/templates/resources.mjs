import { SALES_EMAIL } from '../config.mjs';
import { escapeHtml } from '../escape-html.mjs';
import { routeHref } from './route-links.mjs';

function renderEvaluatorPath({ locale, content }) {
  return `<ol class="resource-path__list">${content.pathSteps.map((step, index) => `<li><span class="resource-path__number" aria-hidden="true">${String(index + 1).padStart(2, '0')}</span><a href="${escapeHtml(routeHref(locale, step.route))}"><span>${escapeHtml(step.label)}</span><span aria-hidden="true">↗</span></a></li>`).join('')}</ol>`;
}

export function renderResourcesPage({ page, language, locale }) {
  const content = language.resources;
  if (!content?.pathTitle || !Array.isArray(content.pathSteps) || content.pathSteps.length < 3) {
    throw new Error('Resources page requires an evaluator path');
  }
  const subject = locale === 'tr' ? 'Neryth Değerlendirme Görüşmesi' : 'Neryth Evaluation Conversation';
  const mailto = `mailto:${SALES_EMAIL}?subject=${encodeURIComponent(subject)}`;
  return `<div class="page-shell page-shell--resources">
    <section class="page-intro page-intro--resources container" aria-labelledby="page-title">
      <p class="eyebrow">${escapeHtml(page.eyebrow)}</p>
      <h1 id="page-title">${escapeHtml(page.heading)}</h1>
      <p class="page-intro__lead">${escapeHtml(page.intro)}</p>
      <p class="page-intro__context">${escapeHtml(content.introNote)}</p>
    </section>
    <section class="resource-path container" aria-labelledby="resource-path-title">
      <div class="resource-path__header"><p class="eyebrow">${escapeHtml(content.pathKicker)}</p><h2 id="resource-path-title">${escapeHtml(content.pathTitle)}</h2><p>${escapeHtml(content.pathLead)}</p></div>
      ${renderEvaluatorPath({ locale, content })}
    </section>
    <section class="resource-note container" aria-labelledby="resource-note-title">
      <div class="resource-note__mark" aria-hidden="true">N/</div>
      <div><p class="eyebrow">${escapeHtml(content.noteKicker)}</p><h2 id="resource-note-title">${escapeHtml(content.noteTitle)}</h2><p>${escapeHtml(content.noteBody)}</p><a class="button button--amber" href="${escapeHtml(mailto)}">${escapeHtml(content.noteCta)} <span aria-hidden="true">↗</span></a></div>
    </section>
  </div>`;
}
