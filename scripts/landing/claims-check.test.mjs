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
      status: 'individual-operator',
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

test('legal documents require the approved current individual operator status', () => {
  const [approved] = validateLegalDocuments([document('privacy', 'tr')]);
  assert.equal(approved.operator.status, 'individual-operator');
  assert.equal(approved.operator.name, 'Kaan Tufan');

  const missingStatus = document('privacy', 'tr');
  delete missingStatus.operator.status;
  assert.throws(() => validateLegalDocuments([missingStatus]), /operator|status/i);
  assert.throws(() => validateLegalDocuments([{
    ...document('privacy', 'tr'),
    operator: { ...document('privacy', 'tr').operator, name: 'Berk Akçakaya' },
  }]), /operator/i);
});

test('the approved public source contains all seven bilingual policy pairs', () => {
  assert.deepEqual(PUBLIC_CLAIMS, []);
  const gate = legalReleaseGate();
  assert.equal(LEGAL_DOCUMENTS.length, 14);
  assert.equal(gate.status, 'GO');
  assert.equal(approvedLegalRoutes().length, 7);
  assert.deepEqual(gate.missingDocuments, []);
});

test('public terms and refund policies keep evaluation approval, describe the open Free plan, and point to the published list prices', () => {
  for (const locale of ['tr', 'en']) {
    const terms = LEGAL_DOCUMENTS.find((entry) => entry.id === 'terms' && entry.locale === locale);
    const refunds = LEGAL_DOCUMENTS.find((entry) => entry.id === 'refunds' && entry.locale === locale);
    assert.ok(terms, `terms:${locale}`);
    assert.ok(refunds, `refunds:${locale}`);
    const termsText = terms.sections.flatMap(({ body }) => body).join(' ');
    const refundsText = refunds.sections.flatMap(({ body }) => body).join(' ');
    assert.match(termsText, locale === 'tr' ? /yönetici onayı/i : /administrator approval/i);
    assert.match(termsText, locale === 'tr' ? /onay tarihinden itibaren 30 gün/i : /30 days from administrator approval/i);
    assert.match(termsText, locale === 'tr' ? /Free paketle açık kayıt/ : /open sign-up on the Free plan/);
    assert.match(termsText, locale === 'tr' ? /Free paket geçerlidir: kart istemez, süre sınırı yoktur/ : /Free plan applies: it requires no card, has no time limit/);
    assert.match(termsText, locale === 'tr' ? /üç operasyon kullanıcısı ve 100 ekipman kaydı içerir; depolama ve AI Assist kullanım sınırları hesabın “Abonelik” sayfasında/ : /three operation users, and 100 equipment records; storage and AI Assist usage limits are the values shown on the Subscription page/);
    // Pilot: started by Neryth on a Free workspace, once per workspace and per tax number, with the Professional limits; data kept at the end.
    assert.match(termsText, locale === 'tr' ? /başlattığı günden itibaren 30 gün/ : /30 days from the day Neryth starts it/);
    assert.match(termsText, locale === 'tr' ? /yalnızca bir kez/ : /only once/);
    assert.match(termsText, locale === 'tr' ? /vergi numarasıyla tanınan her şirket/ : /each company identified by its tax number/);
    assert.match(termsText, locale === 'tr' ? /Professional paketin sınırlarıyla çalışır/ : /limits of the Professional package/);
    assert.match(termsText, locale === 'tr' ? /25 operasyon kullanıcısı ve 10\.000 ekipman kaydı\. Pilot süresince Professional paketinin özellikleri açılır; depolama ve AI Assist kullanım sınırları hesabın “Abonelik” sayfasında gösterilen değerlerdir ve pilot boyunca adil kullanım kapsamında uygulanır/ : /25 operation users, and 10,000 equipment records\. The Professional package features are open for the duration of the pilot; storage and AI Assist usage limits are the values shown on the Subscription page of the account and apply during the pilot under fair use/);
    // The site never promises a storage or AI Assist quantity: production has one shared storage ceiling, and the in-app Subscription page is authoritative.
    assert.doesNotMatch(termsText, /\b\d[\d.,]*\s?(?:GB|GiB|MiB)\b|\b\d[\d.,]*\s+AI Assist/);
    assert.doesNotMatch(termsText, locale === 'tr' ? /en fazla 15 gemi|beş kullanıcı|gemi başına/ : /up to 15 vessels|five users per site|per-vessel/);
    assert.doesNotMatch(`${termsText} ${refundsText}`, /Fleet Pro|Fleet Pilot|Filo pilotu/);
    assert.match(`${termsText} ${refundsText}`, locale === 'tr' ? /veriler silinmez/ : /not deleted/);
    assert.doesNotMatch(termsText, locale === 'tr' ? /toplam iki kullanıcı/ : /two total users/);
    assert.doesNotMatch(termsText, locale === 'tr' ? /E-posta doğrulaması talebi manuel yönetici onayına iletir;/ : /E-mail verification submits the Evaluation request for manual administrator approval;/);
    assert.match(`${termsText} ${refundsText}`, locale === 'tr' ? /liste fiyatları fiyatlandırma sayfasında yayımlanır/i : /list prices are published on the pricing page/i);
    assert.doesNotMatch(`${termsText} ${refundsText}`, locale === 'tr' ? /daha sonra duyurulacaktır|Team, Pro/i : /announced later|Team, Pro/i);
    assert.doesNotMatch(`${termsText} ${refundsText}`, /\bCore\b|\bComplete\b|verified activation|doğrulanmış aktivasyon/i);
  }
});

