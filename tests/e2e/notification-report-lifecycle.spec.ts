import fs from 'node:fs';
import path from 'node:path';
import { expect, login, selectAuditFacility, TEST_USERS, test } from './fixtures';
import {
  attestGuardedAuditRuntime,
  requireGuardedAuditEnvironment,
} from './guardedAuditRuntime';

const repoRoot = fs.existsSync(path.join(process.cwd(), 'frontend'))
  ? process.cwd()
  : path.resolve(process.cwd(), '../..');

function requireNotificationReportEnvironment(): void {
  requireGuardedAuditEnvironment();
  if (!TEST_USERS.admin.email || !TEST_USERS.admin.password) {
    throw new Error('Notification/report browser evidence requires disposable admin credentials.');
  }
}

test.describe('notification and report lifecycle', () => {
  test('keeps the action-time and bounded-export contracts wired in source', () => {
    const notificationRoute = fs.readFileSync(
      path.join(repoRoot, 'backend/src/routes/notifications.ts'),
      'utf8',
    );
    const bell = fs.readFileSync(
      path.join(repoRoot, 'frontend/src/components/NotificationBell.tsx'),
      'utf8',
    );
    const exporter = fs.readFileSync(
      path.join(repoRoot, 'backend/src/services/reporting/reportExporter.ts'),
      'utf8',
    );

    expect(notificationRoute).toContain("router.post('/:id/authorize-action'");
    expect(bell).toContain('notificationsAPI.authorizeAction(notification.id)');
    expect(bell).toContain('data-notification-id={notif.id}');
    expect(exporter).toContain('REPORT_EXPORT_TOO_LARGE');
    expect(exporter).toMatch(/\^\[=\+\\-@\\t\\r\]/);
  });

  test('revalidates notification navigation and generates a bounded local export', async ({ page }) => {
    requireNotificationReportEnvironment();
    await attestGuardedAuditRuntime(page);
    await login(page, TEST_USERS.admin);
    await page.goto('/dashboard');
    await selectAuditFacility(page, 'DEFAULT');

    await test.step('notification-list-and-action-time-authorization', async () => {
      const notificationListResponse = page.waitForResponse((response) => (
        new URL(response.url()).pathname === '/api/notifications'
        && response.request().method() === 'GET'
      ));
      await page.getByRole('button', { name: /notifications|bildirimler/i }).click();
      const listResponse = await notificationListResponse;
      const listPayload = await listResponse.json() as { data?: unknown };
      expect(listResponse.status(), 'Notification list must authorize the exact browser principal').toBe(200);
      expect(Array.isArray(listPayload.data), 'Notification list response must preserve its bounded array contract').toBe(true);
      expect((listPayload.data as unknown[]).length, 'Disposable admin notification evidence is missing').toBeGreaterThan(0);
      const notificationRows = page.locator('[role="listitem"][data-notification-id]');
      await expect(notificationRows.first()).toBeVisible();
      const notificationIds = await notificationRows.evaluateAll((rows) => (
        rows.map((row) => row.getAttribute('data-notification-id'))
      ));
      expect(new Set(notificationIds).size).toBe(notificationIds.length);

      const authorizationResponse = page.waitForResponse((response) => (
        /\/api\/notifications\/[^/]+\/authorize-action$/.test(new URL(response.url()).pathname)
        && response.request().method() === 'POST'
      ));
      await notificationRows.first().locator('button').first().click();
      const actionResponse = await authorizationResponse;
      expect([200, 403, 404, 422]).toContain(actionResponse.status());
      const actionBody = await actionResponse.json();
      if (actionResponse.ok()) {
        expect(actionBody).toMatchObject({
          success: true,
          data: { notificationId: expect.any(String), actionUrl: expect.stringMatching(/^\/(?!\/)/) },
        });
      } else {
        expect(actionBody).toMatchObject({
          success: false,
          error: { code: expect.any(String), message: expect.any(String) },
        });
      }
    });

    await test.step('bounded-report-generate-and-csv-download', async () => {
      await page.goto('/reports');
      await expect(page.locator('h1')).toBeVisible();
      const generateButton = page.locator('button.btn-accent').first();
      await expect(generateButton).toBeEnabled();
      const generatedResponse = page.waitForResponse((response) => (
        new URL(response.url()).pathname.endsWith('/api/reports/generate')
        && response.request().method() === 'POST'
      ));
      await generateButton.click();
      expect((await generatedResponse).status()).toBe(200);

      const csvButton = page.getByRole('button', { name: /csv/i });
      await expect(csvButton).toBeVisible();
      const download = page.waitForEvent('download');
      await csvButton.click();
      const downloaded = await download;
      const downloadPath = await downloaded.path();
      expect(downloadPath).toBeTruthy();
      const size = fs.statSync(downloadPath!).size;
      expect(size).toBeGreaterThan(0);
      expect(size).toBeLessThanOrEqual(5 * 1024 * 1024);
    });
  });
});
