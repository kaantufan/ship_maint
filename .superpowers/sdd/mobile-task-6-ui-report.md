# Neryth Mobile V1 — Task 6 field delivery report

Date: 2026-08-05

Branch: `codex/mobile-app-v1`

Base: `origin/server_switch@6e1b3c7c734cb05f498f5a1dcf87a24813c8d9b3`

## Result

The bounded Task 6 mobile client slice is implemented and locally green. It adds role- and
facility-scoped field boards, production push/realtime delivery clients, contextual QR,
offline-capable technician operations, recovery guidance, and complete 11-locale UI parity.

This report does **not** classify the whole Task 6 plan, store commissioning, or production
infrastructure as complete. The explicitly listed product and external-evidence gaps remain
open.

Independent final security review verdict for `mobile/**` and `shared/types/mobile/**`:
**APPROVE**, with zero Critical, Important, or Minor findings. This is a bounded source verdict,
not physical-device or release-readiness evidence.

## Implemented scope

- Added runtime-validated shared response contracts for requests, work, assets, inventory,
  inbox, and direct push registration.
- Added query keys that bind every field cache to company, principal, facility, and
  `authzVersion`; identity/authorization transitions purge the entire field cache.
- Added role-gated My Work, Work, Assets, Inbox, and More surfaces with capability-manifest
  checks and fail-closed unknown-state handling.
- Added online request creation and offline technician timer, comment, inventory-consumption,
  completion, defer, and correction primitives through the durable operation journal.
- Added contextual QR scanning without a sixth navigation tab.
- Added direct native APNs/FCM token registration, rotation, ownership checks, revocation,
  minimal notification handling, authorized deep links, Socket.IO authentication refresh,
  bounded acknowledgement retry, and forbidden-subscription cleanup.
- Added a truthful Sync Center, device-RPO/lost-device guidance, low-storage handling,
  privacy/deletion controls, facility and language switching, and localized recovery actions.
- Added full field terminology and state labels for all 11 locales, including Arabic RTL.

## Security hardening closed during review

- The authenticated tab shell is completely enclosed by the SQLCipher unlock gate.
- Background/inactive transitions close the active vault, hide all tabs, and require a fresh
  unlock after foregrounding.
- A monotonic unlock generation invalidates biometric/vault opens that were in flight across
  a background cycle.
- A pending vault-close barrier prevents a foreground unlock from racing SQLCipher shutdown;
  close failure remains fail-closed.
- Account deletion requires online `READY` state, an open matching vault, and a fresh
  SecureStore biometric read before the API request.
- `/mobile/me` rejects duplicated, missing, or foreign facilities relative to the principal's
  authoritative assignments.
- Push and realtime clients stop on kill switches, scope changes, revocation, and logout; raw
  transport errors and notification data are not exposed to users.
- Completion versions, idempotency keys, decimal normalization, attachment cleanup, and
  device-revocation quarantine paths have hostile regression coverage.

## Files and ownership

- `shared/types/mobile/index.ts`, `field-contracts.test.ts` — shared field contracts.
- `mobile/src/api/client.ts` — typed field, push, and privacy API client methods.
- `mobile/src/field/`, `mobile/src/runtime/fieldOperations.ts` — scoped query and operation
  orchestration.
- `mobile/src/delivery/`, `mobile/src/store/deliveryStore.ts` — direct push, realtime,
  deep-link, and delivery state.
- `mobile/src/components/{AssetsBoard,InboxBoard,MorePanel,RequestComposer,WorkBoard}.tsx` and
  supporting field components — field UX.
- `mobile/src/components/SecureUnlockGate.tsx` — whole-tab vault and AppState security gate.
- `mobile/src/i18n/fieldLabels.ts`, `mobile/src/i18n/locales/*.json` — 11-locale field copy.
- `mobile/tests/{kernel,components,contracts}/` — role, sector, hostile delivery, cache,
  background-lock, and UI contracts.
- `mobile/app.json`, `mobile/package*.json`, `mobile/.env.example` — minimal native delivery
  configuration and dependencies.

## Verification evidence

- `npm --prefix mobile run typecheck` — PASS.
- Node `22.13.0` mobile typecheck — PASS.
- `npm --prefix mobile run lint` — PASS, zero warnings.
- `npm --prefix mobile test` — 238/238 PASS: unit 2/2, kernel 186/186, component
  50/50, including the final AppState race and close-barrier tests.
- `npm --prefix mobile run test:contract` — 41/41 PASS.
- `npm --prefix shared test -- --run types/mobile` — 23/23 PASS.
- Focused backend mobile field/push/realtime/route tests — 52/52 PASS.
- `npx expo-doctor` from `mobile/` — 20/20 PASS.
- Isolated all-platform prebuild — only the `neryth` scheme, no `exp+` scheme, SQLCipher on,
  Android API 36, iOS 16.4, cleartext off, and `RECEIVE_BOOT_COMPLETED` removed.
- `npm --prefix mobile audit --audit-level=high` — PASS at the high threshold; 11 moderate
  transitive Expo/Xcode-config `uuid` findings remain. The proposed forced remediation is a
  breaking Expo dependency change and was intentionally not applied.
- `git diff --check -- mobile shared/types/mobile` — PASS.

## Open gaps and boundaries

1. REQUESTER offline request creation remains unsupported; the current UI truthfully requires
   online service.
2. Request-photo attachment has no approved purpose/binding contract yet.
3. Inventory choices are not bootstrapped into a dedicated offline inventory cache; already
   selected draft values persist, but fresh offline lookup is unavailable.
4. Production `/ws` ingress, Redis adapter/admission controls, horizontal infrastructure, and
   25k/5k distributed capacity proof are outside this unprotected client change set.
