# Access, Personnel Capacity, and Subscription Management UX Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace internal access-management language with plain user-facing copy, show server-authoritative personnel capacity, and add a dedicated upgrade/cancellation request page.

**Architecture:** Keep authorization and subscription limits server-authoritative. The access table translates denial codes without exposing backend identifiers, the Personnel page reads the existing admin-only subscription usage contract, and a new admin-only child route presents upgrade/cancellation choices without claiming that checkout or instant cancellation exists.

**Tech Stack:** React 18, TypeScript, React Router, TanStack Query, i18next, Vitest, Testing Library, Tailwind CSS.

## Global Constraints

- Preserve every unrelated tracked and untracked change in this isolated worktree.
- Do not stage, commit, deploy, or mutate production state in this session.
- Keep subscription and company-wide usage restricted to exact tenant administrators.
- Use the canonical subscription API for limits; never infer limits from visible personnel rows.
- Keep paid checkout disabled and make upgrade/cancellation actions explicit support requests.
- Add every user-facing key to all 11 locale bundles and keep strict i18n parity green.
- Maintain keyboard access, visible focus, minimum 44px controls, and reduced-motion-safe behavior.

---

### Task 1: Human-readable access management

**Files:**
- Modify: `frontend/src/pages/AccessManagement.tsx`
- Modify: `frontend/src/pages/AccessManagement.test.tsx`
- Modify: `frontend/src/i18n/locales/{en,tr,de,es,fr,ja,ko,pt,ru,zh,ar}.json`

**Interfaces:**
- Consumes: `TenantAccessUser.denialReasons` from the existing tenant access API.
- Produces: `denialReasonLabel(code, t)` returning only translated product copy.

- [ ] **Step 1: Write the failing test**

```tsx
it('never exposes backend denial codes and hides an empty personnel duty on compact cards', async () => {
  mockTenantAccessAPI.getAll.mockResolvedValue({ data: [{
    ...accessUser,
    accessRole: 'ADMIN',
    operationalRank: null,
    denialReasons: { CHANGE_ROLE: 'LAST_ACTIVE_ADMIN_REQUIRED' },
  }] });
  renderPage('ADMIN');
  expect(await screen.findByText('Another administrator is required before this account can change role.')).toBeVisible();
  expect(document.body).not.toHaveTextContent('LAST_ACTIVE_ADMIN_REQUIRED');
  expect(screen.queryByText('No personnel duty assigned')).not.toBeInTheDocument();
});
```

- [ ] **Step 2: Run the focused test and confirm RED**

Run: `npm test -- --run src/pages/AccessManagement.test.tsx`

Expected: FAIL because the raw backend code is rendered and the empty operational rank row is visible.

- [ ] **Step 3: Implement the copy boundary**

```tsx
function denialReasonLabel(code: string | undefined, t: Translate): string | undefined {
  if (!code) return undefined;
  return code === 'LAST_ACTIVE_ADMIN_REQUIRED'
    ? t('accessManagement.denial.lastActiveAdmin')
    : t('accessManagement.denial.actionUnavailable');
}
```

Use the helper for visible explanations and button titles, relabel access role as account permission, relabel operational rank as personnel duty, and suppress the empty duty line on compact cards.

- [ ] **Step 4: Run the focused test and confirm GREEN**

Run: `npm test -- --run src/pages/AccessManagement.test.tsx`

Expected: all Access Management tests PASS and no raw denial identifier is visible.

### Task 2: Server-authoritative personnel capacity

**Files:**
- Modify: `frontend/src/hooks/useSubscription.ts`
- Modify: `frontend/src/pages/Personnel.tsx`
- Create: `frontend/src/pages/PersonnelSubscriptionCapacity.test.tsx`
- Modify: `frontend/src/i18n/locales/{en,tr,de,es,fr,ja,ko,pt,ru,zh,ar}.json`

**Interfaces:**
- Consumes: `useSubscription({ enabled })`, `usage.usage.activeUsers`, and `usage.limits.maxUsers`.
- Produces: an admin-only capacity region showing used seats, available seats, and an accessible progress bar.

- [ ] **Step 1: Write the failing test**

```tsx
expect(await screen.findByRole('region', { name: 'Personnel capacity' })).toHaveTextContent('1 of 2 used');
expect(screen.getByText('1 place available')).toBeVisible();
expect(screen.getByRole('progressbar', { name: 'Personnel capacity' })).toHaveAttribute('aria-valuenow', '50');
```

- [ ] **Step 2: Run the focused test and confirm RED**

