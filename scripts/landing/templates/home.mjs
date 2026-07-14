import { MEDIA_CONTRACT, SALES_EMAIL } from '../config.mjs';
import { escapeHtml } from '../escape-html.mjs';
import { createMailto } from '../mailto.mjs';
import { routeHref } from './route-links.mjs';
import { renderSectorAtlas } from './sectors.mjs';

const demoSubjects = Object.freeze({
  tr: 'Neryth Demo Talebi',
  en: 'Neryth Demo Request',
});

function renderList(items, className = '') {
  const classes = className ? ` class="${escapeHtml(className)}"` : '';
  return `<ul${classes}>${items.map((item, index) => `<li data-motion-item="${index + 1}"><span class="home-list__marker" aria-hidden="true">0${index + 1}</span><span>${escapeHtml(item)}</span></li>`).join('')}</ul>`;
}

function renderStory(states) {
  const stateIds = ['opened', 'assigned', 'field', 'synced', 'reported'];
  return `<ol class="home-story__states">${states.map((state, index) => `<li data-story-step="${stateIds[index] ?? `step-${index + 1}`}" data-motion-item="${index + 1}"><span class="home-story__step" aria-hidden="true">0${index + 1}</span><span class="home-story__state">${escapeHtml(state)}</span></li>`).join('')}</ol>`;
}

function renderHeroMedia({ locale, assetMap = {} }) {
  const label = locale === 'tr'
    ? 'Sentetik bakım kaydı: saha sinyali ve sonraki adım'
    : 'Synthetic maintenance record: field signal and next step';
  const signalLabel = locale === 'tr' ? 'Saha sinyali' : 'Field signal';
  const meterLabel = locale === 'tr' ? 'Sayaç okuması' : 'Meter reading';
  const nextLabel = locale === 'tr' ? 'Sonraki adım' : 'Next step';
  const signalValue = locale === 'tr' ? 'Basınç dalgalanması' : 'Pressure variation';
  const nextValue = locale === 'tr' ? 'İnceleme bekliyor' : 'Inspection queued';
  const imageAlt = MEDIA_CONTRACT.find((media) => media.id === 'home-hero')?.alt?.[locale];
  if (!imageAlt) throw new Error(`Missing home hero media alt contract: ${locale}`);

  const asset = (file) => assetMap[`img/${file}`] ?? assetMap[file];
  const desktopAvif = asset('hero-field-1500.avif');
  const desktopWebp = asset('hero-field-1500.webp');
  const mediumAvif = asset('hero-field-960.avif');
  const mediumWebp = asset('hero-field-960.webp');
  const mobileAvif = asset('hero-field-mobile-768.avif');
  const mobileWebp = asset('hero-field-mobile-768.webp');
  const picture = desktopAvif && desktopWebp && mediumAvif && mediumWebp && mobileAvif && mobileWebp
    ? `<picture class="home-hero__picture">
      <source media="(max-width: 47.99rem)" type="image/avif" srcset="/${escapeHtml(mobileAvif)} 768w" sizes="100vw">
      <source media="(max-width: 47.99rem)" type="image/webp" srcset="/${escapeHtml(mobileWebp)} 768w" sizes="100vw">
      <source type="image/avif" srcset="/${escapeHtml(mediumAvif)} 960w, /${escapeHtml(desktopAvif)} 1500w" sizes="(max-width: 80rem) 92vw, 43rem">
      <source type="image/webp" srcset="/${escapeHtml(mediumWebp)} 960w, /${escapeHtml(desktopWebp)} 1500w" sizes="(max-width: 80rem) 92vw, 43rem">
      <img data-hero-image src="/${escapeHtml(desktopWebp)}" width="1500" height="938" fetchpriority="high" decoding="async" loading="eager" alt="${escapeHtml(imageAlt)}" />
    </picture>`
    : '';

  return `<div class="home-hero__media" data-hero-media data-parallax aria-label="${escapeHtml(label)}">
    <div class="home-signal-board" data-hero-fallback aria-hidden="true">
      <div class="home-signal-board__topline"><span>NERYTH / DEMO OPERATIONS</span><span>DEMO · SYNTHETIC RECORD</span></div>
      <div class="home-signal-board__line"></div>
      <p class="home-signal-board__eyebrow">${escapeHtml(signalLabel)}</p>
      <p class="home-signal-board__signal">${escapeHtml(signalValue)}</p>
      <div class="home-signal-board__metrics">
        <div><span>${escapeHtml(meterLabel)}</span><strong>72.4 <small>bar</small></strong></div>
        <div><span>${escapeHtml(nextLabel)}</span><strong>${escapeHtml(nextValue)}</strong></div>
      </div>
      <div class="home-signal-board__trace"><span></span><span></span><span></span><span></span><span></span><span></span></div>
      <div class="home-signal-board__footer"><span>WO-DEMO-2041</span><span class="home-signal-board__status">REVIEW</span></div>
    </div>
    ${picture}
  </div>`;
}

