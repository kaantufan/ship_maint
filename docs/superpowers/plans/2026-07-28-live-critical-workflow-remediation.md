# Neryth Live Critical Workflow Remediation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the live password-reset failure and the confirmed work-order, procurement, authorization, inventory, and asset-integrity defects without weakening tenant/facility isolation or creating a high-blast-radius release.

**Architecture:** Deliver four independently releasable waves. Wave A fixes the isolated authentication blocker. Wave B closes P0 data-integrity and confidentiality defects. Wave C repairs P1 operational integrity and idempotency. Wave D removes stale-cache and UX failure seams. Every write stays tenant-scoped, every state transition uses an atomic database predicate, and every live mutation has a deterministic regression test before implementation.

**Tech Stack:** Node.js 22.13, TypeScript 5.9, Express 4.18, Prisma 5.22, PostgreSQL 16, React 18, TanStack Query 5, React Hook Form 7, i18next 26, Vitest 3, Playwright.

## Global Constraints

- Start from production SHA `e0b5a72247795051d88519e922f9c7aaf93dff5b` on branch `codex/live-critical-fixes-2026-07-28`; do not commit directly to `main`.
- Preserve the twelve pre-existing untracked user files; never stage, delete, rename, or rewrite them.
- Do not edit `backend/src/middleware/tenantResolver.ts`, Docker/Compose/Caddy files, Vitest configuration, frontend test setup, or the V7.6 baseline migration.
- Every tenant-data query must use `req.tenantPrisma`, `getTenantPrisma(companyId)`, or the transaction-bound tenant client.
- Non-admin actors must remain facility-scoped; authorization and aggregate state must be rechecked inside the same transaction as each mutation.
- API errors must use `{ "error": { "code": "...", "message": "..." } }`.
- UI strings must use i18n and remain at full parity across `en,tr,de,es,fr,ja,ko,pt,ru,zh,ar`.
- No reset token, password, supplier price, JWT, raw email address, or other bearer/secret material may enter logs, tests, screenshots, or commit messages.
- Each release wave must pass its targeted regression suite and the complete repository quality gates before deployment.
- Production deployment must use the exact immutable commit SHA and `scripts/deploy.sh`; never run the demo seed.

## Confirmed Live Baseline

- Admin-issued signed reset links are valid: the same token accepted a policy-compliant password with HTTP 200.
- A six-character password containing uppercase, lowercase, and a digit passes `ResetPassword.tsx` but receives HTTP 400 `VALIDATION_ERROR`.
- A successful reset clears the token and password-reset expiry; replay is rejected.
- Two concurrent work-order completion calls with the same version both committed and created two maintenance records.
- A material request converted to a purchase order remained `UNRESOLVED`; the UI-selected inventory mapping was rejected with `409 INVENTORY_MAPPING_REQUIRED`.
- `VIEWER` and `TECHNICIAN` purchase-order detail responses contained vendor and price data.
- Same-facility non-owners could read another user's material-request detail.
- Inventory low-stock and shortage filters returned incorrect results for Prisma Decimal values.
- Supplier soft-delete left a dangling `inventoryItem.supplierId`.
- An inactive facility accepted a new system.
- Concurrent part updates both succeeded without incrementing `version`.
- Same-key purchase-order cancel and full-receipt retries returned state conflicts instead of replaying.

---

## Release Wave A — Password Reset Access Hotfix

### Task 1: Unify the password-policy and reset-token error contract

**Files:**
- Create: `frontend/src/lib/passwordPolicy.ts`
- Create: `frontend/src/lib/apiError.ts`
- Create: `frontend/src/pages/ResetPassword.test.tsx`
- Modify: `frontend/src/pages/ResetPassword.tsx`
- Modify: `frontend/src/pages/EmailVerification.tsx`
- Modify: `frontend/src/pages/MyAccount.tsx`
- Modify: `backend/src/routes/auth.ts:1335-1447`
- Modify: `backend/src/routes/auth.test.ts:2303-2383`
- Modify: `frontend/src/pages/EmailVerification.test.tsx`
- Modify: all eleven `frontend/src/i18n/locales/*.json` files

**Interfaces:**
- Produces: `PASSWORD_MIN_LENGTH: 8`, `PASSWORD_POLICY_PATTERN: RegExp`, and `satisfiesPasswordPolicy(value: unknown): value is string`.
- Produces: `apiErrorCode(error: unknown): string | undefined` and `apiErrorMessage(error: unknown, fallback: string): string`.
- Produces backend error codes `INVALID_PASSWORD_POLICY` and `RESET_TOKEN_INVALID_OR_EXPIRED`.
- Consumes the existing backend `satisfiesPasswordPolicy()` contract from `backend/src/utils/passwordPolicy.ts`.

- [ ] **Step 1: Add a frontend regression test for the exact live failure**

  In `frontend/src/pages/ResetPassword.test.tsx`, render the page at `/reset-password?token=signed-test-token`, fill both password inputs with `Aa1234`, and assert:

  ```ts
  expect(authAPI.resetPassword).not.toHaveBeenCalled();
  expect(screen.getByText(
    'Password must be at least 8 characters with uppercase, lowercase, and a number',
  )).toBeInTheDocument();
  ```

  Add a second test with `ValidPass1` that asserts:

  ```ts
  expect(authAPI.resetPassword).toHaveBeenCalledWith(
    'signed-test-token',
    'ValidPass1',
  );
  ```

- [ ] **Step 2: Run the frontend test and verify it is red**

  Run:

  ```bash
  npm test --prefix frontend -- --run src/pages/ResetPassword.test.tsx
  ```

  Expected: the weak-password test fails because the current form accepts six characters and calls the API.

- [ ] **Step 3: Add backend tests for stable reset error codes**

  Extend `backend/src/routes/auth.test.ts` with these direct-handler assertions:

  ```ts
  it('returns INVALID_PASSWORD_POLICY without consuming the reset token', async () => {
      const req = createMockReq({
          method: 'POST',
          body: {
              token: 'valid-reset-token-that-is-long-enough',
              newPassword: 'Aa1234',
          },
      });
      const res = buildRes();

      await handler(req, res);

      expect(res.statusCode).toBe(400);
      expect(res.body.error).toEqual({
          code: 'INVALID_PASSWORD_POLICY',
          message: PASSWORD_POLICY_MESSAGE,
      });
      expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });

  it('returns RESET_TOKEN_INVALID_OR_EXPIRED for a used or expired token', async () => {
      mockPrisma.user.findFirst.mockResolvedValue(null);
      const req = createMockReq({
          method: 'POST',
          body: {
              token: 'expired-reset-token-that-is-long-enough',
              newPassword: 'ValidPass1',
          },
      });
      const res = buildRes();

      await handler(req, res);

      expect(res.statusCode).toBe(400);
      expect(res.body.error.code).toBe('RESET_TOKEN_INVALID_OR_EXPIRED');
  });
  ```

