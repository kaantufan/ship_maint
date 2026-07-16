# Neryth Security Threat Model

Status: **baseline review complete; G2 RED**
Review date: 2026-07-16
Target: Neryth v7.6 branch `security_test_16_tem`; implementation evidence refreshed through `f3b628d`
Scope authority: `docs/security/SECURITY_TEST_SCOPE.md`

This document describes trust boundaries and abuse cases. It does not claim
that compromise or leakage is impossible. A control is treated as proven only
when the cited code and named test cover the stated boundary. Static evidence
that cannot resolve a dynamic mount or authorization policy remains `UNKNOWN`.

## Security objectives and assets

| Asset | Confidentiality / integrity / availability objective | Highest-risk failure |
|---|---|---|
| Tenant records keyed by `companyId` | No read, write, inference, cache, export, job, or room crossing between companies | P0 cross-tenant disclosure or mutation |
| Facility-bound records keyed by `companyId` and `facilityId` | Non-admin users may only operate in assigned facilities; RAG and exports require both scopes | P0/P1 cross-facility disclosure or action |
| Roles, permissions, admin sessions, passkeys, TOTP | Deny by default; no self/peer/higher privilege elevation; sensitive admin operations require fresh step-up | P1 account takeover or privilege escalation |
| Passwords, refresh tokens, reset/verification tokens, API keys, webhook secrets, signing/encryption keys | Never log or return unnecessarily; hash or authenticated-encrypt at rest; revoke and rotate safely | P1 active-secret disclosure or replay |
| Documents, manuals, photos, reports, exports, signed URLs | Tenant and facility authorization must survive upload, storage, cache, queue, and download transitions | P0 foreign document or signed-capability disclosure |
| AI prompts, chat history, embeddings, retrieved chunks, usage and cost | Tenant plus facility isolation, provider data minimization, prompt boundary integrity, bounded cost | P0 cross-scope RAG; P1 provider/PII leak or cost DoS |
| Audit, security logs, Sentry events and evidence | Sanitized, attributable, tamper-resistant, complete for user and platform-admin actors | P1 audit blind spot or credential in telemetry |
| Origin, database, Redis, queues and workers | Only intended edge/service paths; authenticated/scoped payloads; bounded resource use | P1 edge bypass, forged job, queue/resource exhaustion |

## Actors

- Anonymous internet clients, bots, scanners, credential attackers and SSRF targets.
- Authenticated Neryth users in the six-role hierarchy: `REQUESTER`, `VIEWER`,
  `TECHNICIAN`, `MANAGER`, `ADMIN`, `SUPER_ADMIN`.
- Platform administration actors, including support and recovery-restricted
  sessions, which are distinct from tenant `req.user` identities.
- API-key consumers, inbound webhook senders and outbound webhook recipients.
- Cloudflare, Caddy, PostgreSQL, Redis, BullMQ, pg-boss, object storage, mail,
  Sentry, OpenAI and optional Anthropic/Ollama providers.
- A compromised browser, malicious uploaded document, poisoned RAG source,
  forged queue payload, malicious dependency, and operator error.

## Trust-boundary model

```mermaid
flowchart LR
    Internet["Internet and untrusted clients"] --> Edge["Cloudflare edge"]
    Edge --> Origin["Origin firewall and Caddy"]
    Origin --> HTTP["Express HTTP API"]
    Origin --> WS["Socket.IO /ws"]
    HTTP --> Identity["Auth, CSRF, RBAC, facility guards"]
    WS --> Identity
    Identity --> Tenant["Tenant Prisma: companyId"]
    Tenant --> Facility["Facility scope: companyId plus facilityId"]
    Facility --> PG["PostgreSQL and pgvector"]
    HTTP --> Redis["Redis, cache, BullMQ and pg-boss"]
    Redis --> Workers["Document, email, PDF and prediction workers"]
    Workers --> PG
    HTTP --> Storage["Local or S3-compatible object storage"]
    HTTP --> Providers["Mail, webhooks and AI providers"]
    HTTP --> Observability["Audit logs, Winston and Sentry"]
    Browser["SPA, service worker and IndexedDB"] --> HTTP
```

The `companyId` boundary is mandatory at every database, raw SQL, cache,
WebSocket room, job, export, signed-URL and RAG transition. Passing that
boundary does **not** authorize facility data. Facility-bound resources require
the same `companyId` **and** an authorized `facilityId`; a company-wide cache
key, room, export, vector query or worker payload cannot substitute for the
facility check. IDs supplied by a client or queue payload are selectors, never
authority. Workers must re-resolve ownership from trusted storage before use.

