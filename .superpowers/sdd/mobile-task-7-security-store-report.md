# Mobile V1 Task 7 — Security, Privacy, Store, Load, and Production-Plan Report

Date: 2026-08-09

Task scope: non-runtime documentation and tooling only

Unified Task 7 evidence cut: `545abd78406e775d5c3668ae58be87234fe5c04a`

Boundary: that immutable snapshot includes committed Task 6 runtime source plus the Task 7 CI/security/store/load tooling implementation. It excludes this later documentation-only reconciliation commit, every later Task 6 remediation, and all signed/device/store/production evidence. The final release/attestation SHA must be regenerated after Task 6 remediation, E2E and whole-branch quality gates.

Overall state: **TASK 7 OWNED SCOPE IMPLEMENTED; FINAL BRANCH/RELEASE GATE BLOCKED**

## What was implemented

### Security and privacy

- Added an evidence-bounded OWASP MASVS 2.1 / MASTG 2.0 control map. It distinguishes source/test evidence from physical-device evidence and makes no compliance claim.
- Added a threat model covering cross-company and cross-facility access, offline lease abuse, lost/stolen devices, SQLCipher key loss, attachment poisoning/privacy, deep links, push, reconnect/DoS, replica inconsistency, privacy drift, and supply-chain compromise.
- Added data-flow, Apple Privacy Manifest/Nutrition Label, and Google Data Safety drafts with explicit retention/deletion/processor decisions still blocking release.
- Added a fail-closed expected iOS privacy manifest and cross-platform diff helper. A follow-up Expo app-config change now produces the reviewed collected-data inventory during clean CNG prebuild.
- Added incident/kill-switch/recovery and lost-device/RPO runbooks. They preserve the distinction between device-saved, syncing, server-accepted, and server-applied work and document that locally pending work can be unrecoverable after device/key loss.

### Store and rollout

- Added closed-schema Apple/Google metadata for English, Turkish, and Arabic plus a human-transcreation strategy for German, Spanish, French, Japanese, Korean, Portuguese, Russian, and Chinese.
- Copy is bounded to public listing + invite-only B2B access. It makes no IAP, advertising, tracking, sensor, or universal-connectivity claim.
- Added screenshot truth requirements that visibly distinguish “Saved on this device” from “Server received”.
- Added synthetic demo-tenant, protected reviewer-credential, TestFlight/internal/closed pilot, first-release, update rollout, pause/halt, recovery, and support gates.
- Recorded that Apple phased release and Google staged rollout apply to updates; they are not controls for pretending the first public release was staged.

### Supply chain and production planning

- Added immutable commit/artifact SHA-256/SBOM/privacy/store-input attestation schema, generator, and verifier. Local inventory is always `UNSIGNED_DRAFT`; verified mode rejects tracked or unignored changes, snapshots artifact/SBOM bytes against TOCTOU, verifies both subjects with exact GitHub policy, binds root/shared/mobile lockfiles and committed inputs, uses portable bundle-relative paths, refuses output overwrite, re-runs privacy parity, and immediately invokes the independent live validator. Caller labels remain `UNVERIFIED_LABELS` and cannot authorize rollout.
- Added dependency audit, lock-bound CycloneDX SBOM, path-and-digest-bound high-signal secret scan, store metadata, artifact, privacy drift, and aggregate static-check helpers. Hostile tests reject missing/unlocked SBOM components, direct-graph/PURL drift, output overwrite, hidden secret values, symlink escape, privacy drift, empty privacy inventories, schema redirection, locale/limit/secret/claim metadata bypasses, and forged attestation states.
- Applied the Codex security hardening portfolio format to the mobile production state boundary, including integrity-bound context, machine-readable analysis, three fair options, before/after diagrams, a conditional recommendation, and an implementation handoff.
- Added the separate production plan for stateless replicas, Socket.IO Redis adapter semantics, per-tenant/global budgets, PgBouncer transaction pooling, HA Redis, bounded workers, private versioned object storage, observability, phased delivery, rollback, and explicit unknowns. No infrastructure file was edited.

### Capacity harness

- Added a runnable k6 profile with:
  - 25,000 constant authenticated session VUs;
  - 5,000 reconnect arrivals/minute via constant-arrival-rate;
  - disjoint runtime-only session/reconnect credential pools, globally unique connection-bound event IDs, exact alias/company binding, and external ephemeral synthetic credentials;
  - at least ten independently balanced synthetic tenants per pool and unique principal/device tuples;
  - hard denial of known production hostnames and exact acknowledgements for remote/distributed execution;
  - scoped `/me` and `/sync/changes` assertions for company/facility identity;
  - WebSocket-only Socket.IO `/mobile` namespace authentication without tokens in URLs;
  - exact Socket.IO subscribe ACK and PII-free event envelopes, reconnect-specific accept/subscribe/event minima, and zero cross-scope, duplicate-event, malformed-backpressure, dropped-iteration, and unexpected-response thresholds;
  - bounded `429 Retry-After` behavior with no same-iteration retry;
  - immutable 15-minute/900-second session hold, read/connect/hold budgets, tenant-tagged metrics and fail-closed summary fairness analysis;
  - clean-commit code/config/tool/target/run identity markers, non-overlapping execution segments, unique raw-summary digests, external composite-key delivery reconciliation, and raw server-side concurrency samples;
  - runner-inclusive contract SHA derived from `git show <sourceCommit>:<contract file>`, checked against the exact bytes k6 opened;
  - fail-closed collector provenance requiring digest-bound deployment and independent external-manual verification receipts. The local validator binds these receipts but cannot replace the human review.

