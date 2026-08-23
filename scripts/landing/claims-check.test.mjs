import assert from 'node:assert/strict';
import test from 'node:test';
import { LEGAL_DOCUMENTS, PUBLIC_CLAIMS } from './content/claims.mjs';
import {
  approvedClaims,
  approvedDocuments,
  approvedLegalRoutes,
  legalReleaseGate,
  validateClaims,
  validateLegalDocuments,
} from './claims-check.mjs';

const approvedClaim = {
  id: 'access-boundary',
  text: 'Access is scoped by the approved workspace role.',
  owner: 'Neryth operations',
  evidence: ['access-control-review-2026-07'],
  reviewedBy: 'Neryth security reviewer',
  approvedAt: '2026-07-14',
};

function document(id, locale, body = `${id} copy approved for ${locale}.`) {
  return {
    id,
    locale,
    title: `${id} — ${locale}`,
    body,
    owner: 'Neryth operations',
    evidence: [`${id}-evidence-${locale}`],
    reviewedBy: 'Neryth legal reviewer',
    approvedAt: '2026-07-14',
    effectiveDate: '2026-07-15',
    version: '2026.07.14',
    operator: {
      name: 'Kaan Tufan',
      tradingName: 'Neryth',
      country: 'Türkiye',
    },
    contact: 'support.neryth@gmail.com',
  };
}

test('public claims fail closed without owner, evidence, reviewer, and approval date', () => {
  assert.throws(
    () => validateClaims([{ id: 'encryption-at-rest', text: 'Encrypted at rest', owner: '', evidence: [], reviewedBy: '', approvedAt: '' }]),
    /claim not approved/,
  );
});

test('a complete claim is normalized and returned without inventing copy', () => {
  const [claim] = approvedClaims([approvedClaim]);
  assert.equal(claim.text, approvedClaim.text);
  assert.equal(claim.owner, approvedClaim.owner);
  assert.equal(claim.approvedAt, approvedClaim.approvedAt);
});

test('claim validation rejects malformed dates, duplicates, and draft markers', () => {
  assert.throws(() => validateClaims([{ ...approvedClaim, approvedAt: '2026-02-30' }]), /claim not approved/);
  assert.throws(() => validateClaims([approvedClaim, approvedClaim]), /duplicate/);
  assert.throws(() => validateClaims([{ ...approvedClaim, text: 'LEGAL DRAFT — pending approval' }]), /draft marker/);
  assert.throws(() => validateClaims([{ ...approvedClaim, evidence: [{}] }]), /evidence/);
});

test('legal documents require a locale, exact content, and complete approval metadata', () => {
  assert.throws(() => validateLegalDocuments([{ id: 'privacy', locale: 'tr', title: 'Privacy', body: '' }]), /document not approved/);
  assert.throws(() => validateLegalDocuments([{ ...document('privacy', 'tr'), locale: 'fr' }]), /locale/);
  assert.throws(() => validateLegalDocuments([{ ...document('privacy', 'tr'), body: 'PRIVACY DRAFT: pending review' }]), /draft marker/);
  for (const field of ['effectiveDate', 'version', 'operator', 'contact']) {
    const incomplete = { ...document('privacy', 'tr') };
    delete incomplete[field];
    assert.throws(() => validateLegalDocuments([incomplete]), new RegExp(field, 'i'));
  }
});

test('the approved public source contains all six bilingual policy pairs', () => {
  assert.deepEqual(PUBLIC_CLAIMS, []);
  const gate = legalReleaseGate();
  assert.equal(LEGAL_DOCUMENTS.length, 12);
  assert.equal(gate.status, 'GO');
  assert.equal(approvedLegalRoutes().length, 6);
  assert.deepEqual(gate.missingDocuments, []);
});

test('one complete bilingual document pair stays private until every required pair is approved', () => {
  const docs = [document('privacy', 'tr'), document('privacy', 'en')];
  assert.equal(approvedDocuments(docs).length, 2);
  assert.equal(approvedLegalRoutes(docs).length, 0);
  assert.equal(approvedLegalRoutes([docs[0]]).length, 0);
});

test('an unpaired legal document cannot enter the public route manifest', () => {
  assert.deepEqual(approvedLegalRoutes([document('privacy', 'tr')]), []);
});

test('single, partial, and draft legal sets cannot expose a public legal route', () => {
  assert.equal(approvedLegalRoutes([document('privacy', 'tr')]).length, 0);
  assert.equal(approvedLegalRoutes([
    document('privacy', 'tr'),
    document('terms', 'en'),
    document('cookies', 'tr'),
    document('security', 'en'),
    document('dpa', 'tr'),
  ]).length, 0);
  assert.throws(
    () => approvedLegalRoutes([
      document('privacy', 'tr', 'PRIVACY DRAFT: pending review'),
      document('privacy', 'en', 'PRIVACY DRAFT: pending review'),
    ]),
    /draft marker/,
  );
});

test('the final gate reaches GO only when required documents exist in both languages', () => {
  const docs = ['privacy', 'terms', 'cookies', 'refunds', 'security', 'dpa'].flatMap((id) => [document(id, 'tr'), document(id, 'en')]);
  const gate = legalReleaseGate({ documents: docs });
  assert.equal(gate.status, 'GO');
  assert.deepEqual(gate.missingDocuments, []);
  assert.equal(gate.routeCount, 6);
});
