import { expect, login, selectAuditFacility, TEST_USERS, test } from './fixtures';
import {
  attestGuardedAuditRuntime,
  requireGuardedAuditEnvironment,
} from './guardedAuditRuntime';

const fixture = {
  enabled: process.env.E2E_ENABLE_COMPLIANCE_EVIDENCE === '1'
    && process.env.E2E_DISPOSABLE_FIXTURE === 'NERYTH_DISPOSABLE_COMPLIANCE_EVIDENCE',
  facilityId: process.env.E2E_COMPLIANCE_FACILITY_ID ?? '',
  surveyId: process.env.E2E_COMPLIANCE_SURVEY_ID ?? '',
  certificateId: process.env.E2E_COMPLIANCE_CERTIFICATE_ID ?? '',
  previousCertificateId: process.env.E2E_COMPLIANCE_PREVIOUS_CERTIFICATE_ID ?? '',
  findingId: process.env.E2E_COMPLIANCE_FINDING_ID ?? '',
  correctiveWorkOrderId: process.env.E2E_COMPLIANCE_CORRECTIVE_WORK_ORDER_ID ?? '',
  manualId: process.env.E2E_COMPLIANCE_MANUAL_ID ?? '',
  previousManualId: process.env.E2E_COMPLIANCE_PREVIOUS_MANUAL_ID ?? '',
};

const requiredFixtureIds = [
  fixture.facilityId,
  fixture.surveyId,
  fixture.certificateId,
  fixture.previousCertificateId,
  fixture.findingId,
  fixture.correctiveWorkOrderId,
  fixture.manualId,
  fixture.previousManualId,
];

function isApiResponseFor(responseUrl: string, resource: string): boolean {
  return new URL(responseUrl).pathname.endsWith(`/api/${resource}`)
    || new URL(responseUrl).pathname.endsWith(`/api/v1/${resource}`);
}

function requireComplianceEvidenceFixture(): void {
  requireGuardedAuditEnvironment();
  if (!fixture.enabled || requiredFixtureIds.some((id) => !id)) {
    throw new Error('Compliance browser evidence requires a complete guarded disposable fixture.');
  }
}

