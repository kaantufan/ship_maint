# Mobile Task 5C Report — Production Runtime Composition

Date: 2026-08-05
Scope: mobile production runtime composition on `codex/mobile-app-v1`
Status: source implementation candidate; physical-device, signed-build, live-provider, and store readiness are not claimed

## Implemented

- Replaced the production My Work placeholder with a real runtime provider and state machine covering cold refresh, full sign-in, authoritative `/me` and bootstrap validation, biometric vault unlock, online/offline hydration, evidence upload, sync scheduling, receipt convergence, authorization blocks, and logout.
- Bound My Work to the exact shared `MobileMyWorkSnapshotPayloadSchema` and Task 6 endpoint. Incremental pages, cursors, tombstones, tenant/principal/facility/authz scope, payload size, and the authoritative 500-checklist-item ceiling fail closed.
- Preserved complete checklist data. The client does not apply the former representative three-item or 46-item assumptions and never silently truncates a 500-item assigned work order.
- Added durable sequential submission staging. Offline submit persists all immutable operation IDs and the full plan before network use, sends start, then checklist stages of at most 50 operations, then measurement/evidence/completion, and creates the next batch only after the prior batch is terminal and its change cursor has converged.
- Added process-death recovery for every submission stage and multipart evidence upload. Upload URLs remain ephemeral; only opaque upload identity, ETags, completion state, retry time, and scope-bound evidence metadata are durable. Pending scanner states persist `retry_at` and automatically resume; rejected or quarantined evidence terminalizes the draft. Work cannot seal until the server reports an available, scanner-clean attachment.
- Added an explicit quarantine provenance column. Evidence-terminal `WORK_TERMINAL` rows can be restored after relaunch, while authorization downgrade/revoke, server tombstone, invalid cache, and bootstrap quarantine rows remain excluded from both list and direct draft restore paths.
- Added an HTTPS-only attachment transport with a narrow upload-header allowlist and strict ETag validation.
- Kept access tokens memory-only. SecureStore uses a fixed active refresh-token alias, a fixed installation alias, and a bounded directory of random opaque vault slots; raw company, principal, facility, workspace, or identifier values are not stored in the session locator. This supports A→B→A principal recovery without turning the locator into an authorization source.
- Added pre-auth device-key enrollment through one-way aliases and exact-key adoption into the server-confirmed principal scope without public-key rotation.
- Added opaque SQLCipher vault opening. Authoritative tenant/principal scope is read and validated inside encrypted `vault_meta`; an active locator does not act as an authorization source.
- Validated an existing encrypted vault's scope before running any migration. A foreign opaque slot therefore fails with `VAULT_SCOPE_MISMATCH` before migration journals or schema writes can touch another principal's vault.
- Preserved active local drafts during fresh My Work reconciliation. Server version/tombstone data can advance, but only a row already in `CACHED` state may replace its cached payload.
- Made authorization downgrade/revoke quarantine durable before surfacing failure. Revoked facilities, stale authz versions, VIEWER writes, disabled mobile access, and disabled offline writes fail closed.
- Made authorization quarantine non-revivable by stale mounted UI state. Draft persistence uses an atomic tombstone/frozen/quarantined CAS, runtime mutation entry points require a current executor role, READY phase, coherent authorization context, valid lease/clock, and enabled write switches, and VIEWER/REQUESTER rerenders expose no mutation controls even if React still holds an older draft.
- Closed vault lifecycle ownership. Unmounting or revoking the secure gate now clears runtime vault, cached work, draft, authorization, and sync references; a stale gate session cannot close a newer active session.
- Added honest localized production states for sign-in, missing executable projection, authorization refresh, empty My Work, and cached offline work. All new strings exist in EN, TR, DE, ES, FR, JA, KO, PT, RU, ZH, and AR with placeholder parity.
- Isolated sample work in an explicitly opted-in development-only lazy preview. A real production iOS Hermes export was scanned and contained neither the preview markers nor fixture UUIDs.

## Hostile and Recovery Coverage

- Cold start with rotated refresh token and access token retained only in memory.
- Transport failure with and without an existing opaque vault slot.
- A→B sign-in deactivation before the first network exchange, including process death during workspace discovery and fail-closed offline cold start.
- Two tenant/principal scopes using separate encrypted vault metadata.
- Foreign company, principal, facility, authz version, cursor, tombstone, and projection input.
- Authorization version downgrade committed to quarantine before the error is raised.
- Authorization-revoked row followed by a stale mounted-draft persist attempt: zero-row CAS, explicit failure, empty list load, and null direct restore.
- 501-item and over-1 MiB cached work quarantined instead of partially rendered.
- Exact 500-item work order split into 12 ordered batches containing 504 stable operations, including kill/relaunch recovery without duplicate IDs.
- Partial upload process death, resumed upload identity validation, scanner polling, and unavailable/unclean attachment refusal.
- Production runtime `retry_at` recovery across vault lock/process relaunch, exact timer boundary behavior, and durable `REJECTED` plus `QUARANTINED` terminal transitions.
- Integrated cold-load distinction between evidence-terminal `WORK_TERMINAL` and authorization-quarantined `AUTHORIZATION_REVOKED` rows, including fail-closed direct restore.
- Secure-route revoke/unmount requiring a new unlock and clearing runtime vault ownership.
- Production empty/unavailable/offline states without fixture substitution.

