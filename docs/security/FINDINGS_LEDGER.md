# Security findings ledger — 2026-07-16

Branch: `security_test_16_tem`  
Decision: **HOLD**  
Scope: source code, disposable local PostgreSQL lab, bounded read-only host posture, dependency/SAST/secret scans, and non-production harness validation.

Status vocabulary:

- `FIXED_SOURCE`: source and focused regression are green; production deployment is not implied.
- `OPEN`: confirmed gap remains.
- `HOLD_EVIDENCE`: required environment or measurement is unavailable, so the control cannot be accepted.
- `SKIPPED_PROTECTED`: remediation needs an explicitly protected infrastructure or production mutation.

No confirmed P0 was found inside the exercised scope. This is not proof that an unexercised surface has no P0.

## Fixed in source

| ID | Sev. | Status | Finding and resolution | Verification |
|---|---:|---|---|---|
| SEC-SECRET-001 | P1 | FIXED_SOURCE | Production secret encryption could fall back to plaintext. Production now fails closed when the encryption key is absent or weak. Legacy-row discovery, key provisioning, rotation and deployment remain under SEC-DEPLOY-001. | Encryption/config tests; production artifact gate |
| SEC-SUPPLY-001 | P1 | FIXED_SOURCE | Mutable security Action references and incomplete history scanning weakened CI supply-chain evidence. Security Actions are commit-pinned; Gitleaks 8.30.1 is checksum-pinned and scans reachable history with exact-fingerprint exceptions only. | CI contract review; full-history scan |
| SEC-ARTIFACT-001 | P1 | FIXED_SOURCE | Production build contexts could include source maps, declarations, tests and local tooling material. Artifact deny rules and a production-artifact gate were added. | `npm run check:production-artifacts` |
| SEC-LAB-001 | P1 | FIXED_SOURCE | Isolation evidence depended too heavily on mocks. A disposable two-company PostgreSQL lab and real loopback Express chain now test host-to-tenant resolution, JWT authentication, facility resolution and RBAC. Lab credentials are runtime-only and revoked on teardown. | Fresh PostgreSQL lab: 43/43; auth/isolation chain: 117/117 |
| SEC-UPLOAD-001 | P1 | FIXED_SOURCE | Extension/MIME-only upload acceptance allowed content confusion. PDF, image, legacy Office, text, SVG, ICO and OOXML signatures are checked; OOXML traversal, expansion count/size/ratio limits fail closed. | Focused upload/routes suite: 204 passed |
| SEC-SSRF-001 | P1 | FIXED_SOURCE | Webhook validation and connection were separated, allowing DNS rebinding and redirects. Outbound connections now use the validated public IP through a pinned `undici.Agent`, preserve TLS hostname, refuse redirects and embedded credentials, and bound time/response size. | Focused outbound/webhook suite: 167 passed |
| SEC-LOG-001 | P1 | FIXED_SOURCE | Free-form error text could carry bearer tokens, JWTs, provider credentials, URL passwords, query secrets, private-key blocks and email addresses. Redaction now runs after error stack normalization. | Logger security suite: 3 passed |
| SEC-QR-001 | P1 | FIXED_SOURCE | QR identifiers, tenant subdomains, generated SVG and print rendering had weak output boundaries. Inputs are validated, SVG active/external references are refused, responses are non-cacheable/sandboxed, and frontend printing no longer uses `document.write`. | Backend QR: 8 passed; frontend QR print: 2 passed |
| SEC-QRPRINT-XSS-002 | P1 | FIXED_SOURCE | Stored facility, system and part labels reached a same-origin print document through raw HTML composition. Batch printing now prevalidates PNG data URLs, builds the popup DOM with `createElement`, writes every stored value through `textContent`, clears `window.opener`, opens before the first asynchronous boundary and waits for images before printing. | Frontend renderer/component: 5 passed; typecheck and focused lint passed; independent review approved |
| SEC-AUTH-002 | P1 | FIXED_SOURCE | User access and impersonation JWTs were not bound to an explicit cryptographic context. All access-token issuers and HTTP/socket/logout verifiers now share an HS256-only contract with issuer `neryth-user` and audience `neryth-api`; setup/reset/admin token realms remain separate. | Six focused files: 210 passed; backend typecheck and focused lint passed; independent review approved |
| SEC-MULTIPART-001 | P1 | FIXED_SOURCE | Multipart parser dependency was below the selected secure baseline. It was upgraded without broad dependency churn. | npm audit and upload regression suites |

## Open release blockers

