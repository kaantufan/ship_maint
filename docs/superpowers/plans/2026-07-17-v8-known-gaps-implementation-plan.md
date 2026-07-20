# Neryth V8 Known Gaps Implementation Plan

**Goal:** Implement `GAP-V8-001` facility-local Assets scope and the code-controlled portion of `GAP-V8-002` transactional invitation delivery truth without touching production, DNS, provider consoles or mailboxes.

- **Execution branch:** `codex/v8-known-gaps-implementation`
- **Immutable base:** `96562d8227da5f78b94edb8a4a9b5edc5ef86b40`
- **Source plan 1:** `/Users/kaantufan/Desktop/neryth/docs/v8/known-issues/01-facility-local-assets-scope-plan.md`
- **Source plan 2:** `/Users/kaantufan/Desktop/neryth/docs/v8/known-issues/02-email-deliverability-and-status-truth-plan.md`

## Global constraints

- Preserve tenant and facility isolation, deny-by-default RBAC and the standard `{ "error": { "code", "message" } }` contract.
- Use only tenant-scoped Prisma for tenant data. No global Prisma access in facility or email delivery paths.
- The top selector continues to list all accessible top-level `Facility` rows. Do not filter `/api/facilities` to the selected facility.
- Facility-local Assets uses the existing `Facility -> System -> Part` hierarchy. Do not add recursive Facility or a schema migration for `GAP-V8-001`.
- A selected facility is mandatory for facility-local Assets. There is no tenant-wide fallback.
- Query/cache identities include selected facility; stale A responses may not render after an A -> B switch.
- Invitation intent must be durable and atomically associated with account lifecycle mutations.
- Outbox execution, SMTP acceptance, provider delivery and recipient confirmation are different states. Never claim inbox delivery.
- Verification tokens, passwords, message bodies, raw headers/provider payloads and clear recipient emails must not enter logs or admin UI.
- Preserve all 11 locale key sets and Turkish translation quality.
- Do not edit the Prisma baseline migration, tenant resolver, test infrastructure, `god-dashboard/`, Docker/Caddy files or production state.
- No external writes: no DNS/provider/mailbox mutation, seed mail, migration, deploy or production access in this plan.
- Each task follows TDD, focused verification, implementer self-review and independent spec/quality review before the next task.

## Task 1: Harden fleet endpoints to selected-facility scope

**Files:**

- `backend/src/routes/fleet.ts`
- new `backend/src/routes/fleet.test.ts`
- `backend/src/routes/index.ts` for the reviewed production mount guard
- the Fleet block of `backend/src/__tests__/routes/advancedRoutes.test.ts`

**Requirements:**

- Write a failing route-level test first for `X-Facility-ID=A` proving every overview, health, alerts and comparison read is constrained to A.
- Add admin -> technician and technician -> admin cache-order cases; neither actor may receive another facility's result.
- Require resolved `req.facility`; missing context returns standard `FACILITY_CONTEXT_REQUIRED` error.
- Remove `getAccessibleFacilityIds` and all global Prisma use from the route.
- Scope every part, system, certificate, survey, work-order and maintenance-record query to `req.facility.id`.
- Include company, selected facility and endpoint version in cache identity. Authorization remains enforced by `facilityResolver` before cache access.
- Keep response compatibility where practical: health/comparison may return only the selected facility until the frontend task replaces tenant-wide cards.
- Convert touched error responses to the standard error envelope.

**Focused verification:**

```bash
npm --prefix backend test -- src/routes/fleet.test.ts
npm --prefix backend run lint -- --no-warn-ignored src/routes/fleet.ts src/routes/fleet.test.ts
```

## Task 2: Render selected facility's System -> Part hierarchy in Assets

**Files:**

- `frontend/src/pages/FleetDashboard.tsx`
- new `frontend/src/pages/FleetDashboard.test.tsx`
- `frontend/src/services/queryKeys.ts`
- `frontend/src/config/sidebarRegistry.ts`
- `frontend/src/config/capabilityRegistry.ts`
- `frontend/src/App.tsx`
- directly affected navigation/route/sector contract tests
- `frontend/src/services/api/dashboard.ts` only if the local hierarchy still needs fleet summaries
- relevant 11 locale JSON files

**Requirements:**

- Write a failing test with selected A, top-level A+B and children for both; only A systems/parts may render.
- Read `currentFacilityId` explicitly and include it in every query key/request used by this page.
- With no selected facility, show a localized selection-required state and make no facility-local data request.
- Render selected facility's systems and parts using sector terminology; do not render another top-level Facility card or a duplicate facility selector.
- A -> B switch must remove A data immediately and reject late A responses.
- Keep tenant-wide portfolio management distinct. `/api/facilities` and the header selector remain global.
- Make the selected-facility Assets hierarchy available in every sector that has `facilities.read`; it is not the sector-gated FLEET analytics feature.
- Use the existing `/fleet` URL only as a compatibility path: guard it through canonical navigation/facility-read authorization, remove its fleet-sector visibility restriction, and label it with the selected sector's `systems` terminology.
- Move the tenant-wide Facilities entry out of the Assets group into Management without weakening direct-route authorization.
- Do not call fleet analytics endpoints unless the page still renders their summaries; the hierarchy source is the selected `/facilities/:id` detail response.
- Add localized selected-facility empty/loading/error states with complete locale parity.

**Focused verification:**

```bash
npm --prefix frontend test -- src/pages/FleetDashboard.test.tsx src/pages/Facilities.test.tsx
node scripts/check-i18n-parity.js --strict
npm run check:i18n-leak
```

## Task 3: Make email transport results typed and truthful

**Files:**