| Boundary | Untrusted input crossing it | Required decision and failure mode | Evidence / current concern |
|---|---|---|---|
| Edge to origin | Source IP and `CF-Connecting-IP` | Origin must accept only authenticated Cloudflare traffic; client headers cannot become authority | `backend/src/index.ts:45-67`; direct-origin/header trust remains a recorded P1 concern |
| Caddy to Express | Host, path, HTTP framing, cookies, body | Fixed host/path routing, request framing, size and content-type limits | `Caddyfile`; `backend/src/index.ts:96-314` |
| Anonymous to authenticated | Credentials, JWT, refresh cookie, passkey assertion, TOTP | Strict token type/algorithm/issuer/audience, replay/lockout, CSRF and session revocation | `backend/src/middleware/auth.ts`; `backend/src/services/authService.ts` |
| User to tenant | Host-derived tenant plus token `companyId` | Both identities must agree; foreign objects return metadata-safe 404 | `backend/src/middleware/tenantResolver.ts`; `backend/src/config/tenantPrisma.ts` |
| Tenant to facility | `facilityId`, parent object ID, assignment list | Resolve the object's facility in the same company and authorize assignment | `backend/src/middleware/facilityResolver.ts`; `backend/src/middleware/facilityAccess.ts` |
| API to cache/queue | Cache key, job name and serialized IDs | Keys/payloads carry `companyId`; facility work carries `facilityId`; worker re-resolves | `backend/src/queues/index.ts`; `backend/src/workers/` |
| API/worker to storage | File bytes, key, signed URL, metadata | Size/type/content controls, generated keys, tenant/facility ownership, short signature lifetime | `backend/src/services/storageService.ts`; current antivirus and complete type-validation proof are missing |
| API to provider | Prompt, recipient, URL, webhook body, telemetry | Data minimization, explicit destination policy, no secrets, bounded retries/cost | Webhook DNS is pinned in source; AI DLP/consent and production deployment evidence remain open concerns |
| Browser principal to persistent cache | API response, session identity, service worker revision | Network-only API policy, principal-scoped IndexedDB, purge on auth/build transition | `frontend/vite.config.ts`; `frontend/src/utils/cacheSecurity.ts` |

## HTTP route inventory boundary

`scripts/security/route-security-inventory.cjs` follows the Express mount graph,
combines route-, router-, and app-level middleware, and merges `/api/v1/...`
with the legacy `/api/...` alias into one canonical row. Public access requires
an exact `METHOD /path` entry in `PUBLIC_ROUTES`; there is no prefix or regular
expression allowlist.

The refreshed 2026-07-16 static baseline contains **385 canonical rows: 159 PASS, 95
FAIL, and 131 UNKNOWN**. Therefore G2 is RED. Exact reason counts follow; a row
can contribute more than one reason. These counts are generated evidence, not
waivers.

| Count | Exact reason |
|---:|---|
| 115 | mutation has no provable route-level validation |
| 58 | mutation has no provable successful `req.user`/`res.json` or explicit audit path |
| 58 | unresolved custom security guard semantics: `requireNonRecoveryAdminSession` |
| 44 | unresolved custom security guard semantics: `requireAdminPermission` |
| 16 | unresolved custom security guard semantics: `requireAdminStepUp` |
| 12 | unresolved custom security guard semantics: `canManagePersonnelMiddleware` |
| 12 | unresolved custom security guard semantics: `requireFreshAdminStepUp` |
| 10 | unresolved custom security guard semantics: `hasPermission` |
| 10 | unresolved custom security guard semantics: `requirePurchaseOrderAccess` |
| 9 | unresolved custom security guard semantics: `requireWorkOrderFacilityAccess` |
| 6 | unresolved custom security guard semantics: `requirePredictionFacility` |
| 6 | unresolved custom security guard semantics: `requireSlaCapability` |
| 4 | unresolved custom security guard semantics: `requireApiPermission` |
| 4 | unresolved custom security guard semantics: `requireExactSlaConfigureRole` |
| 3 | unresolved custom security guard semantics: `authorizeMaintenancePhotoWriteMiddleware` |
| 3 | unresolved custom security guard semantics: `canManageRanksMiddleware` |
| 3 | unresolved custom security guard semantics: `requirePrivilegedAnalyticsAccess` |
| 2 | unresolved dynamic route path |
| 1 | dynamic app mount `mountBullBoardRoutes` requires manual inventory |
| 1 | unresolved custom security guard semantics: `authorizeMaintenanceDocumentUpload` |
| 1 | unresolved custom security guard semantics: `authorizeWorkOrderDocumentUpload` |
| 1 | unresolved custom security guard semantics: `requireSlaConfigureCapability` |
| 1 | unresolved custom security guard semantics: `requireSlaStatusCapability` |

