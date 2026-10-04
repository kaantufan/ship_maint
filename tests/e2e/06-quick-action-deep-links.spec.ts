import { test, expect } from './fixtures';

const createDeepLinks = [
    '/maintenance',
    '/facilities',
    '/access-management',
] as const;

test.describe('Dashboard quick-action deep links', () => {
    for (const path of createDeepLinks) {
        test(`${path} opens, restores and closes its create modal`, async ({ loggedInAdmin }) => {
            await loggedInAdmin.goto(`${path}?create=true`);
            await expect(loggedInAdmin.getByRole('dialog')).toBeVisible();

            await loggedInAdmin.reload();
            await expect(loggedInAdmin.getByRole('dialog')).toBeVisible();

            await loggedInAdmin.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
            await expect(loggedInAdmin.getByRole('dialog')).toBeHidden();
            await expect(loggedInAdmin).not.toHaveURL(/create=true/);
            expect(new URL(loggedInAdmin.url()).pathname).toBe(path);
        });

        test(`${path} closes its create modal when browser history removes the query`, async ({ loggedInAdmin }) => {
            await loggedInAdmin.goto(path);
            await expect(loggedInAdmin.getByTestId('facility-switcher-trigger')).toBeVisible();
            await loggedInAdmin.goto(`${path}?create=true`);
            await expect(loggedInAdmin.getByRole('dialog')).toBeVisible();

            await loggedInAdmin.goBack();
            await expect(loggedInAdmin).toHaveURL(new RegExp(`${path}$`));
            await expect(loggedInAdmin.getByRole('dialog')).toBeHidden();
        });
    }
});
