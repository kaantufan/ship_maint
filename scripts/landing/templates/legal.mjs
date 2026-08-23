import { escapeHtml } from '../escape-html.mjs';
import { validateClaims, validateLegalDocuments } from '../claims-check.mjs';

function renderBody(document) {
  if (typeof document.body === 'string') return `<section><p>${escapeHtml(document.body)}</p></section>`;
  return document.sections.map((section, index) => {
    const paragraphs = Array.isArray(section.body) ? section.body : [section.body];
    const number = String(index + 1).padStart(2, '0');
    return `<section id="section-${index + 1}"><h2><span class="n">${number}</span>${escapeHtml(section.heading)}</h2>${paragraphs.map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`).join('')}</section>`;
  }).join('');
}

function renderToc(document, locale) {
  if (!Array.isArray(document.sections)) return '';
  const label = locale === 'tr' ? 'Bu sayfada' : 'On this page';
  return `<nav class="legal-toc" aria-label="${escapeHtml(label)}"><span class="toc-lab">${escapeHtml(label)}</span>${document.sections.map((section, index) => `<a href="#section-${index + 1}"><span class="n">${String(index + 1).padStart(2, '0')}</span>${escapeHtml(section.heading)}</a>`).join('')}</nav>`;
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
export function renderLegalPage({ document, claims = [], locale = 'tr' }) {
  const [approvedDocument] = validateLegalDocuments(document ? [document] : []);
  const approvedClaims = validateClaims(claims);
  const labels = locale === 'tr'
    ? { effective: 'Yürürlük tarihi', version: 'Sürüm', operator: 'İşleten', contact: 'İletişim' }
    : { effective: 'Effective date', version: 'Version', operator: 'Operator', contact: 'Contact' };
  return `<section class="legal-hero">
  <div class="legal-hero-rail">
    <span class="kicker">${escapeHtml(approvedDocument.navLabel || approvedDocument.title)}</span>
    <h1 id="page-title">${escapeHtml(approvedDocument.title)}</h1>
    <p class="lead">${escapeHtml(approvedDocument.description || approvedDocument.title)}</p>
    <div class="legal-meta">
      <div><span class="lab">${labels.effective}</span><time class="val" datetime="${escapeHtml(approvedDocument.effectiveDate)}">${escapeHtml(approvedDocument.effectiveDate)}</time></div>
      <div><span class="lab">${labels.version}</span><span class="val">${escapeHtml(approvedDocument.version)}</span></div>
      <div><span class="lab">${labels.operator}</span><span class="val">${escapeHtml(`${approvedDocument.operator.tradingName} / ${approvedDocument.operator.name} / ${approvedDocument.operator.country}`)}</span></div>
      <div><span class="lab">${labels.contact}</span><span class="val">${escapeHtml(approvedDocument.contact)}</span></div>
    </div>
  </div>
</section>
<section class="legal-body" aria-labelledby="page-title">
  <div class="legal-rail">
    ${renderToc(approvedDocument, locale)}
    <article class="legal-article">${renderBody(approvedDocument)}${approvedDocument.id === 'security' ? renderClaims(approvedClaims, locale) : ''}</article>
  </div>
</section>`;
}
