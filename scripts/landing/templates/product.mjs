import { APP_ORIGIN } from '../config.mjs';
import { escapeHtml } from '../escape-html.mjs';

function renderJourney({ journey, language }) {
  const journeyLabel = language.locale === 'tr' ? 'Rol akışı' : 'Role journey';
  return `<article class="product-journey" data-product-journey="${escapeHtml(journey.id)}" aria-labelledby="journey-${escapeHtml(journey.id)}-title">
    <header class="product-journey__header">
      <p class="eyebrow">${escapeHtml(journeyLabel)} / ${escapeHtml(journey.role)}</p>
      <h2 id="journey-${escapeHtml(journey.id)}-title">${escapeHtml(journey.title)}</h2>
    </header>
    <ol class="product-journey__steps">
      ${journey.steps.map((step, index) => `<li class="product-step" data-product-step="${escapeHtml(step.id)}">
        <div class="product-step__number" aria-hidden="true">${String(index + 1).padStart(2, '0')}</div>
        <div class="product-capture" data-capture="synthetic" data-capture-domain="${escapeHtml(language.product.domain)}">
          <div class="product-capture__chrome"><span>${escapeHtml(language.product.domain)}</span><span>${escapeHtml(language.product.syntheticLabel)}</span></div>
          <div class="product-capture__body"><p class="eyebrow">${escapeHtml(language.locale === 'tr' ? `Adım ${index + 1}` : `Step ${index + 1}`)}</p><h3>${escapeHtml(step.label)}</h3><p>${escapeHtml(step.detail)}</p><p class="product-capture__signal"><span>${escapeHtml(step.signal)}</span><span aria-hidden="true">↗</span></p></div>
        </div>
      </li>`).join('')}
    </ol>
  </article>`;
}

export function renderProductPage({ page, language, locale }) {
  const content = language.product;
  if (!content?.journeys || content.journeys.length !== 2) throw new Error('Product proof requires two role journeys');
  const actionLabel = locale === 'tr' ? 'Demo planla' : 'Plan a demo';
  const productHref = `${APP_ORIGIN}/login`;
  return `<div class="page-shell page-shell--product">
    <section class="page-intro page-intro--product container" aria-labelledby="page-title">
      <p class="eyebrow">${escapeHtml(page.eyebrow)}</p>
      <h1 id="page-title">${escapeHtml(page.heading)}</h1>
      <p class="page-intro__lead">${escapeHtml(page.intro)}</p>
      <p class="page-intro__context">${escapeHtml(content.lead)}</p>
      <div class="page-intro__actions"><a class="button button--amber" href="mailto:sales@neryth.com">${escapeHtml(actionLabel)}</a><a class="button button--quiet" href="${escapeHtml(productHref)}">${escapeHtml(language.actions.appLogin)}</a></div>
    </section>
    <section class="product-proof container" aria-labelledby="product-proof-title">
      <div class="product-proof__intro"><p class="eyebrow">${escapeHtml(content.kicker)}</p><h2 id="product-proof-title">${escapeHtml(locale === 'tr' ? 'Tek bir bakım kaydı, iki net yol.' : 'One maintenance record, two clear paths.')}</h2><p>${escapeHtml(locale === 'tr' ? 'Aşağıdaki ekranlar yalnızca sentetik demo akışını gösterir; gerçek müşteri verisi içermez.' : 'The screens below show a synthetic demo flow only; they contain no customer record.')}</p></div>
      <div class="product-proof__journeys">${content.journeys.map((journey) => renderJourney({ journey, language })).join('')}</div>
    </section>
  </div>`;
}