Run: `npm test -- --run src/pages/PersonnelSubscriptionCapacity.test.tsx`

Expected: FAIL because Personnel has no subscription-capacity region.

- [ ] **Step 3: Add the optional query gate and capacity card**

```tsx
export function useSubscription(options: { enabled?: boolean } = {}) {
  const enabled = options.enabled ?? true;
  // pass enabled to both existing queries
}
```

Render capacity only for exact tenant admins. Clamp only the visual bar to 100%; keep the visible used count authoritative even when it exceeds the limit. On API failure, show a retryable unavailable state instead of `0 / 0`.

- [ ] **Step 4: Run focused capacity tests and confirm GREEN**

Run: `npm test -- --run src/pages/PersonnelSubscriptionCapacity.test.tsx src/pages/PersonnelMobile.test.tsx`

Expected: all tests PASS; managers do not trigger admin-only subscription requests.

### Task 3: Dedicated subscription management route

**Files:**
- Create: `frontend/src/pages/SubscriptionManage.tsx`
- Create: `frontend/src/pages/SubscriptionManage.test.tsx`
- Modify: `frontend/src/pages/Subscription.tsx`
- Modify: `frontend/src/pages/Subscription.test.tsx`
- Modify: `frontend/src/components/TrialBanner.tsx`
- Modify: `frontend/src/components/TrialBanner.test.tsx`
- Modify: `frontend/src/App.tsx`
- Modify: `frontend/src/config/routeLabelRegistry.ts`
- Modify: `frontend/src/config/routeLabelRegistry.test.tsx`
- Modify: `frontend/src/i18n/locales/{en,tr,de,es,fr,ja,ko,pt,ru,zh,ar}.json`

**Interfaces:**
- Consumes: canonical `COMMERCIAL_OFFERS`, `useSubscription()`, and `createSupportMailto()`.
- Produces: protected route `/settings/subscription/manage` and an explicit request-based upgrade/cancellation flow.

- [ ] **Step 1: Write failing route and page tests**

```tsx
expect(screen.getByRole('heading', { name: 'Manage subscription' })).toBeVisible();
expect(screen.getByRole('heading', { name: 'Upgrade plan' })).toBeVisible();
expect(screen.getByRole('heading', { name: 'Cancel subscription' })).toBeVisible();
expect(screen.getByRole('link', { name: 'Request cancellation' }))
  .toHaveAttribute('href', expect.stringMatching(/^mailto:support\.neryth@gmail\.com/));
expect(document.body).not.toHaveTextContent(/payment successful|canceled immediately/i);
```

- [ ] **Step 2: Run focused tests and confirm RED**

Run: `npm test -- --run src/pages/SubscriptionManage.test.tsx src/pages/Subscription.test.tsx src/components/TrialBanner.test.tsx src/config/routeLabelRegistry.test.tsx`

Expected: FAIL because the management page and route do not exist.

- [ ] **Step 3: Implement the protected management page**

```tsx
<Route
  path="settings/subscription/manage"
  element={<SubscriptionRoute><AnimatedPage><SubscriptionManage /></AnimatedPage></SubscriptionRoute>}
/>
```

Show the current plan with a human name, compare only canonical paid offers, explain that requests are reviewed before any billing/access change, and provide separate support-mail actions for upgrade and cancellation. Link the existing summary page and trial banner to the dedicated route.

- [ ] **Step 4: Run focused tests and confirm GREEN**

Run: `npm test -- --run src/pages/SubscriptionManage.test.tsx src/pages/Subscription.test.tsx src/components/TrialBanner.test.tsx src/config/routeLabelRegistry.test.tsx`

Expected: all tests PASS and the route remains ADMIN-only.

### Task 4: Release-quality verification

**Files:**
- Verify all files changed in Tasks 1-3.

**Interfaces:**
- Consumes: the final source tree.
- Produces: reproducible local evidence; no deployment.

- [ ] **Step 1: Run frontend unit and contract gates**

Run: `npm test -- --run`

Expected: all frontend tests PASS, with only explicitly documented existing skips.

- [ ] **Step 2: Run build, lint, and i18n gates**

Run: `npm run build`

Run: `npm run lint`

Run from repo root: `node scripts/check-i18n-parity.js --strict`

Run from repo root: `npm run check:i18n-leak`

Expected: every command exits 0.

- [ ] **Step 3: Review the final diff**

Run: `git diff --check`

Expected: no whitespace errors, no backend identifier exposed in UI copy, no checkout claim, and no changes outside the declared files.
