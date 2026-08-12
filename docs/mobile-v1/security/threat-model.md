# Neryth Mobile V1 threat model

Status: design and source review; no penetration-test or production claim.
Evidence cut: exact committed source and Task 7 tooling at `9f80a077f00acb2f91f97404af059ee23fb1e8fc`. The later documentation reconciliation commit and every signed-artifact/device/store/production result are excluded.

## Scope and security objectives

The mobile V1 boundary is an invite-only client for an existing Neryth tenant.
It caches assigned maintenance work, captures private evidence, accepts bounded
offline mutations and later synchronizes them. The server remains the authority
for tenant, facility, role, capability, device and record access.

The non-negotiable objectives are:

1. A response, cursor, lease, operation, receipt, deep link, push message or
   attachment from tenant A can never become visible or actionable in tenant B.
2. A non-admin principal can never read or mutate a facility outside the
   current server-derived assignment set.
3. Local status never promotes `DRAFT`, `QUEUED` or transport success to server
   durability. Only an authenticated receipt can establish `ACCEPTED`; only the
   final receipt can establish `APPLIED`.
4. Losing a device cannot silently turn unrecoverable local work into a server
   recovery claim.
5. Plaintext evidence is short-lived, app-owned and deleted on every terminal
   path; durable evidence is encrypted and excluded from backup.
6. Push and deep links carry identifiers and hints only. Every destination is
   reauthorized online or against an unexpired scope-bound offline snapshot.
7. No mobile component has authority to change billing, platform roles, tenant
   membership, facility assignment or global feature policy.

## Assets and classifications

| Asset | Classification | Location/lifetime | Security property |
| --- | --- | --- | --- |
| Access token | Restricted credential | Memory only; short lived | Never persisted or logged |
| Refresh token | Restricted credential | Platform secure store, tenant/principal scoped | `ThisDeviceOnly`, serialized rotation, revocable |
| Device signing key | Restricted cryptographic key | Platform secure store | Non-exportable intent; no automatic key replacement |
| SQLCipher key | Restricted cryptographic key | Platform secure store | Opens only the matching tenant/principal vault |
| Offline lease token | Restricted authorization token | Encrypted vault | Exact company/principal/facility/device/authz version and expiry |
| Work/checklist/meter cache | Confidential operational data | SQLCipher database | Principal and facility scope on every row/query |
| Evidence plaintext | Highly confidential user content | App-owned camera/cache staging only | Re-encode, inspect, encrypt, delete; never gallery |
| Evidence ciphertext | Highly confidential user content | Backup-excluded app-private root; private object storage after upload | Authenticated encryption, immutable server receipt |
| Sync journal and receipts | Confidential integrity records | SQLCipher database and PostgreSQL | Canonical hash/signature, idempotency, monotonic state |
| Push token | Restricted device identifier | Server only after registration | Tenant/user/device triple; rotate and revoke |
| Store artifact | Release-critical executable | Store pipeline | Bound to immutable commit and SHA-256 attestation |

## Trust boundaries and data flow

```mermaid
flowchart LR
  U[Authorized crew member] --> UI[React Native UI]
  OS[Camera / Keychain / Keystore] --> UI
  UI --> V[SQLCipher vault + encrypted evidence]
  UI -->|TLS + bearer + protocol version| API[Neryth mobile API]
  API -->|tenant scoped Prisma| PG[(PostgreSQL)]
  API -->|private signed upload intent| OBJ[(Private object storage)]
  API --> REDIS[(Redis / queues / realtime)]
  APNS[APNs / FCM] -->|PII-free hint| UI
  STORE[Apple / Google distribution] --> UI
```

Each arrow is hostile until validated. OS APIs can return revoked permissions,
partial files or missing keys. Network responses can be stale, malformed,
replayed or scoped to a different principal. Store artifacts can be signed from
the wrong commit. Redis or a load balancer can split realtime state across
replicas. Local time can be rolled back.

## Attacker profiles

| Actor | Capability | Explicitly out of scope |
| --- | --- | --- |
| Other Neryth tenant | Valid credentials and ordinary API access in its own tenant | Database superuser compromise |
| Same-tenant unauthorized crew member | Valid account in another facility or lower role | Authorized admin actions inside assigned scope |
| Lost-device finder | Physical possession, offline inspection, app launch, USB backup attempts | Breaking current platform hardware cryptography without an exploit |
| Malicious local app | Deep links, clipboard/IPC attempts, screenshots, shared storage discovery | Root/kernel compromise unless integrity gate says otherwise |
| Network attacker | DNS/TLS interception attempts, replay, response tampering, outage | Compromise of trusted public CA is covered as residual pinning risk |
| Supply-chain attacker | Dependency, build runner, signing account or store account compromise | Apple/Google platform compromise |
| Abusive valid user | Reconnect storm, duplicate batches, attachment churn, stale leases | Authorized ordinary usage within limits |

