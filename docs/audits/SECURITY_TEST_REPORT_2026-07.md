# Neryth security test report — 2026-07-16

## Executive decision

**Audit/source-hardening outcome: complete. Release outcome: HOLD.**

The branch materially improves secret handling, upload validation, webhook SSRF resistance, log redaction, QR output handling, user JWT claim binding, route-guard inventory accuracy, disposable tenant-isolation evidence, CI secret scanning and bounded security/performance harnesses. It does not justify a claim that leakage is impossible. Direct-origin exposure, 183 unresolved route-security rows, browser token transport, process-local rate limiting, runtime image CVEs, unproven backup recovery and missing staging evidence remain release blockers.

No production mutation, deployment, firewall, Cloudflare, Caddy, Compose, Dockerfile, secret rotation or backup restore was performed.

## Covered surfaces and result

| Surface | Result | Evidence |
|---|---|---|
| Tenant/facility/RBAC request chain | PASS for exercised matrix | Fresh PostgreSQL lab 43/43; real loopback `resolveTenant → authenticate → facilityResolver → requireRole` chain 117/117; foreign company 403, foreign object 404, unassigned facility 403, role escalation 403, positive controls |
| Raw SQL and upsert tenant scope | PASS | 329 TypeScript files scanned; 13 raw-SQL callsites with 7 exact exemptions, all remaining company-scoped; 6 upserts company-scoped in `where` and `create` |
| Route authorization inventory | HOLD | 385 total; 202 PASS, 107 FAIL, 76 UNKNOWN; 183 unresolved, 115 mutation validation gaps and 40 audit gaps; exact guard/audit parser wave independently reviewed |
| Upload/content trust | PASS for implemented parsers | 204 focused tests; signature, OOXML traversal/entry/expanded-size/compression-ratio limits and invalid-upload cleanup |
| Webhook/SSRF | PASS for implemented helper | 167 focused tests; public-IP validation, DNS pin, original TLS hostname, manual redirects, bounded response/time, no embedded credentials |
| Secret/log/artifact | PARTIAL PASS | Gitleaks full history after exact fixture allowlist; free-form logger 3/3; production artifact gate; no production backup/image-layer secret claim |
| QR/output | PASS for changed paths | Backend 8/8 plus frontend renderer/component 5/5; no active SVG references or HTML string sinks; stored hostile values remain inert `textContent`; popup activation and image-settle printing independently replayed |
| User access JWT context | PASS for changed paths | Login/refresh/impersonation issuance plus HTTP, logout and Socket.IO verification share HS256, `neryth-user`, `neryth-api`; 210/210 focused tests, backend typecheck and independent review passed |
| Dependency audit | PASS for root/backend/frontend | `npm audit --audit-level=high`: zero vulnerabilities in all three package trees |
| Filesystem/image configuration | HOLD | Trivy source scan: 11 dependency findings in off-limits `god-dashboard`; one protected Dockerfile misconfiguration; running server images separately have fixed HIGH/CRITICAL CVEs |
| Edge/bot/WAF | HOLD | Direct origin remains reachable; no authorized WAF/firewall mutation or staging bot corpus |
| Protection overhead | HOLD | Harness/refusal/comparator tests pass, but no qualifying 5+5 staging measurements or telemetry; see performance report |
| Server posture | PARTIAL | Read-only checks covered ports, SSH settings, service status, file modes, Redis auth behavior and image/package posture; privileged and destructive checks skipped |
| LLM/RAG | PARTIAL | Existing tenant/facility vector tests passed in focused runs; full prompt-injection, PII egress and cost-DoS matrix not executed |

## Code changes

- Production encryption now fails closed; build artifacts exclude source/development internals.
- Security CI uses immutable Action references and checksum-pinned Gitleaks with reachable-history scanning.
- Disposable lab setup validates target ownership/attestation, binds to the actual database and revokes ephemeral credentials at teardown.
- File-content validation rejects MIME/extension confusion and hostile OOXML containers.
- Outbound webhooks connect to the already validated IP and refuse redirects/credential-bearing URLs.
- Logger redaction covers structured and free-form secret shapes.
- QR routes/services apply strict input and output boundaries; batch printing prevalidates PNG data URLs and constructs the popup exclusively with DOM APIs and `textContent`.
- User and impersonation access tokens are cryptographically bound to one HS256 issuer/audience context without merging setup/reset/admin token realms.
- Bounded k6 profiles refuse production and require a short-lived signed staging attestation; the comparator refuses incomplete or incomparable cohorts.
- A lockout-safe origin-hardening runbook was prepared without modifying protected infrastructure.

## Quality evidence

| Command/suite | Result |
|---|---|
| Backend full Vitest | 150 files passed, 2 skipped, 1 expected gate failure; 3131 tests passed, 40 skipped, 1 failed (`routeGuardInventory`) |
| Frontend full Vitest | 110/110 files, 2183/2183 tests passed |
| Backend build + lint | PASS |
| Frontend build + lint | PASS |
| i18n leak + strict parity | PASS; 2640 keys in each of 11 locale files, zero missing/extra/empty |
| API contract | PASS; 308 client calls matched 382 backend routes |
| Ops security + production artifacts | PASS |
| `npm run check:security-fast` | HOLD exactly on route inventory; parser/scope/contracts/Gitleaks and focused suite passed (121 passed, 3 skipped because the disposable database was not attached to this fast run) |
| `npm run test:security` | HOLD on three gates: route inventory, the same route gate inside backend full Vitest, and Trivy protected-scope findings. All remaining orchestrated audits, tests, builds and lints passed. |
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
- ZAP and authenticated Playwright against signed security staging.
- Bot/credential-stuffing/resource-abuse corpus and WAF false-positive replay.
- Production key provisioning, legacy secret re-encryption, rotation and exact-SHA deploy.
- Backup restore/tabletop and destructive failure injection.
- External pentest.
- Full independent-agent replay of the final upload/logger/QR service/SSRF patches. The later QR print stored-XSS patch was independently replayed and approved.
- Complete Semgrep warning triage and a deterministic repository-owned SAST ruleset without partial-parse gaps.

## Release gate

Release remains **HOLD** until, at minimum:

1. direct origin is closed and trusted client IP behavior is independently verified;
2. SEC-ROUTE-001 reaches zero unresolved rows or every exact exception has named negative evidence;
3. browser token transport and distributed limiters are hardened;
4. patched, digest-pinned runtime images are deployed and scanned;
5. production key provisioning/legacy rotation and encrypted restore evidence exist;
6. signed staging passes authenticated DAST/security flows, bot effectiveness/false-positive gates and the 5+5 performance comparator;
7. an external pentest retests tenant, RBAC, auth, webhook/upload, WebSocket and LLM boundaries.

Detailed owners and closure conditions are in `docs/security/FINDINGS_LEDGER.md`.
