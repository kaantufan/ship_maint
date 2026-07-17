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
| SEC-LOG-001 | P1 | FIXED_SOURCE | Structured, reserved-field, free-form, multivalue, embedded and double-serialized log content could expose credentials. Redaction now covers the real Winston pipeline and adversarial encodings without storing raw payloads. | Logger security suite: 11 passed; independent bypass replay fixed |
| SEC-QR-001 | P1 | FIXED_SOURCE | QR identifiers, tenant subdomains, generated SVG and print rendering had weak output boundaries. Inputs are validated, SVG active/external references are refused, responses are non-cacheable/sandboxed, and frontend printing no longer uses `document.write`. | Backend QR: 8 passed; frontend QR print: 2 passed |
| SEC-QRPRINT-XSS-002 | P1 | FIXED_SOURCE | Stored facility, system and part labels reached a same-origin print document through raw HTML composition. Batch printing now prevalidates PNG data URLs, builds the popup DOM with `createElement`, writes every stored value through `textContent`, clears `window.opener`, opens before the first asynchronous boundary and waits for images before printing. | Frontend renderer/component: 5 passed; typecheck and focused lint passed; independent review approved |
| SEC-AUTH-002 | P1 | FIXED_SOURCE | User access and impersonation JWTs were not bound to an explicit cryptographic context. All access-token issuers and HTTP/socket/logout verifiers now share an HS256-only contract with issuer `neryth-user` and audience `neryth-api`; setup/reset/admin token realms remain separate. | Six focused files: 210 passed; backend typecheck and focused lint passed; independent review approved |
| SEC-AUTH-001 | P1 | FIXED_SOURCE | Browser login, refresh, AI streaming, Socket.IO recovery and admin impersonation no longer expose or persist bearer/refresh tokens in JavaScript. The SPA hydrates from cookie-authenticated `/auth/me`; host-split impersonation uses a server-authoritative session type and tenant entry route. Redirect/cookie-domain validation and mandatory GodAuditLog persistence both happen before the shadow cookie is attached. | Backend auth/admin focused suites: 161 passed; frontend auth/impersonation/socket/layout suites: 113 passed; frontend production build and both typechecks passed; two independent fail-closed review findings fixed and approved |
| SEC-AUTH-003 | P1 | FIXED_SOURCE | Reset delivery previously retained a raw bearer and had identity/supersession races; 2FA transitions had stale-generation races. The outbox now stores a domain-separated digest, binds the recipient to the locked current identity, scrubs terminal payloads and uses state-aware CAS. Setup/verify/disable bind active state, security generation and TOTP state. | Auth/outbox final focused suites passed; full backend auth 103 and outbox 19 passed; independent race review and follow-ups |
| SEC-AUDIT-001 | P1 | FIXED_SOURCE | Privileged audit writes and evidence sanitization could be bypassed through direct model calls, malformed actor evidence or encoded secrets. Writes now use one allowlisted helper, irreversible session correlation, transactional support before/after evidence and a source guard against direct create/update/delete/upsert mutations. | Logger 11, admin-audit 10, admin 87 and support 10 passed; independent adversarial review |
| SEC-RATE-SOURCE-002 | P1 | FIXED_SOURCE | Critical counters were process-local or shared an eviction-prone Redis. Source now uses atomic shared Redis stores and production startup requires a distinct reachable standalone master, `noeviction`, TLS verification where applicable and different run identity/topology from shared Redis. | Redis client 32, store 8 and config 71 passed; typecheck/lint passed; independent credential/identity review |
| SEC-LLM-SOURCE-002 | P1 | FIXED_SOURCE | Provider egress, queue saturation, streaming cleanup, quota reservation and document replacement had bypass/race paths. Source now blocks secret egress, bounds admission/health/abort paths, accounts before terminal SSE, records provenance and locks canonical document/facility rows in serializable replacement transactions. | AI/RAG focused suites and full backend passed; independent DLP/SSE/facility-race review and follow-ups |
| SEC-MULTIPART-001 | P1 | FIXED_SOURCE | Multipart parser dependency was below the selected secure baseline. It was upgraded without broad dependency churn. | npm audit and upload regression suites |

## Open release blockers

| ID | Sev. | Status | Evidence | Required close condition |
|---|---:|---|---|---|
| SEC-EDGE-001 | P1 | SKIPPED_PROTECTED | The origin answers direct HTTPS traffic, while proxy/client-IP trust permits a forged edge header on that path. Edge rate limits and audit attribution can therefore be bypassed or poisoned. | Cloudflare-only or authenticated origin; firewall allowlist; trusted-proxy regression; canary and rollback per `origin-lockdown.md` |
| SEC-ROUTE-001 | P1 | OPEN | Fail-closed inventory: 385 routes; 164 PASS, 145 FAIL, 76 UNKNOWN. The 221 unresolved rows include 111 mutations without provable validation, 80 validator rows without provable fail-closed consumption and 37 missing successful-audit paths; reasons overlap. Shadowed, reassigned and no-op validator bindings now fail closed instead of inflating PASS. | Zero FAIL/UNKNOWN or reviewed exact exceptions with named negative tests; `npm run check:route-security` green |
| SEC-RATE-001 | P1 | HOLD_EVIDENCE | Shared counter source is implemented, but the dedicated production Redis/ACL/secret has not been provisioned and multi-instance outage/restart behavior has not been replayed. Production intentionally refuses startup without the contract. | Provision dedicated `noeviction` Redis; two-instance counter/outage/restart canary; performance comparator |
| SEC-LLM-001 | P1 | HOLD_EVIDENCE | Source egress/admission/provenance/facility controls are implemented, but live-provider direct/indirect prompt injection, fragmented PII, model-cost exhaustion and false-positive matrices were not executed on signed staging. | Synthetic document/chat/provider matrix and measured cost/false-positive evidence |
| SEC-WS-001 | P1 | HOLD_EVIDENCE | Local Socket.IO source suite is 18/18, but application path `/ws` still differs from the protected Caddy `/socket.io/*` matcher. No live authenticated 101 or cross-tenant proxy replay was authorized. | Approved Caddy alignment, staging handshake/origin evidence and cross-tenant negative replay |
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
| SEC-MAIL-001 | P2 | HOLD_EVIDENCE | SMTP DNS/connect/greeting/inactivity timeouts are bounded and delivery is explicitly at-least-once, but a slow-drip transport lacks an absolute operation deadline or lease heartbeat. | Cancellable overall SMTP deadline or renewable lease plus duplicate-delivery failure injection |
| SEC-LLM-002 | P2 | OPEN | Secret fragments are classified across combined messages/chunks, but role/boundary-preserving redaction of PII split across message or chunk boundaries is not implemented. | Cross-boundary PII corpus, deterministic redaction semantics and false-positive budget |

## Evidence limits

- QR print, logger/audit, auth/reset/2FA, AI/RAG and Redis follow-ups received independent adversarial review. Upload, QR service and SSRF retain focused evidence without an equivalent final replay.
- Active ZAP, authenticated Playwright security flows, WAF/bot corpus, five-plus-five A/B performance, backup restore, secret rotation, external pentest and protected production changes were skipped.
- Passing dependency and focused tests does not override SEC-ROUTE-001 or the release `HOLD` decision.
