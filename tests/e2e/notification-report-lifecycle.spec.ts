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
const notificationId = process.env.E2E_NOTIFICATION_ID ?? '';
const materialRequestId = process.env.E2E_CP4_REQUEST_ID ?? '';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const fixture = { notificationId, materialRequestId };

function requireNotificationReportEnvironment(): void {
  requireGuardedAuditEnvironment();
  if (!TEST_USERS.admin.email || !TEST_USERS.admin.password) {
    throw new Error('Notification/report browser evidence requires disposable admin credentials.');
  }
  if (!UUID_PATTERN.test(fixture.notificationId) || !UUID_PATTERN.test(fixture.materialRequestId)) {
    throw new Error('Notification/report browser evidence requires exact disposable notification and material-request UUIDs.');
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

  test('revalidates notification navigation at action time', async ({ page }) => {
    test.setTimeout(45_000);
    await test.step('guarded-login-and-facility-setup', async () => {
      requireNotificationReportEnvironment();
      await attestGuardedAuditRuntime(page);
      await login(page, TEST_USERS.admin);
      // Keep the dashboard's first-run tour outside this notification setup.
      await page.goto('/work-orders');
      await selectAuditFacility(page, 'DEFAULT');
    });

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
      const listData = listPayload.data as Array<{
        id?: unknown;
        title?: unknown;
        metadata?: { actionUrl?: unknown } | null;
      }>;
      const seededNotification = listData.find((notification) => notification.id === fixture.notificationId);
      expect(seededNotification, 'Exact disposable admin notification evidence is missing').toBeDefined();
      expect(seededNotification?.metadata?.actionUrl).toBe(`/material-requests/${fixture.materialRequestId}`);
      if (!seededNotification || typeof seededNotification.title !== 'string') {
        throw new Error('Exact disposable admin notification title is missing or invalid.');
      }
      const notificationRows = page.locator('[role="listitem"][data-notification-id]');
      const notificationIds = await notificationRows.evaluateAll((rows) => (
        rows.map((row) => row.getAttribute('data-notification-id'))
      ));
      expect(new Set(notificationIds).size).toBe(notificationIds.length);
      const notificationRow = page.locator(
        `[role="listitem"][data-notification-id="${fixture.notificationId}"]`,
      );
      await expect(notificationRow).toBeVisible();
      const actionButton = notificationRow.getByRole('button', { name: seededNotification.title });
      await expect(actionButton).toBeVisible();
      expect(await page.evaluate(() => navigator.onLine), 'Notification action requires an online browser').toBe(true);

      const actionRequest = await test.step('exact-notification-authorize-request', async () => {
        const authorizationRequest = page.waitForRequest((request) => (
          new URL(request.url()).pathname === `/api/notifications/${fixture.notificationId}/authorize-action`
          && request.method() === 'POST'
        ));
        await actionButton.focus();
        await expect(actionButton).toBeFocused();
        await actionButton.press('Enter', { noWaitAfter: true });
        return authorizationRequest;
      });
      const actionResponse = await test.step('exact-notification-authorize-response', async () => {
        const response = await actionRequest.response();
        expect(response, 'Notification authorization request did not receive a response').not.toBeNull();
        return response!;
      });
      expect([200, 403, 404, 422]).toContain(actionResponse.status());
      const actionBody = await actionResponse.json();
      if (actionResponse.ok()) {
        expect(actionBody).toMatchObject({
          success: true,
          data: { notificationId: fixture.notificationId, actionUrl: expect.stringMatching(/^\/(?!\/)/) },
        });
      } else {
        expect(actionBody).toMatchObject({
          success: false,
          error: { code: expect.any(String), message: expect.any(String) },
        });
      }
    });
  });

  test('generates a bounded local report export', async ({ page }) => {
    test.setTimeout(45_000);
    await test.step('guarded-login-and-facility-setup', async () => {
      requireNotificationReportEnvironment();
      await attestGuardedAuditRuntime(page);
      await login(page, TEST_USERS.admin);
    });

    await test.step('bounded-report-generate-and-csv-download', async () => {
      const generateButton = await test.step('report-route-ready', async () => {
        await page.goto('/reports', { waitUntil: 'domcontentloaded', timeout: 10_000 });
        await expect(page.locator('h1')).toBeVisible();
        await page.locator('#report-facility').selectOption('');
        const button = page.locator('button.btn-accent').first();
        await expect(button).toBeEnabled();
        return button;
      });

      await test.step('report-generate-response', async () => {
        const generatedResponse = page.waitForResponse((response) => (
          new URL(response.url()).pathname.endsWith('/api/reports/generate')
          && response.request().method() === 'POST'
        ), { timeout: 10_000 });
        void generatedResponse.catch(() => undefined);
        await test.step('report-generate-request', async () => {
          const generatedRequest = page.waitForRequest((request) => (
            new URL(request.url()).pathname.endsWith('/api/reports/generate')
            && request.method() === 'POST'
          ), { timeout: 10_000 });
          await generateButton.click();
          expect((await generatedRequest).postDataJSON()).toEqual({
            reportType: 'WO_SUMMARY',
            filters: {},
          });
        });
        expect((await generatedResponse).status()).toBe(200);
      });

      await test.step('report-csv-download', async () => {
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
});
