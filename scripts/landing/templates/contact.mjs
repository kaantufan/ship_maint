import { SALES_EMAIL } from '../config.mjs';
import { escapeHtml } from '../escape-html.mjs';
import { routeHref } from './route-links.mjs';

function demoMailto(locale) {
  const subject = locale === 'tr' ? 'Neryth Demo Talebi' : 'Neryth Demo Request';
  const body = locale === 'tr'
    ? 'Sektör:\nTesis sayısı:\nEn acil bakım senaryosu:'
    : 'Sector:\nNumber of facilities:\nMost urgent maintenance scenario:';
  return `mailto:${SALES_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

export function renderContactPage({ page, language, locale }) {
  const content = language.contact;
  if (!content?.agenda || !Array.isArray(content.agenda) || content.agenda.length !== 3) {
    throw new Error('Contact page requires a three-part meeting agenda');
  }
  const mailto = demoMailto(locale);
  return `<div class="page-shell page-shell--contact">
    <section class="page-intro page-intro--contact container" aria-labelledby="page-title">
      <p class="eyebrow">${escapeHtml(page.eyebrow)}</p>
      <h1 id="page-title">${escapeHtml(page.heading)}</h1>
      <p class="page-intro__lead">${escapeHtml(page.intro)}</p>
      <div class="page-intro__actions"><a class="button button--amber" href="${escapeHtml(mailto)}">${escapeHtml(content.primaryCta)} <span aria-hidden="true">↗</span></a><a class="button button--quiet" href="${escapeHtml(routeHref(locale, 'product'))}">${escapeHtml(language.actions.learnMore)}</a></div>
    </section>
    <section class="contact-agenda container" aria-labelledby="agenda-title">
      <div class="contact-agenda__intro"><p class="eyebrow">${escapeHtml(content.agendaKicker)}</p><h2 id="agenda-title">${escapeHtml(content.agendaTitle)}</h2><p>${escapeHtml(content.agendaLead)}</p></div>
      <ol class="contact-agenda__list">${content.agenda.map((item, index) => `<li><span class="contact-agenda__number" aria-hidden="true">${String(index + 1).padStart(2, '0')}</span><div><h3>${escapeHtml(item.title)}</h3><p>${escapeHtml(item.body)}</p></div></li>`).join('')}</ol>
    </section>
    <section class="contact-channel container" aria-labelledby="channel-title">
      <div><p class="eyebrow">${escapeHtml(content.channelKicker)}</p><h2 id="channel-title">${escapeHtml(content.channelTitle)}</h2><p>${escapeHtml(content.channelBody)}</p></div>
      <a class="contact-channel__email" href="${escapeHtml(`mailto:${SALES_EMAIL}`)}">${escapeHtml(SALES_EMAIL)} <span aria-hidden="true">↗</span></a>
    </section>
  </div>`;
}
