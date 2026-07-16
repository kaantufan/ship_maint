import { SALES_EMAIL } from '../config.mjs';
import { escapeHtml } from '../escape-html.mjs';
import { createMailto } from '../mailto.mjs';
import { routeHref } from './route-links.mjs';

function conversationMailto(locale) {
  const subject = locale === 'tr' ? 'Neryth Görüşme Talebi' : 'Neryth Conversation Request';
  const body = locale === 'tr'
    ? 'Sektör:\nGenel bakım ihtiyacı:\n\nGizli veya kişisel bilgi eklemeyin.'
    : 'Sector:\nGeneral maintenance need:\n\nDo not include confidential or personal information.';
  return createMailto({ to: SALES_EMAIL, subject, body });
}

export function renderContactPage({ page, language, locale }) {
  const content = language.contact;
  if (!content?.draftTitle || !Array.isArray(content.prompts) || content.prompts.length !== 2) {
    throw new Error('Contact page requires the approved email draft contract');
  }
  const mailto = conversationMailto(locale);
  return `<div class="page-shell page-shell--contact">
    <section class="page-intro page-intro--contact container" aria-labelledby="page-title" data-reveal>
      <p class="eyebrow">${escapeHtml(page.eyebrow)}</p>
      <h1 id="page-title">${escapeHtml(page.heading)}</h1>
      <p class="page-intro__lead">${escapeHtml(page.intro)}</p>
      <div class="page-intro__actions"><a class="button button--amber" href="${escapeHtml(mailto)}">${escapeHtml(content.primaryCta)}</a><a class="button button--quiet" href="${escapeHtml(routeHref(locale, 'product'))}">${escapeHtml(language.actions.learnMore)}</a></div>
    </section>
    <section class="contact-agenda container" aria-labelledby="email-copy-title">
      <div class="contact-agenda__intro" data-reveal><p class="eyebrow">${escapeHtml(content.draftKicker)}</p><h2 id="email-copy-title">${escapeHtml(content.draftTitle)}</h2><p>${escapeHtml(content.draftBody)}</p></div>
      <ol class="contact-agenda__list">${content.prompts.map((item, index) => `<li><span class="contact-agenda__number" aria-hidden="true">${String(index + 1).padStart(2, '0')}</span><p>${escapeHtml(item)}</p></li>`).join('')}</ol>
    </section>
    <section class="contact-channel container" aria-label="${escapeHtml(content.primaryCta)}" data-reveal>
      <div><p>${escapeHtml(content.note)}</p></div>
      <a class="contact-channel__email" href="${escapeHtml(mailto)}">${escapeHtml(content.primaryCta)}</a>
    </section>
  </div>`;
}
