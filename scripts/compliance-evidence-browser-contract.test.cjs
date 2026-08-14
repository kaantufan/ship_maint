const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8');

const fixtureSource = read('backend/prisma/user-testing-fixture.ts');
const runnerSource = read('scripts/run-guarded-predeploy-acceptance.sh');
const specSource = read('tests/e2e/compliance-evidence-lifecycle.spec.ts');

test('disposable fixture owns a complete MARITIME compliance evidence lineage', () => {
  const complianceFixture = fixtureSource.slice(
    fixtureSource.indexOf('async function createComplianceEvidenceFixture'),
    fixtureSource.indexOf('async function verifyZero'),
  );
  assert.match(fixtureSource, /createComplianceEvidenceFixture/);
  assert.match(fixtureSource, /Sector\.MARITIME/);
  assert.match(fixtureSource, /previousCertificateId/);
  assert.match(complianceFixture, /SurveyFindingStatus\.OPEN/);
  assert.doesNotMatch(complianceFixture, /SurveyFindingStatus\.CLOSED/);
  assert.match(fixtureSource, /correctiveWorkOrderId/);
  assert.doesNotMatch(complianceFixture, /closureEvidenceDocumentId/);
  assert.match(complianceFixture, /DocumentMalwareScanStatus\.NOT_SCANNED/);
  assert.match(complianceFixture, /DocumentRagStatus\.NOT_INDEXED/);
  assert.doesNotMatch(complianceFixture, /DocumentMalwareScanStatus\.CLEAN/);
  assert.doesNotMatch(complianceFixture, /DocumentRagStatus\.READY/);
  assert.match(specSource, /malwareScanStatus:\s*'NOT_SCANNED'/);
  assert.match(specSource, /ragStatus:\s*'NOT_INDEXED'/);
  assert.match(specSource, /status:\s*'OPEN'/);
  assert.match(specSource, /closureEvidenceDocument:\s*null/);
  assert.match(fixtureSource, /revision:\s*2/);
  assert.match(fixtureSource, /supersedesDocumentId/);

  for (const evidenceValue of [
    'NRY-COMP-2026-R1',
    'NRY-COMP-2026-R2',
    'Guarded steering gear finding',
    'WO-COMP-001',
    'Guarded Steering Gear Manual',
    'guarded-steering-gear-manual-r2.pdf',
  ]) {
    assert.match(fixtureSource, new RegExp(evidenceValue));
    assert.match(specSource, new RegExp(evidenceValue));
  }
});

test('guarded runner rejects incomplete compliance manifests and passes only parsed IDs', () => {
  assert.match(runnerSource, /const c=p\.compliance/);
  for (const variable of [
    'COMPLIANCE_FACILITY_ID',
    'COMPLIANCE_SURVEY_ID',
    'COMPLIANCE_CERTIFICATE_ID',
    'COMPLIANCE_PREVIOUS_CERTIFICATE_ID',
    'COMPLIANCE_FINDING_ID',
    'COMPLIANCE_CORRECTIVE_WORK_ORDER_ID',
    'COMPLIANCE_MANUAL_ID',
    'COMPLIANCE_PREVIOUS_MANUAL_ID',
  ]) {
    assert.match(runnerSource, new RegExp(`\\$${variable}`));
  }
  assert.match(runnerSource, /E2E_ENABLE_COMPLIANCE_EVIDENCE=1/);
  assert.match(runnerSource, /E2E_DISPOSABLE_FIXTURE=NERYTH_DISPOSABLE_COMPLIANCE_EVIDENCE/);
  assert.match(runnerSource, /E2E_COMPLIANCE_FACILITY_ID="\$COMPLIANCE_FACILITY_ID"/);
  assert.match(runnerSource, /E2E_COMPLIANCE_SURVEY_ID="\$COMPLIANCE_SURVEY_ID"/);
  assert.match(runnerSource, /E2E_COMPLIANCE_CERTIFICATE_ID="\$COMPLIANCE_CERTIFICATE_ID"/);
  assert.doesNotMatch(runnerSource, /E2E_COMPLIANCE_[A-Z_]+="?\$\([^\n]*fixture-manifest/);
});

test('browser lifecycle selects the fixture facility and verifies server-backed relation fields', () => {
  assert.doesNotMatch(specSource, /\btest(?:Info)?\.skip\s*\(/);
  assert.match(specSource, /throw new Error\('Compliance browser evidence/);
  assert.match(specSource, /requireGuardedAuditEnvironment/);
  assert.match(specSource, /attestGuardedAuditRuntime/);
  assert.match(specSource, /test\.setTimeout\(45_000\)/);
  assert.doesNotMatch(specSource, /test\.setTimeout\((?:[5-9]\d_000|\d{3,}_000)\)/);
  assert.match(specSource, /test\.step\('compliance-login-and-facility-setup'/);
  assert.doesNotMatch(specSource, /await page\.goto\('\/dashboard'\);/);
  assert.match(specSource, /selectAuditFacility/);
  assert.match(specSource, /selectAuditFacility\(page, 'MARITIME'\)/);
  assert.match(specSource, /expect\(selectedFacilityId\)\.toBe\(fixture\.facilityId\)/);
  assert.match(specSource, /previousCertificate/);
  assert.match(specSource, /findingRecords/);
  assert.match(specSource, /correctiveWorkOrder/);
  assert.match(specSource, /closureEvidenceDocument/);
  assert.match(specSource, /malwareScanStatus/);
  assert.match(specSource, /ragStatus/);
  assert.match(specSource, /supersedesDocumentId/);
});

test('cleanup verification covers every compliance fixture model', () => {
  for (const modelCount of [
    'surveyFindings: await prisma.surveyFinding.count()',
    'surveys: await prisma.survey.count()',
    'certificates: await prisma.certificate.count()',
    'documents: await prisma.document.count()',
    'workOrders: await prisma.workOrder.count()',
  ]) assert.match(fixtureSource, new RegExp(modelCount.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});
