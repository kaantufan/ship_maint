# Mobile V1 Task 7 — Security, Privacy, Store, Load, and Production-Plan Report

Date: 2026-08-10

Unified source evidence cut: `9f80a077f00acb2f91f97404af059ee23fb1e8fc`

This cut includes Task 6 remediation, Task 7 tooling, dependency overrides, Metro asset hardening, and the hostile tests described below. It excludes this later documentation reconciliation commit. It is not a signed release candidate and does not include device, store-console, collector, or distributed-load evidence.

Overall state: **TASK 7 LOCAL IMPLEMENTATION COMPLETE; EXTERNAL RELEASE GATES BLOCKED / NOT RUN**

## Closed review findings

- Target admission canonicalizes a terminal DNS root dot, rejects malformed dotted names, normalizes alternate IPv4 text and IPv4-mapped IPv6 fail closed, and denies known production names/addresses after normalization. Remote DNS execution additionally requires a 24-hour, digest-bound, independently reviewed DNS/CNAME resolution receipt. k6 performs no nondeterministic DNS ownership decision.
- Long-lived session and reconnect durations are separate metrics. Collector evidence carries `activeSessionSockets` and `activeReconnectSockets`; reconciliation requires exactly 25,000 session sockets throughout the approved 30–890 second steady interval. Reconnect activity cannot replace a dropped session.
- The SBOM validator derives and compares the full mobile and shared lockfile dependency-edge graph, including link, alias, peer, optional, OS, CPU, and libc semantics. A removed transitive edge fails.
- Backend safe overrides are exact `js-yaml@4.3.1`, `nanoid@3.3.17`, and `dompurify@3.4.13`; frontend safe overrides are exact `js-yaml@4.3.1` and `nanoid@3.3.17`; mobile pins transitive `uuid@11.1.1`. React Router remains on v6 and its two moderate advisories are a separately owned web-major-migration risk.
- `image-size@1.2.1` has no patched release. Exception `NERYTH-MOB-DEP-001` is limited to the two exact advisories and exact Expo/Metro chain, bound to mobile lock digest `86ece856ba164e966d0abc0026229dfed3dbf2b7c51086ebf8c1d2ea7c0d04dc`, owned by Kaan Tufan, and expires 2026-09-08. It permits no other high/critical advisory.
- Metro disables ICNS, HEIF, JXL, and JXL-stream parsing before Expo creates its configuration while preserving every Expo default asset/source extension. The independent repository asset gate still requires an exact manifest, canonical regular non-symlink paths, strict project extensions and magic, SHA-256, size bounds, and hostile parser timeout checks. CI and EAS pre-install run the gate.
- The six Expo Doctor SDK 57 patch mismatches are aligned exactly: `expo@57.0.11`, `expo-build-properties@57.0.9`, `expo-file-system@57.0.2`, `expo-image-manipulator@57.0.8`, `expo-notifications@57.0.9`, and `expo-router@57.0.11`. Clean Node 22.13 npm installation and the pinned Doctor command pass.
- Load contract reconciliation derives committed harness bytes with `git show <sourceCommit>:<contract file>` and compares them with the bytes opened by k6. Collector source/deployment/manual-review provenance is mandatory and digest-bound.

## Verification evidence

| Check | Result | Boundary |
| --- | --- | --- |
| Node `22.13.0` target admission hostile suite | **PASS 4/4** | Dotted production names, IPv4 aliases, IPv6 forms, mapped production IPs, and DNS receipt binding |
| Node `22.13.0` mobile asset hostile/compatibility suite | **PASS 4/4** | Exact inventory, forbidden ICNS/HEIF/JXL magic, parser termination, and exact Expo default extension preservation |
| npm-audit exception hostile suite + live validator | **PASS 2/2 + PASS** | Only 14 paths derived from the two exact `image-size` advisories accepted; exact chain, digest, owner, expiry, and UUID enforced |
| Harness analyzer/reconciliation hostile suite | **PASS 5/5** | Reconnect masking, false duration, summary tampering, committed-byte drift, and collector provenance rejected |
| SBOM generation/validation/hostile suite | **PASS** — CycloneDX 1.5, 1,046 components | Full lock-derived node/edge equality; removed transitive edge rejected |
| Node `22.13.0` `expo-doctor@1.20.1` | **PASS 20/20** | The original mandatory-CI failure no longer reproduces; Metro defaults and SDK 57 patch versions are compatible |
| `k6 inspect stress-test/mobile-v1/mobile-capacity.js` + static harness validator | **PASS** | Parse/static contract only; no load executed |
| Expo public config, Android production export, and clean no-install prebuild | **PASS** | Source/build feasibility only; no signed IPA/AAB or store artifact |
| Privacy diff | **PASS** — `b9773a0c19e36bfc9de604451678aed2dd095dd0cc6f9f6ee2a64c002c1e99db` | Generated native manifest equals reviewed inventory |
| Node `22.13.0` frontend build, lint, full Vitest | **PASS** — 123 files, 2,537 tests | Frontend still has only two moderate React Router advisories |
| Node `22.13.0` mobile typecheck, lint, unit/kernel/component/contracts | **PASS** — 2 unit, 188 kernel, 53 component, 47 contract | Asset verifier executed through lifecycle/CI boundaries |
| Node `22.13.0` backend generate, build, lint | **PASS** | Prisma client was generated after the intentionally script-free install |
| Node `22.13.0` backend full Vitest | **RESIDUAL FAIL** — 215 files/4,275 tests pass; 3 tests fail | Three Task 6 procurement tests `require()` an ESM TypeScript CLI and fail before assertions with `Unexpected token 'export'`. Focused rerun reproduces 3/9. Vitest/Vite/vite-node/esbuild lock versions are unchanged from `38f212a`; Task 7 overrides did not introduce it. Fix is outside Task 7 ownership. |
| Dependency high/critical gate | **PASS with exact mobile exception** | Root/shared/backend: no high/critical; frontend: two moderate only; mobile: no high/critical except `NERYTH-MOB-DEP-001` |
| Shell/Node syntax, secret scan, metadata/privacy/attestation validators, `git diff --check` | **PASS** | Static/local evidence only |