- [ ] **Step 4: Run the backend reset tests and verify they are red**

  Run:

  ```bash
  npm test --prefix backend -- --run src/routes/auth.test.ts -t "reset-password"
  ```

  Expected: the tests fail because the current handler emits generic string errors that normalize to `VALIDATION_ERROR`.

- [ ] **Step 5: Create the shared frontend password policy**

  Add `frontend/src/lib/passwordPolicy.ts`:

  ```ts
  export const PASSWORD_MIN_LENGTH = 8;

  export const PASSWORD_POLICY_PATTERN =
    /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,}$/;

  export function satisfiesPasswordPolicy(value: unknown): value is string {
    return typeof value === 'string' && PASSWORD_POLICY_PATTERN.test(value);
  }
  ```

  This intentionally mirrors the backend contract; do not strengthen one side independently in this hotfix.

- [ ] **Step 6: Create a canonical frontend API-error reader**

  Add `frontend/src/lib/apiError.ts`:

  ```ts
  type ApiErrorBody = {
    error?: string | { code?: unknown; message?: unknown };
    errorCode?: unknown;
  };

  export function apiErrorCode(error: unknown): string | undefined {
    if (!error || typeof error !== 'object') return undefined;
    const body = (error as { response?: { data?: ApiErrorBody } }).response?.data;
    if (!body) return undefined;
    if (typeof body.errorCode === 'string') return body.errorCode;
    if (
      body.error &&
      typeof body.error === 'object' &&
      typeof body.error.code === 'string'
    ) return body.error.code;
    return undefined;
  }

  export function apiErrorMessage(error: unknown, fallback: string): string {
    if (!error || typeof error !== 'object') return fallback;
    const body = (error as { response?: { data?: ApiErrorBody } }).response?.data;
    if (!body) return fallback;
    if (typeof body.error === 'string') return body.error;
    if (
      body.error &&
      typeof body.error === 'object' &&
      typeof body.error.message === 'string'
    ) return body.error.message;
    return fallback;
  }
  ```

- [ ] **Step 7: Make backend password-policy and token errors explicit**

  In `backend/src/routes/auth.ts`, change the reset route's `newPassword` validator to `.isString()` so the handler owns the semantic policy code. Before token lookup, return:

  ```ts
  if (!satisfiesPasswordPolicy(newPassword)) {
      res.status(400).json(buildErrorResponse(
          'INVALID_PASSWORD_POLICY',
          PASSWORD_POLICY_MESSAGE,
      ));
      return;
  }
  ```

  Replace both invalid/expired token responses with:

  ```ts
  res.status(400).json(buildErrorResponse(
      'RESET_TOKEN_INVALID_OR_EXPIRED',
      'This password reset link is invalid, expired, or has already been used',
  ));
  ```

  Preserve the existing transaction, token digest check, expiry check, session revocation, cache invalidation, and socket disconnect behavior.

- [ ] **Step 8: Align every tenant-user password entry surface**

  In `ResetPassword.tsx`, `EmailVerification.tsx`, and `MyAccount.tsx`, use `satisfiesPasswordPolicy()` instead of length-only validation.

  For React Hook Form fields:

  ```ts
  validate: (value) =>
    satisfiesPasswordPolicy(value) ||
    t('auth.passwordPolicy'),
  ```

  Do not change the separate god-dashboard/admin-user 12-character policy.

- [ ] **Step 9: Remove reset tokens from browser history after capture**

  In `ResetPassword.tsx`, retain the initial token in memory and replace the URL:

  ```ts
  const [searchParams] = useSearchParams();
  const tokenRef = useRef<string | null>(searchParams.get('token'));
  const token = tokenRef.current;

  useEffect(() => {
    if (token) navigate('/reset-password', { replace: true });
  }, [navigate, token]);
  ```

  Add a test that asserts the password form remains usable after the query string is removed.

- [ ] **Step 10: Render retryable and terminal failures differently**

  In `ResetPassword.tsx`:

  ```ts
  const code = apiErrorCode(error);
  if (code === 'RESET_TOKEN_INVALID_OR_EXPIRED') {
    setTerminalError(t('auth_resetPassword_linkExpired'));
    return;
  }
  if (code === 'INVALID_PASSWORD_POLICY') {
    setFormError(t('auth.passwordPolicy'));
    return;
  }
  if (code === 'RATE_LIMITED') {
    setFormError(t('auth_resetPassword_rateLimited'));
    return;
  }
  setFormError(apiErrorMessage(error, t('auth_resetPassword_failed')));
  ```

  Keep the form and token retryable for password-policy and transient failures. Clear the in-memory token only after success or a terminal invalid/expired response.

- [ ] **Step 11: Update all locale files**

  Add these keys with full parity:

  | Locale | `auth.passwordPolicy` |
  |---|---|
  | en | `Password must be at least 8 characters with uppercase, lowercase, and a number.` |
  | tr | `Parola en az 8 karakter olmalı; büyük harf, küçük harf ve rakam içermelidir.` |
  | de | `Das Passwort muss mindestens 8 Zeichen sowie Großbuchstaben, Kleinbuchstaben und eine Zahl enthalten.` |
  | es | `La contraseña debe tener al menos 8 caracteres, mayúsculas, minúsculas y un número.` |
  | fr | `Le mot de passe doit contenir au moins 8 caractères, une majuscule, une minuscule et un chiffre.` |
  | ja | `パスワードは8文字以上で、大文字、小文字、数字を含める必要があります。` |
  | ko | `비밀번호는 8자 이상이며 대문자, 소문자, 숫자를 포함해야 합니다.` |
  | pt | `A senha deve ter pelo menos 8 caracteres, letras maiúsculas, minúsculas e um número.` |
  | ru | `Пароль должен содержать не менее 8 символов, прописную и строчную буквы и цифру.` |
  | zh | `密码必须至少包含 8 个字符，并包含大写字母、小写字母和数字。` |
  | ar | `يجب أن تتكون كلمة المرور من 8 أحرف على الأقل وأن تتضمن حرفًا كبيرًا وحرفًا صغيرًا ورقمًا.` |

  Also add localized `auth_resetPassword_linkExpired` and `auth_resetPassword_rateLimited` messages to all eleven files. Keep the existing `auth.resetPassword` string intact because the tenant-admin user surface consumes it as a leaf key; converting it to an object would break that UI. Replace the obsolete `auth_resetPassword_minLength` values with the same locale's complete policy message so dormant consumers cannot reintroduce the six-character rule.