function renderClosing({ copy, locale }) {
  const mailto = createMailto({ to: SALES_EMAIL, subject: demoSubjects[locale] ?? demoSubjects.tr });
  const productHref = routeHref(locale, 'product');
  return `<section id="closing-loop" class="home-section home-closing" aria-labelledby="closing-title" data-motion-scene="closing-loop">
    <div class="container home-closing__inner" data-reveal>
      <div>
        <p class="eyebrow">${escapeHtml(locale === 'tr' ? 'Birlikte başlayalım' : 'Start together')}</p>
        <h2 id="closing-title">${escapeHtml(copy.closing.title)}</h2>
      </div>
      <div class="home-closing__actions">
        <a class="button button--amber" href="${escapeHtml(mailto)}">${escapeHtml(copy.closing.primary)} <span aria-hidden="true">↗</span></a>
        <a class="text-link text-link--light" href="${escapeHtml(productHref)}">${escapeHtml(copy.closing.secondary)} <span aria-hidden="true">↗</span></a>
      </div>
    </div>
  </section>`;
}

export function renderHome({ copy, locale = 'tr', assetMap = {} }) {
  if (!copy?.hero || !copy?.field || !copy?.sectors || !copy?.workOrder || !copy?.ai || !copy?.trust || !copy?.proof || !copy?.closing) {
    throw new Error('Incomplete home narrative content');
  }
  const mailto = createMailto({ to: SALES_EMAIL, subject: demoSubjects[locale] ?? demoSubjects.tr });
  const productHref = routeHref(locale, 'product');

  return `<div class="home-shell">
  <section id="hero" class="home-section home-hero" aria-labelledby="hero-title" data-motion-scene="hero">
    <div class="home-hero__ambient" aria-hidden="true"><span></span><span></span><span></span></div>
    <div class="container home-hero__grid">
      <div class="home-hero__copy" data-reveal>
        <p class="eyebrow">${escapeHtml(copy.hero.eyebrow)}</p>
        <h1 id="hero-title">${escapeHtml(copy.hero.title)}</h1>
        <p class="home-hero__body">${escapeHtml(copy.hero.body)}</p>
        <div class="home-hero__actions">
          <a class="button button--amber" href="${escapeHtml(mailto)}">${escapeHtml(copy.hero.primary)} <span aria-hidden="true">↗</span></a>
          <a class="text-link" href="${escapeHtml(productHref)}" data-home-secondary-cta>${escapeHtml(copy.hero.secondary)} <span aria-hidden="true">↗</span></a>
        </div>
        <p class="home-hero__note">${escapeHtml(locale === 'tr' ? 'Sentetik demo verisi · Gerçek müşteri kaydı içermez' : 'Synthetic demo data · Contains no customer record')}</p>
      </div>
      ${renderHeroMedia({ locale, assetMap })}
    </div>
  </section>

  <section id="field-truth" class="home-section home-field" aria-labelledby="field-title" data-motion-scene="field-truth">
    <div class="container home-section__grid">
      <div class="home-section__intro" data-reveal><p class="home-section__index" aria-hidden="true">01</p><p class="eyebrow">${escapeHtml(locale === 'tr' ? 'Sahadan gelen' : 'From the field')}</p><h2 id="field-title">${escapeHtml(copy.field.title)}</h2></div>
      <div class="home-field__evidence" data-reveal><div class="home-field__media" data-media-slot="product-field" data-parallax aria-hidden="true"><span></span><span></span><span></span></div>${renderList(copy.field.items, 'home-evidence-list')}</div>
    </div>
  </section>

  ${renderSectorAtlas({ locale, compact: true })}

  <section id="work-order-story" class="home-section home-story" aria-labelledby="work-order-title" data-motion-scene="work-order-story">
    <div class="container home-story__grid">
      <div class="home-story__record" data-story-record data-reveal>
        <p class="home-section__index" aria-hidden="true">03</p>
        <p class="eyebrow">${escapeHtml(locale === 'tr' ? 'Kayıt zinciri' : 'Record chain')}</p>
        <h2 id="work-order-title">${escapeHtml(copy.workOrder.title)}</h2>
        <p class="home-record-id">WO-DEMO-2041</p>
        <p class="home-story__caption">${escapeHtml(locale === 'tr' ? 'Neryth Demo Operations · Sentetik senaryo' : 'Neryth Demo Operations · Synthetic scenario')}</p>
        <div class="home-story__signal" data-story-signal aria-hidden="true">
          <svg viewBox="0 0 160 96" width="160" height="96" focusable="false" role="presentation">
            <path class="home-story__signal-path" data-signal-path d="M 8 48 C 20 48 22 30 36 30 S 50 66 64 66 S 80 22 96 22 S 114 54 132 54 S 146 42 152 42"></path>
            <path class="home-story__signal-path home-story__signal-path--echo" data-signal-path data-signal-path-echo d="M 8 66 C 22 66 28 56 40 56 S 54 76 68 76 S 84 48 98 48 S 114 64 128 64 S 144 58 152 58"></path>
          </svg>
        </div>
      </div>
      <div class="home-story__timeline" data-reveal><p class="home-story__label">${escapeHtml(locale === 'tr' ? 'İş emrinin beş durağı' : 'Five states of one work order')}</p>${renderStory(copy.workOrder.states)}</div>
    </div>
  </section>

  <section id="ai-receipts" class="home-section home-ai" aria-labelledby="ai-title" data-motion-scene="ai-receipts">
    <div class="container home-section__grid">
      <div class="home-section__intro" data-reveal><p class="home-section__index" aria-hidden="true">04</p><p class="eyebrow">${escapeHtml(locale === 'tr' ? 'Bakım bilgisinde' : 'In maintenance knowledge')}</p><h2 id="ai-title">${escapeHtml(copy.ai.title)}</h2></div>
      <div class="home-ai__receipt" data-reveal><p class="home-ai__quote">${escapeHtml(locale === 'tr' ? 'Bir sonraki kararı destekleyen kaynak görünür kalır.' : 'The source behind the next decision stays visible.')}</p><p class="home-ai__source"><span class="home-record-id">MAN-DEMO-001</span><span class="home-ai__label">${escapeHtml(locale === 'tr' ? 'Sentetik kaynak' : 'Synthetic reference')}</span><cite>${escapeHtml(copy.ai.citation)}</cite></p></div>
    </div>
  </section>

  <section id="trust-boundary" class="home-section home-trust" aria-labelledby="trust-title" data-motion-scene="trust-boundary">
    <div class="container home-section__grid">
      <div class="home-section__intro" data-reveal><p class="home-section__index" aria-hidden="true">05</p><p class="eyebrow">${escapeHtml(locale === 'tr' ? 'Sınırları olan' : 'Bounded by design')}</p><h2 id="trust-title">${escapeHtml(copy.trust.title)}</h2></div>
      <ol class="home-trust__layers">${copy.trust.items.map((item, index) => `<li data-trust-layer="${index + 1}" data-motion-item="${index + 1}"><span class="home-trust__number" aria-hidden="true">0${index + 1}</span><span>${escapeHtml(item)}</span></li>`).join('')}</ol>
    </div>
  </section>

  <section id="proof" class="home-section home-proof" aria-labelledby="proof-title" data-motion-scene="proof">
    <div class="container home-proof__inner" data-reveal><p class="home-section__index" aria-hidden="true">06</p><div><p class="eyebrow">${escapeHtml(locale === 'tr' ? 'Gerçekçi başlangıç' : 'A realistic start')}</p><h2 id="proof-title">${escapeHtml(copy.proof.title)}</h2><p class="home-proof__body">${escapeHtml(copy.proof.body)}</p><ul class="home-proof__stripe">${copy.proof.items.map((item) => `<li data-home-proof-item>${escapeHtml(item)}</li>`).join('')}</ul></div></div>
  </section>

  ${renderClosing({ copy, locale })}
</div>`;
}
