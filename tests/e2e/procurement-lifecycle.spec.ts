import type { Response } from '@playwright/test';
import { expect, test } from './fixtures';

function isMutation(response: Response, method: string, path: RegExp): boolean {
    const url = new URL(response.url());
    return response.request().method() === method && path.test(url.pathname);
}

test.describe('Guarded procurement lifecycle', () => {
    test.use({ serviceWorkers: 'block' });

    test('creates a supplier and exact-decimal purchase order, then submits without self-approval', async ({
        guardedLoggedInAdmin: page,
    }) => {
        const nonce = (process.env.AUDIT_RUN_NONCE ?? '').slice(-8);
        expect(nonce).toMatch(/^[a-zA-Z0-9_-]{1,8}$/);
        const supplierName = `Guarded Supplier ${nonce}`;
        const description = `Guarded filter ${nonce}`;

        await page.goto('/suppliers');
        await expect(page.getByRole('heading', { level: 1, name: /suppliers|tedarikçiler/i })).toBeVisible();
        await page.getByRole('button', { name: /new supplier|yeni tedarikçi/i }).first().click();
        const supplierDialog = page.getByRole('dialog');
        await expect(supplierDialog).toBeVisible();
        await supplierDialog.getByPlaceholder('ABC Supply').fill(supplierName);
        const supplierResponsePromise = page.waitForResponse((response) => (
            isMutation(response, 'POST', /^\/api(?:\/v1)?\/suppliers\/?$/)
        ));
        await supplierDialog.getByRole('button', { name: /^add$|^ekle$/i }).click();
        expect((await supplierResponsePromise).status()).toBe(201);
        await expect(supplierDialog).toBeHidden();

        await page.goto('/purchase-orders/new');
        await expect(page.getByRole('heading', { level: 1, name: /new purchase order|yeni satın alma emri/i })).toBeVisible();
        const facility = page.locator('#purchase-order-facility');
        if (!(await facility.inputValue())) {
            await expect.poll(() => facility.locator('option').count()).toBeGreaterThan(1);
            await facility.selectOption({ index: 1 });
        }
        const supplier = page.locator('#purchase-order-supplier');
        await expect.poll(() => supplier.locator('option').count()).toBeGreaterThan(1);
        await supplier.selectOption({ label: supplierName });
        await page.getByLabel(/description|açıklama/i).fill(description);
        await page.getByLabel(/^quantity|^miktar/i).fill('1.25');
        await page.getByLabel(/unit price|birim fiyat/i).fill('2.5');

        const createResponsePromise = page.waitForResponse((response) => (
            isMutation(response, 'POST', /^\/api(?:\/v1)?\/purchase-orders\/?$/)
        ));
        await page.getByRole('button', { name: /create purchase order|satın alma emri oluştur/i }).click();
        const createResponse = await createResponsePromise;
        expect(createResponse.status()).toBe(201);
        expect(createResponse.request().postDataJSON()).toEqual(expect.objectContaining({
            vendorName: supplierName,
            items: [expect.objectContaining({
                description,
                quantity: '1.25',
                unitPrice: '2.5',
            })],
        }));
        expect(createResponse.request().headers()['idempotency-key']).toBeTruthy();
        const created = await createResponse.json() as { data?: { id?: string; version?: number; status?: string } };
        expect(created.data).toEqual(expect.objectContaining({ id: expect.any(String), version: 1, status: 'DRAFT' }));
        await expect(page).toHaveURL(new RegExp(`/purchase-orders/${created.data!.id}$`));
        await expect(page.getByText(supplierName)).toBeVisible();

        const submitResponsePromise = page.waitForResponse((response) => (
            isMutation(response, 'POST', new RegExp(`^/api(?:/v1)?/purchase-orders/${created.data!.id}/submit$`))
        ));
        await page.getByRole('button', { name: /submit for approval|onaya gönder/i }).click();
        const submitResponse = await submitResponsePromise;
        expect(submitResponse.status()).toBe(200);
        expect(submitResponse.request().postDataJSON()).toEqual({ expectedVersion: 1 });
        expect(submitResponse.request().headers()['idempotency-key']).toBeTruthy();
        await expect(page.getByText(/pending approval|onay bekliyor/i).first()).toBeVisible();
        await expect(page.getByRole('button', { name: /^approve$|^onayla$/i })).toHaveCount(0);
    });
});