## Files added

- `docs/mobile-v1/**`: 24 security/privacy/store/release/infrastructure documents and machine-readable artifacts.
- `stress-test/mobile-v1/**`: 12 harness, schemas, runner, analyzers, hostile tests, reconciliation, result-policy, and documentation files.
- `scripts/mobile-security/**`: 16 privacy, metadata, attestation, dependency, lock-bound SBOM, secret, hostile, and aggregate validation helpers.
- `.superpowers/sdd/mobile-task-7-security-store-report.md`: this report.

Task 7 edited the root CI workflow, but did not edit `mobile/**`, `backend/**`, `frontend/**`, `shared/**`, package manifests, lockfiles, migrations, Compose, Caddy, Docker, tenant resolver, or god-dashboard files in this closure wave.

## Verification evidence

| Check | Result at Task 7 closure | Meaning |
|---|---|---|
| `node scripts/mobile-security/validate-task7-artifacts.mjs` | **PASS** — 52 artifacts; JSON parsed and no unapproved placeholder/live-secret pattern | Static artifact content gate |
| metadata validator + hostile test | **PASS** | Closed schema, EN/TR/AR, 11-locale strategy, limits, duplicate keywords, schema redirect, secret and unsupported-claim bypasses rejected |
| privacy diff + hostile test | **PASS** — canonical SHA-256 `b9773a0c19e36bfc9de604451678aed2dd095dd0cc6f9f6ee2a64c002c1e99db` | Current generated native manifest matches reviewed inventory; tracking drift and empty inventory fail |
| harness validator + `node --test stress-test/mobile-v1/harness-analysis.test.mjs` | **PASS** — 5/5 | Exact 25k/5k/15-minute contracts, all-backpressure rejection, raw reconciliation, git-show committed bytes and external-manual collector gate |
| `k6 inspect stress-test/mobile-v1/mobile-capacity.js` | **PASS** — k6 v2.1.0 | Parse only; no network traffic or capacity proof |
| `stress-test/mobile-v1/run.sh dry-run` without credentials | **EXPECTED FAIL-CLOSED**, exit 2 | Credentialed dry run remains `NOT RUN`; no credential was invented |
| shell syntax + owned MJS syntax/ESLint | **PASS** | Static executable/tooling checks |
| `scripts/mobile-security/scan-secrets.sh` + hostile test | **PASS** — 2,375 tracked/unignored files; values suppressed | Exact fixture path+digest allowlist, unexpected candidate rejection and no external symlink following |
| focused SBOM + attestation suite before final aggregate rerun | **PASS** — CycloneDX 1.5, 1,043 components | Missing/unlocked components, graph/PURL drift, overwrite, minimal SBOM and forged attestation paths rejected |
| post-commit SBOM rerun | **BLOCKED by local ignored install-tree drift** | `npm sbom` rejected duplicate `shared/node_modules/* 2` entries, including `@esbuild/darwin-arm64 2`; source/lockfiles were not changed and Task 7 did not delete or rewrite shared dependencies. Fresh clean-runner `npm ci` evidence is required. |
| Markdown local links | **PASS** — 14 files | Relative packet links resolve |
| `scripts/mobile-security/check-task7.sh` | **FAIL at dependency audit** | All preceding metadata/privacy/harness/secret checks passed; aggregate stopped on current high advisories |
| root/shared dependency audit | **PASS** — 0 vulnerabilities | These graphs meet the high/critical threshold |
| backend/frontend/mobile dependency audit | **BLOCKED** | Backend: 2 high + 1 moderate; frontend: 2 high + 2 moderate; mobile: 14 high + 8 moderate. No force fix or out-of-scope package edit was made. |

## External and final gates