test('the five customer-facing policy templates publish the complete bilingual topic inventory', () => {
  const requiredTopics = {
    privacy: [
      'scope-and-roles', 'data-categories-and-sources', 'purposes-and-legal-bases',
      'tenant-data-roles', 'recipients-and-processors', 'international-transfers',
      'retention', 'security', 'rights-and-requests', 'ai-and-automated-decisions',
      'children', 'mobile-app', 'changes-and-contact',
    ],
    terms: [
      'operator-and-acceptance', 'eligibility-and-authority', 'verified-account-activation',
      'evaluation', 'accounts-and-security', 'acceptable-use', 'customer-data',
      'ai-and-human-review', 'service-and-third-parties', 'fees-taxes-and-orders',
      'complaints-and-escalation',
      'suspension-export-and-termination', 'intellectual-property',
      'warranties-and-liability', 'mandatory-rights-law-and-changes',
    ],
    'account-deletion': [
      'who-can-ask', 'how-to-ask', 'what-is-deleted', 'what-is-kept', 'time-frame',
      'other-rights-and-contact',
    ],
    cookies: [
      'scope', 'inventory', 'strictly-necessary', 'optional-technologies',
      'device-storage', 'consent-and-withdrawal', 'browser-controls', 'changes-and-contact',
    ],
    refunds: [
      'evaluation', 'paid-checkout-boundary', 'merchant-of-record', 'cancellation-vs-refund',
      'mandatory-rights', 'request-process', 'refund-effects', 'tax-currency-and-timing',
      'abuse-and-chargebacks',
    ],
    security: [
      'reporting-channel', 'scope', 'safe-conduct', 'prohibited-testing', 'report-content',
      'response-process', 'security-boundary', 'customer-responsibility',
      'incidents-third-parties-and-contact',
    ],
  };

  for (const [id, expected] of Object.entries(requiredTopics)) {
    for (const locale of ['tr', 'en']) {
      const policy = LEGAL_DOCUMENTS.find((entry) => entry.id === id && entry.locale === locale);
      assert.ok(policy, `${id}:${locale}`);
      assert.deepEqual(policy.sections.map(({ topic }) => topic), expected, `${id}:${locale}`);
      assert.ok(policy.sections.every(({ body }) => body.length >= 1));
    }
  }
});

test('legal validation rejects missing section topics and unsupported legal or security guarantees', () => {
  const missingTopic = {
    ...document('privacy', 'tr'),
    body: undefined,
    sections: [{ heading: 'Scope', body: ['Exact approved scope.'] }],
  };
  assert.throws(() => validateLegalDocuments([missingTopic]), /topic/i);

  for (const body of [
    'Neryth is 100% secure.',
    'Neryth guarantees that no data breach can occur.',
    'You waive all mandatory consumer rights.',
    'Neryth is not liable for any loss under any circumstances.',
  ]) {
    assert.throws(() => validateLegalDocuments([{ ...document('terms', 'en'), body }]), /unsupported legal claim/i);
  }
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
  const docs = ['privacy', 'terms', 'account-deletion', 'cookies', 'refunds', 'security', 'dpa'].flatMap((id) => [document(id, 'tr'), document(id, 'en')]);
  const gate = legalReleaseGate({ documents: docs });
  assert.equal(gate.status, 'GO');
  assert.deepEqual(gate.missingDocuments, []);
  assert.equal(gate.routeCount, 7);
});
