import { EN_LEGAL_DOCUMENTS } from './legal/en.mjs';
import { TR_LEGAL_DOCUMENTS } from './legal/tr.mjs';

export const LEGAL_ROUTE_DEFINITIONS = Object.freeze([
  Object.freeze({ id: 'privacy', tr: '/tr/gizlilik/', en: '/en/privacy/', required: true }),
  Object.freeze({ id: 'terms', tr: '/tr/kullanim-kosullari/', en: '/en/terms/', required: true }),
  Object.freeze({ id: 'account-deletion', tr: '/tr/hesap-silme/', en: '/en/account-deletion/', required: true }),
  Object.freeze({ id: 'cookies', tr: '/tr/cerez-politikasi/', en: '/en/cookies/', required: true }),
  Object.freeze({ id: 'refunds', tr: '/tr/iade-politikasi/', en: '/en/refunds/', required: true }),
  Object.freeze({ id: 'security', tr: '/tr/guvenlik/', en: '/en/security/', required: true }),
  Object.freeze({ id: 'dpa', tr: '/tr/dpa/', en: '/en/dpa/', required: true }),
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
export const LEGAL_DOCUMENTS = Object.freeze([
  ...TR_LEGAL_DOCUMENTS,
  ...EN_LEGAL_DOCUMENTS,
]);