- `backend/src/config/email.ts`
- extend `backend/src/config/email.test.ts`
- `backend/src/services/emailService.ts`
- `backend/src/workers/emailWorker.ts`
- new `backend/src/workers/emailWorker.test.ts`
- directly affected worker/service/dispatcher/outbox tests and call sites
- non-secret sender-policy entries in `backend/.env.example` and `.env.production.example`

**Requirements:**

- Write failing tests for accepted, partially rejected, retryable, permanent and exhausted transport outcomes.
- Replace boolean-only submission with a typed result or typed error carrying safe normalized acceptance/rejection and retryability data.
- Apply `EMAIL_FROM`, `EMAIL_FROM_NAME`, Reply-To and envelope sender policy through one canonical config.
- Render exactly once and submit exactly once per worker attempt; built-in template rendering may not send mail.
- A false/bounce result may not produce a successful/completed delivery record.
- Permanent failures do not retry, partial acceptance does not duplicate accepted recipients, and bounded retry exhaustion throws a typed terminal failure.
- Worker transport performs one SMTP submission per BullMQ attempt so transport retries and queue retries cannot multiply each other.
- Update all direct `sendMail` consumers so a typed result object is never treated as a boolean.
- Logs contain internal IDs/domain-safe metadata only, never tokens, bodies, passwords, raw provider responses or clear recipient addresses.

**Focused verification:**

```bash
npm --prefix backend test -- src/config/email.test.ts src/workers/emailWorker.test.ts src/services/remainingServices.test.ts
```

## Task 4: Persist invitation intent and delivery lifecycle atomically

**Files:**

- `backend/prisma/schema.prisma`
- one new forward-only migration
- `backend/src/services/notificationOutboxService.ts`
- `backend/src/services/tenantAccessService.ts`
- `backend/src/routes/tenantAccess.ts`
- relevant backend tests, including new `backend/src/services/tenantAccessInvitationDelivery.test.ts`

**Requirements:**

- Write failing tests proving user lifecycle mutation and invitation intent commit together or both roll back.
- Extend the existing outbox for invitation events; do not create a parallel unreliable queue.
- Keep execution state separate from delivery state: `QUEUED`, `SMTP_ACCEPTED`, `PROVIDER_DELIVERED`, `DEFERRED`, `BOUNCED`, `DROPPED`, `COMPLAINED`, `CONFIRMED`, `EXPIRED`.
- Make attempts idempotent by internal delivery/invitation identity without exposing the token.
- A valid token is not invalidated by a failed resend. Define and test reuse/rotation behavior and cooldown.
- Create, approve, resend and relevant legacy personnel invitation paths use the durable contract.
- API responses say queued/current state, never inbox delivered.
- Do not rewrite the baseline migration.

**Focused verification:**

```bash
npm --prefix backend test -- src/services/tenantAccessInvitationDelivery.test.ts src/services/tenantAccessService.test.ts src/routes/tenantAccess.test.ts src/routes/personnel.test.ts src/services/notificationOutboxService.test.ts
npm --prefix backend run db:generate
```

## Task 5: Add secure provider-event ingestion

**Files:**

- new `backend/src/routes/emailDeliveryWebhook.ts`
- new route test
- route registration
- delivery service/schema files only as required by Task 4's frozen interface

**Requirements:**

- Verify provider signature and timestamp freshness before processing.
- Reject replay and deduplicate provider event IDs idempotently.
- Resolve delivery through an internal opaque identifier; provider payload cannot choose tenant scope.
- Normalize delivered/deferred/bounced/dropped/complained transitions and reject invalid regressions.
- Store safe normalized fields only; never persist raw payload/header/token/body.
- No real provider is called in tests.

**Focused verification:**

```bash
npm --prefix backend test -- src/routes/emailDeliveryWebhook.test.ts
npm run check:raw-sql
npm run check:upsert
```

## Task 6: Show invitation truth and recovery in Access Management

**Files:**

- `frontend/src/services/api/tenantAccess.ts`
- `frontend/src/pages/AccessManagement.tsx`
- `frontend/src/pages/AccessManagement.test.tsx`
- all 11 locale JSON files

**Requirements:**

- Write failing tests for create queued, SMTP accepted explanation, defer/bounce/dead-letter recovery, confirmed and resend cooldown states.
- Show invitation state, last attempt, next retry and safe resend action on the user row.
- Create/resend messages say queued/current state, not sent to inbox.
- Include localized Spam/Junk recovery guidance; explicitly state resend is not a delivery guarantee.
- Never expose token, raw header, provider payload or full diagnostic details.
- Preserve exact tenant-ADMIN authorization and existing stale-version handling.

**Focused verification:**

```bash
npm --prefix frontend test -- src/pages/AccessManagement.test.tsx src/services/api/tenantAccess.test.ts
node scripts/check-i18n-parity.js --strict
npm run check:i18n-leak
```

## Task 7: Integrate, review and prove the branch

**Requirements:**

- Run an independent whole-branch spec/security review and fix all Critical/Important findings.
- Run backend/frontend lint, typecheck/build, focused tests, complete Vitest suites, i18n parity/leak, raw-SQL and upsert checks.
- Run targeted Playwright only if the local app/fixture can start without production credentials.
- Verify the original dirty `v8.0` worktree remains unchanged apart from its pre-existing user-owned state.
- Produce an external validation packet listing the redacted Gmail header, sender config, DNS and provider-event evidence still required.
- Stop before DNS/provider/mailbox/seed/production actions and request explicit authorization.

**Acceptance:**

- Facility-local Assets never returns/renders another top-level facility.
- Fleet endpoint cache cannot cross selected facility or authorized actor scope.
- Invitation intent survives process failure and exposes truthful retryable state.
- No code/UI claims inbox delivery.
- All required local quality gates are green; remaining live placement evidence is explicitly separated.