- [ ] **Step 12: Run the auth hotfix gates**

  Run:

  ```bash
  npm test --prefix backend -- --run src/routes/auth.test.ts src/utils/passwordPolicy.test.ts src/services/securityEventOutboxService.test.ts
  npm test --prefix frontend -- --run src/pages/ResetPassword.test.tsx src/pages/EmailVerification.test.tsx
  npm run build --prefix backend
  npm run build --prefix frontend
  node scripts/check-i18n-parity.js --strict
  npm run check:i18n-leak
  ```

  Expected: all commands exit 0; the six-character password is blocked client-side, the backend returns `INVALID_PASSWORD_POLICY`, and a valid signed token succeeds once.

- [ ] **Step 13: Commit Release Wave A**

  ```bash
  git add backend/src/routes/auth.ts backend/src/routes/auth.test.ts \
    frontend/src/lib/passwordPolicy.ts frontend/src/lib/apiError.ts \
    frontend/src/pages/ResetPassword.tsx frontend/src/pages/ResetPassword.test.tsx \
    frontend/src/pages/EmailVerification.tsx frontend/src/pages/EmailVerification.test.tsx \
    frontend/src/pages/MyAccount.tsx frontend/src/i18n/locales
  git commit -m "fix(auth): align password reset policy and token errors"
  ```

---

## Release Wave B — P0 Data Integrity, Confidentiality, and Procurement

### Task 2: Make work-order completion an atomic compare-and-swap

**Files:**
- Modify: `backend/src/services/workOrderService.ts:488-553`
- Modify: `backend/src/__tests__/integration/work-order-completion.postgres.test.ts`
- Modify: `backend/src/services/workOrderService.test.ts`
- Modify: `backend/src/services/workOrderService.full.test.ts`

**Interfaces:**
- Consumes: `CompleteWorkOrderInput.version`.
- Produces: exactly one committed completion and maintenance record for one `(companyId, workOrderId, version)` tuple.

- [ ] **Step 1: Extend the PostgreSQL integration test with two concurrent completions**

  Add:

  ```ts
  const attempts = await Promise.allSettled([
    completeWorkOrder(db, workOrder.id, input, actor),
    completeWorkOrder(db, workOrder.id, input, actor),
  ]);

  expect(attempts.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  expect(attempts.filter((result) => result.status === 'rejected')).toHaveLength(1);
  expect(await prisma.maintenanceRecord.count({
    where: { companyId, workOrder: { id: workOrder.id } },
  })).toBe(1);
  expect((await prisma.workOrder.findUniqueOrThrow({
    where: { id: workOrder.id },
  })).version).toBe(2);
  ```

- [ ] **Step 2: Run the PostgreSQL test and verify it is red**

  Run against a disposable migrated database:

  ```bash
  NERYTH_WO_COMPLETION_TEST_DATABASE_URL="$PM_TEST_DATABASE_URL" \
    npm test --prefix backend -- --run \
    src/__tests__/integration/work-order-completion.postgres.test.ts
  ```

  Expected: both calls fulfill or two maintenance records exist.

- [ ] **Step 3: Replace the check-then-write update with transaction-bound CAS**

  Keep maintenance-record creation inside the transaction, then replace `workOrder.update({ where: { id } })` with:

  ```ts
  const claimed = await tx.workOrder.updateMany({
    where: {
      id,
      companyId: user.companyId,
      deletedAt: null,
      status: 'IN_PROGRESS',
      version: input.version,
    },
    data: {
      status: 'COMPLETED',
      completedDate: new Date(),
      completedById: user.id,
      completedByNameSnapshot: completor?.name ?? null,
      actualHours: input.actualHours
        ? parseFloat(String(input.actualHours))
        : null,
      notes: input.notes || existing.notes,
      maintenanceRecordId,
      version: { increment: 1 },
    },
  });
  if (claimed.count !== 1) throw new OptimisticLockError();
  ```

  Fetch the result with the same transaction client after the CAS. Throwing on `count !== 1` must roll back the maintenance record created earlier in the transaction.

- [ ] **Step 4: Apply the same CAS pattern to update, status, and assignment mutations**

  Every path that accepts an expected `version` must include `{ companyId, status/version predicate }` in `updateMany`, then fetch after success. Do not leave a second check-then-write seam in `updateWorkOrder()`, `changeWorkOrderStatus()`, or `assignWorkOrder()`.

- [ ] **Step 5: Run work-order tests**

  ```bash
  npm test --prefix backend -- --run \
    src/services/workOrderService.test.ts \
    src/routes/workOrders.test.ts \
    src/__tests__/integration/work-order-completion.postgres.test.ts
  ```

  Expected: one concurrent winner, one optimistic-lock conflict, one linked maintenance record, no orphan.

- [ ] **Step 6: Commit**

  ```bash
  git add backend/src/services/workOrderService.ts \
    backend/src/services/workOrderService.test.ts \
    backend/src/services/workOrderService.full.test.ts \
    backend/src/__tests__/integration/work-order-completion.postgres.test.ts
  git commit -m "fix(work-orders): enforce atomic completion CAS"
  ```

### Task 3: Enforce server-side procurement confidentiality and material-request ownership

**Files:**
- Create: `backend/src/services/procurementResponsePolicy.ts`
- Create: `backend/src/services/procurementResponsePolicy.test.ts`
- Modify: `backend/src/routes/purchaseOrders.ts`
- Modify: `backend/src/routes/procurementCoverageWave.test.ts`
- Modify: `backend/src/services/purchaseOrderService.ts`
- Modify: `backend/src/services/materialRequestService.ts`
- Modify: `backend/src/services/materialRequestService.test.ts`
- Modify: `backend/src/routes/procurementCoverageWave.test.ts`
- Modify: `frontend/src/pages/PurchaseOrderDetail.tsx`
- Modify: `frontend/src/pages/PurchaseOrderDetail.test.tsx`

