# MASVS 2.1 / MASTG 2.0 evidence mapping

Status: **assessment plan, not certification**.
Evidence cut: exact committed source and Task 7 tooling at `9f80a077f00acb2f91f97404af059ee23fb1e8fc`. The later documentation reconciliation commit and every signed-artifact/device/store/production result are excluded.

OWASP MASVS 2.1 defines the verification controls; MASTG 2.0 supplies atomic
test techniques. A green source/unit test is not equivalent to running MASTG
against the signed iOS and Android artifacts. The status terms below are
deliberately narrower than `PASS`.

- `SOURCE-EVIDENCED`: source plus an automated local test supports the control.
- `PARTIAL`: some enforcement exists, but a required sub-boundary or signed
  artifact/device test is missing.
- `NOT IMPLEMENTED`: the control is relevant and no adequate mechanism exists.
- `NOT APPLICABLE`: the current app does not expose that feature; adding it
  reopens the control.

## Control ledger

| MASVS control | Status | Concrete source | Existing automated evidence | MASTG / external evidence still required |
| --- | --- | --- | --- | --- |
| `MASVS-STORAGE-1` secure sensitive storage | SOURCE-EVIDENCED | `mobile/src/db/vault.ts`, `security/secureStore.ts`, `evidence/pipeline.ts`, `evidence/vault.ts` | `tests/kernel/vault.test.ts`, `evidence.test.ts`; `tests/contracts/kernel-security.contract.test.cjs`, `evidence-security.contract.test.cjs` | Android `MASTG-TEST-0001`; iOS `MASTG-TEST-0052`; inspect signed-build sandbox while locked/unlocked and after principal switch. |
| `MASVS-STORAGE-2` prevent leakage | SOURCE-EVIDENCED | `plugins/withNerythVaultBackupExclusion.cjs`, `app.json` backup/permission settings, evidence cleanup lifecycle | `vault-backup.contract.test.cjs`; camera cleanup component tests; no-token/log contracts | Android `MASTG-TEST-0003/0005`; iOS `MASTG-TEST-0053/0055`; backup extraction, device logs, keyboard/cache, screenshots and notifications. |
| `MASVS-CRYPTO-1` strong cryptography | SOURCE-EVIDENCED | SQLCipher config; `evidence/native.ts` AES-256-GCM; `security/deviceSigning.ts` Ed25519; SHA-256 canonical hashes | vault/signing/evidence kernel tests and native config contracts | Binary inspection must confirm algorithms/providers/nonces in release builds; platform crypto review and known-answer tests on devices. |
| `MASVS-CRYPTO-2` key management | PARTIAL | Device-only SecureStore classes; scope-derived key names; missing-key fail closed; serialized creation/revoke | session, signing, vault and evidence concurrency/missing-key tests | Prove Keychain/Keystore access control, biometric enrollment behavior, hardware backing where available, rotation/revocation and no backup on physical devices. |
| `MASVS-AUTH-1` remote auth/authz | SOURCE-EVIDENCED | `mobile/src/auth/session.ts`, `api/client.ts`, `sync/authorization.ts`; backend mobile auth/device/authorization/sync services | mobile session/API/sync hostile tests; backend mobile auth, route, replay and tenant/facility suites | Real two-tenant/two-facility API matrix, refresh replay and network-loss tests using signed builds. |
| `MASVS-AUTH-2` local authentication | PARTIAL | `components/SecureUnlockGate.tsx`, vault unlock abstraction, biometric-gated secret class | secure unlock component tests; vault session kernel tests | Face ID/Touch ID/Android BiometricPrompt cancellation, fallback, enrollment change, device-lock and reboot tests. |
| `MASVS-AUTH-3` step-up for sensitive operations | PARTIAL | Vault unlock gates offline data; server remains authoritative for attachment/seal/sync | work execution and evidence seal tests | Define which manager/admin actions require fresh server auth in Task 6. No mobile platform/billing/admin action may be added without a step-up decision. |
| `MASVS-NETWORK-1` secure network traffic | SOURCE-EVIDENCED | `MobileApiClient` rejects non-HTTPS; Android cleartext false; iOS ATS arbitrary/local loads false | `config.contract.test.cjs`, API timeout/error tests, clean prebuild evidence in Task 5A | Android `MASTG-TEST-0019/0020/0021`; iOS network/TLS tests; proxy a signed build and inventory every first/third-party endpoint. |
| `MASVS-NETWORK-2` endpoint identity pinning | NOT IMPLEMENTED | No certificate/public-key pinning policy or native pin set exists | None | Decide pinning vs platform trust with an emergency rotation path. Run `MASTG-TEST-0022` equivalent on both platforms if adopted. |
| `MASVS-PLATFORM-1` secure IPC/deep links | PARTIAL | Minimal permissions plus `delivery/deepLinks.ts` and `DeliveryBridge.tsx`; targets are syntax-restricted and sent through online server authorization before navigation | config permission contract and `delivery-security.test.ts` malformed/forged-link and authorization regressions | Android intent-filter/exported-component review, iOS URL/universal-link review, universal/app-link ownership and physical foreign-record/tenant/facility tests. Custom scheme remains a partially trusted entry point. |
| `MASVS-PLATFORM-2` secure WebViews | NOT APPLICABLE | No WebView dependency or mobile WebView source at evidence cut | Dependency/source inventory helper | Reopen immediately if embedded browser, OAuth WebView or HTML content is added. External links must use system browser with allowlisted HTTPS destinations. |
| `MASVS-PLATFORM-3` secure UI | PARTIAL | Secure unlock, truthful receipt labels, no gallery permission; app does not yet prevent OS screenshots on sensitive screens | work-execution truth tests, UI/accessibility contracts | Physical screenshot/app-switcher snapshot, shoulder-surfing, clipboard, notification and screen-reader privacy review. Decide selective screen capture blocking. |
| `MASVS-CODE-1` current platform | SOURCE-EVIDENCED | iOS deployment target 16.4; Android min 29, target/compile 36 | `config.contract.test.cjs`; clean prebuild report | Revalidate minimums against release-date vendor support and vulnerability posture; run current-device and oldest-supported-device matrices. |
| `MASVS-CODE-2` enforced updates | NOT IMPLEMENTED | Protocol negotiation rejects unsupported contracts, but no app minimum-version gate is source-evidenced | API protocol tests | Add signed/server-derived minimum build policy, offline grace behavior and rollback-safe emergency path before store release. |
| `MASVS-CODE-3` known vulnerable components | PARTIAL | Lockfile-pinned npm inputs, exact overrides, official registry `image-size@2.0.3` pinned by SRI, pre-Metro parser disabling and strict project-asset verification; unused historical fork retained only as archive; OTA disabled; three narrow, expiring audit exceptions pinned in the validator, each for build/lint tooling absent from the shipped iOS bundle: `NERYTH-MOB-DEP-002` deepmerge 4.3.1 (low, no upstream fix, expires 2027-01-31), `NERYTH-MOB-DEP-003` glob 13.0.6 and `NERYTH-MOB-DEP-004` minimatch 10.2.6 (moderate, fixed only in new majors Expo does not declare, expire 2027-01-05) | Node 22.13 `npm audit` (2026-11-05): 25 findings (10 low, 15 moderate), all covered by those exceptions, 0 high/critical; malicious ICNS/HEIF/JXL subprocess and real Metro-boundary tests terminate fail-closed; lock-edge SBOM and hostile graph tests are release gates | Re-run npm, CocoaPods/OSV and store binary scans at the final immutable release SHA; verify the signed-artifact SBOM. |
| `MASVS-CODE-4` untrusted input validation | SOURCE-EVIDENCED | Zod protocol schemas, canonical errors, JPEG parser, URI ownership, strict receipt/scope validation | API/sync/evidence kernel and contract hostile tests; backend shared mobile contract tests | Fuzz signed binaries at network, deep-link, image and persistence boundaries; include malformed Unicode/oversize/decompression cases. |
| `MASVS-RESILIENCE-1` platform integrity | NOT IMPLEMENTED | Bootstrap exposes `integrityProviderVerified`, currently expected false without provider proof | Backend truthfulness tests | App Attest/DeviceCheck and Play Integrity design, nonce binding, replay protection, degraded mode and real provider/device evidence. Never treat device integrity as authorization. |
| `MASVS-RESILIENCE-2` anti-tampering | PARTIAL | Store signing will provide distribution integrity; artifact attestation format exists; OTA disabled | Static config and Task 7 attestation validator only | Signed IPA/AAB verification, App Store/Play signing identity, provenance verification, runtime integrity policy and repackaging test. |
| `MASVS-RESILIENCE-3` anti-static analysis | NOT IMPLEMENTED | No explicit iOS symbol stripping or Android R8/obfuscation evidence is recorded | None | Inspect release binaries, symbols, source maps, strings and secrets. Decide whether obfuscation benefit is proportionate for a B2B client. |
| `MASVS-RESILIENCE-4` anti-dynamic analysis | NOT IMPLEMENTED | No debugger/root/jailbreak/instrumentation response is source-evidenced | None | Run Frida/debugger/root/jailbreak assessment. Prefer server-side trust reduction; document false-positive and support recovery before adding blocking. |
| `MASVS-PRIVACY-1` data minimization | SOURCE-EVIDENCED | Camera and direct notification support only; gallery/audio/location/contacts/ad ID blocked; no ads/ATT/analytics/crash SDK declared | config, delivery and evidence security contracts; Task 7 permission/dependency diff | Physical runtime permission trace, APNs/FCM processor/domain inventory and app privacy report. Adding analytics/crash SDK reopens data inventory. |
| `MASVS-PRIVACY-2` prevent identification/tracking | PARTIAL | Device/principal identifiers are used for security and tenancy; advertising ID blocked; no tracking SDK declared | config contract and source inventory | Packet capture must prove no tracking domains or repurposed fingerprint. Retention/access controls for IP/device risk metadata need legal review. |
| `MASVS-PRIVACY-3` transparency | PARTIAL | Task 7 privacy inventory and store disclosure drafts exist | Metadata/privacy static validators | Publish legal-approved privacy policy, Apple Nutrition Label, privacy manifest and Google Data Safety; reconcile with signed binary reports before submission. |
| `MASVS-PRIVACY-4` user control | PARTIAL | Authenticated deletion API exists in backend Task 4; logout freezes pending local evidence honestly | Backend deletion tests and mobile logout/evidence tests | Public deletion URL, in-app discoverability, retention/legal-hold copy, end-to-end deletion SLA and store-console verification remain BLOCKED. |

