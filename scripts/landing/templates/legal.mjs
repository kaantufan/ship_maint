import { FOUNDING_TEAM } from '../config.mjs';
import { escapeHtml } from '../escape-html.mjs';
import { validateClaims, validateLegalDocuments } from '../claims-check.mjs';
import { LEGAL_ROUTE_DEFINITIONS } from '../content/claims.mjs';

// Resolves a document link to the normal legal page; a caller may supply its own resolver (in-app copies).
const defaultHrefFor = (routeId, locale) => LEGAL_ROUTE_DEFINITIONS.find((definition) => definition.id === routeId)?.[locale];

function renderBody(document, hrefFor) {
  if (typeof document.body === 'string') return `<section><p>${escapeHtml(document.body)}</p></section>`;
  return document.sections.map((section, index) => {
    const paragraphs = Array.isArray(section.body) ? section.body : [section.body];
    const number = String(index + 1).padStart(2, '0');
    const target = section.link && hrefFor(section.link.route, document.locale);
    const link = target ? `<p><a href="${escapeHtml(target)}">${escapeHtml(section.link.label)}</a></p>` : '';
    return `<section id="section-${index + 1}"><h2><span class="n" aria-hidden="true">${number}</span>${escapeHtml(section.heading)}</h2>${paragraphs.map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`).join('')}${link}</section>`;
  }).join('');
}

function renderToc(document, locale) {
  if (!Array.isArray(document.sections)) return '';
  const label = locale === 'tr' ? 'Bu sayfada' : 'On this page';
  return `<nav class="legal-toc" aria-label="${escapeHtml(label)}"><span class="toc-lab">${escapeHtml(label)}</span>${document.sections.map((section, index) => `<a href="#section-${index + 1}"><span class="n" aria-hidden="true">${String(index + 1).padStart(2, '0')}</span>${escapeHtml(section.heading)}</a>`).join('')}</nav>`;
}

function renderClaims(claims, locale) {
  const localized = claims.filter((claim) => !claim.locale || claim.locale === locale);
  if (localized.length === 0) return '';
  return `<ul class="legal-document__claims">${localized.map((claim) => `<li>${escapeHtml(claim.text)}</li>`).join('')}</ul>`;
}

/**
 * Render the exact copy from an approved document. This renderer deliberately
 * has no fallback prose: an invalid or missing document must fail before the
 * route is created by the landing build.
 */
export function renderLegalPage({ document, claims = [], locale = 'tr', hrefFor = defaultHrefFor }) {
  const [approvedDocument] = validateLegalDocuments(document ? [document] : []);
  const approvedClaims = validateClaims(claims);
  const labels = locale === 'tr'
    ? { effective: 'Yürürlük tarihi', version: 'Sürüm', operator: 'Hukuki işletmeci', status: 'Statü', founders: 'Kurucu ekip', contact: 'İletişim' }
    : { effective: 'Effective date', version: 'Version', operator: 'Legal operator', status: 'Status', founders: 'Founding team', contact: 'Contact' };
  const status = locale === 'tr' ? 'Bireysel işletmeci' : 'Individual operator';
  const founders = FOUNDING_TEAM.map(({ name, role }) => {
    const label = role === 'product-engineering' ? 'Product & Engineering' : 'Marketing & Growth';
    return `${name} · ${label}`;
  }).join(' / ');
  const identityNote = locale === 'tr'
    ? 'Kurucu ekip rolleri ürün ve pazar sorumluluklarını gösterir. Mevcut sözleşme tarafı ve veri sorumlusu, ilgili belgede aksi resmen yayımlanana kadar Kaan Tufan’dır.'
    : 'Founding-team roles describe product and market responsibilities. Kaan Tufan remains the current contracting party and first-party data controller until a formal replacement is published in the relevant document.';
  return `<section class="legal-hero">
  <div class="legal-hero-rail">
    <span class="kicker">${escapeHtml(approvedDocument.navLabel || approvedDocument.title)}</span>
    <h1 id="page-title">${escapeHtml(approvedDocument.title)}</h1>
    <p class="lead">${escapeHtml(approvedDocument.description || approvedDocument.title)}</p>
    <div class="legal-meta">
      <div><span class="lab">${labels.effective}</span><time class="val" datetime="${escapeHtml(approvedDocument.effectiveDate)}">${escapeHtml(approvedDocument.effectiveDate)}</time></div>
      <div><span class="lab">${labels.version}</span><span class="val">${escapeHtml(approvedDocument.version)}</span></div>
      <div><span class="lab">${labels.operator}</span><span class="val">${escapeHtml(`${approvedDocument.operator.tradingName} / ${approvedDocument.operator.name} / ${approvedDocument.operator.country}`)}</span></div>
      <div><span class="lab">${labels.status}</span><span class="val">${escapeHtml(status)}</span></div>
      <div><span class="lab">${labels.founders}</span><span class="val">${escapeHtml(founders)}</span></div>
      <div><span class="lab">${labels.contact}</span><span class="val">${escapeHtml(approvedDocument.contact)}</span></div>
    </div>
    <p class="legal-identity-note">${escapeHtml(identityNote)}</p>
  </div>
</section>
<section class="legal-body" aria-labelledby="page-title">
  <div class="legal-rail">
    ${renderToc(approvedDocument, locale)}
    <article class="legal-article">${renderBody(approvedDocument, hrefFor)}${approvedDocument.id === 'security' ? renderClaims(approvedClaims, locale) : ''}</article>
  </div>
</section>`;
}
