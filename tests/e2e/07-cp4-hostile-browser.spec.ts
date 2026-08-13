import AxeBuilder from '@axe-core/playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { test, expect, login, type TestUser } from './fixtures';

/**
 * CP4-F hostile-browser release evidence.
 *
 * These flows are deliberately opt-in. They use only credentials and entity
 * ids supplied by the disposable local environment; there is no fallback
 * account, API token, route mock, or synthetic authentication state. A normal
 * `npm run test:e2e` therefore remains safe when the local stack is stopped,
 * while a release rehearsal can run the exact same browser flows with:
 *
 *   E2E_ENABLE_CP4_HOSTILE=1 npm run test:e2e -- tests/e2e/07-cp4-hostile-browser.spec.ts
 *
 * The test report records skipped/unverified paths explicitly when the opt-in
 * variables or disposable fixtures are absent.
 */

const hostileEnabled = process.env.E2E_ENABLE_CP4_HOSTILE === '1';
const adminUser = credentials('E2E_ADMIN_EMAIL', 'E2E_ADMIN_PASSWORD', 'ADMIN');
const managerUser = credentials('E2E_MANAGER_EMAIL', 'E2E_MANAGER_PASSWORD', 'MANAGER');
const requesterUser = credentials('E2E_REQUESTER_EMAIL', 'E2E_REQUESTER_PASSWORD', 'REQUESTER');
const technicianUser = credentials('E2E_TECH_EMAIL', 'E2E_TECH_PASSWORD', 'TECHNICIAN');
const deniedUser = credentials('E2E_CP4_DENIED_EMAIL', 'E2E_CP4_DENIED_PASSWORD', 'REQUESTER');

function credentials(emailKey: string, passwordKey: string, role: TestUser['role']): TestUser | null {
    const email = process.env[emailKey];
    const password = process.env[passwordKey];
    return email && password ? { email, password, role } : null;
}

function isSafeHostileBaseUrl(): boolean {
    const rawBaseUrl = process.env.E2E_BASE_URL ?? 'http://localhost:5173';
    try {
        const url = new URL(rawBaseUrl);
        return (
            (url.protocol === 'http:' || url.protocol === 'https:')
            && !url.username
            && !url.password
            && ['localhost', '127.0.0.1', '::1'].includes(url.hostname.toLowerCase())
        );
    } catch {
        return false;
    }
}

function requireHostileFixture(testInfo: { skip: (condition: boolean, description?: string) => void }, condition: boolean, message: string): void {
    const markSkipped = Reflect.get(testInfo, 'skip').bind(testInfo) as (condition: boolean, description?: string) => void;
    markSkipped(!hostileEnabled, 'CP4-F is opt-in; set E2E_ENABLE_CP4_HOSTILE=1 against a disposable local stack.');
    markSkipped(
        !isSafeHostileBaseUrl(),
        'CP4-F refuses non-loopback E2E_BASE_URL values; use a disposable local frontend at localhost, 127.0.0.1, or ::1.',
    );
    markSkipped(!condition, message);
}

function artifactPath(name: string): string {
    mkdirSync('output/playwright/cp4', { recursive: true });
    return `output/playwright/cp4/${name}`;
}

async function scanA11y(page: import('@playwright/test').Page, name: string): Promise<void> {
    const result = await new AxeBuilder({ page }).analyze();
    writeFileSync(artifactPath(`${name}.axe.json`), JSON.stringify(result, null, 2));
    await page.screenshot({ path: artifactPath(`${name}.png`), fullPage: true });

    // No include/exclude/disableRules configuration is used: the complete
    // document is scanned. A serious `incomplete` result is just as
    // release-blocking as a reported violation because it means axe could not
    // prove the WCAG rule for the rendered document.
    expect(result.incomplete, JSON.stringify(result.incomplete, null, 2)).toEqual([]);
    expect(result.violations, JSON.stringify(result.violations, null, 2)).toEqual([]);
}