**Interfaces:**
- Produces: `serializePurchaseOrderForActor(actor, purchaseOrder)` for list/detail/stats.
- Produces: `assertCanReadMaterialRequest(actor, request)` with owner scope for `TECHNICIAN`, `VIEWER`, and `REQUESTER`.

- [ ] **Step 1: Write failing response-policy tests**

  Assert that a `VIEWER` or `TECHNICIAN` response omits:

  ```ts
  vendorName
  vendorEmail
  vendorPhone
  totalAmount
  items[].unitPrice
  items[].unitPriceDecimal
  items[].totalPrice
  items[].totalPriceDecimal
  ```

  Assert that an eligible `MANAGER` or `ADMIN` retains those fields.

- [ ] **Step 2: Write failing material-request detail tests**

  For a non-owner `TECHNICIAN`, `VIEWER`, and `REQUESTER` in the same facility, expect `MATERIAL_REQUEST_NOT_FOUND` or `MATERIAL_REQUEST_FORBIDDEN`. An owner must continue to receive the record; `MANAGER` and `ADMIN` retain facility-scoped access.

- [ ] **Step 3: Implement role-shaped purchase-order DTOs**

  Use an allowlist serializer rather than deleting fields from a Prisma object:

  ```ts
  const canSeeCommercial = ['MANAGER', 'ADMIN', 'SUPER_ADMIN']
    .includes(actor.role);

  return {
    id: po.id,
    poNumber: po.poNumber,
    status: po.status,
    facilityId: po.facilityId,
    facility: po.facility,
    currency: po.currency,
    notes: po.notes,
    items: po.items.map((item) => ({
      id: item.id,
      description: item.description,
      quantityDecimal: String(item.quantityDecimal),
      receivedQuantityDecimal: String(item.receivedQuantityDecimal),
      inventoryDisposition: item.inventoryDisposition,
      inventoryItemId: item.inventoryItemId,
      ...(canSeeCommercial ? {
        unitPriceDecimal: String(item.unitPriceDecimal),
        totalPriceDecimal: String(item.totalPriceDecimal),
      } : {}),
    })),
    ...(canSeeCommercial ? {
      vendorName: po.vendorName,
      vendorEmail: po.vendorEmail,
      vendorPhone: po.vendorPhone,
      totalAmount: po.totalAmount,
    } : {}),
  };
  ```

  Apply the serializer to list, detail, stats, and mutation responses; do not leave a raw `purchaseOrder` response path.

- [ ] **Step 4: Enforce owner scope in material-request detail**

  After facility access is proven:

  ```ts
  if (
    ['TECHNICIAN', 'VIEWER', 'REQUESTER'].includes(actor.role) &&
    request.requestedById !== actor.id
  ) {
    throw new MaterialRequestError(
      404,
      'MATERIAL_REQUEST_NOT_FOUND',
      'Material request not found',
    );
  }
  ```

  Use metadata-safe 404 for non-owner reads.

- [ ] **Step 5: Run authorization suites**

  ```bash
  npm test --prefix backend -- --run \
    src/services/procurementResponsePolicy.test.ts \
    src/routes/procurementCoverageWave.test.ts \
    src/services/materialRequestService.test.ts
  npm run check:raw-sql
  npm run check:upsert
  ```

- [ ] **Step 6: Commit**

  ```bash
  git add backend/src/services/procurementResponsePolicy.ts \
    backend/src/services/procurementResponsePolicy.test.ts \
    backend/src/routes/purchaseOrders.ts \
    backend/src/services/purchaseOrderService.ts \
    backend/src/services/materialRequestService.ts \
    backend/src/services/materialRequestService.test.ts \
    backend/src/routes/procurementCoverageWave.test.ts \
    frontend/src/pages/PurchaseOrderDetail.tsx \
    frontend/src/pages/PurchaseOrderDetail.test.tsx
  git commit -m "fix(procurement): enforce commercial and owner read policy"
  ```

### Task 4: Make converted material-request lines receivable

**Files:**
- Modify: `backend/src/services/procurementWorkflowService.ts:557-605`
- Modify: `backend/src/services/purchaseOrderService.ts`
- Modify: `backend/src/services/purchaseOrderService.test.ts`
- Modify: `backend/src/services/procurementResponsePolicy.ts`
- Modify: `backend/src/services/procurementResponsePolicy.test.ts`
- Modify: `backend/src/services/purchaseReceiptService.ts`
- Modify: `backend/src/routes/purchaseOrders.ts`
- Modify: `frontend/src/pages/PurchaseOrderDetail.tsx`
- Modify: `frontend/src/services/api/purchaseOrders.ts`
- Modify: `frontend/src/i18n/locales/{en,tr,de,es,fr,ja,ko,pt,ru,zh,ar}.json`
- Create: `backend/scripts/reconcile-material-request-po-mappings.ts`
- Create: `backend/src/services/materialRequestPurchaseOrderMapping.test.ts`
- Create: `backend/src/__tests__/integration/material-request-po-receipt.postgres.test.ts`
- Modify: `backend/src/services/purchaseReceiptService.test.ts`
- Modify: `frontend/src/pages/PurchaseOrderDetail.test.tsx`

**Interfaces:**
- Produces future converted lines with `inventoryDisposition: STOCK` and the source `inventoryItemId`.
- Produces a manager/admin-only CAS mapping endpoint for legacy `UNRESOLVED` lines.
- Produces a dry-run-first reconciliation script for unambiguous existing converted orders.

- [ ] **Step 1: Write a failing conversion-to-receipt lifecycle test**

  Create a material request for one inventory item, convert it, send it, and receive it. Assert:

  ```ts
  expect(converted.items[0]).toMatchObject({
    inventoryDisposition: 'STOCK',
    inventoryItemId: inventoryItem.id,
  });
  expect(receipt.status).toBe('RECEIVED');
  expect(stockAfter.minus(stockBefore).toString()).toBe('1');
  ```

