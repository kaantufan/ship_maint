import { escapeHtml } from '../escape-html.mjs';
import { validateClaims, validateLegalDocuments } from '../claims-check.mjs';

function renderBody(document) {
  if (typeof document.body === 'string') return `<p>${escapeHtml(document.body)}</p>`;
  return document.sections.map((section) => {
    const paragraphs = Array.isArray(section.body) ? section.body : [section.body];
    return `<section class="legal-document__section"><h2>${escapeHtml(section.heading)}</h2>${paragraphs.map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`).join('')}</section>`;
  }).join('');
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
  const updated = approvedDocument.approvedAt
    ? `<time class="legal-document__date" datetime="${escapeHtml(approvedDocument.approvedAt)}">${escapeHtml(approvedDocument.approvedAt)}</time>`
    : '';
  return `<div class="page-shell page-shell--legal">
  <article class="legal-document container" aria-labelledby="page-title">
    <p class="eyebrow">${escapeHtml(approvedDocument.navLabel || approvedDocument.title)}</p>
    <h1 id="page-title">${escapeHtml(approvedDocument.title)}</h1>
    ${updated}
    <div class="legal-document__body">${renderBody(approvedDocument)}</div>
    ${approvedDocument.id === 'security' ? renderClaims(approvedClaims, locale) : ''}
  </article>
</div>`;
}