## Release artifact/device test matrix

| Gate | iOS | Android | Required evidence |
| --- | --- | --- | --- |
| Static binary and signing | BLOCKED | BLOCKED | Signed IPA/AAB hash, signing identity, entitlements/manifest, symbols, embedded SDK list |
| Storage/backup extraction | BLOCKED | BLOCKED | Locked/unlocked sandbox snapshot; encrypted DB/evidence; no backup/gallery/plaintext |
| Network interception | BLOCKED | BLOCKED | Endpoint inventory, TLS versions/ciphers, hostname validation, no cleartext, no undeclared PII |
| Auth/session/device loss | BLOCKED | BLOCKED | Refresh replay, biometric change, remote revoke, principal switch, lost-device runbook rehearsal |
| Platform/IPC/deep link | BLOCKED | BLOCKED | Exported components, universal/app links, custom scheme abuse and cross-scope denial |
| Runtime tamper/integrity | BLOCKED | BLOCKED | Debug/root/jailbreak/repackage/instrumentation results and chosen degraded policy |
| Privacy/accessibility/RTL | BLOCKED | BLOCKED | EN/TR/AR screenshots, screen reader, 200% text, Arabic RTL, permission and privacy report |

## Source and test evidence already recorded

- `.superpowers/sdd/mobile-task-3-report.md`: mobile auth/device/bootstrap slice;
  final focused 38/38 and full backend 4,095 active tests recorded.
