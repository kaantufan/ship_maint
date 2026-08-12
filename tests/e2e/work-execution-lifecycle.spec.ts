import type { Response } from '@playwright/test';
import { expect, test } from './fixtures';

function isWorkOrderMutation(response: Response, method: string, suffix: RegExp): boolean {
    const url = new URL(response.url());
    return response.request().method() === method
        && suffix.test(url.pathname);
}

test.describe('Guarded work execution lifecycle', () => {
    test.use({ serviceWorkers: 'block' });

    test('creates, executes, validates, and completes a checklist-backed work order', async ({
        guardedLoggedInAdmin: page,
    }) => {
        const nonce = (process.env.AUDIT_RUN_NONCE ?? '').slice(-8);
        expect(nonce).toMatch(/^[a-zA-Z0-9_-]{1,8}$/);
        const title = `Lifecycle acceptance ${nonce}`;
        const checklistStep = `Verify guarded evidence ${nonce}`;

        await page.goto('/work-orders');
        await expect(page.getByRole('heading', { level: 1, name: /work orders|iş emirleri/i })).toBeVisible();
        await page.getByRole('button', { name: /new work order|yeni iş emri/i }).click();

        const createDialog = page.getByRole('dialog', { name: /new work order|yeni iş emri/i });
        await createDialog.getByPlaceholder(/title|başlık/i).fill(title);
        const facility = createDialog.locator('#work-order-facility');
        await expect.poll(() => facility.locator('option').count()).toBeGreaterThan(1);
        const firstFacilityValue = await facility.locator('option').nth(1).getAttribute('value');
        expect(firstFacilityValue).toBeTruthy();
        await facility.selectOption(firstFacilityValue!);
        await createDialog.getByPlaceholder(/add new step|yeni adım/i).fill(checklistStep);
        await createDialog.getByRole('button', { name: /^add$|^ekle$/i }).click();

        const createResponsePromise = page.waitForResponse((response) => (
            isWorkOrderMutation(response, 'POST', /^\/api(?:\/v1)?\/work-orders\/?$/)
        ));
        await createDialog.getByRole('button', { name: /^create$|^oluştur$/i }).click();
        const createResponse = await createResponsePromise;
        expect(createResponse.status()).toBe(201);
        await expect(createDialog).toBeHidden();

        const createdCard = page.getByRole('link').filter({ hasText: title }).first();
        await expect(createdCard).toBeVisible();
        await createdCard.click();
        await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();

        for (const action of [/^start$|^başlat$/i, /^continue$|^devam/i]) {
            const statusResponsePromise = page.waitForResponse((response) => (
                isWorkOrderMutation(response, 'PATCH', /^\/api(?:\/v1)?\/work-orders\/[^/]+\/status$/)
            ));
            await page.getByRole('button', { name: action }).click();
            expect((await statusResponsePromise).status()).toBe(200);
        }

        await page.getByRole('button', { name: /^complete$|^tamamla$/i }).click();
        const completionDialog = page.getByRole('heading', {
            name: /complete work order|iş emrini tamamla/i,
        }).locator('..');
        const rejectedCompletionPromise = page.waitForResponse((response) => (
            isWorkOrderMutation(response, 'POST', /^\/api(?:\/v1)?\/work-orders\/[^/]+\/complete$/)
        ));
        await completionDialog.getByRole('button', { name: /^complete$|^tamamla$/i }).click();
        expect((await rejectedCompletionPromise).status()).toBeGreaterThanOrEqual(400);
        await expect(page.getByText(/complete every checklist item|tüm kontrol listesi/i)).toBeVisible();
        await completionDialog.getByRole('button', { name: /^cancel$|^iptal$/i }).click();

        const checklistRow = page.locator('div').filter({ hasText: checklistStep }).last();
        const toggleResponsePromise = page.waitForResponse((response) => (
            isWorkOrderMutation(response, 'PATCH', /^\/api(?:\/v1)?\/work-orders\/[^/]+\/checklist\/[^/]+$/)
        ));
        await checklistRow.getByRole('button').first().click();
        expect((await toggleResponsePromise).status()).toBe(200);
        await expect(page.getByText(/1\/1 \(100%\)/)).toBeVisible();

        await page.getByRole('button', { name: /^complete$|^tamamla$/i }).click();
        const acceptedCompletionPromise = page.waitForResponse((response) => (
            isWorkOrderMutation(response, 'POST', /^\/api(?:\/v1)?\/work-orders\/[^/]+\/complete$/)
        ));
        await page.getByRole('heading', {
            name: /complete work order|iş emrini tamamla/i,
        }).locator('..').getByRole('button', { name: /^complete$|^tamamla$/i }).click();
        expect((await acceptedCompletionPromise).status()).toBe(200);
        await expect(page.getByText(/^completed$|^tamamlandı$/i).first()).toBeVisible();
        await expect(page.getByText(title)).toBeVisible();
    });
});