- [ ] **Step 2: Preserve source inventory mapping during conversion**

  Change the converted line builder to:

  ```ts
  return {
    companyId: actor.companyId,
    facilityId: current.facilityId,
    description: `${item.itemNameSnapshot}${
      item.partNumberSnapshot ? ` (${item.partNumberSnapshot})` : ''
    }`,
    quantity: legacyIntegerOrNull(quantityDecimal),
    unitPrice: 0,
    totalPrice: 0,
    receivedQty: 0,
    quantityDecimal,
    unitPriceDecimal: new Prisma.Decimal('0'),
    totalPriceDecimal: new Prisma.Decimal('0'),
    receivedQuantityDecimal: new Prisma.Decimal('0'),
    inventoryItemId: item.inventoryItemId,
    inventoryDisposition: 'STOCK',
  };
  ```

  Verify the inventory row still belongs to the same company/facility inside the conversion transaction.

- [ ] **Step 3: Add an audited mapping endpoint for legacy unresolved lines**

  Add:

  ```text
  POST /api/v1/purchase-orders/:purchaseOrderId/items/:itemId/inventory-mapping
  ```

  Body:

  ```json
  {
    "inventoryItemId": "uuid",
    "expectedItemVersion": 1,
    "idempotencyKey": "printable-key"
  }
  ```

  Require `MANAGER+`, purchase-order facility access, a same-facility active inventory item, and line status `UNRESOLVED`. Update with:

  ```ts
  await tx.purchaseOrderItem.updateMany({
    where: {
      id: itemId,
      purchaseOrderId,
      companyId: actor.companyId,
      facilityId: order.facilityId,
      inventoryDisposition: 'UNRESOLVED',
      version: expectedItemVersion,
    },
    data: {
      inventoryDisposition: 'STOCK',
      inventoryItemId,
      version: { increment: 1 },
    },
  });
  ```

  Write a procurement audit containing old/new disposition and inventory item ID; never log prices or bearer data.

- [ ] **Step 4: Make the receipt UI disposition-aware**

  - `STOCK`: show the audited inventory item, preselect it, and do not allow a different mapping during receipt.
  - `UNRESOLVED`: show a manager-only mapping action; disable receipt with a localized explanation.
  - `NON_STOCK`: hide the inventory selector and receive without a stock movement.

  Remove the current unconditional inventory `<select>` from every line.

- [ ] **Step 5: Add a dry-run reconciliation tool**

  `backend/scripts/reconcile-material-request-po-mappings.ts` must:

  - default to read-only dry-run;
  - select only POs with `materialRequestId != null`, `inventoryDisposition = UNRESOLVED`, and zero received quantity;
  - match only when one unique material-request item has the same canonical quantity and description snapshot;
  - print aggregate counts and opaque IDs, not vendor names, emails, or prices;
  - require `--apply` for writes;
  - update each line with CAS and write a procurement audit;
  - leave ambiguous rows unchanged and return non-zero when any ambiguity remains.

- [ ] **Step 6: Run mapping and receipt tests**

  ```bash
  npm test --prefix backend -- --run \
    src/services/materialRequestPurchaseOrderMapping.test.ts \
    src/services/purchaseReceiptService.test.ts
  npm test --prefix frontend -- --run \
    src/pages/PurchaseOrderDetail.test.tsx
  node scripts/check-i18n-parity.js --strict
  npm run check:i18n-leak
  ```

- [ ] **Step 7: Commit**

  ```bash
  git add backend/src/services/procurementWorkflowService.ts \
    backend/src/services/purchaseOrderService.ts \
    backend/src/services/purchaseOrderService.test.ts \
    backend/src/services/procurementResponsePolicy.ts \
    backend/src/services/procurementResponsePolicy.test.ts \
    backend/src/services/purchaseReceiptService.ts \
    backend/src/routes/purchaseOrders.ts \
    backend/src/routes/procurementCoverageWave.test.ts \
    backend/scripts/reconcile-material-request-po-mappings.ts \
    backend/src/services/materialRequestPurchaseOrderMapping.test.ts \
    backend/src/__tests__/integration/material-request-po-receipt.postgres.test.ts \
    backend/src/services/purchaseReceiptService.test.ts \
    frontend/src/pages/PurchaseOrderDetail.tsx \
    frontend/src/pages/PurchaseOrderDetail.test.tsx \
    frontend/src/services/api/purchaseOrders.ts \
    frontend/src/i18n/locales/{en,tr,de,es,fr,ja,ko,pt,ru,zh,ar}.json
  git commit -m "fix(procurement): preserve and reconcile receipt mappings"
  ```

---

## Release Wave C — P1 Operational Integrity and Replay

### Task 5: Correct inventory filtering and supplier soft-delete

**Files:**
- Modify: `backend/src/routes/inventory.ts:118-120`
- Modify: `backend/src/routes/inventory.test.ts`
- Modify: `backend/src/routes/suppliers.ts:182-200`
- Modify: `backend/src/routes/suppliers.test.ts`

**Interfaces:**
- Produces exact Decimal low-stock/zero-stock predicates.
- Produces atomic supplier soft-delete plus inventory foreign-key nulling.

- [ ] **Step 1: Add filter regression fixtures**

  Cover `10/min 2`, `2/min 10`, and `0/min 1`. Expected:

  ```ts
  expect(lowStockIds).toEqual(new Set(['low-2-min-10', 'zero']));
  expect(shortageIds).toEqual(new Set(['zero']));
  ```

- [ ] **Step 2: Replace JavaScript coercion with Decimal methods**

  ```ts
  if (req.query.lowStock === 'true') {
    result = result.filter((item) =>
      new Prisma.Decimal(item.currentStock)
        .lessThanOrEqualTo(new Prisma.Decimal(item.minimumStock)));
  }
  if (req.query.shortageOnly === 'true') {
    result = result.filter((item) =>
      new Prisma.Decimal(item.currentStock).isZero());
  }
  ```

- [ ] **Step 3: Add supplier soft-delete regression test**

  Assert the supplier receives `deletedAt`, every active linked inventory item receives `supplierId: null`, and `supplierNameSnapshot` is preserved.

- [ ] **Step 4: Make soft-delete atomic**

  ```ts
  await db.$transaction(async (tx) => {
    await tx.inventoryItem.updateMany({
      where: {
        companyId: req.user!.companyId,
        supplierId: existing.id,
        deletedAt: null,
      },
      data: {
        supplierId: null,
        supplierNameSnapshot: existing.name,
      },
    });
    await tx.supplier.update({
      where: { id: existing.id },
      data: { deletedAt: new Date() },
    });
  });
  ```

