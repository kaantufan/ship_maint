# Neryth_prod_12Aug — final blocker-closure packet

**Branch:** `codex/Neryth_prod_12Aug`
**Immutable plan base:** `a6e9ad24cc10c7eddc79c5607b00a7fc3ddd5054`
**Exact tested code checkpoint:** `c7eb087ecc0700688625accc49727d5418b709de`
**Evidence generated:** `2026-08-14T12:20:42Z`

**Decision:** `NOT_PROD_READY`
**Approval:** `APPROVAL_FORBIDDEN`
**Production mutation:** none.

The non-mobile code and disposable-runtime gates are closed at the exact tested
checkpoint. This packet does not convert local evidence into a production
approval: real staging identities, credentials, signed evidence, provider
readbacks and production-like capacity evidence remain external inputs.

## Exact non-mobile evidence

- Node `22.13.0` rebuilt shared/backend TypeScript and the frontend Vite/PWA
  bundle from a clean detached worktree; Vite transformed 6,626 modules.
- Backend and frontend typechecks and canonical lint passed. Raw-SQL scope,
  tenant-safe upsert, API contract, i18n leak/parity and the plan-base
  explicit-any checker remain green.
- Full backend coverage passed 5,147 tests with 129 opt-in tests skipped; full
  frontend coverage passed 2,685/2,685 tests with zero skips.
- Immutable coverage governance passed from the plan base to `c7eb087`:
  backend lines 83.93%, functions 90.50%, branches 80.67%, changed lines
  91.37%; frontend lines 63.05%, functions 57.84%, branches 79.24%, changed
  lines 94.42%. The critical worker patch is 19/21 lines (90.48%). Per-file
  thresholds and the anti-gaming scan passed. LCOV SHA-256 values are recorded
  in the machine-readable evidence.
- The exact guarded disposable rehearsal applied all 64 migrations with zero
  pending. Its application role was non-owner, non-superuser and
  non-`BYPASSRLS`.
- Guarded results were focused 5/5, browser 48/48, PostgreSQL isolation/races
  120/120 and AI/RAG 38/38, all with zero skips and empty owned process groups.
- The exact local load regression used 100 identities, 11 facilities, 220 work
  orders and 500 notifications at 100 scheduled requests/second for five
  minutes: 30,000 main iterations, zero dropped, zero failed, zero HTTP 429,
  p95 16.1851 ms. This is explicitly **not** a capacity or SLA claim.
- Final cleanup proved every guarded database counter zero, zero containers,
  volumes, ports, attested PIDs, process groups, secret files and temporary
  files; the recovery record was consumed and the SHA/tree remained exact and
  clean.
- Login error rendering now preserves the normalized backend invalid-credential
  message instead of falling back incorrectly; worker telemetry still exits
  fail-closed when capture delivery cannot flush.

Machine-readable evidence:
`docs/reports/neryth-prod-12aug/final-blocker-closure-evidence.json`.

## Closed implementation blockers

1. **Manifest-bound staging engine:** the local engine, eight adapter contracts,
   hostile credential/selector checks, fixed Node/Bash trust roots, process
   group cleanup and receipt verification are implemented and independently
   reviewed. Node 22 focused tests passed 51/51; operational security tests
   passed 176/176. No real adapter was invoked because its external staging
   inputs are absent.
2. **Exact-SHA observability:** backend, frontend and worker telemetry bind to
   the exact release SHA; prepared image label readback and frontend artifact
   checks are enforced. Worker fatal paths capture, await bounded flush and
   still exit fail-closed. Real Sentry project/event/source-map readback is an
   external gate, not a code claim.
3. **Moved workspace integrity:** the active worktree points to the repository
   under `/Users/kaantufan/Desktop/neryth`; all 34 moved worktrees were checked
   (`ok=34`, `broken=0`). No Desktop folder was created by this closure work.

## Release blockers that remain

1. **External staging inputs are absent.** A dedicated non-production host,
   staging-only Compose/env/state, immutable candidate and previous images,
   isolated PostgreSQL/Redis/object storage, per-gate credentials, signing key
   and root-owned trust material are not installed. Execute mode therefore
   remains fail-closed with exit 78 and no PASS receipt.
2. **Production-like external rehearsal is absent.** Signed backup/isolated
   restore, failed-deploy rollback/forward-fix, queue drain, secret rotation,
   provider outage/recovery, WAF routing and real Sentry readback have not run.
3. **Native distribution remains frozen and external.** No mobile code or
   device/store workflow was changed in this closure. Physical Android/iOS,
   signed AAB/IPA provenance and store review remain blocked external inputs.
4. **Live provider/scanner evidence is absent.** Real mail, AI, object storage,
   malware-state writer, Cloudflare and Sentry receipts are still required.
5. **Capacity is not proven.** The successful 100 VU local run is a regression
   envelope only; production-like CPU, memory, pool, queue, p99 and outage
   thresholds must be measured externally.

## Approval boundary

Do not create an approval artifact or deploy. Approval may begin only after the
external staging and native receipts are complete and the same immutable
candidate is re-gated. Approval must remain repository-external, owner-only,
detached-signed, evidence-byte-bound and time-limited. Any staging mutation,
provider configuration, DNS change, store submission or production deploy
requires a separate explicit authorization.

No deploy, DNS change, provider publish, store submission or real-user data
mutation was performed.