Two intentionally unresolved HTTP surfaces are retained:

- `backend/src/index.ts:502` registers an API-external SPA fallback using a
  regular-expression path. It is `UNKNOWN`, not invented as an API route.
- `mountBullBoardRoutes(app)` at `backend/src/index.ts:414` uses a dynamic
  adapter. It is `UNKNOWN`. Its `/api` registration also follows the `/api`
  not-found handler (`backend/src/index.ts:408-414`), so reachability and mount
  order require a manual/runtime proof.

`GET /api/files/download` is a signed capability, not an ordinary anonymous
resource. Its integrity, expiry, path confinement and cache policy must be
tested even though it is explicitly listed as public at the HTTP auth layer.

## Non-HTTP and asynchronous surfaces

| Surface | Entry and trust transition | Primary abuse cases | Required controls / evidence | Status |
|---|---|---|---|---|
| Socket.IO | `backend/src/socket/socketServer.ts:378-712`; auth in `socket/middleware/socketAuth.ts:130-254`; client uses `/ws` in `frontend/src/hooks/useSocket.ts:66-76` | Forged handshake, stale JWT, cross-company or cross-facility room join, event spoofing, oversized/flooded events | Authenticate before room join; derive company room from verified token; authorize facility rooms; revoke/disconnect on identity change; origin allowlist and bounded events | **FAIL pending runtime proof**: app/client `/ws` differs from Caddy `/socket.io/*`; live 101/origin/path proof is absent |
| BullMQ | Payload types and enqueue paths in `backend/src/queues/index.ts:88-165,203-379`; worker registry in `backend/src/workers/index.ts:34-65` | Forged/stale IDs, cross-tenant job execution, replay, queue flood, poisoned document/AI task | Payload schema and size, `companyId` plus `facilityId`, idempotency, bounded attempts/backoff, worker-side ownership re-resolution | **PARTIAL**: document and prediction workers re-resolve scopes; full job matrix is not yet named/proven |
| pg-boss | `backend/src/services/jobQueue.ts:11-181` | Arbitrary job names/payloads, duplicate schedules, retry storm, stale tenant context | Closed job-name registry, payload validation, idempotency, tenant-aware handler, bounded retry/retention | **FAIL**: arbitrary enqueue surface and complete payload contract test are not proven |
| Upload and signed URL | Multer boundaries; `utils/fileContentValidation.ts`; signing/verification in `services/storageService.ts` | Polyglot/magic-byte bypass, SVG/script injection, decompression bomb, path traversal, foreign signed URL, cache leak | Per-route size/type/magic validation, OOXML entry/path/expanded-size/ratio bounds, generated key, constant-time signature, short expiry, no-store/private headers, tenant/facility recheck | **PARTIAL / HOLD**: signature and OOXML container controls are covered by 204 focused tests; antivirus/quarantine, metadata stripping and complete all-route proof remain open |
| Export and PDF | `routes/reports.ts:248-288,507-558`; `services/reporting/pdfGenerator.ts:17-83`; `workers/pdfWorker.ts:428-619` | Formula/template injection, foreign scope export, SSRF in rendered HTML, browser/resource DoS, stale queued authorization | Rebuild export query under tenant/facility scope, safe templates, network-disabled renderer, payload limits/timeouts, worker recheck | **FAIL** pending export action matrix and renderer egress test |
| Service worker and cache | `frontend/vite.config.ts:14-119`; `frontend/src/main.tsx:44-66`; `frontend/src/utils/cacheSecurity.ts:1-88`; `frontend/src/db/offlineDatabase.ts:90-317` | Shared-principal API cache, stale authorization after logout/role change, cross-tenant IndexedDB data, cache deception | Network-only API, principal fingerprint in persistent rows, purge/unregister on mismatch, no-store protected responses | **PARTIAL**: purge is tested; whole offline object/action isolation is not |
| Inbound webhook | Public HMAC endpoint `routes/integrations.ts:270-450`; limiter/replay storage `:27-60` | Signature oracle, timing leak, replay, timestamp bypass, body parser mismatch, flood | Raw canonical body, constant-time HMAC, bounded timestamp/replay key, limiter, payload schema, tenant integration lookup | **FAIL** pending complete alias/CSRF/body canonicalization test |
| Outbound webhook | Management in `routes/webhooks.ts`; delivery in `services/webhookService.ts`; `utils/urlValidator.ts`; `utils/safeOutboundRequest.ts` | SSRF, DNS rebinding, redirect to private IP, secret leak, retry amplification | Resolve and pin approved IP, preserve TLS hostname, disable redirects, reject URL credentials, bound timeout/response, encrypt secret and audit | **SOURCE PASS / DEPLOY HOLD**: 167 focused tests cover pinned `undici.Agent` lookup and redirect refusal; production deployment and broad egress policy remain unproven |
| Custom domain / on-demand TLS | Domain mutation and ask handler `routes/admin.ts:618-890`; public ask mount `routes/index.ts:125-126`; Caddy on-demand config `Caddyfile:14-22,225-315` | Unauthorized certificate issuance, domain takeover, enumeration, CORS trust expansion, ACME exhaustion | Fresh admin step-up, proof of domain control, verified-only ask response, rate limit, exact hostname normalization, audit | **UNKNOWN** until dynamic Caddy ask and certificate lifecycle are exercised in an authorized lab |
| Sentry, logs and audit | `config/sentry.ts`; `config/logger.ts`; `middleware/audit.ts`; frontend Sentry utilities | Token/PII leakage, log injection, cross-tenant telemetry, missing platform-admin audit, attacker-controlled cardinality | Structured and free-form redaction, safe metadata allowlist, actor and tenant/facility attribution, protected sink, retention and alerting | **PARTIAL / HOLD**: logger free-form secret/email redaction has focused tests; public/API-key/platform-admin actors, non-JSON response paths, sink immutability and alert coverage remain unproven |
| AI providers and RAG | Provider config `config/aiConfig.ts:10-174`; clients `services/ai/aiProviderService.ts:134-256`; prompt/RAG `services/ai/chatService.ts` and `ragPipeline.ts:562-615` | Prompt injection, indirect poisoned document, cross-tenant/facility vector retrieval, PII/provider leakage, output XSS, unbounded concurrency/cost | `companyId` + `facilityId` retrieval, source provenance, prompt separation, output encoding, DLP/consent before egress, bounded queue/time/token/cost | **FAIL / P1 concern**: structured DLP/consent and bounded provider queue proof are absent |

