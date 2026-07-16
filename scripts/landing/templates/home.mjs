import { SALES_EMAIL } from '../config.mjs';
import { escapeHtml } from '../escape-html.mjs';
import { createMailto } from '../mailto.mjs';
import { renderResponsiveMedia } from './media.mjs';
import { routeHref } from './route-links.mjs';
import { renderSectorAtlas } from './sectors.mjs';

const conversationSubjects = Object.freeze({
  tr: 'Neryth Görüşme Talebi',
  en: 'Neryth Conversation Request',
});

function renderList(items, className = '') {
  const classes = className ? ` class="${escapeHtml(className)}"` : '';
  return `<ul${classes}>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>`;
}

function renderHeroMedia({ locale, assetMap = {} }) {
  return `<div class="home-hero__media" data-hero-media>${renderResponsiveMedia({ id: 'home-hero', locale, assetMap, className: 'home-hero__picture', loading: 'eager', fetchPriority: 'high' })}</div>`;
}

function renderClosing({ copy, locale }) {
  const mailto = createMailto({ to: SALES_EMAIL, subject: conversationSubjects[locale] ?? conversationSubjects.tr });
  const productHref = routeHref(locale, 'product');
  return `<section id="closing-loop" class="home-section home-closing" aria-labelledby="closing-title" data-motion-scene="closing-loop"><div class="container home-closing__inner" data-reveal><div><p class="eyebrow">${escapeHtml(locale === 'tr' ? 'Birlikte başlayalım' : 'Start together')}</p><h2 id="closing-title">${escapeHtml(copy.closing.title)}</h2></div><div class="home-closing__actions"><a class="button button--amber" href="${escapeHtml(mailto)}">${escapeHtml(copy.closing.primary)} <span aria-hidden="true">↗</span></a><a class="text-link text-link--light" href="${escapeHtml(productHref)}">${escapeHtml(copy.closing.secondary)} <span aria-hidden="true">↗</span></a></div></div></section>`;
}

export function renderHome({ copy, locale = 'tr', assetMap = {} }) {
  if (!copy?.hero || !copy?.field || !copy?.sectors || !copy?.proof || !copy?.closing) throw new Error('Incomplete home narrative content');
  const mailto = createMailto({ to: SALES_EMAIL, subject: conversationSubjects[locale] ?? conversationSubjects.tr });
  const productHref = routeHref(locale, 'product');
  return `<div class="home-shell">
    <section id="hero" class="home-section home-hero" aria-labelledby="hero-title" data-motion-scene="hero"><div class="home-hero__ambient" aria-hidden="true"><span></span><span></span><span></span></div><div class="container home-hero__grid"><div class="home-hero__copy" data-reveal><p class="eyebrow">${escapeHtml(copy.hero.eyebrow)}</p><h1 id="hero-title">${escapeHtml(copy.hero.title)}</h1><p class="home-hero__body">${escapeHtml(copy.hero.body)}</p><div class="home-hero__actions"><a class="button button--amber" href="${escapeHtml(mailto)}">${escapeHtml(copy.hero.primary)} <span aria-hidden="true">↗</span></a><a class="text-link" href="${escapeHtml(productHref)}" data-home-secondary-cta>${escapeHtml(copy.hero.secondary)} <span aria-hidden="true">↗</span></a></div></div>${renderHeroMedia({ locale, assetMap })}</div></section>
    <section id="field-truth" class="home-section home-field" aria-labelledby="field-title" data-motion-scene="field-truth"><div class="container home-section__grid"><div class="home-section__intro" data-reveal><p class="eyebrow">${escapeHtml(locale === 'tr' ? 'Ürün' : 'Product')}</p><h2 id="field-title">${escapeHtml(copy.field.title)}</h2></div><div class="home-field__evidence" data-reveal>${renderResponsiveMedia({ id: 'product-field', locale, assetMap, className: 'home-field__media', loading: 'lazy', fetchPriority: 'low' })}${renderList(copy.field.items, 'home-evidence-list')}</div></div></section>
    ${renderSectorAtlas({ locale, compact: true, assetMap })}
    <section id="proof" class="home-section home-proof" aria-labelledby="proof-title" data-motion-scene="proof"><div class="container home-proof__inner" data-reveal><div><p class="eyebrow">${escapeHtml(locale === 'tr' ? 'Neryth' : 'Neryth')}</p><h2 id="proof-title">${escapeHtml(copy.proof.title)}</h2><p class="home-proof__body">${escapeHtml(copy.proof.body)}</p>${renderList(copy.proof.items, 'home-proof__stripe')}</div></div></section>
    ${renderClosing({ copy, locale })}
  </div>`;
}