- [ ] **Step 5: Run tests and commit**

  ```bash
  npm test --prefix backend -- --run \
    src/routes/inventory.test.ts src/routes/suppliers.test.ts
  git add backend/src/routes/inventory.ts backend/src/routes/inventory.test.ts \
    backend/src/routes/suppliers.ts backend/src/routes/suppliers.test.ts
  git commit -m "fix(inventory): correct filters and supplier cleanup"
  ```

### Task 6: Reject inactive facilities and stale part updates

**Files:**
- Modify: `backend/src/routes/systems.ts:96-135`
- Modify: `backend/src/routes/systems.test.ts`
- Modify: `backend/src/routes/parts.ts:419-462`
- Modify: `backend/src/middleware/validators.ts`
- Modify: `backend/src/routes/parts.test.ts`
- Modify: `frontend/src/pages/FacilityDetail.tsx`
- Modify: `frontend/src/pages/FacilityDetail.test.tsx`
- Modify: `frontend/src/services/api/parts.ts`

**Interfaces:**
- Consumes `expectedVersion` for part updates.
- Produces HTTP 409 `OPTIMISTIC_LOCK` for stale part edits.

- [ ] **Step 1: Add failing inactive-facility and concurrency tests**

  - System create against `isActive=false`: expect 404 and zero inserts.
  - Two part updates with `expectedVersion=1`: expect one 200, one 409, persisted version 2.

- [ ] **Step 2: Require an active facility for system create**

  ```ts
  const facility = await db.facility.findFirst({
    where: { id: facilityId, isActive: true, deletedAt: null },
    select: { id: true },
  });
  ```

- [ ] **Step 3: Add part-update version validation and CAS**

  Validate:

  ```ts
  body('expectedVersion').isInt({ min: 1 }).toInt()
  ```

  Update:

  ```ts
  const updated = await db.part.updateMany({
    where: {
      id: req.params.id,
      companyId: req.user!.companyId,
      version: expectedVersion,
      deletedAt: null,
    },
    data: {
      ...changes,
      version: { increment: 1 },
    },
  });
  if (updated.count !== 1) {
    res.status(409).json(buildErrorResponse(
      'OPTIMISTIC_LOCK',
      'Part changed; refresh and retry',
    ));
    return;
  }
  ```

- [ ] **Step 4: Send and refresh part versions in Facility Detail**

  Add `expectedVersion: selectedPart.version` to the API payload. On 409, keep the dialog open, refetch facility detail, and show a localized stale-edit message. Disable system/part submit buttons while the mutation is pending.

- [ ] **Step 5: Run tests and commit**

  ```bash
  npm test --prefix backend -- --run \
    src/routes/systems.test.ts src/routes/parts.test.ts \
    src/middleware/validators.test.ts
  npm test --prefix frontend -- --run src/pages/FacilityDetail.test.tsx
  git add backend/src/routes/systems.ts backend/src/routes/systems.test.ts \
    backend/src/routes/parts.ts backend/src/routes/parts.test.ts \
    backend/src/middleware/validators.ts \
    frontend/src/pages/FacilityDetail.tsx \
    frontend/src/pages/FacilityDetail.test.tsx \
    frontend/src/services/api/parts.ts
  git commit -m "fix(assets): enforce active facility and part CAS"
  ```

### Task 7: Repair procurement replay semantics and role drift

**Files:**
- Modify: `backend/src/services/procurementWorkflowService.ts:700-730`
- Modify: `backend/src/services/purchaseReceiptService.ts:54-83`
- Modify: `backend/src/services/procurementWorkflowService.test.ts`
- Modify: `backend/src/services/purchaseReceiptService.test.ts`
- Modify: `backend/src/routes/materialRequests.ts`
- Modify: `backend/src/routes/procurementCoverageWave.test.ts`

**Interfaces:**
- Produces HTTP 200 with `replayed: true` for identical completed commands.
- Preserves 409 for a different key after a terminal state and for same-key/different-payload reuse.
- Enforces `TECHNICIAN+` material-request create/submit to match the frontend capability contract.

- [ ] **Step 1: Add same-key cancel and full-receipt replay tests**

  Assert:

  ```ts
  expect(first.replayed).toBe(false);
  expect(second.replayed).toBe(true);
  expect(second.commandId).toBe(first.commandId);
  expect(await receiptCount()).toBe(1);
  expect(await stockMovementCount()).toBe(1);
  ```

- [ ] **Step 2: Move terminal-state checks behind command replay**

  In cancel, remove the pre-command rejection of `CANCELLED`. Let `executeProcurementCommand()` resolve an existing matching completed command first. Keep the valid-state predicate inside the transaction handler so a new key against a terminal aggregate still fails.

  In receipt, remove the pre-command `SENT/PARTIALLY_RECEIVED` check at lines 67-68. Retain the transaction-bound check at lines 82-83.

- [ ] **Step 3: Enforce material-request create/submit role policy**

  Replace the viewer-only service guard with:

  ```ts
  if (!['TECHNICIAN', 'MANAGER', 'ADMIN', 'SUPER_ADMIN'].includes(actor.role)) {
    throw new ForbiddenError(
      'Technician or higher permission is required',
      'PROCUREMENT_REQUEST_FORBIDDEN',
    );
  }
  ```

  Add route/service tests proving `REQUESTER` and `VIEWER` cannot create or submit, while owner `TECHNICIAN` can.

- [ ] **Step 4: Run tests and commit**

  ```bash
  npm test --prefix backend -- --run \
    src/services/procurementWorkflowService.test.ts \
    src/services/purchaseReceiptService.test.ts \
    src/routes/procurementCoverageWave.test.ts
  git add backend/src/services/procurementWorkflowService.ts \
    backend/src/services/purchaseReceiptService.ts \
    backend/src/services/procurementWorkflowService.test.ts \
    backend/src/services/purchaseReceiptService.test.ts \
    backend/src/routes/materialRequests.ts \
    backend/src/routes/procurementCoverageWave.test.ts
  git commit -m "fix(procurement): restore replay and request role contracts"
  ```

---

## Release Wave D — Cache, Detail Reconciliation, and UX Reliability

### Task 8: Fix query-key roots and stock-changing invalidation

