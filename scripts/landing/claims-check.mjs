import {
  LEGAL_DOCUMENTS,
  LEGAL_ROUTE_DEFINITIONS,
  PUBLIC_CLAIMS,
} from './content/claims.mjs';
import { LEGAL_OPERATOR } from './config.mjs';

const LOCALES = new Set(['tr', 'en']);
const APPROVED_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DRAFT_MARKERS = /\b(?:todo|fixme|draft|placeholder|lorem ipsum)\b|\blegal review(?:\s*[:—-]|\s+pending|\s+required|\s+copy)\b|do not publish|internal only/i;
const UNSUPPORTED_LEGAL_CLAIMS = /\b100% secure\b|\bguarantees? that no (?:data breach|security incident|loss)\b|\bwaive all mandatory (?:consumer )?rights\b|\bnot liable for any loss under any circumstances\b/i;
const REQUIRED_DOCUMENT_IDS = Object.freeze(
  LEGAL_ROUTE_DEFINITIONS.filter((route) => route.required).map((route) => route.id),
);
const ROUTE_IDS = new Set(LEGAL_ROUTE_DEFINITIONS.map((route) => route.id));

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cleanString(value, field, label) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${label} not approved: ${field}`);
  }
  if (DRAFT_MARKERS.test(value)) throw new Error(`${label} not approved: draft marker in ${field}`);
  return value.trim();
}

function validateDate(value, label, field = 'approvedAt') {
  if (typeof value !== 'string') throw new Error(`${label} not approved: ${field}`);
  const match = APPROVED_DATE.exec(value);
  if (!match) throw new Error(`${label} not approved: ${field}`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new Error(`${label} not approved: ${field}`);
  }
  return value;
}

function validateDocumentVersion(value, label) {
  const version = cleanString(value, 'version', label);
  if (!/^\d{4}\.\d{2}\.\d{2}$/.test(version)) throw new Error(`${label} not approved: version`);
  return version;
}

function validateOperator(value, label) {
  if (!isRecord(value)) throw new Error(`${label} not approved: operator`);
  const keys = Object.keys(value).sort();
  if (keys.join(',') !== 'country,name,status,tradingName') throw new Error(`${label} not approved: operator`);
  const normalized = Object.freeze({
    name: cleanString(value.name, 'operator.name', label),
    tradingName: cleanString(value.tradingName, 'operator.tradingName', label),
    country: cleanString(value.country, 'operator.country', label),
    status: cleanString(value.status, 'operator.status', label),
  });
  if (JSON.stringify(normalized) !== JSON.stringify(LEGAL_OPERATOR)) {
    throw new Error(`${label} not approved: operator must match the current individual operator`);
  }
  return normalized;
}

function validateContact(value, label) {
  const contact = cleanString(value, 'contact', label).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact)) throw new Error(`${label} not approved: contact`);
  return contact;
}

function validateEvidence(value, label) {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`${label} not approved: evidence`);
  }
  return value.map((item, index) => {
    if (typeof item === 'string') {
      if (!item.trim() || DRAFT_MARKERS.test(item)) throw new Error(`${label} not approved: evidence[${index}]`);
      return item.trim();
    }
    if (!isRecord(item)) throw new Error(`${label} not approved: evidence[${index}]`);
    const reference = ['id', 'label', 'title', 'url', 'ref'].find((key) => typeof item[key] === 'string' && item[key].trim());
    if (!reference || DRAFT_MARKERS.test(item[reference])) throw new Error(`${label} not approved: evidence[${index}]`);
    return item;
  });
}

function scanText(value, field, label) {
  if (typeof value === 'string') {
    if (DRAFT_MARKERS.test(value)) throw new Error(`${label} not approved: draft marker in ${field}`);
    if (UNSUPPORTED_LEGAL_CLAIMS.test(value)) throw new Error(`${label} not approved: unsupported legal claim in ${field}`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => scanText(item, `${field}[${index}]`, label));
    return;
  }
  if (isRecord(value)) {
    Object.entries(value).forEach(([key, item]) => scanText(item, `${field}.${key}`, label));
  }
}

function validateApprovalMetadata(entry, label) {
  cleanString(entry.owner, 'owner', label);
  validateEvidence(entry.evidence, label);
  cleanString(entry.reviewedBy, 'reviewedBy', label);
  validateDate(entry.approvedAt, label);
}

function validateLocale(value, label) {
  if (!LOCALES.has(value)) throw new Error(`${label} not approved: locale`);
  return value;
}

function normalizeClaim(claim, index) {
  const label = `claim ${claim?.id || index || 'unknown'}`;
  if (!isRecord(claim)) throw new Error(`claim not approved: ${index || 'unknown'}`);
  const id = cleanString(claim.id, 'id', 'claim');
  const text = cleanString(claim.text, 'text', 'claim');
  validateApprovalMetadata(claim, 'claim');
  const normalized = { ...claim, id, text, owner: claim.owner.trim(), reviewedBy: claim.reviewedBy.trim(), approvedAt: claim.approvedAt };
  if (claim.locale !== undefined) normalized.locale = validateLocale(claim.locale, label);
  scanText(normalized, 'claim', 'claim');
  return Object.freeze(normalized);
}

function normalizeSection(section, index, label) {
  if (!isRecord(section)) throw new Error(`${label} not approved: sections[${index}]`);
  const topic = cleanString(section.topic, `sections[${index}].topic`, label);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(topic)) {
    throw new Error(`${label} not approved: sections[${index}].topic`);
  }
  const heading = cleanString(section.heading, `sections[${index}].heading`, label);
  const body = section.body;
  if (typeof body === 'string') {
    cleanString(body, `sections[${index}].body`, label);
    return Object.freeze({ ...section, topic, heading, body: body.trim() });
  }
  if (Array.isArray(body) && body.length > 0) {
    const paragraphs = body.map((paragraph, paragraphIndex) => cleanString(paragraph, `sections[${index}].body[${paragraphIndex}]`, label));
    return Object.freeze({ ...section, topic, heading, body: paragraphs });
  }
  throw new Error(`${label} not approved: sections[${index}].body`);
}

function normalizeDocument(document, index) {
  const label = `document ${document?.id || index || 'unknown'}`;
  if (!isRecord(document)) throw new Error(`document not approved: ${index || 'unknown'}`);
  const id = cleanString(document.id, 'id', 'document');
  if (!ROUTE_IDS.has(id)) throw new Error(`document not approved: unknown id ${id}`);
  const locale = validateLocale(document.locale, label);
  const title = cleanString(document.title, 'title', 'document');
  validateApprovalMetadata(document, 'document');
  const effectiveDate = validateDate(document.effectiveDate, label, 'effectiveDate');
  const version = validateDocumentVersion(document.version, label);
  const operator = validateOperator(document.operator, label);
  const contact = validateContact(document.contact, label);

  let content;
  if (typeof document.body === 'string') {
    content = { body: cleanString(document.body, 'body', 'document') };
  } else if (Array.isArray(document.sections) && document.sections.length > 0) {
    content = { sections: document.sections.map((section, sectionIndex) => normalizeSection(section, sectionIndex, label)) };
  } else {
    throw new Error(`document not approved: body or sections`);
  }

  for (const field of ['description', 'navLabel']) {
    if (document[field] !== undefined) cleanString(document[field], field, 'document');
  }
  scanText(document, 'document', 'document');
  return Object.freeze({
    ...document,
    ...content,
    id,
    locale,
    title,
    owner: document.owner.trim(),
    reviewedBy: document.reviewedBy.trim(),
    approvedAt: document.approvedAt,
    effectiveDate,
    version,
    operator,
    contact,
  });
}

export function validateClaims(claims) {
  if (!Array.isArray(claims)) throw new TypeError('public claims must be an array');
  const seen = new Set();
  const normalized = claims.map(normalizeClaim);
  for (const claim of normalized) {
    const key = `${claim.id}:${claim.locale || '*'}`;
    if (seen.has(key)) throw new Error(`claim not approved: duplicate ${key}`);
    seen.add(key);
  }
  return normalized;
}

export function validateLegalDocuments(documents) {
  if (!Array.isArray(documents)) throw new TypeError('legal documents must be an array');
  const seen = new Set();
  const normalized = documents.map(normalizeDocument);
  for (const document of normalized) {
    const key = `${document.id}:${document.locale}`;
    if (seen.has(key)) throw new Error(`document not approved: duplicate ${key}`);
    seen.add(key);
  }
  for (const id of ROUTE_IDS) {
    const pair = normalized.filter((document) => document.id === id);
    if (pair.length !== 2) continue;
    const [first, second] = pair;
    for (const field of ['effectiveDate', 'version', 'contact']) {
      if (first[field] !== second[field]) throw new Error(`document not approved: ${id} locale mismatch in ${field}`);
    }
    if (JSON.stringify(first.operator) !== JSON.stringify(second.operator)) {
      throw new Error(`document not approved: ${id} locale mismatch in operator`);
    }
  }
  return normalized;
}

export function approvedClaims(claims = PUBLIC_CLAIMS) {
  return Object.freeze(validateClaims(claims));
}

export function approvedDocuments(documents = LEGAL_DOCUMENTS) {
  return Object.freeze(validateLegalDocuments(documents));
}

export function approvedLegalRoutes(documents = LEGAL_DOCUMENTS) {
  const normalized = approvedDocuments(documents);
  const byKey = new Map(normalized.map((document) => [`${document.id}:${document.locale}`, document]));
  // Legal publication is an all-or-nothing release. Publishing one approved
  // pair while another required policy is still missing would make the footer,
  // sitemap, and legal posture incomplete. Keep every legal route private until
  // all six bilingual pairs have approval metadata and evidence.
  const completeRequiredSet = REQUIRED_DOCUMENT_IDS.every((id) => (
    byKey.has(`${id}:tr`) && byKey.has(`${id}:en`)
  ));
  if (!completeRequiredSet) return Object.freeze([]);
  return Object.freeze(
    LEGAL_ROUTE_DEFINITIONS
      .filter((definition) => byKey.has(`${definition.id}:tr`) && byKey.has(`${definition.id}:en`))
      .map((definition) => Object.freeze({ ...definition })),
  );
}

export function legalReleaseGate({ claims = PUBLIC_CLAIMS, documents = LEGAL_DOCUMENTS } = {}) {
  const approvedPublicClaims = approvedClaims(claims);
  const approvedLegalDocuments = approvedDocuments(documents);
  const documentKeys = new Set(approvedLegalDocuments.map((document) => `${document.id}:${document.locale}`));
  const missingDocuments = [];
  for (const id of REQUIRED_DOCUMENT_IDS) {
    for (const locale of ['tr', 'en']) {
      if (!documentKeys.has(`${id}:${locale}`)) missingDocuments.push(`${id}:${locale}`);
    }
  }
  return Object.freeze({
    status: missingDocuments.length === 0 ? 'GO' : 'HOLD',
    approvedClaims: approvedPublicClaims,
    approvedDocuments: approvedLegalDocuments,
    missingDocuments: Object.freeze(missingDocuments),
    requiredDocuments: Object.freeze(REQUIRED_DOCUMENT_IDS.flatMap((id) => ['tr', 'en'].map((locale) => `${id}:${locale}`))),
    routeCount: approvedLegalRoutes(approvedLegalDocuments).length,
  });
}

export const getApprovedClaims = approvedClaims;
export const getApprovedDocuments = approvedDocuments;
export const getApprovedLegalRoutes = approvedLegalRoutes;
export const getLegalReleaseGate = legalReleaseGate;