5. APNs/FCM credentials, real-device delivery, signed AAB/IPA, object-storage malware flow,
   and store submission remain external release evidence.

The native offline engine remains separate from the web PWA. No production deployment, store
submission, protected infrastructure mutation, or credential write was performed.

## Task 6 final-review remediation — 2026-08-09

The final-review findings in `/tmp/neryth-mobile-task6-final-review.md` were remediated at the
source and local-contract level without changing protected infrastructure, dependency versions,
lockfiles, migrations, test infrastructure, or the original Neryth checkout.

### Closed findings

- Operational projection resolves the authenticated tenant/facility and requires the live
  `work-orders.read` capability before starting any aggregate query. Direct service and HTTP
  denial tests prove the aggregate delegates remain untouched and the canonical error envelope
  is preserved.
- Shared Zod 3 contracts now define strict `RETRY`, `DEFER`, `CORRECT`, and `OMIT` commands.
  They intentionally contain no replacement payload, client role, capability, company,
  principal, or device authority. The backend revalidates tenant client, exact facility,
  principal, active device session, current role/capability, operation ownership, expected
  state/base version, and operation-scoped idempotency inside a serializable transaction.
- `CORRECT` reuses only the stored operation-type payload, rejects unknown/invalid shapes, binds
  it to current authoritative domain state/version, recomputes its hash, requeues it, and reopens
  a completed durable batch. `OMIT` writes explicit terminal operation truth plus a dedicated
  audit event; omitted rows cannot reappear as actionable Inbox entries. Online-only approval
  remains unchanged and recovery adds no last-write-wins path.
- The route is wired through the mobile API, authorization-coherent runtime, Inbox, and Sync
  Center. Visible localized buttons keep one idempotency key across ambiguous retries, are
  online-only, refresh the runtime/query state after success, and never expose raw backend error
  codes.
- Behavioral QueryClient tests use genuinely different Maritime/Aviation sector, capability,
  and terminology manifests. A deliberately late facility-A result cannot populate/render in
  facility B, and field caches are removed on facility, `authzVersion`, principal, and revoked
  access transitions. Tests explicitly resolve pending work, unmount, and clear QueryClient;
  the focused Jest process exits without an orphan.
- Expo CNG locale inputs now carry native camera and Face ID/biometric reason copy for all 11
  locales. The contract runs a real isolated all-platform prebuild, verifies every generated
  iOS `InfoPlist.strings` and Android locale `strings.xml`, checks EN/TR/AR examples, enforces
  strict source parity, and proves English config/plugin fallbacks exactly match the English
  locale. No permission was added.
- Push registration now conditionally writes the still-active device row before token lookup,
  taking the same PostgreSQL row lock as device revocation. If registration wins, revoke waits
  and revokes the committed token; if revoke wins, registration's active-device CAS returns
  zero before token access. Deterministic production-path ordering and revoked-first tests are
  green, and an opt-in real-PostgreSQL interleaving suite is committed.

### Canonical verification (Node 22.13.0)

- `npx --yes -p node@22.13.0 -c 'node -v && npm run typecheck'` from `mobile/` — PASS.
- `npx --yes -p node@22.13.0 -c 'node -v && npm run lint'` from `mobile/` — PASS, zero warnings.
- `npx --yes -p node@22.13.0 -c 'node -v && npm test'` from `mobile/` — PASS: unit 2/2,
  kernel 188/188, component 53/53.
- `npx --yes -p node@22.13.0 -c 'node -v && npm run test:contract'` from `mobile/` — PASS,
  43/43 including the real isolated CNG prebuild.
- `npx --yes -p node@22.13.0 -c 'node -v && npm --prefix shared test -- --run types/mobile'`
  from repository root — PASS, 23/23.
- `npx --yes -p node@22.13.0 -c 'node -v && npm --prefix backend run lint -- --no-fix'`
  from repository root — PASS.
- `npx --yes -p node@22.13.0 -c 'node -v && npm --prefix backend run build'` from repository
  root — PASS.
- `npx --yes -p node@22.13.0 -c 'node -v && ./node_modules/.bin/tsc --noEmit &&
  ./node_modules/.bin/vitest run src/services/mobileFieldOperationsService.test.ts
  src/routes/mobile.contract.test.ts src/services/mobileAuthService.test.ts
  src/__tests__/integration/mobile-push-revocation.postgres.test.ts'` from `backend/` — PASS:
  81/81 active tests; the one real-PostgreSQL test was not executed because its explicit
  integration URL was absent.
- `npm --prefix mobile run test:component -- tests/components/field-query-isolation.test.tsx;
  test -z "$(pgrep -f '/Users/kaantufan/Desktop/neryth-mobile-v1/mobile/node_modules/.bin/jest'
  || true)"` — PASS: 52/52 and no remaining Jest process.
- `git diff --check` — PASS.

### Remaining external boundaries and owner

- **Real PostgreSQL push-race gate — not executed locally.** Blocking input:
  `NERYTH_MOBILE_PUSH_RACE_TEST_DATABASE_URL` pointing to a migrated, disposable loopback
  PostgreSQL database whose name begins `neryth_mobile_push_race`. Owner: backend/release
  integration-environment operator. Follow-up command:
  `NERYTH_MOBILE_PUSH_RACE_TEST_DATABASE_URL='<loopback-disposable-url>' npx --yes -p
  node@22.13.0 -c './node_modules/.bin/vitest run
  src/__tests__/integration/mobile-push-revocation.postgres.test.ts'` from `backend/`.
- APNs/FCM credentials, physical-device permission/push/biometric validation, signed store
  artifacts, production `/ws` ingress, distributed load evidence, deployment, and store
  submission remain externally owned release gates. Local CNG/resource contracts do not claim
  those outcomes.