**Files:**
- Modify: `frontend/src/services/queryKeys.ts:190-203`
- Modify: `frontend/src/pages/PurchaseOrderDetail.tsx`
- Modify: `frontend/src/pages/MaterialRequestDetail.tsx`
- Modify: `frontend/src/components/workorders/WorkOrderMaterials.tsx`
- Modify: `frontend/src/pages/WorkOrderDetail.tsx`
- Modify: `frontend/src/pages/FacilityDetail.tsx`
- Create: `frontend/src/services/queryKeys.test.ts`
- Modify: `frontend/src/pages/PurchaseOrderDetail.test.tsx`
- Modify: `frontend/src/pages/MaterialRequestDetail.test.tsx`
- Modify: `frontend/src/components/workorders/WorkOrderMaterials.test.tsx`
- Modify: `frontend/src/pages/WorkOrderDetail.test.tsx`
- Modify: `frontend/src/pages/FacilityDetail.test.tsx`

**Interfaces:**
- Produces stable root keys that prefix-match every parameterized query.
- Mutation completion promises resolve only after authoritative detail/list data is reconciled.

- [ ] **Step 1: Add a QueryClient regression harness**

  Cache parameterized PO, MR, inbox, inventory, work-order, systems, and parts queries. Invalidate each root and assert:

  ```ts
  expect(queryClient.getQueryState(parameterizedKey)?.isInvalidated).toBe(true);
  ```

- [ ] **Step 2: Change optional-parameter factories to true roots**

  ```ts
  purchaseOrders: {
    all: ['purchase-orders'] as const,
    list: (params: Record<string, unknown>) =>
      ['purchase-orders', 'list', params] as const,
    detail: (id: string) => ['purchase-orders', 'detail', id] as const,
  },
  materialRequests: {
    all: ['material-requests'] as const,
    list: (params: Record<string, unknown>) =>
      ['material-requests', 'list', params] as const,
    detail: (id: string) => ['material-requests', 'detail', id] as const,
  },
  ```

  Apply the same root/list separation to procurement inbox/count. Update every call site; do not retain `['root', undefined]`.

- [ ] **Step 3: Reconcile mutation responses before enabling a second action**

  On PO submit/approve/reject/order/receive/cancel and MR transitions:

  ```ts
  queryClient.setQueryData(queryKeys.purchaseOrders.detail(result.id), {
    success: true,
    data: result,
  });
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.purchaseOrders.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.procurementInbox.all }),
  ]);
  ```

  Keep the mutation pending until invalidation promises resolve.

- [ ] **Step 4: Invalidate inventory after stock-changing workflows**

  PO receipt and work-order consume/return must invalidate `queryKeys.inventory.all`, not one exact filter object.

- [ ] **Step 5: Invalidate system/part roots after Facility Detail writes**

  System/part create, update, and delete must invalidate facility detail plus the canonical systems/parts roots used by Maintenance and Work Order creation.

- [ ] **Step 6: Run cache tests and commit**

  ```bash
  npm test --prefix frontend -- --run \
    src/services/queryKeys.test.ts \
    src/pages/PurchaseOrderDetail.test.tsx \
    src/pages/MaterialRequestDetail.test.tsx \
    src/components/workorders/WorkOrderMaterials.test.tsx \
    src/pages/WorkOrderDetail.test.tsx \
    src/pages/FacilityDetail.test.tsx
  git add frontend/src/services/queryKeys.ts \
    frontend/src/services/queryKeys.test.ts \
    frontend/src/pages/PurchaseOrderDetail.tsx \
    frontend/src/pages/PurchaseOrderDetail.test.tsx \
    frontend/src/pages/MaterialRequestDetail.tsx \
    frontend/src/pages/MaterialRequestDetail.test.tsx \
    frontend/src/components/workorders/WorkOrderMaterials.tsx \
    frontend/src/components/workorders/WorkOrderMaterials.test.tsx \
    frontend/src/pages/WorkOrderDetail.tsx \
    frontend/src/pages/WorkOrderDetail.test.tsx \
    frontend/src/pages/FacilityDetail.tsx \
    frontend/src/pages/FacilityDetail.test.tsx
  git commit -m "fix(frontend): reconcile workflow and inventory caches"
  ```

### Task 9: Preserve purchase-order rejection data and complete planned lifecycle gaps

**Files:**
- Modify: `backend/prisma/schema.prisma`
- Create: `backend/prisma/migrations/20260728180000_purchase_order_rejection_reason/migration.sql`
- Modify: `backend/src/services/procurementWorkflowService.ts`
- Modify: `backend/src/routes/purchaseOrders.ts`
- Modify: `frontend/src/pages/PurchaseOrderDetail.tsx`
- Modify: procurement backend/frontend tests

**Interfaces:**
- Produces `PurchaseOrder.rejectionReason: String?`.
- Preserves `notes` during rejection.
- Produces explicit reopen/cancel transitions already defined by the approved procurement plan.

- [ ] **Step 1: Add `rejectionReason` without modifying the V7.6 baseline**

  Schema:

  ```prisma
  rejectionReason String?
  ```

  New migration:

  ```sql
  ALTER TABLE "purchase_orders"
    ADD COLUMN IF NOT EXISTS "rejectionReason" TEXT;
  ```

- [ ] **Step 2: Store rejection reason semantically**

  ```ts
  data: {
    status: PurchaseOrderStatus.REJECTED,
    rejectionReason,
    version: { increment: 1 },
  }
  ```

  Never overwrite `notes`.

- [ ] **Step 3: Implement explicit reopen/cancel transitions**

  - MR: `REJECTED → DRAFT`, owner or manager/admin, CAS, clears rejection metadata.
  - MR: `DRAFT/PENDING_APPROVAL → CANCELLED`, owner or manager/admin, CAS.
  - PO: `REJECTED → DRAFT`, manager/admin, CAS, preserves audit.
  - PO: `SENT → CANCELLED` only when zero receipt lines and every item received quantity is zero.

  Every transition must use the durable command layer, write audit/outbox in the same transaction, and have same-key replay tests.

- [ ] **Step 4: Run migration and lifecycle tests**

  ```bash
  npm run db:generate --prefix backend
  npm test --prefix backend -- --run \
    src/services/procurementWorkflowService.test.ts \
    src/routes/procurementCoverageWave.test.ts
  npm test --prefix frontend -- --run \
    src/pages/PurchaseOrderDetail.test.tsx \
    src/pages/MaterialRequestDetail.test.tsx
  ```