## Threat register

| ID | Threat and path | Impact | Current source evidence | Residual gap / required proof |
| --- | --- | --- | --- | --- |
| `TM-01` | Cross-tenant response, cursor or receipt is accepted into another principal vault | Critical confidentiality/integrity breach | `mobile/src/api/client.ts` validates principal/manifest protocol and company; `mobile/src/sync/changeFeed.ts` and `journal.ts` compare durable scope. Backend mobile services use tenant-scoped clients. Hostile coverage exists in `mobile/tests/kernel/api.test.ts`, `sync.test.ts` and backend mobile suites. | Real two-tenant HTTP and device cache inspection remain BLOCKED. Capacity harness asserts company/facility fields but is not a pentest. |
| `TM-02` | Same-tenant user reads or writes another facility through a forged header, lease, cursor, entity or deep link | Critical cross-facility breach | `mobile/src/sync/authorization.ts` binds company/principal/facility/device/authz version; `backend/src/services/mobileSyncService.ts` rechecks assignment and cursor scope; Task 6 deep-link navigation calls online server authorization before routing. | Run physical-device and live two-facility API/deep-link negative matrices; custom-scheme ownership is not sufficient proof. |
| `TM-03` | Offline lease survives role downgrade, facility revoke, device revoke or clock rollback | High unauthorized mutation | Trusted monotonic clock and maximum 30-day lease in `mobile/src/sync/trustedClock.ts`; authorization refresh quarantines invalid work; sync engine revalidates immediately before send. | Device reboot/clock manipulation and 30-day disconnect tests are simulated only. Server time anchoring needs device evidence. |
| `TM-04` | Lost device exposes database, evidence or refresh token | High confidentiality breach | SQLCipher configured for iOS/Android; secure-store classes use device-only accessibility; backup exclusion plugin and contract tests cover DB/WAL/SHM/evidence root. | Hardware-backed storage, OS backup extraction, rooted/jailbroken behavior and screenshot exposure are NOT RUN. A missing key makes local ciphertext intentionally unrecoverable. |
| `TM-05` | Camera or image pipeline leaks EXIF/GPS/plaintext to gallery, logs, backups or orphan files | High privacy breach | `mobile/src/evidence/jpeg.ts`, `pipeline.ts`, `captureOwnership.ts` and `lifecycle.ts`; evidence kernel/component/contract tests cover metadata, cleanup, low storage, crash recovery and no gallery dependency. | Real camera providers, OS cache eviction, ENOSPC and app-kill timing need iOS/Android device runs. |
| `TM-06` | Malicious attachment, object key, upload receipt or scanner status seals unsafe evidence | High integrity/malware risk | Client requires exact scope and scanner-clean `REMOTE_AVAILABLE`; backend allocation/idempotency/recovery migrations and tests are recorded in Task 4/5B reports. | Real private multipart storage and malware scanner commissioning are NOT RUN. Local filesystem fallback is forbidden for production mobile evidence. |
| `TM-07` | Deep link opens a foreign record or performs a mutation without foreground reauthorization | High authorization bypass | `delivery/deepLinks.ts` rejects credentials/query/hash/unknown paths; `DeliveryBridge.tsx` calls `authorizeDeepLink()` and rechecks authoritative online scope before navigation; hostile source tests cover forged query and rejected authorization. | Universal/app-link ownership, exported-component inspection, physical foreground/background races and live foreign-tenant/facility denial are `NOT RUN`. Custom-scheme parsing alone is not a trust anchor. |
| `TM-08` | Push payload contains PII, targets a foreign device or resurrects a revoked token | High privacy/authorization breach | Backend device/token scope/revocation filters exist; Task 6 client registers direct APNs/FCM tokens only in an active scoped runtime and strict shared payload schemas reject extra PII fields. | APNs/FCM credentials, provider receipts, registration/revocation concurrency proof, rotation and real-device taps are `BLOCKED`/`NOT RUN`. Payload inventory must remain ID-only. |
| `TM-09` | Reconnect or invalid-token storm exhausts JWT verification, authentication, Redis, DB pools or file descriptors; retries amplify overload | High availability risk | Post-verification socket auth has claim-scoped budgets and a concurrent authorization cap; HTTP sync honors `Retry-After`; Task 7 k6 harness rejects all-backpressure, dropped, unsubscribed and eventless false greens. | **BLOCKED before `/ws` ingress is exposed:** JWT signature verification currently runs before any global/trusted-IP pre-verification budget or concurrency semaphore, so random token-shaped input can consume verifier CPU. Add bounded global and trusted-proxy-aware source admission before verification, retain post-claim tenant/device fairness, and pass an invalid-token storm test. Current socket indexes are process-local, no Redis adapter is installed, and 25k/5k is NOT RUN. |
| `TM-10` | Multiple API replicas disagree on rooms, revocation or job ownership | High stale authorization/availability risk | Cross-process revocation publisher exists in `cacheInvalidator.ts`; durable mobile operations live in PostgreSQL. | Socket.IO broadcasts and room membership are not adapter-backed. Production change set must add Redis adapter, stateless replicas and failure tests. |
| `TM-11` | Dependency/build/signing compromise produces a malicious or wrong-commit app | Critical supply-chain breach | Clean lockfile install, full lock-edge SBOM validation and exact overrides exist. Metro resolves a repository-vendored `image-size@2.0.3-neryth.0` fork whose MIT license, upstream tarball hashes and patched-tree digest are fail-closed policy inputs. Zero-progress ICNS/HEIF/JXL cases terminate through direct and Metro boundaries; the audit exception list is empty; parser disabling and project-asset inventory remain defense in depth; OTA is disabled. | Signed store artifacts, isolated release runner, branch protection, signing-account MFA and live attestation verification are BLOCKED external controls. Maintain the private fork and rebase or remove it when a vetted upstream release is available. |
| `TM-12` | Privacy manifest, Nutrition Label or Data Safety declaration drifts from code/SDK behavior | High regulatory/store trust risk | Task 7 privacy inventory and diff helper compare expected manifest, permissions and dependencies; a clean Expo prebuild matches the reviewed collected-data inventory. | Signed App Store privacy report, embedded SDK manifests, Play Console declaration and packet capture are NOT RUN. Source-generated parity alone is not submission proof. |
| `TM-13` | Rollback to an older binary accepts a newer protocol incorrectly or bypasses a security fix | High integrity risk | Mobile API negotiates bounded protocol versions and OTA is disabled; source validates schema/version at each boundary. | Store minimum-version enforcement is not implemented/source-evidenced; release runbook requires server-side minimum supported version and halt plan. |
| `TM-14` | Logs, crash reports or load-test output expose tokens, tenant data or request bodies | High confidentiality breach | Kernel/evidence contract tests reject logging surfaces; Task 7 harness does not print credentials or response bodies. | No mobile crash SDK is currently declared. Adding one requires privacy and network re-review before collection. |
| `TM-15` | Mobile realtime works in source tests but production ingress routes `/ws` to the SPA or rejects the upgrade | High availability/recovery failure | Backend Socket.IO and the capacity harness consistently use engine path `/ws`; mobile transport is websocket-only. | **BLOCKED:** committed Caddy hosts proxy `/socket.io/*`, not `/ws`. Protected ingress files are intentionally unchanged. An approved ops change must expose the exact `/ws` upgrade route with auth/rate-limit semantics, then pass production-like Caddy/Cloudflare handshake, reconnect, revocation and backpressure tests before pilot. |