test.describe('Compliance evidence lifecycle (guarded disposable fixture)', () => {
  // Every assertion starts from a newly authenticated, facility-bound browser
  // context. Bound that real setup explicitly for the two-core rehearsal host.
  test.setTimeout(45_000);

  test.beforeEach(async ({ page }) => {
    await test.step('compliance-login-and-facility-setup', async () => {
      requireComplianceEvidenceFixture();
      await attestGuardedAuditRuntime(page);
      await login(page, TEST_USERS.admin);
      const selectedFacilityId = await selectAuditFacility(page, 'MARITIME');
      expect(selectedFacilityId).toBe(fixture.facilityId);
    });
  });

  test('shows certificate renewal lineage without making a formal class approval claim', async ({ page }) => {
    const responsePromise = page.waitForResponse((response) => (
      response.request().method() === 'GET'
      && isApiResponseFor(response.url(), `certificates/${fixture.certificateId}`)
    ));
    await page.goto(`/certificates/${encodeURIComponent(fixture.certificateId)}`);
    const response = await responsePromise;
    expect(response.status()).toBe(200);
    const body = await response.json() as {
      data?: {
        id?: string;
        facilityId?: string;
        certificateNo?: string;
        previousCertificate?: { id?: string; certificateNo?: string; status?: string } | null;
      };
    };
    expect(body.data).toEqual(expect.objectContaining({
      id: fixture.certificateId,
      facilityId: fixture.facilityId,
      certificateNo: 'NRY-COMP-2026-R2',
      previousCertificate: expect.objectContaining({
        id: fixture.previousCertificateId,
        certificateNo: 'NRY-COMP-2026-R1',
        status: 'RENEWED',
      }),
    }));

    await expect(page.getByText('NRY-COMP-2026-R2', { exact: true })).toBeVisible();
    await expect(page.getByText('NRY-COMP-2026-R1', { exact: true })).toBeVisible();
    await expect(page.getByRole('note')).toContainText(/workflow|iş akışı/i);
    await expect(page.getByText(/formal class-society approval|resmi klas kuruluşu onayı/i)).toBeVisible();
    await expect(page.locator('main')).not.toContainText(/formally approved|resmen onaylandı/i);
  });

  test('shows finding owner, corrective work and closure evidence from the server lifecycle', async ({ page }) => {
    const responsePromise = page.waitForResponse((response) => (
      response.request().method() === 'GET'
      && isApiResponseFor(response.url(), `surveys/${fixture.surveyId}`)
    ));
    await page.goto(`/surveys/${encodeURIComponent(fixture.surveyId)}`);
    const response = await responsePromise;
    expect(response.status()).toBe(200);
    const body = await response.json() as {
      data?: {
        id?: string;
        facilityId?: string;
        status?: string;
        findingRecords?: Array<{
          id?: string;
          status?: string;
          closedAt?: string | null;
          owner?: { name?: string };
          correctiveWorkOrder?: { id?: string; workOrderNumber?: string; status?: string };
          closureEvidenceDocument?: { id?: string; fileName?: string; malwareScanStatus?: string } | null;
        }>;
      };
    };
    const finding = body.data?.findingRecords?.find((candidate) => candidate.id === fixture.findingId);
    expect(body.data).toEqual(expect.objectContaining({
      id: fixture.surveyId,
      facilityId: fixture.facilityId,
      status: 'COMPLETED',
    }));
    expect(finding).toEqual(expect.objectContaining({
      id: fixture.findingId,
      status: 'CLOSED',
      closedAt: expect.any(String),
      owner: expect.objectContaining({ name: 'Audit Manager' }),
      correctiveWorkOrder: expect.objectContaining({
        id: fixture.correctiveWorkOrderId,
        workOrderNumber: 'WO-COMP-001',
        status: 'COMPLETED',
      }),
      closureEvidenceDocument: expect.objectContaining({
        id: fixture.manualId,
        fileName: 'guarded-steering-gear-manual-r2.pdf',
        malwareScanStatus: 'CLEAN',
      }),
    }));

    await expect(page.getByRole('note')).toContainText(/workflow|iş akışı/i);
    await expect(page.getByText(/formal class-society approval|resmi klas kuruluşu onayı/i)).toBeVisible();
    await expect(page.getByText('Guarded steering gear finding', { exact: true })).toBeVisible();
    await expect(page.getByText(/WO-COMP-001.*Guarded steering gear corrective work/)).toBeVisible();
    await expect(page.getByText(/guarded-steering-gear-manual-r2\.pdf/)).toBeVisible();
  });

  test('shows manual revision, malware scan and RAG states separately', async ({ page }) => {
    const responsePromise = page.waitForResponse((response) => (
      response.request().method() === 'GET'
      && isApiResponseFor(response.url(), 'manuals')
    ));
    await page.goto('/manuals');
    const response = await responsePromise;
    expect(response.status()).toBe(200);
    const body = await response.json() as {
      data?: Array<{
        id?: string;
        facilityId?: string | null;
        title?: string | null;
        fileName?: string;
        revision?: number;
        supersedesDocumentId?: string | null;
        malwareScanStatus?: string;
        ragStatus?: string;
        ragChunkCount?: number;
      }>;
    };
    const manual = body.data?.find((candidate) => candidate.id === fixture.manualId);
    const previousManual = body.data?.find((candidate) => candidate.id === fixture.previousManualId);
    expect(manual).toEqual(expect.objectContaining({
      id: fixture.manualId,
      facilityId: fixture.facilityId,
      title: 'Guarded Steering Gear Manual',
      fileName: 'guarded-steering-gear-manual-r2.pdf',
      revision: 2,
      supersedesDocumentId: fixture.previousManualId,
      malwareScanStatus: 'CLEAN',
      ragStatus: 'READY',
      ragChunkCount: 3,
    }));
    expect(previousManual).toEqual(expect.objectContaining({
      id: fixture.previousManualId,
      revision: 1,
      supersedesDocumentId: null,
    }));

    await expect(page.getByRole('heading', { name: /manuals|kılavuzlar/i })).toBeVisible();
    const currentRevisionCard = page.locator('main .card').filter({
      hasText: 'guarded-steering-gear-manual-r2.pdf',
    });
    await expect(currentRevisionCard).toHaveCount(1);
    await expect(currentRevisionCard).toContainText('Guarded Steering Gear Manual');
    await expect(currentRevisionCard).toContainText(/revision 2|revizyon 2/i);
    await expect(currentRevisionCard).toContainText(/clean|temiz/i);
    await expect(currentRevisionCard).toContainText(/ready|hazır/i);
  });
});