- [ ] **Step 5: Commit**

  ```bash
  git add backend/prisma/schema.prisma \
    backend/prisma/migrations/20260728180000_purchase_order_rejection_reason/migration.sql \
    backend/src/services/procurementWorkflowService.ts \
    backend/src/routes/purchaseOrders.ts \
    frontend/src/pages/PurchaseOrderDetail.tsx \
    backend/src/services/procurementWorkflowService.test.ts \
    backend/src/routes/procurementCoverageWave.test.ts \
    frontend/src/pages/PurchaseOrderDetail.test.tsx \
    frontend/src/pages/MaterialRequestDetail.test.tsx
  git commit -m "fix(procurement): preserve rejection and lifecycle state"
  ```

---

## Task 10: Full release gate and staged production verification

**Files:**
- Modify only when a test exposes a defect in the files already owned by Tasks 1-9.
- Do not stage generated logs, screenshots, test credentials, or the twelve pre-existing untracked files.

**Interfaces:**
- Consumes all release-wave commits.
- Produces exact-SHA production evidence and a rollback-ready release record.

- [ ] **Step 1: Run complete local quality gates**

  ```bash
  npm run build --prefix backend
  npm run build --prefix frontend
  npm test --prefix backend
  npm test --prefix frontend
  npm run lint --prefix backend
  npm run lint --prefix frontend
  npm run check:i18n-leak
  node scripts/check-i18n-parity.js --strict
  npm run check:raw-sql
  npm run check:upsert
  npm run test:e2e
  ```

  Expected: every command exits 0. Inspect full logs for `FAIL`, `ERROR`, `Unhandled`, `Parse Error`, and skipped integration gates.

- [ ] **Step 2: Run real PostgreSQL hostile gates**

  ```bash
  NERYTH_WO_COMPLETION_TEST_DATABASE_URL="$PM_TEST_DATABASE_URL" \
    npm test --prefix backend -- --run \
    src/__tests__/integration/work-order-completion.postgres.test.ts
  NERYTH_SECURITY_OUTBOX_TEST_DATABASE_URL="$PM_TEST_DATABASE_URL" \
    npm test --prefix backend -- --run \
    src/services/securityEventOutboxService.integration.test.ts
  ```

  Expected: one work-order completion winner, one loser, one maintenance record; signed reset token succeeds once and cannot cross tenant.

- [ ] **Step 3: Perform a self-review before push**

  Verify:

  ```bash
  git diff --check
  git status --short
  git diff --stat e0b5a72247795051d88519e922f9c7aaf93dff5b...HEAD
  ```

  Confirm no global Prisma client is used for tenant data, no facility selector is trusted without access validation, no reset token is logged, and no user-owned untracked file is staged.

- [ ] **Step 4: Push the exact branch**

  ```bash
  git push -u origin codex/live-critical-fixes-2026-07-28
  ```

- [ ] **Step 5: Deploy each approved release wave by immutable SHA**

  After each wave's gates pass:

  ```bash
  release_sha="$(git rev-parse HEAD)"
  ssh neryth "cd /home/kaan/neryth && ./scripts/deploy.sh \
    --branch codex/live-critical-fixes-2026-07-28 \
    --expected-sha ${release_sha}"
  ```

  Deploy Wave A independently before Waves B-D. Do not bundle a failed later wave into the authentication hotfix.

- [ ] **Step 6: Verify live password-reset behavior with a fresh test account**

  - Admin initiates reset from Access Management.
  - Link opens once.
  - Six-character mixed password is blocked before HTTP.
  - `ValidPass1` succeeds.
  - New password logs in.
  - Old password fails.
  - Token replay shows localized terminal invalid/expired state.
  - DB shows cleared reset digest/expiry and revoked prior refresh/device sessions.

- [ ] **Step 7: Verify live P0/P1 workflows**

  - Concurrent work-order completion: one 200, one 409, one maintenance record.
  - Converted MR purchase order: mapped line receives successfully and stock increases once.
  - Viewer/Technician raw PO JSON contains no commercial fields.
  - Non-owner low-role MR detail returns metadata-safe 404.
  - Low-stock/shortage filters match the Decimal fixtures.
  - Supplier soft-delete clears active inventory links.
  - Inactive facility rejects system create.
  - Concurrent part update yields one 200 and one 409.
  - Cancel/full-receipt same-key retry returns `replayed:true` with no duplicate writes.

- [ ] **Step 8: Run final production health and log review**

  ```bash
  ssh neryth 'cd /home/kaan/neryth && ./scripts/monitor.sh'
  ssh neryth 'cd /home/kaan/neryth && docker compose -f docker-compose.prod.yml logs \
    --since=30m --no-color backend worker | \
    grep -Ein "level\":\"error|Unhandled|TypeError|ReferenceError|statusCode\":5" || true'
  ```

  Expected: monitor exits 0, external API health is HTTP 200, and no unexpected 5xx/unhandled errors exist.

## Release Order and Stop Conditions

1. **Wave A — Password reset:** deploy first because it blocks invited members from accessing the product and is isolated from operational workflows.
2. **Wave B — P0 integrity/security:** work-order CAS, procurement response policy, MR ownership, and receipt mapping. Stop if any concurrency, tenant, facility, or confidentiality gate is red.
3. **Wave C — P1 integrity:** Decimal filters, supplier cleanup, inactive facilities, part CAS, replay semantics, and requester role alignment.
4. **Wave D — UX/reliability:** cache roots, detail reconciliation, rejection preservation, and planned lifecycle completion.

Never continue to a later wave to “compensate” for a red earlier wave. Roll back the failed wave to its previous exact SHA, preserve evidence, and fix it on the branch before another production attempt.

## Self-Review Record

- Spec coverage: every live-confirmed defect from the 2026-07-28 audit maps to Tasks 1-8; rejection/lifecycle code risks map to Task 9; release/live evidence maps to Task 10.
- Placeholder scan: no deferred implementation marker or undefined error-handling step remains.
- Type consistency: password-policy, API-error, response-serializer, expected-version, inventory-mapping, and query-key interfaces have one canonical name throughout the plan.
- Scope boundary: no god-dashboard, infrastructure, baseline migration, tenant resolver, or test-infrastructure edit is required.