| ID | Sev. | Status | Evidence | Required close condition |
|---|---:|---|---|---|
| SEC-EDGE-001 | P1 | SKIPPED_PROTECTED | The origin answers direct HTTPS traffic, while proxy/client-IP trust permits a forged edge header on that path. Edge rate limits and audit attribution can therefore be bypassed or poisoned. | Cloudflare-only or authenticated origin; firewall allowlist; trusted-proxy regression; canary and rollback per `origin-lockdown.md` |
| SEC-ROUTE-001 | P1 | OPEN | Exact guard/audit parser wave: 385 routes; 202 PASS, 107 FAIL, 76 UNKNOWN. The 183 unresolved routes include 115 mutation validation gaps, 40 audit gaps and deliberately fail-closed unreviewed guards/dynamic mounts. Namespaced lookalikes and phantom middleware are negative-tested. | Zero FAIL/UNKNOWN or reviewed exact exceptions with named negative tests; `npm run check:route-security` green |
| SEC-AUTH-001 | P1 | OPEN | User login/refresh return raw access and refresh tokens in JSON as well as HttpOnly cookies; refresh/logout accept body/header fallbacks. | Cookie-only browser contract, explicit non-browser token flow if needed, migration and browser cache/leak tests |
| SEC-RATE-001 | P1 | OPEN | General/auth/API-key/AI limiters are process-local and critical Redis data shares an eviction-prone policy. Multi-instance enforcement and restart continuity are unproven. | Dedicated Redis-backed counters, fail-mode decision, no-eviction contract and multi-instance abuse test |
| SEC-LLM-001 | P1 | HOLD_EVIDENCE | Tenant/facility vector scope has focused coverage, but direct/indirect prompt injection, provider-bound PII policy, untrusted document boundaries and model-cost exhaustion lack the planned end-to-end matrix. | Synthetic document/chat matrix, provider egress/DLP policy, bounded queue/cancellation and cost tests |
| SEC-WS-001 | P1 | HOLD_EVIDENCE | Application Socket.IO path is `/ws`; protected Caddy routes show `/socket.io/*`. A live authenticated 101 handshake, origin policy and cross-tenant room test were not available. | Staging/live handshake evidence and exact proxy contract; cross-tenant negative replay |
| SEC-SERVER-001 | P1 | SKIPPED_PROTECTED | Read-only host audit found stale running Redis and pgvector/PostgreSQL images with fixed HIGH/CRITICAL CVEs. | Digest-pinned patched images, SBOM/provenance, canary deploy, health/rollback proof |
| SEC-DEPLOY-001 | P1 | SKIPPED_PROTECTED | Source fixes on this branch are not production state; production key provisioning, legacy ciphertext review and deployment were outside authorization. | Secrets provisioned without disclosure; data rotation; exact-SHA deploy; live artifact/config/security smoke |
| SEC-BACKUP-001 | P1 | SKIPPED_PROTECTED | Many backups exist, but encrypted coverage, immutable/off-site retention and restore ability were not proven. | Inventory without content disclosure; encryption enforcement; isolated restore; documented RPO/RTO tabletop |
| SEC-GOD-001 | P1 | SKIPPED_PROTECTED | Trivy reports 11 fixed HIGH/CRITICAL dependency vulnerabilities in the off-limits `god-dashboard` lockfile. | Separate owner-approved upgrade and regression in the isolated app |
| SEC-PERF-001 | P1 | HOLD_EVIDENCE | Signed security staging, equivalent control/candidate protection revisions, five alternating samples and server telemetry were unavailable. | G8/G9/G10 run set and comparator PASS with the documented budgets |

## Residual P2 work

| ID | Sev. | Status | Evidence | Required close condition |
|---|---:|---|---|---|
| SEC-UPLOAD-002 | P2 | OPEN | Signature checks reduce parser confusion, but malware scanning/quarantine and metadata stripping are not present for all upload paths. | Quarantine state machine, asynchronous AV/CDR policy, clean-only serving and failure/timeout tests |
| SEC-CONTAINER-001 | P2 | SKIPPED_PROTECTED | Runtime containers lack consistent read-only rootfs, capability drop, `no-new-privileges`, PID/memory limits and immutable image references. | Compose/image hardening with workload-specific write mounts and rollback test |
| SEC-OBS-001 | P2 | OPEN | Security event naming, alert thresholds and admin/audit coverage are not demonstrated end to end; no incident tabletop was run. | Event catalog, safe identifiers, alert tests and quarterly tabletop evidence |
| SEC-HOST-001 | P2 | SKIPPED_PROTECTED | OS updates remain, X11 forwarding is enabled, auditd/rootless Docker/disk encryption were absent or unproven; privileged firewall and effective sshd reads were unavailable. | Owner-approved host hardening and independent post-change read-only audit |
| SEC-SAST-001 | P2 | HOLD_EVIDENCE | Semgrep `auto` returned 105 candidates and 34 partial-parse/rule errors. Two `ERROR` candidates were manually confirmed as an exact field-allowlist copy and a synthetic bcrypt timing hash, but 103 warnings lack a complete baseline. | Repository-owned deterministic rule pack, zero scanner errors on in-scope source, documented exact suppressions and review of all remaining warnings |

## Evidence limits

- The QR print stored-XSS remediation has a successful independent-agent replay. The earlier upload, logger, QR service and SSRF fixes have focused test evidence but no equivalent final independent-agent replay and are not represented as independently verified.
- Active ZAP, authenticated Playwright security flows, WAF/bot corpus, five-plus-five A/B performance, backup restore, secret rotation, external pentest and protected production changes were skipped.
- Passing dependency and focused tests does not override SEC-ROUTE-001 or the release `HOLD` decision.