## Abuse cases that must remain in release regression

- Tenant A token with tenant B host, facility header, cursor, attachment ID,
  record ID and deep link all fail without observable existence differences.
- Two principals share one physical device sequentially; no key, query cache,
  evidence path, cursor, receipt or notification crosses the transition.
- A VIEWER and REQUESTER cannot enqueue technician work; a downgraded
  technician's pending operation becomes `QUARANTINED`, not silently retried.
- A duplicate batch, reordered receipt or duplicate change ID never causes a
  second domain mutation or a second visible event.
- `429` with `Retry-After` produces one bounded wait with jitter; a Socket.IO
  busy/handshake-budget response does not trigger a tight reconnect loop.
- An attachment cannot become `AVAILABLE` from a client assertion, provider
  upload alone or scanner timeout.
- A store screenshot never labels local save as server receipt. It must use the
  exact status language defined in the store commissioning guide.

## Risk acceptance boundary

No threat in this register is accepted by the existence of a document or unit
test. Any `Critical` cross-tenant, cross-facility, credential, plaintext or
artifact-integrity failure is a release halt. Resilience controls such as root
detection, certificate pinning and code obfuscation require a conscious product
decision because they add operational and recoverability costs; absence remains
visible in the MASVS ledger rather than being papered over.

## References

- [OWASP MASVS 2.1](https://mas.owasp.org/MASVS/)
- [OWASP MASTG 2.0](https://mas.owasp.org/MASTG/)
- [Apple Platform Security](https://support.apple.com/guide/security/welcome/web)
- [Android app security best practices](https://developer.android.com/privacy-and-security/security-best-practices)