- `.superpowers/sdd/mobile-task-4-report.md`: durable sync, change feed,
  attachment/deletion backend; final 4,182 active tests and disposable
  PostgreSQL trigger harness 1/1 recorded.
- `.superpowers/sdd/mobile-task-5a-report.md`: vault/session/sync kernel; mobile
  82/82 and contract 27/27, clean native prebuild recorded.
- `.superpowers/sdd/mobile-task-5b-report.md`: evidence and P0 UI; mobile unit,
  kernel and component 127 total plus 33 contracts; 0 high/critical npm audit
  with 11 moderate advisories recorded.
- `.superpowers/sdd/mobile-task-5c-report.md`: production offline-runtime wiring
  and authoritative cache/status reconciliation evidence.
- `.superpowers/sdd/mobile-task-6-ui-report.md`: bounded role/facility field
  workflows, authorized deep links, direct push/realtime clients, 238 mobile
  tests and 41 contracts recorded at Task 6 handoff.

Those reports are evidence inputs, not a substitute for rerunning gates at the
final immutable release commit.

## Official references

- [MASVS 2.1 controls](https://mas.owasp.org/MASVS/)
- [MASTG 2.0](https://mas.owasp.org/MASTG/)
- [MASTG atomic tests](https://mas.owasp.org/MASTG/tests/)
- [MASVS 2.1 release](https://github.com/OWASP/masvs/releases/tag/v2.1.0)
- [MASTG 2.0 release](https://mas.owasp.org/news/2026/07/04/mastg-v200-release/)
