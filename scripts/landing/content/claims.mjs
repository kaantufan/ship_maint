/**
 * Public trust claims and legal documents are intentionally empty until the
 * owner supplies the exact approved copy and its evidence trail.
 *
 * This module is the only place where a future release may add a public
 * security/legal claim. Keeping the default collections empty means a preview
 * build cannot accidentally turn an internal draft into a public promise.
 */

export const LEGAL_ROUTE_DEFINITIONS = Object.freeze([
  Object.freeze({ id: 'security', tr: '/guvenlik.html', en: '/en/security.html', required: true }),
  Object.freeze({ id: 'privacy', tr: '/gizlilik.html', en: '/en/privacy.html', required: true }),
  Object.freeze({ id: 'terms', tr: '/kosullar.html', en: '/en/terms.html', required: true }),
  Object.freeze({ id: 'dpa', tr: '/dpa.html', en: '/en/dpa.html', required: false }),
  Object.freeze({ id: 'cookies', tr: '/cerezler.html', en: '/en/cookies.html', required: true }),
]);

/**
 * Entries are added only after the owner has an auditable evidence item and a
 * reviewer has approved the exact public wording. See claims-check.mjs for
 * the fail-closed schema.
 */
export const PUBLIC_CLAIMS = Object.freeze([]);

/**
 * A document is supplied once per locale. Approved route publication requires
 * both `tr` and `en` entries for the same document id.
 */
export const LEGAL_DOCUMENTS = Object.freeze([]);