The initial backend build failure after `npm ci --ignore-scripts` was setup-only: `npm run db:generate` restored the generated Prisma client, after which build and lint passed. No source workaround was added.

## External and final gates

| State | Gate | Owner | Evidence required |
| --- | --- | --- | --- |
| `NOT RUN` | Credentialed local dry run | Mobile load-test owner | Approved ephemeral credentials, raw summary, cleanup/revocation receipt |
| `NOT RUN` | Exactly 25,000 held session sockets plus 5,000 reconnect arrivals/minute for 15 minutes | Release owner + SRE + security | Isolated topology approval, disjoint identities, all segment summaries, server/generator metrics, collector bundle |
| `BLOCKED` | DNS and collector provenance | DNS/collector owners + independent security | Exact receipt schemas, source/deployment digests, access/clock/log review, signed manual decisions |
| `NOT RUN` | Physical iOS/Android MASVS/MASTG, privacy, RTL, accessibility, loss/recovery | Mobile security + device QA | Signed-candidate device ledger and retained captures |
| `NOT RUN` | Signed IPA/AAB, GitHub attestations, signed-archive privacy reconciliation | Release engineering + privacy | Exact artifact/SBOM subjects, signing identities, live verification, privacy report |
| `NOT RUN` | App Store/Play forms, screenshots, reviewer access, pilot, rollout | Store release + product + legal | Console exports, approved public privacy/deletion resources, review/pilot evidence |
| `BLOCKED` | `/ws` production ingress and pre-verification invalid-token admission | Infrastructure + backend security | Approved protected-infra change and hostile production-like handshake/storm tests |
| `NOT RUN` | Redis adapter/replicas/PgBouncer/HA Redis/private storage/scanner/failover | Infrastructure + SRE | Approved topology, failure drills, restore/SLO/RPO/RTO evidence |
| `BLOCKED` | Whole-branch final release SHA | PM + quality/test owners | Resolve the three legacy backend test-loader failures, run E2E/full gates, then regenerate signed SBOM/privacy/attestation evidence at one clean immutable release SHA |
| `BLOCKED` | Retention, APNs/FCM processor, deletion, global kill switch and legal decisions | Product + privacy/legal + operations | Approved policies/contracts, live resources, operator evidence |

## Self-review and limits

- No production load, deploy, migration, store submission, signing operation, account mutation, or protected infrastructure edit occurred.
- Production targets remain denied; external DNS and collector decisions fail closed without exact digest-bound receipts.
- `NERYTH-MOB-DEP-001` is temporary, narrow, and expires in 30 days. It must be removed on a patched upstream/fork or renewed only through a new reviewed evidence cut.
- Static k6 inspection and synthetic summary reconciliation are not capacity evidence. The 25k/5k result remains `NOT RUN`.
- Store/privacy text is a source-derived draft, not legal approval or console truth.
- The three legacy backend failures prevent a whole-branch green claim even though Task 7 changed-package and security gates are green.

## Final commands recorded

```text
node --test stress-test/mobile-v1/target-guard.test.mjs                    PASS 4/4
node --test stress-test/mobile-v1/harness-analysis.test.mjs               PASS 5/5
node --test mobile/tests/contracts/asset-hardening.contract.test.cjs      PASS 4/4
node --test scripts/mobile-security/test-npm-audit-exception.mjs          PASS 2/2
node scripts/mobile-security/validate-npm-audit-exception.mjs             PASS
bash scripts/mobile-security/generate-sbom.sh mobile-sbom.cdx.json        PASS, 1,046 components
node scripts/mobile-security/validate-sbom.mjs mobile-sbom.cdx.json       PASS
node scripts/mobile-security/test-sbom.mjs mobile-sbom.cdx.json           PASS
k6 inspect stress-test/mobile-v1/mobile-capacity.js                        PASS, no execution
npx --yes expo-doctor@1.20.1                                              PASS 20/20 on Node 22.13.0
npx expo config --type public                                              PASS
NODE_ENV=production npx expo export --platform android ...                 PASS
npx expo prebuild --clean --no-install                                     PASS
npx node@22.13.0 --call 'npm run build && npm run lint && npm test'        frontend PASS; backend residual above
npx node@22.13.0 --call 'npm run typecheck && npm run lint && npm test'     mobile PASS
git diff --check                                                           PASS
```

Final signed release work must use a later clean whole-branch SHA and regenerate every digest-bound artifact. Do not promote `9f80a07` as signed/device/store/distributed-load proof.