## Verification

- `npm run typecheck` — PASS.
- `npm run lint` — PASS with zero warnings.
- `npm test` — PASS: 2 unit, 132 kernel, and 31 component tests; 165 total.
- `npm run test:contract` — PASS: 39/39, including a fresh production Android Hermes export and artifact scan.
- `npx expo-doctor` — PASS: 20/20.
- `npx expo config --type public` — PASS.
- `npx expo prebuild --clean --no-install` — PASS.
- Generated iOS/Android inspection — SQLCipher enabled on both platforms; iOS SQLite/evidence backup exclusion present; Android production manifest has backup/transfer disabled and cleartext disabled.
- `scripts/mobile-security/privacy-diff.sh` — PASS; generated native privacy inventory matches reviewed hash `b9773a0c19e36bfc9de604451678aed2dd095dd0cc6f9f6ee2a64c002c1e99db`.
- Production iOS Hermes export — PASS; 1 bundle, 1,431 modules, fixture marker/UUID scan absent. The permanent contract gate independently repeats the proof with an Android Hermes artifact.
- `npm audit --audit-level=high --omit=dev` — PASS for high/critical; 11 moderate Expo toolchain advisories remain and the offered forced fix would downgrade Expo.
- `git diff --check` — PASS.

## Independent Review Closure

- Critical draft-clobber finding — FIXED with state-preserving My Work upsert and regression coverage.
- Explicit 401/403 refresh rejection becoming offline unlock — FIXED; only transport/ambiguous response loss can enter the lease-bound offline path.
- VIEWER/REQUESTER downgrade leaving active work executable — FIXED; work rows and operation envelopes quarantine, and runtime queueing checks the current authoritative role.
- Sign-in crash window between refresh persistence and signing-key adoption — FIXED by validating `/me`/bootstrap and durably adopting the scoped signer before refresh-token publication. The unsealed key object is destroyed while locked.
- A→B→A vault orphaning — FIXED with a bounded PII-free opaque slot directory and hostile recovery test.
- Long-running/terminal evidence scan parking — FIXED with durable retry scheduling plus rejected/quarantined terminal draft states.
- Runtime retry/relaunch/terminal proof gap — FIXED with hostile runtime timer tests that rehydrate the encrypted draft after simulated process loss and prove both terminal outcomes at the exact durable retry boundary.
- Evidence-terminal versus authorization quarantine ambiguity — FIXED with durable quarantine provenance and integrated list/direct-restore tests.
- Stale mounted draft reviving authorization quarantine — FIXED with atomic persistence CAS, runtime role/phase/authz/lease gates, deny-state UI, and end-to-end hostile regression coverage.
- Source-regex-only fixture check — FIXED; the contract now produces and scans a real production Hermes artifact.

## i18n Keys Added

- `runtime.signIn.{title,description,workspace,identifier,password,error,working,action}`
- `runtime.assignedWorkUnavailable.{title,description}`
- `runtime.authorizationBlocked.{title,description}`
- `runtime.offlineCachedWork`

All keys are present in 11 locale files. Turkish copy was reviewed as native product copy; AR remains RTL-safe but is still outside the language picker until the existing RTL release decision changes.

## Risk and Evidence Boundaries

- No physical iOS/Android camera, biometric SecureStore, SQLCipher process-kill, ENOSPC, accessibility, 200% text, RTL, or real offline/reconnect journey was exercised in this task.
- No live attachment provider, malware scanner, production API, APNs/FCM credential, multi-replica revocation path, or 30-day physical-device lease expiry was exercised.
- No signed IPA/AAB, TestFlight, Play internal track, store submission, production deployment, or production data migration was run.
- The 500-item runner preserves and submits every item but is not yet virtualized; paging/virtualization is a UX/performance follow-up, not a data-integrity workaround.
- The 11 moderate audit findings are transitive Expo build-tool findings. They block a claim of zero dependency findings but do not cross the configured high/critical gate.
- Task 5 can advance as a source candidate after independent review, but store/release readiness remains blocked on the device, signed-artifact, live-provider, and pilot evidence above.

## Changed Areas

- Runtime/auth/network: `mobile/src/runtime/**`, `mobile/src/api/client.ts`, `mobile/src/auth/session.ts`, `mobile/src/security/deviceSigning.ts`.
- Vault/offline/sync/evidence: `mobile/src/db/{migrations,vault}.ts`, `mobile/src/features/work-execution/**`, `mobile/src/sync/authorization.ts`, `mobile/src/evidence/upload.ts`.
- Production UI: mobile root/tab/sign-in routes and `MobileSignIn`, `ProductionMyWork`, `SecureUnlockGate`, `WorkExecutionRunner`.
- Development isolation and localization: `DevelopmentMyWorkPreview`, `.env.example`, and all 11 mobile locale files.
- Verification: runtime, assigned-work, vault, sync, evidence, session, work-execution, component, and production-contract tests.

Independent security/quality closure: PASS — 0 Critical, 0 Important.

Ready for: root fixer-control gate.