| State | Gate | Accountable owner | Required evidence to close |
|---|---|---|---|
| `NOT RUN` | Credentialed local dry run | Mobile load-test owner | Approved ephemeral synthetic fixture, owner-only credential file, raw summary and cleanup/revocation receipt |
| `NOT RUN` | 25,000 held sessions + exactly 5,000 reconnects/min for 15 minutes | Release owner + SRE + security | Isolated topology approval, 30,000 disjoint identities, 100,000 probes, multiple generators, resource metrics, raw summaries, collector bundle and stop decisions |
| `BLOCKED` | Collector provenance | Collector owner + independent security reviewer | Digest-bound collector artifact/source/deployment receipt and `VERIFIED_FOR_RECONCILIATION` manual-review receipt covering access scope, clocks and retained logs |
| `NOT RUN` | Physical iOS/Android MASVS/MASTG, privacy, RTL, accessibility, recovery and lost-device matrix | Mobile security + device QA | Signed-candidate device ledger, screenshots/logs, backup/storage/network captures and drill receipts |
| `NOT RUN` | App Store/Play privacy forms, screenshots, review access, pilot and rollout | Store release + product + privacy/legal | Console exports, public deletion URL, approved copy/screenshots, demo-tenant access receipt, review/pilot/staged-rollout evidence |
| `NOT RUN` | Signed IPA/AAB and GitHub artifact/SBOM attestations | Release engineering | Clean immutable SHA, signed subjects, live GitHub verification output, retained SBOM/record and store-upload digest match |
| `NOT RUN` | Signed-archive privacy reconciliation | iOS release + privacy | IPA privacy report, embedded SDK manifests, packet-capture domain inventory and approved App Privacy answers |
| `BLOCKED` | `/ws` production ingress and invalid-token admission | Infrastructure + backend security | Approved Caddy/Cloudflare change, pre-verification global/trusted-proxy-aware budget and hostile handshake/reconnect/revocation tests |
| `NOT RUN` | Redis adapter, replicas, PgBouncer, HA Redis, private storage/scanner, failover/restore | Infrastructure + SRE | Approved implementation, topology receipts, failure drills, restore results and production SLO/RPO/RTO decisions |
| `BLOCKED` | Current high dependency advisories | Backend/frontend/mobile dependency owners | Reviewed non-breaking upgrades or explicit security dispositions; fresh high/critical audits with zero unresolved high/critical findings |
| `BLOCKED` | Final whole-branch quality/fixer-control/tester and exact release SHA | PM + fixer-control + tester | Task 6 remediation merged, dependency gate green, E2E/full branch gates green, zero unresolved Critical/Important, then regenerate SBOM/privacy/attestation at that clean exact SHA |
| `BLOCKED` | Retention, APNs/FCM processor, deletion, global kill switch and legal decisions | Product + privacy/legal + operations | Approved policies/contracts, live deletion resource, operator control evidence and named decision receipts |

## Risks and limits

- This packet is reconciled to `545abd78406e775d5c3668ae58be87234fe5c04a`, not to a future release candidate. Task 6 remediation and dependency fixes must produce a new exact evidence cut.
- k6 per-tenant fairness is measured from tagged summary submetrics; a multi-generator decision must aggregate all segment outputs rather than accepting each segment in isolation.
- Socket.IO Redis Pub/Sub is not durable connection-state recovery. Redis interruption can make packets node-local, so the planned design requires explicit degraded-mode rejection/reconciliation.
- The committed privacy/store inventory is a draft derived from source and policy, not legal advice or store-console truth. The signed binary, SDK manifests, server processing, vendors, and final forms must be reconciled together.
- Secret scanning is intentionally high-signal and does not replace a production secret-scanning service, history scan, credential inventory, or rotation.

## Self-review

- Rechecked scope: only the four owned path groups are included; shared dirty work remains untouched.
- Rechecked claims: local parse/static/helper evidence is labeled separately from device, store, distributed, signing, infrastructure, and production proof.
- Rechecked destructive/credential behavior: no secrets are committed or printed; distributed credentials must remain outside the repo; known production hosts are denied; no deploy/submission/migration occurred.
- Rechecked failure semantics: dependency audits fail on current high advisories; privacy diff fails on empty/divergent manifests; minimal/unlocked SBOMs and arbitrary/digest-only attestation proof fail closed; harness source/parse alone remains explicitly non-capacity evidence.

## Required next steps

1. Close the separately owned Task 6 Important findings and current backend/frontend/mobile high dependency advisories, then run E2E and whole-branch quality/fixer-control/tester gates.
2. Cut a new immutable release SHA only after those gates pass; regenerate SBOM, privacy and live artifact/SBOM attestations from that exact clean commit. Do not promote the `545abd7` Task 7 snapshot as the final release SHA.
3. Export the signed IPA privacy report and reconcile embedded SDK manifests, App Privacy answers, packet-capture domains and this reviewed inventory.
4. Approve the hardening portfolio assumptions and implement the separately owned source/infrastructure changes, including `/ws` ingress and pre-verification admission control.
5. Commission ephemeral synthetic tenants/credentials and a production-like isolated topology; run credentialed dry, distributed, collector-provenance, fairness, failover and recovery gates.
6. Complete physical-device MASVS/MASTG/privacy/accessibility tests and signed artifact/provenance/SBOM verification.
7. Obtain privacy/legal/processor/retention/deletion decisions, human-review all 11 locale listings/screenshots, provision review demo access, then run named store pilots and staged release gates.
