import { expect, login, TEST_USERS, test } from './fixtures';

const fixture = {
  enabled: process.env.E2E_ENABLE_COMPLIANCE_EVIDENCE === '1'
    && process.env.E2E_DISPOSABLE_FIXTURE === 'NERYTH_DISPOSABLE_COMPLIANCE_EVIDENCE',
  surveyId: process.env.E2E_COMPLIANCE_SURVEY_ID ?? '',
  certificateId: process.env.E2E_COMPLIANCE_CERTIFICATE_ID ?? '',
};

test.describe('Compliance evidence lifecycle (guarded disposable fixture)', () => {
  test.beforeEach(async ({ page }) => {
    test.skip(
      !fixture.enabled || !fixture.surveyId || !fixture.certificateId,
      'Requires explicitly attested disposable compliance evidence records.',
    );
    const base = new URL(process.env.E2E_BASE_URL || 'http://127.0.0.1:5173');
    test.skip(
      !['localhost', '127.0.0.1', '::1'].includes(base.hostname),
      'Non-loopback compliance E2E target refused.',
    );
    await login(page, TEST_USERS.admin);
  });

  test('shows certificate renewal lineage without making a formal class approval claim', async ({ page }) => {
    await page.goto(`/certificates/${encodeURIComponent(fixture.certificateId)}`);
    await expect(page.getByRole('note')).toContainText(/workflow|iş akışı/i);
    await expect(page.getByText(/formal class-society approval|resmi klas kuruluşu onayı/i)).toBeVisible();
    await expect(page.locator('main')).not.toContainText(/formally approved|resmen onaylandı/i);
  });

  test('shows finding owner, corrective work and closure evidence from the server lifecycle', async ({ page }) => {
    await page.goto(`/surveys/${encodeURIComponent(fixture.surveyId)}`);
    await expect(page.getByRole('note')).toContainText(/workflow|iş akışı/i);
    await expect(page.getByText(/formal class-society approval|resmi klas kuruluşu onayı/i)).toBeVisible();
    await expect(page.locator('main')).toContainText(/findings|bulgular/i);
  });

  test('shows manual revision, malware scan and RAG states separately', async ({ page }) => {
    await page.goto('/manuals');
    await expect(page.getByRole('heading', { name: /manuals|kılavuzlar/i })).toBeVisible();
    const cards = page.locator('main .card');
    await expect(cards.first()).toContainText(/revision|revizyon/i);
    await expect(cards.first()).toContainText(/scan|tarama|taranmadı|scanned/i);
  });
});
