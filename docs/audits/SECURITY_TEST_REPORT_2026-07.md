# Neryth security test report — 2026-07-16

## Executive decision

**Bounded source-hardening pass: complete. Release outcome: HOLD.**

The branch materially improves secret handling, upload validation, webhook SSRF resistance, log and privileged-audit redaction, QR output handling, user JWT claim binding, cookie-only browser sessions, reset/2FA race safety, shared security counters, AI provider admission and tenant/facility RAG isolation. It does not justify a claim that leakage is impossible. Direct-origin exposure, 221 unresolved route-security rows, unprovisioned production rate-limit Redis, runtime image CVEs, unproven backup recovery and missing staging evidence remain release blockers.

No production mutation, deployment, firewall, Cloudflare, Caddy, Compose, Dockerfile, secret rotation or backup restore was performed.

## Covered surfaces and result

| Surface | Result | Evidence |
|---|---|---|
| Tenant/facility/RBAC request chain | PASS for exercised matrix | Fresh PostgreSQL lab 43/43; real loopback `resolveTenant → authenticate → facilityResolver → requireRole` chain 117/117; foreign company 403, foreign object 404, unassigned facility 403, role escalation 403, positive controls |
| Raw SQL and upsert tenant scope | PASS | 344 TypeScript files scanned; 14 raw-SQL callsites with 7 exact exemptions, all remaining company-scoped; 6 upserts company-scoped in `where` and `create` |
| Route authorization inventory | HOLD | 385 total; 164 PASS, 145 FAIL, 76 UNKNOWN; 221 unresolved. Reasons overlap: 111 missing-validator rows, 80 validator rows without provable fail-closed consumption and 37 missing successful-audit paths. Parser adversarial tests are 10/10 and now fail closed on shadowed/reassigned/no-op validator bindings. |
| Upload/content trust | PASS for implemented parsers | 204 focused tests; signature, OOXML traversal/entry/expanded-size/compression-ratio limits and invalid-upload cleanup |
| Webhook/SSRF | PASS for implemented helper | 167 focused tests; public-IP validation, DNS pin, original TLS hostname, manual redirects, bounded response/time, no embedded credentials |
| Secret/log/privileged audit | PASS for changed source; deployment HOLD | Logger adversarial suite 11/11 covers structured, reserved-field, embedded and double-serialized JSON secrets. Admin audit actions/evidence are centrally validated, session correlation is irreversible, support before/after evidence is transactional and direct audit mutations are test-blocked. No production log/image-layer or SIEM replay claim. |
| QR/output | PASS for changed paths | Backend 8/8 plus frontend renderer/component 5/5; no active SVG references or HTML string sinks; stored hostile values remain inert `textContent`; popup activation and image-settle printing independently replayed |
| User access JWT context | PASS for changed paths | Login/refresh/impersonation issuance plus HTTP, logout and Socket.IO verification share HS256, `neryth-user`, `neryth-api`; 210/210 focused tests, backend typecheck and independent review passed |
| Browser authentication transport | PASS for changed paths | SPA auth is cookie-only; `/auth/me` is authoritative; tenant-host impersonation, audit-before-cookie and rejection cleanup are regression-tested; backend focused 161/161, frontend focused 113/113 and production frontend build passed; independent follow-up approved |
| Reset delivery and admin 2FA | PASS for changed paths | Reset outbox stores a domain-separated digest rather than the raw bearer, binds delivery to the locked current identity, scrubs terminal payloads and uses state-aware CAS cleanup. Setup/verify/disable transitions bind `isActive`, `securityVersion` and TOTP state. SMTP is explicitly at-least-once; absolute slow-drip deadline/lease heartbeat remains P2. |
| Distributed security counters | PASS for source; production HOLD | Atomic Redis-backed stores cover auth/sensitive/refresh/API-key/AI paths. Production fails closed without a distinct reachable `noeviction`, standalone-master deployment whose run identity/topology differs from shared Redis. Live provisioning and cross-instance canary evidence were not authorized. |
| Dependency audit | PASS for root/backend/frontend | `npm audit --audit-level=high`: zero vulnerabilities in all three package trees |
| Filesystem/image configuration | HOLD | Trivy source scan: 11 dependency findings in off-limits `god-dashboard`; one protected Dockerfile misconfiguration; running server images separately have fixed HIGH/CRITICAL CVEs |
| Edge/bot/WAF | HOLD | Direct origin remains reachable; no authorized WAF/firewall mutation or staging bot corpus |
| Protection overhead | HOLD | Harness/refusal/comparator tests pass, but no qualifying 5+5 staging measurements or telemetry; see performance report |
| Server posture | PARTIAL | Read-only checks covered ports, SSH settings, service status, file modes, Redis auth behavior and image/package posture; privileged and destructive checks skipped |
| LLM/RAG | PASS for changed source; end-to-end HOLD | Secret/PII egress classification, bounded queue/timeout/cancellation, daily reservation, bounded health single-flight, content provenance and serialized row-locked facility replacement are regression-tested. Cross-boundary fragmented PII and live-provider prompt-injection/cost matrices remain open evidence. |
| WebSocket | PASS for local source; proxy HOLD | Local Socket.IO suite 18/18 validates the source contract. The application uses `/ws`, while the protected Caddy matcher still shows `/socket.io/*`; no staging 101 or cross-tenant proxy replay was authorized. |