async function dismissOnboardingTour(page: import('@playwright/test').Page): Promise<void> {
    // The tour mounts asynchronously after the authenticated shell paint. The
    // responsive and axe assertions must inspect the shell, never an overlay
    // that intentionally dims and obscures it.
    // react-joyride renders its portal as a dialog (not consistently an
    // alertdialog) and the first welcome step exposes only the close icon and
    // the primary Next button. Scope the probe to the portal so a normal
    // page button can never be mistaken for the tour's dismiss action.
    const portal = page.locator('#react-joyride-portal');
    const tour = portal.locator('[role="dialog"], [role="alertdialog"]').first();
    let tourVisible = false;
    try {
        // The portal is mounted after the authenticated shell, so a fixed
        // sleep can race it. Wait for the semantic dialog itself instead of
        // treating an empty portal container as proof that no tour exists.
        await tour.waitFor({ state: 'visible', timeout: 4_000 });
        tourVisible = true;
    } catch {
        tourVisible = false;
    }

    if (tourVisible) {
        const dismiss = tour.getByRole('button', { name: /skip tour|turu atla|turu geç|close|kapat/i }).first();
        const portalButtons = portal.locator('button');
        if (await dismiss.count() > 0 && await dismiss.isVisible().catch(() => false)) {
            await dismiss.click();
        } else if (await portalButtons.count() > 0) {
            // The initial welcome step has no translated skip label in some
            // locales; Joyride's close icon is the first button in that portal.
            await portalButtons.first().click();
        } else {
            // Escape is the documented Joyride close path and is also the safest
            // fallback when the icon has no accessible name in a translated shell.
            await page.keyboard.press('Escape');
        }
        await expect(tour).toBeHidden({ timeout: 3_000 });
    }

    const assistant = page.getByRole('dialog').filter({
        has: page.getByRole('button', { name: /go to dashboard|panele git/i }),
    }).first();
    if (await assistant.isVisible().catch(() => false)) {
        await assistant.getByRole('button', { name: /go to dashboard|panele git/i }).click();
        await expect(assistant).toBeHidden({ timeout: 3_000 });
    }
}

async function selectFacility(page: import('@playwright/test').Page, facilityId: string): Promise<void> {
    // A freshly seeded disposable account legitimately starts with the
    // onboarding tour.  Dismiss that real modal before exercising the shell
    // facility switcher; otherwise the overlay makes the button appear to be
    // a product failure and races the switcher's first render.
    await dismissOnboardingTour(page);
    // The trigger's accessible name changes once a facility is selected (it
    // becomes e.g. "CP4 Disabled SLA Site General"), so matching the
    // stable listbox affordance is the semantic contract here.
    const switcher = page.locator('button[aria-haspopup="listbox"]').first();
    await expect(switcher).toBeVisible({ timeout: 10_000 });
    // The shell replaces its trigger once the authoritative facility list is
    // hydrated. Give React one paint after visibility so Playwright does not
    // click the pre-hydration node that is about to be detached.
    await page.waitForTimeout(200);
    await switcher.click();
    const option = page.locator(`[data-facility-id="${facilityId}"]`);
    await expect(option).toBeVisible();
    const alreadySelected = await option.getAttribute('aria-selected') === 'true';
    const featureRequest = alreadySelected
        ? null
        : page.waitForRequest((request) => (
            request.url().includes(`/api/facilities/${facilityId}/features`)
            && request.headers()['x-facility-id'] === facilityId
        ));
    await option.click();
    // The feature request is the authoritative post-switch signal. Do not
    // inspect a legacy localStorage key here: principal-scoped storage is
    // deliberately namespaced and the browser test must verify the network
    // boundary rather than couple itself to persistence internals.
    if (featureRequest) await featureRequest;
}

async function assertSemanticLinks(page: import('@playwright/test').Page): Promise<void> {
    const links = await page.locator('a[href]').evaluateAll((elements) => elements.map((element) => ({
        href: (element as HTMLAnchorElement).getAttribute('href'),
        text: (
            element.getAttribute('aria-label')
            ?? element.getAttribute('title')
            ?? element.textContent
            ?? ''
        ).trim(),
    })));
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) {
        expect(link.href, `link has no href: ${link.text}`).toBeTruthy();
        expect(link.href, `javascript link found: ${link.text}`).not.toMatch(/^javascript:/i);
        expect(link.text, `empty link accessible name for ${link.href}`).not.toBe('');
    }
}