## Priority abuse cases

| ID | Abuse case | Security invariant and expected result | Evidence gate |
|---|---|---|---|
| TM-01 | Tenant B supplies Tenant A object, export, file, vector, room or job ID | No foreign field or timing/body/cache oracle; metadata-safe 404; no side effect | Full object-action matrix, G4 |
| TM-02 | Same-company user supplies unassigned `facilityId` or parent object | Resolve both `companyId` and `facilityId`; 404 for foreign facility object | Facility matrix across HTTP/socket/job/export/RAG, G4 |
| TM-03 | Viewer/requester invokes hidden mutation or mass-assigns role/cost/assignee fields | Server-side deny-by-default 403; immutable authority fields | Six-role and field matrix, G5 |
| TM-04 | Stolen/stale token is used after password, role, status, device or factor change | Immediate rejection and family/session revocation; logged event | Auth/session abuse matrix, G5 |
| TM-05 | Attacker bypasses Cloudflare and forges client-IP headers | Origin refuses direct path; Express trusts only authenticated proxy chain | Origin and spoof replay, G3 |
| TM-06 | Public webhook or signed URL is replayed/tampered | Constant-time verification, strict expiry/replay key, no scope expansion | Webhook/signed capability tests, G6 |
| TM-07 | Outbound webhook redirects or DNS-rebinds to a private/run-unowned target | Connection pinned to approved destination; redirect disabled or revalidated | Run-owned SSRF canary only, G6 |
| TM-08 | Malicious document poisons RAG or triggers parser/PDF resource exhaustion | Inert bounded processing, provenance preserved, no provider/system prompt escape | Upload/RAG/resource tests, G6/G8 |
| TM-09 | Queue payload changes company/facility or replays a completed command | Worker re-resolves ownership and idempotency; rejects mismatches | Worker/job payload matrix, G4/G8 |
| TM-10 | Service worker or IndexedDB survives logout/tenant switch | Principal-scoped data purged or inaccessible before next principal use | Cache/offline isolation tests, G4/G9 |
| TM-11 | Platform-admin mutation uses `req.adminUser` and non-`json` response | Complete immutable audit with actor, action, target and safe metadata | Route audit inventory and admin mutation replay, G2/G5 |
| TM-12 | AI provider slows, returns 429, or receives sensitive context | Bounded queue/timeout/cancellation/cost; approved minimal provider payload | Provider fault and DLP tests, G6/G8 |

## Residual risk and review triggers

G2 stays RED until every canonical route is `PASS` and dynamic surfaces have a
named manual/runtime inventory. P0/P1 findings stop the relevant wave and any
release. This model must be reviewed when a route/mount, role or permission
guard, tenant/facility model, Socket.IO event, queue payload, upload category,
webhook destination rule, custom-domain path, telemetry sink, AI provider, or
service-worker caching policy changes.