## Code changes

- Production encryption now fails closed; build artifacts exclude source/development internals.
- Security CI uses immutable Action references and checksum-pinned Gitleaks with reachable-history scanning.
- Disposable lab setup validates target ownership/attestation, binds to the actual database and revokes ephemeral credentials at teardown.
- File-content validation rejects MIME/extension confusion and hostile OOXML containers.
- Outbound webhooks connect to the already validated IP and refuse redirects/credential-bearing URLs.
- Logger redaction covers structured and free-form secret shapes.
- Privileged admin audit writes use one allowlisted, purpose-limited helper; malformed evidence fails closed and direct append-only-log mutations are guarded by tests.
- QR routes/services apply strict input and output boundaries; batch printing prevalidates PNG data URLs and constructs the popup exclusively with DOM APIs and `textContent`.
- User and impersonation access tokens are cryptographically bound to one HS256 issuer/audience context without merging setup/reset/admin token realms.
- Browser login/refresh, AI streaming and Socket.IO no longer read or send JavaScript bearer tokens. Admin impersonation validates the tenant destination, records the mandatory platform audit, then attaches a short-lived HttpOnly shadow cookie and transfers through a tenant-host entry route.
- Password-reset delivery is bound to the locked current email/version and 2FA transitions use generation-aware CAS, closing recipient, revocation and stale-transition races found by independent review.
- Critical rate limits use shared Redis counters with production startup identity, topology and `noeviction` checks; the dedicated service still must be provisioned before deployment.
- AI provider egress, admission, streaming cleanup, quota accounting and document replacement are bounded; RAG replacement locks canonical document/facility scope under serializable isolation.
- Route validation is counted only when `validationResult(req)` is consumed through a structurally proven unconditional 4xx termination; compound, nested, ignored and lookalike paths fail closed.
- Bounded k6 profiles refuse production and require a short-lived signed staging attestation; the comparator refuses incomplete or incomparable cohorts.
- A lockout-safe origin-hardening runbook was prepared without modifying protected infrastructure.

## Quality evidence

| Command/suite | Result |
|---|---|
| Backend full Vitest | 159 files passed, 2 skipped, 1 intentional release-gate failure; 3355 tests passed, 40 skipped, 1 failed (`routeGuardInventory`: 221 unresolved) |
| Frontend full Vitest | 113/113 files, 2197/2197 tests passed |
| Backend typecheck + lint | PASS |
| Frontend build + lint | PASS |
| i18n leak + strict parity | PASS; 2640 keys in each of 11 locale files, zero missing/extra/empty |
| API contract | PASS; 308 client calls matched 382 backend routes |
| Ops security + production artifacts | PASS |
| `npm run check:route-security` | HOLD; exit 1 with 164 PASS, 145 FAIL and 76 UNKNOWN (221 unresolved) |
| Tenant-scope checks | PASS; raw SQL 14 callsites/7 exact exemptions and 6 scoped upserts |
| Root/backend/frontend npm audit | PASS; zero vulnerabilities |
| Gitleaks reachable history | PASS after one exact synthetic private-key fixture fingerprint exception; no broad path/regex exception |
| Trivy filesystem | HOLD; 11 off-limits dashboard dependency findings and one protected Dockerfile misconfiguration; zero secret findings |
| CycloneDX SBOM generation | PASS; Syft generated CycloneDX 1.7 in memory with 1498 components (1492 libraries, 6 files); raw SBOM was not committed |
| Semgrep `auto` | HOLD; 105 candidates and 34 partial-parse/rule errors. Both `ERROR` candidates were manually triaged as false positives: an exact local field allowlist copied into a new object, and the documented synthetic constant-time-login bcrypt dummy hash. The 103 warnings were not fully baselined. |