test.describe('CP4-F hostile browser, authorization and accessibility', () => {
    test.describe.configure({ mode: 'serial' });

    test('manager reaches approval inbox from the notification bell and deep link', async ({ page }, testInfo) => {
        requireHostileFixture(testInfo, Boolean(managerUser && process.env.E2E_CP4_EXPECT_PENDING_APPROVALS === '1'), 'Requires manager credentials and a disposable pending approval fixture.');
        await test.step('cp4-manager:login', () => login(page, managerUser!));
        await test.step('cp4-manager:dashboard', () => page.goto('/dashboard'));
        await test.step('cp4-manager:tour', () => dismissOnboardingTour(page));

        const bell = page.getByRole('button', { name: /notifications|bildirim/i }).first();
        await test.step('cp4-manager:bell', async () => {
            await expect(bell).toBeVisible();
            await bell.click();
        });
        const panel = page.getByRole('dialog', { name: /notifications|bildirim/i });
        await test.step('cp4-manager:panel', () => expect(panel).toBeVisible());
        const approvalLink = panel.getByRole('button', { name: /pending approvals|bekleyen onay/i });
        await test.step('cp4-manager:approval-link', async () => {
            await expect(approvalLink).toBeVisible();
            await approvalLink.click();
        });
        await test.step('cp4-manager:navigation', async () => {
            await expect(page).toHaveURL(/\/material-requests\?view=pending-approvals/);
            await expect(page.getByRole('heading', { name: /material requests|malzeme talepleri/i })).toBeVisible();
        });
    });

    test('technician can submit a material request through the facility-scoped form', async ({ page }, testInfo) => {
        requireHostileFixture(
            testInfo,
            Boolean(
                technicianUser
                && process.env.E2E_CP4_MATERIAL_CREATE === '1'
                && process.env.E2E_CP4_SLA_DISABLED_ID
            ),
            'Requires technician credentials and an explicit disposable mutation fixture.',
        );
        await login(page, technicianUser!);
        await selectFacility(page, process.env.E2E_CP4_SLA_DISABLED_ID!);
        await page.goto('/material-requests');
        await expect(page.getByRole('heading', { name: /material requests|malzeme talepleri/i })).toBeVisible();
        const createButton = page.getByRole('button', { name: /new material request|yeni malzeme talebi/i });
        await expect(createButton).toBeEnabled();
        await createButton.click();
        await page.getByLabel(/reason|gerekçe/i).fill(`CP4-F disposable request ${Date.now()}`);
        const itemSelect = page.getByRole('combobox', { name: /inventory item|envanter kalemi/i });
        await expect(itemSelect).toBeVisible();
        await expect.poll(async () => itemSelect.locator('option').count()).toBeGreaterThan(1);
        await itemSelect.selectOption({ index: 1 });
        await page.getByRole('button', { name: /^add$|^ekle$/i }).click();
        const submit = page.getByRole('button', { name: /^submit$|^gönder$/i });
        await expect(submit).toBeEnabled();
        const responsePromise = page.waitForResponse((response) => (
            response.url().includes('/api/material-requests')
            && response.request().method() === 'POST'
        ));
        await submit.click();
        const response = await responsePromise;
        expect(response.ok(), await response.text()).toBe(true);
    });

    test('requester cannot self-approve a material request', async ({ page }, testInfo) => {
        requireHostileFixture(testInfo, Boolean(requesterUser && process.env.E2E_CP4_REQUEST_ID), 'Requires requester credentials and a disposable request id owned by that requester.');
        await login(page, requesterUser!);
        await page.goto(`/material-requests/${process.env.E2E_CP4_REQUEST_ID}`);
        await expect(page.getByRole('heading', { name: /CP4 hostile-browser pending approval fixture/i })).toBeVisible();
        await expect(page.getByRole('button', { name: /approve request|talebi onayla/i })).toHaveCount(0);
        await expect(page.getByText(/no actions are available|hesabınız için işlem yok/i)).toBeVisible();
    });

    test('manager records a durable partial receipt with explicit stock mapping', async ({ page }, testInfo) => {
        requireHostileFixture(testInfo, Boolean(managerUser && process.env.E2E_CP4_PURCHASE_ORDER_ID), 'Requires manager credentials and a disposable SENT purchase order id.');
        const purchaseOrderId = process.env.E2E_CP4_PURCHASE_ORDER_ID!;
        const receiptQuantity = process.env.E2E_CP4_PARTIAL_RECEIPT_QUANTITY ?? '0.5';
        const isPurchaseOrderDetailResponse = (response: import('@playwright/test').Response) => (
            new URL(response.url()).pathname === `/api/purchase-orders/${purchaseOrderId}`
            && response.request().method() === 'GET'
        );
        const { accessToken } = await login(page, managerUser!);
        const detailResponsePromise = page.waitForResponse(isPurchaseOrderDetailResponse);
        await page.goto(`/purchase-orders/${purchaseOrderId}`);
        const detailResponse = await detailResponsePromise;
        expect(detailResponse.ok(), `Purchase-order detail returned HTTP ${detailResponse.status()}`).toBe(true);
        const detailPayload = await detailResponse.json() as {
            data?: {
                status?: string;
                version?: number;
                items?: Array<{
                    id: string;
                    description?: string;
                    inventoryDisposition?: string;
                    inventoryItemId?: string | null;
                    inventoryItem?: { id?: string; name?: string; version?: number } | null;
                    receivedQuantityDecimal?: string;
                }>;
            };
        };
        expect(detailPayload.data?.status).toBe('SENT');
        const stockLines = detailPayload.data?.items?.filter((item) => item.inventoryDisposition === 'STOCK') ?? [];
        expect(stockLines).toHaveLength(1);
        const stockLine = stockLines[0];
        if (!stockLine?.inventoryItemId || !stockLine.inventoryItem?.id || !stockLine.inventoryItem.name) {
            throw new Error('The disposable SENT purchase-order line has no authoritative stock destination.');
        }
        expect(stockLine.inventoryItem.id).toBe(stockLine.inventoryItemId);

        const receive = page.getByRole('button', { name: /receive|teslim al/i });
        await expect(receive).toBeVisible();
        await receive.click();
        const dialog = page.getByRole('dialog');
        await expect(dialog).toBeVisible();
        const fixedDestination = dialog.getByLabel(/inventory mapping|envanter eşlemesi/i);
        await expect(fixedDestination).toBeVisible();
        await expect(fixedDestination).toContainText(stockLine.inventoryItem.name);
        await expect(dialog.getByRole('combobox')).toHaveCount(0);

        const quantity = dialog.locator('input[inputmode="decimal"]').first();
        await quantity.fill(receiptQuantity);
        const responsePromise = page.waitForResponse((response) => (
            response.url().includes('/receive')
            && response.request().method() === 'POST'
        ));
        await dialog.getByRole('button', { name: /confirm|onayla/i }).click();
        const response = await responsePromise;
        expect(response.ok(), `Purchase-order receipt returned HTTP ${response.status()}`).toBe(true);
        const receiptRequest = response.request();
        const receiptBody = receiptRequest.postDataJSON() as {
            expectedPurchaseOrderVersion?: number;
            items?: Array<{
                purchaseOrderItemId?: string;
                quantity?: string;
                expectedReceivedQuantity?: string;
                inventoryItemId?: string;
                expectedInventoryVersion?: number;
            }>;
        };
        expect(receiptBody).toEqual({
            expectedPurchaseOrderVersion: detailPayload.data?.version,
            items: [{
                purchaseOrderItemId: stockLine.id,
                quantity: receiptQuantity,
                expectedReceivedQuantity: stockLine.receivedQuantityDecimal,
                inventoryItemId: stockLine.inventoryItemId,
                expectedInventoryVersion: stockLine.inventoryItem.version,
            }],
        });
        const idempotencyKey = receiptRequest.headers()['idempotency-key'];
        expect(idempotencyKey).toBeTruthy();

        const receiptPayload = await response.json() as {
            success?: boolean;
            replayed?: boolean;
            commandId?: string;
            data?: {
                receiptId?: string;
                purchaseOrderId?: string;
                status?: string;
                lines?: Array<{
                    purchaseOrderItemId?: string;
                    inventoryItemId?: string;
                    quantity?: string;
                }>;
            };
        };
        expect(receiptPayload).toEqual(expect.objectContaining({
            success: true,
            replayed: false,
            commandId: expect.any(String),
            data: expect.objectContaining({
                receiptId: expect.any(String),
                purchaseOrderId,
                status: 'PARTIALLY_RECEIVED',
                lines: [expect.objectContaining({
                    purchaseOrderItemId: stockLine.id,
                    inventoryItemId: stockLine.inventoryItemId,
                    quantity: receiptQuantity,
                })],
            }),
        }));

        await page.reload();
        await expect(page.getByText(/partially received|kısmi teslim/i)).toBeVisible();
        // Navigation response bodies belong to Chromium's loader and can be
        // released during reload. Own a fresh, cache-bypassed API response with
        // the process-local session token and the exact facility scope instead.
        const durableReadback = await page.request.get(`/api/purchase-orders/${purchaseOrderId}`, {
            headers: {
                Authorization: `Bearer ${accessToken}`,
                'Cache-Control': 'no-cache',
                'X-Facility-ID': process.env.E2E_CP4_SLA_DISABLED_ID!,
            },
        });
        expect(durableReadback.ok(), `Durable purchase-order readback returned HTTP ${durableReadback.status()}`).toBe(true);
        const durableDetailPayload = await durableReadback.json() as typeof detailPayload;
        expect(durableDetailPayload.data?.status).toBe('PARTIALLY_RECEIVED');
        const durableStockLine = durableDetailPayload.data?.items?.find((item) => item.id === stockLine.id);
        expect(durableStockLine?.inventoryDisposition).toBe('STOCK');
        expect(durableStockLine?.inventoryItemId).toBe(stockLine.inventoryItemId);
        expect(durableStockLine?.receivedQuantityDecimal).toBe(receiptQuantity);
    });

    test('capability direct denial stays on the route and facility switching re-scopes requests', async ({ page }, testInfo) => {
        requireHostileFixture(testInfo, Boolean(deniedUser && process.env.E2E_CP4_SECOND_FACILITY_ID), 'Requires a deliberately under-privileged disposable user and a second assigned facility.');
        await login(page, deniedUser!);
        await page.goto('/access-management');
        await expect(page.getByRole('alert')).toContainText(/forbidden|unauthorized|erişim|yetki/i);
        await expect(page).toHaveURL(/\/access-management$/);
        await page.goto('/dashboard');
        await selectFacility(page, process.env.E2E_CP4_SECOND_FACILITY_ID!);
        const inventoryRequest = page.waitForRequest((request) => (
            request.url().includes('/api/inventory')
            && request.headers()['x-facility-id'] === process.env.E2E_CP4_SECOND_FACILITY_ID
        ));
        await page.goto('/inventory');
        await inventoryRequest;
    });

    test('SLA disabled/enabled facilities expose an explicit A/B contract', async ({ page }, testInfo) => {
        requireHostileFixture(testInfo, Boolean(managerUser && process.env.E2E_CP4_SLA_DISABLED_ID && process.env.E2E_CP4_SLA_ENABLED_ID), 'Requires manager credentials and two disposable facilities with SLA disabled/enabled.');
        await login(page, managerUser!);
        await page.goto('/dashboard');
        await selectFacility(page, process.env.E2E_CP4_SLA_DISABLED_ID!);
        await page.goto('/slas');
        await expect(page.getByRole('button', { name: /new sla|yeni sla/i })).toHaveCount(0);
        await expect(page.locator('[data-testid="sla-disabled-state"], [role="alert"]')).toBeVisible();

        await page.goto('/dashboard');
        await selectFacility(page, process.env.E2E_CP4_SLA_ENABLED_ID!);
        await page.goto('/slas');
        await expect(page.getByRole('heading', { name: /sla configurations|sla yapılandırmaları/i })).toBeVisible();
        // MANAGER is a status/breach reader, not a tenant SLA configurator.
        // The page must be reachable without PersonnelManagerRoute, while
        // create/edit/setup affordances remain exact-ADMIN only.
        await expect(page.getByTestId('sla-create-btn')).toHaveCount(0);
        await expect(page.getByRole('button', { name: /edit|düzenle/i })).toHaveCount(0);
    });

    test('offline mutation remains rejected and an injected Electron bridge is ignored', async ({ page, context }, testInfo) => {
        requireHostileFixture(testInfo, Boolean(managerUser), 'Requires manager credentials for the online-to-offline browser transition.');
        await page.addInitScript(() => {
            (window as any).__cp4BridgeCalls = 0;
            const fail = () => {
                (window as any).__cp4BridgeCalls += 1;
                throw new Error('bridge must not be called');
            };
            (window as any).electronAPI = {
                isElectron: true,
                db: {
                    getAll: fail,
                    getById: fail,
                    insert: fail,
                    update: fail,
                    delete: fail,
                    query: fail,
                    count: fail,
                },
                sync: { addToQueue: fail },
                generateId: fail,
            };
        });
        await login(page, managerUser!);
        await page.goto('/device-reset');
        // Authenticated users must see the fail-closed alert; the redacted
        // pre-auth inspection surface is intentionally unavailable after login.
        await expect(page.getByRole('alert')).toContainText(/unavailable|only available|available before sign-in|kullanılamaz|oturum/i);
        expect(await page.evaluate(() => (window as any).__cp4BridgeCalls)).toBe(0);
        await page.goto('/material-requests');
        await expect(page.getByRole('heading', { name: /material requests|malzeme talepleri/i })).toBeVisible();
        await page.evaluate(() => {
            const probeWindow = window as typeof window & { __cp4OfflineEventProbe?: Promise<boolean> };
            probeWindow.__cp4OfflineEventProbe = new Promise<boolean>((resolve) => {
                let settled = false;
                const finish = (observed: boolean) => {
                    if (settled) return;
                    settled = true;
                    window.clearTimeout(timer);
                    window.removeEventListener('offline', handleOffline);
                    resolve(observed);
                };
                const handleOffline = () => finish(true);
                const timer = window.setTimeout(() => finish(false), 1_000);
                window.addEventListener('offline', handleOffline, { once: true });
            });
        });
        await context.setOffline(true);
        const offlineEventObserved = await page.evaluate(async () => {
            const probeWindow = window as typeof window & { __cp4OfflineEventProbe?: Promise<boolean> };
            const observed = await (probeWindow.__cp4OfflineEventProbe ?? Promise.resolve(false));
            delete probeWindow.__cp4OfflineEventProbe;
            return observed;
        });
        const domDiagnostic = await page.evaluate(() => {
            const normalize = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();
            const redact = (value: string | null | undefined) => normalize(value)
                .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
                .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+/gi, '[email]')
                .replace(/https?:\/\/\S+/gi, '[url]')
                .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27,}\b/gi, '[id]')
                .replace(/\b[0-9a-f]{32,}\b/gi, '[redacted]')
                .slice(0, 240);
            const isVisible = (element: HTMLElement) => {
                const style = window.getComputedStyle(element);
                const rect = element.getBoundingClientRect();
                return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
            };
            const main = document.querySelector('main');
            const statuses = Array.from(document.querySelectorAll<HTMLElement>('[role="status"]')).filter(isVisible);
            const createButton = Array.from(main?.querySelectorAll<HTMLButtonElement>('button') ?? []).find((button) => (
                /new material request|yeni malzeme talebi/i.test(normalize(button.textContent))
            ));
            const globalOffline = statuses.find((element) => (
                !main?.contains(element)
                && /offline|cached reads only|çevrimdışı|yalnızca önbellekteki veriler/i.test(normalize(element.textContent))
            ));
            return {
                path: window.location.pathname,
                navigatorOnline: window.navigator.onLine,
                readyState: document.readyState,
                mainCount: document.querySelectorAll('main').length,
                visibleStatuses: statuses.slice(0, 10).map((element) => ({
                    scope: main?.contains(element) ? 'main' : 'global',
                    text: redact(element.textContent),
                })),
                globalOfflineBanner: globalOffline
                    ? { visible: true, text: redact(globalOffline.textContent) }
                    : { visible: false, text: null },
                createButton: createButton
                    ? { count: 1, disabled: createButton.disabled, ariaDisabled: createButton.getAttribute('aria-disabled') }
                    : { count: 0, disabled: null, ariaDisabled: null },
                routeHeading: redact(main?.querySelector('h1, h2')?.textContent),
            };
        });
        const offlineDiagnostic = {
            ...domDiagnostic,
            offlineEventObserved: offlineEventObserved,
        };
        const diagnosticMessage = `CP4 offline diagnostic: ${JSON.stringify(offlineDiagnostic)}`;
        // A missing create affordance is only an acceptable fail-closed state
        // when the intended route and authenticated shell are still alive.
        // Otherwise an error boundary or unmounted page could false-green this
        // mutation check merely by removing every button from the document.
        expect(domDiagnostic.path, diagnosticMessage).toBe('/material-requests');
        expect(domDiagnostic.mainCount, diagnosticMessage).toBe(1);
        expect(domDiagnostic.navigatorOnline, diagnosticMessage).toBe(false);
        expect(domDiagnostic.routeHeading, diagnosticMessage).toMatch(/material requests|malzeme talepleri/i);
        const hasOfflineNotice = domDiagnostic.globalOfflineBanner.visible
            || domDiagnostic.visibleStatuses.some(({ text }) => /internet connection is required|internet bağlantısı gerekir|offline|çevrimdışı/i.test(text));
        const createMutationBlocked = domDiagnostic.createButton.count === 0
            || domDiagnostic.createButton.disabled === true
            || domDiagnostic.createButton.ariaDisabled === 'true';
        expect(offlineEventObserved, diagnosticMessage).toBe(true);
        expect(hasOfflineNotice, diagnosticMessage).toBe(true);
        // Capability snapshots deliberately fail closed when their background
        // refresh cannot complete offline. The create affordance is therefore
        // validly either disabled or removed; both states prevent mutation.
        expect(createMutationBlocked, diagnosticMessage).toBe(true);
        expect(await page.evaluate(() => (window as any).__cp4BridgeCalls)).toBe(0);
    });

    test('keyboard, semantic links, target sizes and reduced-motion contract hold across breakpoints', async ({ page }, testInfo) => {
        requireHostileFixture(testInfo, Boolean(adminUser), 'Requires explicit disposable E2E_ADMIN_EMAIL/E2E_ADMIN_PASSWORD credentials.');
        await login(page, adminUser!);
        await page.goto('/dashboard');
        await dismissOnboardingTour(page);
        await expect(page.getByRole('main')).toBeVisible();
        for (const width of [360, 390, 768, 1440]) {
            await test.step(`cp4-responsive:${width}`, async () => {
                // Apply the reduced-motion contract before crossing a responsive
                // breakpoint. Otherwise the desktop-to-mobile resize can start
                // the normal layout transitions and axe may inspect an
                // intermediate compositor frame rather than the settled shell.
                await page.emulateMedia({ reducedMotion: 'reduce' });
                await page.setViewportSize({ width, height: 900 });
                await page.evaluate(() => new Promise<void>((resolve) => {
                    window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()));
                }));
                await expect.poll(async () => page.evaluate(() => (
                    document.getAnimations().filter((animation) => animation.playState === 'running').length
                )), {
                    message: `responsive layout still animating at ${width}px`,
                }).toBe(0);
                await expect.poll(async () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
                await assertSemanticLinks(page);
                const buttons = await page.locator('button:visible').evaluateAll((elements) => elements.map((element) => {
                    const rect = element.getBoundingClientRect();
                    return { width: rect.width, height: rect.height, label: element.getAttribute('aria-label') ?? element.textContent?.trim() };
                }));
                for (const button of buttons) {
                    expect(button.width, `button too narrow at ${width}px: ${button.label}`).toBeGreaterThanOrEqual(44);
                    expect(button.height, `button too short at ${width}px: ${button.label}`).toBeGreaterThanOrEqual(44);
                }
                expect(await page.evaluate(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true);
                await scanA11y(page, `dashboard-${width}`);
            });
        }
    });

    test('notification dialog closes with Escape and preserves focus', async ({ page }, testInfo) => {
        requireHostileFixture(testInfo, Boolean(adminUser), 'Requires explicit disposable E2E_ADMIN_EMAIL/E2E_ADMIN_PASSWORD credentials.');
        await login(page, adminUser!);
        await page.goto('/dashboard');
        await dismissOnboardingTour(page);
        const bell = page.getByRole('button', { name: /notifications|bildirim/i }).first();
        await expect(bell).toBeVisible();
        await expect(bell).toHaveAttribute('aria-expanded', 'false');
        await bell.focus();
        await bell.click();
        await expect(page.getByRole('dialog', { name: /notifications|bildirim/i })).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog', { name: /notifications|bildirim/i })).toBeHidden();
        await expect(bell).toBeFocused();
    });
});
