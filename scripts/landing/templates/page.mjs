import { SALES_EMAIL } from '../config.mjs';
import { escapeHtml } from '../escape-html.mjs';
import { routeHref } from './route-links.mjs';

export function renderSimplePage({ page, language, locale, routeId }) {
  const isHome = routeId === 'home';
  const actionLabel = language.actions.learnMore;
  return `<div class="page-shell${isHome ? ' page-shell--home' : ''}">
  <section class="page-intro container" aria-labelledby="page-title">
    <p class="eyebrow">${escapeHtml(page.eyebrow)}</p>
    <h1 id="page-title">${escapeHtml(page.heading)}</h1>
    <p class="page-intro__lead">${escapeHtml(page.intro)}</p>
    <div class="page-intro__actions"><a class="button button--amber" href="mailto:${escapeHtml(SALES_EMAIL)}">${escapeHtml(language.actions.contact)}</a><a class="button button--quiet" href="${escapeHtml(routeHref(locale, 'product'))}">${escapeHtml(actionLabel)}</a></div>
  </section>
  <section class="page-signal container" aria-labelledby="signal-title">
    <div class="page-signal__index" aria-hidden="true">0${isHome ? '1' : '2'}</div>
    <div><p class="eyebrow">${escapeHtml(language.locale === 'tr' ? 'Çalışma alanı' : 'Workspace')}</p><h2 id="signal-title">${escapeHtml(language.locale === 'tr' ? 'Bir sonraki adım görünür olduğunda ekip rahatlar.' : 'Teams move with more confidence when the next step is visible.')}</h2></div>
  </section>
</div>`;
}