## Read-only server posture

Positive observations:

- Only SSH, HTTP and HTTPS were externally reachable in the bounded port check; database, Redis, Docker daemon, admin and application ports tested were closed.
- SSH public-key authentication is enabled; root, password and keyboard-interactive authentication are disabled.
- Fail2ban, unattended upgrades, Docker and time synchronization were active; NTP was synchronized.
- Redis rejected unauthenticated commands; the production environment file and backup directory had restrictive modes.

Release blockers and limits:

- Running Redis and pgvector/PostgreSQL images include numerous fixed HIGH/CRITICAL CVEs and are stale.
- Containers do not consistently demonstrate immutable image digests, read-only root filesystems, capability drop, `no-new-privileges`, or PID/memory limits.
- Backup inventory includes both encrypted-looking and plaintext-looking extensions; content was not read and recoverability/encryption were not proven.
- OS packages remain upgradable. Privileged firewall/effective sshd checks, database role review, Redis eviction/ACL detail, disk encryption and audit subsystem verification were unavailable or incomplete.
- Production still lacks evidence that this branch's source fixes, encryption key contract and artifact deny rules are deployed.

## Performance and false-positive policy

No latency number is fabricated. Acceptance requires five alternating control and five candidate samples on one immutable SHA and synthetic dataset, distinct stable protection revisions, fixed requested RPS, CPU/RSS telemetry, full golden flows and attack-effectiveness evidence. Budgets are documented in `SECURITY_PERFORMANCE_REPORT_2026-07.md`; until that comparator returns PASS, G8–G10 remain HOLD.

## Skipped because blocked or protected

- Direct-origin/firewall/Cloudflare/Caddy/Compose remediation.
- Dedicated production rate-limit Redis provisioning, ACL/secret installation and multi-instance canary.
- Caddy `/ws` proxy alignment and staging authenticated 101/cross-tenant room replay.
- ZAP and authenticated Playwright against signed security staging.
- Bot/credential-stuffing/resource-abuse corpus and WAF false-positive replay.
- Production key provisioning, legacy secret re-encryption, rotation and exact-SHA deploy.
- Backup restore/tabletop and destructive failure injection.
- External pentest.
- Remaining 221 route-inventory waves; the parser was hardened and the unresolved rows were retained as an explicit release blocker instead of being allowlisted.
- Full independent-agent replay of the upload, QR service and SSRF patches. The logger/audit, auth, AI, Redis and QR print follow-ups received adversarial independent review.
- Complete Semgrep warning triage and a deterministic repository-owned SAST ruleset without partial-parse gaps.

## Release gate

Release remains **HOLD** until, at minimum:

1. direct origin is closed and trusted client IP behavior is independently verified;
2. SEC-ROUTE-001 reaches zero unresolved rows or every exact exception has named negative evidence;
3. the dedicated production Redis is provisioned and distributed auth/API-key/AI limiter behavior is proven across instances;
4. patched, digest-pinned runtime images are deployed and scanned;
5. production key provisioning/legacy rotation and encrypted restore evidence exist;
6. signed staging passes authenticated DAST/security flows, bot effectiveness/false-positive gates and the 5+5 performance comparator;
7. an external pentest retests tenant, RBAC, auth, webhook/upload, WebSocket and LLM boundaries.

Detailed owners and closure conditions are in `docs/security/FINDINGS_LEDGER.md`.
